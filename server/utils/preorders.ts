import type { OrderReceipt, OrderSummary, Preorder } from "#shared/types/backoffice";
import { isForLaterDay, standsBy } from "#shared/utils/orderLists";
import { DAY, dayOf, instantOf, MINUTE } from "./orderingPause";
import type { ShopwareOrder } from "./orders";

/**
 * Orders for another day (storefront#691). The plugin writes two custom fields to such an order, both ISO 8601 with an
 * offset: `shopbite_wished_at`, when the guest wants the food, and `shopbite_print_at`, when its receipt is due. The
 * printer leaves the order in `open` until then. Without the fields an order is one for the day it was placed on.
 *
 * Everything is decided here, on absolute moments and in the time zone of the order's branch: Shopware compares a custom
 * field it has no definition for as text, and the clock and zone of the device do not count.
 *
 * A receipt that has printed before (somebody opened the order again) and is due again counts as waiting: the printer
 * prints it once more. The page then says "Gedruckt um …" as well, and never that no receipt has printed.
 *
 * The day an order is due (`dueDay`). "Heute" shows the orders due today, later ones are in the list of later days;
 * what stays of yesterday's: table in leftOrders.ts.
 *
 * | wished moment         | print time            | due                                                    |
 * | --------------------- | --------------------- | ------------------------------------------------------ |
 * | readable              | any                   | its day, the day it was placed on when that is later   |
 * | missing or unreadable | readable              | the day the receipt prints, or was placed on, likewise |
 * | missing or unreadable | missing or unreadable | the day it was placed on                               |
 *
 * By the receipt the wished day is only guessed (it can be the next one), so the card says that it cannot be read and
 * names the day of the receipt, also under "Neu", where no heading does.
 *
 * What is said of the receipt (`receiptOf`), by what the printer does. "Requested" is a "Jetzt drucken" of the last 24
 * hours without a print since; older ones the printer forgets.
 *
 * | order state   | print time              | requested | receipt, and what is shown                              |
 * | ------------- | ----------------------- | --------- | ------------------------------------------------------- |
 * | `open`        | missing or unreadable   | any       | null: a new order, as without the fields                |
 * | `open`        | any                     | yes       | null: "Druck angefordert", then "Drucker antwortet nicht" |
 * | `open`        | ahead                   | no        | `waiting`: not new, "Bon druckt am … um …"              |
 * | `open`        | passed, printed since   | no        | null: "Gedruckt um …"                                   |
 * | `open`        | passed, printer off (*) | no        | `off`: not new, "Bon druckt, sobald der Drucker an ist" |
 * | `open`        | passed, up to a minute  | no        | `due`: new, "Bon druckt jetzt"                          |
 * | `open`        | passed, over a minute   | no        | `overdue`: new, "Drucker antwortet nicht"               |
 * | `in_progress` | ahead, never printed    | no        | `missing`: moved on by hand, "Kein Bon gedruckt"        |
 * | anything else |                         |           | null: "Gedruckt um …", or nothing                       |
 *
 * (*) Probably: up to a minute after the moment the printer of the branch should be on (`printerOnAt`, table in
 * printerOff.ts), when that is later than the print time. Then the receipt is `overdue`, never `due`.
 *
 * What a tap does (`refusalOf`). Tabs are up to 20 s old, and the printer and other people change orders too. So the
 * browser says whether its question named the missing receipt (`asked`), and the server reads the order again:
 *
 * | found                      | asked | cancel                    | done                 | print now              |
 * | -------------------------- | ----- | ------------------------- | -------------------- | ---------------------- |
 * | waiting                    | yes   | cancels, no receipt       | 409, no receipt yet  | requests the print     |
 * | waiting                    | no    | 409, asks with the receipt | 409, no receipt yet | requests the print     |
 * | due, requested, in progress | yes  | 409, asks without it      | Shopware decides     | 409, no second receipt |
 * | cancelled or done          | yes   | 409, says so              | 409, says so         | 409, says so           |
 * | cancelled, has a print time | no   | Shopware decides          | Shopware decides     | 409, says so           |
 * | anything else              | no    | Shopware decides          | Shopware decides     | requests the print     |
 *
 * "Due" is every receipt whose print time has passed, also while the printer is probably `off`: somebody may switch it on
 * at any second. So the page asks and sends for such an order what it does for a due one, and nobody reads the hours for
 * a tap.
 *
 * What remains: the printer can take the order between this read and Shopware's change, some milliseconds, or have it in
 * its queue already. Then the receipt of a cancelled order prints.
 */
