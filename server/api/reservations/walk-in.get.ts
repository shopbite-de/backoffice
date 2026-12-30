import { z } from "zod";
import type { RoomPlan, WalkInTables } from "#shared/types/backoffice";
import type { FreeAnswer } from "../../utils/reservations";

const Query = z.object({ people: z.coerce.number().int().min(1).max(500) });

/** The tables for guests who are at the door; reserves nothing. */
export default defineEventHandler(async (event): Promise<WalkInTables> => {
  const query = Query.safeParse(getQuery(event));
  if (!query.success) throw createError({ statusCode: 400, statusMessage: "Bitte die Personenzahl wählen." });
  const { people } = query.data;
  const channel = await currentSalesChannel(event);
  const now = Date.now();
  const asked = new URLSearchParams({ people: String(people), startsAt: new Date(now).toISOString() });
  const [free, plan, { answer }] = await Promise.all([
    reservationApi<FreeAnswer>(event, channel, `/free-tables?${asked}`, {}, WALK_IN_WORDS),
    reservationApi<RoomPlan>(event, channel, "/tables"),
    loadToday(event, channel, now),
  ]);
  return toWalkIn(free, plan, answer.reservations, people, now, channel.timeZone);
});
