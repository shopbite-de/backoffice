import type { H3Event } from "h3";
import { z } from "zod";
import type {
  ClosedTime,
  FreeTables,
  PlanView,
  Reservation,
  ReservationDay,
  ReservationMode,
  ReservationPhase,
  ReservationRefusal,
  ReservationSettings,
  ReservationStep,
  ReservationTimes,
  RequestState,
  RoomPlan,
  TableNow,
  TimeOption,
  VisitDuration,
  WalkInTables,
} from "#shared/types/backoffice";
import { answerOf, shortDay, tablesLabel, takesTable } from "#shared/utils/reservations";
import { DAY, dayOf, MINUTE } from "./orderingPause";
import { dateOf, dayLabel, momentLabel, timeLabel } from "./preorders";
import type { SalesChannel } from "./salesChannel";

/**
 * The reservation book: the ShopBite plugin decides (its README, "Table reservations"), this file only puts its answers
 * into words. It never says whether a table is free for a visit or a step possible; it says what is so at this moment.
 *
 * Where a reservation stands (`phaseOf`), first match, and the steps in the order of the buttons. A step shows only when
 * the plugin names it too; the lists have a button for the first one only, the opened reservation has all of them:
 *
 * | state     | and now                            | phase     | said                             | steps, the likely one first   |
 * | --------- | ---------------------------------- | --------- | -------------------------------- | ----------------------------- |
 * | confirmed | more than an hour before the start | expected  |                                  | seat*, change, cancel         |
 * | confirmed | less than an hour before           | expected  | "In 25 Min."                     | seat, change, cancel          |
 * | confirmed | from the start on                  | due       | "Jetzt erwartet"                 | seat, change, no-show, cancel |
 * | confirmed | 10 minutes after the start**       | late      | "20 Min. zu spät"                | seat, no-show, change, cancel |
 * | confirmed | after the planned end              | missed    | "Zeit vorbei, nicht abgehakt"    | no-show, seat, change, cancel |
 * | seated    | until the planned end              | seated    | "Am Tisch bis etwa 21:00"        | free, change, no-show         |
 * | seated    | up to 3 hours after it             | over      | "Länger als geplant (21:00)"     | free, change, no-show         |
 * | seated    | later, nobody has said they left   | gone      | "War da"                         | resume                        |
 * | seated    | freed                              | gone      | "Gegangen um 20:50"              | resume                        |
 * | no_show   |                                    | noShow    | "Nicht gekommen"                 | seat                          |
 * | cancelled |                                    | cancelled | "Storniert"                      | restore                       |
 * | requested | (its hold time runs)               | asked     | "Anfrage, Tisch gehalten bis …"  | confirm, change, decline      |
 * | expired   | nobody has answered in time        | unanswered | "Nicht beantwortet, …"          | confirm, decline              |
 * | declined  |                                    | declined  | "Abgelehnt"                      |                               |
 * | any other | (a newer plugin)                   | other     | "Bitte Backoffice aktualisieren" | what the plugin names         |
 *
 * `**` or after the entry, when that was later: who is entered for a time that has begun is not late at once.
 * `*` `seat` is left out more than 12 hours before the start: a wrong tap there takes the table until somebody takes it
 * back. The 3 hours are the plugin's own, after which it no longer says `stillSeated`.
 *
 * Which day is today (`todayOf`): the one before while a service of it still runs after midnight, else the calendar day.
 * A reservation of the day before that still has its table (phases due, late, seated, over) comes with today's.
 *
 * What a table is at this moment (`tablesNow`), first match over the reservations of today and the day before:
 *
 * | a reservation at this table | use      | said                                                              |
 * | --------------------------- | -------- | ----------------------------------------------------------------- |
 * | seated                      | seated   | "besetzt bis 21:00"                                               |
 * | over                        | over     | "noch besetzt, geplant bis 21:00"                                 |
 * | due, late                   | reserved | "reserviert seit 19:00"                                           |
 * | none                        | free     | "frei bis 19:30" (the next reservation of the day, or request     |
 * |                             |          | that holds the table), else "frei"                                |
 *
 * A table that is switched off shows only while it is taken.
 */
const LATE_AFTER = 10 * MINUTE;
const SOON = 60 * MINUTE;
const SEAT_FROM = 12 * 60 * MINUTE;
const STILL_SEATED = 3 * 60 * MINUTE;

/**
 * What a guest has asked for in the shop, besides the table above (`requestOf`). The answer stands on the guest's page
 * in the shop, no mail is sent.
 *
 * | state     | and                                     | `hold`                              | `answer`                         |
 * | --------- | --------------------------------------- | ----------------------------------- | -------------------------------- |
 * | requested | half an hour or more is left            | "Antwort bis 18:50", "… bis morgen  |                                  |
 * |           |                                         | 17:30", "… bis Fr. 17:30"           |                                  |
 * | requested | less                                    | "Antwort bis 18:50", urgent         |                                  |
 * | expired   |                                         | "Zeit vorbei", urgent               |                                  |
 * | confirmed |                                         |                                     | "Zugesagt" (theke, 18:31)        |
 * | declined  |                                         |                                     | "Abgelehnt" (…)                  |
 * | cancelled | by the guest                            |                                     | "Vom Gast storniert" (…). News   |
 * |           |                                         |                                     | until the visit would begin      |
 * | cancelled | by the staff                            |                                     | "Storniert" (…)                  |
 * | any other |                                         |                                     | as said above                    |
 */
const URGENT = 30 * MINUTE;

const STEPS: Record<ReservationPhase, ReservationStep[]> = {
  asked: ["confirm", "change", "decline"],
  unanswered: ["confirm", "decline"],
  declined: [],
  expected: ["seat", "change", "cancel"],
  due: ["seat", "change", "no-show", "cancel"],
  late: ["seat", "no-show", "change", "cancel"],
  missed: ["no-show", "seat", "change", "cancel"],
  seated: ["free", "change", "no-show"],
  over: ["free", "change", "no-show"],
  gone: ["resume"],
  noShow: ["seat"],
  cancelled: ["restore"],
  other: ["confirm", "seat", "free", "change", "no-show", "cancel", "decline", "restore", "resume"],
};

