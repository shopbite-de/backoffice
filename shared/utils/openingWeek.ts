import type { OpeningInterval } from "../types/backoffice";

/**
 * The week of "Öffnungszeiten": what can be entered, for the page and for the route that writes it. How guests are
 * served by it is said in server/utils/orderingPause.ts. A night is stored as one row of the day it begins on, which
 * every version of the plugin and the storefront reads as one night.
 *
 * | the closing time                      | what the page says at the row                      | a save                        |
 * | ------------------------------------- | -------------------------------------------------- | ----------------------------- |
 * | after the opening                     | nothing, as ever                                   | stored                        |
 * | before the opening, 06:00 at the most | until then on the next day, with its name          | stored as one row             |
 * | before the opening, later than 06:00  | until then on the next day, and asks whether that  | stored as one row             |
 * |                                       | is right                                           |                               |
 * | 00:00 (24:00 cannot be typed)         | until midnight                                     | stored as 00:00               |
 * | equal to the opening, 00:00 too       | nothing before the save                            | refused; around the clock is  |
 * |                                       |                                                    | entered as 00:00 to 23:59     |
 * | one of the two times is missing       |                                                    | refused                       |
 *
 * | two rows                                                      | a save                                        |
 * | ------------------------------------------------------------- | --------------------------------------------- |
 * | touch: 11:00 to 15:00 and 15:00 to 22:00, or a night in two   | stored                                        |
 * | rows, to 00:00 or 24:00 and from 00:00 on the next day        |                                               |
 * | overlap: of one day, of a night and the next day, of Sunday   | refused with both                             |
 * | night and Monday                                              |                                               |
 *
 * | a stored row, for example from the Administration   | the page                         | a save                       |
 * | --------------------------------------------------- | -------------------------------- | ---------------------------- |
 * | that nobody has changed                             | shows it                         | does not write it            |
 * | to 24:00                                            | shows 00:00, "bis Mitternacht"   | the same; 00:00 once changed |
 * | 00:00 to 24:00, or closes when it opens             | says that it is 24 hours         | the same                     |
 * | 00:00 to 24:00, copied to other days                | says it there too                | stored there as 00:00 to     |
 * |                                                     |                                  | 24:00                        |
 * | overlaps with another stored one                    | names both at once               | goes through for other rows  |
 * | with a time that the fields cannot show             | names it, with "Entfernen"       | stays until it is removed    |
 * | of no day of the week                               | does not know it                 | stays                        |
 *
 * A save replaces the week, so it says what the page has shown (`was`):
 *
 * | what is stored when it arrives         | what happens                                                                |
 * | -------------------------------------- | --------------------------------------------------------------------------- |
 * | the wanted week already                | nothing is written, it is saved, and the storefronts are emptied again: the |
 * |                                        | answer to the first try was lost, or a storefront did not answer it         |
 * | what the page has shown                | only the rows that differ are written                                       |
 * | anything else: somebody else has saved | 409 with what is stored now. The page shows it on the days the person has   |
 * |                                        | not changed, keeps the entry on the others, and the next save starts there  |
 */
const DAY = 24 * 60;
const WEEK = 7 * DAY;
/** A closing time of the next day after this one may be a typing mistake. */
const NIGHT_ENDS = 6 * 60;

export const WEEKDAYS = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];
const dayName = (dayOfWeek: number) => WEEKDAYS[(dayOfWeek - 1) % 7]!;

/** Minutes since midnight of "HH:MM" ("24:00" included), null for anything else. */
export function minutesOf(time: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) > 59 || minutes > DAY ? null : minutes;
}

/** Whether the time fields can show the row. */
export const isEditable = ({ openingTime, closingTime }: OpeningInterval) =>
  minutesOf(openingTime) !== null && openingTime !== "24:00" && minutesOf(closingTime) !== null;

export const isSameRow = (a: OpeningInterval, b: OpeningInterval) =>
  a.dayOfWeek === b.dayOfWeek && a.openingTime === b.openingTime && a.closingTime === b.closingTime;

