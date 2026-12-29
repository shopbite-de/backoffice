/**
 * When the shop serves, in its own time zone and never by the browser's clock, and the end of "Bis heute Abend".
 * The backoffice's only reading of opening hours and holidays: that of the plugin's `OrderingWindow`
 * (shopware-plugin), which decides when guests can order. `openingStatus.ts` says from it whether the shop is open.
 */
export const DEFAULT_TIME_ZONE = "Europe/Berlin";

export interface Interval {
  dayOfWeek: number; // 1 = Montag … 7 = Sonntag
  openingTime: string;
  closingTime: string;
}

/** What guests are told, too (`loadSchedule`). */
export interface Schedule {
  hours: Interval[];
  /** whole days "YYYY-MM-DD" in the shop's time zone, both included */
  holidays: { start: string; end: string }[];
  timeZone: string;
}

/** A stretch of service; `start` and `end` are instants, `opens` the time as entered. */
export interface Service {
  start: number;
  end: number;
  opens: string;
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

export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;

/**
 * The instant of a wall clock time, as PHP resolves it: a time that occurs twice (clock set back)
 * is the first one, a time that is skipped (clock set forward) moves on by the skipped hour.
 */
export function instantOf(wall: number, timeZone: string): number {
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

/** A row that `servicesFrom` would leave out in silence says neither open nor closed. */
export const isReadable = ({ dayOfWeek, openingTime, closingTime }: Interval) =>
  [1, 2, 3, 4, 5, 6, 7].includes(dayOfWeek) && minutesOf(openingTime) !== null && minutesOf(closingTime) !== null;

/** Midnight of the shop's day, as a wall clock. */
export function dayOf(instant: number, timeZone: string): number {
  const wall = wallClock(instant, timeZone);
  return wall - (wall % DAY);
}

export function isHoliday({ holidays }: Schedule, day: number): boolean {
  const date = new Date(day).toISOString().slice(0, 10);
  return holidays.some(({ start, end }) => start <= date && date <= end);
}

/** The services that start on a day, the earliest first; closing at or before opening means the next day. */
export function servicesFrom(schedule: Schedule, day: number): Service[] {
  if (isHoliday(schedule, day)) return [];
  const { hours, timeZone } = schedule;
  const dayOfWeek = new Date(day).getUTCDay() || 7;
  return hours
    .flatMap((h) => {
      const opening = minutesOf(h.openingTime);
      const closing = minutesOf(h.closingTime);
      if (h.dayOfWeek !== dayOfWeek || opening === null || closing === null) return [];
      const start = instantOf(day + opening * MINUTE, timeZone);
      const end = instantOf(day + closing * MINUTE, timeZone);
      return [
        {
          start,
          end: end > start ? end : instantOf(day + DAY + closing * MINUTE, timeZone),
          opens: h.openingTime,
        },
      ];
    })
    .sort((a, b) => a.start - b.start);
}

/** What the shop serves on a day: nothing on a holiday, else also what yesterday's services have after midnight. */
export function servicesOn(schedule: Schedule, day: number): Service[] {
  if (isHoliday(schedule, day)) return [];
  const midnight = instantOf(day, schedule.timeZone);
  return [...servicesFrom(schedule, day - DAY).filter(({ end }) => end > midnight), ...servicesFrom(schedule, day)];
}

/** Whether "Bis heute Abend" has an evening to wait for: a service of today runs or is still to come. */
export const hasServiceLeft = (schedule: Schedule, now: Date) =>
  servicesOn(schedule, dayOf(now.getTime(), schedule.timeZone)).some(({ end }) => end > now.getTime());

/**
 * The end of today's last service in the shop's time zone, or midnight when today has none left. While a service of
 * yesterday still runs (after midnight), "tonight" is that one.
 */
export function endOfTonight(schedule: Schedule, now: Date): Date {
  const { timeZone } = schedule;
  const today = dayOf(now.getTime(), timeZone);
  const midnight = instantOf(today, timeZone);
  const ahead = servicesOn(schedule, today).filter(({ end }) => end > now.getTime());
  const running = ahead.filter(({ start }) => start < midnight);
  const ends = (running.length ? running : ahead).map(({ end }) => end);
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
