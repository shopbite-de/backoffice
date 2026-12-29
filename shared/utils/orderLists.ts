import type { OrderSummary } from "../types/backoffice";

/*
 * Which list of the page "Heute" an order is in. Each order is in exactly one, whatever its day:
 *
 * | state       | receipt                                        | due today                | due on a later day |
 * | ----------- | ---------------------------------------------- | ------------------------ | ------------------ |
 * | open        | waits for its print time                       | "Vorbestellt für heute"  | its day            |
 * | open        | due, but the printer is probably still off     | "Vorbestellt für heute"  | its day            |
 * | open        | due, overdue, requested, or has no print time  | "Neu"                    | "Neu"              |
 * | in progress | any                                            | "In Arbeit"              | its day            |
 * | done        | any                                            | "Fertig"                 | its day            |
 * | cancelled   | any                                            | "Storniert"              | its day, not counted |
 *
 * An unfinished order of yesterday (`leftFrom`, table in server/utils/leftOrders.ts) stays in the list it was in, as if it
 * were due today, but does not count in the number and the total of today.
 *
 * While the printer is probably still off nobody has to do anything, so the order stays where it waited; with the warning
 * it moves to "Neu".
 *
 * So an order for 00:10 is under "Neu" when its receipt is due the evening before: the kitchen has to see there that the
 * printer does not answer. The count in the tab title and on the app icon is that of "Neu", by `isNew` alone.
 */

/** Its receipt prints at a set time that has not come (table: server/utils/preorders.ts). */
export const isWaiting = (order: OrderSummary) => order.receipt?.state === "waiting";

/** Nobody has to do anything yet: it waits, or its receipt prints once the printer is switched on (same table). */
export const standsBy = (order: OrderSummary) => isWaiting(order) || order.receipt?.state === "off";

/** Under "Neu": the kitchen should have its receipt by now, or gets it any moment. */
export const isNew = (order: OrderSummary) => order.status === "neu" && !standsBy(order);

/** In the number of today's orders and their total. */
export const countsToday = (order: OrderSummary) => !order.preorder?.later && !order.leftFrom;

/** In the list of its later day. */
export const isForLaterDay = (order: OrderSummary) => !!order.preorder?.later && !isNew(order);
