import type { H3Event } from "h3";
import type { AfterPause, OpeningStatus } from "#shared/types/backoffice";
import { DAY, dayOf, instantOf, isHoliday, MINUTE, servicesFrom, servicesOn, type Schedule } from "./orderingPause";
import type { SalesChannel } from "./salesChannel";

/**
 * Whether the shop is open, as the storefront tells its guests, for the ordering card of "Heute". The pause switch is
 * kept apart from it: every state here can also be paused.
 *
 * | the shop's clock                              | open | reason       | orders are taken                       |
 * | --------------------------------------------- | ---- | ------------ | -------------------------------------- |
 * | in a service, its closing minute included     | yes  |              | while one can be ready before an end   |
 * | after midnight in yesterday's service         | yes  |              | the same                               |
 * | the same, and yesterday was a holiday         | no   | as below     | as below                               |
 * | today is a holiday, also with such a service  | no   | `holiday`    | no                                     |
 * | no service starts today                       | no   | `closingDay` | no                                     |
 * | before opening, between two services          | no   | `hours`      | yes, for later today                   |
 * | after closing                                 | no   | `hours`      | no                                     |
 *
 * An order has to be ready by the last time the storefront offers in a service: they are 5 minutes apart and never
 * 24:00, so 23:55 for a service until 23:59 or midnight.
 *
 * A late evening entered as two rows (Saturday to 24:00, Sunday 00:00 to 01:30) is one service of the Saturday, like one
 * row to 01:30 (first table in orderingPause.ts), as in the plugin from 1.20.2 and in the storefront:
 *
 * | such a night                    | the card                                                                     |
 * | ------------------------------- | ---------------------------------------------------------------------------- |
 * | before midnight                 | takes orders on, the last one is that before 01:30                           |
 * | after midnight                  | open, also when nothing else begins on the Sunday                            |
 * | the Saturday is a holiday       | closed to the end of the night, and 00:00 is never the next opening          |
 * | the Sunday is a holiday         | open and taking orders until midnight, then closed                           |
 *
 * | reading                                       | what the browser gets                                        |
 * | --------------------------------------------- | ------------------------------------------------------------ |
 * | hours and holidays                            | the status, and for how long it counts at most               |
 * | one of them failed, late or no list of rows   | null, never "open"; the settings themselves are not affected |
 * | 401 (the login is over)                       | 401                                                          |
 *
 * It counts until the next moment that may change its text (opening, closing, the last order, midnight), at most
 * `MAX_VALID`, because hours and holidays can be edited meanwhile. As a duration: the browser's clock may be wrong.
 */
const MAX_VALID = 10 * 60_000;
/** The settings wait for it, and the browser waits 30 s for them. */
const WAIT_MS = 10_000;
/** Between two times the storefront offers. */
const TIME_STEP = 5 * MINUTE;
/** How far ahead the next opening is looked for, like the storefront. */
const NEXT_OPENING_DAYS = 60;
/** Without a shipping method, like the storefront. */
const DEFAULT_LEAD_MINUTES = 30;

/**
 * Opening hours and holidays from the routes the storefront reads (Store API of the plugin), through the Admin API with
 * the person's own login: it needs only `sales_channel:read`, so staff who may not read holidays in the Admin API get
 * the same answer as the management, and no access key is involved.
 */
export async function loadSchedule(
  event: H3Event,
  { id, timeZone }: SalesChannel,
  waitMs = WAIT_MS,
): Promise<Schedule> {
  const [{ businessHours }, { holidays }] = await inTime(waitMs, (signal) => {
    const read = <T>(path: string) => adminApi<T>(event, `/_proxy/store-api/${id}/shopbite/${path}`, { signal });
    return Promise.all([
      read<{ businessHours: Schedule["hours"] }>("business-hour"),
      read<{ holidays: { start: string; end: string }[] }>("holiday"),
    ]);
  }).catch((error) => {
    throw toH3Error(error);
  });
  // a page of a proxy, for example, with status 200: no hours would read as closed, no holidays as open
  const isList = (rows: unknown) => Array.isArray(rows) && rows.every((row) => row && typeof row === "object");
  if (!isList(businessHours) || !isList(holidays))
    throw createError({ statusCode: 502, statusMessage: "Shopware ist gerade nicht erreichbar" });
  const day = (iso: string) => new Date(dayOf(Date.parse(iso), timeZone)).toISOString().slice(0, 10);
  return { hours: businessHours, holidays: holidays.map((h) => ({ start: day(h.start), end: day(h.end) })), timeZone };
}

const isRunning = (now: number) => (service: { start: number; end: number }) =>
  service.start <= now && now < service.end + MINUTE;

/** The next opening after `from` in the storefront's words, seen from `now`: "17:30 Uhr", "morgen um 17:30 Uhr". */
function nextOpening(schedule: Schedule, from: number, now: number): string | null {
  const first = dayOf(from, schedule.timeZone);
  const today = dayOf(now, schedule.timeZone);
  for (let day = first; day < first + NEXT_OPENING_DAYS * DAY; day += DAY) {
    const next = servicesFrom(schedule, day).find(({ start }) => start > from);
    if (!next) continue;
    const time = `${next.opens} Uhr`;
    if (day === today) return time;
    if (day === today + DAY) return `morgen um ${time}`;
    const format = (options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("de-DE", { ...options, timeZone: "UTC" }).format(day);
    return `${format({ weekday: "long" })}, ${format({ day: "2-digit", month: "2-digit" })} um ${time}`;
  }
  return null;
}

export function openingStatus(schedule: Schedule, leadTimes: number[], date: Date): OpeningStatus {
  const now = date.getTime();
  const { timeZone } = schedule;
  const today = dayOf(now, timeZone);
  const services = servicesOn(schedule, today);
  const open = services.some(isRunning(now));
  const lead = (leadTimes.length ? Math.min(...leadTimes) : DEFAULT_LEAD_MINUTES) * MINUTE;
  // to the minute, like the storefront: the closing minute and the last minute for an order count
  const midnight = instantOf(today + DAY, timeZone);
  const lastTime = (end: number) => end - (end === midnight ? TIME_STEP : end % TIME_STEP);
  const lastOrder = (end: number) => lastTime(end) - lead + MINUTE;
  const changes = services.flatMap(({ start, end }) => [start, end + MINUTE, lastOrder(end)]);
  const change = Math.min(...[...changes, midnight].filter((at) => at > now));
  return {
    open,
    reason: open
      ? null
      : isHoliday(schedule, today)
        ? "holiday"
        : servicesFrom(schedule, today).length
          ? "hours"
          : "closingDay",
    next: open ? null : nextOpening(schedule, now, now),
    takesOrders: services.some(({ end }) => now < lastOrder(end)),
    validForSeconds: Math.ceil(Math.min(change - now, MAX_VALID) / 1000),
  };
}

/** What a timed pause gives way to; it often ends with the last service, and then nothing opens. */
export function afterPause(schedule: Schedule, pauseEnd: Date, now: Date): AfterPause {
  // the closing minute is over by then
  const from = pauseEnd.getTime() + MINUTE;
  const open = servicesOn(schedule, dayOf(from, schedule.timeZone)).some(isRunning(from));
  return { open, next: open ? null : nextOpening(schedule, from, now.getTime()) };
}
