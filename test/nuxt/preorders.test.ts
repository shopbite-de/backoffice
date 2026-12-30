import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNuxtData, clearNuxtState, nextTick, refreshNuxtData, useAuthState } from "#imports";
import Heute from "../../app/pages/index.vue";
import Oeffnungszeiten from "../../app/pages/oeffnungszeiten.vue";
import type { HolidayWithOrders, OrderReceipt, OrderSummary, Preorder } from "../../shared/types/backoffice";
import { firstRead, flush, loggedIn, server } from "./server";

/* Orders for another day as the staff sees them: "Heute", the later days, the questions, the bell, the holidays. */
const TODAY = "/api/orders/today";
const saturday: Preorder = {
  later: true,
  day: "2027-01-02",
  dayLabel: "Samstag, 2. Januar",
  time: "18:30",
  placed: "Donnerstag, 31. Dezember um 19:04 Uhr",
};
const dueToday: Preorder = { ...saturday, later: false };
const waits: OrderReceipt = { state: "waiting", text: "Bon druckt am Samstag, 2. Januar um 17:00 Uhr" };
const off: OrderReceipt = { state: "off", text: "Bon druckt, sobald der Drucker an ist" };
const overdue: OrderReceipt = { state: "overdue", text: "Drucker antwortet nicht" };

function order(customer: string, change: Partial<OrderSummary> = {}): OrderSummary {
  return {
    id: customer,
    number: `Nr-${customer}`,
    channel: "Nord",
    createdAt: "2027-01-01T10:00:00.000Z",
    status: "neu",
    total: 10,
    mode: "abholung",
    customer,
    address: null,
    phone: null,
    wishedTime: "18:30",
    comment: null,
    payment: null,
    lines: [],
    printRequestedAt: null,
    printedAt: null,
    preorder: null,
    leftFrom: null,
    receipt: null,
    quiet: false,
    ...change,
  };
}
const answers = (...orders: OrderSummary[]) => (server.data[TODAY] = () => orders);
const refuses = (path: string, message: string, askAgain: boolean) =>
  (server.data[path] = () =>
    new Response(JSON.stringify({ statusMessage: message, data: { askAgain } }), {
      status: 409,
      headers: { "content-type": "application/json" },
    }));

let page: Awaited<ReturnType<typeof mountSuspended<typeof Heute>>>;
async function settle() {
  await flush();
  await nextTick();
  await flush();
}
async function visit(...orders: OrderSummary[]) {
  answers(...orders);
  const mounting = mountSuspended(Heute, { attachTo: document.body });
  await firstRead(mounting);
  await server.last().answer({});
  page = await mounting;
  await settle();
}
/** The next poll. */
async function read(...orders: OrderSummary[]) {
  answers(...orders);
  await refreshNuxtData("orders");
  await settle();
}
const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
/** The text of the section with this heading, null when there is none. */
const section = (heading: string) => {
  const title = page.findAll("h2, h3").find((h) => squash(h.text()).startsWith(heading));
  return title ? squash(title.element.closest("section")!.textContent) : null;
};
const bare = (text: string | null) => (text ?? "").replace(/\s/g, "");
const click = async (label: string, root: ParentNode = document) => {
  const button = [...root.querySelectorAll("button")].find((b) => bare(b.textContent).startsWith(bare(label)));
  if (!button) throw new Error(`no button ${label}`);
  button.click();
  await settle();
};
/** How many count as new, by the tab's title, which is written a moment later. */
async function expectNew(count: number) {
  await vi.waitFor(() => expect(document.title).toBe(count ? `(${count}) Heute` : "Heute"));
}
const dialog = () => document.querySelector("[role=alertdialog]");
const question = () => squash(dialog()?.textContent);

const vibrate = vi.fn();
beforeEach(() => {
  clearNuxtState();
  clearNuxtData();
  server.reset();
  useAuthState().value = loggedIn("nord");
  Object.defineProperty(navigator, "vibrate", { value: vibrate, configurable: true });
  vibrate.mockClear();
});
afterEach(() => page.unmount());