export const WISHED_AT = "shopbite_wished_at";
export const PRINT_AT = "shopbite_print_at";
const REQUESTED_AT = "shopbite_print_requested_at";
export const PRINTED_AT = "shopbite_printed_at";

/** The printer asks every 10 s; as long as after "Jetzt drucken". */
const PRINT_GRACE = MINUTE;
/** The printer's `ReprintRequest::WINDOW`. */
const REQUEST_COUNTS = DAY;

/** What the rules need of an order; `customFields` hold what anybody has written there. */
export interface OrderFacts {
  customFields: Record<string, unknown> | null;
  stateMachineState: { technicalName: string };
}

const MOMENT = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:Z|([+-])(\d{2})(?::?(\d{2}))?)$/;

/** The instant of an ISO 8601 text with an offset, by the printer's rules (`Moment`); null = missing or unreadable. */
export function momentOf(value: unknown): number | null {
  const match = typeof value === "string" ? MOMENT.exec(value) : null;
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map((part) => Number(part ?? 0)) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const wall = Date.UTC(
    year,
    month - 1,
    day,
    hour,
    minute,
    second,
    Number((match[7] ?? "").slice(0, 3).padEnd(3, "0")),
  );
  // February 30 would become March 2
  if (new Date(wall).getUTCDate() !== day || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59)
    return null;
  // like PHP, and so the printer: up to 24:59 with minutes, any two digits without
  if (match[10] !== undefined && (Number(match[9]) > 24 || Number(match[10]) > 59)) return null;
  const offset = (Number(match[9] ?? 0) * 60 + Number(match[10] ?? 0)) * MINUTE;
  return match[8] === "-" ? wall + offset : wall - offset;
}

