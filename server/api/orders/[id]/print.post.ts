import { z } from "zod";

/** `waiting`: tapped on an order whose receipt had not printed yet, so nobody wants a second one */
const Body = z.object({ waiting: z.boolean().default(false) });
const Id = z.string().regex(/^[0-9a-f]{32}$/);

/**
 * "Jetzt drucken": sets the request time on the order; the order printer prints the receipt
 * (again) on its next poll and stores shopbite_printed_at. No order state changes here.
 */
export default defineEventHandler(async (event) => {
  const id = Id.parse(getRouterParam(event, "id"));
  const { waiting } = getRequestHeader(event, "content-type") ? await readValidBody(event, Body) : { waiting: false };
  // staff of one branch must not print another branch's orders
  assertAsAsked("drucken", await ownOrder(event, id), waiting, Date.now());
  const requestedAt = new Date().toISOString();
  await adminApi(event, `/order/${id}`, {
    method: "PATCH",
    body: { customFields: { shopbite_print_requested_at: requestedAt } },
  });
  return { printRequestedAt: requestedAt };
});
