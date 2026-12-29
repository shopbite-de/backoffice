import { z } from "zod";
import type { Reservation } from "#shared/types/backoffice";
import type { ReservationRow } from "../../utils/reservations";

const optional = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max, message)
    .nullish()
    .transform((text) => text || null);
const Body = z.object({
  /** made once per form, so an entry that is sent again is stored once */
  attemptId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  people: z.number("Bitte die Personenzahl wählen.").int().min(1).max(500, "Höchstens 500 Personen."),
  startsAt: z.iso.datetime({ offset: true, message: "Bitte eine Uhrzeit wählen." }),
  name: z.string().trim().min(1, "Bitte einen Namen eintragen.").max(100, "Der Name ist zu lang."),
  phone: optional(40, "Die Telefonnummer ist zu lang, höchstens 40 Zeichen."),
  note: optional(200, "Die Notiz ist zu lang, höchstens 200 Zeichen."),
  /** without them the plugin takes the best one */
  tableIds: z.array(ReservationId).min(1).max(20, "Höchstens 20 Tische.").optional(),
});

/** `asSent`: false when an earlier try was stored with other details (table at `isAsSent`). */
export default defineEventHandler(async (event): Promise<{ reservation: Reservation; asSent: boolean }> => {
  const body = await readValidBody(event, Body);
  const channel = await currentSalesChannel(event);
  const stored = await reservationApi<ReservationRow>(event, channel, "", { method: "POST", body });
  return {
    reservation: toReservation(stored, Date.now(), channel.timeZone),
    asSent: isAsSent(body, stored),
  };
});
