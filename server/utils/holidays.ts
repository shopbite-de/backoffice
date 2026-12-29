import type { H3Event } from "h3";
import type { Holiday, HolidayOrder, HolidayWithOrders } from "#shared/types/backoffice";
import { dayOf } from "./orderingPause";
import { searchOrders, toOrderSummary } from "./orders";
import { dueDay, momentLabel, momentOf, WISHED_AT, wishedFilter, type OrderFacts } from "./preorders";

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

const isUnfinished = (order: OrderFacts) => ["open", "in_progress"].includes(order.stateMachineState.technicalName);

/**
 * The closed periods, each with the orders that are still to be made on its days. Only orders with a wished moment count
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
  const session = await useShopwareSession(event);
  const mayRead = session.data.capabilities?.includes("orders");
  // a period that is over needs no orders, and without one ahead nobody is asked
  const isAhead = (h: Holiday) => Date.parse(h.end) >= today;
  let orders: { day: number; at: number; order: HolidayOrder }[] | null = [];
  if (mayRead && holidays.some(isAhead)) {
    try {
      const found = await inTime(WAIT_MS, (signal) => searchOrders(event, [channel.id], wishedFilter(now), signal));
      orders = found.flatMap((order) => {
        const at = momentOf(order.customFields?.[WISHED_AT]);
        const day = dueDay(order, channel.timeZone);
        if (at === null || day < today || !isUnfinished(order)) return [];
        const { id, number, customer, phone } = toOrderSummary(order, new Map(), now, channel.timeZone);
        return [{ day, at, order: { id, number, customer, phone, when: momentLabel(at, channel.timeZone) } }];
      });
      orders.sort((a, b) => a.at - b.at);
    } catch (error) {
      const { statusCode } = error as { statusCode?: number };
      if (statusCode === 401) throw error;
      if (!isError(error)) logShopwareError(error);
      orders = statusCode === 403 ? [] : null;
    }
  }
  return holidays.map((h) => ({
    ...h,
    orders: !isAhead(h)
      ? []
      : (orders?.filter(({ day }) => Date.parse(h.start) <= day && day <= Date.parse(h.end)).map((o) => o.order) ??
        null),
  }));
}
