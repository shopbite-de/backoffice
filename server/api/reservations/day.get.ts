import type { ReservationDay, RoomPlan } from "#shared/types/backoffice";

/** One day of the book, `?day=2027-01-02`; without it today's, which goes on past midnight. */
export default defineEventHandler(async (event): Promise<ReservationDay> => {
  const channel = await currentSalesChannel(event);
  const now = Date.now();
  const query = getQuery(event);
  const picked = ReservationDayQuery.parse(query).day;
  // before the days, see `stillWaiting`
  const found = await loadRequests(event, channel, now);
  const [{ answer, today }, plan] = await Promise.all([
    loadToday(event, channel, now),
    reservationApi<RoomPlan>(event, channel, "/tables"),
  ]);
  const day = picked ?? today;
  const shown = day === today ? answer : await loadDays(event, channel, day);
  const known = [...answer.reservations, ...shown.reservations];
  const requests = stillWaiting(found, known);
  const answered = await answeredOf(event, channel, AskedQuery.parse(query.asked), requests, known);
  return toReservationDay(shown, day, today, plan, now, channel.timeZone, { requests, answered });
});
