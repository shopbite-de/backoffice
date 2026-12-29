import type { ReservationTimes } from "#shared/types/backoffice";

/** When guests can come on a day, for a new entry or a move. Holds no guest data. */
export default defineEventHandler(async (event): Promise<ReservationTimes> => {
  const channel = await currentSalesChannel(event);
  const now = Date.now();
  const asked = ReservationDayQuery.parse(getQuery(event)).day;
  const { answer, today } = await loadToday(event, channel, now);
  const day = asked ?? today;
  const known = answer.days.find((d) => d.day === day) ?? (await loadDays(event, channel, day)).days[0]!;
  return toTimes(known, today, now, channel.timeZone);
});
