import type { H3Event } from "h3";
import { z } from "zod";
import type {
  FreeTables,
  Reservation,
  ReservationDay,
  ReservationMode,
  ReservationPhase,
  ReservationRefusal,
  ReservationSettings,
  ReservationStep,
  ReservationTimes,
  RoomPlan,
  TableNow,
  VisitDuration,
} from "#shared/types/backoffice";
import { DAY, dayOf, MINUTE } from "./orderingPause";
import { dateOf, dayLabel, momentLabel, timeLabel } from "./preorders";
import type { SalesChannel } from "./salesChannel";

/**
 * The reservation book: the ShopBite plugin decides (its README, "Table reservations"), this file only puts its answers
 * into words. It never says whether a table is free for a visit or a step possible; it says what is so at this moment.
 *
 * Where a reservation stands (`phaseOf`), first match, and the steps in the order of the buttons. A step shows only when
 * the plugin names it too; `main` of them are always visible (`shared/utils/reservations.ts`), the others behind "Mehr":
 *
 * | state     | and now                            | phase     | said                             | steps, the likely one first   |
 * | --------- | ---------------------------------- | --------- | -------------------------------- | ----------------------------- |
 * | confirmed | more than an hour before the start | expected  |                                  | seat*, change, cancel         |
 * | confirmed | less than an hour before           | expected  | "In 25 Min."                     | seat, change, cancel          |
 * | confirmed | from the start on                  | due       | "Jetzt erwartet"                 | seat, change, no-show, cancel |
 * | confirmed | 10 minutes after the start**       | late      | "Seit 20 Min. überfällig"        | seat, no-show, change, cancel |
 * | confirmed | after the planned end              | missed    | "Zeit vorbei, nicht abgehakt"    | no-show, seat, change, cancel |
 * | seated    | until the planned end              | seated    | "Am Tisch bis etwa 21:00"        | free, change, no-show         |
 * | seated    | up to 3 hours after it             | over      | "Länger als geplant (21:00)"     | free, change, no-show         |
 * | seated    | later, nobody has said they left   | gone      | "War da"                         |                               |
 * | seated    | freed                              | gone      | "Gegangen um 20:50"              |                               |
 * | no_show   |                                    | noShow    | "Nicht gekommen"                 | seat                          |
 * | cancelled |                                    | cancelled | "Storniert"                      |                               |
 * | any other | (a newer plugin)                   | other     | "Bitte Backoffice aktualisieren" | what the plugin names         |
 *
 * `**` or after the entry, when that was later: "Jetzt" starts on the quarter it is in (`toTimes`), and guests at the door
 * are not late. A reservation that is changed to "Jetzt" was entered before, so it can read as late at once; accepted.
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
 * | none                        | free     | "frei bis 19:30" (the next reservation of the day), else "frei"   |
 *
 * A table that is switched off shows only while it is taken.
 */
const LATE_AFTER = 10 * MINUTE;
const SOON = 60 * MINUTE;
const SEAT_FROM = 12 * 60 * MINUTE;
const STILL_SEATED = 3 * 60 * MINUTE;

const STEPS: Record<ReservationPhase, ReservationStep[]> = {
  expected: ["seat", "change", "cancel"],
  due: ["seat", "change", "no-show", "cancel"],
  late: ["seat", "no-show", "change", "cancel"],
  missed: ["no-show", "seat", "change", "cancel"],
  seated: ["free", "change", "no-show"],
  over: ["free", "change", "no-show"],
  gone: [],
  noShow: ["seat"],
  cancelled: [],
  other: ["seat", "free", "change", "no-show", "cancel"],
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
  suggestedTableIds: string[];
  freeTables: (TableRow & { minPeople: number; maxPeople: number; fits: boolean; stillSeated: string | null })[];
}
export interface SettingsAnswer {
  reservations: string;
  durations: VisitDuration[];
  deleteAfterDays: number;
  deletion: { lastRunAt: string | null; overdue: boolean };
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
      return `Seit ${span(now - waitedSince(row))} überfällig`;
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
    case "cancelled":
      return `Storniert${row.stateChangedAt ? ` am ${momentLabel(Date.parse(row.stateChangedAt), timeZone)}` : ""}${by}`;
    default:
      return "Unbekannter Stand, bitte das Backoffice aktualisieren";
  }
}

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

export function toReservation(row: ReservationRow, now: number, timeZone: string, today?: string): Reservation {
  const phase = phaseOf(row, now);
  const start = Date.parse(row.startsAt);
  const { time, note, clock } = clockOf(start, row.day, timeZone);
  const mayShow = (step: ReservationStep) =>
    row.steps.includes(step) && !(step === "seat" && phase === "expected" && start - now > SEAT_FROM);
  return {
    id: row.id,
    revision: row.revision,
    phase,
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
      const { id, name } = table;
      if (!taken) {
        if (!table.active || !room.active) return [];
        const next = here.find(({ phase }) => phase === "expected");
        const said = next ? `frei bis ${at(next.row.startsAt)}` : "frei";
        return [{ id, name, room: room.name, use: "free", guest: null, said }];
      }
      const { row, phase } = taken;
      const [use, said] =
        phase === "seated"
          ? (["seated", `besetzt bis ${at(row.endsAt)}`] as const)
          : phase === "over"
            ? (["over", `noch besetzt, geplant bis ${at(row.endsAt)}`] as const)
            : (["reserved", `reserviert seit ${at(row.startsAt)}`] as const);
      return [{ id, name, room: room.name, use, guest: row.name, said }];
    }),
  );
}