/** Of the plugin's answers only what is used here. Moments are ISO 8601 with an offset. */
interface TableRow {
  id: string;
  name: string;
  roomName: string;
}
export interface ReservationRow {
  id: string;
  revision: number;
  state: string;
  day: string;
  startsAt: string;
  endsAt: string;
  freedAt: string | null;
  createdAt: string;
  people: number;
  name: string;
  phone: string | null;
  note: string | null;
  tables: TableRow[];
  stateChangedAt: string | null;
  stateChangedBy: string | null;
  steps: string[];
  /** only of one that a guest has asked for in the shop */
  request?: {
    holdUntil: string | null;
    cancelledBy: string | null;
    /** how many other unanswered requests have the same telephone number; null once it was answered */
    sameNumber?: number | null;
  };
}
/** `GET /requests`: requested, and expired while the visit has not begun. */
export interface RequestsAnswer {
  /** there are more expired ones than it names; missing = the plugin does not say */
  truncated?: boolean;
  reservations: ReservationRow[];
}
export interface DayRow {
  day: string;
  holiday: boolean;
  services: { opensAt: string; closesAt: string }[];
}
export interface DaysAnswer {
  days: DayRow[];
  reservations: ReservationRow[];
}
export interface FreeAnswer {
  endsAt?: string;
  suggestedTableIds: string[];
  freeTables: (TableRow & { minPeople: number; maxPeople: number; fits: boolean; stillSeated: string | null })[];
}
/** The free times of a day, `GET /free-times`. */
export interface TimesAnswer {
  times: { startsAt: string; endsAt: string; free: boolean }[];
}
export interface SettingsAnswer {
  reservations: string;
  /** what the installed plugin can do; missing with an older one, and while the book is off */
  features?: string[];
  durations: VisitDuration[];
  deleteAfterDays: number;
  deletion: { lastRunAt: string | null; overdue: boolean };
  /** the five for guests, only with the feature `requests` and while the book is not off */
  minimumNoticeMinutes?: number;
  daysAhead?: number;
  lastArrivalMinutes?: number;
  largestOnlineGroup?: number;
  holdMinutes?: number;
  /** messages to guests, only with the feature `push` and while the book is not off */
  push?: boolean;
}

/** Since when guests are waited for: nobody is late who was entered at the door a minute ago. */
const waitedSince = (row: Pick<ReservationRow, "startsAt" | "createdAt">) =>
  Math.max(Date.parse(row.startsAt), Date.parse(row.createdAt));

export function phaseOf(
  row: Pick<ReservationRow, "state" | "startsAt" | "endsAt" | "freedAt" | "createdAt">,
  now: number,
) {
  const start = Date.parse(row.startsAt);
  const end = Date.parse(row.endsAt);
  const phase = (): ReservationPhase => {
    switch (row.state) {
      case "confirmed":
        if (now < start) return "expected";
        if (now >= end) return "missed";
        return now < waitedSince(row) + LATE_AFTER ? "due" : "late";
      case "seated":
        if (row.freedAt || now >= end + STILL_SEATED) return "gone";
        return now < end ? "seated" : "over";
      case "no_show":
        return "noShow";
      case "cancelled":
        return "cancelled";
      case "requested":
        return "asked";
      case "expired":
        return "unanswered";
      case "declined":
        return "declined";
      default:
        return "other";
    }
  };
  return phase();
}

/** "20 Min.", "1 Std. 5 Min." */
function span(ms: number): string {
  const minutes = Math.floor(ms / MINUTE);
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  return [hours && `${hours} Std.`, (rest || !hours) && `${rest} Min.`].filter(Boolean).join(" ");
}

/**
 * The day a moment belongs to, as somebody means it who speaks of this visit. 00:45 in Friday's service is Friday's, and
 * so is everything of that night: the end of the time to answer, and now.
 */
function dayFor({ day, startsAt, endsAt }: ReservationRow, at: number, timeZone: string): string {
  const [calendar, night] = [dateOf(dayOf(at, timeZone)), dateOf(dayOf(Date.parse(startsAt), timeZone))];
  return night > day && calendar === night && at <= Date.parse(endsAt) ? day : calendar;
}
/** "Heute", "Morgen", "Sa. 9.1." */
function dayName(row: ReservationRow, day: string, now: number, timeZone: string): string {
  const today = dayFor(row, now, timeZone);
  return day === today ? "Heute" : day === addDays(today, 1) ? "Morgen" : shortDay(day, now);
}
/** "bis 18:50", "bis morgen 17:30", "bis Fr. 17:30"; "bis heute 18:50" when the visit is on another day */
function holdUntil(row: ReservationRow, now: number, timeZone: string): string {
  if (!row.request?.holdUntil) return "";
  const at = Date.parse(row.request.holdUntil);
  const day = dayName(row, dayFor(row, at, timeZone), now, timeZone)
    .replace("Morgen", "morgen")
    .replace("Heute", "heute");
  const isSameDay = day === "heute" && dayName(row, row.day, now, timeZone) === "Heute";
  return ["bis", !isSameDay && day, timeLabel(at, timeZone)].filter(Boolean).join(" ");
}
function requestOf(row: ReservationRow, phase: ReservationPhase, now: number, timeZone: string): RequestState | null {
  if (!row.request) return null;
  const { holdUntil: end, cancelledBy } = row.request;
  const start = Date.parse(row.startsAt);
  const left = end ? Date.parse(end) - now : 0;
  const isUrgent = (phase === "asked" && left < URGENT) || phase === "unanswered";
  const time = row.stateChangedAt && timeLabel(Date.parse(row.stateChangedAt), timeZone);
  const isGuest = row.state === "cancelled" && cancelledBy === "guest";
  const answer = () => {
    switch (row.state) {
      case "requested":
      case "expired":
        return null;
      case "confirmed":
        return "Zugesagt";
      case "declined":
        return "Abgelehnt";
      case "cancelled":
        return isGuest ? "Vom Gast storniert" : "Storniert";
      default:
        return saidOf(row, phase, now, timeZone);
    }
  };
  return {
    day: dayName(row, row.day, now, timeZone),
    hold:
      phase === "asked" ? `Antwort ${holdUntil(row, now, timeZone)}` : phase === "unanswered" ? "Zeit vorbei" : null,
    isUrgent,
    sameNumber: ["requested", "expired"].includes(row.state) ? (row.request.sameNumber ?? 0) : 0,
    answer: answer(),
    by: ["requested", "expired"].includes(row.state)
      ? null
      : [!isGuest && row.stateChangedBy, time].filter(Boolean).join(", ") || null,
    isNews: isGuest && now < start,
  };
}