/** The rows that are not among the others; one that is there twice needs two of them. */
export function rowsWithout<T extends OpeningInterval>(rows: T[], others: OpeningInterval[]): T[] {
  const left = [...others];
  return rows.filter((row) => {
    const at = left.findIndex((other) => isSameRow(row, other));
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}
export const isSameWeek = (a: OpeningInterval[], b: OpeningInterval[]) =>
  a.length === b.length && !rowsWithout(a, b).length;

/** What stands below the times, null = nothing to say. One line on a phone (390 px): its place is reserved. */
export function closingHint(row: OpeningInterval, isStored: boolean): string | null {
  const opens = minutesOf(row.openingTime);
  const closes = minutesOf(row.closingTime);
  if (opens === null || closes === null) return null;
  const isMidnight = closes % DAY === 0;
  // 24:00 cannot be typed, so it was stored, here or on the day it was copied from
  if (opens === 0 && isMidnight) return isStored || closes === DAY ? "24 Stunden geöffnet" : null;
  if (isMidnight) return "bis Mitternacht";
  if (closes > opens) return null;
  const until = `bis ${row.closingTime} am nächsten Tag`;
  if (closes === opens) return isStored ? `24 Stunden, ${until}` : null;
  return isUnusual(row, isStored) ? `${until}, stimmt das?` : `${until} (${dayName(row.dayOfWeek + 1)})`;
}
/** Probably a typing mistake: 18:00 to 10:00. */
export function isUnusual({ openingTime, closingTime }: OpeningInterval, isStored: boolean): boolean {
  const closes = minutesOf(closingTime) ?? 0;
  return !isStored && closes > NIGHT_ENDS && closes < (minutesOf(openingTime) ?? 0);
}

export interface WeekProblem {
  /** the days it is about, 1 = Montag */
  days: number[];
  text: string;
  /** false = it is stored like that, and the save has nothing to do with it */
  refused: boolean;
}

/** Why a week cannot be saved, and what is wrong with the stored one. */
export function problemsOf(week: OpeningInterval[], stored: OpeningInterval[]): WeekProblem[] {
  const entered = new Set(rowsWithout(week, stored));
  const problems: WeekProblem[] = [];
  const spans = week.flatMap((row) => {
    const { dayOfWeek, openingTime } = row;
    const refuse = (text: string) => {
      problems.push({ days: [dayOfWeek], text, refused: true });
      return [];
    };
    const isNew = entered.has(row);
    if (!isEditable(row)) return isNew ? refuse(`${dayName(dayOfWeek)}: Bitte beide Zeiten eintragen.`) : [];
    const opens = minutesOf(openingTime)!;
    const closes = minutesOf(row.closingTime)!;
    if (isNew && opens === closes)
      return refuse(
        `${dayName(dayOfWeek)} öffnet und schließt um ${openingTime}. Für rund um die Uhr bitte 00:00 bis 23:59 eintragen.`,
      );
    return [{ row, isNew, start: (dayOfWeek - 1) * DAY + opens, length: closes - opens + (closes <= opens ? DAY : 0) }];
  });
  type Span = (typeof spans)[number];
  // the week goes round: Monday comes after Sunday
  const startsIn = (a: Span, b: Span) => (b.start - a.start + WEEK) % WEEK < a.length;
  spans.forEach((one, i) => {
    for (const other of spans.slice(i + 1)) {
      const [a, b] = startsIn(one, other) ? [one, other] : [other, one];
      if (!startsIn(a, b)) continue;
      const isOneDay = a.row.dayOfWeek === b.row.dayOfWeek;
      problems.push({
        days: [a.row.dayOfWeek, b.row.dayOfWeek],
        text: `${dayName(a.row.dayOfWeek)} ${times(a.row)} und ${isOneDay ? "" : `${dayName(b.row.dayOfWeek)} `}${times(b.row)} überschneiden sich.`,
        refused: a.isNew || b.isNew,
      });
    }
  });
  return problems;
}
const times = ({ openingTime, closingTime }: OpeningInterval) => `${openingTime} bis ${closingTime}`;

/** The days on which one week differs from the other, 1 = Montag. */
export const changedDays = (week: OpeningInterval[], other: OpeningInterval[]) =>
  WEEKDAYS.map((_, i) => i + 1).filter((day) => {
    const of = (rows: OpeningInterval[]) => rows.filter(({ dayOfWeek }) => dayOfWeek === day);
    return !isSameWeek(of(week), of(other));
  });

/** "Montag 11:00 bis 21:00, Dienstag Ruhetag": what is stored on these days. */
export const weekInWords = (week: OpeningInterval[], days: number[]) =>
  days
    .map((day) => {
      const rows = week.filter(({ dayOfWeek }) => dayOfWeek === day);
      return `${dayName(day)} ${rows.map(times).join(" und ") || "Ruhetag"}`;
    })
    .join(", ");
