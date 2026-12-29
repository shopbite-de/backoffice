import { z } from "zod";
import type { RoomPlan } from "#shared/types/backoffice";

const Name = z
  .string()
  .trim()
  .min(1, "Bitte einen Namen eintragen.")
  .max(64, "Der Name ist zu lang, höchstens 64 Zeichen.");
const People = z
  .number("Bitte die Personenzahl eintragen.")
  .int()
  .min(1, "Mindestens 1 Person.")
  .max(500, "Höchstens 500 Personen.");
const Table = z
  .object({ id: ReservationId, name: Name, minPeople: People, maxPeople: People, active: z.boolean() })
  .refine((t) => t.minPeople <= t.maxPeople, "„Von“ darf nicht größer sein als „bis“.");
const Body = z.object({
  revision: z.number().int().min(0),
  rooms: z
    .array(z.object({ id: ReservationId, name: Name, active: z.boolean(), tables: z.array(Table) }))
    .max(30, "Höchstens 30 Räume.")
    .refine((rooms) => rooms.reduce((sum, r) => sum + r.tables.length, 0) <= 300, "Höchstens 300 Tische."),
});

/** Replaces rooms and tables; the ids of new ones come from the page, so the same plan sent twice changes nothing. */
export default defineEventHandler(async (event): Promise<RoomPlan> => {
  const body = await readValidBody(event, Body);
  return reservationApi(event, await currentSalesChannel(event), "/tables", { method: "PUT", body });
});
