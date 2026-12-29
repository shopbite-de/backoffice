import type { OrderSummary } from "#shared/types/backoffice";

/** What "Heute" shows: the orders due today, and those for later days, marked with `preorder.later` (preorders.ts). */
export default defineEventHandler(async (event): Promise<OrderSummary[]> => {
  // all channels of the restaurant: the kitchen sees every order
  const channels = await restaurantChannels(event);
  if (!channels.length) return [];
  const now = Date.now();
  const channelName = new Map(channels.map((c) => [c.id, c.name]));
  const timeZone = new Map(channels.map((c) => [c.id, c.timeZone]));
  // placed today, on the clock of the branch where today began first, or wished for today or later
  const midnight = Math.min(...channels.map((c) => midnightOf(now, c.timeZone)));
  const orders = await searchOrders(
    event,
    channels.map((c) => c.id),
    {
      type: "multi",
      operator: "or",
      queries: [
        { type: "range", field: "orderDateTime", parameters: { gte: new Date(midnight).toISOString() } },
        wishedFilter(now),
      ],
    },
  );
  return sortForDisplay(
    orders.flatMap((order) => {
      const zone = timeZone.get(order.salesChannelId)!;
      return dueDay(order, zone) < dayOf(now, zone)
        ? []
        : [{ order, summary: toOrderSummary(order, channelName, now, zone) }];
    }),
  );
});
