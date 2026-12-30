import type { OrderSummary } from "#shared/types/backoffice";

/**
 * Makes a new order noticeable on the device that shows "Heute": a short chime and a vibration when one comes in, the
 * count in the tab title and on the app icon.
 *
 * How it sounds: `useBell`. What counts as new is exactly what the page lists under "Neu" (`isNew`, table in
 * shared/utils/orderLists.ts).
 *
 * The bell compares each list with what this page knows: every order it has seen since it was opened, as it was last.
 *
 * | the list                                             | bell                    | app icon           |
 * | ---------------------------------------------------- | ----------------------- | ------------------ |
 * | not known yet: loading, late, failed                 | silent                  | left as it is      |
 * | the first one, empty or not, also after a reload     | silent, now known       | its count          |
 * | every later one, also after failed reads             | by the next table       | its count          |
 * | taken away (403)                                     | silent, all stays known | cleared            |
 * | the branch is switched: "Heute" shows all of them    | nothing changes         | nothing changes    |
 * | page left, logout, another login: a page of its own  | starts anew             | cleared on leaving |
 *
 * One order in such a later list. An order for another day rings when the kitchen has to do something, not when it
 * arrives. However many ring in one list, the bell rings once; orders that left in the same list do not matter.
 *
 * | known as             | now                                                  | rings |
 * | -------------------- | ---------------------------------------------------- | ----- |
 * | not known            | "Neu", or in progress: printed between two reads     | yes   |
 * | not known            | standing by, done, cancelled                         | no    |
 * | standing by          | its receipt is due or overdue, or printed by itself  | yes   |
 * | standing by          | "Jetzt drucken" was tapped                           | no    |
 * | standing by          | still stands by, done, cancelled                     | no    |
 * | not known, standing by | in progress, printed before the warning (`quiet`)  | no    |
 * | in progress, done, cancelled | "Neu": somebody opened it again              | yes   |
 * | "Neu"                | anything                                             | no    |
 * | anything             | the same on the next day, then left from yesterday   | no    |
 * | anything             | gone; back again it is compared with what it was     | no    |
 *
 * "Standing by" (`standsBy`): it waits for its print time, or that has passed and the printer is probably still off. A
 * printer that is switched on before the shop opens, or within ten minutes after it, prints then, and nobody has to hear
 * that.
 *
 * An order that rang too early, because the hours could not be read, stands by again once they can, and rings a second
 * time with its warning: the first one was heard by nobody.
 */
export function useNewOrderAlert(orders: Ref<OrderSummary[] | null | undefined>, bell = useBell()) {
  const newOrders = computed(() => (orders.value ?? []).filter(isNew).length);
  /** every order this page has seen, as it was last; null until the first list is there */
  let known: Map<string, OrderSummary> | null = null;

  function badge(count: number) {
    try {
      if (count > 0) void navigator.setAppBadge?.(count);
      else void navigator.clearAppBadge?.();
    } catch {
      // not installed as an app
    }
  }

  onBeforeUnmount(() => badge(0));

  /** The second table above. */
  function rings(now: OrderSummary, was: OrderSummary | undefined) {
    const isHere = isNew(now) || (now.status === "in_arbeit" && !now.quiet);
    if (!was) return isHere;
    if (standsBy(was)) return isHere && now.printRequestedAt === was.printRequestedAt;
    return isNew(now) && !isNew(was);
  }
  watch(
    orders,
    (list) => {
      if (!list) {
        if (known) badge(0);
        return;
      }
      badge(newOrders.value);
      const before = known;
      known = new Map([...(before ?? []), ...list.map((order) => [order.id, order] as const)]);
      if (before && list.some((order) => rings(order, before.get(order.id)))) bell.ring("order");
    },
    { immediate: true },
  );

  return { newOrders, soundOn: bell.soundOn, needsTap: bell.needsTap };
}
