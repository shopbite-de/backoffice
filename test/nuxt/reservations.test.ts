import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNuxtData, clearNuxtState, nextTick, useAuthState, useRouter } from "#imports";
import Hours from "../../app/pages/oeffnungszeiten.vue";
import Layout from "../../app/layouts/default.vue";
import Einstellungen from "../../app/pages/reservierungen/einstellungen.vue";
import Neu from "../../app/pages/reservierungen/neu.vue";
import Tag from "../../app/pages/reservierungen/index.vue";
import Tische from "../../app/pages/reservierungen/tische.vue";
import type {
  FreeTables,
  Reservation,
  ReservationDay,
  ReservationMode,
  ReservationTimes,
  RoomPlan,
} from "../../shared/types/backoffice";
import { flush, loggedIn, server } from "./server";

/* The reservation book as the staff uses it: late and lost answers, two people at once, and what is typed meanwhile. */
const DAY = "/api/reservations/day";
const ENTRY = "/api/reservations";
const FREE = "/api/reservations/free-tables";
const TODAY = "2027-01-02";
const ID = "c".repeat(32);

const reservation = (change: Partial<Reservation> = {}): Reservation => ({
  id: ID,
  revision: 1,
  phase: "late",
  day: TODAY,
  dayLabel: "Samstag, 2. Januar",
  startsAt: "2027-01-02T18:00:00.000Z",
  time: "19:00",
  timeNote: null,
  clock: "19:00",
  until: "21:00",
  people: 4,
  name: "Anna Muster",
  phone: "0123 456",
  note: null,
  tables: [{ id: "t2", name: "T2", room: "Gastraum" }],
  steps: ["seat", "no-show", "change", "cancel"],
  said: "Seit 20 Min. überfällig",
  fromYesterday: false,
  ...change,
});
const seated = (change: Partial<Reservation> = {}) =>
  reservation({
    revision: 2,
    phase: "seated",
    said: "Am Tisch bis etwa 21:00",
    steps: ["free", "change", "no-show"],
    ...change,
  });
const dayOf = (reservations: Reservation[], change: Partial<ReservationDay> = {}): ReservationDay => ({
  day: TODAY,
  label: "Samstag, 2. Januar",
  isToday: true,
  isPast: false,
  previous: "2027-01-01",
  next: "2027-01-03",
  holiday: false,
  hours: "17:00 bis 23:00",
  reservations,
  tables: [
    { id: "t2", name: "T2", room: "Gastraum", use: "reserved", guest: "Anna Muster", said: "reserviert seit 19:00" },
  ],
  ...change,
});
const refusal = (status: number, statusMessage: string, data?: object) =>
  new Response(JSON.stringify({ statusMessage, data }), {
    status,
    headers: { "content-type": "application/json" },
  });
const free = (...names: string[]): FreeTables => ({
  suggested: names.length ? [names[0]!] : [],
  tables: names.map((name) => ({
    id: name,
    name: name.toUpperCase(),
    room: "Gastraum",
    minPeople: 2,
    maxPeople: 4,
    fits: true,
    stillSeated: false,
  })),
});
/** An answer that waits until the test lets it go. */
function hold(path: string) {
  let release = () => {};
  server.hold.set(path, new Promise<void>((resolve) => (release = resolve)));
  return async () => {
    server.hold.delete(path);
    release();
    await settle();
  };
}
const settle = async () => {
  await flush();
  await nextTick();
  await flush();
};
const sent = (path: string) => server.sent.filter((s) => s.path === path).map((s) => s.body);
const reads = () => server.calls.filter((c) => c.startsWith(`GET ${DAY}`)).length;

type Page = Awaited<ReturnType<typeof mountSuspended>>;
let page: Page | undefined;
/** By what is seen; what only screen readers get does not count. Sheets and questions are outside of the page. */
const buttons = () => [...document.querySelectorAll<HTMLElement>("button, a[href]")];
const label = (element: Element) => {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll(".sr-only").forEach((hidden) => hidden.remove());
  return copy.textContent!.replace(/\s+/g, " ").trim();
};
const button = (text: string) => {
  const found = buttons().find((b) => label(b) === text);
  if (!found) throw new Error(`no button "${text}" among ${buttons().map(label).join(" | ")}`);
  return found;
};
async function tap(text: string) {
  button(text).click();
  await settle();
}
const seen = () => document.body.textContent!.replace(/\s+/g, " ");
async function open(component: Parameters<typeof mountSuspended>[0], route = "/reservierungen") {
  // a navigation needs the real clock
  await useRouter().push(route);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  page = await mountSuspended(component, { attachTo: document.body, route: false });
  await settle();
  return page;
}