function saidOf(row: ReservationRow, phase: ReservationPhase, now: number, timeZone: string): string {
  const start = Date.parse(row.startsAt);
  const until = timeLabel(Date.parse(row.endsAt), timeZone);
  const by = row.stateChangedBy ? ` (${row.stateChangedBy})` : "";
  switch (phase) {
    case "expected":
      return start - now < SOON ? `In ${span(start - now + MINUTE - 1)}` : "";
    case "due":
      return "Jetzt erwartet";
    case "late":
      return `${span(now - waitedSince(row))} zu spät`;
    case "missed":
      return "Zeit vorbei, nicht abgehakt";
    case "seated":
      return `Am Tisch bis etwa ${until}`;
    case "over":
      return `Länger als geplant (${until})`;
    case "gone":
      return row.freedAt ? `Gegangen um ${timeLabel(Date.parse(row.freedAt), timeZone)}` : "War da";
    case "noShow":
      return `Nicht gekommen${by}`;
    case "asked":
      return `Anfrage, Tisch gehalten ${holdUntil(row, now, timeZone)}`;
    case "unanswered":
      return now < start ? "Nicht rechtzeitig beantwortet, der Tisch wird nicht mehr gehalten" : "Nicht beantwortet";
    case "declined":
      return `Abgelehnt${row.stateChangedAt ? ` am ${momentLabel(Date.parse(row.stateChangedAt), timeZone)}` : ""}${by}`;
    case "cancelled":
      if (row.request?.cancelledBy === "guest")
        return `Vom Gast storniert${row.stateChangedAt ? ` am ${momentLabel(Date.parse(row.stateChangedAt), timeZone)}` : ""}`;
      return `Storniert${row.stateChangedAt ? ` am ${momentLabel(Date.parse(row.stateChangedAt), timeZone)}` : ""}${by}`;
    default:
      return "Unbekannter Stand, bitte das Backoffice aktualisieren";
  }
}

/** Somebody comes to this table later; a request holds it too. */
const COMES: ReservationPhase[] = ["expected", "asked"];
/** Phases in which a reservation keeps its table from others at this moment, or should. */
const AT_TABLE: ReservationPhase[] = ["seated", "over", "due", "late"];

const HOUR = 60 * MINUTE;
/**
 * A moment of the day it belongs to. `note` says what the time alone does not: it is after midnight, or the clock change
 * brings it twice. `clock` is the time of day on any day, "27:15" for 03:15 after midnight; the browser only compares it.
 */
function clockOf(at: number, day: string, timeZone: string) {
  const time = timeLabel(at, timeZone);
  const isAfter = dateOf(dayOf(at, timeZone)) > day;
  const which =
    timeLabel(at + HOUR, timeZone) === time
      ? "Sommerzeit"
      : timeLabel(at - HOUR, timeZone) === time
        ? "Winterzeit"
        : "";
  return {
    time,
    note: [isAfter && "nach Mitternacht", which].filter(Boolean).join(", ") || null,
    clock: isAfter ? `${Number(time.slice(0, 2)) + 24}${time.slice(2)}` : time,
  };
}

/** Minutes of all time: they run on through midnight and a clock change, so a bar is as long as its visit. */
const planMinute = (at: number) => Math.round(at / MINUTE);

export function toReservation(row: ReservationRow, now: number, timeZone: string, today?: string): Reservation {
  const phase = phaseOf(row, now);
  const start = Date.parse(row.startsAt);
  const { time, note, clock } = clockOf(start, row.day, timeZone);
  const mayShow = (step: ReservationStep) =>
    row.steps.includes(step) && !(step === "seat" && phase === "expected" && start - now > SEAT_FROM);
  const seatedAt = row.state === "seated" && row.stateChangedAt ? Date.parse(row.stateChangedAt) : start;
  return {
    id: row.id,
    revision: row.revision,
    phase,
    // the plugin gives them the table from the moment they sit down
    from: planMinute(Math.min(start, seatedAt)),
    to: planMinute(Date.parse(row.freedAt ?? row.endsAt)),
    stays: phase === "over" ? planMinute(now) : null,
    day: row.day,
    dayLabel: dayLabel(Date.parse(row.day), "UTC"),
    startsAt: new Date(start).toISOString(),
    time,
    timeNote: note,
    clock,
    until: timeLabel(Date.parse(row.endsAt), timeZone),
    people: row.people,
    name: row.name,
    phone: row.phone,
    note: row.note,
    tables: row.tables.map(({ id, name, roomName }) => ({ id, name, room: roomName })),
    steps: STEPS[phase].filter(mayShow),
    said: saidOf(row, phase, now, timeZone),
    fromYesterday: !!today && row.day < today && AT_TABLE.includes(phase),
    blockedBy: null,
    request: requestOf(row, phase, now, timeZone),
  };
}

const servicesOf = ({ services }: DayRow) =>
  services.map(({ opensAt, closesAt }) => ({ opens: Date.parse(opensAt), closes: Date.parse(closesAt) }));

/** `yesterday` is the calendar day before the one of now. */
export function todayOf(yesterday: DayRow | undefined, now: number, timeZone: string): string {
  const runs = yesterday && !yesterday.holiday && servicesOf(yesterday).some((s) => s.opens <= now && now < s.closes);
  return runs ? yesterday.day : dateOf(dayOf(now, timeZone));
}

export const addDays = (day: string, days: number) => dateOf(Date.parse(day) + days * DAY);

export function tablesNow(plan: RoomPlan, rows: ReservationRow[], now: number, timeZone: string): TableNow[] {
  const at = (iso: string) => timeLabel(Date.parse(iso), timeZone);
  const present = rows.map((row) => ({ row, phase: phaseOf(row, now) }));
  return plan.rooms.flatMap((room) =>
    room.tables.flatMap((table): TableNow[] => {
      const here = present
        .filter(({ row }) => row.tables.some(({ id }) => id === table.id))
        .sort((a, b) => Date.parse(a.row.startsAt) - Date.parse(b.row.startsAt));
      const taken = AT_TABLE.map((phase) => here.find((r) => r.phase === phase)).find(Boolean);
      const { id } = table;
      if (!taken) {
        if (!table.active || !room.active) return [];
        const next = here.find(({ phase }) => COMES.includes(phase));
        const said = next ? `frei bis ${at(next.row.startsAt)}` : "frei";
        return [{ id, use: "free", guest: null, said }];
      }
      const { row, phase } = taken;
      const [use, said] =
        phase === "seated"
          ? (["seated", `besetzt bis ${at(row.endsAt)}`] as const)
          : phase === "over"
            ? (["over", `noch besetzt, geplant bis ${at(row.endsAt)}`] as const)
            : (["reserved", `reserviert seit ${at(row.startsAt)}`] as const);
      return [{ id, use, guest: row.name, said }];
    }),
  );
}

