import type { ReservationDay, RoomPlan } from "#shared/types/backoffice";

/** One day of the book, `?day=2027-01-02`; without it today's, which goes on past midnight. */
export default defineEventHandler(async (event): Promise<ReservationDay> => {
  const channel = await currentSalesChannel(event);
  const now = Date.now();
  const query = getQuery(event);
  const picked = ReservationDayQuery.parse(query).day;
  // before the days, see `stillWaiting`
  // without them the day is still of use, and the page says what is missing
  const found = await loadRequests(event, channel, now).catch(() => "failed" as const);
  const [{ answer, today }, plan] = await Promise.all([
    loadToday(event, channel, now, 1),
    reservationApi<RoomPlan>(event, channel, "/tables"),
  ]);
  const day = picked ?? today;
  const shown = day === today ? answer : await loadAround(event, channel, day);
  const known = [...answer.reservations, ...shown.reservations];
  const isRead = found && found !== "failed";
  const requests = stillWaiting(isRead ? found.reservations : null, known);
  const answered = await answeredOf(event, channel, AskedQuery.parse(query.asked), requests, known);
  return toReservationDay(shown, day, today, plan, now, channel.timeZone, {
    requests,
    answered,
    state: found === "failed" ? "failed" : isRead && found.truncated ? "cut" : "known",
  });
});
