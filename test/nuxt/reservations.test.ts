import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNuxtData, clearNuxtState, nextTick, useAuthState, useRouter } from "#imports";
import Hours from "../../app/pages/oeffnungszeiten.vue";
import Layout from "../../app/layouts/default.vue";
import Einstellungen from "../../app/pages/reservierungen/einstellungen.vue";
import Tag from "../../app/pages/reservierungen/index.vue";
import Tische from "../../app/pages/reservierungen/tische.vue";
import type {
  FreeTables,
  Reservation,
  ReservationDay,
  ReservationMode,
  ReservationTimes,
  RoomPlan,
  WalkInTables,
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
  from: at(19),
  to: at(21),
  stays: null,
  blockedBy: null,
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
  said: "20 Min. zu spät",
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
  rooms: [
    {
      id: "r1",
      name: "Gastraum",
      tables: ["t2", "t3"].map((id, i) => ({
        ...{ id, name: id.toUpperCase(), minPeople: 2, maxPeople: 4, active: true },
        now: i
          ? { use: "free", guest: null, said: "frei" }
          : { use: "reserved", guest: "Anna Muster", said: "reserviert seit 19:00" },
      })),
    },
  ],
  views: [
    {
      label: "Abend",
      from: at(17),
      to: at(23),
      ticks: [17, 18, 19, 20, 21, 22, 23].map((h) => ({ at: at(h), label: `${h}:00` })),
      slots: Array.from({ length: 24 }, (_, i) => {
        const minute = at(17) + i * 15;
        const label = new Date((minute + 60) * 60_000).toISOString().slice(11, 16);
        return { at: minute, startsAt: new Date(minute * 60_000).toISOString(), label, clock: label };
      }),
    },
  ],
  view: 0,
  now: { at: at(17), label: "17:00" },
  ...change,
});
const refusal = (status: number, statusMessage: string, data?: object) =>
  new Response(JSON.stringify({ statusMessage, data }), {
    status,
    headers: { "content-type": "application/json" },
  });