beforeEach(() => {
  clearNuxtState();
  clearNuxtData();
  server.reset();
  useAuthState().value = {
    ...loggedIn("nord"),
    capabilities: ["reservations", "reservationSetup"],
  } as ReturnType<typeof loggedIn>;
});
afterEach(() => {
  page?.unmount();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("the tables of now", () => {
  const { matchMedia } = window;
  afterEach(() => void (window.matchMedia = matchMedia));

  it.each([
    ["phone", false],
    ["tablet", true],
  ])("on a %s they are open: %s, and their line says how it stands", async (_, isWide) => {
    window.matchMedia = (query) =>
      query === "(min-width: 640px)" ? ({ matches: isWide } as MediaQueryList) : matchMedia.call(window, query);
    server.data[DAY] = () => dayOf([reservation()]);
    await open(Tag);
    expect(document.querySelector("details")!.open).toBe(isWide);
    expect(document.querySelector("summary")!.textContent).toMatch(/\d von \d+ besetzt, 1 überfällig/);
  });
});

describe("a day", () => {
  beforeEach(async () => {
    server.data[DAY] = () => dayOf([reservation()]);
    await open(Tag);
  });
  const SEAT = `${ENTRY}/${ID}/seat`;

  it("says who is late and shows two likely steps, the others behind Mehr", async () => {
    expect(seen()).toContain("Überfällig: Anna Muster (19:00)");
    expect(button("Gäste sind da")).toBeTruthy();
    expect(button("Nicht gekommen")).toBeTruthy();
    const more = button("Mehr");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    await tap("Mehr");
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector<HTMLAnchorElement>("a[href^='tel:']")!.getAttribute("href")).toBe("tel:0123456");
  });

  it("a step names the revision that is shown, and its answer takes its place at once", async () => {
    server.data[SEAT] = () => seated();
    const release = hold(DAY);
    await tap("Gäste sind da");
    expect(sent(SEAT)).toEqual([{ revision: 1 }]);
    expect(seen()).toContain("Am Tisch bis etwa 21:00");
    expect(seen()).toContain("Anna Muster sitzt an Tisch T2.");
    // where the state is read, not on the button that now means something else
    expect(document.activeElement?.textContent).toContain("Am Tisch bis etwa 21:00");
    await release();
  });

  it("a second tap right after the answer does not free the table", async () => {
    server.data[SEAT] = () => seated();
    server.data[DAY] = () => dayOf([seated()]);
    await tap("Gäste sind da");
    expect(button("Tisch ist frei").getAttribute("aria-disabled")).toBe("true");
    await tap("Tisch ist frei");
    expect(sent(`${ENTRY}/${ID}/free`)).toEqual([]);
    vi.advanceTimersByTime(800);
    await settle();
    server.data[`${ENTRY}/${ID}/free`] = () =>
      seated({ revision: 3, phase: "gone", steps: [], said: "Gegangen um 20:50" });
    await tap("Tisch ist frei");
    expect(sent(`${ENTRY}/${ID}/free`)).toEqual([]);
    expect(document.activeElement?.textContent).toContain("Das lässt sich nicht zurücknehmen.");
    await tap("Nein, noch da");
    expect(label(document.activeElement!)).toBe("Tisch ist frei");
    await tap("Tisch ist frei");
    await tap("Ja, frei");
    expect(sent(`${ENTRY}/${ID}/free`)).toEqual([{ revision: 2 }]);
  });

  const deaf = (text: string) => button(text).getAttribute("aria-disabled") === "true";
  const poll = async () => {
    vi.advanceTimersByTime(20_000);
    await settle();
  };

  it("another device has seated them: the tap that was on its way does nothing", async () => {
    server.data[DAY] = () => dayOf([seated()]);
    await poll();
    expect(deaf("Tisch ist frei")).toBe(true);
    await tap("Tisch ist frei");
    expect(seen()).not.toContain("Sind alle gegangen?");
    vi.advanceTimersByTime(800);
    await settle();
    expect(deaf("Tisch ist frei")).toBe(false);
    // the same again changes nothing
    await poll();
    expect(deaf("Tisch ist frei")).toBe(false);
  });

  it("the cards have moved: all of them are deaf for a moment", async () => {
    server.data[DAY] = () => dayOf([reservation({ id: "a".repeat(32), name: "Neu" }), reservation()]);
    await poll();
    const names = buttons().filter((b) => label(b) === "Gäste sind da");
    expect(names.map((b) => b.getAttribute("aria-disabled"))).toEqual(["true", "true"]);
  });

  describe("a card goes to the finished ones and the next takes its place", () => {
    const BEN = "b".repeat(32);
    const ben = () => reservation({ id: BEN, name: "Ben Beispiel" });
    const gone = () => reservation({ revision: 2, phase: "noShow", steps: ["seat"], said: "Nicht gekommen" });
    beforeEach(async () => {
      server.data[DAY] = () => dayOf([reservation(), ben()]);
      await poll();
      vi.advanceTimersByTime(800);
      await settle();
    });

    it("after the own step: the second tap does nothing", async () => {
      server.data[`${ENTRY}/${ID}/no-show`] = gone;
      const release = hold(DAY);
      await tap("Nicht gekommen");
      expect(seen()).toContain("Erledigt (1)");
      expect(deaf("Nicht gekommen")).toBe(true);
      await tap("Nicht gekommen");
      expect(sent(`${ENTRY}/${BEN}/no-show`)).toEqual([]);
      server.data[DAY] = () => dayOf([gone(), ben()]);
      await release();
      vi.advanceTimersByTime(800);
      await settle();
      expect(deaf("Nicht gekommen")).toBe(false);
    });

    it("after the step of another device", async () => {
      server.data[DAY] = () => dayOf([gone(), ben()]);
      await poll();
      expect(deaf("Nicht gekommen")).toBe(true);
      await tap("Nicht gekommen");
      expect(sent(`${ENTRY}/${BEN}/no-show`)).toEqual([]);
    });
  });

  it("a line above moves the cards: deaf for a moment, but not after scrolling", async () => {
    let top = 100;
    const place = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(() => ({ top: top - window.scrollY }) as DOMRect);
    try {
      await poll();
      await poll();
      vi.advanceTimersByTime(800);
      await settle();
      vi.stubGlobal("scrollY", 300);
      await poll();
      expect(deaf("Gäste sind da")).toBe(false);
      top = 160;
      await poll();
      await settle();
      expect(deaf("Gäste sind da")).toBe(true);
      vi.advanceTimersByTime(800);
      await settle();
      expect(deaf("Gäste sind da")).toBe(false);
    } finally {
      place.mockRestore();
      vi.stubGlobal("scrollY", 0);
    }
  });

  it("a question goes when somebody else has changed the reservation", async () => {
    server.data[DAY] = () => dayOf([seated()]);
    await poll();
    vi.advanceTimersByTime(800);
    await settle();
    await tap("Tisch ist frei");
    server.data[DAY] = () => dayOf([seated({ revision: 3, tables: [{ id: "t9", name: "T9", room: "Gastraum" }] })]);
    await poll();
    expect(seen()).not.toContain("Sind alle gegangen?");
  });

  it("without an answer nothing can be tapped until the day was read, by a read sent after it", async () => {
    const releaseOld = hold(DAY);
    await poll();
    server.data[SEAT] = () => refusal(504, "Shopware ist gerade nicht erreichbar");
    await tap("Gäste sind da");
    expect(deaf("Gäste sind da")).toBe(true);
    // the read from before the step says nothing; the next one does
    server.data[DAY] = () => dayOf([seated()]);
    await releaseOld();
    expect(seen()).toContain("Am Tisch bis etwa 21:00");
    expect(deaf("Tisch ist frei")).toBe(true);
    await tap("Tisch ist frei");
    expect(seen()).not.toContain("Sind alle gegangen?");
    vi.advanceTimersByTime(800);
    await settle();
    expect(deaf("Tisch ist frei")).toBe(false);
  });

  it("two taps before the answer are one", async () => {
    server.data[SEAT] = () => seated();
    const release = hold(SEAT);
    await tap("Gäste sind da");
    await tap("Gäste sind da");
    expect(sent(SEAT)).toHaveLength(1);
    await release();
  });

  it("a read from before a step does not bring the old state back", async () => {
    const release = hold(DAY);
    vi.advanceTimersByTime(20_000);
    await settle();
    server.data[SEAT] = () => seated();
    await tap("Gäste sind da");
    // the answer to it was made before the step
    server.data[DAY] = () => dayOf([seated()]);
    const before = reads();
    await release();
    expect(seen()).toContain("Am Tisch bis etwa 21:00");
    expect(seen()).not.toContain("überfällig");
    expect(reads()).toBe(before + 1);
  });

  it("without an answer it says that it may be stored, and the next read says what is so", async () => {
    server.data[SEAT] = () => refusal(504, "Shopware ist gerade nicht erreichbar");
    const release = hold(DAY);
    await tap("Gäste sind da");
    expect(seen()).toContain("Vielleicht ist es trotzdem gespeichert");
    // the same again is safe: the plugin knows the revision
    server.data[DAY] = () => dayOf([seated()]);
    await release();
    vi.advanceTimersByTime(20_000);
    await settle();
    expect(seen()).toContain("Am Tisch bis etwa 21:00");
    expect(seen()).not.toContain("Vielleicht");
  });

  it("when somebody else was faster it shows what is so now and why nothing was done", async () => {
    const now = reservation({ revision: 2, phase: "cancelled", steps: [], said: "Storniert" });
    server.data[SEAT] = () => refusal(409, "Jemand anderes war schneller.", { reason: "changed", reservation: now });
    server.data[DAY] = () => dayOf([now]);
    await tap("Gäste sind da");
    expect(seen()).toContain("Jemand anderes war schneller.");
    expect(seen()).toContain("Erledigt (1)");
  });

  it("a table that is not free yet leads to the free ones, and the guests sit down there", async () => {
    server.data[`${FREE}?reservation=${ID}&seat=1`] = () => free("t3", "t4");
    server.data[SEAT] = () => refusal(409, "Vergeben", { reason: "taken", tableIds: ["t2"], free: free("t3", "t4") });
    await tap("Gäste sind da");
    expect(seen()).toContain("An welchen Tisch?");
    expect(seen()).toContain("Tisch T2 ist gerade nicht frei.");
    server.data[SEAT] = () => seated({ tables: [{ id: "t3", name: "T3", room: "Gastraum" }] });
    await tap("Hier sitzen sie");
    expect(sent(SEAT).at(-1)).toEqual({ revision: 1, tableIds: ["t3"] });
    expect(seen()).toContain("Anna Muster sitzt an Tisch T3.");
  });

  it("asks before it cancels", async () => {
    await tap("Mehr");
    await tap("Stornieren");
    expect(sent(`${ENTRY}/${ID}/cancel`)).toEqual([]);
    expect(seen()).toContain("Reservierung von Anna Muster stornieren?");
    server.data[`${ENTRY}/${ID}/cancel`] = () =>
      reservation({ revision: 2, phase: "cancelled", steps: [], said: "Storniert" });
    await tap("Ja, stornieren");
    expect(sent(`${ENTRY}/${ID}/cancel`)).toEqual([{ revision: 1 }]);
    expect(seen()).toContain("Reservierung von Anna Muster ist storniert.");
  });

  it("reads again every 20 s, keeps the day during an outage and says so", async () => {
    server.data[DAY] = () => refusal(503, "Shopware ist gerade nicht erreichbar");
    vi.advanceTimersByTime(20_000);
    await settle();
    // ofetch tries a read twice
    vi.advanceTimersByTime(1_000);
    await settle();
    expect(seen()).toContain("konnten gerade nicht geladen werden");
    expect(seen()).toContain("Anna Muster");
    server.data[DAY] = () => dayOf([seated()]);
    vi.advanceTimersByTime(20_000);
    await settle();
    expect(seen()).not.toContain("konnten gerade nicht geladen werden");
  });

  it("takes the guests from the screen when this person may not see them any more", async () => {
    server.data[DAY] = () => refusal(403, "Dafür fehlt dieser Anmeldung die Berechtigung");
    vi.advanceTimersByTime(20_000);
    await settle();
    expect(seen()).not.toContain("Anna Muster");
    expect(seen()).toContain("fehlt dieser Anmeldung die Berechtigung");
  });

  it("switched off meanwhile: no guests, and the management finds the switch", async () => {
    server.data[DAY] = () => refusal(409, "Reservierungen sind ausgeschaltet.", { reason: "off" });
    vi.advanceTimersByTime(20_000);
    await settle();
    expect(seen()).not.toContain("Anna Muster");
    expect(button("Reservierungen einrichten").getAttribute("href")).toBe("/reservierungen/einstellungen");
  });

  it("goes to the next day; a late answer for the day before is dropped", async () => {
    const release = hold(DAY);
    vi.advanceTimersByTime(20_000);
    await settle();
    server.data[`${DAY}?day=2027-01-03`] = () =>
      dayOf([], { day: "2027-01-03", label: "Sonntag, 3. Januar", isToday: false, tables: [] });
    buttons()
      .find((b) => b.textContent?.includes("Ein Tag weiter"))!
      .click();
    await settle();
    await vi.waitFor(() => expect(seen()).toContain("Sonntag, 3. Januar"));
    await release();
    expect(seen()).toContain("Noch keine Reservierung.");
    expect(seen()).not.toContain("Anna Muster");
  });
});

describe("a new reservation", () => {
  const TIMES: ReservationTimes = {
    day: TODAY,
    label: "Samstag, 2. Januar",
    isToday: true,
    today: TODAY,
    tomorrow: "2027-01-03",
    closed: null,
    times: [
      { startsAt: "2027-01-02T18:00:00.000Z", label: "19:00", clock: "19:00" },
      { startsAt: "2027-01-02T19:00:00.000Z", label: "20:00", clock: "20:00" },
    ],
    now: null,
  };
  const query = (people: number, time = "18") => `${FREE}?people=${people}&startsAt=2027-01-02T${time}%3A00%3A00.000Z`;
  const field = (name: string) =>
    [...document.querySelectorAll("label")].find((l) => l.textContent === name)!.control as HTMLInputElement;
  async function type(name: string, value: string) {
    const input = field(name);
    input.value = value;
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    await settle();
  }
  const pressed = () =>
    [...document.querySelectorAll("[aria-pressed=true]")].map((b) => label(b)).filter((l) => /^T\d/.test(l));
  type Entry = { attemptId: string; people: number; tableIds?: string[] };
  const entries = () => sent(ENTRY) as Entry[];

  beforeEach(async () => {
    server.data["/api/reservations/times"] = () => TIMES;
    server.data[query(4)] = () => free("t2", "t3");
    await open(Neu, "/reservierungen/neu");
    await tap("4");
    await type("Uhrzeit", TIMES.times[0]!.startsAt);
    await type("Name", "Anna Muster");
    await type("Telefon (freiwillig)", "0123 456");
  });

  it("takes the suggested table unless another one is tapped", async () => {
    expect(pressed()).toEqual([expect.stringContaining("T2")]);
    button("T3Gastraum2 bis 4 Personen").click();
    await settle();
    expect(pressed()).toEqual([expect.stringContaining("T3")]);
    server.data[ENTRY] = () => ({ reservation: reservation(), asSent: true });
    await tap("Eintragen");
    expect(entries()[0]).toMatchObject({ people: 4, name: "Anna Muster", phone: "0123 456", tableIds: ["t3"] });
  });

  describe("no table for this number is free", () => {
    const table = (name: string, minPeople: number, maxPeople: number) => ({
      ...free(name).tables[0]!,
      minPeople,
      maxPeople,
      fits: false,
    });
    const switched = () => document.querySelector("[role=switch]")?.getAttribute("aria-checked");

    it("larger ones are: says so and offers them one by one, the smallest first", async () => {
      server.data[query(2)] = () => ({ suggested: [], tables: [table("t8", 5, 10), table("t7", 5, 6)] });
      await tap("2");
      expect(seen()).toContain("Für 2 Personen ist zu dieser Zeit kein Tisch frei, nur größere:");
      expect(switched()).toBe("false");
      expect(pressed()).toEqual([]);
      const offered = buttons()
        .map(label)
        .filter((l) => /^T\d/.test(l));
      expect(offered).toEqual(["T7Gastraum5 bis 6 Personen", "T8Gastraum5 bis 10 Personen"]);
      await tap("Eintragen");
      expect(entries()).toEqual([]);
      expect(document.activeElement?.textContent).toContain("Bitte einen Tisch wählen.");
      await tap("T7Gastraum5 bis 6 Personen");
      server.data[ENTRY] = () => ({ reservation: reservation(), asSent: true });
      await tap("Eintragen");
      expect(entries()).toMatchObject([{ people: 2, tableIds: ["t7"] }]);
    });

    it("only smaller ones are: several of them together", async () => {
      server.data[query(8)] = () => ({ suggested: [], tables: [table("t2", 2, 4), table("t3", 2, 4)] });
      await tap("8");
      expect(seen()).toContain("Für 8 Personen ist zu dieser Zeit kein einzelner Tisch frei. Bitte mehrere zusammen");
      expect(switched()).toBe("true");
      await tap("T2Gastraum2 bis 4 Personen");
      await tap("T3Gastraum2 bis 4 Personen");
      expect(seen()).toContain("2 Tische, 8 Plätze.");
    });

    it("larger ones are, and smaller ones that would do together: names both", async () => {
      server.data[query(5)] = () => ({
        suggested: [],
        tables: [table("t8", 6, 10), table("t2", 2, 4), table("t3", 2, 4)],
      });
      await tap("5");
      expect(seen()).toContain("Für 5 Personen ist zu dieser Zeit kein Tisch frei, nur größere oder mehrere zusammen:");
    });

    it("not enough seats, also together: says so and asks for nothing that does not help", async () => {
      server.data[query(8)] = () => ({ suggested: [], tables: [table("t2", 2, 4), table("t3", 1, 2)] });
      await tap("8");
      expect(seen()).toContain(
        "Für 8 Personen ist zu dieser Zeit nichts frei, alle freien Tische haben zusammen 6 Plätze.",
      );
      expect(seen()).not.toContain("Bitte mehrere");
    });
  });

  it("a table that was given away meanwhile keeps everything typed and shows the free ones", async () => {
    server.data[ENTRY] = () => refusal(409, "Vergeben.", { reason: "taken", tableIds: ["t2"], free: free("t3") });
    await tap("Eintragen");
    expect(seen()).toContain("Vergeben. Unten stehen die freien Tische.");
    expect(field("Name").value).toBe("Anna Muster");
    expect(field("Telefon (freiwillig)").value).toBe("0123 456");
    expect(pressed()).toEqual([expect.stringContaining("T3")]);
    expect(document.activeElement?.textContent).toContain("Vergeben.");
    server.data[ENTRY] = () => ({ reservation: reservation(), asSent: true });
    await tap("Eintragen");
    expect(entries().map((e) => e.tableIds)).toEqual([["t2"], ["t3"]]);
    // nothing was stored, so it is still the same entry
    expect(new Set(entries().map((e) => e.attemptId)).size).toBe(1);
  });

  it("after a lost answer the same tap sends the same entry", async () => {
    server.data[ENTRY] = () => refusal(504, "Shopware ist gerade nicht erreichbar");
    await tap("Eintragen");
    expect(seen()).toContain("Vielleicht ist es trotzdem gespeichert");
    server.data[ENTRY] = () => ({ reservation: reservation(), asSent: true });
    await tap("Eintragen");
    expect(entries()).toHaveLength(2);
    expect(entries()[1]).toEqual(entries()[0]);
  });

  describe("when the first try was stored with other details", () => {
    const CHANGE = `${ENTRY}/${ID}/change`;
    const other = `${FREE}?people=5&startsAt=2027-01-02T18%3A00%3A00.000Z`;
    const forChange = `${other}&reservation=${ID}&change=1`;
    async function again(tables: FreeTables, stored: Partial<Reservation> = {}) {
      server.data[ENTRY] = () => refusal(504, "Shopware ist gerade nicht erreichbar");
      await tap("Eintragen");
      server.data[other] = () => free("t5");
      server.data[forChange] = () => tables;
      await tap("5");
      server.data[ENTRY] = () => ({ reservation: reservation(stored), asSent: false });
      await tap("Eintragen");
      expect(seen()).toContain("Der erste Versuch war schon gespeichert, mit anderen Angaben:");
    }

    it("changes it in one step to what is in the form", async () => {
      await again(free("t5"));
      server.data[CHANGE] = () => reservation({ people: 5 });
      await tap("Auf diese Angaben ändern");
      expect(sent(CHANGE)).toEqual([{ revision: 1, people: 5, tableIds: ["t5"] }]);
      expect(sent(`${ENTRY}/${ID}/cancel`)).toEqual([]);
      expect(entries()).toHaveLength(2);
    });

    it("a refusal loses neither: the stored one is still named", async () => {
      await again(free("t5"));
      server.data[CHANGE] = () => refusal(409, "Vergeben.", { reason: "taken", free: free("t6") });
      await tap("Auf diese Angaben ändern");
      expect(seen()).toContain("Vergeben. Unten stehen die freien Tische.");
      expect(seen()).toContain("Der erste Versuch war schon gespeichert");
      expect(pressed()).toEqual([expect.stringContaining("T6")]);
    });

    it("does not offer it while no table is free for it", async () => {
      await again(free());
      expect(seen()).toContain("Für das, was jetzt hier steht, ist kein Tisch frei.");
      expect(() => button("Auf diese Angaben ändern")).toThrow();
      expect(button("So lassen")).toBeTruthy();
    });

    it("somebody has cancelled it meanwhile: a new entry", async () => {
      await again(free("t5"), { phase: "cancelled", steps: [] });
      server.data[ENTRY] = () => ({ reservation: reservation({ people: 5 }), asSent: true });
      await tap("Neu eintragen");
      expect(entries()[2]!.attemptId).not.toBe(entries()[0]!.attemptId);
    });
  });

  it("goes without a table when the free ones could not be read, the plugin takes the best", async () => {
    server.data[query(4, "19")] = () => refusal(403, "nein");
    await type("Uhrzeit", TIMES.times[1]!.startsAt);
    server.data[ENTRY] = () => ({ reservation: reservation(), asSent: true });
    await tap("Eintragen");
    expect(entries()[0]).not.toHaveProperty("tableIds");
  });

  it("a slow answer for another number of people does not choose a table", async () => {
    server.data[query(2)] = () => free("t9");
    const release = hold(query(2));
    await tap("2");
    await tap("4");
    await release();
    expect(pressed()).toEqual([expect.stringContaining("T2")]);
  });

  describe("on another day", () => {
    const OTHER = "2027-01-09";
    const path = `/api/reservations/times?day=${OTHER}`;
    const freeOn9 = `${FREE}?people=4&startsAt=2027-01-09T18%3A00%3A00.000Z`;
    const other = (...hours: number[]): ReservationTimes => ({
      ...TIMES,
      day: OTHER,
      label: "Samstag, 9. Januar",
      isToday: false,
      times: hours.map((h) => ({ startsAt: `${OTHER}T${h}:00:00.000Z`, label: `${h + 1}:00`, clock: `${h + 1}:00` })),
    });
    beforeEach(() => {
      server.data[path] = () => other(18, 19);
      server.data[freeOn9] = () => free("t7");
      server.data[ENTRY] = () => ({ reservation: reservation({ dayLabel: "Samstag, 9. Januar" }), asSent: true });
    });

    it("no time and no table of the day before while the times are read; then the same time of day", async () => {
      const release = hold(path);
      await type("Tag", OTHER);
      expect(field("Uhrzeit").value).toBe("");
      expect(pressed()).toEqual([]);
      await release();
      expect(field("Uhrzeit").value).toBe("2027-01-09T18:00:00.000Z");
      expect(pressed()).toEqual([expect.stringContaining("T7")]);
    });

    it("a tap on Eintragen meanwhile waits and enters it on the day that is shown", async () => {
      const release = hold(path);
      await type("Tag", OTHER);
      await tap("Eintragen");
      expect(entries()).toEqual([]);
      await release();
      expect(entries()).toMatchObject([{ startsAt: "2027-01-09T18:00:00.000Z", tableIds: ["t7"] }]);
    });

    it("times that cannot be read: nothing is sent, it says so, and a new try goes on", async () => {
      server.data[path] = () => refusal(403, "Nicht erreichbar.");
      await type("Tag", OTHER);
      expect(seen()).toContain("Die Uhrzeiten konnten nicht geladen werden. Nicht erreichbar.");
      await tap("Eintragen");
      expect(entries()).toEqual([]);
      server.data[path] = () => other(18);
      await tap("Erneut versuchen");
      expect(field("Uhrzeit").value).toBe("2027-01-09T18:00:00.000Z");
      await tap("Eintragen");
      expect(entries()).toMatchObject([{ startsAt: "2027-01-09T18:00:00.000Z" }]);
    });

    it("a day without that time asks for one, and the time is still wanted on the next day", async () => {
      server.data[path] = () => other(19);
      await type("Tag", OTHER);
      expect(field("Uhrzeit").value).toBe("");
      await tap("Eintragen");
      expect(entries()).toEqual([]);
      expect(seen()).toContain("Bitte eine Uhrzeit wählen.");
      server.data["/api/reservations/times?day=2027-01-02"] = () => TIMES;
      await tap("Heute");
      expect(field("Uhrzeit").value).toBe("2027-01-02T18:00:00.000Z");
    });
  });

  it("the field for more than 8 keeps no number that does not count", async () => {
    await type("Mehr als 8", "14");
    expect(field("Mehr als 8").value).toBe("14");
    await tap("3");
    expect(field("Mehr als 8").value).toBe("");
    const more = field("Mehr als 8");
    await type("Mehr als 8", "5");
    more.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(more.value).toBe("");
    expect(button("5").getAttribute("aria-pressed")).toBe("true");
  });

  it("names what is missing and puts the focus there", async () => {
    await type("Name", " ");
    await tap("Eintragen");
    expect(entries()).toEqual([]);
    expect(document.activeElement).toBe(field("Name"));
    expect(seen()).toContain("Bitte einen Namen eintragen.");
  });

  it("keeps the browser from remembering guests", () => {
    for (const name of ["Name", "Telefon (freiwillig)", "Notiz (freiwillig)"])
      expect(field(name).autocomplete).toBe("off");
  });
});

describe("Ändern", () => {
  const CHANGE = `${ENTRY}/${ID}/change`;
  const TIMES = `/api/reservations/times?day=${TODAY}`;
  const query = (more = "") => `${FREE}?reservation=${ID}&change=1${more}`;
  const large: FreeTables = {
    suggested: ["t6"],
    tables: ["t6", "t2"].map((id) => ({ ...free(id).tables[0]!, maxPeople: id === "t6" ? 6 : 4, fits: id === "t6" })),
  };
  const field = (name: string) =>
    [...document.querySelectorAll<HTMLLabelElement>("[role=dialog] label")].find((l) => l.textContent === name)
      ?.control as HTMLInputElement | undefined;
  async function type(name: string, value: string) {
    const input = field(name)!;
    input.value = value;
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    await settle();
  }
  const tables = () =>
    [...document.querySelectorAll("[role=dialog] [aria-pressed=true]")]
      .map((b) => label(b))
      .filter((l) => /^T\d/.test(l));
  const times = (day: string, ...hours: number[]): ReservationTimes => ({
    day,
    label: day,
    isToday: day === TODAY,
    today: TODAY,
    tomorrow: "2027-01-03",
    closed: null,
    times: hours.map((h) => ({ startsAt: `${day}T${h}:00:00.000Z`, label: `${h + 1}:00`, clock: `${h + 1}:00` })),
    now: null,
  });
  async function openSheet(change: Partial<Reservation> = {}) {
    server.data[DAY] = () => dayOf([reservation(change)]);
    await open(Tag);
    await tap("Mehr");
    await tap("Ändern");
  }
  beforeEach(() => {
    server.data[TIMES] = () => times(TODAY, 18, 19);
    server.data[query()] = () => free("t3", "t2");
    server.data[CHANGE] = () => reservation({ revision: 2 });
  });

  it("is not there when the plugin does not name it", async () => {
    server.data[DAY] = () => dayOf([reservation({ steps: ["seat", "cancel"] })]);
    await open(Tag);
    expect(seen()).not.toContain("Ändern");
  });

  it("has what is stored, and sends only what was changed", async () => {
    await openSheet({ note: "Fenster" });
    expect([field("Name")!.value, field("Telefon (freiwillig)")!.value, field("Notiz (freiwillig)")!.value]).toEqual([
      "Anna Muster",
      "0123 456",
      "Fenster",
    ]);
    expect(tables()).toEqual([expect.stringContaining("T2")]);
    expect(button("Speichern").getAttribute("aria-disabled")).toBe("true");
    await tap("Speichern");
    expect(sent(CHANGE)).toEqual([]);
    await type("Telefon (freiwillig)", "0999");
    await type("Notiz (freiwillig)", "");
    await tap("Speichern");
    expect(sent(CHANGE)).toEqual([{ revision: 1, phone: "0999", note: null }]);
    expect(seen()).toContain("Geändert: Anna Muster, 4 Personen, Samstag, 2. Januar, 19:00 Uhr, Tisch T2.");
  });

  it("the times stand in their order, with the present one among them", async () => {
    server.data[TIMES] = () => times(TODAY, 11, 17, 19);
    await openSheet();
    expect([...document.querySelectorAll("[role=dialog] select option")].map((o) => o.textContent)).toEqual([
      "Bitte wählen",
      "12:00",
      "18:00",
      "19:00 (wie bisher)",
      "20:00",
    ]);
  });

  it("more people than the table has seats: the suggestion, unless the staff keeps the table on purpose", async () => {
    server.data[query("&people=6")] = () => large;
    await openSheet();
    await tap("6");
    expect(tables()).toEqual([expect.stringContaining("T6")]);
    expect(seen()).toContain("Bisher Tisch T2, dort sind zu wenige Plätze.");
    await tap("Trotzdem dort lassen");
    expect(tables()).toEqual([expect.stringContaining("T2")]);
    await tap("Speichern");
    expect(sent(CHANGE)).toEqual([{ revision: 1, people: 6, tableIds: ["t2"] }]);
  });

  it("more people at a table that is large enough: the table is not named", async () => {
    server.data[query("&people=5")] = () => ({
      suggested: ["t6"],
      tables: large.tables.map((t) => ({ ...t, maxPeople: 6, fits: true })),
    });
    await openSheet();
    await tap("5");
    await tap("Speichern");
    expect(sent(CHANGE)).toEqual([{ revision: 1, people: 5 }]);
  });

  it("a new name never moves guests whose table is promised to others by now", async () => {
    server.data[query()] = () => free("t3");
    await openSheet({ phase: "over", steps: ["free", "change"] });
    expect(field("Uhrzeit")).toBeUndefined();
    expect(seen()).toContain("Bleibt: Tisch T2.");
    await type("Name", "Anna Beispiel");
    await tap("Speichern");
    expect(sent(CHANGE)).toEqual([{ revision: 1, name: "Anna Beispiel" }]);
  });

  it("another table for guests who are there: one tap and save", async () => {
    await openSheet({ phase: "seated", steps: ["free", "change"] });
    await tap("T3Gastraum2 bis 4 PersonenVorschlag");
    await tap("Speichern");
    expect(sent(CHANGE)).toEqual([{ revision: 1, tableIds: ["t3"] }]);
  });

  it("on another day it waits for its times and keeps the time of day", async () => {
    const path = "/api/reservations/times?day=2027-01-09";
    server.data[path] = () => times("2027-01-09", 18);
    server.data[query("&startsAt=2027-01-09T18%3A00%3A00.000Z")] = () => free("t2");
    await openSheet();
    const release = hold(path);
    await type("Tag", "2027-01-09");
    expect(tables()).toEqual([]);
    await tap("Speichern");
    expect(sent(CHANGE)).toEqual([]);
    await release();
    expect(sent(CHANGE)).toEqual([{ revision: 1, startsAt: "2027-01-09T18:00:00.000Z" }]);
  });

  it("times that cannot be read: another day is not saved, a new phone number is", async () => {
    server.data["/api/reservations/times?day=2027-01-09"] = () => refusal(403, "Nicht erreichbar.");
    server.data[TIMES] = () => refusal(403, "Nicht erreichbar.");
    await openSheet();
    await type("Tag", "2027-01-09");
    await tap("Speichern");
    expect(sent(CHANGE)).toEqual([]);
    expect(button("Erneut versuchen")).toBeTruthy();
    await tap("Abbrechen");
    await tap("Ändern");
    await type("Telefon (freiwillig)", "0999");
    await tap("Speichern");
    expect(sent(CHANGE)).toEqual([{ revision: 1, phone: "0999" }]);
  });

  it("refused for the table: everything stays, the free ones are shown", async () => {
    await openSheet();
    await type("Name", "Anna Beispiel");
    await tap("T3Gastraum2 bis 4 PersonenVorschlag");
    server.data[CHANGE] = () => refusal(409, "Vergeben.", { reason: "taken", free: free("t4", "t2") });
    await tap("Speichern");
    expect(seen()).toContain("Vergeben. Unten stehen die freien Tische.");
    expect(field("Name")!.value).toBe("Anna Beispiel");
    expect(tables()).toEqual([expect.stringContaining("T2")]);
  });

  it("without an answer and the change undone it says where to look", async () => {
    await openSheet();
    await type("Telefon (freiwillig)", "0999");
    server.data[CHANGE] = () => refusal(504, "Shopware ist gerade nicht erreichbar");
    await tap("Speichern");
    await type("Telefon (freiwillig)", "0123 456");
    expect(button("Speichern").getAttribute("aria-disabled")).toBe("false");
    await tap("Speichern");
    expect(sent(CHANGE)).toHaveLength(1);
    expect(seen()).toContain("Der erste Versuch ist vielleicht gespeichert.");
  });

  it("without an answer the same tap sends the same again", async () => {
    await openSheet();
    await type("Telefon (freiwillig)", "0999");
    server.data[CHANGE] = () => refusal(504, "Shopware ist gerade nicht erreichbar");
    await tap("Speichern");
    expect(seen()).toContain("Vielleicht ist es trotzdem gespeichert");
    server.data[CHANGE] = () => reservation({ revision: 2, phone: "0999" });
    await tap("Speichern");
    expect(sent(CHANGE)).toEqual([
      { revision: 1, phone: "0999" },
      { revision: 1, phone: "0999" },
    ]);
  });
});

it("a holiday leads to each reservation on its day", async () => {
  useAuthState().value = { ...loggedIn("nord"), capabilities: ["hours", "reservations"] } as ReturnType<
    typeof loggedIn
  >;
  server.data["/api/hours"] = () => [];
  server.data["/api/holidays"] = () => [
    {
      id: "h1",
      start: "2027-01-10",
      end: "2027-01-11",
      orders: [],
      reservations: [
        {
          id: ID,
          day: "2027-01-10",
          when: "Sonntag, 10. Januar um 19:00 Uhr",
          people: 4,
          name: "Anna Muster",
          phone: null,
        },
      ],
    },
  ];
  await open(Hours, "/oeffnungszeiten");
  expect(button("Sonntag, 10. Januar um 19:00 Uhr").getAttribute("href")).toBe("/reservierungen?tag=2027-01-10");
});

describe("rooms and tables", () => {
  const PUT = "/api/reservations/setup/tables";
  const plan = (revision: number, ...names: string[]): RoomPlan => ({
    revision,
    rooms: [
      {
        id: "r1",
        name: "Gastraum",
        active: true,
        tables: names.map((name) => ({ id: name, name, minPeople: 2, maxPeople: 4, active: true, upcoming: 1 })),
      },
    ],
  });
  beforeEach(async () => {
    server.data["/api/reservations/tables"] = () => plan(3, "T1", "T2");
    await open(Tische, "/reservierungen/tische");
  });
  type Plan = { revision: number; rooms: { tables: { name: string; active: boolean }[] }[] };
  const saved = () => (sent(PUT) as Plan[]).map((p) => [p.revision, ...p.rooms[0]!.tables.map((t) => t.name)]);

  it("the next table is named like the last one and saved with the plan it belongs to", async () => {
    await tap("Tisch hinzufügen");
    expect(document.querySelector<HTMLInputElement>("#tisch-name")!.value).toBe("T3");
    server.data[PUT] = () => plan(4, "T1", "T2", "T3");
    await tap("Speichern und nächster Tisch");
    expect(saved()).toEqual([[3, "T1", "T2", "T3"]]);
    expect(document.querySelector<HTMLInputElement>("#tisch-name")!.value).toBe("T4");
    expect(seen()).toContain("Tisch T3 gespeichert");
  });

  async function typeSeats(value: string) {
    const input = document.querySelector<HTMLInputElement>("#tisch-bis")!;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  }
  it("Fertig saves a table that was typed, and nothing when none was", async () => {
    await tap("Tisch hinzufügen");
    await tap("Fertig");
    expect(saved()).toEqual([]);
    await tap("Tisch hinzufügen");
    await typeSeats("6");
    server.data[PUT] = () => plan(4, "T1", "T2", "T3");
    await tap("Fertig");
    expect(saved()).toEqual([[3, "T1", "T2", "T3"]]);
    expect(document.querySelector("#tisch-name")).toBeNull();
    expect(seen()).toContain("Tisch T3 gespeichert");
  });

  it("Fertig saves also when the number typed is the one that stood there", async () => {
    await tap("Tisch hinzufügen");
    await typeSeats("4");
    server.data[PUT] = () => plan(4, "T1", "T2", "T3");
    await tap("Fertig");
    expect(saved()).toEqual([[3, "T1", "T2", "T3"]]);
  });

  it("Fertig saves also when only the switch was changed", async () => {
    await tap("Tisch hinzufügen");
    document.querySelector<HTMLElement>("#tisch-aktiv")!.click();
    await settle();
    server.data[PUT] = () => plan(4, "T1", "T2", "T3");
    await tap("Fertig");
    expect((sent(PUT) as Plan[])[0]!.rooms[0]!.tables[2]).toMatchObject({ name: "T3", active: false });
  });

  it("the room was deleted meanwhile: its name is left out", async () => {
    await tap("Tisch hinzufügen");
    const other = plan(9, "B1");
    other.rooms[0]!.id = "r2";
    server.data[PUT] = () => refusal(409, "Inzwischen geändert.", { reason: "tablesChanged", plan: other });
    await tap("Speichern");
    expect(document.querySelector("[role=dialog]")!.textContent).not.toMatch(/Im Raum|undefined/);
  });

  it("Fertig that cannot save keeps the sheet, says why, and lets the person give up", async () => {
    await tap("Tisch hinzufügen");
    await typeSeats("6");
    server.data[PUT] = () => refusal(403, "Nicht erreichbar.");
    await tap("Fertig");
    expect(seen()).toContain("Nicht erreichbar.");
    await tap("Nicht speichern");
    expect(document.querySelector("#tisch-name")).toBeNull();
    expect(saved()).toHaveLength(1);
  });

  it("names the room, how to name a table, and what the smallest number does", async () => {
    await tap("Tisch hinzufügen");
    const sheet = document.querySelector("[role=dialog]")!.textContent!.replace(/\s+/g, " ");
    expect(sheet).toContain("Gastraum");
    expect(sheet).toContain("Nur Nummer oder Kürzel");
    expect(sheet).toContain("Weniger Personen bekommen ihn nicht vorgeschlagen.");
  });

  it("somebody else was faster: what was typed goes into the present plan", async () => {
    await tap("Tisch hinzufügen");
    server.data[PUT] = () =>
      refusal(409, "Inzwischen geändert.", { reason: "tablesChanged", plan: plan(9, "T1", "B1") });
    await tap("Speichern");
    expect(seen()).toContain("Inzwischen geändert.");
    server.data[PUT] = () => plan(10, "T1", "B1", "T3");
    await tap("Speichern");
    expect(saved()).toEqual([
      [3, "T1", "T2", "T3"],
      [9, "T1", "B1", "T3"],
    ]);
  });

  it("a table with reservations is offered to be switched off instead", async () => {
    await tap("T12 bis 4 Personen");
    expect(seen()).toContain("1 Reservierung kommt noch an diesen Tisch.");
    server.data[PUT] = () => refusal(409, "Hier gibt es noch Reservierungen: T1 (1).", { reason: "tableInUse" });
    await tap("Tisch löschen");
    expect(seen()).toContain("Tisch T1 löschen?");
    await tap("Ja, löschen");
    expect(seen()).toContain("Hier gibt es noch Reservierungen: T1 (1).");
    server.data[PUT] = () => plan(4, "T1", "T2");
    await tap("Stattdessen ausschalten");
    expect((sent(PUT) as Plan[]).at(-1)!.rooms[0]!.tables[0]).toMatchObject({ name: "T1", active: false });
  });
});

describe("the settings", () => {
  const PATCH = "/api/reservations/setup/settings";
  const settings = (change = {}) => ({
    mode: "book",
    durations: [
      { upToPeople: 2, minutes: 90 },
      { upToPeople: null, minutes: 120 },
    ],
    deleteAfterDays: 30,
    lastDeletion: null,
    deletionOverdue: false,
    ...change,
  });
  beforeEach(async () => {
    server.data["/api/reservations/settings"] = () => settings();
    await open(Einstellungen, "/reservierungen/einstellungen");
  });
  async function type(id: string, value: string) {
    const input = document.getElementById(id) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    await settle();
  }

  it("saves the durations as numbers, with a new step before the larger groups", async () => {
    await tap("Stufe hinzufügen");
    await type("bis-1", "6");
    await type("dauer-1", "150");
    server.data[PATCH] = () => settings();
    await tap("Dauer speichern");
    expect(sent(PATCH)).toEqual([
      {
        durations: [
          { upToPeople: 2, minutes: 90 },
          { upToPeople: 6, minutes: 150 },
          { upToPeople: null, minutes: 120 },
        ],
      },
    ]);
    expect(seen()).toContain("Gespeichert, gilt für neue Reservierungen");
  });

  it("saves the deletion period alone and keeps what is typed elsewhere", async () => {
    await type("bis-0", "3");
    await type("tage", "14");
    server.data[PATCH] = () => settings({ deleteAfterDays: 14 });
    await tap("Frist speichern");
    expect(sent(PATCH)).toEqual([{ deleteAfterDays: 14 }]);
    expect((document.getElementById("bis-0") as HTMLInputElement).value).toBe("3");
  });

  it("says why it was refused and keeps what is typed", async () => {
    await type("tage", "14");
    server.data[PATCH] = () => refusal(400, "Höchstens 365 Tage.");
    await tap("Frist speichern");
    expect(seen()).toContain("Höchstens 365 Tage.");
    expect((document.getElementById("tage") as HTMLInputElement).value).toBe("14");
  });

  it("asks before it switches the book off", async () => {
    await tap("Reservierungen ausschalten");
    expect(sent(PATCH)).toEqual([]);
    server.data[PATCH] = () => settings({ mode: "off" });
    await tap("Ja, ausschalten");
    expect(sent(PATCH)).toEqual([{ mode: "off" }]);
    expect(seen()).toContain("Das Reservierungsbuch ist aus");
  });
});

describe("the navigation", () => {
  const staff = { ...loggedIn("nord"), role: "personal", capabilities: ["orders", "settings", "reservations"] };
  const boss = { ...staff, role: "management", capabilities: [...staff.capabilities, "reservationSetup"] };
  it.each<[ReservationMode, typeof staff, boolean, boolean]>([
    ["book", staff, true, false],
    ["book", boss, true, false],
    ["off", staff, false, false],
    ["off", boss, false, true],
    ["missing", staff, false, false],
    ["missing", boss, false, false],
  ])("mode %s", async (mode, person, entry, setup) => {
    useAuthState().value = person as ReturnType<typeof loggedIn>;
    server.data["/api/reservations/settings"] = () => ({ mode, deletionOverdue: false });
    await open(Layout, "/zugang");
    const links = [...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href"));
    expect([links.includes("/reservierungen"), links.includes("/reservierungen/einstellungen")]).toEqual([
      entry,
      setup,
    ]);
  });
  it("asks nothing for a person without the right, as with an older plugin", async () => {
    useAuthState().value = { ...staff, capabilities: ["orders"] } as ReturnType<typeof loggedIn>;
    await open(Layout, "/zugang");
    expect(server.calls.filter((c) => c.includes("reservations"))).toEqual([]);
  });
  it("asks again after a failure", async () => {
    useAuthState().value = staff as ReturnType<typeof loggedIn>;
    server.data["/api/reservations/settings"] = () => refusal(403, "nein");
    await open(Layout, "/zugang");
    server.data["/api/reservations/settings"] = () => ({ mode: "book", deletionOverdue: false });
    vi.advanceTimersByTime(30_000);
    await settle();
    expect([...document.querySelectorAll("a[href='/reservierungen']")].length).toBeGreaterThan(0);
  });
});
