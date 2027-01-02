import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNuxtData, clearNuxtState, nextTick, useAuthState, useRouter, useState } from "#imports";
import Layout from "../../app/layouts/default.vue";
import Heute from "../../app/pages/index.vue";
import Einstellungen from "../../app/pages/reservierungen/einstellungen.vue";
import Tag from "../../app/pages/reservierungen/index.vue";
import type { RequestState, Reservation, ReservationDay, ReservationSettings } from "../../shared/types/backoffice";
import { firstRead, flush, loggedIn, server, state } from "./server";

/*
 * What guests ask for in the shop, as the staff meets it: the tables at useRequestList, useDecline and useTableRequests,
 * and at index.vue which list is shown.
 */
const DAY = "/api/reservations/day";
const SETTINGS = "/api/reservations/settings";
const WAITING = "/api/reservations/requests";
const TODAY = "2027-01-02";
const at = (hour: number) => Date.parse(`${TODAY}T${String(hour).padStart(2, "0")}:00:00+01:00`) / 60_000;
const idOf = (name: string) => name.charCodeAt(0).toString(16).padStart(32, "0");

type Change = Omit<Partial<Reservation>, "request"> & { request?: Partial<RequestState> };
const ask = (name: string, { request, ...change }: Change = {}): Reservation => ({
  id: idOf(name),
  revision: 1,
  phase: "asked",
  from: at(20),
  to: at(22),
  stays: null,
  blockedBy: null,
  day: TODAY,
  dayLabel: "Samstag, 2. Januar",
  startsAt: "2027-01-02T19:00:00.000Z",
  time: "20:00",
  timeNote: null,
  clock: "20:00",
  until: "22:00",
  people: 4,
  name,
  phone: "0123 456",
  note: null,
  tables: [{ id: "t2", name: "T2", room: "Gastraum" }],
  steps: ["confirm", "change", "decline"],
  said: "Anfrage, Tisch gehalten bis 18:50",
  fromYesterday: false,
  request: {
    day: "Heute",
    hold: "Antwort bis 18:50",
    isUrgent: false,
    sameNumber: 0,
    answer: null,
    by: null,
    isNews: false,
    ...request,
  },
  ...change,
});
const became = (phase: Reservation["phase"], answer: string, by: string | null, more: Change = {}): Change => ({
  revision: 2,
  phase,
  steps: phase === "expected" ? ["change", "cancel"] : [],
  ...more,
  request: { hold: null, answer, by, ...more.request },
});
const confirmed = became("expected", "Zugesagt", "theke, 18:31");
const declined = became("declined", "Abgelehnt", "theke, 18:31");
const late: Change = {
  phase: "unanswered",
  steps: ["confirm", "decline"],
  request: { hold: "Zeit vorbei", isUrgent: true },
};
const guest = (name: string, change: Partial<Reservation> = {}): Reservation => ({
  ...ask(name),
  phase: "due",
  steps: ["seat", "cancel"],
  said: "Jetzt erwartet",
  request: null,
  ...change,
});

/** what the plugin knows; the day is made of it like on the server */
let requests: Reservation[] | null;
let answered: Reservation[];
let guests: Reservation[];
let requestsAre: ReservationDay["requestsAre"];
const dayNow = (): ReservationDay => ({
  day: TODAY,
  label: "Samstag, 2. Januar",
  isToday: true,
  isPast: false,
  previous: "2027-01-01",
  next: "2027-01-03",
  holiday: false,
  hours: "17:00 bis 23:00",
  reservations: guests,
  rooms: [
    {
      id: "r1",
      name: "Gastraum",
      tables: [{ id: "t2", name: "T2", minPeople: 2, maxPeople: 4, active: true, now: null }],
    },
  ],
  views: [{ label: "Abend", from: at(17), to: at(23), ticks: [], slots: [], closed: [] }],
  view: 0,
  now: { at: at(17), label: "17:00" },
  requests: requestsAre === "failed" ? null : requests,
  requestsAre,
  answered,
});
const settings = (isOn: boolean | null): ReservationSettings => ({
  mode: "book",
  online:
    isOn === null
      ? null
      : {
          isOn,
          minimumNoticeMinutes: 120,
          daysAhead: 60,
          lastArrivalMinutes: 60,
          largestOnlineGroup: 9,
          holdMinutes: 120,
        },
  messages: null,
  tellsCancelled: false,
  durations: [{ upToPeople: null, minutes: 120 }],
  deleteAfterDays: 30,
  lastDeletion: null,
  deletionOverdue: false,
});
const refusal = (status: number, statusMessage: string, data?: object) =>
  new Response(JSON.stringify({ statusMessage, data }), { status, headers: { "content-type": "application/json" } });

const settle = async () => {
  await flush();
  await nextTick();
  await flush();
};
const pass = async (ms: number) => {
  vi.advanceTimersByTime(ms);
  await settle();
};
const poll = () => pass(20_000);
/** what was sent as an answer, "confirm Berg 1" */
const answers = () =>
  server.sent
    .filter((s) => /\/(confirm|decline|change)$/.test(s.path))
    .map((s) => {
      const [, id, step] = s.path.match(/(\w{32})\/([\w-]+)$/)!;
      return `${step} ${id === idOf("Berg") ? "Berg" : "Adam"} ${(s.body as { revision: number }).revision}`;
    });
const takes = (name: string, step: string, answer: () => unknown) =>
  (server.data[`/api/reservations/${idOf(name)}/${step}`] = answer);
/** the plugin does it, for this page and for every later reading */
const does = (name: string, step: "confirm" | "decline") =>
  takes(name, step, () => {
    const now = ask(name, step === "confirm" ? confirmed : declined);
    requests = requests!.filter((r) => r.id !== now.id);
    answered = [now];
    return now;
  });

type Page = Awaited<ReturnType<typeof mountSuspended>>;
let pages: Page[] = [];
async function open(component: Parameters<typeof mountSuspended>[0], route = "/reservierungen") {
  if (!pages.length) {
    await useRouter().push(route);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  }
  const mounting = mountSuspended(component, { attachTo: document.body, route: false });
  if (component === Heute) {
    // its ordering card waits for an answer of its own
    await firstRead(mounting);
    await server.last().answer(state("nord"));
  }
  pages.push(await mounting);
  await settle();
}
/** the page inside of the layout, which reads the settings and shows the number */
const openAll = async (component: Parameters<typeof mountSuspended>[0], route?: string) => {
  await open(Layout, route);
  await open(component, route);
};
const label = (element: Element) => {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll(".sr-only").forEach((hidden) => hidden.remove());
  return copy.textContent!.replace(/\s+/g, " ").trim();
};
const card = (name: string) => document.querySelector<HTMLElement>(`li[data-reservation="${idOf(name)}"]`);
const cards = () =>
  [...document.querySelectorAll("[aria-label=Anfragen] li")].map((li) => li.textContent.match(/Berg|Adam|Carl/)![0]);