const label = (instant: number, timeZone: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("de-DE", { timeZone, ...options }).format(instant);
/** "Samstag, 2. Januar" */
export const dayLabel = (instant: number, timeZone: string) =>
  label(instant, timeZone, { weekday: "long", day: "numeric", month: "long" });
/** "18:30" */
export const timeLabel = (instant: number, timeZone: string) =>
  label(instant, timeZone, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** "Samstag, 2. Januar um 18:30 Uhr" */
export const momentLabel = (instant: number, timeZone: string) =>
  `${dayLabel(instant, timeZone)} um ${timeLabel(instant, timeZone)} Uhr`;

export const midnightOf = (now: number, timeZone: string) => instantOf(dayOf(now, timeZone), timeZone);
/** "2027-01-02" of `dayOf` */
export const dateOf = (day: number) => new Date(day).toISOString().slice(0, 10);

export const UNFINISHED = ["open", "in_progress"];
export const isUnfinished = (order: Pick<OrderFacts, "stateMachineState">) =>
  UNFINISHED.includes(order.stateMachineState.technicalName);

/** The moment that says the day an order is due, null = the one it was placed at. */
const dueMoment = (fields: OrderFacts["customFields"]) => momentOf(fields?.[WISHED_AT]) ?? momentOf(fields?.[PRINT_AT]);

/** The day an order is due, as `dayOf` gives it, to compare with that of now. */
export function dueDay(order: { orderDateTime: string; customFields: OrderFacts["customFields"] }, timeZone: string) {
  const placed = dayOf(Date.parse(order.orderDateTime), timeZone);
  const dueAt = dueMoment(order.customFields);
  return dueAt === null ? placed : Math.max(placed, dayOf(dueAt, timeZone));
}

/** The day an unfinished order was due when that is over, null for every other one. */
export function leftFrom(order: { orderDateTime: string } & OrderFacts, now: number, timeZone: string): string | null {
  const day = dueDay(order, timeZone);
  // `day` is a wall clock already
  return isUnfinished(order) && day < dayOf(now, timeZone) ? dayLabel(day, "UTC") : null;
}

/** What the browser shows of an order that was placed on an earlier day than it is due; null for every other one. */
export function preorderOf(
  order: { orderDateTime: string; customFields: OrderFacts["customFields"] },
  now: number,
  timeZone: string,
): Preorder | null {
  const placedAt = Date.parse(order.orderDateTime);
  const wishedAt = momentOf(order.customFields?.[WISHED_AT]);
  const day = dueDay(order, timeZone);
  if (day <= dayOf(placedAt, timeZone)) return null;
  return {
    later: day > dayOf(now, timeZone),
    day: dateOf(day),
    dayLabel: dayLabel(day, "UTC"),
    time: wishedAt === null ? null : timeLabel(wishedAt, timeZone),
    placed: momentLabel(placedAt, timeZone),
  };
}

/**
 * The line the storefront writes below the wished time, "Wunschtag: Samstag, 02.01.2027", German in every language.
 * null = the card does not name the wished day, so whatever the comment says of it stays.
 */
export function wishedDayLine(preorder: Preorder | null): string | null {
  if (!preorder?.time) return null;
  const options = { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" } as const;
  return `Wunschtag: ${label(Date.parse(preorder.day), "UTC", options)}`;
}

function isRequested(fields: OrderFacts["customFields"], now: number): boolean {
  const requestedAt = momentOf(fields?.[REQUESTED_AT]);
  const printedAt = momentOf(fields?.[PRINTED_AT]);
  return requestedAt !== null && now - requestedAt <= REQUEST_COUNTS && (printedAt === null || printedAt < requestedAt);
}

/** The printer is probably off at this moment, and has a minute to print once it is on. */
export const isPrinterOff = (printAt: number, onAt: number | null, at: number) =>
  onAt !== null && onAt > printAt && at >= printAt && at - onAt <= PRINT_GRACE;

/** `onAt`: `printerOnAt`; null = not asked, or an order for the day it was placed on. */
export function receiptOf(
  order: OrderFacts,
  now: number,
  timeZone: string,
  onAt: number | null = null,
): OrderReceipt | null {
  const state = order.stateMachineState.technicalName;
  const printAt = momentOf(order.customFields?.[PRINT_AT]);
  if (printAt === null || isRequested(order.customFields, now)) return null;
  const printedAt = momentOf(order.customFields?.[PRINTED_AT]);
  if (state === "in_progress" && printAt > now && printedAt === null)
    return { state: "missing", text: "Kein Bon gedruckt" };
  if (state !== "open") return null;
  if (printAt > now) {
    const today = dayOf(printAt, timeZone) === dayOf(now, timeZone);
    const day = today ? "heute" : `am ${dayLabel(printAt, timeZone)}`;
    return { state: "waiting", text: `Bon druckt ${day} um ${timeLabel(printAt, timeZone)} Uhr` };
  }
  if (printedAt !== null && printedAt >= printAt) return null;
  if (isPrinterOff(printAt, onAt, now)) return { state: "off", text: "Bon druckt, sobald der Drucker an ist" };
  return now - printAt > PRINT_GRACE
    ? { state: "overdue", text: "Drucker antwortet nicht" }
    : { state: "due", text: "Bon druckt jetzt" };
}

export interface Refusal {
  message: string;
  /** the person can decide anew, about what is so now */
  askAgain: boolean;
}

/** Why a tap is not carried out, null = it is (the second table above). */
export function refusalOf(
  tap: "storniert" | "fertig" | "drucken",
  order: OrderFacts,
  asked: boolean,
  now: number,
): Refusal | null {
  const state = order.stateMachineState.technicalName;
  // the zone is only for the text
  const waiting = receiptOf(order, now, "UTC")?.state === "waiting";
  if (waiting) {
    if (tap === "drucken" || (tap === "storniert" && asked)) return null;
    return tap === "storniert"
      ? { message: "Der Bon dieser Bestellung druckt erst später.", askAgain: true }
      : { message: "Der Bon dieser Bestellung druckt erst später. Bitte zuerst drucken.", askAgain: false };
  }
  const cancelledPreorder =
    tap === "drucken" && state === "cancelled" && momentOf(order.customFields?.[PRINT_AT]) !== null;
  if (!asked && !cancelledPreorder) return null;
  if (state === "cancelled") return { message: "Die Bestellung ist inzwischen storniert.", askAgain: false };
  if (state === "completed") return { message: "Die Bestellung ist inzwischen fertig.", askAgain: false };
  if (tap === "fertig") return null;
  const askAgain = tap === "storniert";
  if (state === "in_progress") return { message: "Die Bestellung ist inzwischen in Arbeit.", askAgain };
  if (isRequested(order.customFields, now)) return { message: "Der Druck ist inzwischen angefordert.", askAgain };
  return { message: "Der Bon ist inzwischen fällig und kann jeden Moment drucken.", askAgain };
}

/** For the handlers: 409 with what is so now. */
export function assertAsAsked(...tap: Parameters<typeof refusalOf>) {
  const refusal = refusalOf(...tap);
  if (!refusal) return;
  throw createError({ statusCode: 409, statusMessage: refusal.message, data: { askAgain: refusal.askAgain } });
}

const sinceFilter = (field: string, now: number) => ({
  type: "range",
  field: `customFields.${field}`,
  parameters: { gte: dateOf(now - 6 * DAY) },
});
/**
 * A filter for Shopware that lets orders through that are wished today or later. Only to keep the answer small, never to
 * decide: six days of room cover every offset a moment can be written with, whether Shopware compares it as text or
 * (once the plugin defines the field) as a date. Unreadable values may come through or not.
 */
export const wishedFilter = (now: number) => sinceFilter(WISHED_AT, now);
/** The same for orders whose receipt prints today or later: an unreadable wished moment may not come through above. */
export const printFilter = (now: number) => sinceFilter(PRINT_AT, now);

/**
 * All orders in the order they are shown (lists: shared/utils/orderLists.ts): new ones and those of today with the
 * newest on top, where an order is as new as its receipt, or, when that is overdue, as the moment the printer should have
 * been on (`onAt`); then what stands by today, and the later days, the next first.
 */
export function sortForDisplay(
  orders: { order: ShopwareOrder; summary: OrderSummary; onAt?: number | null }[],
): OrderSummary[] {
  const block = ({ summary }: (typeof orders)[number]) => (isForLaterDay(summary) ? 2 : standsBy(summary) ? 1 : 0);
  const placed = ({ order }: (typeof orders)[number]) => Date.parse(order.orderDateTime);
  const dueAt = (entry: (typeof orders)[number]) =>
    Math.max(
      placed(entry),
      momentOf(entry.order.customFields?.[PRINT_AT]) ?? 0,
      entry.summary.receipt?.state === "overdue" ? (entry.onAt ?? 0) : 0,
    );
  const wishedAt = (entry: (typeof orders)[number]) => dueMoment(entry.order.customFields) ?? 0;
  return [...orders]
    .sort(
      (a, b) =>
        block(a) - block(b) ||
        (block(a) === 0 ? dueAt(b) - dueAt(a) : wishedAt(a) - wishedAt(b)) ||
        placed(a) - placed(b),
    )
    .map(({ summary }) => summary);
}
