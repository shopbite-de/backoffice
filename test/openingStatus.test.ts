import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { orderingCard } from "../app/utils/orderingCard";
import type { ShopSettings } from "../shared/types/backoffice";

/*
 * What the ordering card of "Heute" says, from Shopware's answers through the settings route to the words: the tables
 * in server/utils/openingStatus.ts and app/utils/orderingCard.ts, every state of the clock crossed with every pause.
 */
const FRIDAY = 5;
const SATURDAY = 6;
const SUNDAY = 7;
// closed Monday to Thursday; the late service of Saturday ends on Sunday at 01:30
const HOURS = [
  { dayOfWeek: FRIDAY, openingTime: "17:30", closingTime: "22:00" },
  { dayOfWeek: FRIDAY, openingTime: "11:30", closingTime: "14:00" },
  { dayOfWeek: SATURDAY, openingTime: "17:30", closingTime: "01:30" },
  { dayOfWeek: SUNDAY, openingTime: "17:00", closingTime: "21:00" },
];
type Row = { start: string; end: string };
type Failure = "hours" | "holidays" | "late" | "a page" | "no rows" | 401 | 403 | null;

let channel = { id: "c".repeat(32), timeZone: "Europe/Berlin" };
let hours = HOURS;
let holidays: Row[] = [];
let failure: Failure = null;
let plugin: Record<string, unknown> = {};
const failed = (statusCode: number) => Object.assign(new Error(`Shopware ${statusCode}`), { statusCode });

vi.useFakeTimers();
afterAll(() => void vi.useRealTimers());
vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
vi.stubGlobal("createError", (input: { statusCode: number }) => failed(input.statusCode));
vi.stubGlobal("isError", () => true);
vi.stubGlobal("toH3Error", (error: unknown) => error);
vi.stubGlobal("inTime", (ms: number, work: (signal: AbortSignal) => Promise<unknown>) =>
  Promise.race([
    work(new AbortController().signal),
    new Promise((_, reject) => setTimeout(() => reject(failed(504)), ms)),
  ]),
);
vi.stubGlobal("toShopSettings", (await import("../server/utils/settings")).toShopSettings);
vi.stubGlobal("currentSalesChannel", async () => channel);
vi.stubGlobal("adminApi", async (_event: unknown, path: string) => {
  if (path === `/_action/shopbite/settings/${channel.id}`) return plugin;
  const isHoliday = path === `/_proxy/store-api/${channel.id}/shopbite/holiday`;
  if (!isHoliday) expect(path).toBe(`/_proxy/store-api/${channel.id}/shopbite/business-hour`);
  if (typeof failure === "number") throw failed(failure);
  if (failure === (isHoliday ? "holidays" : "hours")) throw failed(503);
  if (failure === "late" && isHoliday) return new Promise(() => {});
  if (failure === "a page" && isHoliday) return "<html></html>";
  if (failure === "no rows" && !isHoliday) return { businessHours: [null] };
  return isHoliday ? { holidays } : { businessHours: hours };
});

const get = (await import("../server/api/settings/index.get")).default as (event: never) => Promise<ShopSettings>;
const settingsAt = async (time: string) => {
  vi.setSystemTime(new Date(time));
  const answer = get({} as never);
  answer.catch(() => {});
  await vi.advanceTimersByTimeAsync(10_000);
  return answer;
};
const cardAt = async (time: string) => {
  const settings = await settingsAt(time);
  return orderingCard(settings, settings.opening);
};
/** Whole days, as the backoffice and the Administration store them. */
const closedFor = (start: string, end = start) => [
  { start: `${start}T12:00:00.000+00:00`, end: `${end}T12:00:00.000+00:00` },
];
const method = (id: string, leadTimeMinutes: number) => ({ id, name: id, fulfillment: "delivery", leadTimeMinutes });

beforeEach(() => {
  channel = { id: "c".repeat(32), timeZone: "Europe/Berlin" };
  hours = HOURS;
  holidays = [];
  failure = null;
  plugin = {
    orderingOpen: true,
    orderingPausedUntil: null,
    shippingMethods: [method("Lieferung", 30), method("Abholung", 15)],
  };
});