/** The page of a day; `plan` only for today. */
export function toReservationDay(
  answer: DaysAnswer,
  day: string,
  today: string,
  plan: RoomPlan | null,
  now: number,
  timeZone: string,
): ReservationDay {
  const isToday = day === today;
  const row = answer.days.find((d) => d.day === day);
  const all = answer.reservations.map((r) => toReservation(r, now, timeZone, today));
  const hours = row && !row.holiday ? servicesOf(row).sort((a, b) => a.opens - b.opens) : [];
  return {
    day,
    label: dayLabel(Date.parse(day), "UTC"),
    isToday,
    isPast: day < today,
    previous: addDays(day, -1),
    next: addDays(day, 1),
    holiday: !!row?.holiday,
    hours: hours.map((s) => `${timeLabel(s.opens, timeZone)} bis ${timeLabel(s.closes, timeZone)}`).join(" und "),
    reservations: all.filter((r) => r.day === day || (isToday && r.fromYesterday)),
    tables: isToday && plan ? tablesNow(plan, answer.reservations, now, timeZone) : [],
  };
}

const QUARTER = 15 * MINUTE;

/**
 * The times of a day to choose from: the opening and every quarter of an hour until the closing, those ahead only. The
 * plugin takes any minute, and checks it again.
 */
export function toTimes(row: DayRow, today: string, now: number, timeZone: string): ReservationTimes {
  const services = row.holiday ? [] : servicesOf(row);
  const starts = services
    .flatMap(({ opens, closes }) => {
      const quarters = [opens];
      for (let at = (Math.floor(opens / QUARTER) + 1) * QUARTER; at < closes; at += QUARTER) quarters.push(at);
      return quarters;
    })
    .filter((at, i, all) => at >= now && all.indexOf(at) === i)
    .sort((a, b) => a - b);
  const times = starts.map((at) => {
    const { time, note, clock } = clockOf(at, row.day, timeZone);
    return { startsAt: new Date(at).toISOString(), label: note ? `${time} (${note})` : time, clock };
  });
  const running = services.find((s) => s.opens <= now && now < s.closes);
  // on the quarter like every other time, so that the table is free again on one; it is taken from now on all the same
  const start = running && Math.max(running.opens, Math.floor(now / QUARTER) * QUARTER);
  return {
    day: row.day,
    label: dayLabel(Date.parse(row.day), "UTC"),
    isToday: row.day === today,
    today,
    tomorrow: addDays(today, 1),
    closed:
      row.day < today
        ? "past"
        : row.holiday
          ? "holiday"
          : !row.services.length
            ? "closed"
            : times.length || running
              ? null
              : "over",
    times,
    now: start ? { startsAt: new Date(start).toISOString(), label: `Jetzt (${timeLabel(start, timeZone)})` } : null,
  };
}

export const toFreeTables = ({ suggestedTableIds, freeTables }: FreeAnswer): FreeTables => ({
  suggested: suggestedTableIds,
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
  // more values may follow, all of them keep the book
  mode: answer.reservations === "off" ? "off" : "book",
  durations: answer.durations.map(({ upToPeople, minutes }) => ({ upToPeople, minutes })),
  deleteAfterDays: answer.deleteAfterDays,
  lastDeletion: answer.deletion.lastRunAt && momentLabel(Date.parse(answer.deletion.lastRunAt), timeZone),
  deletionOverdue: answer.deletion.overdue,
});

/** A shop whose plugin does not know reservations. */
export const NO_BOOK: ReservationSettings = {
  mode: "missing" satisfies ReservationMode,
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

/** Other words for a refusal, by the plugin's code, where the usual ones are wrong. */
export type RefusalWords = Partial<Record<keyof typeof REFUSALS, string>>;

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
    case "changed":
      return refuse(reason, message, { reservation });
    case "taken": {
      const { suggestedTableIds = [], freeTables = [], tableIds } = meta ?? {};
      return refuse(reason, message, { tableIds, free: toFreeTables({ suggestedTableIds, freeTables }) });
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

/** Yesterday, which may still run, and today by the calendar. */
export async function loadToday(event: H3Event, channel: SalesChannel, now: number) {
  const calendarDay = dateOf(dayOf(now, channel.timeZone));
  const answer = await loadDays(event, channel, addDays(calendarDay, -1), calendarDay);
  return { answer, today: todayOf(answer.days[0], now, channel.timeZone) };
}