const free = (...names: string[]): FreeTables => ({
  suggested: names.length ? [names[0]!] : [],
  until: "21:00",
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

type Entry = { attemptId: string; people: number; tableIds?: string[] };
const entries = () => sent(ENTRY) as Entry[];
const WALK = "/api/reservations/walk-in";
const field = (name: string) =>
  [...document.querySelectorAll("label")].find((l) => l.textContent.trim() === name)!.control as HTMLInputElement;
async function type(name: string, value: string) {
  const input = field(name);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
}
/** by what a screen reader says */
const named = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("[aria-label]")].find((b) => b.getAttribute("aria-label") === name)!;
async function press(element: Element | null | undefined) {
  (element as HTMLElement).click();
  await settle();
}
const pass = async (ms: number) => {
  vi.advanceTimersByTime(ms);
  await settle();
};
const poll = () => pass(20_000);
const deaf = (text: string) => button(text).getAttribute("aria-disabled") === "true";
const row = (id = ID) => document.querySelector(`[data-reservation="${id}"]`)!;
/** the opened reservation or form, not the list beside the plan */
const panel = () => document.querySelector<HTMLElement>("aside, [role=dialog]")!;
const openRow = (id = ID) => press(row(id).querySelector("[data-open]"));
const close = () => press(buttons().find((b) => b.textContent.includes("Schließen")));
/** the title of the answer: which table it will be */
const answer = () => document.querySelector("[role=group][aria-busy] p[tabindex]")?.textContent.trim() ?? "";
const at = (hour: number, day = TODAY) => Date.parse(`${day}T${String(hour).padStart(2, "0")}:00:00+01:00`) / 60_000;
const DAYS: ReservationTimes["days"] = [
  { day: TODAY, name: "Heute", date: "2.", label: "Samstag, 2. Januar", closed: false },
  { day: "2027-01-03", name: "Morgen", date: "3.", label: "Sonntag, 3. Januar", closed: false },
  { day: "2027-01-04", name: "Mo", date: "4.", label: "Montag, 4. Januar", closed: true },
];
/** The full hours of an evening; `full` has no table. */
const timesOf = (day: string, hours: number[], full: number[] = []): ReservationTimes => ({
  day,
  label: DAYS.find((d) => d.day === day)?.label ?? "Samstag, 9. Januar",
  isToday: day === TODAY,
  today: TODAY,
  days: DAYS,
  parts: ["Abend"],
  closed: null,
  times: hours.map((h) => ({
    startsAt: new Date(at(h, day) * 60_000).toISOString(),
    label: `${h}:00`,
    note: null,
    clock: `${h}:00`,
    at: at(h, day),
    to: at(h, day) + 120,
    part: 0,
    free: !full.includes(h),
  })),
});
const table = (name: string, minPeople: number, maxPeople: number, fits = false) => ({
  ...free(name).tables[0]!,
  minPeople,
  maxPeople,
  fits,
});
const otherDay = async (day: string) => {
  const input = panel().querySelector<HTMLInputElement>("input[type=date]")!;
  input.value = day;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
};

const { matchMedia } = window;
/** a tablet unless a test says phone */
const setWidth = (isWide: boolean) => {
  window.matchMedia = (query) =>
    query === "(min-width: 48rem)"
      ? ({
          matches: isWide,
          media: query,
          addEventListener() {},
          removeEventListener() {},
        } as unknown as MediaQueryList)
      : matchMedia.call(window, query);
};
beforeEach(() => setWidth(true));
afterEach(() => void (window.matchMedia = matchMedia));

describe("the plan", () => {
  const plan = () => document.querySelector<HTMLElement>("[aria-label='Zeitplan der Tische']")!;
  const places = (name: string) =>
    [...plan().querySelectorAll("ul[aria-labelledby]")]
      .find((ul) => document.getElementById(ul.getAttribute("aria-labelledby")!)!.textContent.includes(name))!
      .querySelectorAll<HTMLElement>("[data-key]");
  const key = async (name: string) => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
    await settle();
  };
  const spoken = () =>
    document.activeElement!.getAttribute("aria-label") ??
    document.activeElement!.textContent.replace(/\s+/g, " ").trim();
  beforeEach(async () => {
    server.data[DAY] = () => dayOf([reservation()]);
    server.data[`/api/reservations/times?day=${TODAY}`] = () => timesOf(TODAY, [18, 19, 20, 21, 22]);
    server.data["/api/reservations/times"] = () => timesOf(TODAY, [18, 19, 20, 21, 22]);
  });

  it("is a list for each table that says everything a bar shows", async () => {
    await open(Tag);
    expect([...plan().querySelectorAll("h3")].map((h) => h.textContent.trim())).toEqual(["Gastraum"]);
    const [before, bar] = places("T2");
    expect(before!.textContent).toContain("Frei ab 17:00, neue Reservierung um 17:00 Uhr");
    expect(bar!.querySelector(".sr-only")!.textContent).toBe("Anna Muster, 4 Pers., 19:00 bis 21:00, 20 Min. zu spät");
  });

  it("only the first one who is due has the filled button, who comes later has none", async () => {
    const later = (name: string, more: Partial<Reservation>) => reservation({ id: name.repeat(32), name, ...more });
    server.data[DAY] = () =>
      dayOf([reservation(), later("b", { phase: "due" }), later("c", { phase: "expected", from: at(23), to: at(24) })]);
    await open(Tag);
    const seat = buttons().filter((b) => label(b) === "Sind da");
    expect(seat.map((b) => b.dataset.variant)).toEqual(["go", "outline"]);
  });

  it("explains the hatching only while somebody stays longer than planned", async () => {
    const colours = () => label(plan().querySelector("[aria-label=Farben]")!);
    await open(Tag);
    expect(colours()).not.toContain("bleiben länger");
    server.data[DAY] = () => dayOf([seated({ phase: "over", stays: at(22) })]);
    await poll();
    expect(colours()).toContain("bleiben länger");
  });

  it("a group is at each of its tables and says which belong together", async () => {
    const tables = ["t2", "t3"].map((id) => ({ id, name: id.toUpperCase(), room: "Gastraum" }));
    server.data[DAY] = () => dayOf([reservation({ tables })]);
    await open(Tag);
    expect(places("T2")[1]!.textContent).toContain("zusammen mit T3");
    expect(places("T3")[1]!.textContent).toContain("zusammen mit T2");
    await press(places("T2")[1]);
    expect(plan().querySelectorAll("[aria-current=true]")).toHaveLength(2);
  });

  it("a tap on a bar opens it beside the plan; closing goes back to the bar", async () => {
    await open(Tag);
    places("T2")[1]!.focus();
    await press(places("T2")[1]);
    expect(document.activeElement!.textContent.trim()).toBe("Anna Muster");
    expect(label(panel())).toContain("0123 456");
    await close();
    expect(document.activeElement!.getAttribute("data-open")).toBe(ID);
  });

  it("the arrow keys go through times and tables, Enter starts an entry there", async () => {
    server.data[`${FREE}?people=4&startsAt=2027-01-02T16%3A30%3A00.000Z`] = () => free("t2", "t3");
    await open(Tag);
    expect(plan().querySelectorAll("[tabindex='0']")).toHaveLength(1);
    places("T2")[0]!.focus();
    await key("ArrowRight");
    expect(spoken()).toContain("um 17:30 Uhr");
    await key("ArrowDown");
    expect(spoken()).toContain("um 17:30 Uhr");
    expect(document.activeElement!.closest("ul")!.getAttribute("aria-labelledby")).toBe("tisch-t3");
    await key("ArrowUp");
    for (let i = 0; i < 3; i++) await key("ArrowRight");
    expect(spoken()).toContain("Anna Muster");
    await key("ArrowLeft");
    expect(spoken()).toContain("um 18:30 Uhr");
    expect(plan().querySelectorAll("[tabindex='0']")).toHaveLength(1);
  });

  it("a tap on a free place has the table and the time, only the people are missing", async () => {
    server.data[`${FREE}?people=4&startsAt=2027-01-02T20%3A00%3A00.000Z`] = () => free("t3", "t2");
    server.data[`${FREE}?people=4&startsAt=2027-01-02T16%3A00%3A00.000Z`] = () => free("t2", "t3");
    server.data["/api/reservations/times?people=4"] = () => timesOf(TODAY, [17, 21]);
    await open(Tag);
    await press(places("T2")[2]);
    expect(label(panel())).toContain("Tisch T2, 21:00 Uhr. Noch antippen: Personen.");
    await tap("4");
    expect(answer()).toBe("Tisch T2 ist frei");
    expect(plan().querySelector("[data-ghost]")!.textContent.trim()).toBe("4 Personen");
    // another place while the form is open moves it there
    await press(places("T3")[0]);
    expect(answer()).toBe("Tisch T3 ist frei");
    expect(button("17:00").getAttribute("aria-pressed")).toBe("true");
  });

  it("another device adds an entry: what is open stays, and so does the keyboard's place", async () => {
    await open(Tag);
    await press(places("T2")[1]);
    const before = document.activeElement;
    server.data[DAY] = () =>
      dayOf([reservation(), reservation({ id: "b".repeat(32), name: "Neu", from: at(21), to: at(22) })]);
    await poll();
    expect(places("T2")).toHaveLength(4);
    expect(document.activeElement).toBe(before);
    expect(label(panel())).toContain("Anna Muster");
  });

  it("a closed day has no plan and says so, its reservations are in the list", async () => {
    server.data[DAY] = () => dayOf([], { views: [], view: 0, hours: "", holiday: true });
    await open(Tag);
    expect(plan()).toBeNull();
    expect(seen()).toContain("Feiertag oder Urlaub, geschlossen");
  });
});

