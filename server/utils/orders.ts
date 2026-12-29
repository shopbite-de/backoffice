import type { H3Event } from "h3";
import type { OrderLine, OrderStatus, OrderSummary } from "#shared/types/backoffice";
import { DEFAULT_TIME_ZONE } from "./orderingPause";
import { leftFrom, preorderOf, receiptOf, wishedDayLine, type OrderFacts } from "./preorders";
import { isQuiet } from "./printerOff";

export interface LineItem {
  id: string;
  parentId: string | null;
  label: string;
  quantity: number;
  position: number;
}

export interface OrderAddress {
  id: string;
  street: string;
  zipcode: string;
  city: string;
  phoneNumber: string | null;
}

/** The order as the Admin API returns it with the associations of `ORDER_ASSOCIATIONS`. */
export interface ShopwareOrder {
  id: string;
  /** counts up with every order, to read on after the last one of a page */
  autoIncrement?: number;
  salesChannelId: string;
  orderNumber: string;
  orderDateTime: string;
  amountTotal: number;
  billingAddressId: string;
  customerComment: string | null;
  customFields: Record<string, unknown> | null;
  stateMachineState: { technicalName: string };
  orderCustomer: { firstName: string; lastName: string } | null;
  lineItems: LineItem[];
  addresses: OrderAddress[];
  deliveries: {
    shippingMethod: {
      id?: string;
      customFields: Record<string, unknown> | null;
      // custom fields merged over the language fallback, as Shopware reads them
      translated?: { customFields?: Record<string, unknown> | null };
    } | null;
    shippingOrderAddress: OrderAddress | null;
  }[];
  transactions: {
    createdAt: string;
    paymentMethod: { distinguishableName: string | null; name: string | null } | null;
    stateMachineState: { technicalName: string };
  }[];
}

export const ORDER_ASSOCIATIONS = {
  stateMachineState: {},
  orderCustomer: {},
  lineItems: {},
  addresses: {},
  deliveries: { associations: { shippingMethod: {}, shippingOrderAddress: {} } },
  transactions: { associations: { paymentMethod: {}, stateMachineState: {} } },
};

export const ORDER_INCLUDES = {
  order: [
    "id",
    "autoIncrement",
    "salesChannelId",
    "orderNumber",
    "orderDateTime",
    "amountTotal",
    "billingAddressId",
    "customerComment",
    "customFields",
    "stateMachineState",
    "orderCustomer",
    "lineItems",
    "addresses",
    "deliveries",
    "transactions",
  ],
  state_machine_state: ["technicalName"],
  order_customer: ["firstName", "lastName"],
  order_line_item: ["id", "parentId", "label", "quantity", "position"],
  order_delivery: ["shippingMethod", "shippingOrderAddress"],
  order_transaction: ["createdAt", "paymentMethod", "stateMachineState"],
  payment_method: ["distinguishableName", "name"],
  shipping_method: ["id", "customFields", "translated"],
  order_address: ["id", "street", "zipcode", "city", "phoneNumber"],
};

/**
 * The order-printer prints every "open" order and moves it to
 * "in_progress"; the backoffice never takes an order out of "open" itself,
 * or the kitchen would miss the receipt.
 */
const STATUS: Record<string, OrderStatus> = {
  open: "neu",
  in_progress: "in_arbeit",
  completed: "fertig",
  cancelled: "storniert",
};

// transaction states that mean the money is in (Shopware order_transaction state machine)
const PAID_STATES = new Set(["paid", "paid_partially", "authorized"]);

function toLines(items: LineItem[]): OrderLine[] {
  const byParent = new Map<string | null, LineItem[]>();
  for (const item of items) {
    const list = byParent.get(item.parentId) ?? [];
    list.push(item);
    byParent.set(item.parentId, list);
  }
  return (byParent.get(null) ?? [])
    .sort((a, b) => a.position - b.position)
    .map((item) => {
      // a dish with extras is a container line item: first child = dish
      const children = (byParent.get(item.id) ?? []).sort((a, b) => a.position - b.position);
      return {
        quantity: item.quantity,
        label: children[0]?.label ?? item.label,
        extras: children.slice(1).map((child) => child.label),
      };
    });
}

function textField(fields: Record<string, unknown> | null, key: string): string | null {
  const value = fields?.[key];
  return typeof value === "string" && value ? value : null;
}

/**
 * The storefront checkout writes the chosen time into the comment: "Wunschlieferzeit: 19:30" or
 * "Wunschabholzeit: 19:30", some orders "Wunschzeit: …". For another day a second line names the day. That one is left
 * out only when it is exactly `dayLine` (`wishedDayLine`): everything else may be from the guest and is shown.
 */
export function splitComment(
  comment: string | null,
  dayLine: string | null = null,
): { wishedTime: string | null; comment: string | null } {
  const text = comment?.trim() ?? "";
  const match = text.match(/^Wunsch(?:liefer|abhol)?zeit:\s*([^\n]+)\n?/i);
  if (!match) return { wishedTime: null, comment: text || null };
  const lines = text.slice(match[0].length).split("\n");
  if (lines[0] === dayLine) lines.shift();
  return { wishedTime: match[1]!.trim(), comment: lines.join("\n").trim() || null };
}

