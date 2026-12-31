import type { H3Event } from "h3";
import { recentLeadTimes, recentSchedule } from "./branchHours";
import { DAY, dayOf, instantOf, MINUTE, servicesFrom, type Schedule } from "./orderingPause";
import { dueDay, isUnfinished, UNFINISHED } from "./preorders";
import type { ShopwareOrder } from "./orders";
import type { SalesChannel } from "./salesChannel";

/**
 * What stays on "Heute" when the day changes, by the clock of the order's branch. The day an order is due is that of
 * `dueDay` (preorders.ts):
 *
 * | due              | state                 | until the limit of that day             | after it      |
 * | ---------------- | --------------------- | --------------------------------------- | ------------- |
 * | before yesterday | any                   | gone                                    | gone          |
 * | yesterday        | open or in progress   | stays in its list, named with its day   | gone          |
 * | yesterday        | done or cancelled     | gone at midnight                        | gone          |
 * | today, later     | any                   | listed (shared/utils/orderLists.ts)     | listed        |
 *
 * An order of yesterday counts neither in the number nor in the total of today.
 *
 * The limit belongs to the last service that began on the day (one that runs past midnight counts to the day it began
 * on). Which of several services an order is for stands only in the guest's comment, so the last one counts for all:
 *
 * | the last service of that day                 | limit                                          |
 * | -------------------------------------------- | ---------------------------------------------- |
 * | ended by midnight                            | `FINISHING` after midnight                     |
 * | ends after midnight                          | `FINISHING` after its end, noon at the latest  |
 * | the same in two rows (Friday to 24:00,       | the same, also when the next day is a holiday  |
 * | Saturday 00:00 to 03:00)                     |                                                |
 * | to 23:59, and a row of the next day begins   | the same after that row, unless it lasts       |
 * | at 00:00: two services, but one night        | beyond noon or that day is a holiday           |
 * | there was none: closing day, holiday         | `FINISHING` after midnight                     |
 * | nobody knows: the hours could not be read,   | `UNKNOWN`                                      |
 * | or a row of them says no day or time         |                                                |
 *
 * A tablet goes on after closing, so also a shop that closed before midnight keeps them a little beyond it.
 *
 * So a kitchen can finish what it works on, and a restaurant that never marks an order as finished, or has no receipt
 * printer, sees those of one evening at most and starts the next day with an empty list.
 *
 * Until noon the hours are read for it (`recentSchedule`, table in branchHours.ts): the list never fails for them. After
 * noon nothing is asked.
 */
const HOUR = 60 * MINUTE;
/** For the last orders of a service: cooked, delivered, marked as finished. */
const FINISHING = 2 * HOUR;
/** On the clock of the branch: 6:00, later than most kitchens close and before the next day begins. */
const UNKNOWN = 6 * HOUR;
/** On the clock of the branch, whatever the hours say. */
const LATEST = 12 * HOUR;

/** Until when the unfinished orders of a day (`dayOf`) stay; `schedule` null = could not be read. */
export function limitOf(day: number, schedule: Schedule | null, timeZone: string): number {
  const midnight = instantOf(day + DAY, timeZone);
  if (!schedule) return instantOf(day + DAY + UNKNOWN, timeZone);
  const noon = instantOf(day + DAY + LATEST, timeZone);
  const services = servicesFrom(schedule, day);
  // to 24:00 it is one service already
  if (services.some(({ end }) => end >= midnight - MINUTE)) {
    services.push(...servicesFrom(schedule, day + DAY).filter(({ start, end }) => start === midnight && end <= noon));
  }
  return Math.min(Math.max(midnight, ...services.map(({ end }) => end)) + FINISHING, noon);
}

/** The branches whose unfinished orders of yesterday are still shown, by the first table. */
export async function branchesWithYesterday(event: H3Event, channels: SalesChannel[], now: number) {
  const isMorning = ({ timeZone }: SalesChannel) => now < instantOf(dayOf(now, timeZone) + LATEST, timeZone);
  if (!channels.some(isMorning)) return [];
  // for all branches and with the lead times, which the receipts may need next: one after the other they take twice as long
  const [schedules] = await Promise.all([
    Promise.all(channels.map((channel) => recentSchedule(event, channel))),
    Promise.all(channels.map((channel) => recentLeadTimes(event, channel))),
  ]);
  return channels.filter((channel, i) => {
    const { timeZone } = channel;
    return isMorning(channel) && now < limitOf(dayOf(now, timeZone) - DAY, schedules[i]!, timeZone);
  });
}

/** Lets through what was placed yesterday and is not finished: a day's orders at most, however many old ones are open. */
export const yesterdayFilter = (channels: SalesChannel[], now: number) => ({
  type: "multi",
  operator: "and",
  queries: [
    { type: "equalsAny", field: "salesChannelId", value: channels.map((c) => c.id) },
    {
      type: "range",
      field: "orderDateTime",
      parameters: {
        gte: new Date(
          Math.min(...channels.map(({ timeZone }) => instantOf(dayOf(now, timeZone) - DAY, timeZone))),
        ).toISOString(),
      },
    },
    { type: "equalsAny", field: "stateMachineState.technicalName", value: UNFINISHED },
  ],
});

/** The first table; `withYesterday`: the limit of its branch has not come. */
export function isListed(order: ShopwareOrder, now: number, timeZone: string, withYesterday: boolean): boolean {
  const today = dayOf(now, timeZone);
  const due = dueDay(order, timeZone);
  return due >= today || (withYesterday && due === today - DAY && isUnfinished(order));
}
