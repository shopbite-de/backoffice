import { z } from "zod";

/**
 * Only the two steps a restaurant takes by hand. "open" → "in_progress"
 * belongs to the order-printer (it marks a printed order).
 */
const TRANSITIONS = { fertig: "complete", storniert: "cancel" } as const;

const Body = z.object({
  status: z.enum(["fertig", "storniert"]),
  /** the person was told that no receipt has printed yet */
  waiting: z.boolean().default(false),
});
const Id = z.string().regex(/^[0-9a-f]{32}$/);

export default defineEventHandler(async (event) => {
  const id = Id.parse(getRouterParam(event, "id"));
  const { status, waiting } = await readValidBody(event, Body);
  // staff of one branch must not change another branch's orders
  const order = await ownOrder(event, id);
  // the printer or somebody else may have been faster than this person
  assertAsAsked(status, order, waiting, Date.now());
  await adminApi(event, `/_action/order/${id}/state/${TRANSITIONS[status]}`, {
    method: "POST",
    body: {},
  });
  return { ok: true };
});
