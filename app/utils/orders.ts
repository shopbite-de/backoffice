import { FetchError } from "ofetch";
import type { OrderStatus, OrderSummary } from "#shared/types/backoffice";

export const ORDER_STATUS: Record<OrderStatus, string> = {
  neu: "Neu",
  in_arbeit: "In Arbeit",
  fertig: "Fertig",
  storniert: "Storniert",
};

/** What stands next to "Jetzt drucken". What the server says of a receipt with a set time comes first. */
export function printState(order: OrderSummary, now: number): { label: string; warn: boolean } | null {
  if (order.receipt) {
    const { state, text } = order.receipt;
    // printed before and opened again: its next receipt is still to come
    const before = standsBy(order) && order.printedAt ? `Gedruckt um ${time(order.printedAt)}. ` : "";
    return { label: before + text, warn: state === "overdue" || state === "missing" };
  }
  const requested = order.printRequestedAt ? Date.parse(order.printRequestedAt) : null;
  const printed = order.printedAt ? Date.parse(order.printedAt) : null;
  if (requested && (!printed || printed < requested)) {
    return now - requested > 60_000
      ? { label: "Drucker antwortet nicht", warn: true }
      : { label: "Druck angefordert", warn: false };
  }
  return printed ? { label: `Gedruckt um ${time(order.printedAt!)}`, warn: false } : null;
}

/** The server refused a tap because the order has changed since the question, and the person can decide anew. */
export const asksAgain = (error: unknown): boolean =>
  error instanceof FetchError && error.statusCode === 409 && error.data?.data?.askAgain === true;