const HALF_HOUR = 30 * MINUTE;
/** Longer than this a day does not fit on the plan at once. */
const LONG_SERVICE = 8 * HOUR;
const down = (at: number, step: number) => Math.floor(at / step) * step;
const up = (at: number, step: number) => Math.ceil(at / step) * step;

interface Part {
  opens: number;
  closes: number;
  label: string;
}
/**
 * The parts of a day, "Mittag" and "Abend", for the plan and the times to choose from. First match:
 *
 * | a service                                             | its parts                                     |
 * | ----------------------------------------------------- | --------------------------------------------- |
 * | longer than 8 hours, 16:00 is an hour or more from    | until 16:00, and from then on                 |
 * | its beginning and its end                             |                                               |
 * | any other                                             | one                                           |
 *
 * | a part                       | is called                                                              |
 * | ---------------------------- | ---------------------------------------------------------------------- |
 * | ends at 12:00 or before      | "Vormittag"                                                            |
 * | begins between 5:00 and 15:00 | "Mittag"                                                              |
 * | any other                    | "Abend"                                                                |
 * | the name comes twice         | by its hours instead, "11:30 bis 14:00", all of the day                |
 */
export function partsOf(row: DayRow, timeZone: string): Part[] {
  const at = (instant: number) => timeLabel(instant, timeZone);
  const parts = servicesOf(row)
    .sort((a, b) => a.opens - b.opens)
    .flatMap(({ opens, closes }) => {
      if (closes - opens <= LONG_SERVICE) return [{ opens, closes }];
      for (let cut = up(opens + HOUR, QUARTER); cut <= closes - HOUR; cut += QUARTER) {
        if (at(cut) === "16:00")
          return [
            { opens, closes: cut },
            { opens: cut, closes },
          ];
      }
      return [{ opens, closes }];
    });
  const nameOf = ({ opens, closes }: { opens: number; closes: number }) => {
    const [from, to] = [at(opens), at(closes)];
    if (from < to && to <= "12:00") return "Vormittag";
    return from >= "05:00" && from < "15:00" ? "Mittag" : "Abend";
  };
  const names = parts.map(nameOf);
  const isClear = new Set(names).size === names.length;
  return parts.map((p, i) => ({ ...p, label: isClear ? names[i]! : `${at(p.opens)} bis ${at(p.closes)}` }));
}

/** The opening and every quarter of an hour until the closing. */
function quartersOf({ opens, closes }: Pick<Part, "opens" | "closes">): number[] {
  const quarters = [opens];
  for (let at = down(opens, QUARTER) + QUARTER; at < closes; at += QUARTER) quarters.push(at);
  return quarters;
}

/**
 * When the restaurant is closed between two moments. The plugin's `services` alone decide it: whatever is in none of
 * them is closed.
 *
 * | what                                                 | is                                                            |
 * | ---------------------------------------------------- | ------------------------------------------------------------- |
 * | a service of the day before that ends after midnight | open: it is in the rows that are asked for                    |
 * | a service of the next day, for a visit that goes on  | open, so a restaurant that is open around the clock has       |
 * | into it                                              | nothing closed at midnight                                    |
 * | the services of a holiday                            | closed: the plugin names them, but takes no entry             |
 * | a minute between two services                        | open: midnight is often entered as 23:59                      |
 *
 * `label` names the ends that belong to the day, and those that are in view.
 */
export function closedTimes(
  around: DayRow[],
  day: string,
  { from, to }: { from: number; to: number },
  timeZone: string,
): ClosedTime[] {
  if (!around.length) return [];
  const open = around
    .filter((row) => !row.holiday)
    .flatMap((row) => servicesOf(row).map((service) => ({ ...service, isOwn: row.day === day })))
    .sort((a, b) => a.opens - b.opens);
  const closed: ClosedTime[] = [];
  let last: (typeof open)[number] | null = null;
  for (const next of [...open, null]) {
    const start = Math.max(last?.closes ?? from, from);
    const end = Math.min(next?.opens ?? to, to);
    if (end - start > MINUTE) {
      const since = last && (last.isOwn || last.closes > from) && timeLabel(last.closes, timeZone);
      const until = next && (next.isOwn || next.opens < to) && timeLabel(next.opens, timeZone);
      const label =
        since && until
          ? `von ${since} bis ${until}`
          : since
            ? `ab ${since}`
            : until
              ? `bis ${until}`
              : "den ganzen Tag";
      closed.push({ from: planMinute(start), to: planMinute(end), label });
    }
    if (next && (!last || next.closes > last.closes)) last = next;
  }
  return closed;
}

/**
 * What the plan shows at once: the parts of the day, on half hours, and as much more as its visits need:
 *
 * | a visit                                                         | the plan                                      |
 * | --------------------------------------------------------------- | --------------------------------------------- |
 * | is in a part, and ends after the closing or begins before it    | reaches to its end, not into the next part    |
 * | is in none (the hours were changed, or the day is closed)       | the nearest part becomes longer               |
 *
 * `around`: this day and its neighbours, for the times that are closed (`closedTimes`).
 */
export function viewsOf(
  row: DayRow,
  visits: { from: number; to: number }[],
  now: number,
  timeZone: string,
  around: DayRow[] = [row],
) {
  const parts = partsOf(row, timeZone);
  const spans = parts.map((p) => ({ label: p.label, from: down(p.opens, HALF_HOUR), to: up(p.closes, HALF_HOUR) }));
  for (const { from, to } of visits) {
    const own = parts.findIndex((p) => from < p.closes && to > p.opens);
    if (own >= 0) {
      const span = spans[own]!;
      const [before, after] = [parts[own - 1]?.closes ?? -Infinity, parts[own + 1]?.opens ?? Infinity];
      span.from = Math.min(span.from, Math.max(down(from, HALF_HOUR), before));
      span.to = Math.max(span.to, Math.min(up(to, HALF_HOUR), after));
      continue;
    }
    const [first, last] = [down(from, HOUR), up(to, HOUR)];
    const distance = (s: (typeof spans)[number]) => Math.max(s.from - to, from - s.to);
    const nearest = spans.toSorted((a, b) => distance(a) - distance(b))[0];
    if (!nearest) spans.push({ label: "Tag", from: first, to: last });
    else Object.assign(nearest, { from: Math.min(nearest.from, first), to: Math.max(nearest.to, last) });
  }
  return spans.map(({ label, from, to }, i): PlanView => {
    const hours: PlanView["ticks"] = [];
    for (let at = from; at <= to; at += QUARTER) {
      const time = timeLabel(at, timeZone);
      if (time.endsWith(":00")) hours.push({ at: planMinute(at), label: time });
    }
    const slots = row.holiday || !parts[i] ? [] : quartersOf(parts[i]).filter((at) => at >= now);
    return {
      label,
      from: planMinute(from),
      to: planMinute(to),
      ticks: hours,
      slots: slots.map((at) => {
        const { time, clock } = clockOf(at, row.day, timeZone);
        return { at: planMinute(at), startsAt: new Date(at).toISOString(), label: time, clock };
      }),
      closed: closedTimes(around, row.day, { from, to }, timeZone),
    };
  });
}