describe("Heute", () => {
  it("counts and lists only what is due today; later days have their own list, by day", async () => {
    await visit(
      order("Anna"),
      order("Berta", { preorder: dueToday, receipt: { state: "waiting", text: "Bon druckt heute um 17:00 Uhr" } }),
      order("Clara", { preorder: saturday, receipt: waits }),
      order("Dora", { preorder: { ...saturday, time: "19:00" }, receipt: waits }),
      order("Emma", { preorder: { ...saturday, day: "2027-01-03", dayLabel: "Sonntag, 3. Januar" }, receipt: waits }),
    );
    expect(squash(page.text())).toContain("2 Bestellungen · 20,00");
    expect(section("Neu")).toContain("Neu (1)");
    expect(section("Neu")).toContain("Anna");
    expect(section("Neu")).not.toContain("Berta");
    expect(section("Vorbestellt für heute")).toContain("Berta");
    expect(section("Vorbestellt für heute")).toContain("Abholung heute um 18:30 Uhr");
    expect(section("Vorbestellt für heute")).toContain("Bon druckt heute um 17:00 Uhr");
    expect(page.findAll("h3").map((h) => squash(h.text()))).toEqual([
      "Samstag, 2. Januar (2)",
      "Sonntag, 3. Januar (1)",
    ]);
    expect(section("Samstag, 2. Januar")).toContain("Abholung am Samstag, 2. Januar um 18:30 Uhr");
    expect(section("Samstag, 2. Januar")).toContain("Bon druckt am Samstag, 2. Januar um 17:00 Uhr");
    expect(section("Samstag, 2. Januar")).toContain("Bestellt am Donnerstag, 31. Dezember um 19:04 Uhr");
    expect(section("Samstag, 2. Januar")).not.toContain("Emma");
    await expectNew(1);
  });

  it("has no trace of all that without such orders", async () => {
    await visit(order("Anna"), order("Berta", { status: "in_arbeit" }), order("Clara", { status: "fertig" }));
    expect(page.findAll("h2").map((h) => squash(h.text()).replace(/ ?·.*/, ""))).toEqual([
      "Shop ist offen",
      "Neu (1)",
      "In Arbeit (1)",
      "Fertig (1)",
    ]);
    expect(page.findAll("h3")).toEqual([]);
    expect(page.text()).not.toMatch(/[Vv]orbestell|Spätere/);
  });

  it("an overdue receipt looks like a printer that does not answer, under Neu", async () => {
    await visit(order("Anna", { preorder: dueToday, receipt: overdue }));
    expect(section("Neu")).toContain("Drucker antwortet nicht");
    expect(section("Vorbestellt für heute")).toBeNull();
    expect(page.get(".text-destructive.font-medium").text()).toBe("Drucker antwortet nicht");
  });

  it("a receipt that is due before the printer is on: listed where it waited, without a warning", async () => {
    await visit(
      order("Anna", { preorder: dueToday, receipt: off }),
      order("Berta", { preorder: saturday, receipt: off }),
      order("Clara", { preorder: dueToday, receipt: off, printedAt: "2027-01-01T10:00:00.000Z" }),
    );
    expect(section("Neu")).toContain("Neu (0)");
    expect(section("Vorbestellt für heute")).toContain("Vorbestellt für heute (2)");
    expect(section("Vorbestellt für heute")).toContain("Anna");
    expect(section("Vorbestellt für heute")).toContain("Bon druckt, sobald der Drucker an ist");
    expect(section("Vorbestellt für heute")).toContain("Gedruckt um 11:00. Bon druckt, sobald der Drucker an ist");
    expect(section("Samstag, 2. Januar")).toContain("Berta");
    const lines = page.findAll("span").filter((s) => s.text() === off.text);
    expect(lines.map((line) => line.classes("text-muted-foreground"))).toEqual([true, true]);
    expect(page.text()).not.toContain("Drucker antwortet nicht");
    expect(squash(page.text())).toContain("2 Bestellungen · 20,00");
    await expectNew(0);
  });

  it("the buttons of such an order ask and send what they do for a due one", async () => {
    await visit(order("Anna", { preorder: dueToday, receipt: off }));
    expect(section("Vorbestellt für heute")).not.toContain("Fertig");
    await click("Jetzt drucken Nr-Anna");
    await click("Stornieren Nr-Anna");
    expect(question()).not.toMatch(/Bon|drucken/);
    await click("Ja, stornieren", dialog()!);
    expect(server.sent).toEqual([
      { path: "/api/orders/Anna/print", body: undefined },
      { path: "/api/orders/Anna/status", body: { status: "storniert" } },
    ]);
  });

  /** "Neu" and the tab title count the same orders. */
  async function expectUnderNew(...customers: string[]) {
    expect(section("Neu")).toContain(`Neu (${customers.length})`);
    for (const customer of customers) expect(section("Neu")).toContain(customer);
    await expectNew(customers.length);
  }

  it.each<[string, Partial<OrderSummary>]>([
    ["due", { receipt: { state: "due", text: "Bon druckt jetzt" } }],
    ["overdue", { receipt: overdue }],
    ["requested", { printRequestedAt: "2027-01-01T10:00:00.000Z" }],
    ["without a print time", {}],
  ])("an order of a later day whose receipt is %s is under Neu, and counted there only", async (_name, change) => {
    await visit(order("Anna", { preorder: saturday, ...change }), order("Berta"));
    await expectUnderNew("Anna", "Berta");
    expect(section("Spätere Tage")).toBeNull();
    // it is not one of today
    expect(squash(page.text())).toContain("1 Bestellung · 10,00");
  });

  it("no other order of a later day is counted as new", async () => {
    await visit(
      order("Anna", { preorder: saturday, receipt: waits }),
      order("Berta", { preorder: saturday, status: "in_arbeit" }),
      order("Clara", { preorder: saturday, status: "fertig" }),
      order("Dora", { preorder: saturday, status: "storniert" }),
    );
    await expectUnderNew();
    // the cancelled one is listed, but nobody has to make it
    expect(section("Samstag, 2. Januar")).toContain("Samstag, 2. Januar (3)");
    expect(section("Samstag, 2. Januar")).toContain("Dora");
  });

  it("an order that was opened again after its print says both", async () => {
    await visit(order("Anna", { preorder: saturday, receipt: waits, printedAt: "2027-01-01T10:00:00.000Z" }));
    expect(section("Samstag, 2. Januar")).toContain(`Gedruckt um 11:00. ${waits.text}`);
    await click("Stornieren Nr-Anna");
    expect(question()).toContain("Der Bon ist schon einmal gedruckt und druckt noch einmal");
    expect(question()).not.toContain("kein Bon");
  });

  it("an order left from yesterday is in one list, named with its day, and not counted as one of today", async () => {
    const leftFrom = "Freitag, 1. Januar";
    const preorder = { ...dueToday, day: "2027-01-01", dayLabel: leftFrom };
    await visit(
      order("Anna", { leftFrom }),
      order("Berta", { leftFrom, status: "in_arbeit", preorder }),
      order("Clara", { status: "in_arbeit" }),
      order("Dora", { leftFrom, receipt: { state: "waiting", text: "Bon druckt heute um 17:00 Uhr" } }),
    );
    expect(section("Neu")).toContain("Neu (1)");
    const label = page.findAll("p").find((p) => p.text().startsWith("Von gestern"))!;
    expect(label.text()).toBe("Von gestern, Freitag, 1. Januar");
    // across both columns of the head, not next to the payment
    expect(label.classes()).toContain("col-span-2");
    expect(squash(label.element.parentElement!.textContent)).toContain("10,00");
    expect(section("In Arbeit")).toContain("In Arbeit (2)");
    expect(section("In Arbeit")).toContain("Abholung am Freitag, 1. Januar um 18:30 Uhr");
    expect(section("Vorbestellt für heute")).toContain("Dora");
    for (const customer of ["Anna", "Berta", "Clara", "Dora"])
      expect(page.findAll("li p").filter((p) => p.text() === customer)).toHaveLength(1);
    expect(page.text().match(/Von gestern/g)).toHaveLength(3);
    expect(squash(page.text())).toContain("1 Bestellung · 10,00");
    await expectNew(1);
    await click("Fertig Nr-Berta");
    expect(server.sent).toEqual([{ path: "/api/orders/Berta/status", body: { status: "fertig" } }]);
  });

  it("a later order whose wished moment cannot be read claims no time", async () => {
    const preorder = { ...saturday, time: null };
    await visit(
      order("Anna", { preorder, receipt: waits, wishedTime: null }),
      order("Berta", { preorder, status: "storniert" }),
    );
    expect(section("Samstag, 2. Januar")).toContain("Wunschtermin nicht lesbar, Bon geplant für Samstag, 2. Januar");
    expect(section("Samstag, 2. Januar")).toContain("Storniert · Nr. Nr-Berta");
    expect(section("Samstag, 2. Januar")).not.toContain("null");
    // after "Jetzt drucken" it is under "Neu", with the time from the comment but no heading of a day
    await read(order("Anna", { preorder, printRequestedAt: "2027-01-01T10:00:00.000Z" }));
    expect(section("Neu")).toContain("Abholung um 18:30");
    expect(section("Neu")).toContain("Wunschtermin nicht lesbar, Bon geplant für Samstag, 2. Januar");
  });

  it('"Jetzt drucken" on a waiting order says that it still waited, on others nothing', async () => {
    await visit(order("Anna", { preorder: saturday, receipt: waits }), order("Berta"));
    await click("Jetzt drucken Nr-Anna");
    await click("Jetzt drucken Nr-Berta");
    expect(server.sent).toEqual([
      { path: "/api/orders/Anna/print", body: { waiting: true } },
      { path: "/api/orders/Berta/print", body: undefined },
    ]);
  });

  it("a print that was refused shows why, and what is so now", async () => {
    await visit(order("Anna", { preorder: saturday, receipt: waits }));
    refuses("/api/orders/Anna/print", "Die Bestellung ist inzwischen in Arbeit.", false);
    answers(order("Anna", { preorder: saturday, status: "in_arbeit", printedAt: "2027-01-01T10:00:00.000Z" }));
    await click("Jetzt drucken Nr-Anna");
    expect(section("Samstag, 2. Januar")).toContain("Die Bestellung ist inzwischen in Arbeit.");
    expect(section("Samstag, 2. Januar")).toContain("Gedruckt um 11:00");
  });
});