// 2026-11-16 is a Monday, so the 20th a Friday, the 21st a Saturday and the 22nd a Sunday
const NO_ORDERS = "Gäste sehen die Karte, können aber nicht bestellen.";
const LATER = "Gäste können schon für später bestellen.";
const HOLIDAY = "Heute geschlossen (Feiertag oder Urlaub), öffnet";
interface Case {
  time: string;
  holidays?: Row[];
  title: string;
  hint: string;
  /** "Bis heute Abend pausieren" has a service to wait for */
  evening: boolean;
}
const STATES: Record<string, Case> = {
  open: {
    time: "2026-11-20T19:00:00+01:00",
    title: "Shop ist offen",
    hint: "Gäste können online bestellen.",
    evening: true,
  },
  "open in the lunch service, too late for it, but not for the evening": {
    time: "2026-11-20T13:55:00+01:00",
    title: "Shop ist offen",
    hint: "Gäste können online bestellen.",
    evening: true,
  },
  "open, too late for an order": {
    time: "2026-11-20T21:46:00+01:00",
    title: "Shop ist offen",
    hint: "Kurz vor Schluss: Gäste können für heute nicht mehr bestellen.",
    evening: true,
  },
  "after midnight in a late service": {
    time: "2026-11-22T00:30:00+01:00",
    title: "Shop ist offen",
    hint: "Gäste können online bestellen.",
    evening: true,
  },
  "after midnight, yesterday was a holiday": {
    time: "2026-11-22T00:30:00+01:00",
    holidays: closedFor("2026-11-21"),
    title: "Geschlossen, öffnet 17:00 Uhr",
    hint: LATER,
    evening: true,
  },
  "after midnight in a late service, today is a holiday": {
    time: "2026-11-22T00:30:00+01:00",
    holidays: closedFor("2026-11-22"),
    title: `${HOLIDAY} Freitag, 27.11. um 11:30 Uhr`,
    hint: NO_ORDERS,
    evening: false,
  },
  "a holiday": {
    time: "2026-11-20T19:00:00+01:00",
    holidays: closedFor("2026-11-20"),
    title: `${HOLIDAY} morgen um 17:30 Uhr`,
    hint: NO_ORDERS,
    evening: false,
  },
  "the first day of a holiday of several days": {
    time: "2026-11-20T10:00:00+01:00",
    holidays: closedFor("2026-11-20", "2026-11-21"),
    title: `${HOLIDAY} Sonntag, 22.11. um 17:00 Uhr`,
    hint: NO_ORDERS,
    evening: false,
  },
  "a day in the middle of one that ends far away": {
    time: "2026-11-21T19:00:00+01:00",
    holidays: closedFor("2026-11-20", "2027-03-01"),
    title: "Heute geschlossen (Feiertag oder Urlaub)",
    hint: NO_ORDERS,
    evening: false,
  },
  "a closing day": {
    time: "2026-11-18T19:00:00+01:00",
    title: "Heute geschlossen (Ruhetag), öffnet Freitag, 20.11. um 11:30 Uhr",
    hint: NO_ORDERS,
    evening: false,
  },
  "a closing day before a holiday": {
    time: "2026-11-19T19:00:00+01:00",
    holidays: closedFor("2026-11-20"),
    title: "Heute geschlossen (Ruhetag), öffnet Samstag, 21.11. um 17:30 Uhr",
    hint: NO_ORDERS,
    evening: false,
  },
  "before opening": {
    time: "2026-11-20T09:00:00+01:00",
    title: "Geschlossen, öffnet 11:30 Uhr",
    hint: LATER,
    evening: true,
  },
  "between two services": {
    time: "2026-11-20T15:00:00+01:00",
    title: "Geschlossen, öffnet 17:30 Uhr",
    hint: LATER,
    evening: true,
  },
  "after closing": {
    time: "2026-11-20T22:30:00+01:00",
    title: "Geschlossen, öffnet morgen um 17:30 Uhr",
    hint: NO_ORDERS,
    evening: false,
  },
};

