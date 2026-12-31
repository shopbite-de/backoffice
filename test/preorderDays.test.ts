import { FetchError } from "ofetch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PreorderSettings } from "../shared/types/backoffice";
import { call, logIns, NORD, pick, reset, shopware, SUED } from "./browser";

/* How many days ahead guests can order, through the real middleware and handlers. */
const URL = "/api/preorder-days";
type Hours = [dayOfWeek: number, openingTime: string, closingTime: string][];
const daily = (openingTime = "17:00", closingTime = "22:00"): Hours =>
  [1, 2, 3, 4, 5, 6, 7].map((day) => [day, openingTime, closingTime]);
const without = (...days: number[]) => daily().filter(([day]) => !days.includes(day));

/** what the plugin has per branch; without `preorderDays` it is an older one */
let plugin: Record<string, { preorderDays?: number }>;
let written: { branch: string; body: Record<string, unknown> }[];
let orders: { wished: string; branch: string; state: string; placed: string }[];
let timeZone: string | undefined;
const failing = () => {
  throw Object.assign(new FetchError("Shopware 503"), { statusCode: 503 });
};

function hours(list: Hours | null, holidays: [start: string, end?: string][] = [], leadTimes = [30]) {
  for (const id of [NORD, SUED]) {
    shopware.answers[`/_proxy/store-api/${id}/shopbite/business-hour`] = () =>
      list
        ? {
            businessHours: list.map(([dayOfWeek, openingTime, closingTime]) => ({
              dayOfWeek,
              openingTime,
              closingTime,
            })),
          }
        : failing();
    shopware.answers[`/_proxy/store-api/${id}/shopbite/holiday`] = () => ({
      holidays: holidays.map(([start, end = start]) => ({ start: `${start}T12:00:00Z`, end: `${end}T12:00:00Z` })),
    });
    shopware.answers[`/_action/shopbite/settings/${id}`] = (body) => {
      if (Object.keys(body).length) {
        written.push({ branch: id, body });
        Object.assign(plugin[id]!, body);
      }
      const shippingMethods = leadTimes.map((leadTimeMinutes, n) => ({ id: String(n), leadTimeMinutes }));
      return { orderingOpen: true, orderingPausedUntil: null, shippingMethods, ...plugin[id] };
    };
  }
}
const order = (wished: string, change: Partial<(typeof orders)[number]> = {}) =>
  orders.push({ wished, branch: NORD, state: "open", placed: "2026-12-30T10:00:00+00:00", ...change });

async function read(branch = NORD): Promise<PreorderSettings> {
  const { status, json } = await call("GET", URL, { branch });
  expect(status).toBe(200);
  return json;
}
const save = (days: number, was: number, told: number | null = 0, branch = NORD) =>
  call("PATCH", URL, { branch, body: { days, was, told } });
/** The clock of the server, with a login of that moment. */
async function at(time: string, username?: string) {
  vi.setSystemTime(new Date(time));
  await logIns.password(username);
}
/** Staff of Nord with the rights of the plugin's role: it may write the plugin's settings. */
async function asStaff() {
  shopware.bound = [NORD];
  shopware.privileges = ["order:read", "shopbite_settings:read", "shopbite_settings:update"];
  await logIns.password("theke");
}