/** Who has not come, has cancelled or was not confirmed in time left the table to others. */
const isOnPlan = (r: Reservation) => takesTable(r) && r.tables.length > 0;

/** Who still sits at the table of a reservation that is due or begins within the hour. */
function blockedBy(
  { id, phase, from, tables }: Reservation,
  all: Reservation[],
  now: number,
): Reservation["blockedBy"] {
  const isNear = ["due", "late"].includes(phase) || (phase === "expected" && from - planMinute(now) < 60);
  if (!isNear) return null;
  for (const other of all) {
    if (other.id === id || !["seated", "over"].includes(other.phase)) continue;
    const shared = other.tables.filter((t) => tables.some((own) => own.id === t.id));
    if (!shared.length || (other.phase === "seated" && phase === "expected")) continue;
    const guest = other.name ? `${other.name}, ` : "";
    return { id: other.id, said: `${tablesLabel(shared)} ist noch besetzt (${guest}geplant bis ${other.until})` };
  }
  return null;
}

/** The page of a day; the requests are of all days (`loadRequests`). */
export function toReservationDay(
  answer: DaysAnswer,
  day: string,
  today: string,
  plan: RoomPlan,
  now: number,
  timeZone: string,
  {
    requests,
    answered,
    state = "known",
  }: { requests: ReservationRow[] | null; answered: ReservationRow[]; state?: ReservationDay["requestsAre"] } = {
    requests: null,
    answered: [],
  },
): ReservationDay {
  const isToday = day === today;
  const found = answer.days.find((d) => d.day === day);
  const row = found ?? { day, holiday: false, services: [] };
  // tomorrow is read for its opening hours only: its guests say nothing about the tables of today
  const calendarDay = dateOf(dayOf(now, timeZone));
  const rows = isToday ? answer.reservations.filter((r) => r.day <= calendarDay) : answer.reservations;
  const all = rows.map((r) => toReservation(r, now, timeZone, today));
  const reservations = all
    .filter((r) => r.day === day || (isToday && r.fromYesterday))
    .map((r) => (isToday ? { ...r, blockedBy: blockedBy(r, all, now) } : r));
  const hours = row.holiday ? [] : servicesOf(row).sort((a, b) => a.opens - b.opens);
  const bars = reservations.filter(isOnPlan);
  // guests of yesterday are at the beginning of the plan, not a reason to show the night
  const own = bars.filter((r) => !r.fromYesterday).map((r) => ({ from: r.from * MINUTE, to: r.to * MINUTE }));
  const views = viewsOf(row, own, now, timeZone, found ? answer.days : []);
  const next = views.findIndex((v) => v.to > planMinute(now));
  const states = new Map(isToday ? tablesNow(plan, rows, now, timeZone).map((t) => [t.id, t]) : []);
  const isUsed = (id: string) => bars.some((r) => r.tables.some((t) => t.id === id));
  return {
    day,
    label: dayLabel(Date.parse(day), "UTC"),
    isToday,
    isPast: day < today,
    previous: addDays(day, -1),
    next: addDays(day, 1),
    holiday: row.holiday,
    hours: found
      ? hours.map((s) => `${timeLabel(s.opens, timeZone)} bis ${timeLabel(s.closes, timeZone)}`).join(" und ")
      : null,
    reservations,
    rooms: plan.rooms
      .map((room) => ({
        id: room.id,
        name: room.name,
        tables: room.tables
          .filter((t) => (t.active && room.active) || isUsed(t.id))
          .map(({ id, name, minPeople, maxPeople, active }) => {
            const { use, guest, said } = states.get(id) ?? {};
            return {
              id,
              name,
              minPeople,
              maxPeople,
              active: active && room.active,
              now: use ? { use, guest: guest ?? null, said: said ?? "" } : null,
            };
          }),
      }))
      .filter((room) => room.tables.length),
    views,
    view: isToday && next >= 0 ? next : Math.max(0, views.length - 1),
    now: isToday ? { at: planMinute(now), label: timeLabel(now, timeZone) } : null,
    requests: requests && requests.map((r) => toReservation(r, now, timeZone)),
    requestsAre: state,
    answered: answered.map((r) => toReservation(r, now, timeZone)),
  };
}

const QUARTER = 15 * MINUTE;
/** So many days can be chosen with one tap. */
export const DAYS_AHEAD = 5;

/**
 * The times of a day to choose from: the opening and every quarter of an hour until the closing, those ahead only. The
 * plugin takes any minute, and checks it again. `found` is what it says of them for so many people (`free`), with the
 * time a changed reservation has, which may be none of these.
 */
export function toTimes(
  row: DayRow,
  upcoming: DayRow[],
  found: TimesAnswer["times"] | null,
  today: string,
  now: number,
  timeZone: string,
  own?: string,
): ReservationTimes {
  const parts = row.holiday ? [] : partsOf(row, timeZone);
  const starts = found
    ? found.map((t) => Date.parse(t.startsAt)).filter((at) => at >= now || at === (own && Date.parse(own)))
    : parts.flatMap(quartersOf).filter((at, i, all) => at >= now && all.indexOf(at) === i);
  const answers = new Map(found?.map((t) => [Date.parse(t.startsAt), t]));
  const times = starts
    .sort((a, b) => a - b)
    .map((at): TimeOption => {
      const { time, note, clock } = clockOf(at, row.day, timeZone);
      return {
        startsAt: new Date(at).toISOString(),
        label: time,
        note,
        clock,
        at: planMinute(at),
        to: answers.has(at) ? planMinute(Date.parse(answers.get(at)!.endsAt)) : null,
        part: Math.max(
          0,
          parts.findLastIndex((p) => p.opens <= at),
        ),
        free: answers.get(at)?.free ?? null,
      };
    });
  const runs = parts.some((p) => p.opens <= now && now < p.closes);
  return {
    day: row.day,
    label: dayLabel(Date.parse(row.day), "UTC"),
    isToday: row.day === today,
    today,
    days: upcoming
      .filter((d) => d.day >= today)
      .slice(0, DAYS_AHEAD)
      .map(({ day, holiday, services }) => {
        const label = dayLabel(Date.parse(day), "UTC");
        const name = day === today ? "Heute" : day === addDays(today, 1) ? "Morgen" : label.slice(0, 2);
        return { day, name, date: `${Number(day.slice(8))}.`, label, closed: holiday || !services.length };
      }),
    parts: parts.map((p) => p.label),
    closed:
      row.day < today
        ? "past"
        : row.holiday
          ? "holiday"
          : !row.services.length
            ? "closed"
            : times.length || runs
              ? null
              : "over",
    times,
  };
}