describe.each(Object.entries(STATES))("%s", (_name, state) => {
  beforeEach(() => (holidays = state.holidays ?? []));

  it("not paused", async () => {
    const settings = await settingsAt(state.time);
    expect(orderingCard(settings, settings.opening)).toEqual({ title: state.title, hint: state.hint });
    expect(settings.canPauseUntilTonight).toBe(state.evening);
  });

  it("paused until somebody lifts it", async () => {
    plugin.orderingOpen = false;
    expect(await cardAt(state.time)).toEqual({
      title: "Shop pausiert",
      hint: state.title === "Shop ist offen" ? NO_ORDERS : `${NO_ORDERS} Auch ohne Pause: ${state.title}.`,
    });
  });

  it("paused until a time: opens by itself only if the shop is open then", async () => {
    const until = Date.parse(state.time) + 60_000;
    Object.assign(plugin, { orderingOpen: false, orderingPausedUntil: new Date(until).toISOString() });
    const { title, hint } = await cardAt(state.time);
    expect(title).toMatch(/^Shop pausiert bis \d\d:\d\d$/);
    const next = state.title.split(", öffnet ")[1];
    expect(hint).toBe(
      state.title === "Shop ist offen"
        ? `${NO_ORDERS} Danach öffnet der Shop von selbst.`
        : `${NO_ORDERS} Danach gelten wieder die Öffnungszeiten.${next ? ` Nächste Öffnung: ${next}.` : ""}`,
    );
  });

  it.each<Failure>(["hours", "holidays", "late", "a page", "no rows", 403])(
    "never open when a read fails: %s",
    async (what) => {
      failure = what;
      const settings = await settingsAt(state.time);
      expect(settings.opening).toBeNull();
      expect(orderingCard(settings, settings.opening).title).toBe("Öffnungszeiten nicht bekannt");
      // the role may not read them (403): no end can be computed; else it may work by the time somebody taps
      expect(settings.canPauseUntilTonight).toBe(what !== 403);
      Object.assign(plugin, { orderingOpen: false, orderingPausedUntil: state.time });
      expect((await cardAt(state.time)).hint).toBe(`${NO_ORDERS} Danach gelten wieder die Öffnungszeiten.`);
    },
  );
});

it("a pause until the last closing says when the shop opens next, not that it does then", async () => {
  Object.assign(plugin, { orderingOpen: false, orderingPausedUntil: "2026-11-20T22:00:00+01:00" });
  expect(await cardAt("2026-11-20T19:00:00+01:00")).toEqual({
    title: "Shop pausiert bis 22:00",
    hint: `${NO_ORDERS} Danach gelten wieder die Öffnungszeiten. Nächste Öffnung: morgen um 17:30 Uhr.`,
  });
});

it("says 401 when the login is over", async () => {
  failure = 401;
  await expect(settingsAt(STATES.open!.time)).rejects.toMatchObject({ statusCode: 401 });
});

it.each([
  ["the opening", "2026-11-20T17:29:30+01:00", 30],
  ["the end of the closing minute", "2026-11-20T22:00:20+01:00", 40],
  ["the last order", "2026-11-20T21:44:00+01:00", 120],
  ["midnight", "2026-11-18T23:59:00+01:00", 60],
  ["ten minutes, for what is edited meanwhile", "2026-11-20T19:00:00+01:00", 600],
])("counts until %s", async (_name, time, seconds) => {
  expect((await settingsAt(time)).opening!.validForSeconds).toBe(seconds);
});

it("changes the text exactly there", async () => {
  const title = async (time: string) => (await cardAt(`2026-11-${time}+01:00`)).title;
  expect(await title("20T17:29:59")).toBe("Geschlossen, öffnet 17:30 Uhr");
  expect(await title("20T17:30:00")).toBe("Shop ist offen");
  expect(await title("20T22:00:59")).toBe("Shop ist offen");
  expect(await title("20T22:01:00")).toBe("Geschlossen, öffnet morgen um 17:30 Uhr");
  expect(await title("21T00:00:00")).toBe("Geschlossen, öffnet 17:30 Uhr");
  expect(await title("22T01:30:59")).toBe("Shop ist offen");
  expect(await title("22T01:31:00")).toBe("Geschlossen, öffnet 17:00 Uhr");
});

