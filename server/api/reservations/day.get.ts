import type { ReservationDay, RoomPlan } from "#shared/types/backoffice";

/** One day of the book, `?day=2027-01-02`; without it today's, which goes on past midnight. */
export default defineEventHandler(async (event): Promise<ReservationDay> => {
  const channel = await currentSalesChannel(event);
  const now = Date.now();
  const asked = ReservationDayQuery.parse(getQuery(event)).day;
  const { answer, today } = await loadToday(event, channel, now);
  const day = asked ?? today;
  if (day === today) {
    const plan = await reservationApi<RoomPlan>(event, channel, "/tables");
    return toReservationDay(answer, day, today, plan, now, channel.timeZone);
  }
  return toReservationDay(await loadDays(event, channel, day), day, today, null, now, channel.timeZone);
});