/**
 * The tables for guests who are at the door. The plugin says which are free for the usual length of a visit; one whose
 * next guests come before that is offered for the time until then.
 *
 * | a table                                          | shows                                    | sends `until` |
 * | ------------------------------------------------ | ---------------------------------------- | ------------- |
 * | free for the whole visit                         | "frei bis 21:30", "frei bis Ladenschluss" | no           |
 * | free now, the next guests come before that       | "nur 50 Min., dann reserviert"           | their start   |
 * | the same, in less than 30 minutes                | nothing                                  |               |
 * | taken, or switched off                           | nothing                                  |               |
 */
export function toWalkIn(
  free: FreeAnswer,
  plan: RoomPlan,
  rows: ReservationRow[],
  people: number,
  now: number,
  timeZone: string,
): WalkInTables {
  const nextAt = (id: string) =>
    rows
      .filter((r) => r.tables.some((t) => t.id === id) && COMES.includes(phaseOf(r, now)))
      .map((r) => Date.parse(r.startsAt))
      .sort((a, b) => a - b)[0];
  const saidOfFree = (id: string) => {
    const next = nextAt(id);
    return `frei bis ${next === undefined ? "Ladenschluss" : timeLabel(next, timeZone)}`;
  };
  const whole = toFreeTables(free, timeZone).tables;
  const states = new Map(tablesNow(plan, rows, now, timeZone).map((t) => [t.id, t.use]));
  const short = plan.rooms.flatMap((room) =>
    room.tables.flatMap((t) => {
      const next = nextAt(t.id);
      const isOpen = states.get(t.id) === "free" && !whole.some((w) => w.id === t.id);
      if (!isOpen || next === undefined || next - now < HALF_HOUR) return [];
      const { id, name, minPeople, maxPeople } = t;
      return [
        {
          ...{ id, name, minPeople, maxPeople, room: room.name },
          fits: minPeople <= people && people <= maxPeople,
          stillSeated: false,
          said: `nur ${span(next - now)}, dann reserviert`,
          until: new Date(next).toISOString(),
        },
      ];
    }),
  );
  return {
    suggested: free.suggestedTableIds,
    tables: [...whole.map((t) => ({ ...t, said: saidOfFree(t.id), until: null })), ...short],
  };
}

export const toFreeTables = ({ suggestedTableIds, freeTables, endsAt }: FreeAnswer, timeZone: string): FreeTables => ({
  suggested: suggestedTableIds,
  until: endsAt ? timeLabel(Date.parse(endsAt), timeZone) : null,
  tables: freeTables.map(({ id, name, roomName, minPeople, maxPeople, fits, stillSeated }) => ({
    id,
    name,
    room: roomName,
    minPeople,
    maxPeople,
    fits,
    stillSeated: stillSeated !== null,
  })),
});

export const toSettings = (answer: SettingsAnswer, timeZone: string): ReservationSettings => ({
  // more values may follow, all of them keep the book; a plugin that lacks a part of it is as good as none
  mode:
    answer.reservations === "off"
      ? "off"
      : ["freeTimes", "walkIn", "restore", "resume"].every((f) => answer.features?.includes(f))
        ? "book"
        : "missing",
  online:
    answer.features?.includes("requests") && answer.reservations !== "off"
      ? {
          isOn: answer.reservations === "online",
          minimumNoticeMinutes: answer.minimumNoticeMinutes ?? 120,
          daysAhead: answer.daysAhead ?? 60,
          lastArrivalMinutes: answer.lastArrivalMinutes ?? 60,
          largestOnlineGroup: answer.largestOnlineGroup ?? 9,
          holdMinutes: answer.holdMinutes ?? 120,
        }
      : null,
  messages: answer.features?.includes("push") && answer.reservations !== "off" ? answer.push === true : null,
  tellsCancelled: answer.features?.includes("pushCancelled") === true,
  durations: answer.durations.map(({ upToPeople, minutes }) => ({ upToPeople, minutes })),
  deleteAfterDays: answer.deleteAfterDays,
  lastDeletion: answer.deletion.lastRunAt && momentLabel(Date.parse(answer.deletion.lastRunAt), timeZone),
  deletionOverdue: answer.deletion.overdue,
});

/** A shop whose plugin does not know reservations, or not yet all that the page needs. */
export const NO_BOOK: ReservationSettings = {
  mode: "missing" satisfies ReservationMode,
  online: null,
  messages: null,
  tellsCancelled: false,
  durations: [],
  deleteAfterDays: 0,
  lastDeletion: null,
  deletionOverdue: false,
};

/** What was entered, to compare it with what the plugin has stored for the same `attemptId`. */
export interface EntryBody {
  attemptId: string;
  people: number;
  startsAt: string;
  name: string;
  phone: string | null;
  note: string | null;
  tableIds?: string[];
}
/** The plugin leaves out control characters and joins spaces. */
const plain = (text: string | null) => (text ?? "").replace(/[\s\p{Cc}]+/gu, " ").trim();
/**
 * An entry that is sent again is stored once, as it was the first time. False when it was changed in between, or
 * somebody has worked on the stored one: the form must not say that this is entered.
 */
export function isAsSent(sent: EntryBody, stored: ReservationRow): boolean {
  const ids = (list: string[]) => [...list].sort().join();
  return (
    stored.state === "confirmed" &&
    stored.people === sent.people &&
    Math.floor(Date.parse(stored.startsAt) / MINUTE) === Math.floor(Date.parse(sent.startsAt) / MINUTE) &&
    plain(stored.name) === plain(sent.name) &&
    plain(stored.phone) === plain(sent.phone) &&
    plain(stored.note) === plain(sent.note) &&
    (!sent.tableIds || ids(sent.tableIds) === ids(stored.tables.map(({ id }) => id)))
  );
}

