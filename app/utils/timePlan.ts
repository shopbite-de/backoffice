import type { ClosedTime, DayTable, PlanMinute, PlanView, Reservation } from "#shared/types/backoffice";

/*
 * Where things are on the plan of a day. Everything is counted in minutes of its axis (`PlanMinute`) and drawn in per
 * cent of the view, so nothing here knows a time of day; the server has made every text and every moment.
 */

export type PlanSlot = PlanView["slots"][number];
/** A place from which on a table is free, with the times a new visit can begin there. */
export interface Gap {
  kind: "gap";
  key: string;
  from: PlanMinute;
  to: PlanMinute;
  slots: PlanSlot[];
}
export interface Bar {
  kind: "bar";
  key: string;
  reservation: Reservation;
  from: PlanMinute;
  to: PlanMinute;
  /** it goes on before or after what is shown */
  isCut: { start: boolean; end: boolean };
  /** its text may go on beyond a short bar, until the next thing on the table */
  textTo: PlanMinute;
  /** no room for more than the name and a number */
  isShort: boolean;
}
export type RowItem = Bar | Gap;

/** What a form that is being filled in shows on the plan. */
export interface VisitPreview {
  day: string;
  /** the part of the day its time is in, by its name */
  part?: string;
  tableIds: string[];
  from: PlanMinute | null;
  to: PlanMinute | null;
  label: string;
}

/** minutes; the bar of a shorter visit has no room for its name */
const SHORT = 45;
/** minutes behind a short bar that are worth it for its text to leave the bar */
const ROOM = 60;
/** Nobody comes for less, and a finger does not hit it. */
const SHORTEST_GAP = 30;
const HALF_HOUR = 30;

/**
 * The bars of a table and the gaps between them, in their order.
 *
 * | what                        | is on the row                                                                         |
 * | --------------------------- | ------------------------------------------------------------------------------------- |
 * | a visit                     | from its start to its end; the plugin never gives a table away twice                  |
 * | guests who stay longer      | to its planned end; behind it hatched until now (`stays`), below whoever is next      |
 * | a request that waits        | the same, in a look of its own: it holds the table                                    |
 * | not come, cancelled,        | nothing, the table is free                                                            |
 * | declined, not answered      |                                                                                       |
 * | nothing, ahead of now       | a gap, when a visit can begin in it and it is half an hour or longer                  |
 * | nothing, in the past        | nothing                                                                               |
 */
export function rowOf(table: DayTable, reservations: Reservation[], view: PlanView, now: PlanMinute | null): RowItem[] {
  const visits = reservations
    .filter((r) => takesTable(r) && r.tables.some((t) => t.id === table.id))
    .filter((r) => r.from < view.to && Math.max(r.to, r.stays ?? 0) > view.from)
    .sort((a, b) => a.from - b.from);
  const items: RowItem[] = [];
  let free = Math.max(view.from, now ?? view.from);
  const addGap = (to: PlanMinute, key: string) => {
    const slots = view.slots.filter((s) => s.at >= free && s.at < to);
    if (table.active && slots.length && to - free >= SHORTEST_GAP)
      items.push({ kind: "gap", key: `${table.id}-${key}`, from: free, to, slots });
  };
  visits.forEach((reservation, i) => {
    addGap(Math.min(reservation.from, view.to), reservation.id);
    const from = Math.max(reservation.from, view.from);
    const to = Math.min(reservation.to, view.to);
    const next = Math.min(visits[i + 1]?.from ?? view.to, view.to);
    items.push({
      kind: "bar",
      key: `${table.id}-${reservation.id}-bar`,
      reservation,
      from: Math.min(from, view.to - 1),
      to: Math.max(to, from + 1),
      isCut: { start: reservation.from < view.from, end: reservation.to > view.to },
      isShort: to - from <= SHORT,
      textTo: to - from <= SHORT && next - to >= ROOM ? next : to,
    });
    free = Math.max(free, reservation.to, reservation.stays ?? 0);
  });
  addGap(view.to, "end");
  return items;
}

/** The time a finger means: the half hour it is in, or the first time of the gap. */
export function slotAt({ slots }: Pick<Gap, "slots">, at: PlanMinute): PlanSlot {
  const halves = slots.filter((s) => /:[03]0$/.test(s.label));
  return halves.findLast((s) => s.at <= at) ?? slots[0]!;
}
/** The half hours of a gap, for the keyboard, with its first time. */
export const stopsOf = ({ slots }: Pick<Gap, "slots">) =>
  slots.filter((s, i) => i === 0 || (s.at - slots[0]!.at >= HALF_HOUR / 2 && /:[03]0$/.test(s.label)));

type Span = Pick<ClosedTime, "from" | "to">;
/** "geschlossen von 14:30 bis 17:00 und ab 23:00 Uhr" */
export const closedLabel = (closed: ClosedTime[]) => `geschlossen ${closed.map((c) => c.label).join(" und ")} Uhr`;
/**
 * What the hatching under a bar or a gap says, in words.
 *
 * | it is                              | says                             |
 * | ---------------------------------- | -------------------------------- |
 * | in the opening hours               | nothing                          |
 * | in a closed time from end to end   | "außerhalb der Öffnungszeiten"   |
 * | partly in one or more              | "geschlossen ab 23:00 Uhr"       |
 */
export function closedWords({ from, to }: Span, closed: ClosedTime[]): string {
  const under = closed.filter((c) => c.from < to && c.to > from);
  if (!under.length) return "";
  return under.some((c) => c.from <= from && c.to >= to) ? "außerhalb der Öffnungszeiten" : closedLabel(under);
}
/** Where the word stands in a closed time: beside the label of now, on the side with more room; null = nowhere. */
export function signIn({ from, to }: Span, now: PlanMinute | null, room: number): Span | null {
  if (now === null || now + room <= from || now - room >= to) return { from, to };
  const [before, after] = [
    { from, to: now - room },
    { from: now + room, to },
  ];
  const longer = before.to - before.from > after.to - after.from ? before : after;
  return longer.to > longer.from ? longer : null;
}

/** How a reservation looks: never the colour alone, `said` or an icon says the same. */
export type Look = "asked" | "booked" | "seated" | "late" | "past";
export const lookOf = ({ phase, steps }: Pick<Reservation, "phase" | "steps">): Look =>
  phase === "asked" || awaitsAnswer({ phase, steps })
    ? "asked"
    : phase === "seated" || phase === "over"
      ? "seated"
      : phase === "late" || phase === "missed"
        ? "late"
        : isFinished({ phase, steps })
          ? "past"
          : "booked";
export const LOOKS: Record<Look, string> = {
  // not filled yet: nobody has said yes
  asked: "border-dashed border-booked-line bg-card",
  booked: "border-booked-line bg-booked",
  seated: "border-seated-line bg-seated",
  late: "border-late-line bg-late",
  past: "border-border bg-muted text-muted-foreground",
};