beforeEach(async () => {
  reset();
  plugin = { [NORD]: { preorderDays: 7 }, [SUED]: { preorderDays: 0 } };
  written = [];
  orders = [];
  timeZone = undefined;
  hours(daily());
  shopware.answers["/search/sales-channel"] = () => ({
    data: [
      { id: NORD, translated: { name: "Nord" }, businessTimeZone: timeZone },
      { id: SUED, translated: { name: "Süd" }, businessTimeZone: timeZone },
    ].filter(({ id }) => !shopware.bound || shopware.bound.includes(id)),
  });
  shopware.answers["/search/order"] = (body) => ({
    data: orders
      .filter(({ branch }) => (body.filter as { value: string[] }[])[0]!.value.includes(branch))
      .map(({ wished, state, placed, branch }, n) => ({
        id: String(n),
        autoIncrement: n + 1,
        orderNumber: String(n),
        orderDateTime: placed,
        salesChannelId: branch,
        customFields: { shopbite_wished_at: wished },
        stateMachineState: { technicalName: state },
        orderCustomer: null,
        lineItems: [],
        addresses: [],
        deliveries: [],
        transactions: [],
      })),
  });
  // a Wednesday
  await at("2026-12-30T12:00:00+01:00");
});
afterEach(() => {
  reset();
  vi.useRealTimers();
});

describe("what a choice means", () => {
  it("off, and each number of days with its last day", async () => {
    const { days, choices } = await read();
    expect(days).toBe(7);
    expect(choices).toHaveLength(15);
    expect(choices[0]).toBe("Gäste können nur für heute bestellen.");
    expect(choices[1]).toBe("Gäste können bis Donnerstag, 31. Dezember bestellen.");
    expect(choices[7]).toBe("Gäste können bis Mittwoch, 6. Januar bestellen.");
    expect(choices[14]).toBe("Gäste können bis Mittwoch, 13. Januar bestellen.");
  });

  it.each<[string, number, () => void, string]>([
    [
      "a holiday",
      2,
      () => hours(daily(), [["2027-01-01"]]),
      "bis Donnerstag, 31. Dezember bestellen, am Tag danach geht es nicht",
    ],
    [
      "a holiday and closing days",
      5,
      () => hours(without(1), [["2027-01-02", "2027-01-03"]]),
      "bis Freitag, 1. Januar bestellen, an den 3 Tagen danach geht es nicht",
    ],
    ["a holiday inside the range", 3, () => hours(daily(), [["2027-01-01"]]), "bis Samstag, 2. Januar bestellen"],
    [
      "nothing but closed days",
      2,
      () => hours(daily(), [["2026-12-31", "2027-01-05"]]),
      "nur für heute bestellen, an den 2 Tagen danach geht es nicht",
    ],
    ["no opening hours at all", 1, () => hours([]), "nur für heute bestellen, am Tag danach geht es nicht"],
    [
      "a service that is shorter than the lead time",
      1,
      () => hours(daily("17:00", "18:00"), [], [90]),
      "nur für heute bestellen, am Tag danach geht es nicht",
    ],
    ["the shortest lead time counts", 1, () => hours(daily("17:00", "18:00"), [], [90, 60]), "bis Donnerstag, 31. Dez"],
    [
      "a time that would be 24:00, which nobody can choose",
      1,
      () => hours(daily("23:30", "24:00")),
      "nur für heute bestellen, am Tag danach geht es nicht",
    ],
    [
      "hours after midnight, which belong to the evening before",
      2,
      () => hours([[4, "18:00", "02:00"]]),
      "bis Donnerstag, 31. Dezember bestellen, am Tag danach geht es nicht",
    ],
    [
      "the same, entered as two rows",
      2,
      () =>
        hours([
          [4, "18:00", "24:00"],
          [5, "00:00", "02:00"],
        ]),
      "bis Donnerstag, 31. Dezember bestellen, am Tag danach geht es nicht",
    ],
    [
      "open around the clock",
      2,
      () => hours(daily("00:00", "24:00")),
      "Gäste können bis Freitag, 1. Januar bestellen.",
    ],
    [
      "a day around the clock after an evening up to 24:00 is a day of its own",
      3,
      () =>
        hours([
          [5, "18:00", "24:00"],
          [6, "00:00", "24:00"],
        ]),
      "Gäste können bis Samstag, 2. Januar bestellen.",
    ],
    ["hours that cannot be read", 7, () => hours(null), "Gäste können bis zu 7 Tage vorher bestellen."],
    ["the same for one day", 1, () => hours(null), "Gäste können bis zu 1 Tag vorher bestellen."],
  ])("%s", async (_name, days, arrange, said) => {
    arrange();
    expect((await read()).choices[days]).toContain(said);
  });

  it("counts from today in the time zone of the restaurant", async () => {
    await at("2026-12-30T23:30:00+01:00");
    expect((await read()).choices[1]).toContain("Donnerstag, 31. Dezember");
    timeZone = "Asia/Tokyo";
    await at("2026-12-30T23:30:00+01:00");
    expect((await read()).choices[1]).toContain("Freitag, 1. Januar");
  });

  it("goes over the change of the clock", async () => {
    await at("2027-03-27T23:30:00+01:00");
    expect((await read()).choices[1]).toContain("Sonntag, 28. März");
    expect((await read()).choices[2]).toContain("Montag, 29. März");
  });
});