const buttonIn = (root: Element | null, text: string) =>
  [...(root?.querySelectorAll<HTMLElement>("button, a") ?? [])].find((b) => label(b).startsWith(text));
async function tap(root: Element | null, text: string) {
  const button = buttonIn(root, text);
  if (!button) throw new Error(`no "${text}" in ${root?.textContent}`);
  button.click();
  await settle();
}
const body = () => document.body;
const panel = () => document.querySelector<HTMLElement>("aside, [role=dialog]")!;
const message = () => [...document.querySelectorAll("p[role=status]")].map((p) => p.textContent.trim()).join("");
/** what the layout says of a "no" that did not work, above everything */
const report = () =>
  document.querySelector<HTMLElement>("[data-report]")?.textContent.replace(/\s+/g, " ").trim() ?? "";
const closeReport = () => tap(document.querySelector("[data-report]"), "Verstanden");
const tab = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button[aria-pressed]")].find((b) => label(b).startsWith(name));
const isTab = (name: string) => tab(name)?.getAttribute("aria-pressed") === "true";
const touch = () => document.dispatchEvent(new Event("pointerdown"));
/** the number at "Reservierungen" in the navigation */
const number = () =>
  document.querySelector("nav a[href='/reservierungen'] .bg-primary")?.firstChild?.textContent ?? null;
const vibrate = vi.fn();
const rings = () => vibrate.mock.calls.filter(([pattern]) => pattern.length === 5).length;
const { matchMedia } = window;

beforeEach(() => {
  clearNuxtState();
  clearNuxtData();
  server.reset();
  requests = [];
  answered = [];
  guests = [];
  requestsAre = "known";
  server.data = new Proxy({} as typeof server.data, {
    get: (all, path: string) => all[path] ?? (path.startsWith(DAY) ? dayNow : undefined),
  });
  server.data[SETTINGS] = () => settings(true);
  server.data[WAITING] = () => ({ ids: requests && requests.map((r) => r.id) });
  useAuthState().value = {
    ...loggedIn("nord"),
    capabilities: ["orders", "reservations", "reservationSetup"],
  } as ReturnType<typeof loggedIn>;
  Object.defineProperty(navigator, "vibrate", { value: vibrate, configurable: true });
  vibrate.mockClear();
  window.matchMedia = (query) =>
    query === "(min-width: 48rem)"
      ? ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
      : matchMedia.call(window, query);
});
afterEach(() => {
  pages.forEach((page) => page.unmount());
  pages = [];
  document.body.innerHTML = "";
  window.matchMedia = matchMedia;
  vi.useRealTimers();
});

describe("which list is shown", () => {
  it("opens with the requests while one waits, and says all that is known of it", async () => {
    requests = [ask("Berg", { note: "Fenster" })];
    guests = [guest("Gast")];
    await openAll(Tag);
    expect(isTab("Anfragen")).toBe(true);
    for (const fact of ["20:00", "Heute", "Berg", "4 Pers.", "Tisch T2", "0123 456", "Fenster", "Antwort bis 18:50"])
      expect(card("Berg")!.textContent).toContain(fact);
    expect(card("Gast")).toBeNull();
    tab("Gäste")!.click();
    await settle();
    expect(card("Gast")).not.toBeNull();
    expect(card("Berg")).toBeNull();
  });
  it("says in the card and opened when others have the same number; what a guest typed is plain text", async () => {
    requests = [ask("Berg", { request: { sameNumber: 2 }, note: "<b>fett</b>" }), ask("Adam")];
    await openAll(Tag);
    expect(card("Berg")!.textContent).toContain("2 weitere Anfragen mit dieser Nummer");
    expect(card("Berg")!.textContent).toContain("<b>fett</b>");
    expect(card("Adam")!.textContent).not.toContain("weitere");
    card("Berg")!.querySelector<HTMLElement>("[data-open]")!.click();
    await settle();
    expect(panel().textContent).toContain("2 weitere Anfragen mit dieser Nummer");
  });
  it("opens with the guests when none waits; one that comes changes only the number", async () => {
    guests = [guest("Gast")];
    await openAll(Tag);
    expect(isTab("Gäste")).toBe(true);
    requests = [ask("Berg")];
    await poll();
    expect(isTab("Gäste")).toBe(true);
    expect(label(buttonIn(body(), "Anfragen")!)).toBe("Anfragen1");
    expect(number()).toBe("1");
  });
  it("goes back to the guests when none waits any more and nobody touches the page", async () => {
    requests = [ask("Berg")];
    does("Berg", "confirm");
    await openAll(Tag);
    await tap(card("Berg"), "Zusagen");
    touch();
    await poll();
    // it still says what became of it
    expect(isTab("Anfragen")).toBe(true);
    await pass(60_000);
    expect(isTab("Gäste")).toBe(true);
  });
  it.each<[string, ReservationSettings, Reservation[] | null]>([
    ["not switched on", settings(false), []],
    ["an older plugin", settings(null), null],
  ])("%s: the page is as before", async (_name, answer, none) => {
    server.data[SETTINGS] = () => answer;
    requests = none;
    guests = [guest("Gast")];
    await openAll(Tag);
    expect(document.body.textContent).not.toContain("Anfrage");
    expect(card("Gast")).not.toBeNull();
    expect(server.calls.filter((c) => c.includes("asked"))).toEqual([]);
  });
  it("switched off again, those that are left can still be answered", async () => {
    server.data[SETTINGS] = () => settings(false);
    requests = [ask("Berg")];
    await openAll(Tag);
    expect(buttonIn(card("Berg"), "Zusagen")).toBeDefined();
  });
});

