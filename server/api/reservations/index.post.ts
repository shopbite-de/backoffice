import { z } from "zod";
import type { Reservation } from "#shared/types/backoffice";
import type { ReservationRow } from "../../utils/reservations";

const { people, startsAt, name, phone, note, tableIds } = ReservationFields;
const Body = z.object({
  /** made once per form, so an entry that is sent again is stored once */
  attemptId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  people,
  startsAt,
  name,
  phone: phone.default(null),
  note: note.default(null),
  /** without them the plugin takes the best one */
  tableIds: tableIds.optional(),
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