describe("cancelling", () => {
  it("an order that waits: the question names the missing receipt", async () => {
    await visit(order("Anna", { preorder: saturday, receipt: waits }));
    await click("Stornieren Nr-Anna");
    expect(question()).toContain("Bestellung Nr-Anna stornieren?");
    expect(question()).toContain(
      `Noch ist kein Bon gedruckt (${waits.text}). Nach dem Stornieren druckt auch keiner mehr.`,
    );
    expect(server.sent).toEqual([]);
    await click("Ja, stornieren", dialog()!);
    expect(server.sent).toEqual([{ path: "/api/orders/Anna/status", body: { status: "storniert", waiting: true } }]);
    expect(dialog()).toBeNull();
  });

  it("offers to print it now instead", async () => {
    await visit(order("Anna", { preorder: saturday, receipt: waits }));
    await click("Stornieren Nr-Anna");
    await click("Nicht stornieren, jetzt drucken", dialog()!);
    expect(server.sent).toEqual([{ path: "/api/orders/Anna/print", body: { waiting: true } }]);
  });

  it("any other order: the question and the request are as before", async () => {
    await visit(order("Anna"));
    await click("Stornieren Nr-Anna");
    expect(question()).not.toMatch(/Bon|drucken/);
    await click("Ja, stornieren", dialog()!);
    expect(server.sent).toEqual([{ path: "/api/orders/Anna/status", body: { status: "storniert" } }]);
  });

  it("asks anew when the receipt has printed while the question was open", async () => {
    await visit(order("Anna", { preorder: saturday, receipt: waits }));
    await click("Stornieren Nr-Anna");
    refuses("/api/orders/Anna/status", "Die Bestellung ist inzwischen in Arbeit.", true);
    answers(order("Anna", { preorder: saturday, status: "in_arbeit", printedAt: "2027-01-01T10:00:00.000Z" }));
    await click("Ja, stornieren", dialog()!);
    await vi.waitFor(() => expect(question()).toContain("Die Bestellung ist inzwischen in Arbeit."));
    // the reason stands by itself, not glued to the name
    const reason = [...dialog()!.querySelectorAll("span")].map((s) => s.textContent);
    expect(reason).toEqual(["Die Bestellung ist inzwischen in Arbeit."]);
    expect(question()).not.toContain("kein Bon");
    delete server.data["/api/orders/Anna/status"];
    await click("Ja, stornieren", dialog()!);
    expect(server.sent.at(-1)).toEqual({ path: "/api/orders/Anna/status", body: { status: "storniert" } });
  });

  it("does not ask anew with an old copy of the order when the list could not be read", async () => {
    await visit(order("Anna", { preorder: saturday, receipt: waits }));
    await click("Stornieren Nr-Anna");
    refuses("/api/orders/Anna/status", "Die Bestellung ist inzwischen in Arbeit.", true);
    server.data[TODAY] = () => new Response("{}", { status: 503, headers: { "content-type": "application/json" } });
    await click("Ja, stornieren", dialog()!);
    await vi.waitFor(() =>
      expect(squash(page.text())).toContain("Nicht storniert. Die Bestellung ist inzwischen in Arbeit."),
    );
    await settle();
    expect(squash(page.text())).toContain("Die Bestellungen konnten gerade nicht geladen werden");
    expect(dialog()).toBeNull();
    expect(server.sent).toHaveLength(1);
  });

  it("does not ask anew when somebody else has cancelled it", async () => {
    await visit(order("Anna", { preorder: saturday, receipt: waits }));
    await click("Stornieren Nr-Anna");
    refuses("/api/orders/Anna/status", "Die Bestellung ist inzwischen storniert.", false);
    answers(order("Anna", { preorder: saturday, status: "storniert" }));
    await click("Ja, stornieren", dialog()!);
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(section("Samstag, 2. Januar")).toContain("Die Bestellung ist inzwischen storniert.");
    expect(section("Samstag, 2. Januar")).toContain("Storniert für 18:30 Uhr");
  });

  // the answer to the tap still knew it as open, the list read after it is newer
  it.each<[string, OrderSummary["status"]]>([
    ["cancelled", "storniert"],
    ["done", "fertig"],
  ])("does not ask anew when the order is %s by the time the list is read again", async (_name, status) => {
    await visit(order("Anna", { preorder: saturday, receipt: waits }));
    await click("Stornieren Nr-Anna");
    refuses("/api/orders/Anna/status", "Die Bestellung ist inzwischen in Arbeit.", true);
    answers(order("Anna", { preorder: saturday, status }));
    await click("Ja, stornieren", dialog()!);
    await settle();
    expect(dialog()).toBeNull();
    expect(section("Samstag, 2. Januar")).toContain("Nicht storniert. Die Bestellung ist inzwischen in Arbeit.");
  });

  it("says at the top that nothing was cancelled when the order is gone from the list", async () => {
    await visit(order("Anna", { preorder: saturday, receipt: waits }), order("Berta"));
    await click("Stornieren Nr-Anna");
    refuses("/api/orders/Anna/status", "Die Bestellung ist inzwischen in Arbeit.", true);
    answers(order("Berta"));
    await click("Ja, stornieren", dialog()!);
    const MESSAGE = "Bestellung Nr-Anna nicht storniert. Die Bestellung ist inzwischen in Arbeit.";
    await vi.waitFor(() => expect(page.findAll("[role=alert]").map((a) => squash(a.text()))).toEqual([MESSAGE]));
    expect(dialog()).toBeNull();
    // gone with the next try
    await click("Stornieren Nr-Berta");
    expect(squash(page.text())).not.toContain(MESSAGE);
  });
});

