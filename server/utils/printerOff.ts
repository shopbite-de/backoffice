import type { H3Event } from "h3";
import { recentLeadTimes, recentSchedule } from "./branchHours";
import { dayOf, instantOf, MINUTE, servicesOn, type Schedule } from "./orderingPause";
import type { ShopwareOrder } from "./orders";
import { isPrinterOff, isUnfinished, momentOf, preorderOf, PRINT_AT, PRINTED_AT, WISHED_AT } from "./preorders";
import type { SalesChannel } from "./salesChannel";

/**
 * The receipt of an order for another day is due early on that day (06:00), hours before most kitchens switch their
 * printer on. That is no fault, so nothing warns and nothing rings until the printer should be on (`printerOnAt`): when
 * the branch opens on the day the receipt is due, or when the kitchen has to start with the order, whichever is earlier,
 * and never before the print time. The opening counts `SWITCHING_ON` later, the start of the kitchen does not: by then the
 * receipt has to be there.
 *
 * | the branch on the day the receipt is due                      | it opens                          |
 * | ------------------------------------------------------------- | --------------------------------- |
 * | serves at the print time, also in a service of the day before | when that service began           |
 * | had a service on that day already, a lunch                    | when that one began               |
 * | the same, but from 00:00                                      | does not count, the next one does |
 * | would serve then, in a night that began on a holiday          | does not count, the next one does |
 * | serves later on that day                                      | at the first opening              |
 * | closing day, holiday, or only a night that is over            | not at all: the kitchen counts    |
 *
 * | the kitchen                                                 | has to start                                     |
 * | ----------------------------------------------------------- | ------------------------------------------------ |
 * | wished moment and lead time known                           | wished moment, less lead time, less `KITCHEN`    |
 *
 * Whatever cannot be read, the warning rather comes too early than never:
 *
 * | not readable                                                | the printer should be on                         |
 * | ----------------------------------------------------------- | ------------------------------------------------ |
 * | hours, lead time of its shipping method, or wished moment   | at the print time, as for every other order      |
 *
 * An order for the day it was placed on has nothing to do with this: null.
 */

/** As long before the lead time as the plugin's `Preorder::PRINT_AHEAD_MINUTES`. */
const KITCHEN = 60 * MINUTE;

/** Many kitchens switch the printer on when they open, and it then needs up to 5 minutes until its first receipt. */
const SWITCHING_ON = 10 * MINUTE;

type Placed = Pick<ShopwareOrder, "orderDateTime" | "customFields" | "stateMachineState">;

/** `leadMinutes`, `schedule`: null = could not be read. */
export function printerOnAt(
  order: Placed,
  schedule: Schedule | null,
  leadMinutes: number | null,
  timeZone: string,
): number | null {
  const printAt = momentOf(order.customFields?.[PRINT_AT]);
  // its day does not depend on now
  if (printAt === null || !preorderOf(order, printAt, timeZone)) return null;
  const wishedAt = momentOf(order.customFields?.[WISHED_AT]);
  if (!schedule || leadMinutes === null || wishedAt === null) return printAt;
  const day = dayOf(printAt, timeZone);
  const midnight = instantOf(day, timeZone);
  const openings = servicesOn(schedule, day)
    .filter(({ start, end }) => start > midnight || end > printAt)
    .map(({ start }) => start + SWITCHING_ON);
  return Math.max(printAt, Math.min(wishedAt - leadMinutes * MINUTE - KITCHEN, ...openings));
}

/**
 * In progress because its receipt printed while the printer could still have been off. The printer stores the time a
 * moment after the state, or never when that fails: until then now counts.
 */
export function isQuiet(order: Placed, now: number, onAt: number | null): boolean {
  const printAt = momentOf(order.customFields?.[PRINT_AT]);
  if (order.stateMachineState.technicalName !== "in_progress" || printAt === null) return false;
  const printedAt = momentOf(order.customFields?.[PRINTED_AT]);
  return isPrinterOff(printAt, onAt, printedAt !== null && printedAt >= printAt ? printedAt : now);
}

/** Whether anything depends on it: whether it warns, or whether it rings now that it has printed. */
function matters(order: ShopwareOrder, now: number, timeZone: string): boolean {
  const printAt = momentOf(order.customFields?.[PRINT_AT]);
  return printAt !== null && printAt <= now && isUnfinished(order) && preorderOf(order, now, timeZone) !== null;
}

/** `printerOnAt` by order id; hours and lead times are read only for branches with an order that depends on them. */
export async function printersOnAt(
  event: H3Event,
  channels: SalesChannel[],
  orders: ShopwareOrder[],
  now: number,
): Promise<Map<string, number | null>> {
  const found = await Promise.all(
    channels.map(async (channel) => {
      const { id, timeZone } = channel;
      const due = orders.filter((order) => order.salesChannelId === id && matters(order, now, timeZone));
      if (!due.length) return [];
      const [schedule, leadTimes] = await Promise.all([
        recentSchedule(event, channel),
        recentLeadTimes(event, channel),
      ]);
      return due.map((order) => {
        const method = order.deliveries[0]?.shippingMethod?.id;
        return [order.id, printerOnAt(order, schedule, leadTimes?.get(method ?? "") ?? null, timeZone)] as const;
      });
    }),
  );
  return new Map(found.flat());
}