describe("orders that are placed already", () => {
  it("are counted by day, only those still to be made after today in this branch", async () => {
    order("2026-12-30T18:00:00+01:00");
    order("2027-01-02T18:00:00+01:00");
    order("2027-01-02T19:00:00+01:00", { state: "in_progress" });
    order("2027-01-02T19:00:00+01:00", { state: "cancelled" });
    order("2027-01-02T19:00:00+01:00", { state: "completed" });
    order("2027-01-02T19:00:00+01:00", { branch: SUED });
    order("2027-01-03T18:00:00+01:00");
    expect((await read()).orders).toEqual([
      { ahead: 3, day: "Sa., 2. Januar", count: 2 },
      { ahead: 4, day: "So., 3. Januar", count: 1 },
    ]);
  });

  it("one after midnight belongs to the evening before", async () => {
    hours(daily("18:00", "02:00"));
    order("2027-01-02T00:30:00+01:00");
    expect((await read()).orders).toEqual([{ ahead: 2, day: "Sa., 2. Januar", count: 1 }]);
  });

  it("one in the hour that comes twice belongs to the evening before, both times", async () => {
    await at("2027-10-27T12:00:00+02:00");
    hours(daily("18:00", "02:30"));
    order("2027-10-31T02:15:00+02:00");
    order("2027-10-31T02:15:00+01:00");
    expect((await read()).orders).toEqual([{ ahead: 3, day: "So., 31. Oktober", count: 2 }]);
  });

  it("one on a day around the clock belongs to that day, also after an evening up to 24:00", async () => {
    hours([
      [5, "18:00", "24:00"],
      [6, "00:00", "24:00"],
    ]);
    order("2027-01-02T13:00:00+01:00");
    expect((await read()).orders).toEqual([{ ahead: 3, day: "Sa., 2. Januar", count: 1 }]);
    expect((await save(2, 7, 0)).status).toBe(409);
    expect(written).toEqual([]);
  });

  it("could not be read: says so, the rest is there", async () => {
    shopware.answers["/search/order"] = failing;
    expect(await read()).toMatchObject({ days: 7, orders: null });
  });
});