describe("a day", () => {
  beforeEach(async () => {
    server.data[DAY] = () => dayOf([reservation()]);
    await open(Tag);
  });
  const SEAT = `${ENTRY}/${ID}/seat`;
  const step = (name: string) => `${ENTRY}/${ID}/${name}`;
  const gone = (change: Partial<Reservation> = {}) =>
    seated({ revision: 3, phase: "gone", steps: ["resume"], said: "Gegangen um 20:50", ...change });

  it("says who is late with one button, the opened one has all steps", async () => {
    expect(label(row())).toContain("20 Min. zu spät");
    expect([...row().querySelectorAll("button")].map(label).at(-1)).toBe("Sind da");
    await openRow();
    for (const text of ["Gäste sind da", "Nicht gekommen", "Ändern", "Stornieren"]) expect(button(text)).toBeTruthy();
    expect(document.querySelector<HTMLAnchorElement>("a[href^='tel:']")!.getAttribute("href")).toBe("tel:0123456");
  });

  it("a step names the revision that is shown, and its answer takes its place at once", async () => {
    server.data[SEAT] = () => seated();
    const release = hold(DAY);
    await tap("Sind da");
    expect(sent(SEAT)).toEqual([{ revision: 1 }]);
    expect(label(row())).toContain("bis 21:00");
    // where it says what was done, not on a button that now means something else
    expect(document.activeElement?.textContent.trim()).toBe("Anna Muster: am Tisch T2");
    await release();
  });

  it("a second tap right after the answer does not free the table", async () => {
    server.data[SEAT] = () => seated();
    server.data[DAY] = () => dayOf([seated()]);
    server.data[step("free")] = () => gone();
    await openRow();
    await tap("Gäste sind da");
    await openRow();
    expect(deaf("Gäste sind weg")).toBe(true);
    await tap("Gäste sind weg");
    expect(sent(step("free"))).toEqual([]);
    await pass(800);
    await tap("Gäste sind weg");
    expect(sent(step("free"))).toEqual([{ revision: 2 }]);
  });

  describe("Rückgängig", () => {
    it.each<[string, string, string, () => Reservation, () => Reservation]>([
      ["Gäste sind da", "seat", "no-show", () => seated(), () => reservation({ revision: 9 })],
      [
        "Stornieren",
        "cancel",
        "restore",
        () => reservation({ revision: 2, phase: "cancelled", steps: ["restore"], said: "Storniert" }),
        () => reservation({ revision: 9 }),
      ],
    ])("takes back %s, at once and also minutes later", async (text, name, back, done, undone) => {
      server.data[step(name)] = done;
      server.data[step(back)] = undone;
      await openRow();
      server.data[DAY] = () => dayOf([done()]);
      await tap(text);
      // no question before it, and no clock that takes the way back away
      expect(sent(step(name))).toHaveLength(1);
      await pass(5 * 60_000);
      server.data[DAY] = () => dayOf([undone()]);
      await tap("Rückgängig");
      expect(sent(step(back))).toEqual([{ revision: 2 }]);
      expect(() => button("Rückgängig")).toThrow();
    });

    it("the table of guests who had left is taken by now: offers the free ones", async () => {
      server.data[DAY] = () => dayOf([seated()]);
      await poll();
      await pass(800);
      server.data[step("free")] = () => gone();
      server.data[DAY] = () => dayOf([gone()]);
      await openRow();
      await tap("Gäste sind weg");
      server.data[step("resume")] = () => refusal(409, "Vergeben.", { reason: "taken", free: free("t4") });
      await tap("Rückgängig");
      expect(label(panel())).toContain("Tisch T2 ist gerade nicht frei.");
      server.data[step("resume")] = () => seated({ revision: 4, tables: [{ id: "t4", name: "T4", room: "Gastraum" }] });
      await tap("Diesen Tisch nehmen");
      expect(sent(step("resume")).at(-1)).toEqual({ revision: 3, tableIds: ["t4"] });
      expect(seen()).toContain("Anna Muster: wieder am Tisch T4");
    });

    it.each([
      [
        "a group squeezed in gets its own table back by its name",
        [{ id: "t2", name: "T2", room: "Gastraum" }],
        "Tisch T2 hat nur 4 Plätze.",
        "t2",
      ],
      ["a deleted table is said to be gone", [], "Den bisherigen Tisch gibt es nicht mehr.", "t4"],
    ])("%s", async (_, tables, says, sends) => {
      const cancelled = reservation({
        people: 6,
        tables,
        revision: 2,
        phase: "cancelled",
        steps: ["restore"],
        said: "Storniert",
      });
      server.data[step("cancel")] = () => cancelled;
      server.data[DAY] = () => dayOf([cancelled]);
      await openRow();
      await tap("Stornieren");
      server.data[step("restore")] = () =>
        refusal(409, "Vergeben.", { reason: "taken", tableIds: [], free: free("t4", "t2") });
      await tap("Rückgängig");
      expect(label(panel())).toContain(says);
      server.data[step("restore")] = () => reservation({ revision: 3, people: 6 });
      await tap("Diesen Tisch nehmen");
      expect(sent(step("restore")).at(-1)).toEqual({ revision: 2, tableIds: [sends] });
    });

    it("is not offered when the plugin does not name it, but later in the opened reservation when it does", async () => {
      const now = reservation({ revision: 2, phase: "cancelled", steps: [], said: "Storniert" });
      server.data[step("cancel")] = () => now;
      server.data[DAY] = () => dayOf([now]);
      await openRow();
      await tap("Stornieren");
      expect(() => button("Rückgängig")).toThrow();
      server.data[DAY] = () => dayOf([{ ...now, steps: ["restore"] }]);
      await poll();
      await pass(800);
      await openRow();
      server.data[step("restore")] = () => reservation({ revision: 3 });
      await tap("Stornierung zurücknehmen");
      expect(sent(step("restore"))).toEqual([{ revision: 2 }]);
    });
  });

  it("another device has seated them: the tap that was on its way does nothing", async () => {
    await openRow();
    server.data[DAY] = () => dayOf([seated()]);
    await poll();
    expect(deaf("Gäste sind weg")).toBe(true);
    await tap("Gäste sind weg");
    expect(sent(step("free"))).toEqual([]);
    await pass(800);
    expect(deaf("Gäste sind weg")).toBe(false);
    // the same again changes nothing
    await poll();
    expect(deaf("Gäste sind weg")).toBe(false);
  });

  it("the list has moved: all of it is deaf for a moment", async () => {
    server.data[DAY] = () => dayOf([reservation({ id: "a".repeat(32), name: "Neu" }), reservation()]);
    await poll();
    const names = buttons().filter((b) => label(b) === "Sind da");
    expect(names.map((b) => b.getAttribute("aria-disabled"))).toEqual(["true", "true"]);
  });

  describe("one goes to the finished ones and the next takes its place", () => {
    const BEN = "b".repeat(32);
    const ben = () => reservation({ id: BEN, name: "Ben Beispiel" });
    beforeEach(async () => {
      server.data[DAY] = () => dayOf([reservation(), ben()]);
      await poll();
      await pass(800);
    });

    it("after the own step: the second tap does nothing", async () => {
      server.data[SEAT] = () => seated();
      const release = hold(DAY);
      await tap("Sind da");
      expect(deaf("Sind da")).toBe(true);
      await tap("Sind da");
      expect(sent(`${ENTRY}/${BEN}/seat`)).toEqual([]);
      server.data[DAY] = () => dayOf([seated(), ben()]);
      await release();
      await pass(800);
      expect(deaf("Sind da")).toBe(false);
    });

    it("after the step of another device", async () => {
      server.data[DAY] = () =>
        dayOf([reservation({ revision: 2, phase: "noShow", steps: ["seat"], said: "Nicht gekommen" }), ben()]);
      await poll();
      expect(deaf("Sind da")).toBe(true);
      await tap("Sind da");
      expect(sent(`${ENTRY}/${BEN}/seat`)).toEqual([]);
    });
  });

  it("a line above moves the list: deaf for a moment", async () => {
    let top = 100;
    const place = vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(() => top);
    try {
      await poll();
      await poll();
      await pass(800);
      expect(deaf("Sind da")).toBe(false);
      top = 160;
      await poll();
      await settle();
      expect(deaf("Sind da")).toBe(true);
      await pass(800);
      expect(deaf("Sind da")).toBe(false);
    } finally {
      place.mockRestore();
    }
  });

  it("without an answer nothing can be tapped until the day was read, by a read sent after it", async () => {
    const releaseOld = hold(DAY);
    await poll();
    await openRow();
    server.data[SEAT] = () => refusal(504, "Shopware ist gerade nicht erreichbar");
    await tap("Gäste sind da");
    expect(deaf("Gäste sind da")).toBe(true);
    // the read from before the step says nothing; the next one does
    server.data[DAY] = () => dayOf([seated()]);
    await releaseOld();
    expect(label(panel())).toContain("Am Tisch bis etwa 21:00");
    expect(deaf("Gäste sind weg")).toBe(true);
    await pass(800);
    expect(deaf("Gäste sind weg")).toBe(false);
  });

  it("two taps before the answer are one", async () => {
    server.data[SEAT] = () => seated();
    const release = hold(SEAT);
    await tap("Sind da");
    await tap("Sind da");
    expect(sent(SEAT)).toHaveLength(1);
    await release();
  });

  it("a read from before a step does not bring the old state back", async () => {
    const release = hold(DAY);
    await poll();
    server.data[SEAT] = () => seated();
    await tap("Sind da");
    // the answer to it was made before the step
    server.data[DAY] = () => dayOf([seated()]);
    const before = reads();
    await release();
    expect(label(row())).toContain("bis 21:00");
    expect(seen()).not.toContain("zu spät");
    expect(reads()).toBe(before + 1);
  });

  it("without an answer it says that it may be stored, and the next read says what is so", async () => {
    server.data[SEAT] = () => refusal(504, "Shopware ist gerade nicht erreichbar");
    const release = hold(DAY);
    await tap("Sind da");
    expect(seen()).toContain("Vielleicht ist es trotzdem gespeichert");
    // the same again is safe: the plugin knows the revision
    server.data[DAY] = () => dayOf([seated()]);
    await release();
    await poll();
    expect(label(row())).toContain("bis 21:00");
    expect(seen()).not.toContain("Vielleicht");
  });

  it("when somebody else was faster it shows what is so now and why nothing was done", async () => {
    const now = reservation({ revision: 2, phase: "cancelled", steps: [], said: "Storniert" });
    server.data[SEAT] = () => refusal(409, "Jemand anderes war schneller.", { reason: "changed", reservation: now });
    server.data[DAY] = () => dayOf([now]);
    await tap("Sind da");
    expect(seen()).toContain("Jemand anderes war schneller.");
    expect(label(row())).toContain("Storniert");
  });

  it("a table that is not free yet leads to the free ones, and the guests sit down there", async () => {
    server.data[`${FREE}?reservation=${ID}&seat=1`] = () => free("t3", "t4");
    server.data[SEAT] = () => refusal(409, "Vergeben", { reason: "taken", tableIds: ["t2"], free: free("t3", "t4") });
    await tap("Sind da");
    expect(label(panel())).toContain("An welchen Tisch?");
    expect(label(panel())).toContain("Tisch T2 ist gerade nicht frei.");
    server.data[SEAT] = () => seated({ tables: [{ id: "t3", name: "T3", room: "Gastraum" }] });
    await tap("Hier sitzen sie");
    expect(sent(SEAT).at(-1)).toEqual({ revision: 1, tableIds: ["t3"] });
    expect(seen()).toContain("Anna Muster: am Tisch T3");
  });

  it("the guests before them have left: one tap frees the table, theirs stays open", async () => {
    const LAST = "a".repeat(32);
    const blockedBy = { id: LAST, said: "Tisch T2 ist noch besetzt (Weber, geplant bis 19:00)" };
    const weber = seated({ id: LAST, name: "Weber", phase: "over", said: "Länger als geplant (19:00)" });
    server.data[DAY] = () => dayOf([weber, reservation({ blockedBy })]);
    await poll();
    await pass(800);
    await openRow();
    server.data[`${ENTRY}/${LAST}/free`] = () => ({ ...weber, phase: "gone", revision: 3, steps: ["resume"] });
    server.data[DAY] = () => dayOf([reservation()]);
    await tap("Die sind schon weg");
    expect(sent(`${ENTRY}/${LAST}/free`)).toEqual([{ revision: 2 }]);
    expect(label(panel())).toContain("Anna Muster");
    expect(seen()).toContain("Tisch T2 ist wieder frei (Weber)");
  });

  it("the opened one is gone from the day: its column closes", async () => {
    await openRow();
    server.data[DAY] = () => dayOf([]);
    await poll();
    expect(seen()).not.toContain("0123 456");
    expect(seen()).toContain("Noch keine Reservierung");
  });

  it("reads again every 20 s, keeps the day during an outage and says so", async () => {
    server.data[DAY] = () => refusal(503, "Shopware ist gerade nicht erreichbar");
    await poll();
    // ofetch tries a read twice
    await pass(1_000);
    expect(seen()).toContain("Keine Verbindung.");
    expect(seen()).toContain("Anna Muster");
    server.data[DAY] = () => dayOf([seated()]);
    await poll();
    expect(seen()).not.toContain("Keine Verbindung.");
  });

  it("takes the guests from the screen when this person may not see them any more", async () => {
    server.data[DAY] = () => refusal(403, "Dafür fehlt dieser Anmeldung die Berechtigung");
    await poll();
    expect(seen()).not.toContain("Anna Muster");
    expect(seen()).toContain("fehlt dieser Anmeldung die Berechtigung");
  });

  it("switched off meanwhile: no guests, and the management finds the switch", async () => {
    server.data[DAY] = () => refusal(409, "Reservierungen sind ausgeschaltet.", { reason: "off" });
    await poll();
    expect(seen()).not.toContain("Anna Muster");
    expect(button("Reservierungen einrichten").getAttribute("href")).toBe("/reservierungen/einstellungen");
  });

  it("goes to the next day; a late answer for the day before is dropped", async () => {
    const release = hold(DAY);
    await poll();
    server.data[`${DAY}?day=2027-01-03`] = () =>
      dayOf([], { day: "2027-01-03", label: "Sonntag, 3. Januar", isToday: false, now: null });
    buttons()
      .find((b) => b.textContent.includes("Ein Tag weiter"))!
      .click();
    await settle();
    await vi.waitFor(() => expect(seen()).toContain("Sonntag, 3. Januar"));
    await release();
    expect(seen()).toContain("Noch keine Reservierung");
    expect(seen()).not.toContain("Anna Muster");
  });
});

