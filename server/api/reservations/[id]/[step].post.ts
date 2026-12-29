import { z } from "zod";
import type { Reservation } from "#shared/types/backoffice";
import type { ReservationRow } from "../../../utils/reservations";

const Step = z.enum(["seat", "free", "move", "no-show", "cancel"]);
const Revision = z.number().int().min(1);
const TableIds = z.array(ReservationId).min(1).max(20, "Höchstens 20 Tische.");
const BODIES = {
  seat: z.strictObject({ revision: Revision, tableIds: TableIds.optional() }),
  move: z
    .strictObject({
      revision: Revision,
      startsAt: z.iso.datetime({ offset: true }).optional(),
      tableIds: TableIds.optional(),
    })
    .refine((b) => b.startsAt || b.tableIds, "Bitte eine andere Zeit oder einen anderen Tisch wählen."),
  free: z.strictObject({ revision: Revision }),
  "no-show": z.strictObject({ revision: Revision }),
  cancel: z.strictObject({ revision: Revision }),
};

/**
 * One step of a reservation. `revision` is the one the person saw: the plugin answers a repeated step with the present
 * reservation, and refuses one that somebody else has overtaken.
 */
export default defineEventHandler(async (event): Promise<Reservation> => {
  const id = ReservationId.safeParse(getRouterParam(event, "id"));
  const step = Step.safeParse(getRouterParam(event, "step"));
  if (!id.success || !step.success) throw createError({ statusCode: 404, statusMessage: "Das gibt es nicht." });
  const body = await readValidBody(event, BODIES[step.data]);
  const channel = await currentSalesChannel(event);
  const path = `/${id.data}/${step.data}`;
  const row = await reservationApi<ReservationRow>(event, channel, path, { method: "POST", body });
  return toReservation(row, Date.now(), channel.timeZone);
});
