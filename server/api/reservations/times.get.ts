import { z } from "zod";
import type { ReservationTimes } from "#shared/types/backoffice";
import type { TimesAnswer } from "../../utils/reservations";

const Query = z.object({
  people: z.coerce.number().int().min(1).max(500).optional().catch(undefined),
  /** the one that is changed: its own tables are free for it, and its time stays possible */
  reservation: ReservationId.optional().catch(undefined),
  /** the time it has */
  own: z.iso.datetime({ offset: true }).optional().catch(undefined),
});

/** When guests can come on a day, and for `people` whether they find a table then. Holds no guest data. */
export default defineEventHandler(async (event): Promise<ReservationTimes> => {
  const channel = await currentSalesChannel(event);
  const now = Date.now();
  const query = getQuery(event);
  const asked = ReservationDayQuery.parse(query).day;
  const { people, reservation, own } = Query.parse(query);
  const { answer, today } = await loadToday(event, channel, now, DAYS_AHEAD);
  const day = asked ?? today;
  const known = answer.days.find((d) => d.day === day) ?? (await loadDays(event, channel, day)).days[0]!;
  let found: TimesAnswer["times"] | null = null;
  if (people) {
    const search = new URLSearchParams({ day, people: String(people) });
    if (reservation) search.set("reservationId", reservation);
    found = (await reservationApi<TimesAnswer>(event, channel, `/free-times?${search}`)).times;
  }
  return toTimes(known, answer.days, found, today, now, channel.timeZone, own);
});
