import { z } from "zod";
import type { Reservation } from "#shared/types/backoffice";
import type { RefusalWords, ReservationRow } from "../../../utils/reservations";

const Step = z.enum(["confirm", "decline", "seat", "free", "change", "no-show", "cancel", "restore", "resume"]);
const Revision = z.number().int().min(1);
const { tableIds, ...details } = ReservationFields;
/** At other tables, when its own are taken. */
const AtTables = z.strictObject({ revision: Revision, tableIds: tableIds.optional() });
const BODIES = {
  confirm: AtTables,
  decline: z.strictObject({ revision: Revision }),
  seat: AtTables,
  restore: AtTables,
  resume: AtTables,
  // what is left out stays as it is
  change: z
    .strictObject({ revision: Revision, ...details, tableIds })
    .partial()
    .required({ revision: true })
    .refine((b) => Object.keys(b).length > 1, "Es ist noch nichts geändert."),
  free: z.strictObject({ revision: Revision }),
  "no-show": z.strictObject({ revision: Revision }),
  cancel: z.strictObject({ revision: Revision }),
};

/** Why a change is refused for its table; without `tableIds` it is the one the reservation has. */
function changeWords(body: { startsAt?: string; tableIds?: string[] }): RefusalWords {
  const NO_TABLE = "Am bisherigen Tisch sind zu wenige Plätze für so viele Personen.";
  if (body.tableIds) return { NO_TABLE };
  return {
    NO_TABLE,
    TABLE_TAKEN: body.startsAt
      ? "Zu dieser Zeit ist der bisherige Tisch schon vergeben."
      : "Mit so vielen Personen dauert der Besuch länger, und danach ist der Tisch schon vergeben.",
  };
}

const STEP_WORDS: Partial<Record<z.infer<typeof Step>, RefusalWords>> = {
  confirm: {
    TABLE_TAKEN: "Der Tisch wird nicht mehr gehalten und ist inzwischen vergeben.",
    NO_TABLE: "Der Tisch wird nicht mehr gehalten, und es ist kein passender mehr frei.",
    ANSWERED: "Nicht zugesagt.",
  },
  decline: { ANSWERED: "Nicht abgelehnt." },
  // what is taken back too late
  restore: { OVER: "Der Besuch wäre schon vorbei, das lässt sich nicht mehr zurücknehmen." },
  resume: { OVER: "Der Tag ist vorbei, das lässt sich nicht mehr zurücknehmen." },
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
  const words = step.data === "change" ? changeWords(body as Parameters<typeof changeWords>[0]) : STEP_WORDS[step.data];
  const path = `/${id.data}/${step.data}`;
  const row = await reservationApi<ReservationRow>(event, channel, path, { method: "POST", body }, words);
  return toReservation(row, Date.now(), channel.timeZone);
});