it.each(["24:00", "00:00", "23:59"])(
  "takes the last order for 23:55 in a service until %s, like the storefront",
  async (closing) => {
    hours = [{ dayOfWeek: FRIDAY, openingTime: "17:30", closingTime: closing }];
    // 15 minutes for a pickup
    const before = (await settingsAt("2026-11-20T23:40:00+01:00")).opening!;
    expect(before).toMatchObject({ open: true, takesOrders: true, validForSeconds: 60 });
    const after = (await settingsAt("2026-11-20T23:41:00+01:00")).opening!;
    expect(after).toMatchObject({ open: true, takesOrders: false });
  },
);

it("reads clock, weekday and holiday in the shop's time zone", async () => {
  channel = { ...channel, timeZone: "America/New_York" };
  // Saturday 00:30 in Berlin, Friday 18:30 in the shop
  expect((await cardAt("2026-11-20T23:30:00Z")).title).toBe("Shop ist offen");
  holidays = closedFor("2026-11-20");
  expect((await cardAt("2026-11-20T23:30:00Z")).title).toBe(`${HOLIDAY} morgen um 17:30 Uhr`);
});

it("follows the clock when it is set forward and back", async () => {
  // set forward on Sunday 2026-03-29 at 02:00, back on Sunday 2026-10-25 at 03:00
  hours = [{ dayOfWeek: SATURDAY, openingTime: "18:00", closingTime: "04:00" }, HOURS[3]!];
  const title = async (time: string) => (await cardAt(time)).title;
  expect(await title("2026-03-29T03:59:00+02:00")).toBe("Shop ist offen");
  expect(await title("2026-03-29T04:01:00+02:00")).toBe("Geschlossen, öffnet 17:00 Uhr");
  expect(await title("2026-10-25T02:30:00+02:00")).toBe("Shop ist offen");
  expect(await title("2026-10-25T02:30:00+01:00")).toBe("Shop ist offen");
  expect(await title("2026-10-25T04:01:00+01:00")).toBe("Geschlossen, öffnet 17:00 Uhr");
  expect(await title("2026-10-24T17:00:00+02:00")).toBe("Geschlossen, öffnet 18:00 Uhr");
});

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
describe.each([
  ["one row", EVERY_DAY.map((dayOfWeek) => ({ dayOfWeek, openingTime: "18:00", closingTime: "02:00" }))],
  [
    "two rows",
    EVERY_DAY.flatMap((dayOfWeek) => [
      { dayOfWeek, openingTime: "00:00", closingTime: "02:00" },
      { dayOfWeek, openingTime: "18:00", closingTime: "24:00" },
    ]),
  ],
])("a night from 18:00 to 02:00 in %s", (_name, night) => {
  beforeEach(() => (hours = night));
  const OPEN = ["Shop ist offen", "Gäste können online bestellen."];
  const TOO_LATE = ["Shop ist offen", "Kurz vor Schluss: Gäste können für heute nicht mehr bestellen."];
  const CLOSED = ["Geschlossen, öffnet 18:00 Uhr", LATER];
  const SAT = "2026-11-21";
  const SUN = "2026-11-22";

  // Saturday the 21st to Sunday the 22nd
  it.each([
    ["shortly before midnight", `${SAT}T23:50:00+01:00`, null, OPEN],
    ["after midnight", `${SUN}T00:30:00+01:00`, null, OPEN],
    ["closing", `${SUN}T02:00:59+01:00`, null, OPEN],
    ["after closing", `${SUN}T02:01:00+01:00`, null, CLOSED],
    ["a holiday on the evening before", `${SUN}T00:30:00+01:00`, SAT, CLOSED],
    ["during that holiday", `${SAT}T20:00:00+01:00`, SAT, [`${HOLIDAY} morgen um 18:00 Uhr`, NO_ORDERS]],
    ["a holiday on the day itself, before midnight", `${SAT}T23:50:00+01:00`, SUN, OPEN],
    ["the same after midnight", `${SUN}T00:30:00+01:00`, SUN, [`${HOLIDAY} morgen um 18:00 Uhr`, NO_ORDERS]],
    // 02:00 is skipped
    ["the clock is set forward, closing", "2027-03-28T03:00:59+02:00", null, OPEN],
    ["the clock is set forward, closed", "2027-03-28T03:01:00+02:00", null, CLOSED],
    ["the night after it, closing", "2027-03-29T02:00:59+02:00", null, OPEN],
    ["the night after it, closed", "2027-03-29T02:01:00+02:00", null, CLOSED],
    // 02:00 comes twice, and the second one counts
    ["the clock is set back, closing", "2027-10-31T02:00:59+01:00", null, OPEN],
    ["the clock is set back, closed", "2027-10-31T02:01:00+01:00", null, CLOSED],
    ["the night after that, closed", "2027-11-01T02:01:00+01:00", null, CLOSED],
  ])("%s", async (_when, time, holiday, [title, hint]) => {
    holidays = holiday ? closedFor(holiday) : [];
    expect(await cardAt(time)).toEqual({ title, hint });
  });

  const isSaturdays = ({ dayOfWeek, openingTime }: (typeof night)[number]) =>
    dayOfWeek === (openingTime === "00:00" ? SUNDAY : SATURDAY);

  // for a pickup 15 minutes before the end
  it.each([
    ["an ordinary night", `${SUN}T01:45:59+01:00`],
    ["the clock is set forward", "2027-03-28T01:45:59+01:00"],
    ["the clock is set back", "2027-10-31T02:45:59+02:00"],
  ])("the last order: %s", async (_when, last) => {
    hours = night.filter(isSaturdays);
    expect(await cardAt(last)).toEqual({ title: OPEN[0], hint: OPEN[1] });
    expect(await cardAt(new Date(Date.parse(last) + 1000).toISOString())).toEqual({
      title: TOO_LATE[0],
      hint: TOO_LATE[1],
    });
  });

  it("a day with nothing but its end is a closing day", async () => {
    hours = night.filter(isSaturdays);
    expect((await cardAt(`${SUN}T00:30:00+01:00`)).title).toBe("Shop ist offen");
    expect((await cardAt(`${SUN}T12:00:00+01:00`)).title).toBe(
      "Heute geschlossen (Ruhetag), öffnet Samstag, 28.11. um 18:00 Uhr",
    );
  });

  it("a pause that ends at midnight gives way to the rest of it", async () => {
    Object.assign(plugin, { orderingOpen: false, orderingPausedUntil: `${SUN}T00:00:00+01:00` });
    expect((await cardAt(`${SAT}T20:00:00+01:00`)).hint).toBe(`${NO_ORDERS} Danach öffnet der Shop von selbst.`);
    holidays = closedFor(SUN);
    expect((await cardAt(`${SAT}T20:00:00+01:00`)).hint).toContain("Nächste Öffnung: Montag, 23.11. um 18:00 Uhr.");
  });
});

it("leaves out hours that are skipped when the clock is set forward", async () => {
  hours = [{ dayOfWeek: SUNDAY, openingTime: "02:00", closingTime: "03:00" }];
  expect((await cardAt("2027-03-28T04:00:00+02:00")).title).toBe(
    "Heute geschlossen (Ruhetag), öffnet Sonntag, 04.04. um 02:00 Uhr",
  );
  expect((await cardAt("2027-04-04T02:30:00+02:00")).title).toBe("Shop ist offen");
});

it("is never open without any opening hours", async () => {
  hours = [];
  expect(await cardAt("2026-11-20T19:00:00+01:00")).toEqual({
    title: "Heute geschlossen (Ruhetag)",
    hint: NO_ORDERS,
  });
});
