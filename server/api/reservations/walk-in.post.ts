import { z } from "zod";
import type { Reservation } from "#shared/types/backoffice";
import type { ReservationRow } from "../../utils/reservations";

const { people, tableIds } = ReservationFields;
const Body = z.strictObject({
  /** made once per choice of a table, so guests who are sent twice sit there once */
  attemptId: AttemptId,
  people,
  tableIds,
  /** the next guests come before the usual end */
  until: z.iso.datetime({ offset: true }).optional(),
});

/** Guests without a reservation sit down now. */
export default defineEventHandler(async (event): Promise<Reservation> => {
  const body = await readValidBody(event, Body);
  const channel = await currentSalesChannel(event);
  const row = await reservationApi<ReservationRow>(event, channel, "/walk-in", { method: "POST", body }, WALK_IN_WORDS);
  return toReservation(row, Date.now(), channel.timeZone);
});