describe("on a phone", () => {
  beforeEach(() => setWidth(false));
  const VOGEL = "b".repeat(32);
  const vogel = () => seated({ id: VOGEL, name: "Vogel", tables: [{ id: "t3", name: "T3", room: "Gastraum" }] });
  beforeEach(async () => {
    server.data[DAY] = () => dayOf([reservation(), vogel()]);
    await open(Tag);
  });

  it("the guests have their next step in the list, and there is no plan", async () => {
    expect(document.querySelector("[aria-label='Zeitplan der Tische']")).toBeNull();
    expect([...row().querySelectorAll("button")].map(label).at(-1)).toBe("Sind da");
    server.data[`${ENTRY}/${VOGEL}/free`] = () => ({ ...vogel(), revision: 3, phase: "gone", steps: ["resume"] });
    await tap("Sind weg");
    expect(sent(`${ENTRY}/${VOGEL}/free`)).toEqual([{ revision: 2 }]);
    expect(button("Rückgängig")).toBeTruthy();
  });

  it("the tables are one tap away, and one of them leads to its guests", async () => {
    await press(buttons().find((b) => label(b).startsWith("Tische")));
    expect(seen()).toContain("reserviert seit 19:00");
    await press(document.querySelector("[data-open=t2]"));
    expect(label(panel())).toContain("Für 2–4 Personen");
    await press(panel().querySelector(`[data-open="${ID}"]`));
    expect(label(panel())).toContain("0123 456");
  });

  it("the browser's way back closes what is open", async () => {
    await openRow();
    expect(panel()).toBeTruthy();
    await pass(100);
    vi.useRealTimers();
    await vi.waitFor(() => expect(useRouter().currentRoute.value.query.zeige).toBe("detail"));
    useRouter().back();
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(useRouter().currentRoute.value.path).toBe("/reservierungen");
  });
});