/** Pickup or delivery is the shipping method's custom field `shopbite_fulfillment` (ShopBite plugin); without it, delivery. */
export function isPickup(method: ShopwareOrder["deliveries"][number]["shippingMethod"]): boolean {
  const fields = method?.translated?.customFields ?? method?.customFields;
  return fields?.shopbite_fulfillment === "pickup";
}

export function toOrderSummary(
  order: ShopwareOrder,
  channelName: Map<string, string>,
  now = Date.now(),
  timeZone = DEFAULT_TIME_ZONE,
  onAt: number | null = null,
): OrderSummary {
  const delivery = order.deliveries[0];
  const pickup = isPickup(delivery?.shippingMethod ?? null);
  const address = delivery?.shippingOrderAddress;
  const billing = order.addresses.find((a) => a.id === order.billingAddressId);
  // the newest transaction counts (a failed online payment may be followed by a new one)
  const transaction = [...order.transactions].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const paymentName = transaction?.paymentMethod?.distinguishableName ?? transaction?.paymentMethod?.name ?? null;
  const preorder = preorderOf(order, now, timeZone);
  return {
    id: order.id,
    number: order.orderNumber,
    channel: channelName.get(order.salesChannelId) ?? "",
    createdAt: order.orderDateTime,
    status: STATUS[order.stateMachineState.technicalName] ?? "neu",
    total: order.amountTotal,
    mode: pickup ? "abholung" : "lieferung",
    customer: order.orderCustomer ? `${order.orderCustomer.firstName} ${order.orderCustomer.lastName}` : "Gast",
    address: !pickup && address ? `${address.street}, ${address.zipcode} ${address.city}` : null,
    phone: address?.phoneNumber || billing?.phoneNumber || null,
    ...splitComment(order.customerComment, wishedDayLine(preorder)),
    payment: paymentName
      ? { method: paymentName, paid: PAID_STATES.has(transaction!.stateMachineState.technicalName) }
      : null,
    printRequestedAt: textField(order.customFields, "shopbite_print_requested_at"),
    printedAt: textField(order.customFields, "shopbite_printed_at"),
    preorder,
    leftFrom: leftFrom(order, now, timeZone),
    receipt: receiptOf(order, now, timeZone, onAt),
    quiet: isQuiet(order, now, onAt),
    lines: toLines(order.lineItems),
  };
}

const PAGE = 100;

/**
 * Every order of these branches that the filter lets through, oldest first. Pages go on after the last order seen, not
 * by their number, so an order that no longer matches between two pages does not push another one out.
 */
export async function searchOrders(
  event: H3Event,
  channelIds: string[],
  filter: object,
  signal?: AbortSignal,
): Promise<ShopwareOrder[]> {
  if (!channelIds.length) return [];
  const search = (after: number | undefined, associations: Record<string, unknown>) =>
    adminSearch<ShopwareOrder>(
      event,
      "order",
      {
        limit: PAGE,
        filter: [
          { type: "equalsAny", field: "salesChannelId", value: channelIds },
          filter,
          ...(after === undefined ? [] : [{ type: "range", field: "autoIncrement", parameters: { gt: after } }]),
        ],
        sort: [{ field: "autoIncrement", order: "ASC" }],
        associations,
        includes: ORDER_INCLUDES,
      },
      signal,
    );
  const orders: ShopwareOrder[] = [];
  let associations: Partial<typeof ORDER_ASSOCIATIONS> = ORDER_ASSOCIATIONS;
  for (let after: number | undefined; ;) {
    const { data } = await search(after, associations).catch((error) => {
      // a role from before plugin 1.10 lacks payment_method:read: the orders still matter, just without the payment
      if (!(isError(error) && error.statusCode === 403 && associations.transactions)) throw error;
      const { transactions: _, ...withoutPayment } = ORDER_ASSOCIATIONS;
      associations = withoutPayment;
      return search(after, associations);
    });
    orders.push(...data.map((order) => (associations.transactions ? order : { ...order, transactions: [] })));
    if (data.length < PAGE) return orders;
    const last = data.at(-1)!.autoIncrement;
    // never the same page for ever, and never a list that is silently too short
    if (typeof last !== "number" || last <= (after ?? -1))
      throw createError({ statusCode: 502, statusMessage: "Shopware hat nicht alle Bestellungen geliefert" });
    after = last;
  }
}

/** One order as it is now, for a tap on it; 404 when it is none of this person's branches. */
export async function ownOrder(event: H3Event, id: string): Promise<OrderFacts> {
  const channels = await restaurantChannels(event);
  const found = await adminSearch<OrderFacts>(event, "order", {
    ids: [id],
    filter: [{ type: "equalsAny", field: "salesChannelId", value: channels.map((c) => c.id) }],
    associations: { stateMachineState: {} },
    includes: { order: ["id", "customFields", "stateMachineState"], state_machine_state: ["technicalName"] },
  });
  if (!found.data[0]) throw createError({ statusCode: 404, statusMessage: "Bestellung nicht gefunden" });
  return found.data[0];
}