/* The tables in app/composables/useNewOrderAlert.ts. */
describe("the bell", () => {
  const waiting = (change: Partial<OrderSummary> = {}) =>
    order("Anna", { preorder: saturday, receipt: waits, ...change });
  const free = (change: Partial<OrderSummary> = {}) => waiting({ receipt: null, ...change });
  const rings = () => vibrate.mock.calls.length;
  const broken = (status: number) =>
    (server.data[TODAY] = () => new Response("{}", { status, headers: { "content-type": "application/json" } }));
  async function readBroken(status: number) {
    broken(status);
    await refreshNuxtData("orders");
    await settle();
  }

  it.each([
    ["is due", waiting({ receipt: { state: "due", text: "" } }), 1, 1],
    ["has printed by itself", free({ status: "in_arbeit", printedAt: "2027-01-01T10:00:00.000Z" }), 1, 0],
    ["is asked for by hand", free({ printRequestedAt: "2027-01-01T10:00:00.000Z" }), 0, 1],
    ["was cancelled", free({ status: "storniert" }), 0, 0],
    ["still waits", waiting(), 0, 0],
  ])("a waiting order whose receipt %s", async (_name, then, count, isNew) => {
    await visit(waiting());
    await expectNew(0);
    await read(then);
    expect(rings()).toBe(count);
    await expectNew(isNew);
    // and never again
    await read({ ...then });
    await read({ ...then });
    expect(rings()).toBe(count);
    await expectNew(isNew);
  });

  it("does not ring when an order for another day arrives, but for one of now", async () => {
    await visit();
    await read(waiting());
    expect(rings()).toBe(0);
    await read(waiting(), order("Berta"));
    expect(rings()).toBe(1);
    await read(waiting(), order("Berta"), order("Clara"));
    expect(rings()).toBe(2);
    await expectNew(2);
  });

  it("does not ring for what was there when the page was opened", async () => {
    await visit(waiting({ receipt: overdue }), order("Berta"));
    await read(waiting({ receipt: overdue }), order("Berta"));
    expect(rings()).toBe(0);
  });

  it("does not ring when the day changes, but for an order that came right before", async () => {
    const list = (leftFrom: string | null, later: boolean) => [
      order("Anna", { leftFrom }),
      order("Berta", { leftFrom, status: "in_arbeit" }),
      order("Clara", { preorder: { ...saturday, later }, receipt: waits }),
      order("Dora", { preorder: { ...saturday, later }, status: "in_arbeit" }),
    ];
    await visit(...list(null, true));
    const leftFrom = "Freitag, 1. Januar";
    await read(...list(leftFrom, false));
    // the limit has passed
    await read(...list(null, false).slice(2));
    // the hours were read anew, and it has not
    await read(...list(leftFrom, false));
    expect(rings()).toBe(0);
    await read(...list(leftFrom, false), order("Emma", { leftFrom }));
    expect(rings()).toBe(1);
  });

  // one order in two lists after another: every pair of the second table
  const AS: Record<string, Partial<OrderSummary> | null> = {
    gone: null,
    waiting: { receipt: waits },
    "due, printer off": { receipt: off },
    overdue: { receipt: overdue },
    new: {},
    requested: { printRequestedAt: "2027-01-01T10:00:00.000Z" },
    "in progress": { status: "in_arbeit" },
    "printed before the opening": { status: "in_arbeit", quiet: true },
    done: { status: "fertig" },
    cancelled: { status: "storniert" },
  };
  const RINGS: Record<string, string[]> = {
    gone: ["overdue", "new", "requested", "in progress"],
    waiting: ["overdue", "new", "in progress"],
    "due, printer off": ["overdue", "new", "in progress"],
    overdue: [],
    new: [],
    requested: [],
    "in progress": ["overdue", "new", "requested"],
    "printed before the opening": ["overdue", "new", "requested"],
    done: ["overdue", "new", "requested"],
    cancelled: ["overdue", "new", "requested"],
  };
  const pairs = Object.keys(AS).flatMap((was) =>
    Object.keys(AS).map((now) => [was, now, RINGS[was]!.includes(now) ? 1 : 0] as const),
  );
  it.each(pairs)("an order that was %s and is %s now: rings %i times", async (was, now, count) => {
    const list = (as: string) => (AS[as] ? [order("Anna", AS[as])] : []);
    await visit(...list(was));
    expect(rings()).toBe(0);
    await read(...list(now));
    expect(rings()).toBe(count);
    await read(...list(now));
    expect(rings()).toBe(count);
  });

  it("a tab that was open all night: silent until the shop has opened, then once for the missing receipt", async () => {
    const today = { preorder: dueToday };
    await visit(waiting());
    for (const receipt of [waits, off, off]) await read(waiting({ ...today, receipt }));
    expect(rings()).toBe(0);
    await expectNew(0);
    await read(waiting({ ...today, receipt: overdue }));
    expect(rings()).toBe(1);
    await expectNew(1);
    await read(waiting({ ...today, receipt: overdue }));
    await read(waiting({ ...today, receipt: null, status: "in_arbeit", printedAt: "2027-01-02T16:05:00.000Z" }));
    expect(rings()).toBe(1);
  });

  it("the same when the printer was switched on in time: never", async () => {
    await visit(waiting());
    await read(waiting({ preorder: dueToday, receipt: off }));
    const inProgress = { status: "in_arbeit", printedAt: "2027-01-02T15:00:00.000Z", quiet: true } as const;
    await read(free({ preorder: dueToday, ...inProgress }));
    await read(free({ preorder: dueToday, ...inProgress }));
    expect(rings()).toBe(0);
  });

  it("a tab opened before the opening rings with the warning, one opened after it is silent", async () => {
    await visit(waiting({ preorder: dueToday, receipt: off }));
    await read(waiting({ preorder: dueToday, receipt: overdue }));
    expect(rings()).toBe(1);
    page.unmount();
    vibrate.mockClear();
    await visit(waiting({ preorder: dueToday, receipt: overdue }));
    expect(section("Neu")).toContain("Drucker antwortet nicht");
    await read(waiting({ preorder: dueToday, receipt: overdue }));
    expect(rings()).toBe(0);
  });

  it("a warning that came too early, without the hours, comes again when it is time", async () => {
    await visit(waiting());
    await read(waiting({ receipt: overdue }));
    await read(waiting({ receipt: off }));
    expect(rings()).toBe(1);
    await read(waiting({ receipt: overdue }));
    expect(rings()).toBe(2);
  });

  it("the first order after an empty list rings, and each one after it", async () => {
    await visit();
    await read();
    await read(order("Anna"));
    expect(rings()).toBe(1);
    await read(order("Anna"), order("Berta"));
    expect(rings()).toBe(2);
  });

  it("two that arrive together ring once", async () => {
    await visit();
    await read(order("Anna"), order("Berta"));
    expect(rings()).toBe(1);
  });

  it("an order that comes rings, also when another one goes in the same list", async () => {
    await visit(order("Anna"));
    await read(order("Berta"));
    expect(rings()).toBe(1);
    await read(order("Berta", { status: "in_arbeit" }), order("Clara"));
    expect(rings()).toBe(2);
  });

  it("an order that was missing in one list does not ring when it is back", async () => {
    await visit(order("Anna"));
    await read();
    await read(order("Anna"));
    expect(rings()).toBe(0);
  });

  it.each([403, 503])(
    "a first read that fails (%i): what is in the first list is silent, the next rings",
    async (is) => {
      const mounting = mountSuspended(Heute, { attachTo: document.body });
      broken(is);
      await firstRead(mounting);
      await server.last().answer({});
      page = await mounting;
      await settle();
      await readBroken(is);
      await read(order("Anna"));
      expect(rings()).toBe(0);
      await expectNew(1);
      await read(order("Anna"), order("Berta"));
      expect(rings()).toBe(1);
    },
  );

  it("a first list that comes late is silent, the next order rings", async () => {
    let release = () => {};
    server.hold.set(TODAY, new Promise<void>((resolve) => (release = resolve)));
    answers(order("Anna"));
    const mounting = mountSuspended(Heute, { attachTo: document.body });
    await firstRead(mounting);
    await server.last().answer({});
    await flush();
    expect(document.title).not.toContain("(1)");
    release();
    server.hold.clear();
    page = await mounting;
    await settle();
    expect(rings()).toBe(0);
    await read(order("Anna"), order("Berta"));
    expect(rings()).toBe(1);
  });

  it.each([403, 503])("reads that fail in between (%i): only what is new since then rings", async (is) => {
    await visit(order("Anna"));
    await readBroken(is);
    await readBroken(is);
    await read(order("Anna"));
    expect(rings()).toBe(0);
    await readBroken(is);
    await read(order("Anna"), order("Berta"));
    expect(rings()).toBe(1);
  });

  it("opened again, by a reload or from another page: silent, then as before", async () => {
    await visit(order("Anna"));
    page.unmount();
    await visit(order("Anna"), order("Berta"));
    expect(rings()).toBe(0);
    page.unmount();
    clearNuxtData();
    await visit(order("Anna"), order("Berta"));
    expect(rings()).toBe(0);
    await read(order("Anna"), order("Berta"), order("Clara"));
    expect(rings()).toBe(1);
  });

  it("a switch of the branch rings for nothing that was there, and the next order rings", async () => {
    await visit(order("Anna"));
    server.branch = "sued";
    useAuthState().value = loggedIn("sued");
    await settle();
    await read(order("Anna"));
    expect(rings()).toBe(0);
    await read(order("Anna"), order("Berta", { channel: "Süd" }));
    expect(rings()).toBe(1);
  });

  it("another login: its orders are silent, also with a late answer to the one before", async () => {
    await visit(order("Anna"));
    let release = () => {};
    server.hold.set(TODAY, new Promise<void>((resolve) => (release = resolve)));
    void refreshNuxtData("orders");
    await flush();
    useAuthState().value = { loggedIn: false };
    page.unmount();
    server.hold.clear();
    useAuthState().value = loggedIn("sued");
    await visit(order("Berta"), order("Clara"));
    release();
    await settle();
    await read(order("Berta"), order("Clara"));
    expect(rings()).toBe(0);
    await expectNew(2);
    await read(order("Berta"), order("Clara"), order("Dora"));
    expect(rings()).toBe(1);
  });

  describe("sound", () => {
    const notes = vi.fn();
    const node = () => ({ connect: (next: unknown) => next, gain: param, frequency: param, start: notes, stop() {} });
    const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
    beforeEach(() => {
      notes.mockClear();
      localStorage.clear();
      const Audio = class extends EventTarget {
        state = "suspended";
        currentTime = 0;
        resume = async () => void (this.state = "running");
        close = async () => {};
        createOscillator = node;
        createGain = node;
      };
      Object.defineProperty(window, "AudioContext", { value: Audio, configurable: true });
    });
    afterEach(() => {
      Reflect.deleteProperty(window, "AudioContext");
      localStorage.clear();
    });
    const tap = async () => {
      document.dispatchEvent(new Event("pointerdown"));
      await settle();
    };
    const HINT = "Einmal auf die Seite tippen, dann ist der Ton an.";

    it("on, and the page was tapped: two notes for the first order", async () => {
      await visit();
      await tap();
      expect(page.text()).not.toContain(HINT);
      await read(order("Anna"));
      expect(notes).toHaveBeenCalledTimes(2);
      expect(rings()).toBe(1);
    });

    it("on, but not tapped yet: no sound, the page asks for the tap, which rings for nothing gone by", async () => {
      await visit();
      await read(order("Anna"));
      expect(notes).not.toHaveBeenCalled();
      expect(rings()).toBe(1);
      expect(page.text()).toContain(HINT);
      await tap();
      expect(notes).not.toHaveBeenCalled();
      expect(page.text()).not.toContain(HINT);
      await read(order("Anna"), order("Berta"));
      expect(notes).toHaveBeenCalledTimes(2);
    });

    it("off: no sound and no hint, only the vibration", async () => {
      localStorage.setItem("sb-order-sound", "0");
      await visit();
      await tap();
      await read(order("Anna"));
      expect(notes).not.toHaveBeenCalled();
      expect(rings()).toBe(1);
      expect(page.text()).not.toContain(HINT);
    });
  });
});