describe("guests at the door", () => {
  const found = (...tables: { id: string; until?: string | null; said: string }[]): WalkInTables => ({
    suggested: tables.slice(0, 1).map((t) => t.id),
    tables: tables.map(({ id, until = null, said }) => ({ ...free(id).tables[0]!, until, said })),
  });
  const guests = (tables = ["t2"]) =>
    seated({ name: "", people: 2, tables: tables.map((id) => ({ id, name: id.toUpperCase(), room: "Gastraum" })) });
  beforeEach(async () => {
    server.data[DAY] = () => dayOf([]);
    server.data[`${WALK}?people=2`] = () =>
      found(
        { id: "t2", said: "frei bis Ladenschluss" },
        { id: "t3", said: "frei bis 21:30" },
        { id: "t4", said: "nur 50 Min., dann reserviert", until: "2027-01-02T19:00:00.000Z" },
      );
    await open(Tag);
    await tap("Gäste jetzt setzen");
    await tap("2");
  });

  it("two taps after the number of people; taken back they are gone from the book", async () => {
    server.data[WALK] = () => guests();
    await press(buttons().find((b) => label(b).startsWith("An Tisch T2 setzen")));
    expect(sent(WALK)).toEqual([{ attemptId: expect.any(String), people: 2, tableIds: ["t2"] }]);
    expect(seen()).toContain("2 Personen an Tisch T2 gesetzt, bis etwa 21:00 Uhr");
    server.data[`${ENTRY}/${ID}/no-show`] = () => reservation({ revision: 3, name: "" });
    server.data[`${ENTRY}/${ID}/cancel`] = () => reservation({ revision: 4, name: "", phase: "cancelled", steps: [] });
    await tap("Rückgängig");
    expect(sent(`${ENTRY}/${ID}/no-show`)).toEqual([{ revision: 2 }]);
    expect(sent(`${ENTRY}/${ID}/cancel`)).toEqual([{ revision: 3 }]);
    expect(seen()).toContain("Zurückgenommen");
  });

  it("a table that is reserved soon is offered last, for the time until then", async () => {
    expect(label(panel())).toMatch(/An Tisch T2 setzen.*Auch frei.*Tisch T3.*Nur kurz frei.*Tisch T4/);
    server.data[WALK] = () => guests(["t4"]);
    await press(buttons().find((b) => label(b).startsWith("Tisch T4")));
    expect(sent(WALK)).toMatchObject([{ tableIds: ["t4"], until: "2027-01-02T19:00:00.000Z" }]);
  });

  it("without an answer the same table again is the same attempt, another table is another", async () => {
    server.data[WALK] = () => refusal(504, "Shopware ist gerade nicht erreichbar");
    const first = () => buttons().find((b) => label(b).startsWith("An Tisch T2 setzen"));
    await press(first());
    expect(seen()).toContain("Vielleicht sitzen sie schon an Tisch T2.");
    await press(first());
    await press(buttons().find((b) => label(b).startsWith("Tisch T3")));
    const ids = (sent(WALK) as Entry[]).map((e) => e.attemptId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("the table was given away: says so and reads the free ones again", async () => {
    server.data[WALK] = () =>
      refusal(409, "Dieser Tisch ist inzwischen vergeben.", { reason: "taken", free: free("t3") });
    server.data[`${WALK}?people=2`] = () => found({ id: "t3", said: "frei bis 21:30" });
    await press(buttons().find((b) => label(b).startsWith("An Tisch T2 setzen")));
    expect(seen()).toContain("Dieser Tisch ist inzwischen vergeben.");
    expect(label(panel())).toContain("An Tisch T3 setzen");
  });

  it("nothing is free: an entry for later, with the number of people", async () => {
    server.data[`${WALK}?people=8`] = () => found();
    server.data["/api/reservations/times?people=8"] = () => timesOf(TODAY, [21]);
    await tap("8");
    expect(seen()).toContain("Gerade ist kein Tisch frei für 8 Personen");
    await tap("Für später reservieren");
    expect(button("8").getAttribute("aria-pressed")).toBe("true");
    expect(seen()).toContain("Neue Reservierung");
  });
});

describe("a new reservation", () => {
  const query = (people: number, time = 18) => `${FREE}?people=${people}&startsAt=2027-01-02T${time}%3A00%3A00.000Z`;
  const times = (people: number, more = "") => `/api/reservations/times?${more}people=${people}`;

  beforeEach(async () => {
    server.data[DAY] = () => dayOf([]);
    server.data["/api/reservations/times"] = () => timesOf(TODAY, [19, 20, 21]);
    for (const people of [2, 3, 4, 5, 8]) server.data[times(people)] = () => timesOf(TODAY, [19, 20, 21], [20]);
    server.data[query(4)] = () => free("t2", "t3");
    await open(Tag);
    await tap("Reservierung");
    await tap("4");
    await tap("19:00");
    await type("Name", "Anna Muster");
    await type("Telefon", "0123 456");
  });

  it("takes the suggested table unless another one is tapped, and says what was entered", async () => {
    expect(answer()).toBe("Tisch T2 ist frei");
    await tap("Anderer Tisch");
    await tap("T3für 2–4");
    expect(answer()).toBe("Tisch T3 ist frei");
    server.data[ENTRY] = () => ({ reservation: reservation({ dayLabel: "Samstag, 2. Januar" }), asSent: true });
    await tap("Eintragen");
    expect(entries()[0]).toMatchObject({ people: 4, name: "Anna Muster", phone: "0123 456", tableIds: ["t3"] });
    expect(document.activeElement?.textContent.trim()).toBe(
      "Eingetragen: Anna Muster, 4 Personen, Samstag, 2. Januar, 19:00 Uhr, Tisch T2",
    );
  });

  it("two taps on Eintragen are one entry", async () => {
    server.data[ENTRY] = () => ({ reservation: reservation(), asSent: true });
    const release = hold(ENTRY);
    await tap("Eintragen");
    await tap("Speichert…");
    expect(entries()).toHaveLength(1);
    await release();
  });

  it("a full time says so, and the nearest free ones are one tap away", async () => {
    server.data[query(4, 19)] = () => free();
    server.data[query(4, 20)] = () => free("t2");
    await tap("20:00");
    expect(named("20:00 Uhr, voll").getAttribute("aria-pressed")).toBe("true");
    expect(answer()).toBe("20:00 Uhr ist voll für 4 Personen");
    await tap("Eintragen");
    expect(entries()).toEqual([]);
    expect(seen()).toContain("Zu dieser Zeit ist kein Tisch frei. Bitte eine andere Zeit wählen.");
    expect(button("19:00 Uhr")).toBeTruthy();
    await tap("21:00 Uhr");
    expect(answer()).toBe("Tisch T2 ist frei");
  });

  describe("no table for this number is free, but the staff may squeeze them in", () => {
    const offered = () => [...document.querySelectorAll("[role=group][aria-busy] .grid button")].map(label);

    it("larger ones one by one, the smallest first", async () => {
      server.data[query(2)] = () => ({
        suggested: [],
        until: "21:00",
        tables: [table("t8", 5, 10), table("t7", 5, 6)],
      });
      await tap("2");
      expect(answer()).toBe("19:00 Uhr ist voll für 2 Personen");
      await tap("Tisch selbst wählen");
      expect(offered()).toEqual(["T7für 5–6", "T8für 5–10"]);
      await tap("Eintragen");
      expect(entries()).toEqual([]);
      await tap("T7für 5–6");
      server.data[ENTRY] = () => ({ reservation: reservation(), asSent: true });
      await tap("Eintragen");
      expect(entries()).toMatchObject([{ people: 2, tableIds: ["t7"] }]);
    });

    it("smaller ones together", async () => {
      server.data[query(8)] = () => ({ suggested: [], until: "21:30", tables: [table("t2", 2, 4), table("t3", 2, 4)] });
      await tap("8");
      await tap("Tisch selbst wählen");
      await tap("T2für 2–4");
      expect(answer()).toBe("4 von 8 Plätzen");
      await tap("T3für 2–4");
      await tap("Fertig");
      expect(answer()).toBe("Tische T2 + T3 sind frei");
    });

    it("too few seats are said before it is stored", async () => {
      server.data[query(8)] = () => ({ suggested: [], until: "21:30", tables: [table("t2", 2, 4)] });
      await tap("8");
      await tap("Tisch selbst wählen");
      await tap("T2für 2–4");
      await tap("Fertig");
      expect(label(panel())).toContain("Nur 4 Plätze für 8 Personen.");
    });
  });

  it("several tables that the plugin suggests together are taken as they are", async () => {
    const tables = [table("t2", 2, 4), table("t3", 2, 4)];
    server.data[query(8)] = () => ({ suggested: ["t2", "t3"], until: "21:30", tables });
    await tap("8");
    expect(answer()).toBe("Tische T2 + T3 sind frei");
    server.data[ENTRY] = () => ({ reservation: reservation(), asSent: true });
    await tap("Eintragen");
    expect(entries()).toMatchObject([{ tableIds: ["t2", "t3"] }]);
  });

  it("a table that was given away meanwhile keeps everything typed and shows the free ones", async () => {
    server.data[ENTRY] = () => refusal(409, "Vergeben.", { reason: "taken", tableIds: ["t2"], free: free("t3") });
    await tap("Eintragen");
    expect(document.activeElement?.textContent).toContain("Vergeben.");
    expect(field("Name").value).toBe("Anna Muster");
    expect(field("Telefon").value).toBe("0123 456");
    expect(answer()).toBe("Tisch T3 ist frei");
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
    const forChange = `${FREE}?reservation=${ID}&change=1&people=5`;
    async function again(tables: FreeTables, stored: Partial<Reservation> = {}) {
      server.data[ENTRY] = () => refusal(504, "Shopware ist gerade nicht erreichbar");
      await tap("Eintragen");
      server.data[query(5)] = () => free("t5");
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
      expect(seen()).toContain("Vergeben.");
      expect(seen()).toContain("Der erste Versuch war schon gespeichert");
      expect(answer()).toBe("Tisch T6 ist frei");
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
    server.data[query(4, 20)] = () => refusal(403, "nein");
    await tap("21:00");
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
    expect(answer()).toBe("Tisch T2 ist frei");
  });

  describe("on another day", () => {
    const OTHER = "2027-01-09";
    const path = `/api/reservations/times?day=${OTHER}&people=4`;
    const freeOn9 = `${FREE}?people=4&startsAt=2027-01-09T18%3A00%3A00.000Z`;
    const chosen = () => button("19:00").getAttribute("aria-pressed");
    beforeEach(() => {
      server.data[path] = () => timesOf(OTHER, [19, 20]);
      server.data[`${DAY}?day=${OTHER}`] = () =>
        dayOf([], { day: OTHER, label: "Samstag, 9. Januar", isToday: false, now: null });
      server.data[freeOn9] = () => free("t7");
      server.data[ENTRY] = () => ({ reservation: reservation({ dayLabel: "Samstag, 9. Januar" }), asSent: true });
    });

    it("no time and no table of the day before while the times are read; then the same time of day", async () => {
      const release = hold(path);
      await otherDay(OTHER);
      expect(() => button("19:00")).toThrow();
      expect(answer()).toBe("");
      await release();
      expect(chosen()).toBe("true");
      expect(answer()).toBe("Tisch T7 ist frei");
      // the plan beside it shows that day
      expect(document.querySelector("h1")!.textContent).toContain("Samstag, 9. Januar");
    });

    it("a tap on Eintragen meanwhile waits and enters it on the day that is shown", async () => {
      const release = hold(path);
      await otherDay(OTHER);
      await tap("Eintragen");
      expect(entries()).toEqual([]);
      await release();
      expect(entries()).toMatchObject([{ startsAt: "2027-01-09T18:00:00.000Z", tableIds: ["t7"] }]);
    });

    it("times that cannot be read: nothing is sent, it says so, and a new try goes on", async () => {
      server.data[path] = () => refusal(403, "Nicht erreichbar.");
      await otherDay(OTHER);
      expect(seen()).toContain("Die Uhrzeiten konnten nicht geladen werden. Nicht erreichbar.");
      await tap("Eintragen");
      expect(entries()).toEqual([]);
      server.data[path] = () => timesOf(OTHER, [19]);
      await tap("Erneut versuchen");
      expect(chosen()).toBe("true");
      await tap("Eintragen");
      expect(entries()).toMatchObject([{ startsAt: "2027-01-09T18:00:00.000Z" }]);
    });

    it("a day without that time asks for one, and the time is still wanted on the next day", async () => {
      server.data[path] = () => timesOf(OTHER, [20]);
      await otherDay(OTHER);
      expect(button("20:00").getAttribute("aria-pressed")).toBe("false");
      await tap("Eintragen");
      expect(entries()).toEqual([]);
      expect(seen()).toContain("Bitte eine Uhrzeit wählen.");
      server.data[`${DAY}?day=${TODAY}`] = () => dayOf([]);
      server.data[times(4, "day=2027-01-02&")] = () => timesOf(TODAY, [19, 20]);
      await press(named("Heute 2., Samstag, 2. Januar"));
      expect(chosen()).toBe("true");
    });
  });

  it("more than 11 people are typed, and only one place shows the number", async () => {
    await tap("12+");
    const more = named("Anzahl der Personen") as HTMLInputElement;
    expect(document.activeElement).toBe(more);
    more.value = "5";
    more.dispatchEvent(new Event("input", { bubbles: true }));
    more.dispatchEvent(new Event("blur"));
    await settle();
    expect(button("5").getAttribute("aria-pressed")).toBe("true");
    expect(named("Anzahl der Personen")).toBeUndefined();
  });

  it("names what is missing and puts the focus there", async () => {
    await type("Name", " ");
    await tap("Eintragen");
    expect(entries()).toEqual([]);
    expect(document.activeElement).toBe(field("Name"));
    expect(seen()).toContain("Bitte einen Namen eintragen.");
  });

  it("closing asks before it throws away what was typed", async () => {
    await close();
    expect(seen()).toContain("Eintrag verwerfen?");
    await tap("Weiter eintragen");
    expect(field("Name").value).toBe("Anna Muster");
    await close();
    await tap("Verwerfen");
    expect(seen()).not.toContain("Neue Reservierung");
    expect(entries()).toEqual([]);
  });

  it("keeps the browser from remembering guests", () => {
    for (const name of ["Name", "Telefon", "Notiz"]) expect(field(name).autocomplete).toBe("off");
  });
});

describe("Ändern", () => {
  const CHANGE = `${ENTRY}/${ID}/change`;
  const TIMES = (people = 4, day = TODAY) =>
    `/api/reservations/times?day=${day}&people=${people}&reservation=${ID}&own=2027-01-02T18%3A00%3A00.000Z`;
  const query = (more = "") => `${FREE}?reservation=${ID}&change=1${more}`;
  const large: FreeTables = {
    suggested: ["t6"],
    until: "21:00",
    tables: [table("t6", 2, 6, true), table("t2", 2, 4)],
  };
  async function openForm(change: Partial<Reservation> = {}) {
    server.data[DAY] = () => dayOf([reservation(change)]);
    await open(Tag);
    await openRow();
    await tap("Ändern");
  }
  const SAVE = "Änderung speichern";
  beforeEach(() => {
    for (const people of [4, 5, 6]) server.data[TIMES(people)] = () => timesOf(TODAY, [19, 20]);
    server.data[query()] = () => free("t3", "t2");
    server.data[CHANGE] = () => reservation({ revision: 2 });
  });

  it("is not there when the plugin does not name it", async () => {
    server.data[DAY] = () => dayOf([reservation({ steps: ["seat", "cancel"] })]);
    await open(Tag);
    await openRow();
    expect(seen()).not.toContain("Ändern");
  });

  it("has what is stored, and sends only what was changed", async () => {
    await openForm({ note: "Fenster" });
    expect([field("Name").value, field("Telefon").value, field("Notiz").value]).toEqual([
      "Anna Muster",
      "0123 456",
      "Fenster",
    ]);
    expect(answer()).toBe("Bleibt: Tisch T2");
    expect(button(SAVE).getAttribute("aria-disabled")).toBe("true");
    await tap(SAVE);
    expect(sent(CHANGE)).toEqual([]);
    await type("Telefon", "0999");
    await type("Notiz", "");
    await tap(SAVE);
    expect(sent(CHANGE)).toEqual([{ revision: 1, phone: "0999", note: null }]);
    expect(seen()).toContain("Geändert: Anna Muster, 4 Personen, Samstag, 2. Januar, 19:00 Uhr, Tisch T2");
  });

  it("the times stand in their order, with the present one among them", async () => {
    server.data[TIMES()] = () => timesOf(TODAY, [12, 18, 20]);
    await openForm();
    const shown = [...document.querySelectorAll("[data-times] .grid button")];
    expect(shown.map(label)).toEqual(["12:00", "18:00", "19:00", "20:00"]);
    expect(shown[2]!.getAttribute("aria-pressed")).toBe("true");
  });

  it("more people than the table has seats: the suggestion, unless the staff keeps the table on purpose", async () => {
    server.data[query("&people=6")] = () => large;
    await openForm();
    await tap("6");
    expect(answer()).toBe("Tisch T6 ist frei");
    await tap("Anderer Tisch");
    await tap("Trotzdem an Tisch T2 lassen");
    expect(label(panel())).toContain("Nur 4 Plätze für 6 Personen.");
    await tap(SAVE);
    expect(sent(CHANGE)).toEqual([{ revision: 1, people: 6, tableIds: ["t2"] }]);
  });

  it("more people at a table that is large enough: the table is not named", async () => {
    server.data[query("&people=5")] = () => ({
      ...large,
      tables: large.tables.map((t) => ({ ...t, maxPeople: 6, fits: true })),
    });
    await openForm();
    await tap("5");
    await tap(SAVE);
    expect(sent(CHANGE)).toEqual([{ revision: 1, people: 5 }]);
  });

  it("a new name never moves guests whose table is promised to others by now", async () => {
    server.data[query()] = () => free("t3");
    await openForm({ phase: "over", steps: ["free", "change"] });
    expect(document.querySelector("[data-times]")).toBeNull();
    await type("Name", "Anna Beispiel");
    await tap(SAVE);
    expect(sent(CHANGE)).toEqual([{ revision: 1, name: "Anna Beispiel" }]);
  });

  it("guests without a name can get a phone number and stay without one", async () => {
    await openForm({ phase: "seated", name: "", steps: ["free", "change"] });
    await type("Telefon", "0999");
    await tap(SAVE);
    expect(sent(CHANGE)).toEqual([{ revision: 1, phone: "0999" }]);
  });

  it("another table for guests who are there: one tap and save", async () => {
    await openForm({ phase: "seated", steps: ["free", "change"] });
    await tap("T3für 2–4");
    await tap(SAVE);
    expect(sent(CHANGE)).toEqual([{ revision: 1, tableIds: ["t3"] }]);
  });

  it("on another day it waits for its times and keeps the time of day", async () => {
    const path = TIMES(4, "2027-01-09");
    server.data[path] = () => timesOf("2027-01-09", [19]);
    server.data[query("&startsAt=2027-01-09T18%3A00%3A00.000Z")] = () => free("t2");
    server.data[`${DAY}?day=2027-01-09`] = () => dayOf([], { day: "2027-01-09", isToday: false });
    await openForm();
    const release = hold(path);
    await otherDay("2027-01-09");
    expect(answer()).toBe("");
    await tap(SAVE);
    expect(sent(CHANGE)).toEqual([]);
    await release();
    expect(sent(CHANGE)).toEqual([{ revision: 1, startsAt: "2027-01-09T18:00:00.000Z" }]);
  });

  it("times that cannot be read: another day is not saved, a new phone number is", async () => {
    server.data[TIMES(4, "2027-01-09")] = () => refusal(403, "Nicht erreichbar.");
    server.data[`${DAY}?day=2027-01-09`] = () => dayOf([], { day: "2027-01-09", isToday: false });
    server.data[`${DAY}?day=${TODAY}`] = () => dayOf([reservation()]);
    server.data[TIMES()] = () => refusal(403, "Nicht erreichbar.");
    await openForm();
    await otherDay("2027-01-09");
    await tap(SAVE);
    expect(sent(CHANGE)).toEqual([]);
    expect(button("Erneut versuchen")).toBeTruthy();
    await otherDay(TODAY);
    await type("Telefon", "0999");
    await tap(SAVE);
    expect(sent(CHANGE)).toEqual([{ revision: 1, phone: "0999" }]);
  });

  it("refused for the table: everything stays, the free ones are shown", async () => {
    await openForm();
    await type("Name", "Anna Beispiel");
    await tap("Anderer Tisch");
    await tap("T3für 2–4");
    server.data[CHANGE] = () => refusal(409, "Vergeben.", { reason: "taken", free: free("t4", "t2") });
    await tap(SAVE);
    expect(seen()).toContain("Vergeben.");
    expect(field("Name").value).toBe("Anna Beispiel");
    expect(answer()).toBe("Bleibt: Tisch T2");
  });

  it("somebody has changed it meanwhile: closes, and the page says why", async () => {
    await openForm();
    await type("Telefon", "0999");
    const now = reservation({ revision: 2, people: 6 });
    server.data[CHANGE] = () => refusal(409, "Jemand anderes war schneller.", { reason: "changed", reservation: now });
    server.data[DAY] = () => dayOf([now]);
    await tap(SAVE);
    expect(seen()).toContain("Jemand anderes war schneller.");
    expect(() => button(SAVE)).toThrow();
    expect(label(row())).toContain("6 Pers.");
  });

  it("without an answer and the change undone it says where to look", async () => {
    await openForm();
    await type("Telefon", "0999");
    server.data[CHANGE] = () => refusal(504, "Shopware ist gerade nicht erreichbar");
    await tap(SAVE);
    await type("Telefon", "0123 456");
    expect(button(SAVE).getAttribute("aria-disabled")).toBe("false");
    await tap(SAVE);
    expect(sent(CHANGE)).toHaveLength(1);
    expect(seen()).toContain("Der erste Versuch ist vielleicht gespeichert.");
  });

  it("without an answer the same tap sends the same again", async () => {
    await openForm();
    await type("Telefon", "0999");
    server.data[CHANGE] = () => refusal(504, "Shopware ist gerade nicht erreichbar");
    await tap(SAVE);
    expect(seen()).toContain("Vielleicht ist es trotzdem gespeichert");
    server.data[CHANGE] = () => reservation({ revision: 2, phone: "0999" });
    await tap(SAVE);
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
    await tap("Tisch T12–4 Pers.");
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