describe("saving", () => {
  it.each([
    ["switches it on", 0, 5],
    ["changes it", 5, 9],
    ["switches it off", 9, 0],
  ])("%s, for the chosen branch only", async (_name, was, days) => {
    plugin[NORD] = plugin[SUED] = { preorderDays: was };
    plugin[SUED] = { preorderDays: was };
    const { status, json } = await save(days, was);
    expect(status).toBe(200);
    expect(json.days).toBe(days);
    // and nothing else, so the pause and the lead times stay
    expect(written).toEqual([{ branch: NORD, body: { preorderDays: days } }]);
    expect((await read()).days).toBe(days);
    await pick(SUED);
    expect((await read(SUED)).days).toBe(was);
  });

  it.each([-1, 15, 1.5, "3", null, undefined])("refuses %s days", async (days) => {
    const { status } = await call("PATCH", URL, { branch: NORD, body: { days, was: 7, told: 0 } });
    expect(status).toBe(400);
    expect(written).toEqual([]);
  });

  it("writes nothing over what somebody else has saved meanwhile", async () => {
    plugin[NORD] = { preorderDays: 3 };
    const { status, json } = await save(5, 7);
    expect(status).toBe(409);
    expect(json.statusMessage).toContain("Tage vorher");
    expect(json.data.current).toMatchObject({ days: 3 });
    expect(written).toEqual([]);
    expect((await save(5, 3)).status).toBe(200);
  });

  it("is done when the value is there already, after a lost answer or by somebody else", async () => {
    const { status, json } = await save(7, 3);
    expect(status).toBe(200);
    expect(json.days).toBe(7);
    expect(written).toEqual([]);
  });

  it("lowers it only with the orders the page has named, and leaves them alone", async () => {
    order("2027-01-05T18:00:00+01:00");
    const { status, json } = await save(3, 7, 0);
    expect(status).toBe(409);
    expect(json.data.current.orders).toEqual([{ ahead: 6, day: "Di., 5. Januar", count: 1 }]);
    // it could not be checked then, and now there is one
    expect((await save(3, 7, null)).status).toBe(409);
    expect(written).toEqual([]);
    expect((await save(3, 7, 1)).status).toBe(200);
    expect(written).toEqual([{ branch: NORD, body: { preorderDays: 3 } }]);
    expect(shopware.writes).toEqual([]);
  });

  it("asks nothing when it is raised, or when the orders cannot be read", async () => {
    order("2027-01-12T18:00:00+01:00");
    expect((await save(8, 7, 0)).status).toBe(200);
    shopware.answers["/search/order"] = failing;
    expect((await save(3, 8, null)).status).toBe(200);
  });

  it("a failed write is an error and no success", async () => {
    const path = `/_action/shopbite/settings/${NORD}`;
    const answer = shopware.answers[path]!;
    shopware.answers[path] = (body) => (Object.keys(body).length ? failing() : answer(body));
    expect((await save(3, 7)).status).toBeGreaterThanOrEqual(500);
    expect((await read()).days).toBe(7);
  });
});

describe("an older plugin, which does not know it", () => {
  it.each([undefined, "7", 15])("answers %s: nothing to set, and nobody is asked for orders", async (preorderDays) => {
    plugin[NORD] = { preorderDays: preorderDays as number };
    shopware.requests = [];
    expect(await read()).toEqual({ days: null, choices: [], orders: [] });
    expect(shopware.requests.filter((r) => /order$|store-api/.test(r))).toEqual([]);
    expect((await save(3, 0)).status).toBe(404);
    expect(written).toEqual([]);
  });
});

describe("the staff", () => {
  it("sees the value with the settings of Heute", async () => {
    await asStaff();
    const settings = async () => (await call("GET", "/api/settings", { branch: NORD })).json.preorders;
    expect(await settings()).toBe("bis Mittwoch, 6. Januar");
    hours(daily(), [["2026-12-31", "2027-01-20"]]);
    expect(await settings()).toBe("zurzeit nur für heute");
    hours(null);
    expect(await settings()).toBe("7 Tage vorher");
    plugin[NORD] = { preorderDays: 0 };
    expect(await settings()).toBe("aus");
    plugin[NORD] = {};
    expect(await settings()).toBeUndefined();
  });

  it("cannot change it, by its own route or beside the pause", async () => {
    await asStaff();
    expect((await save(3, 7)).status).toBe(403);
    expect((await call("GET", URL, { branch: NORD })).status).toBe(403);
    const patch = (body: object) => call("PATCH", "/api/settings", { branch: NORD, body });
    expect((await patch({ preorderDays: 3 })).status).toBe(400);
    expect((await patch({ orderingOpen: true, preorderDays: 3 })).status).toBe(200);
    expect(written).toEqual([{ branch: NORD, body: { orderingOpen: true } }]);
  });
});