describe("an answer", () => {
  it("one tap confirms, and the card says so at its place", async () => {
    requests = [ask("Adam"), ask("Berg")];
    does("Adam", "confirm");
    await openAll(Tag);
    touch();
    await tap(card("Adam"), "Zusagen");
    expect(answers()).toEqual(["confirm Adam 1"]);
    expect(cards()).toEqual(["Adam", "Berg"]);
    expect(card("Adam")!.textContent).toContain("Zugesagt");
    expect(buttonIn(card("Adam"), "Zusagen")).toBeUndefined();
    expect(buttonIn(card("Adam"), "Anrufen")!.getAttribute("href")).toBe("tel:0123456");
    expect(message()).toContain("Zugesagt: Adam");
  });
  it("nothing is sent twice while the first answer is on its way", async () => {
    requests = [ask("Berg")];
    does("Berg", "confirm");
    let release = () => {};
    server.hold.set(`/api/reservations/${idOf("Berg")}/confirm`, new Promise<void>((r) => (release = r)));
    await openAll(Tag);
    await tap(card("Berg"), "Zusagen");
    await tap(card("Berg"), "Speichert");
    await tap(card("Berg"), "Ablehnen");
    release();
    await settle();
    await pass(9000);
    expect(answers()).toEqual(["confirm Berg 1"]);
  });
  it("a no is sent after 8 seconds, and not at all after Rückgängig", async () => {
    requests = [ask("Berg")];
    does("Berg", "decline");
    await openAll(Tag);
    await tap(card("Berg"), "Ablehnen");
    expect(card("Berg")!.textContent).toContain("Wird abgelehnt");
    await pass(1000);
    await tap(body(), "Rückgängig");
    await pass(9000);
    expect(answers()).toEqual([]);
    expect(buttonIn(card("Berg"), "Zusagen")).toBeDefined();
    await tap(card("Berg"), "Ablehnen");
    await pass(7900);
    expect(answers()).toEqual([]);
    await pass(200);
    expect(answers()).toEqual(["decline Berg 1"]);
    expect(card("Berg")!.textContent).toContain("Abgelehnt");
  });
  it.each<[string, () => unknown]>([
    ["the message is closed", () => tap(body(), "Meldung schließen")],
    ["another one is declined", () => tap(card("Adam"), "Ablehnen")],
    ["another one is confirmed", () => tap(card("Adam"), "Zusagen")],
    ["the page is left", () => pages.pop()!.unmount()],
    ["the branch is switched", () => tapBranch()],
    [
      "the screen goes dark",
      () => {
        Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        Reflect.deleteProperty(document, "visibilityState");
      },
    ],
  ])("a no is sent at once when %s", async (_name, act) => {
    requests = [ask("Adam"), ask("Berg")];
    does("Berg", "decline");
    does("Adam", "confirm");
    await openAll(Tag);
    await tap(card("Berg"), "Ablehnen");
    await pass(1000);
    if (_name.includes("closed")) {
      const close = [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Meldung schließen"))!;
      close.click();
    } else await act();
    await settle();
    expect(answers()).toContain("decline Berg 1");
    expect(answers().filter((a) => a.startsWith("decline Berg"))).toHaveLength(1);
  });
  it("opened while it waits it is still tapped: it says so, and is sent 8 seconds after it was closed", async () => {
    requests = [ask("Berg")];
    does("Berg", "decline");
    await openAll(Tag);
    await tap(card("Berg"), "Ablehnen");
    await pass(1000);
    await openCard("Berg");
    expect(panel().textContent).toContain("Wird abgelehnt");
    expect(panel().textContent).toContain("erst gesendet, wenn Sie das hier schließen");
    expect(buttonIn(panel(), "Zusagen")).toBeUndefined();
    await pass(30_000);
    expect(answers()).toEqual([]);
    [...panel().querySelectorAll("button")].find((b) => b.textContent.includes("Schließen"))!.click();
    await settle();
    await pass(8200);
    expect(answers()).toEqual(["decline Berg 1"]);
  });
  it("opened while it waits it can be taken back there, and the same tap does not say yes", async () => {
    requests = [ask("Berg")];
    does("Berg", "confirm");
    await openAll(Tag);
    await tap(card("Berg"), "Ablehnen");
    await pass(1000);
    await openCard("Berg");
    await tap(panel(), "Rückgängig");
    await tap(panel(), "Zusagen");
    await pass(9000);
    expect(answers()).toEqual([]);
    await tap(panel(), "Zusagen");
    expect(answers()).toEqual(["confirm Berg 1"]);
  });
  it("stays as long as the mouse is on its message, and 8 seconds more", async () => {
    requests = [ask("Berg")];
    does("Berg", "decline");
    await openAll(Tag);
    await tap(card("Berg"), "Ablehnen");
    const bar = buttonIn(body(), "Rückgängig")!.parentElement!;
    const mouse = (type: string) => bar.dispatchEvent(new PointerEvent(type, { pointerType: "mouse" }));
    mouse("pointerenter");
    await pass(30_000);
    expect(buttonIn(body(), "Rückgängig")).toBeDefined();
    expect(answers()).toEqual([]);
    mouse("pointerleave");
    await pass(8200);
    expect(answers()).toEqual(["decline Berg 1"]);
  });
  it("stays as long as the keyboard is on Rückgängig", async () => {
    requests = [ask("Berg")];
    does("Berg", "decline");
    await openAll(Tag);
    await tap(card("Berg"), "Ablehnen");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    buttonIn(body(), "Rückgängig")!.focus();
    await pass(30_000);
    expect(answers()).toEqual([]);
    buttonIn(body(), "Gäste")!.focus();
    await pass(8200);
    expect(answers()).toEqual(["decline Berg 1"]);
  });
  it("the error of the first no leaves the second one its time and its way back", async () => {
    requests = [ask("Adam"), ask("Berg")];
    let fail = () => {};
    server.hold.set(`/api/reservations/${idOf("Berg")}/decline`, new Promise<void>((r) => (fail = r)));
    takes("Berg", "decline", () => refusal(500, "Gerade ist viel los"));
    await openAll(Tag);
    await tap(card("Berg"), "Ablehnen");
    await pass(1000);
    await tap(card("Adam"), "Ablehnen");
    fail();
    await settle();
    expect(report()).toContain("Berg");
    expect(message()).toContain("Adam wird abgelehnt");
    await pass(5000);
    expect(answers()).toEqual(["decline Berg 1"]);
    await tap(body(), "Rückgängig");
    await pass(9000);
    expect(answers()).toEqual(["decline Berg 1"]);
  });
  it.each<[string, () => unknown, string]>([
    ["refused", () => refusal(409, "Schon zugesagt", { reason: "changed" }), "wurde nicht abgelehnt"],
    ["without an answer", () => refusal(504, "weg"), "wurde vielleicht nicht abgelehnt"],
  ])(
    "a no that is %s after the page was left is said on the next page, without the guest",
    async (_name, answer, said) => {
      requests = [ask("Berg")];
      takes("Berg", "decline", answer);
      await openAll(Tag);
      await tap(card("Berg"), "Ablehnen");
      await pass(1000);
      pages.pop()!.unmount();
      await settle();
      expect(report()).toContain(said);
      expect(report()).not.toContain("Berg");
      expect(JSON.stringify(useState("decline-failures").value)).not.toMatch(/Berg|0123/);
      await pass(900);
      await closeReport();
      expect(report()).toBe("");
    },
  );
  it.each<["the logout" | "the switch of the branch", () => void | Promise<void>]>([
    [
      "the logout",
      () => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Abmelden"))!.click(),
    ],
    ["the switch of the branch", () => tapBranch()],
  ])(
    "a no refused at once during %s, while the page is still there, is said until it is tapped away",
    async (_n, leave) => {
      requests = [ask("Berg")];
      takes("Berg", "decline", () => refusal(409, "Schon zugesagt", { reason: "changed" }));
      server.hold.set("/api/auth/logout", new Promise<void>(() => {}));
      server.hold.set("/api/channels/active", new Promise<void>(() => {}));
      await openAll(Tag);
      await tap(card("Berg"), "Ablehnen");
      await pass(1000);
      await leave();
      await settle();
      expect(answers()).toEqual(["decline Berg 1"]);
      expect(report()).toContain("Eine Tischanfrage wurde nicht abgelehnt");
      pages.pop()!.unmount();
      await settle();
      expect(report()).toContain("Eine Tischanfrage wurde nicht abgelehnt");
      expect(report()).not.toContain("Berg");
    },
  );
  it("a no that fails while something else is done stays beside the message of that, once for each request", async () => {
    requests = [ask("Adam"), ask("Berg"), ask("Carl")];
    does("Adam", "confirm");
    takes("Berg", "decline", () => refusal(400, "Gerade ist viel los"));
    takes("Carl", "decline", () => refusal(400, "Gerade ist viel los"));
    await openAll(Tag);
    await tap(card("Berg"), "Ablehnen");
    await pass(1000);
    await tap(card("Adam"), "Zusagen");
    expect(message()).toContain("Zugesagt: Adam");
    expect(message()).not.toContain("Berg");
    expect(report()).toContain("Eine Tischanfrage wurde nicht abgelehnt");
    await tap(card("Carl"), "Ablehnen");
    await pass(9000);
    expect(report()).toContain("2 Tischanfragen wurden nicht abgelehnt");
    // the same one once more: it works, and is said no longer
    does("Berg", "decline");
    await tap(card("Berg"), "Noch einmal ablehnen");
    await pass(9000);
    expect(report()).toContain("Eine Tischanfrage wurde nicht abgelehnt");
    await pass(900);
    await closeReport();
    expect(report()).toBe("");
  });
  it("on a phone a no sent by opening a form is said above the form, and tapping it away leaves the form", async () => {
    window.matchMedia = (query) =>
      ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
    requests = [ask("Berg")];
    takes("Berg", "decline", () => refusal(400, "Gerade ist viel los"));
    await openAll(Tag);
    await tap(card("Berg"), "Ablehnen");
    await pass(1000);
    document.getElementById("neu")!.click();
    await pass(900);
    await pass(900);
    const box = document.querySelector<HTMLElement>("[data-report]")!;
    expect(report()).toContain("Eine Tischanfrage wurde nicht abgelehnt");
    expect(box.closest("[role=dialog]")).toBeNull();
    expect(box.closest("[aria-hidden=true]")).toBeNull();
    const button = buttonIn(box, "Verstanden")!;
    for (const name of ["pointerdown", "focusin"]) button.dispatchEvent(new Event(name, { bubbles: true }));
    button.click();
    await settle();
    expect(report()).toBe("");
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    expect(document.querySelector("[role=alertdialog]")).toBeNull();
  });
  it("opened after a no that failed, that is what it says and what is as large as Zusagen", async () => {
    requests = [ask("Berg")];
    takes("Berg", "decline", () => refusal(504, "Shopware ist gerade nicht erreichbar"));
    await openAll(Tag);
    await tap(card("Berg"), "Ablehnen");
    await pass(8100);
    await pass(900);
    await openCard("Berg");
    expect(panel().textContent).toContain("Die Absage ist nicht gespeichert.");
    expect(panel().textContent).not.toContain("noch einmal tippen");
    const again = buttonIn(panel(), "Noch einmal ablehnen")!;
    expect(again.className).toContain("h-13");
    const after = (one: Element, other: Element) =>
      !!(one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(again, buttonIn(panel(), "Zusagen")!) && after(again, buttonIn(panel(), "0123 456")!)).toBe(true);
    expect(buttonIn(panel(), "Zusagen")).toBeDefined();
    expect(buttonIn(panel(), "Ändern")).toBeDefined();
  });
  it("a no that hangs keeps nobody from logging out for more than 3 seconds", async () => {
    requests = [ask("Berg")];
    server.hold.set(`/api/reservations/${idOf("Berg")}/decline`, new Promise<void>(() => {}));
    takes("Berg", "decline", () => ask("Berg", declined));
    await openAll(Tag);
    await tap(card("Berg"), "Ablehnen");
    await pass(1000);
    const isOut = () => server.calls.some((c) => c.includes("/api/auth/logout"));
    [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Abmelden"))!.click();
    await settle();
    expect(answers()).toEqual(["decline Berg 1"]);
    expect(isOut()).toBe(false);
    await pass(3100);
    expect(isOut()).toBe(true);
  });
});
async function openCard(name: string) {
  card(name)!.querySelector<HTMLElement>("[data-open]")!.click();
  await settle();
}
async function tapBranch() {
  const select = document.querySelector<HTMLSelectElement>("header select")!;
  select.value = "sued";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
}

describe("somebody else, the guest or the clock is faster", () => {
  it("a second yes says who has said it, and is no error", async () => {
    requests = [ask("Berg")];
    does("Berg", "confirm");
    await openAll(Tag);
    await tap(card("Berg"), "Zusagen");
    expect(card("Berg")!.textContent).toContain("theke, 18:31");
  });
  it("a yes after somebody has declined says so and changes nothing", async () => {
    requests = [ask("Berg")];
    const now = ask("Berg", declined);
    takes("Berg", "confirm", () => {
      requests = [];
      answered = [now];
      return refusal(409, "Nicht zugesagt. Abgelehnt (theke, 18:31).", { reason: "changed", reservation: now });
    });
    await openAll(Tag);
    await tap(card("Berg"), "Zusagen");
    expect(message()).toContain("Nicht zugesagt. Abgelehnt (theke, 18:31).");
    expect(card("Berg")!.textContent).toContain("Abgelehnt");
    expect(buttonIn(card("Berg"), "Zusagen")).toBeUndefined();
  });
  it.each<[string, Change, string]>([
    ["confirmed by somebody else", confirmed, "Zugesagt"],
    ["cancelled by the guest", became("cancelled", "Vom Gast storniert", "18:31"), "Vom Gast storniert"],
  ])("%s while the page is used: the card stays and says it", async (_name, change, said) => {
    requests = [ask("Adam"), ask("Berg")];
    await openAll(Tag);
    await pass(12_000);
    touch();
    requests = [ask("Berg")];
    answered = [ask("Adam", change)];
    await pass(8000);
    expect(server.calls.at(-1)).toContain(`asked=${idOf("Adam")}@${TODAY}`);
    expect(cards()).toEqual(["Adam", "Berg"]);
    expect(card("Adam")!.textContent).toContain(said);
    expect(buttonIn(card("Adam"), "Zusagen")).toBeUndefined();
    expect(number()).toBe("1");
  });
  it("found nowhere any more it was answered", async () => {
    requests = [ask("Berg")];
    await openAll(Tag);
    requests = [];
    await poll();
    expect(card("Berg")!.textContent).toContain("Schon beantwortet");
  });
  it("the same while it is open: it says what became of it", async () => {
    requests = [ask("Berg")];
    await openAll(Tag);
    card("Berg")!.querySelector<HTMLElement>("[data-open]")!.click();
    await settle();
    requests = [];
    answered = [
      ask("Berg", { ...became("cancelled", "Vom Gast storniert", "18:31"), said: "Vom Gast storniert am …" }),
    ];
    await poll();
    await poll();
    expect(panel().textContent).toContain("Vom Gast storniert");
    expect(buttonIn(panel(), "Zusagen")).toBeUndefined();
  });
  it("a no that waits is dropped when somebody else was faster", async () => {
    requests = [ask("Berg")];
    does("Berg", "decline");
    await openAll(Tag);
    await pass(15_000);
    await tap(card("Berg"), "Ablehnen");
    requests = [];
    answered = [ask("Berg", confirmed)];
    await pass(5000);
    expect(message()).not.toContain("Berg");
    expect(report()).toContain("Eine Tischanfrage wurde nicht abgelehnt");
    expect(report()).toContain("Berg, heute 20:00: Zugesagt (theke, 18:31)");
    await pass(9000);
    expect(answers()).toEqual([]);
  });
  it("its time runs out: the card stays, its buttons are deaf for a moment, then a late yes is possible", async () => {
    requests = [ask("Berg")];
    does("Berg", "confirm");
    await openAll(Tag);
    requests = [ask("Berg", late)];
    await poll();
    expect(card("Berg")!.textContent).toContain("Zeit vorbei");
    await tap(card("Berg"), "Zusagen");
    expect(answers()).toEqual([]);
    await pass(900);
    await tap(card("Berg"), "Zusagen");
    expect(answers()).toEqual(["confirm Berg 1"]);
  });
  it("a no that waits goes on when only its time runs out", async () => {
    requests = [ask("Berg")];
    does("Berg", "decline");
    await openAll(Tag);
    await pass(15_000);
    await tap(card("Berg"), "Ablehnen");
    requests = [ask("Berg", late)];
    await pass(8100);
    expect(answers()).toEqual(["decline Berg 1"]);
  });
  it("a late yes without its table offers the free ones, and names the chosen one", async () => {
    const free = {
      suggested: ["t3"],
      until: "22:00",
      tables: [{ id: "t3", name: "T3", room: "Gastraum", minPeople: 2, maxPeople: 4, fits: true, stillSeated: false }],
    };
    requests = [ask("Berg", late)];
    takes("Berg", "confirm", () => refusal(409, "Der Tisch ist inzwischen vergeben.", { reason: "taken", free }));
    await openAll(Tag);
    await tap(card("Berg"), "Zusagen");
    expect(panel().textContent).toContain("An welchen Tisch?");
    does("Berg", "confirm");
    panel()
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    expect(server.sent.at(-1)!.body).toEqual({ revision: 1, tableIds: ["t3"] });
  });
  it("without any free table it says so and offers no button that cannot work", async () => {
    requests = [ask("Berg", late)];
    const free = { suggested: [], until: null, tables: [] };
    takes("Berg", "confirm", () => refusal(409, "Nichts frei.", { reason: "taken", free }));
    await openAll(Tag);
    await tap(card("Berg"), "Zusagen");
    expect(panel().textContent).toContain("Es ist auch kein anderer Tisch frei");
    expect(buttonIn(panel(), "Mit diesem Tisch zusagen")).toBeUndefined();
  });
});

describe("no answer from the server", () => {
  it("looks what became of it, also when it is on another day", async () => {
    requests = [ask("Berg", { day: "2027-01-09" })];
    takes("Berg", "confirm", () => {
      requests = [];
      answered = [ask("Berg", { ...confirmed, day: "2027-01-09" })];
      return refusal(504, "Shopware ist gerade nicht erreichbar");
    });
    await openAll(Tag);
    await tap(card("Berg"), "Zusagen");
    expect(server.calls.at(-1)).toContain("asked=");
    expect(card("Berg")!.textContent).toContain("Zugesagt");
    expect(answers()).toHaveLength(1);
  });
  it("was not stored: it says so, and the same tap works again", async () => {
    requests = [ask("Berg")];
    takes("Berg", "confirm", () => refusal(504, "Shopware ist gerade nicht erreichbar"));
    await openAll(Tag);
    await tap(card("Berg"), "Zusagen");
    await pass(900);
    expect(buttonIn(card("Berg"), "Noch einmal zusagen")).toBeDefined();
    does("Berg", "confirm");
    await tap(card("Berg"), "Noch einmal zusagen");
    expect(card("Berg")!.textContent).toContain("Zugesagt");
  });
  it.each<["Ablehnen" | "Zusagen", "decline" | "confirm", string, string]>([
    ["Ablehnen", "decline", "Noch einmal ablehnen", "Zusagen"],
    ["Zusagen", "confirm", "Noch einmal zusagen", "Ablehnen"],
  ])("after a failed %s only its own button changes", async (word, step, again, other) => {
    requests = [ask("Berg")];
    let look = () => {};
    takes("Berg", step, () => {
      // it is looked up what became of it
      server.hold.set(`${DAY}?asked=${idOf("Berg")}@${TODAY}`, new Promise<void>((r) => (look = r)));
      return refusal(504, "Shopware ist gerade nicht erreichbar");
    });
    await openAll(Tag);
    await tap(card("Berg"), word);
    await pass(step === "decline" ? 8100 : 0);
    const words = () =>
      [...card("Berg")!.querySelectorAll("button:not([data-open])")].map(label).sort((a) => (a === other ? 1 : -1));
    expect(words()).toEqual(["Wird geprüft…", other]);
    look();
    server.hold.clear();
    await pass(900);
    expect(words()).toEqual([again, other]);
  });
  it("a no without an answer is looked up and said as well", async () => {
    requests = [ask("Berg")];
    takes("Berg", "decline", () => refusal(504, "Shopware ist gerade nicht erreichbar"));
    await openAll(Tag);
    await tap(card("Berg"), "Ablehnen");
    await pass(8100);
    expect(report()).toContain("Eine Tischanfrage wurde vielleicht nicht abgelehnt");
    expect(report()).toContain("Berg, heute 20:00");
  });
});

it("a long telephone number wraps in the opened request", async () => {
  requests = [ask("Berg", { phone: "+49 (0) 1512 3456789012345678901234567890" })];
  await openAll(Tag);
  await openCard("Berg");
  const call = panel().querySelector("a[href^='tel:']")!;
  expect(call.className).toContain("whitespace-normal");
  expect(call.className).not.toMatch(/(^| )(whitespace-nowrap|h-12)( |$)/);
  expect(call.querySelector(".wrap-anywhere")!.textContent).toContain("4567890");
});

describe("not all of them are known", () => {
  it("they cannot be read: the day is there, it says so, and those on the page stay as they were", async () => {
    requests = [ask("Berg")];
    guests = [guest("Gast")];
    await openAll(Tag);
    requestsAre = "failed";
    await poll();
    expect(body().textContent).toContain("Tischanfragen lassen sich gerade nicht laden");
    expect(buttonIn(card("Berg"), "Zusagen")).toBeDefined();
    expect(number()).toBe("1");
    tab("Gäste")!.click();
    await settle();
    expect(card("Gast")).not.toBeNull();
    requestsAre = "known";
    await poll();
    expect(body().textContent).not.toContain("nicht laden");
  });
  it("no number is shown while nobody knows whether there is one", async () => {
    requestsAre = "failed";
    await openAll(Tag);
    expect(label(tab("Anfragen")!)).toBe("Anfragen");
    requestsAre = "known";
    await poll();
    expect(label(tab("Anfragen")!)).toMatch(/^Anfragen ?0$/);
  });
  it("the plugin names only the first of the late ones: a line says so", async () => {
    requests = [ask("Berg")];
    await openAll(Tag);
    expect(body().textContent).not.toContain("nicht alle");
    requestsAre = "cut";
    await poll();
    expect(document.querySelector("[aria-label=Anfragen]")!.textContent).toContain("Das sind nicht alle");
  });
});

describe("switched off again while some are left", () => {
  it("the guest can still cancel, the staff can still answer, and the number follows", async () => {
    server.data[SETTINGS] = () => settings(false);
    requests = [ask("Adam"), ask("Berg")];
    does("Berg", "confirm");
    await openAll(Tag);
    requests = [ask("Berg")];
    answered = [ask("Adam", became("cancelled", "Vom Gast storniert", "18:31"))];
    touch();
    await pass(20_000);
    expect(card("Adam") === null || card("Adam")!.textContent.includes("Vom Gast storniert")).toBe(true);
    expect(number()).toBe("1");
    await pass(900);
    await tap(card("Berg"), "Zusagen");
    expect(answers()).toEqual(["confirm Berg 1"]);
    expect(number()).toBeNull();
  });
});

describe("nothing moves under a finger", () => {
  it("another one with the same number makes no card higher while the page is used", async () => {
    requests = [ask("Berg")];
    await openAll(Tag);
    await pass(15_000);
    touch();
    requests = [ask("Berg", { request: { sameNumber: 1 } })];
    await pass(5000);
    expect(card("Berg")!.textContent).not.toContain("mit dieser Nummer");
    await poll();
    expect(card("Berg")!.textContent).toContain("1 weitere Anfrage mit dieser Nummer");
  });
  it("neither the table nor the telephone number is cut, and no answer changes their lines", async () => {
    const tables = [{ id: "t2", name: "Stammtisch am Fenster", room: "Gastraum" }];
    requests = [ask("Berg", { tables, note: "Kinderstuhl", phone: "+49 170 12345678" })];
    does("Berg", "decline");
    await openAll(Tag);
    const line = (of: string) => card("Berg")!.querySelector<HTMLElement>(`[data-${of}]`)!;
    for (const of of ["table", "phone"]) expect(line(of).closest(".truncate, [class*=line-clamp]")).toBeNull();
    const width = line("hold").className.match(/min-w-\S+/)?.[0];
    expect(width).toBeDefined();
    await tap(card("Berg"), "Ablehnen");
    expect(line("hold").textContent).toBe("");
    expect(line("hold").className).toContain(width!);
  });
  it("the note has no part in the words of the table", async () => {
    requests = [ask("Berg", { people: 12, note: "x".repeat(200) })];
    await openAll(Tag);
    const table = card("Berg")!.querySelector("[data-table]")!;
    expect(table.textContent).toBe("12 Pers. · Tisch T2");
    // the hold time and the telephone number have a line of their own
    expect(table.parentElement!.textContent).not.toMatch(/bis|0123/);
  });
  it("a new one comes at the end while the page is used, and to its place when it is calm", async () => {
    requests = [ask("Berg")];
    await openAll(Tag);
    await pass(15_000);
    touch();
    requests = [ask("Adam"), ask("Berg")];
    await pass(5000);
    expect(cards()).toEqual(["Berg", "Adam"]);
    await poll();
    expect(cards()).toEqual(["Adam", "Berg"]);
  });
  it("only the most urgent one has the filled button", async () => {
    requests = [ask("Adam"), ask("Berg")];
    await openAll(Tag);
    expect(["Adam", "Berg"].map((n) => buttonIn(card(n), "Zusagen")!.dataset.variant)).toEqual(["go", "outline"]);
  });
});

describe("another time or table first", () => {
  it("changed to a time that has begun it is open and says that it is too late", async () => {
    requests = [ask("Berg")];
    takes("Berg", "change", () => {
      requests = [];
      answered = [ask("Berg", { revision: 2, phase: "unanswered", steps: [], said: "Nicht beantwortet" })];
      return answered[0];
    });
    await openAll(Tag);
    await openCard("Berg");
    await tap(panel(), "Ändern");
    const phone = [...document.querySelectorAll("label")].find((l) => l.textContent.includes("Telefon"))!
      .control as HTMLInputElement;
    phone.value = "0999";
    phone.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    panel()
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    expect(panel().textContent).toContain("Nicht beantwortet");
    expect(message()).toContain("die Zeit zum Antworten ist aber vorbei");
  });
  it("a change leaves it open, with Zusagen as the next tap", async () => {
    requests = [ask("Berg")];
    takes("Berg", "change", () => {
      requests = [ask("Berg", { revision: 2, name: "Berg" })];
      return requests[0];
    });
    await openAll(Tag);
    card("Berg")!.querySelector<HTMLElement>("[data-open]")!.click();
    await settle();
    await tap(panel(), "Ändern");
    const phone = [...document.querySelectorAll("label")].find((l) => l.textContent.includes("Telefon"))!
      .control as HTMLInputElement;
    phone.value = "0999";
    phone.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    panel()
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    expect(answers()).toEqual(["change Berg 1"]);
    expect(buttonIn(panel(), "Zusagen")).toBeDefined();
  });
});

describe("in the plan and the list", () => {
  it("has a bar of its own look at its table, and does not count as a reservation", async () => {
    guests = [ask("Berg"), guest("Gast", { from: at(17), to: at(19) })];
    requests = [ask("Berg")];
    await openAll(Tag);
    const bar = document.querySelector(`[aria-label='Zeitplan der Tische'] [data-open="${idOf("Berg")}"]`)!;
    expect(bar.className).toContain("border-dashed");
    expect(bar.textContent).toContain("Anfrage");
    expect(document.querySelector("[aria-label=Farben]")!.textContent).toContain("Anfrage");
    expect(document.body.textContent).toContain("1 Reservierung, 4 Personen");
  });
  it("one that the guest has cancelled stands among those who come, until its time", async () => {
    const news = became("cancelled", "Vom Gast storniert", "18:31", { request: { isNews: true }, steps: ["restore"] });
    guests = [ask("Berg", news), guest("Gast")];
    await openAll(Tag);
    expect(card("Berg")!.closest("section")!.getAttribute("aria-label")).toBe("Als Nächstes");
    expect(card("Berg")!.textContent).toContain("Vom Gast storniert");
    guests = [ask("Berg", { ...news, request: { answer: "Vom Gast storniert" } }), guest("Gast")];
    await poll();
    expect(card("Berg")!.closest("details")).not.toBeNull();
  });
});

describe("the bell and the number", () => {
  beforeEach(() => (server.data["/api/orders/today"] = () => []));
  it.each<[string, Parameters<typeof mountSuspended>[0], string]>([
    ["Heute", Heute, "/"],
    ["the reservation page", Tag, "/reservierungen"],
  ])("rings once for a new one on %s, and the number stays until it is answered", async (_name, page, route) => {
    requests = [ask("Berg")];
    await openAll(page, route);
    // it was there before the page
    expect([rings(), number()]).toEqual([0, "1"]);
    requests = [ask("Berg"), ask("Adam")];
    await poll();
    expect([rings(), number()]).toEqual([1, "2"]);
    requests = [ask("Berg", late)];
    await poll();
    expect([rings(), number()]).toEqual([1, "1"]);
    requests = [];
    await poll();
    expect([rings(), number()]).toEqual([1, null]);
  });
  it("is asked once in 20 seconds: by the layout, or by the page with its day", async () => {
    await openAll(Heute, "/");
    const before = server.calls.filter((c) => c.includes(WAITING)).length;
    await poll();
    await poll();
    expect(server.calls.filter((c) => c.includes(WAITING))).toHaveLength(before + 2);
  });
  it("the switch for the sound names them only while guests can ask", async () => {
    await openAll(Heute, "/");
    expect(document.querySelector("label[for=ton]")!.textContent).toBe("Ton bei neuer Bestellung und Tischanfrage");
    pages.forEach((page) => page.unmount());
    pages = [];
    clearNuxtState("reservation-mode");
    server.data[SETTINGS] = () => settings(null);
    await openAll(Heute, "/");
    expect(document.querySelector("label[for=ton]")!.textContent).toBe("Ton bei neuer Bestellung");
  });
  it("on the reservation page nobody asks for the number besides", async () => {
    await openAll(Tag);
    await poll();
    expect(server.calls.filter((c) => c.includes(WAITING))).toEqual([]);
  });
  it.each([
    ["an older plugin", settings(null)],
    ["no book", { ...settings(null), mode: "missing" as const }],
  ])("%s is not asked", async (_name, answer) => {
    server.data[SETTINGS] = () => answer;
    await openAll(Heute, "/");
    await poll();
    expect(server.calls.filter((c) => c.includes(WAITING))).toEqual([]);
    expect(rings()).toBe(0);
  });
  it("a failed read leaves the number, and what came meanwhile rings afterwards", async () => {
    requests = [ask("Berg")];
    await openAll(Heute, "/");
    server.data[WAITING] = () => refusal(503, "weg");
    await poll();
    expect(number()).toBe("1");
    requests = [ask("Berg"), ask("Adam")];
    server.data[WAITING] = () => ({ ids: requests!.map((r) => r.id) });
    await poll();
    expect([rings(), number()]).toEqual([1, "2"]);
  });
});

describe("the settings", () => {
  it("say what switching on needs, switch on, and save the rules", async () => {
    server.data[SETTINGS] = () => settings(false);
    const patch = "/api/reservations/setup/settings";
    server.data[patch] = () => settings(true);
    await open(Einstellungen, "/reservierungen/einstellungen");
    expect(document.body.textContent).toContain("auch jede vom Telefon");
    await tap(body(), "Anfragen einschalten");
    expect(server.sent.at(-1)).toEqual({ path: patch, body: { mode: "online" } });
    await tap(body(), "Regeln speichern");
    document
      .querySelector<HTMLElement>("#voraus")!
      .closest("form")!
      .dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    expect(server.sent.at(-1)!.body).toEqual({
      minimumNoticeMinutes: 120,
      daysAhead: 60,
      lastArrivalMinutes: 60,
      largestOnlineGroup: 9,
      holdMinutes: 120,
    });
    await tap(body(), "Anfragen ausschalten");
    expect(server.sent.at(-1)!.body).toEqual({ mode: "book" });
  });
  it("are not there with an older plugin", async () => {
    server.data[SETTINGS] = () => settings(null);
    await open(Einstellungen, "/reservierungen/einstellungen");
    expect(document.body.textContent).toContain("Wie lange bleiben Ihre Gäste?");
    expect(document.body.textContent).not.toContain("Tischanfragen");
  });

  describe("messages to the guests' devices", () => {
    const PATCH = "/api/reservations/setup/settings";
    const now = (messages: boolean | null, isOn = true) => ({ ...settings(isOn), messages });
    const toggle = () => document.querySelector<HTMLElement>("#nachrichten[role=switch]");
    const isChecked = () => toggle()!.getAttribute("aria-checked");
    const text = () => document.body.textContent!.replace(/\s+/g, " ");
    const show = async (answer: ReservationSettings) => {
      server.data[SETTINGS] = () => answer;
      await open(Einstellungen, "/reservierungen/einstellungen");
    };
    const use = async () => {
      toggle()!.click();
      await settle();
    };

    it("are switched on with one tap, and the switch names what they need", async () => {
      await show(now(false));
      expect(isChecked()).toBe("false");
      expect(document.querySelector("label[for=nachrichten]")!.textContent).toBe("Nachrichten an Gäste");
      const needs = document.getElementById(toggle()!.getAttribute("aria-describedby")!)!.textContent;
      expect(needs).toContain("auf seinem Gerät erlaubt");
      expect(needs).toContain("rufen Sie an");
      expect(needs).toContain("Datenschutzerklärung");
      expect(needs).toContain("Stornieren Sie einen Tisch, bekommt der Gast keine Nachricht");
      expect(needs).toContain("Auch Ihr Shop muss die Nachrichten anbieten, sonst bekommt niemand welche");
      expect(needs).not.toContain("Anfragen aus dem Shop sind gerade aus");
      server.data[PATCH] = () => now(true);
      await use();
      expect(server.sent).toEqual([{ path: PATCH, body: { messages: true } }]);
      expect(isChecked()).toBe("true");
      expect(text()).toContain("Nachrichten sind an");
    });

    it.each([
      [false, "zugesagt, abgelehnt oder verschoben.", true],
      [true, "zugesagt, abgelehnt, verschoben oder storniert.", false],
    ])(
      "name a cancellation by the restaurant when the plugin tells it (%s)",
      async (tellsCancelled, said, isWarned) => {
        await show({ ...now(true), tellsCancelled });
        expect(text()).toContain(`kann Ihre Antwort aufs Handy bekommen: ${said} Dazu Erinnerungen`);
        const needs = document.getElementById(toggle()!.getAttribute("aria-describedby")!)!.textContent!;
        expect(needs.includes("Stornieren Sie einen Tisch")).toBe(isWarned);
        // a message replaces no call, with every plugin
        expect(needs.replace(/\s+/g, " ")).toContain("Sie ersetzen keinen Anruf: Wenn es eilt, rufen Sie an.");
      },
    );

    it("are switched off only after the question, because every guest loses them", async () => {
      await show(now(true));
      await use();
      expect(text()).toContain("müssen die Gäste die Nachrichten selbst neu einschalten");
      await tap(body(), "Eingeschaltet lassen");
      expect([server.sent, isChecked()]).toEqual([[], "true"]);
      server.data[PATCH] = () => now(false);
      await use();
      await tap(body(), "Ja, ausschalten");
      expect(server.sent).toEqual([{ path: PATCH, body: { messages: false } }]);
      expect(isChecked()).toBe("false");
      expect(text()).toContain("Nachrichten sind aus");
    });

    it("a second tap while it is saved sends nothing, and a failure leaves the switch as it was", async () => {
      await show(now(false));
      let answer = () => {};
      server.hold.set(PATCH, new Promise<void>((resolve) => (answer = resolve)));
      server.data[PATCH] = () => refusal(502, "Shopware ist gerade nicht erreichbar");
      await use();
      expect(toggle()!.getAttribute("aria-disabled")).toBe("true");
      expect(toggle()!.className).toContain("aria-disabled:opacity-50");
      expect(toggle()!.hasAttribute("disabled")).toBe(false);
      await use();
      answer();
      await settle();
      expect(server.sent).toHaveLength(1);
      expect(isChecked()).toBe("false");
      expect(document.querySelector("[role=alert]")!.textContent).toContain("Shopware ist gerade nicht erreichbar");
    });

    describe("requests are switched off, and messages on before that is answered", () => {
      const lost = () => new TypeError("lost");
      const refused = () => refusal(502, "Shopware ist gerade nicht erreichbar");
      /** The next request to `path` gets this answer when the test lets it. */
      const late = (path: string, answer: unknown) => {
        let end = () => {};
        server.hold.set(path, new Promise<void>((resolve) => (end = resolve)));
        server.data[path] = () => answer;
        return async () => (end(), await settle());
      };
      const reads = () => server.calls.filter((c) => c.startsWith(`GET ${SETTINGS}`)).length;
      const page = () => ({ requests: !text().includes("Anfragen einschalten"), messages: isChecked() === "true" });
      /** `now(messages, requests)` in each answer */
      async function both(older: unknown, newer: unknown, read: unknown) {
        await show(now(false));
        const first = late(PATCH, older);
        await tap(body(), "Anfragen ausschalten");
        const second = late(PATCH, newer);
        await use();
        expect(server.sent.map((s) => s.body)).toEqual([{ mode: "book" }, { messages: true }]);
        return { first, second, third: late(SETTINGS, read), before: reads() };
      }

      it("the older answer comes last: it turns nothing back, and the page reads once more", async () => {
        const { first, second, third, before } = await both(now(false, false), now(true, false), now(true, false));
        await second();
        expect(page()).toEqual({ requests: false, messages: true });
        await first();
        expect(page()).toEqual({ requests: false, messages: true });
        await third();
        expect(page()).toEqual({ requests: false, messages: true });
        // one save alone needs no read
        server.hold.clear();
        await tap(body(), "Frist speichern");
        expect(reads() - before).toBe(1);
      });

      it.each<[string, "first" | "second", unknown, unknown, ReservationSettings]>([
        ["the older one was written last and comes first", "first", now(true, false), now(true), now(true, false)],
        ["the older one was written last and comes last", "second", now(true, false), now(true), now(true, false)],
        ["the newer one is refused, before the older one", "second", now(false, false), refused, now(false, false)],
        ["the newer one is refused, after the older one", "first", now(false, false), refused, now(false, false)],
        ["the newer one is lost, but was stored", "second", now(false, false), lost, now(true, false)],
        ["the older one is lost, but was stored", "first", lost, now(true), now(true, false)],
      ])("%s: in the end the page shows what is stored", async (_, order, older, newer, stored) => {
        const made = (answer: unknown) => (typeof answer === "function" ? answer() : answer);
        const saves = await both(made(older), made(newer), stored);
        await saves[order]();
        await saves[order === "first" ? "second" : "first"]();
        await saves.third();
        expect(page()).toEqual({ requests: stored.online!.isOn, messages: stored.messages });
        expect(reads() - saves.before).toBe(1);
      });

      it("the newer one is refused: the older answer counts, also when the read fails", async () => {
        const { first, second, third, before } = await both(now(false, false), refused(), refusal(403, "nein"));
        await second();
        expect(page()).toEqual({ requests: true, messages: false });
        await first();
        await third();
        expect(page()).toEqual({ requests: false, messages: false });
        expect(reads() - before).toBe(1);
      });

      it("a save while the page reads is not turned back by that read, and is read once more", async () => {
        const { first, second, third, before } = await both(now(false, false), refused(), now(false, false));
        await second();
        await first();
        server.hold.delete(PATCH);
        server.data[PATCH] = () => now(true, false);
        await use();
        server.hold.delete(SETTINGS);
        server.data[SETTINGS] = () => now(true, false);
        expect(page()).toEqual({ requests: false, messages: true });
        await third();
        expect(page()).toEqual({ requests: false, messages: true });
        expect(reads() - before).toBe(2);
      });
    });

    it("the answer shows what somebody else has changed meanwhile", async () => {
      await show(now(false));
      server.data[PATCH] = () => now(true, false);
      await use();
      expect(isChecked()).toBe("true");
      expect(text()).toContain("Anfragen einschalten");
    });

    it.each([
      // with messages on, the page in the shop is not the only place any more
      ["on", true, "Gäste sehen Ihre Antwort auf ihrer Seite im Shop"],
      ["off", false, "Gäste sehen Ihre Antwort nur auf ihrer Seite im Shop"],
    ])("while requests are off the switch stays %s and says who can still have them", async (_, isOn, answerIs) => {
      await show(now(isOn, false));
      expect(isChecked()).toBe(String(isOn));
      expect(text()).toContain("nur Gäste bekommen, die vorher gefragt haben");
      expect(text()).toContain(answerIs);
    });

    it.each([true, false])("switching the book off says that they end, when they are on: %s", async (isOn) => {
      await show(now(isOn));
      await tap(body(), "Reservierungen ausschalten");
      expect(text()).toContain("Reservierungen ausschalten?");
      expect(text().includes("Nur die Nachrichten aufs Handy enden")).toBe(isOn);
    });

    it.each<[string, ReservationSettings, string]>([
      ["with an older plugin", now(null), "Tischanfragen aus dem Shop"],
      ["while the book is off", { ...settings(null), mode: "off" }, "Das Reservierungsbuch ist aus"],
    ])("are not there %s", async (_, answer, shown) => {
      await show(answer);
      expect(text()).toContain(shown);
      expect([toggle(), text().includes("Nachrichten")]).toEqual([null, false]);
    });
  });
});