/**
 * What a refusal means for the page, by the plugin's code. The status stays; whatever has no code of the plugin is an
 * error like any other (`toH3Error`), and may have been stored when it is one that passes.
 *
 * | code (`SHOPBITE__…`)                   | reason        | comes with                            |
 * | -------------------------------------- | ------------- | ------------------------------------- |
 * | RESERVATION_INVALID                    | invalid       | the field                             |
 * | RESERVATION_CLOSED, _HOLIDAY, _TOO_FAR | time          |                                       |
 * | RESERVATION_OVER                       | time, changed | the reservation, with a step          |
 * | RESERVATION_NOT_FOUND                  | gone          |                                       |
 * | RESERVATIONS_OFF                       | off           |                                       |
 * | RESERVATION_TABLE_TAKEN, _NO_TABLE     | taken         | the free tables                       |
 * | RESERVATION_CHANGED                    | changed       | the reservation as it is now          |
 * | RESERVATION_STEP_NOT_POSSIBLE,         | changed       | the same                              |
 * | _NOT_STARTED                           |               |                                       |
 * | RESERVATION_TABLE_IN_USE               | tableInUse    |                                       |
 * | RESERVATION_TABLES_CHANGED             | tablesChanged | the plan as it is now                 |
 * | RESERVATION_BUSY                       | busy          | nothing is stored, the same again     |
 * | none: 404, no such route               | missing       |                                       |
 */
const REFUSALS: Record<string, [reason: ReservationRefusal["reason"], message: string]> = {
  INVALID: ["invalid", "Bitte die Angaben prüfen."],
  CLOSED: ["time", "Zu dieser Zeit ist geschlossen. Bitte eine andere Zeit wählen."],
  HOLIDAY: ["time", "An diesem Tag ist Feiertag oder Urlaub eingetragen. Bitte einen anderen Tag wählen."],
  OVER: ["time", "Diese Zeit ist schon vorbei."],
  TOO_FAR: ["time", "So weit im Voraus geht es nicht, höchstens ein Jahr."],
  NOT_FOUND: ["gone", "Diese Reservierung gibt es nicht mehr."],
  TABLE_TAKEN: ["taken", "Dieser Tisch ist zu dieser Zeit schon vergeben."],
  NO_TABLE: ["taken", "Für diese Personenzahl ist zu dieser Zeit kein passender Tisch frei."],
  CHANGED: ["changed", "Jemand anderes war schneller. Hier steht jetzt der neue Stand, bitte noch einmal entscheiden."],
  STEP_NOT_POSSIBLE: ["changed", "Das geht nicht mehr. Hier steht jetzt der neue Stand."],
  NOT_STARTED: ["changed", "Das geht erst, wenn die Reservierung begonnen hat."],
  TABLE_IN_USE: ["tableInUse", "An diesem Tisch gibt es noch Reservierungen, er kann nicht gelöscht werden."],
  TABLES_CHANGED: [
    "tablesChanged",
    "Inzwischen hat jemand anderes die Tische geändert. Bitte prüfen und noch einmal speichern.",
  ],
  BUSY: ["busy", "Gerade ist viel los, nichts wurde gespeichert. Bitte noch einmal tippen."],
};
const FIELDS: Record<string, string> = {
  people: "Bitte die Personenzahl prüfen, 1 bis 500.",
  startsAt: "Bitte Tag und Uhrzeit prüfen.",
  name: "Bitte einen Namen eintragen, höchstens 100 Zeichen.",
  phone: "Die Telefonnummer ist zu lang, höchstens 40 Zeichen.",
  note: "Die Notiz ist zu lang, höchstens 200 Zeichen.",
  tableIds: "Bitte die Tische noch einmal wählen, höchstens 20.",
};
interface PluginMeta extends Partial<FreeAnswer> {
  field?: string;
  tableIds?: string[];
  tables?: { name: string; upcoming: number }[];
  reservation?: ReservationRow;
  present?: RoomPlan;
}

/**
 * Other words for a refusal, by the plugin's code, where the usual ones are wrong. `ANSWERED`: a request that was
 * answered or cancelled meanwhile says by whom, in its own words, instead of "changed".
 */
export type RefusalWords = Partial<Record<string, string>> & { ANSWERED?: string };

/** For guests at the door, who have no other time. */
export const WALK_IN_WORDS: RefusalWords = {
  CLOSED: "Gerade ist geschlossen. Gäste lassen sich nur während der Öffnungszeiten setzen.",
  HOLIDAY: "Heute ist Feiertag oder Urlaub eingetragen.",
  TABLE_TAKEN: "Dieser Tisch ist inzwischen vergeben.",
};

export function reservationProblem(error: unknown, now: number, timeZone: string, words: RefusalWords = {}) {
  const { statusCode, cause } = error as { statusCode?: number; cause?: unknown };
  const refuse = (
    reason: ReservationRefusal["reason"],
    statusMessage: string,
    more: Partial<ReservationRefusal> = {},
  ) => createError({ statusCode, statusMessage, data: { reason, ...more } satisfies ReservationRefusal });
  if (isRouteMissing(error as { statusCode?: number })) {
    return refuse("missing", "Dafür ist eine neuere Version des ShopBite-Plugins nötig.");
  }
  const { code = "", meta } = (shopwareError(cause) ?? {}) as { code?: string; meta?: PluginMeta };
  if (code === "SHOPBITE__RESERVATIONS_OFF") return refuse("off", "Reservierungen sind ausgeschaltet.");
  const name = code.replace("SHOPBITE__RESERVATION_", "");
  const known = REFUSALS[name];
  if (!known || !code.startsWith("SHOPBITE__RESERVATION_")) return error;
  const [reason, usual] = known;
  const message = words[name] ?? usual;
  const reservation = meta?.reservation && toReservation(meta.reservation, now, timeZone);
  switch (reason) {
    case "invalid":
      return refuse(reason, FIELDS[meta?.field ?? ""] ?? message, { field: meta?.field });
    case "time":
      return reservation ? refuse("changed", message, { reservation }) : refuse(reason, message);
    case "changed": {
      const answer = answerOf(reservation?.request);
      return refuse(reason, words.ANSWERED && answer ? `${words.ANSWERED} ${answer}.` : message, { reservation });
    }
    case "taken": {
      const { suggestedTableIds = [], freeTables = [], tableIds } = meta ?? {};
      return refuse(reason, message, { tableIds, free: toFreeTables({ suggestedTableIds, freeTables }, timeZone) });
    }
    case "tableInUse": {
      const names = meta?.tables?.map((t) => `${t.name} (${t.upcoming})`).join(", ");
      return refuse(
        reason,
        names
          ? `Hier gibt es noch Reservierungen: ${names}. Löschen geht erst danach. Bitte stattdessen ausschalten, dann kommen keine neuen dazu.`
          : message,
      );
    }
    case "tablesChanged":
      return refuse(reason, message, { plan: meta?.present });
    default:
      return refuse(reason, message);
  }
}

