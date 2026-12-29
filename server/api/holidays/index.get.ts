import type { HolidayWithOrders } from "#shared/types/backoffice";

/** With the orders of the days ahead. Past days drop out after a week, the list stays short. */
export default defineEventHandler(async (event): Promise<HolidayWithOrders[]> => {
  const { holidays } = await loadHolidays(event);
  const cutoff = new Date(Date.now() - 7 * 86_400_000);
  const since = toDay(cutoff.toISOString());
  return withOrders(
    event,
    holidays.filter((h) => h.end >= since),
  );
});
