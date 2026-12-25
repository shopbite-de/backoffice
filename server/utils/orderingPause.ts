/**
 * "Bis heute Abend": when a pause of online ordering ends, computed here from the opening hours
 * and the shop's time zone, never from the browser's clock. Reads intervals like the plugin's
 * `OrderingWindow` (shopware-plugin), which decides when guests can order.
 */
export const DEFAULT_TIME_ZONE = "Europe/Berlin";

export interface Interval {
  dayOfWeek: number; // 1 = Montag … 7 = Sonntag
  openingTime: string;
  closingTime: string;
}

/** The sales channel's `businessTimeZone` (Shopware 6.7.13+), else Europe/Berlin like the plugin. */
export function shopTimeZone(configured: unknown): string {
  if (typeof configured !== "string" || !configured) return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: configured });
    return configured;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

/** Wall clock of the zone, written as if it were UTC, so days and minutes can be added safely. */
function wallClock(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/**
 * The instant of a wall clock time, as PHP resolves it: a time that occurs twice (clock set back)
 * is the first one, a time that is skipped (clock set forward) moves on by the skipped hour.
 */
function instantOf(wall: number, timeZone: string): number {
  const offsetAround = (instant: number) => wallClock(instant, timeZone) - instant;
  const before = wall - offsetAround(wall - DAY);
  const after = wall - offsetAround(wall + DAY);
  if (wallClock(before, timeZone) === wall || wallClock(after, timeZone) !== wall) return before;
  return after;
}

/** Minutes since midnight of "HH:MM" ("24:00" included), null for anything else. */
function minutesOf(time: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) > 59 || minutes > 24 * 60 ? null : minutes;
}

/** Closing instants of a day's intervals; closing at or before opening means the next day. */
function closings(hours: Interval[], day: number, timeZone: string): number[] {
  const dayOfWeek = new Date(day).getUTCDay() || 7;
  return hours.flatMap((h) => {
    const opening = minutesOf(h.openingTime);
    const closing = minutesOf(h.closingTime);
    if (h.dayOfWeek !== dayOfWeek || opening === null || closing === null) return [];
    const start = instantOf(day + opening * MINUTE, timeZone);
    const end = instantOf(day + closing * MINUTE, timeZone);
    return [end > start ? end : instantOf(day + DAY + closing * MINUTE, timeZone)];
  });
}

/**
 * The end of today's last opening interval in the shop's time zone, or midnight when today has none
 * left. While an interval of yesterday still runs (after midnight), "tonight" is that one.
 *
 * Left out: the plugin does not count yesterday's interval when yesterday was a holiday. Staff may not
 * read holidays, and the case only makes a pause started in those few hours end when that interval closes.
 */
export function endOfTonight(hours: Interval[], timeZone: string, now: Date): Date {
  const wall = wallClock(now.getTime(), timeZone);
  const today = wall - (wall % DAY);
  const ahead = (day: number) => closings(hours, day, timeZone).filter((end) => end > now.getTime());
  const running = ahead(today - DAY);
  const ends = running.length ? running : ahead(today);
  return new Date(ends.length ? Math.max(...ends) : instantOf(today + DAY, timeZone));
}

/** "22:00", "Mitternacht", "morgen 02:00" or "Samstag 02:00", in the shop's time zone. */
export function pauseEndLabel(end: Date, timeZone: string, now: Date): string {
  const wall = wallClock(end.getTime(), timeZone);
  const today = Math.floor(wallClock(now.getTime(), timeZone) / DAY);
  if (wall === (today + 1) * DAY) return "Mitternacht";
  // `wall` is already the shop's wall clock
  const time = new Date(wall).toISOString().slice(11, 16);
  const daysAhead = Math.floor(wall / DAY) - today;
  if (daysAhead === 0) return time;
  if (daysAhead === 1) return `morgen ${time}`;
  return `${new Intl.DateTimeFormat("de-DE", { weekday: "long", timeZone: "UTC" }).format(wall)} ${time}`;
}
