import type { FreeTables } from "#shared/types/backoffice";
import type { FreeAnswer } from "../../utils/reservations";
import { z } from "zod";

const Query = z
  .object({
    people: z.coerce.number().int().min(1).max(500).optional(),
    startsAt: z.iso.datetime({ offset: true }).optional(),
    /** the reservation that is changed or seated: its own tables are free for it */
    reservation: ReservationId.optional(),
    /** its guests sit down now */
    seat: z.literal("1").optional(),
    /** another number of people takes the length of its own */
    change: z.literal("1").optional(),
  })
  .refine((q) => (q.people && q.startsAt) || q.reservation);

/** The tables for a visit; reserves nothing. */
export default defineEventHandler(async (event): Promise<FreeTables> => {
  const query = Query.safeParse(getQuery(event));
  if (!query.success) throw createError({ statusCode: 400, statusMessage: "Bitte Personen und Uhrzeit wählen." });
  const { people, startsAt, reservation, seat, change } = query.data;
  const asked = new URLSearchParams();
  if (people) asked.set("people", String(people));
  if (startsAt) asked.set("startsAt", startsAt);
  if (reservation) asked.set("reservationId", reservation);
  if (seat || change) asked.set("step", seat ? "seat" : "change");
  const channel = await currentSalesChannel(event);
  return toFreeTables(await reservationApi<FreeAnswer>(event, channel, `/free-tables?${asked}`), channel.timeZone);
});