describe("the count on the app icon", () => {
  let icon: number | null;
  beforeEach(() => {
    // left over from an app that was killed
    icon = 7;
    const badge = {
      setAppBadge: async (count: number) => void (icon = count),
      clearAppBadge: async () => void (icon = null),
    };
    for (const [name, value] of Object.entries(badge))
      Object.defineProperty(navigator, name, { value, configurable: true });
  });
  afterEach(() => {
    for (const name of ["setAppBadge", "clearAppBadge"]) Reflect.deleteProperty(navigator, name);
  });

  it("is there as soon as the page opens with new orders, follows them, and goes with the page", async () => {
    await visit(order("Anna"), order("Berta"), order("Clara", { preorder: saturday, receipt: waits }));
    expect(icon).toBe(2);
    await read(order("Anna"));
    expect(icon).toBe(1);
    page.unmount();
    expect(icon).toBeNull();
    await visit(order("Anna"));
    expect(icon).toBe(1);
  });

  it("is cleared when the page opens without new orders", async () => {
    await visit();
    expect(icon).toBeNull();
  });

  it("is left alone until the first list is there, and cleared when the list is taken away", async () => {
    const refused = () => new Response("{}", { status: 403, headers: { "content-type": "application/json" } });
    server.data[TODAY] = refused;
    const mounting = mountSuspended(Heute, { attachTo: document.body });
    await firstRead(mounting);
    await server.last().answer({});
    page = await mounting;
    await settle();
    expect(icon).toBe(7);
    await read(order("Anna"));
    expect(icon).toBe(1);
    server.data[TODAY] = refused;
    await refreshNuxtData("orders");
    await settle();
    expect(icon).toBeNull();
  });
});

