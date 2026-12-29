import type { OrderSummary } from "#shared/types/backoffice";
import type { ShopwareOrder } from "../../utils/orders";

/**
 * What "Heute" shows: the orders due today, those for later days, marked with `preorder.later` (preorders.ts), and for a
 * while after midnight the unfinished ones of yesterday, marked with `leftFrom` (leftOrders.ts). Before the branch opens
 * a receipt that is due does not warn yet (printerOff.ts).
 */
export default defineEventHandler(async (event): Promise<OrderSummary[]> => {
  // all channels of the restaurant: the kitchen sees every order
  const channels = await restaurantChannels(event);
  if (!channels.length) return [];
  const now = Date.now();
  const channelName = new Map(channels.map((c) => [c.id, c.name]));
  const timeZone = new Map(channels.map((c) => [c.id, c.timeZone]));
  // placed today, on the clock of the branch where today began first, or wished for today or later
  const midnight = Math.min(...channels.map((c) => midnightOf(now, c.timeZone)));
  const withYesterday = await branchesWithYesterday(event, channels, now);
  // what is left of the time the list waits for hours and lead times
  const waitMs = LIST_WAIT_MS - (Date.now() - now);
  const orders = await searchOrders(
    event,
    channels.map((c) => c.id),
    {
      type: "multi",
      operator: "or",
      queries: [
        { type: "range", field: "orderDateTime", parameters: { gte: new Date(midnight).toISOString() } },
        wishedFilter(now),
        printFilter(now),
        ...(withYesterday.length ? [yesterdayFilter(withYesterday, now)] : []),
      ],
    },
  );
  const zoneOf = (order: ShopwareOrder) => timeZone.get(order.salesChannelId)!;
  const listed = orders.filter((order) =>
    isListed(
      order,
      now,
      zoneOf(order),
      withYesterday.some((c) => c.id === order.salesChannelId),
    ),
  );
  const printers = await printersOnAt(event, channels, listed, now, waitMs);
  return sortForDisplay(
    listed.map((order) => {
      const onAt = printers.get(order.id) ?? null;
      return { order, summary: toOrderSummary(order, channelName, now, zoneOf(order), onAt), onAt };
    }),
  );
});
