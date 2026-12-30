import type { H3Event } from "h3";
import type { Holiday, HolidayOrder, HolidayReservation, HolidayWithOrders } from "#shared/types/backoffice";
import { dayOf } from "./orderingPause";
import { searchOrders, toOrderSummary } from "./orders";
import { dateOf, dueDay, isUnfinished, momentLabel, momentOf, WISHED_AT, wishedFilter } from "./preorders";
import { addDays, loadDays, loadReservationSettings, phaseOf } from "./reservations";
import type { SalesChannel } from "./salesChannel";

/** The list of closed days must not wait long for the orders. */
const WAIT_MS = 10_000;

interface HolidayRow {
  id: string;
  start: string;
  end: string;
}

/**
 * Closed days of the backoffice's sales channel (plugin entity `shopbite_holiday`, whole days).
 * Stored as midday UTC so the date reads the same in every time zone; the storefront compares
 * the local date of `start` and `end` with today.
 */
export const toStored = (day: string) => `${day}T12:00:00.000+00:00`;

export function toDay(iso: string): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date(iso));
}

export async function loadHolidays(event: H3Event): Promise<{ channelId: string; holidays: Holiday[] }> {
  const channel = await currentSalesChannel(event);
  const result = await adminSearch<HolidayRow>(event, "shopbite-holiday", {
    limit: 100,
    filter: [{ type: "equals", field: "salesChannelId", value: channel.id }],
    sort: [{ field: "start", order: "ASC" }],
  });
  return {
    channelId: channel.id,
    holidays: result.data.map((h) => ({ id: h.id, start: toDay(h.start), end: toDay(h.end) })),
  };
}

/**
 * The closed periods, each with the orders that are still to be made on its days and the table reservations still to come
 * (`reservationsOf`). Only orders with a wished moment count
 * (preorders.ts): one for right now is in "Heute", and nothing changes in a shop without orders for other days.
 *
 * | reading the orders                               | `orders`                                          |
 * | ------------------------------------------------ | ------------------------------------------------- |
 * | answered                                         | the orders, by their wished moment                |
 * | this person may not read orders                  | none, and the page says nothing about orders      |
 * | failed or took too long                          | null: the page says that it could not be checked  |
 * | the login is over                                | 401                                               |
 */
export async function withOrders(event: H3Event, holidays: Holiday[]): Promise<HolidayWithOrders[]> {
  const channel = await currentSalesChannel(event);
  const now = Date.now();
  const today = dayOf(now, channel.timeZone);
  // a period that is over needs neither, and without one ahead nobody is asked
  const isAhead = (h: Holiday) => Date.parse(h.end) >= today;
  const ahead = holidays.filter(isAhead);
  const [orders, reservations] = await Promise.all([
    ahead.length ? ordersAhead(event, channel, now) : [],
    reservationsOf(event, channel, ahead, now, dateOf(today)),
  ]);
  return holidays.map((h) => ({
    ...h,
    orders: !isAhead(h)
      ? []
      : (orders?.filter(({ day }) => Date.parse(h.start) <= day && day <= Date.parse(h.end)).map((o) => o.order) ??
        null),
    reservations: !isAhead(h)
      ? []
      : (reservations?.filter(({ day }) => h.start <= day && day <= h.end).map((r) => r.reservation) ?? null),
  }));
}

/** Orders with a wished moment that are still to be made, today or later, by that moment (the table above). */
export async function ordersAhead(event: H3Event, channel: SalesChannel, now: number) {
  const today = dayOf(now, channel.timeZone);
  const session = await useShopwareSession(event);
  if (!session.data.capabilities?.includes("orders")) return [];
  try {
    const found = await inTime(WAIT_MS, (signal) => searchOrders(event, [channel.id], wishedFilter(now), signal));
    const orders = found.flatMap((order): { day: number; at: number; order: HolidayOrder }[] => {
      const at = momentOf(order.customFields?.[WISHED_AT]);
      const day = dueDay(order, channel.timeZone);
      if (at === null || day < today || !isUnfinished(order)) return [];
      const { id, number, customer, phone } = toOrderSummary(order, new Map(), now, channel.timeZone);
      return [{ day, at, order: { id, number, customer, phone, when: momentLabel(at, channel.timeZone) } }];
    });
    return orders.sort((a, b) => a.at - b.at);
  } catch (error) {
    const { statusCode } = error as { statusCode?: number };
    if (statusCode === 401) throw error;
    if (!isError(error)) logShopwareError(error);
    return statusCode === 403 ? [] : null;
  }
}

/** What the plugin has at most in one answer, and how far ahead a reservation can be. */
const MAX_DAYS = 62;
const MAX_AHEAD = 366;

/** Few stretches of at most 62 days that hold all days of the periods, from today on. */
export function stretches(holidays: Holiday[], today: string): { from: string; until: string }[] {
  const last = addDays(today, MAX_AHEAD);
  const found: { from: string; until: string }[] = [];
  for (const { start, end } of [...holidays].sort((a, b) => a.start.localeCompare(b.start))) {
    const until = end < last ? end : last;
    let from = start > today ? start : today;
    while (from <= until) {
      const open = found.at(-1);
      const limit = open && addDays(open.from, MAX_DAYS - 1);
      if (open && from <= limit!) {
        if (until > open.until) open.until = until < limit! ? until : limit!;
        from = addDays(limit!, 1);
      } else found.push({ from, until: from });
    }
  }
  return found;
}

/**
 * The table reservations still to come on these days. A holiday cancels none, so the staff has to call.
 *
 * | reading them                                        | the answer                                       |
 * | --------------------------------------------------- | ------------------------------------------------ |
 * | answered                                            | those that wait for their guests, by their start |
 * | no right, no reservation book, or switched off      | none, and the page says nothing about them       |
 * | failed or took too long                             | null: the page says that it could not be checked |
 * | the login is over                                   | 401                                              |
 */
async function reservationsOf(event: H3Event, channel: SalesChannel, ahead: Holiday[], now: number, today: string) {
  const session = await useShopwareSession(event);
  if (!ahead.length || !session.data.capabilities?.includes("reservations")) return [];
  try {
    const answers = await inTime(WAIT_MS, async () => {
      // asked first, because the plugin refuses the days of a branch without a book
      const { mode, durations } = await loadReservationSettings(event, channel);
      // a book that the pages here cannot show, because the plugin is older, has its reservations all the same
      const isOldBook = mode === "missing" && durations.length > 0;
      if (mode !== "book" && !isOldBook) return [];
      return Promise.all(stretches(ahead, today).map(({ from, until }) => loadDays(event, channel, from, until)));
    });
    return answers
      .flatMap((answer) => answer.reservations)
      .filter((row) => ["expected", "asked", "due", "late", "other"].includes(phaseOf(row, now)))
      .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
      .map((row): { day: string; reservation: HolidayReservation } => ({
        day: row.day,
        reservation: {
          id: row.id,
          day: row.day,
          when: momentLabel(Date.parse(row.startsAt), channel.timeZone),
          people: row.people,
          name: row.name,
          phone: row.phone,
        },
      }));
  } catch (error) {
    const { statusCode } = error as { statusCode?: number };
    if (statusCode === 401) throw error;
    if (!isError(error)) logShopwareError(error);
    return statusCode === 403 ? [] : null;
  }
}
