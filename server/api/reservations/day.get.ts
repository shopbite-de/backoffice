import type { ReservationDay, RoomPlan } from "#shared/types/backoffice";

/** One day of the book, `?day=2027-01-02`; without it today's, which goes on past midnight. */
export default defineEventHandler(async (event): Promise<ReservationDay> => {
  const channel = await currentSalesChannel(event);
  const now = Date.now();
  const asked = ReservationDayQuery.parse(getQuery(event)).day;
  const [{ answer, today }, plan] = await Promise.all([
    loadToday(event, channel, now),
    reservationApi<RoomPlan>(event, channel, "/tables"),
  ]);
  const day = asked ?? today;
  const shown = day === today ? answer : await loadDays(event, channel, day);
  return toReservationDay(shown, day, today, plan, now, channel.timeZone);
});