describe("holidays", () => {
  const HOLIDAYS = "/api/holidays";
  const closed = (id: string, orders: HolidayWithOrders["orders"]): HolidayWithOrders => ({
    reservations: [],
    id,
    start: "2027-01-02",
    end: "2027-01-02",
    orders,
  });
  const erika = {
    id: "1",
    number: "10001",
    customer: "Erika Muster",
    phone: "0123 456",
    when: "Samstag, 2. Januar um 18:30 Uhr",
  };
  async function open(list: HolidayWithOrders[]) {
    server.data[HOLIDAYS] = () => list;
    page = (await mountSuspended(Oeffnungszeiten, { attachTo: document.body })) as unknown as typeof page;
    await settle();
  }
  async function enter(list: HolidayWithOrders[] | (() => unknown)) {
    // the answer to the save, then the list
    let saved = false;
    server.data[HOLIDAYS] = () =>
      saved ? (typeof list === "function" ? list() : list) : ((saved = true), { id: "new", start: "", end: "" });
    await page.findAll("form").at(-1)!.trigger("submit");
    await settle();
  }

  it("entering one lists the orders of that day, and says so", async () => {
    await open([]);
    await enter([closed("new", [erika])]);
    const text = squash(page.text());
    expect(text).toContain("Es gibt schon Bestellungen, sie stehen in der Liste.");
    expect(text).toContain("Für diesen Tag gibt es schon 1 Bestellung");
    expect(text).toContain("Nichts wird von selbst storniert.");
    expect(text).toContain("Samstag, 2. Januar um 18:30 Uhr");
    expect(text).toContain("Nr. 10001 · Erika Muster");
    expect(page.get('a[href="tel:0123456"]').text()).toContain("0123 456");
    // nothing but the holiday was written
    expect(server.sent.map(({ path }) => path)).toEqual([HOLIDAYS]);
  });

  it("without orders nothing is said about them", async () => {
    await open([]);
    await enter([closed("new", [])]);
    const text = squash(page.text());
    expect(text).toContain("Eingetragen, der Shop nimmt an diesen Tagen keine Bestellungen an");
    expect(text).not.toMatch(/gibt es schon|geprüft/);
  });

  it.each<[string, () => unknown]>([
    ["failed", () => new Response("{}", { status: 503, headers: { "content-type": "application/json" } })],
    ["does not have it", () => []],
  ])("says that nobody checked when the list after the save %s", async (_name, answer) => {
    await open([]);
    await enter(answer);
    const NOT_CHECKED =
      "Eingetragen. Ob es schon Bestellungen gibt, konnte nicht geprüft werden. Bitte die Seite neu laden.";
    await vi.waitFor(() => expect(squash(page.text())).toContain(NOT_CHECKED));
    expect(squash(page.text())).not.toContain("Eingetragen, der Shop nimmt");
    // gone with the next try
    await enter([closed("new", [])]);
    expect(squash(page.text())).not.toContain("geprüft");
  });

  it("does not speak of orders to a person who may not read them", async () => {
    const session = loggedIn("nord");
    useAuthState().value = { ...session, capabilities: ["hours"] } as typeof session;
    await open([]);
    await enter(() => []);
    expect(squash(page.text())).toContain("Eingetragen. Die Liste konnte nicht neu geladen werden.");
    expect(squash(page.text())).not.toContain("schon Bestellungen");
  });

  it("says that it could not check, never that there are none", async () => {
    await open([closed("new", null)]);
    expect(squash(page.text())).toContain("schon Bestellungen gibt, konnte gerade nicht geprüft werden");
  });
});