/** A request to the plugin's routes for the shown branch; what it refuses says what to do next. */
export async function reservationApi<T>(
  event: H3Event,
  channel: SalesChannel,
  path: string,
  options: Parameters<typeof adminApi>[2] = {},
  words?: RefusalWords,
): Promise<T> {
  try {
    return await adminApi<T>(event, `/_action/shopbite/reservations/${channel.id}${path}`, options);
  } catch (error) {
    throw reservationProblem(error, Date.now(), channel.timeZone, words);
  }
}

/** Of reservations, rooms and tables. */
export const ReservationId = z.string().regex(/^[0-9a-f]{32}$/);
/** Made by the page once per entry; whatever is sent again with it is stored once. */
export const AttemptId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const optionalText = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max, message)
    .nullable()
    .transform((text) => text || null);
/** What a reservation is made of, for a new entry and a change. */
export const ReservationFields = {
  people: z.number("Bitte die Personenzahl wählen.").int().min(1).max(500, "Höchstens 500 Personen."),
  startsAt: z.iso.datetime({ offset: true, message: "Bitte eine Uhrzeit wählen." }),
  name: z.string().trim().min(1, "Bitte einen Namen eintragen.").max(100, "Der Name ist zu lang."),
  phone: optionalText(40, "Die Telefonnummer ist zu lang, höchstens 40 Zeichen."),
  note: optionalText(200, "Die Notiz ist zu lang, höchstens 200 Zeichen."),
  tableIds: z.array(ReservationId).min(1).max(20, "Höchstens 20 Tische."),
};
/** Anything but a day is no day: then it is today's. */
export const ReservationDayQuery = z.object({
  day: z.iso
    .date()
    .refine((day) => day >= "2000" && day < "3000")
    .optional()
    .catch(undefined),
});

export async function loadReservationSettings(event: H3Event, channel: SalesChannel): Promise<ReservationSettings> {
  try {
    return toSettings(await reservationApi<SettingsAnswer>(event, channel, "/settings"), channel.timeZone);
  } catch (error) {
    if ((error as { data?: ReservationRefusal }).data?.reason === "missing") return NO_BOOK;
    throw error;
  }
}

/** The days, both included. The plugin has at most 62 in one answer. */
export const loadDays = (event: H3Event, channel: SalesChannel, from: string, until = from) =>
  reservationApi<DaysAnswer>(event, channel, `?day=${from}&until=${until}`);

/** A day with its neighbours, whose opening hours can reach into its plan; the plugin knows the years 2000 to 2999. */
export function loadAround(event: H3Event, channel: SalesChannel, day: string) {
  const [before, after] = [addDays(day, -1), addDays(day, 1)];
  return loadDays(event, channel, before < "2000" ? day : before, after > "3" ? day : after);
}

/** Yesterday, which may still run, and today by the calendar; with some days ahead. */
export async function loadToday(event: H3Event, channel: SalesChannel, now: number, ahead = 0) {
  const calendarDay = dateOf(dayOf(now, channel.timeZone));
  const answer = await loadDays(event, channel, addDays(calendarDay, -1), addDays(calendarDay, ahead));
  return { answer, today: todayOf(answer.days[0], now, channel.timeZone) };
}

/** Branches whose plugin does not know requests, until when that counts: an update shows after five minutes. */
const withoutRequests = new Map<string, number>();
const MISSING_FOR = 5 * MINUTE;
/** What guests wait for; null with a plugin that does not know it, which is not asked again with every reading. */
export async function loadRequests(event: H3Event, channel: SalesChannel, now: number) {
  if ((withoutRequests.get(channel.id) ?? 0) > now) return null;
  try {
    const answer = await reservationApi<RequestsAnswer>(event, channel, "/requests");
    withoutRequests.delete(channel.id);
    return answer;
  } catch (error) {
    if ((error as { data?: ReservationRefusal }).data?.reason !== "missing") throw error;
    withoutRequests.set(channel.id, now + MISSING_FOR);
    return null;
  }
}

/**
 * The requests in the order of the page: whose table is given back first, then those whose time has run out by their
 * visit, because nothing is held for them any more. The days are read after them, so they can know more: what was
 * answered in between waits no longer, and what was changed is shown as it is now.
 */
const byUrgency = (a: ReservationRow, b: ReservationRow) =>
  Number(a.state === "expired") - Number(b.state === "expired") ||
  (a.state === "expired" ? 0 : Date.parse(a.request?.holdUntil ?? "") - Date.parse(b.request?.holdUntil ?? "")) ||
  Date.parse(a.startsAt) - Date.parse(b.startsAt);
export const stillWaiting = (requests: ReservationRow[] | null, known: ReservationRow[]) =>
  requests &&
  requests
    .map((r) => known.find((k) => k.id === r.id && k.revision > r.revision) ?? r)
    .filter((r) => r.state === "requested" || r.state === "expired")
    .sort(byUrgency);

/** `asked=<id>@<day>`, as often as the page has shown requests: they wait no longer when they are not in the answer. */
export const AskedQuery = z
  .preprocess((v) => (v === undefined ? [] : [v].flat()), z.array(z.string().regex(/^[0-9a-f]{32}@2\d{3}-\d\d-\d\d$/)))
  .transform((list) => list.slice(0, 30).map((entry) => ({ id: entry.slice(0, 32), day: entry.slice(33) })))
  .catch([]);
/**
 * What became of requests that the page has shown and that wait no longer. The plugin has no route for one reservation,
 * so they are looked for on their days. Not found: moved to another day in the same moment, or deleted; the page says
 * only that it was answered.
 */
export async function answeredOf(
  event: H3Event,
  channel: SalesChannel,
  asked: { id: string; day: string }[],
  requests: ReservationRow[] | null,
  known: ReservationRow[],
): Promise<ReservationRow[]> {
  const gone = asked.filter(({ id }) => !requests?.some((r) => r.id === id));
  const isKnown = ({ id }: { id: string }) => known.some((r) => r.id === id);
  const days = [...new Set(gone.filter((g) => !isKnown(g)).map(({ day }) => day))];
  const others = await Promise.all(days.map((day) => loadDays(event, channel, day)));
  const all = [...known, ...others.flatMap(({ reservations }) => reservations)];
  return gone.flatMap(({ id }) => all.find((r) => r.id === id) ?? []);
}
