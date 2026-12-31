import { FetchError } from "ofetch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HolidayWithOrders, OrderSummary } from "../shared/types/backoffice";
import { call, ID, idle, logIns, NORD, reset, restartServer, shopware, SUED } from "./browser";

/*
 * Orders for another day, through the real middleware and handlers. The fake Shopware filters, sorts and pages like the
 * real one, with one difference that matters: it compares custom fields as text, as Shopware does without a definition.
 */
type Fields = Record<string, unknown> | null;
interface Row {
  id: string;
  autoIncrement: number;
  orderNumber: string;
  orderDateTime: string;
  salesChannelId: string;
  customFields: Fields;
  stateMachineState: { technicalName: string };
  [rest: string]: unknown;
}
interface Filter {
  type: string;
  field?: string;
  value?: unknown;
  operator?: string;
  queries?: Filter[];
  parameters?: { gte?: string | number; gt?: number };
}
let rows: Row[] = [];
let searches: { filter: Filter[]; limit?: number; associations: Record<string, unknown> }[] = [];

const hex = (n: number) => n.toString(16).padStart(32, "0");
function place(orderDateTime: string, customFields: Fields = null, change: Partial<Row> & { state?: string } = {}) {
  const n = rows.length + 1;
  const { state = "open", ...rest } = change;
  const row: Row = {
    id: hex(n),
    autoIncrement: n,
    orderNumber: String(10000 + n),
    orderDateTime: new Date(orderDateTime).toISOString().replace("Z", "+00:00"),
    salesChannelId: NORD,
    customFields,
    stateMachineState: { technicalName: state },
    amountTotal: 10,
    billingAddressId: "b",
    customerComment: null,
    orderCustomer: { firstName: "Erika", lastName: "Muster" },
    lineItems: [],
    addresses: [{ id: "b", street: "", zipcode: "", city: "", phoneNumber: "0123 456" }],
    deliveries: [],
    transactions: [],
    ...rest,
  };
  rows.push(row);
  return row;
}

function matches(row: Row, filter: Filter): boolean {
  const queries = filter.queries ?? [];
  if (filter.type === "multi")
    return filter.operator === "or" ? queries.some((q) => matches(row, q)) : queries.every((q) => matches(row, q));
  const [field, custom] = filter.field!.split(".") as [string, string?];
  const value =
    field === "stateMachineState" ? row[field].technicalName : custom ? row.customFields?.[custom] : row[field];
  if (value === null || value === undefined) return false;
  if (filter.type === "equalsAny") return (filter.value as unknown[]).includes(value);
  if (filter.type !== "range") throw new Error(`unknown filter ${filter.type}`);
  const { gte, gt } = filter.parameters!;
  if (gt !== undefined) return Number(value) > gt;
  return custom ? String(value) >= String(gte) : Date.parse(String(value)) >= Date.parse(String(gte));
}
function searchOrders(body: Record<string, unknown>) {
  const criteria = body as unknown as (typeof searches)[number] & {
    ids?: string[];
    sort?: { field: string; order: string }[];
  };
  searches.push(criteria);
  const found = rows.filter(
    (row) => (!criteria.ids || criteria.ids.includes(row.id)) && criteria.filter.every((f) => matches(row, f)),
  );
  const [sort] = criteria.sort ?? [];
  if (sort) {
    const key = (row: Row) => (sort.field === "autoIncrement" ? row.autoIncrement : Date.parse(row.orderDateTime));
    found.sort((a, b) => (key(a) - key(b)) * (sort.order === "DESC" ? -1 : 1));
  }
  return { data: found.slice(0, criteria.limit ?? 500) };
}

/** The clock of the server, with a login of that moment. */
async function at(time: string, username?: string) {
  vi.setSystemTime(new Date(time));
  await logIns.password(username);
  shopware.writes = [];
  searches = [];
}
/** Staff of Süd only, who may not enter holidays. */
async function asStaffOfSued(time: string) {
  shopware.bound = [SUED];
  shopware.admin = false;
  await at(time, "theke");
}
const print = "shopbite_print_at";
const wished = "shopbite_wished_at";
const requested = "shopbite_print_requested_at";
const printed = "shopbite_printed_at";

type Hours = [dayOfWeek: number, openingTime: string, closingTime: string][];
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const daily = (openingTime: string, closingTime: string): Hours =>
  EVERY_DAY.map((day) => [day, openingTime, closingTime]);
const hoursPath = (id: string) => `/_proxy/store-api/${id}/shopbite/business-hour`;
const reads = () => shopware.requests.filter((r) => r === `GET ${hoursPath(NORD)}`).length;
/** null = they cannot be read */
function hours(list: Hours | null, holidays: string[] = [], id = NORD) {
  shopware.answers[hoursPath(id)] = () => {
    if (!list) throw Object.assign(new FetchError("Shopware 503"), { statusCode: 503 });
    return {
      businessHours: list.map(([dayOfWeek, openingTime, closingTime]) => ({ dayOfWeek, openingTime, closingTime })),
    };
  };
  shopware.answers[`/_proxy/store-api/${id}/shopbite/holiday`] = () => ({
    holidays: holidays.map((day) => ({ start: `${day}T12:00:00.000+00:00`, end: `${day}T12:00:00.000+00:00` })),
  });
}

async function heute(): Promise<{ today: string[]; later: string[]; all: OrderSummary[] }> {
  const { status, json } = await call("GET", "/api/orders/today");
  expect(status).toBe(200);
  const all = json as OrderSummary[];
  const numbers = (later: boolean) => all.filter((o) => !!o.preorder?.later === later).map((o) => o.number);
  return { today: numbers(false), later: numbers(true), all };
}

beforeEach(async () => {
  reset();
  rows = [];
  shopware.answers["/search/order"] = searchOrders;
  await at("2027-01-01T12:00:00+01:00");
});
afterEach(() => {
  reset();
  vi.useRealTimers();
});

describe("the day of an order", () => {
  // placed, wished, a moment on the day before, and one on the day itself
  it.each([
    [
      "the next day",
      "2027-01-01T19:04+01:00",
      "2027-01-02T18:30:00+01:00",
      "2027-01-01T20:00+01:00",
      "2027-01-02T09:00+01:00",
    ],
    [
      "until the last second before midnight",
      "2027-01-01T10:00+01:00",
      "2027-01-02T18:30:00+01:00",
      "2027-01-01T23:59:59+01:00",
      "2027-01-02T00:00:00+01:00",
    ],
    [
      "wished for right after midnight",
      "2027-01-01T22:50+01:00",
      "2027-01-02T00:10:00+01:00",
      "2027-01-01T23:59:59+01:00",
      "2027-01-02T00:00:00+01:00",
    ],
    [
      "the same day in UTC",
      "2027-01-01T12:00+01:00",
      "2027-01-01T23:30:00+00:00",
      "2027-01-01T23:30+01:00",
      "2027-01-02T00:15+01:00",
    ],
    [
      "written with the farthest offset there is",
      "2027-01-01T12:00+01:00",
      "2026-12-28T20:30:00-99",
      "2027-01-01T23:30+01:00",
      "2027-01-02T00:15+01:00",
    ],
    [
      "written with a far offset",
      "2027-01-01T12:00+01:00",
      "2027-01-01T11:30:00-12:00",
      "2027-01-01T23:30+01:00",
      "2027-01-02T00:15+01:00",
    ],
    [
      "as Shopware writes a date field",
      "2027-01-01T12:00+01:00",
      "2027-01-02T17:30:00.000+00:00",
      "2027-01-01T23:30+01:00",
      "2027-01-02T00:15+01:00",
    ],
    [
      "the day summer time begins",
      "2027-03-27T12:00+01:00",
      "2027-03-28T18:30:00+02:00",
      "2027-03-27T23:59:59+01:00",
      "2027-03-28T00:00:00+01:00",
    ],
    [
      "the day after summer time begins",
      "2027-03-28T12:00+02:00",
      "2027-03-29T18:30:00+02:00",
      "2027-03-28T23:59:59+02:00",
      "2027-03-29T00:00:00+02:00",
    ],
    [
      "the day winter time begins",
      "2027-10-30T12:00+02:00",
      "2027-10-31T18:30:00+01:00",
      "2027-10-30T23:59:59+02:00",
      "2027-10-31T00:00:00+02:00",
    ],
    [
      "the day after winter time begins",
      "2027-10-31T12:00+01:00",
      "2027-11-01T18:30:00+01:00",
      "2027-10-31T23:59:59+01:00",
      "2027-11-01T00:00:00+01:00",
    ],
  ])("%s: not in Heute before, in it then", async (_name, placedAt, wishedAt, before, then) => {
    const { orderNumber } = place(placedAt, { [wished]: wishedAt });
    await at(before);
    expect(await heute()).toMatchObject({ today: [], later: [orderNumber] });
    await at(then);
    expect(await heute()).toMatchObject({ today: [orderNumber], later: [] });
  });

  it.each([
    ["missing", null],
    ["null", { [wished]: null }],
    ["empty", { [wished]: "" }],
    ["words", { [wished]: "morgen" }],
    ["without an offset", { [wished]: "2027-01-03T18:30:00" }],
    ["a day that does not exist", { [wished]: "2027-02-30T18:30:00+01:00" }],
    ["a number", { [wished]: 1893456000 }],
    ["a list", { [wished]: ["2027-01-03T18:30:00+01:00"] }],
    ["before it was placed", { [wished]: "2026-12-30T18:30:00+01:00" }],
  ])("a wished moment that is %s: the day it was placed on", async (_name, fields) => {
    const { orderNumber } = place("2027-01-01T11:00+01:00", fields);
    const { today, all } = await heute();
    expect(today).toEqual([orderNumber]);
    expect(all[0]).toMatchObject({ preorder: null, receipt: null });
    await at("2027-01-02T09:00+01:00");
    expect(await heute()).toMatchObject({ today: [], later: [] });
  });

  // what PHP makes of these, and so the receipt printer (null = refuses it), checked with PHP 8.4 and 8.5
  it.each([
    ["+14:00", "04:30"],
    ["+14", "04:30"],
    ["+24:00", "18:30 the day before"],
    ["+25", "17:30 the day before"],
    ["+99", "15:30 four days before"],
    ["+25:00", null],
    ["-25:00", null],
    ["+99:99", null],
    ["+01:60", null],
    ["+0199", null],
  ])("a print time with the offset %s is read like the printer does", async (offset, inUtc) => {
    await at("2027-01-02T03:00:00Z");
    place("2027-01-02T02:00:00Z", { [print]: `2027-01-02T18:30:00${offset}` });
    const { receipt } = (await heute()).all[0]!;
    if (["+24:00", "+25", "+99"].includes(offset)) expect(receipt!.state).toBe("overdue");
    else if (inUtc) expect(receipt!.text).toBe("Bon druckt heute um 05:30 Uhr");
    else expect(receipt).toBeNull();
  });

  it("starts at midnight on the days the clocks change", async () => {
    place("2027-03-27T23:59:59+01:00");
    const first = place("2027-03-28T00:00:00+01:00");
    await at("2027-03-28T12:00+02:00");
    expect((await heute()).today).toEqual([first.orderNumber]);
    rows = [];
    place("2027-10-30T23:59:59+02:00");
    const second = place("2027-10-31T00:00:00+02:00");
    await at("2027-10-31T12:00+01:00");
    expect((await heute()).today).toEqual([second.orderNumber]);
  });

  it("is that of the branch, in its own time zone", async () => {
    shopware.answers["/search/sales-channel"] = () => ({
      data: [
        { id: NORD, translated: { name: "Nord" }, businessTimeZone: "Europe/Berlin" },
        { id: SUED, translated: { name: "Süd" }, businessTimeZone: "America/New_York" },
      ],
    });
    const fields = { [wished]: "2027-01-02T01:00:00+01:00" };
    const nord = place("2027-01-01T10:00+01:00", fields);
    // 19:00 on January 1 there, the day it was placed on
    const sued = place("2027-01-01T10:00+01:00", fields, { salesChannelId: SUED });
    expect(await heute()).toMatchObject({ today: [sued.orderNumber], later: [nord.orderNumber] });
    expect((await heute()).all.find((o) => o.number === sued.orderNumber)!.preorder).toBeNull();
  });
});

/* The tables in server/utils/leftOrders.ts. January 1, 2027 is a Friday. */
describe("the wished day in the comment", () => {
  const FIELD = { [wished]: "2027-01-02T18:30:00+01:00" };
  const TIME = "Wunschlieferzeit: 18:30\n";
  const LINE = "Wunschtag: Samstag, 02.01.2027";
  const comment = async (customerComment: string, fields: Fields = FIELD, state = "open") => {
    place("2027-01-01T11:00+01:00", fields, { customerComment, state });
    return (await heute()).all[0]!.comment;
  };

  it.each(["open", "in_progress", "completed", "cancelled"])("is no message of the guest (%s)", async (state) => {
    expect(await comment(TIME + LINE, FIELD, state)).toBeNull();
  });

  it.each([
    ["one line", "Bitte klingeln"],
    ["several lines", "Bitte klingeln\n\nWunschtag: gern auch Sonntag\nDanke"],
    ["the same line once more", LINE],
  ])("leaves the message below it whole: %s", async (_name, message) => {
    expect(await comment(`${TIME}${LINE}\n${message}`)).toBe(message);
  });

  it("is the day in the time zone of the shop", async () => {
    const fields = { [wished]: "2027-01-01T23:10:00.000+00:00" };
    expect(await comment(`Wunschabholzeit: 00:10\n${LINE}\nDanke`, fields)).toBe("Danke");
  });

  it.each([
    ["another form", `${TIME}Wunschtag: morgen`],
    ["more in the line", `${TIME}${LINE}, bitte klingeln`],
    ["another day than the card names", `${TIME}Wunschtag: Sonntag, 03.01.2027`],
    ["a later line", `${TIME}Bitte klingeln\n${LINE}`],
  ])("stays a message: %s", async (_name, text) => {
    expect(await comment(text)).toBe(text.slice(TIME.length));
  });

  it("stays a message without the line of the time", async () => {
    expect(await comment(`${LINE}\nDanke`)).toBe(`${LINE}\nDanke`);
  });

  it.each([
    ["without the field", null],
    ["with a wished moment that cannot be read", { [wished]: "morgen", [print]: "2027-01-02T17:00:00+01:00" }],
    ["wished for the day it was placed on", { [wished]: "2027-01-01T18:30:00+01:00" }],
  ])("stays a message %s", async (_name, fields) => {
    expect(await comment(TIME + LINE, fields)).toBe(LINE);
  });
});

describe("an order that is not finished when the day changes", () => {
  // hours of a test before
  beforeEach(restartServer);

  it("stays with its day until it is finished, and does not count as one of today", async () => {
    hours(daily("17:00", "23:59"));
    const late = place("2027-01-01T23:10+01:00", null, { state: "in_progress" });
    await at("2027-01-01T23:59:59+01:00");
    expect((await heute()).all).toMatchObject([{ number: late.orderNumber, leftFrom: null }]);
    await at("2027-01-02T00:01+01:00");
    expect((await heute()).all).toMatchObject([
      { number: late.orderNumber, status: "in_arbeit", leftFrom: "Freitag, 1. Januar" },
    ]);
    const done = await call("POST", `/api/orders/${late.id}/status`, { body: { status: "fertig" } });
    expect(done.status).toBe(200);
    expect(shopware.writes).toEqual([`POST /_action/order/${late.id}/state/complete`]);
    late.stateMachineState = { technicalName: "completed" };
    expect((await heute()).all).toEqual([]);
  });

  it.each([
    ["open", true],
    ["in_progress", true],
    ["completed", false],
    ["cancelled", false],
  ])("%s, due yesterday, today and the day before: only yesterday's depends on it", async (state, stays) => {
    hours(daily("17:00", "02:00"));
    place("2026-12-31T23:59:59+01:00", null, { state });
    const wishedYesterday = { [wished]: "2027-01-01T23:50:00+01:00", [print]: "2027-01-01T22:20:00+01:00" };
    const yesterday = [
      place("2027-01-01T00:00:00+01:00", null, { state }),
      place("2027-01-01T23:59:59+01:00", null, { state }),
      place("2026-12-20T12:00:00+01:00", wishedYesterday, { state }),
    ];
    const today = place("2027-01-02T00:00:00+01:00", null, { state });
    await at("2027-01-02T00:01+01:00");
    const { all } = await heute();
    const left = all.filter((o) => o.leftFrom);
    expect(left.map((o) => o.number).sort()).toEqual(stays ? yesterday.map((o) => o.orderNumber) : []);
    expect(all.filter((o) => !o.leftFrom).map((o) => o.number)).toEqual([today.orderNumber]);
  });

  const summer = "2027-07-02";
  // placed at noon of the day (Friday or Sunday); the last moment it is there, and the first one it is gone
  it.each<[string, Hours | null, string[], string, string]>([
    ["closes in the evening", daily("17:00", "22:00"), [], summer, "2027-07-03T02:00:00+02:00"],
    ["closes at 23:59", daily("17:00", "23:59"), [], summer, "2027-07-03T02:00:00+02:00"],
    ["closes at midnight", daily("17:00", "24:00"), [], summer, "2027-07-03T02:00:00+02:00"],
    ["closes at 00:30", daily("17:00", "00:30"), [], summer, "2027-07-03T02:30:00+02:00"],
    ["closes at 03:00", daily("17:00", "03:00"), [], summer, "2027-07-03T05:00:00+02:00"],
    [
      "closes at 03:00 on Fridays only",
      [
        [4, "17:00", "05:00"],
        [5, "17:00", "03:00"],
        [6, "17:00", "04:00"],
      ],
      [],
      summer,
      "2027-07-03T05:00:00+02:00",
    ],
    [
      "has a lunch and an evening",
      [
        [5, "17:00", "01:00"],
        [5, "11:00", "14:00"],
      ],
      [],
      summer,
      "2027-07-03T03:00:00+02:00",
    ],
    [
      "enters its late Friday as two rows",
      [
        [5, "17:00", "24:00"],
        [6, "00:00", "03:00"],
        [6, "17:00", "24:00"],
      ],
      [],
      summer,
      "2027-07-03T05:00:00+02:00",
    ],
    [
      "enters it as two rows, and the next day is a holiday",
      [
        [5, "17:00", "24:00"],
        [6, "00:00", "03:00"],
      ],
      ["2027-07-03"],
      summer,
      "2027-07-03T05:00:00+02:00",
    ],
    [
      "enters it as two rows, the second to 15:00",
      [
        [5, "17:00", "24:00"],
        [6, "00:00", "15:00"],
      ],
      [],
      summer,
      "2027-07-03T12:00:00+02:00",
    ],
    [
      "enters it as two rows, the first to 23:59",
      [
        [5, "17:00", "23:59"],
        [6, "00:00", "03:00"],
      ],
      [],
      summer,
      "2027-07-03T05:00:00+02:00",
    ],
    [
      "closes before a night of its own",
      [
        [5, "11:00", "22:00"],
        [6, "00:00", "03:00"],
      ],
      [],
      summer,
      "2027-07-03T02:00:00+02:00",
    ],
    ["is open around the clock", daily("00:00", "24:00"), [], summer, "2027-07-03T02:00:00+02:00"],
    ["closes one minute before it opens", daily("12:00", "11:59"), [], summer, "2027-07-03T12:00:00+02:00"],
    ["was closed that day", [[6, "17:00", "03:00"]], [], summer, "2027-07-03T02:00:00+02:00"],
    ["had a holiday that day", daily("17:00", "03:00"), [summer], summer, "2027-07-03T02:00:00+02:00"],
    ["does not say its hours", null, [], summer, "2027-07-03T06:00:00+02:00"],
    // the night the clock is set forward (02:00 is 03:00) and back (03:00 is 02:00)
    ["closes at 22:00, summer time begins", daily("17:00", "22:00"), [], "2027-03-27", "2027-03-28T03:00:00+02:00"],
    ["closes at 01:30, summer time begins", daily("17:00", "01:30"), [], "2027-03-27", "2027-03-28T04:30:00+02:00"],
    ["closes at 22:00, winter time begins", daily("17:00", "22:00"), [], "2027-10-30", "2027-10-31T02:00:00+02:00"],
    ["closes at 01:30, winter time begins", daily("17:00", "01:30"), [], "2027-10-30", "2027-10-31T02:30:00+01:00"],
    // the second 02:30
    ["closes at 02:30, winter time begins", daily("17:00", "02:30"), [], "2027-10-30", "2027-10-31T04:30:00+01:00"],
    ["does not say its hours, winter time begins", null, [], "2027-10-30", "2027-10-31T06:00:00+01:00"],
  ])("goes at the limit of its service: the shop %s", async (_name, list, holidays, day, limit) => {
    hours(list, holidays);
    place(`${day}T10:00:00Z`);
    await at(new Date(Date.parse(limit) - 1000).toISOString());
    expect((await heute()).all).toHaveLength(1);
    await at(limit);
    expect((await heute()).all).toEqual([]);
  });

  it("each branch has its own midnight and its own hours", async () => {
    shopware.answers["/search/sales-channel"] = () => ({
      data: [
        { id: NORD, translated: { name: "Nord" }, businessTimeZone: "Europe/Berlin" },
        { id: SUED, translated: { name: "Süd" }, businessTimeZone: "America/New_York" },
      ],
    });
    hours(daily("17:00", "22:00"));
    hours(daily("17:00", "01:00"), [], SUED);
    const nord = place("2027-01-01T21:00+01:00");
    const sued = place("2027-01-01T18:00-05:00", null, { salesChannelId: SUED });
    const seen = async (time: string) => {
      await at(time);
      return Object.fromEntries((await heute()).all.map((o) => [o.number, o.leftFrom]));
    };
    const [n, s] = [nord.orderNumber, sued.orderNumber];
    expect(await seen("2027-01-02T01:59:59+01:00")).toEqual({ [n]: "Freitag, 1. Januar", [s]: null });
    expect(await seen("2027-01-02T03:30:00+01:00")).toEqual({ [s]: null });
    // midnight in New York
    expect(await seen("2027-01-02T06:00:00+01:00")).toEqual({ [s]: "Freitag, 1. Januar" });
    expect(await seen("2027-01-02T08:59:59+01:00")).toEqual({ [s]: "Freitag, 1. Januar" });
    expect(await seen("2027-01-02T09:00:00+01:00")).toEqual({});
  });

  it("a shop that never finishes an order: one day's at night, none in the morning, and never asked for", async () => {
    hours(daily("17:00", "23:00"));
    for (let i = 0; i < 1000; i++) place(new Date(Date.parse("2026-12-31T20:00:00Z") - i * 3_600_000).toISOString());
    for (let i = 0; i < 40; i++) place("2027-01-01T20:00+01:00", null, { state: i % 2 ? "open" : "in_progress" });
    await at("2027-01-02T00:30+01:00");
    expect((await heute()).all).toHaveLength(40);
    // one page, so the old ones were not even read
    expect(searches).toHaveLength(1);
    await at("2027-01-02T09:00+01:00");
    expect((await heute()).all).toEqual([]);
    expect(rows.filter((row) => searches[0]!.filter.every((f) => matches(row, f)))).toEqual([]);
  });

  it("the hours are read every ten minutes, the last ones count when that fails, and nothing after noon", async () => {
    hours(daily("17:00", "03:00"));
    place("2027-01-01T20:00+01:00");
    const poll = async (time: string) => {
      vi.setSystemTime(new Date(time));
      const before = reads();
      const listed = (await heute()).all.length;
      return [listed, reads() - before];
    };
    await at("2027-01-02T00:00+01:00");
    expect(await poll("2027-01-02T00:00:00+01:00")).toEqual([1, 1]);
    expect(await poll("2027-01-02T00:09:59+01:00")).toEqual([1, 0]);
    await at("2027-01-02T04:59+01:00");
    hours(null);
    expect(await poll("2027-01-02T04:59:00+01:00")).toEqual([1, 1]);
    expect(await poll("2027-01-02T04:59:59+01:00")).toEqual([1, 0]);
    // known: the shop closed at 03:00
    expect(await poll("2027-01-02T05:00:00+01:00")).toEqual([0, 1]);
    await at("2027-01-02T12:00+01:00");
    expect(await poll("2027-01-02T12:00:00+01:00")).toEqual([0, 0]);
  });

  it.each<[string, unknown[], unknown[]]>([
    ["no row", [null], []],
    ["a row of text", ["17:00"], []],
    ["a row without a time", [{ dayOfWeek: 5, openingTime: "17:00", closingTime: null }], []],
    ["a time that does not exist", [{ dayOfWeek: 5, openingTime: "17:00", closingTime: "25:00" }], []],
    ["a day that does not exist", [{ dayOfWeek: "Freitag", openingTime: "17:00", closingTime: "22:00" }], []],
    ["no holiday", [], [null]],
    ["a holiday without a day", [], [{ start: null, end: "x" }]],
  ])(
    "hours that cannot be read: %s. The list comes, as without hours, and they are asked for again",
    async (...row) => {
      const [, businessHours, holidays] = row;
      place("2027-01-01T20:00+01:00");
      shopware.answers[hoursPath(NORD)] = () => ({ businessHours });
      shopware.answers[`/_proxy/store-api/${NORD}/shopbite/holiday`] = () => ({ holidays });
      await at("2027-01-02T05:58:00+01:00");
      expect((await heute()).all).toHaveLength(1);
      // readable a minute later: the shop had closed at 22:00
      hours(daily("17:00", "22:00"));
      vi.setSystemTime(new Date("2027-01-02T05:59:00+01:00"));
      expect((await heute()).all).toEqual([]);
      // and those count when the next ones cannot be read
      shopware.answers[hoursPath(NORD)] = () => ({ businessHours });
      shopware.answers[`/_proxy/store-api/${NORD}/shopbite/holiday`] = () => ({ holidays });
      await at("2027-01-03T03:00:00+01:00");
      place("2027-01-02T20:00+01:00");
      expect((await heute()).all).toEqual([]);
    },
  );

  it("hours that never come do not hold up the list for longer than 3 seconds", async () => {
    place("2027-01-01T23:00+01:00");
    await at("2027-01-02T00:30+01:00");
    shopware.answers[hoursPath(NORD)] = () => new Promise(() => {});
    shopware.answers[`/_proxy/store-api/${NORD}/shopbite/holiday`] = () => new Promise(() => {});
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.now() });
    const reading = heute();
    await idle();
    expect(searches).toEqual([]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await reading).all).toHaveLength(1);
  });

  describe("whose wished moment cannot be read", () => {
    it.each<[string, Fields]>([
      ["words", { [wished]: "bald" }],
      ["empty", { [wished]: "" }],
      ["missing", {}],
    ])("%s: is due on the day its receipt prints", async (_name, fields) => {
      hours(daily("17:00", "22:00"));
      const order = place("2027-01-01T11:00+01:00", { ...fields, [print]: "2027-01-03T17:00:00+01:00" });
      const preorder = { later: true, day: "2027-01-03", dayLabel: "Sonntag, 3. Januar", time: null };
      expect(await heute()).toMatchObject({ today: [], later: [order.orderNumber], all: [{ preorder }] });
      await at("2027-01-02T12:00+01:00");
      expect(await heute()).toMatchObject({ today: [], later: [order.orderNumber] });
      await at("2027-01-03T12:00+01:00");
      expect(await heute()).toMatchObject({ today: [order.orderNumber], later: [] });
      expect((await heute()).all[0]!.receipt!.text).toBe("Bon druckt heute um 17:00 Uhr");
      await at("2027-01-04T01:00+01:00");
      expect((await heute()).all).toMatchObject([{ leftFrom: "Sonntag, 3. Januar" }]);
      await at("2027-01-04T09:00+01:00");
      expect((await heute()).all).toEqual([]);
    });
  });
});

describe("the list", () => {
  it("names the days, the next one first, and when a receipt prints", async () => {
    place("2027-01-01T10:00+01:00", { [wished]: "2027-01-09T12:00:00+01:00", [print]: "2027-01-09T10:30:00+01:00" });
    place("2027-01-01T09:00+01:00", { [wished]: "2027-01-02T18:30:00+01:00", [print]: "2027-01-02T17:00:00+01:00" });
    place("2026-12-31T19:04+01:00", { [wished]: "2027-01-02T12:15:00+01:00", [print]: "2027-01-02T10:45:00+01:00" });
    const { all, later } = await heute();
    expect(later).toEqual(["10003", "10002", "10001"]);
    expect(all[0]).toMatchObject({
      preorder: {
        later: true,
        day: "2027-01-02",
        dayLabel: "Samstag, 2. Januar",
        time: "12:15",
        placed: "Donnerstag, 31. Dezember um 19:04 Uhr",
      },
      receipt: { state: "waiting", text: "Bon druckt am Samstag, 2. Januar um 10:45 Uhr" },
    });
    expect(all[2]!.preorder!.dayLabel).toBe("Samstag, 9. Januar");
  });

  it("is complete behind hundreds of others", async () => {
    // the oldest is due today, then 250 of today, then 250 for later
    const oldest = place("2026-12-19T10:00+01:00", { [wished]: "2027-01-01T18:30:00+01:00" });
    for (let i = 0; i < 250; i++) place("2027-01-01T11:00+01:00");
    for (let i = 0; i < 250; i++) place("2027-01-01T11:00+01:00", { [wished]: "2027-01-05T18:30:00+01:00" });
    const { today, later, all } = await heute();
    expect(today).toHaveLength(251);
    expect(today).toContain(oldest.orderNumber);
    expect(later).toHaveLength(250);
    expect(new Set(all.map((o) => o.id)).size).toBe(501);
  });

  it("loses none when others leave between two pages", async () => {
    for (let i = 0; i < 150; i++) place("2026-12-31T11:00+01:00", { [wished]: "2027-01-05T18:30:00+01:00" });
    const all = rows;
    shopware.answers["/search/order"] = (body) => {
      const page = searchOrders(body);
      // the first ten are gone before the second page
      rows = all.slice(10);
      return page;
    };
    expect((await heute()).later).toHaveLength(150);
  });

  it("does not ask for old orders, only to drop them", async () => {
    for (let i = 0; i < 300; i++) place("2026-11-01T11:00+01:00", { [wished]: "2026-11-02T18:30:00+01:00" });
    await heute();
    expect(searches).toHaveLength(1);
  });

  it("holds only orders of the person's branches", async () => {
    await asStaffOfSued("2027-01-01T12:00:00+01:00");
    const fields = { [wished]: "2027-01-02T18:30:00+01:00" };
    place("2027-01-01T10:00+01:00", fields);
    const own = place("2027-01-01T10:00+01:00", fields, { salesChannelId: SUED });
    expect((await heute()).later).toEqual([own.orderNumber]);
  });

  it("without the two fields: the orders of today, the newest first, as before", async () => {
    place("2026-12-31T23:59:59+01:00");
    place("2027-01-01T00:00:00+01:00", null, { state: "completed" });
    place("2027-01-01T11:00:00+01:00", { shopbite_printed_at: "2027-01-01T10:00:05.000Z" }, { state: "in_progress" });
    place("2027-01-01T11:30:00+01:00");
    const { today, later, all } = await heute();
    expect(today).toEqual(["10004", "10003", "10002"]);
    expect(later).toEqual([]);
    expect(all.every((o) => !o.preorder && !o.receipt)).toBe(true);
  });

  it("an order whose receipt became due stands on top, like one that has just come", async () => {
    place("2026-12-30T10:00+01:00", { [wished]: "2027-01-01T13:00:00+01:00", [print]: "2027-01-01T11:45:00+01:00" });
    place("2027-01-01T11:30+01:00");
    place("2026-12-30T10:00+01:00", { [wished]: "2027-01-01T19:00:00+01:00", [print]: "2027-01-01T17:30:00+01:00" });
    place("2026-12-30T11:00+01:00", { [wished]: "2027-01-01T18:00:00+01:00", [print]: "2027-01-01T16:30:00+01:00" });
    // then what still waits, by the moment it is wished for
    expect((await heute()).today).toEqual(["10001", "10002", "10004", "10003"]);
  });
});

describe("an order of a later day whose receipt is due", () => {
  it("is among the new ones, on top, and behind them once it has printed", async () => {
    const fields = { [wished]: "2027-01-02T00:10:00+01:00", [print]: "2027-01-01T11:50:00+01:00" };
    const late = place("2026-12-30T10:00+01:00", fields);
    place("2027-01-01T11:30+01:00");
    place("2027-01-01T11:40+01:00", { [wished]: "2027-01-01T19:00+01:00", [print]: "2027-01-01T17:00:00+01:00" });
    expect((await heute()).all.map((o) => o.number)).toEqual(["10001", "10002", "10003"]);
    late.stateMachineState = { technicalName: "in_progress" };
    expect((await heute()).all.map((o) => o.number)).toEqual(["10002", "10003", "10001"]);
  });
});

/* The tables in server/utils/printerOff.ts. January 1, 2027 is a Friday. */
describe("a receipt that is due before the printer is switched on", () => {
  const METHOD = "d".repeat(32);
  const settings = (id: string) => `/_action/shopbite/settings/${id}`;
  /** null = it cannot be read */
  function lead(minutes: number | null, id = NORD) {
    shopware.answers[settings(id)] = () => {
      if (minutes === null) throw Object.assign(new FetchError("Shopware 503"), { statusCode: 503 });
      return { orderingOpen: true, shippingMethods: [{ id: METHOD, leadTimeMinutes: minutes }] };
    };
  }
  const by = (id: string) => [{ shippingMethod: { id, customFields: null }, shippingOrderAddress: null }];
  const preorder = (wishedAt: string, printAt: string, change: Partial<Row> & { state?: string } = {}) =>
    place("2026-12-31T19:00+01:00", { [wished]: wishedAt, [print]: printAt }, { deliveries: by(METHOD), ...change });
  /** wished for Saturday evening, the kitchen starts at 18:30 */
  const evening = (change: Partial<Row> & { state?: string } = {}) =>
    preorder("2027-01-02T20:00:00+01:00", "2027-01-02T06:00:00+01:00", change);
  const stateAt = async (time: string) => {
    await at(time);
    return (await heute()).all[0]!.receipt?.state ?? null;
  };
  const asked = () => shopware.requests.filter((r) => /business-hour|settings/.test(r)).length;
  const OFF = { state: "off", text: "Bon druckt, sobald der Drucker an ist" };

  // hours and lead times of a test before
  beforeEach(async () => {
    await restartServer();
    hours(daily("17:00", "22:00"));
    lead(30);
  });

  it("before 06:00 it waits, and the card names that time", async () => {
    evening();
    await at("2027-01-01T12:00:00+01:00");
    expect((await heute()).all[0]!.receipt).toEqual({
      state: "waiting",
      text: "Bon druckt am Samstag, 2. Januar um 06:00 Uhr",
    });
    await at("2027-01-02T05:59:59+01:00");
    expect((await heute()).all[0]!.receipt).toEqual({ state: "waiting", text: "Bon druckt heute um 06:00 Uhr" });
  });

  it("between 06:00 and the opening it says that the printer is still off, among the orders of today", async () => {
    const { orderNumber } = evening();
    for (const time of ["06:00:00", "06:01:01", "12:00:00", "16:59:59"]) {
      await at(`2027-01-02T${time}+01:00`);
      const { all, today } = await heute();
      expect([time, today, all[0]!.status, all[0]!.receipt]).toEqual([time, [orderNumber], "neu", OFF]);
    }
  });

  const EVENING = ["2027-01-02T20:00:00+01:00", "2027-01-02T06:00:00+01:00"] as const;
  const NIGHT = ["2027-01-02T00:30:00+01:00", "2027-01-01T06:00:00+01:00"] as const;
  // wished, print time, hours, holidays, lead time; the moment the printer should be on
  it.each<[string, readonly [string, string], Hours, string[], number, string]>([
    [
      "opens at 17:00: ten minutes to switch it on",
      EVENING,
      daily("17:00", "22:00"),
      [],
      30,
      "2027-01-02T17:10:00+01:00",
    ],
    [
      "the kitchen has to start before the opening",
      ["2027-01-02T17:15:00+01:00", EVENING[1]],
      daily("17:00", "22:00"),
      [],
      45,
      "2027-01-02T15:30:00+01:00",
    ],
    [
      "the kitchen has to start within ten minutes after the opening",
      ["2027-01-02T18:35:00+01:00", EVENING[1]],
      daily("17:00", "22:00"),
      [],
      30,
      "2027-01-02T17:05:00+01:00",
    ],
    ["opens at the print time", EVENING, daily("06:00", "22:00"), [], 30, "2027-01-02T06:10:00+01:00"],
    ["a closing day", EVENING, [[5, "17:00", "22:00"]], [], 30, "2027-01-02T18:30:00+01:00"],
    ["a holiday entered later", EVENING, daily("17:00", "22:00"), ["2027-01-02"], 30, "2027-01-02T18:30:00+01:00"],
    [
      "two openings a day: the first one",
      EVENING,
      [...daily("17:00", "22:00"), ...daily("11:30", "14:00")],
      [],
      30,
      "2027-01-02T11:40:00+01:00",
    ],
    [
      "wished after midnight, in the service of the day before",
      NIGHT,
      daily("18:00", "02:00"),
      [],
      30,
      "2027-01-01T18:10:00+01:00",
    ],
    [
      "the service of the night before has ended",
      EVENING,
      daily("17:00", "02:00"),
      [],
      30,
      "2027-01-02T17:10:00+01:00",
    ],
    [
      "the same, entered as two rows",
      EVENING,
      [...daily("17:00", "24:00"), ...daily("00:00", "02:00")],
      [],
      30,
      "2027-01-02T17:10:00+01:00",
    ],
    [
      "a night to 08:00 in two rows, closed for the holiday it began on",
      EVENING,
      [
        [5, "22:00", "24:00"],
        [6, "00:00", "08:00"],
        [6, "17:00", "22:00"],
      ],
      ["2027-01-01"],
      30,
      "2027-01-02T17:10:00+01:00",
    ],
    [
      "the day summer time begins",
      ["2027-03-28T20:00:00+02:00", "2027-03-28T06:00:00+02:00"],
      daily("17:00", "22:00"),
      [],
      30,
      "2027-03-28T17:10:00+02:00",
    ],
    [
      "the kitchen's hours in the night summer time begins",
      ["2027-03-28T03:30:00+02:00", "2027-03-27T06:00:00+01:00"],
      daily("18:00", "04:00"),
      [],
      600,
      "2027-03-27T15:30:00+01:00",
    ],
    [
      "the day winter time begins",
      ["2027-10-31T20:00:00+01:00", "2027-10-31T06:00:00+01:00"],
      daily("17:00", "22:00"),
      [],
      30,
      "2027-10-31T17:10:00+01:00",
    ],
    [
      "the kitchen's hours in the night winter time begins",
      ["2027-10-31T03:30:00+01:00", "2027-10-30T06:00:00+02:00"],
      daily("18:00", "04:00"),
      [],
      600,
      "2027-10-30T17:30:00+02:00",
    ],
  ])("warns a minute after the printer should be on: %s", async (_name, moments, list, holidays, minutes, onAt) => {
    hours(list, holidays);
    lead(minutes);
    preorder(...moments);
    const after = (seconds: number) => new Date(Date.parse(onAt) + seconds * 1000).toISOString();
    expect(await stateAt(moments[1])).toBe("off");
    expect(await stateAt(after(60))).toBe("off");
    expect(await stateAt(after(61))).toBe("overdue");
    expect(await stateAt(after(3600))).toBe("overdue");
  });

  it.each<[string, readonly [string, string], Hours]>([
    ["serves at the print time, since the evening before", EVENING, daily("22:00", "07:00")],
    ["is open around the clock", EVENING, daily("00:00", "24:00")],
    [
      "had a lunch before the print time",
      ["2027-01-02T20:00:00+01:00", "2027-01-02T15:30:00+01:00"],
      [...daily("11:00", "14:00"), ...daily("17:00", "22:00")],
    ],
    [
      "the kitchen has to start at the print time",
      ["2027-01-02T06:30:00+01:00", "2027-01-02T05:00:00+01:00"],
      daily("06:30", "22:00"),
    ],
  ])("the printer should be on at the print time, so it is as before: %s", async (_name, moments, list) => {
    hours(list);
    preorder(...moments);
    const after = (seconds: number) => new Date(Date.parse(moments[1]) + seconds * 1000).toISOString();
    expect(await stateAt(after(60))).toBe("due");
    expect(await stateAt(after(61))).toBe("overdue");
  });

  it.each<[string, () => void]>([
    ["the hours", () => hours(null)],
    ["a row of the hours", () => hours([[6, "17:00", "25:00"]])],
    ["the lead time", () => lead(null)],
    ["the settings", () => (shopware.answers[settings(NORD)] = () => "<html>")],
    ["the lead time of this shipping method", () => (rows[0]!.deliveries = by("e".repeat(32)))],
    ["the shipping method", () => (rows[0]!.deliveries = [])],
    ["the wished moment", () => (rows[0]!.customFields![wished] = "bald")],
  ])("%s cannot be read: it warns at the print time, too early rather than never", async (_name, breaks) => {
    evening();
    breaks();
    expect(await stateAt("2027-01-02T06:01:00+01:00")).toBe("due");
    expect(await stateAt("2027-01-02T06:01:01+01:00")).toBe("overdue");
  });

  it("the last hours and lead times count when the next ones cannot be read", async () => {
    evening();
    expect(await stateAt("2027-01-02T06:10+01:00")).toBe("off");
    hours(null);
    lead(null);
    expect(await stateAt("2027-01-02T06:30+01:00")).toBe("off");
    expect(await stateAt("2027-01-02T17:12+01:00")).toBe("overdue");
  });

  it("a person who may not read the lead times does not take them from the others", async () => {
    evening();
    const allowed = shopware.answers[settings(NORD)]!;
    shopware.answers[settings(NORD)] = () => {
      throw Object.assign(new FetchError("Shopware 403"), { statusCode: 403 });
    };
    expect(await stateAt("2027-01-02T08:00:00+01:00")).toBe("overdue");
    shopware.answers[settings(NORD)] = allowed;
    await at("2027-01-02T08:00:20+01:00", "theke");
    expect((await heute()).all[0]!.receipt!.state).toBe("off");
  });

  it("hours and lead times that never come do not hold up the list for longer than 3 seconds", async () => {
    evening();
    await at("2027-01-02T12:30+01:00");
    for (const path of [hoursPath(NORD), settings(NORD)]) shopware.answers[path] = () => new Promise(() => {});
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.now() });
    const reading = heute();
    await idle();
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await reading).all[0]!.receipt!.state).toBe("overdue");
  });

  it("each branch has its own opening, in its own time zone", async () => {
    shopware.answers["/search/sales-channel"] = () => ({
      data: [
        { id: NORD, translated: { name: "Nord" }, businessTimeZone: "Europe/Berlin" },
        { id: SUED, translated: { name: "Süd" }, businessTimeZone: "America/New_York" },
      ],
    });
    hours(daily("11:00", "22:00"), [], SUED);
    lead(30, SUED);
    const nord = evening();
    const sued = preorder("2027-01-02T20:00:00-05:00", "2027-01-02T06:00:00-05:00", { salesChannelId: SUED });
    const seen = async (time: string) => {
      await at(time);
      const { all } = await heute();
      return [nord, sued].map((row) => all.find((o) => o.number === row.orderNumber)!.receipt!.state);
    };
    expect(await seen("2027-01-02T11:59:59+01:00")).toEqual(["off", "waiting"]);
    expect(await seen("2027-01-02T16:59:00+01:00")).toEqual(["off", "off"]);
    // 11:11:01 in New York
    expect(await seen("2027-01-02T17:11:01+01:00")).toEqual(["overdue", "overdue"]);
  });

  it("orders of the same day are as before, and nobody asks for hours", async () => {
    place("2027-01-02T09:00:00+01:00", { [print]: "2027-01-02T09:00:00+01:00" }, { deliveries: by(METHOD) });
    place("2027-01-02T09:00:00+01:00", null, { deliveries: by(METHOD) });
    evening({ customFields: { [wished]: "2027-01-03T20:00:00+01:00", [print]: "2027-01-03T06:00:00+01:00" } });
    await at("2027-01-02T12:01:00+01:00");
    const before = asked();
    const { all } = await heute();
    expect(all.map((o) => o.receipt?.state ?? null)).toEqual(["overdue", null, "waiting"]);
    expect(asked()).toBe(before);
  });

  it("a receipt requested by hand is as before", async () => {
    evening({ customFields: { [wished]: EVENING[0], [print]: EVENING[1], [requested]: "2027-01-02T07:59:00.000Z" } });
    await at("2027-01-02T09:01:01+01:00");
    expect((await heute()).all).toMatchObject([{ status: "neu", receipt: null, printRequestedAt: expect.any(String) }]);
  });

  // [printed at, seen at]: whether the bell keeps quiet
  it.each<[string, string | null, string, boolean]>([
    ["printed at 06:00", "06:00:05", "06:00:10", true],
    ["printed when the printer was switched on at 16:00", "16:00:05", "20:00:00", true],
    ["printed ten minutes after the opening", "17:10:50", "17:10:55", true],
    ["printed after the warning", "17:11:30", "17:11:35", false],
    ["its time is not stored yet", null, "06:00:10", true],
    ["its time was never stored, after the warning", null, "17:11:30", false],
  ])("in progress, %s: is told to the bell", async (_name, printedAt, seenAt, quiet) => {
    const at2 = (time: string) => new Date(`2027-01-02T${time}+01:00`).toISOString();
    const { customFields } = evening({ state: "in_progress" });
    if (printedAt) customFields![printed] = at2(printedAt);
    await at(at2(seenAt));
    expect((await heute()).all).toMatchObject([{ status: "in_arbeit", receipt: null, quiet }]);
  });

  it("stands below what is new, and on top once it warns", async () => {
    const early = evening();
    const lunch = place("2027-01-02T12:00:00+01:00");
    await at("2027-01-02T16:59:00+01:00");
    expect((await heute()).today).toEqual([lunch.orderNumber, early.orderNumber]);
    await at("2027-01-02T17:11:01+01:00");
    expect((await heute()).today).toEqual([early.orderNumber, lunch.orderNumber]);
  });

  it.each<[string, Fields]>([
    ["is requested by hand", { [requested]: "2027-01-02T07:59:00.000Z" }],
    ["has printed and was opened again", { [printed]: "2027-01-02T05:00:05.000Z" }],
  ])("one that %s before the opening does not stand above newer orders", async (_name, fields) => {
    const early = evening({ customFields: { [wished]: EVENING[0], [print]: EVENING[1], ...fields } });
    const noon = place("2027-01-02T12:00:00+01:00");
    await at("2027-01-02T12:05:00+01:00");
    expect((await heute()).today).toEqual([noon.orderNumber, early.orderNumber]);
  });

  it.each<[string, () => string]>([
    ["hours", () => hoursPath(NORD)],
    ["lead times", () => settings(NORD)],
  ])("a slow read of the %s that fails does not take away what a later one brought", async (_name, pathOf) => {
    evening();
    await at("2027-01-02T12:30+01:00");
    const path = pathOf();
    const good = shopware.answers[path]!;
    let fail = () => {};
    shopware.answers[path] = () => new Promise((_, reject) => (fail = () => reject(new FetchError("Shopware 503"))));
    const slow = heute();
    await idle();
    shopware.answers[path] = good;
    expect((await heute()).all[0]!.receipt!.state).toBe("off");
    fail();
    expect((await slow).all[0]!.receipt!.state).toBe("off");
    expect((await heute()).all[0]!.receipt!.state).toBe("off");
  });

  it("a slow read that succeeds late does not bring back older hours", async () => {
    evening();
    await at("2027-01-02T12:30+01:00");
    const old = shopware.answers[hoursPath(NORD)]!;
    let deliver = () => {};
    shopware.answers[hoursPath(NORD)] = (body) => new Promise((resolve) => (deliver = () => resolve(old(body))));
    const slow = heute();
    await idle();
    // changed meanwhile: open since 11:00
    hours(daily("11:00", "22:00"));
    expect((await heute()).all[0]!.receipt!.state).toBe("overdue");
    deliver();
    expect((await slow).all[0]!.receipt!.state).toBe("overdue");
    expect((await heute()).all[0]!.receipt!.state).toBe("overdue");
  });

  it.each<[string, number]>([
    ["503", 503],
    ["403", 403],
  ])("a read that fails (%s) is in the log once a minute, not with every poll", async (_name, statusCode) => {
    evening();
    await at("2027-01-02T12:30:00+01:00");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    shopware.answers[settings(NORD)] = () => {
      throw Object.assign(new FetchError(`Shopware ${statusCode}`), { statusCode });
    };
    const lines = () => warn.mock.calls.filter(([line]) => String(line).startsWith("[lead times]")).length;
    for (const [time, count] of [
      ["12:30:00", 1],
      ["12:30:20", 1],
      ["12:30:59", 1],
      ["12:31:00", 2],
    ] as const) {
      vi.setSystemTime(new Date(`2027-01-02T${time}+01:00`));
      const before = asked();
      await heute();
      expect([time, lines()]).toEqual([time, count]);
      if (["12:30:20", "12:30:59"].includes(time)) expect(asked()).toBe(before);
    }
    warn.mockRestore();
  });

  // "waiting" and "off" never ring (the bell in test/nuxt/preorders.test.ts), "overdue" does
  it.each([
    [2_900, 300],
    [1_600, 1_500],
    [300, 2_900],
  ])("hours after %i ms and lead times after %i ms are both in time: never overdue", async (hoursMs, leadMs) => {
    evening();
    await at("2027-01-02T08:00+01:00");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.now() });
    for (const [path, ms] of [
      [hoursPath(NORD), hoursMs],
      [settings(NORD), leadMs],
    ] as const) {
      const answer = shopware.answers[path]!;
      shopware.answers[path] = (body) => new Promise((resolve) => setTimeout(() => resolve(answer(body)), ms));
    }
    const states: unknown[] = [];
    for (let poll = 0; poll < 5; poll++) {
      const started = Date.now();
      let waited: number | null = null;
      const reading = heute().then((list) => ((waited = Date.now() - started), list));
      for (let i = 0; i < 70 && waited === null; i++) {
        await idle();
        await vi.advanceTimersByTimeAsync(100);
      }
      states.push((await reading).all[0]!.receipt!.state);
      expect(waited).toBeLessThanOrEqual(3_100);
      vi.setSystemTime(started + 20_000);
    }
    expect(states).toEqual(["off", "off", "off", "off", "off"]);
  });

  it("in the morning the hours and the lead times hold up the list for 3 seconds together", async () => {
    evening();
    await at("2027-01-02T08:00+01:00");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.now() });
    const list = shopware.answers[hoursPath(NORD)]!;
    shopware.answers[hoursPath(NORD)] = (body) =>
      new Promise((resolve) => setTimeout(() => resolve(list(body)), 2_000));
    shopware.answers[settings(NORD)] = () => new Promise(() => {});
    let done = false;
    const reading = heute().then((result) => ((done = true), result));
    await idle();
    await vi.advanceTimersByTimeAsync(2_000);
    await idle();
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await idle();
    expect(done).toBe(true);
    expect((await reading).all).toHaveLength(1);
  });

  it.each<["storniert" | "drucken", boolean, number]>([
    ["storniert", false, 200],
    ["drucken", false, 200],
    // a tab from before 06:00
    ["storniert", true, 409],
    ["drucken", true, 409],
  ])("a tap (%s, missing receipt named: %s) is answered as for a due one: %i", async (tap, waiting, expected) => {
    const { id } = evening();
    await at("2027-01-02T08:00:00+01:00");
    const before = asked();
    const path = tap === "drucken" ? `/api/orders/${id}/print` : `/api/orders/${id}/status`;
    const body = { ...(tap === "storniert" && { status: tap }), waiting };
    const { status, json } = await call("POST", path, { body });
    expect(status).toBe(expected);
    if (expected === 409)
      expect(json.statusMessage).toBe("Der Bon ist inzwischen fällig und kann jeden Moment drucken.");
    expect(shopware.writes).toHaveLength(expected === 200 ? 1 : 0);
    expect(asked()).toBe(before);
  });
});

/* Table 1 in server/utils/preorders.ts, at 12:00. */
const NOW = "2027-01-01T12:00:00+01:00";
const ahead = { [wished]: "2027-01-01T18:30:00+01:00", [print]: "2027-01-01T17:00:00+01:00" };
const passed = (seconds: number) => ({ [print]: new Date(Date.parse(NOW) - seconds * 1000).toISOString() });
const ago = (minutes: number) => new Date(Date.parse(NOW) - minutes * 60_000).toISOString();
const WAITS = { state: "waiting", text: "Bon druckt heute um 17:00 Uhr" };
const MISSING = { state: "missing", text: "Kein Bon gedruckt" };
const OVERDUE = { state: "overdue", text: "Drucker antwortet nicht" };

describe("what is said of the receipt", () => {
  it.each<[string, string, Fields, unknown]>([
    ["open, no print time", "open", { [wished]: ahead[wished] }, null],
    ["open, unreadable print time", "open", { ...ahead, [print]: "bald" }, null],
    ["open, print time ahead", "open", ahead, WAITS],
    ["open, this very second", "open", passed(0), { state: "due", text: "Bon druckt jetzt" }],
    ["open, passed a minute ago", "open", passed(60), { state: "due", text: "Bon druckt jetzt" }],
    ["open, passed longer ago", "open", passed(61), OVERDUE],
    ["open, passed and printed since", "open", { ...passed(600), [printed]: ago(9) }, null],
    ["open, print requested", "open", { ...ahead, [requested]: ago(1) }, null],
    ["open and overdue, print requested", "open", { ...passed(600), [requested]: ago(1) }, null],
    ["open, request answered", "open", { ...ahead, [requested]: ago(5), [printed]: ago(4) }, WAITS],
    ["open, request the printer has forgotten", "open", { ...ahead, [requested]: ago(24 * 60 + 1) }, WAITS],
    ["in progress before its time by hand", "in_progress", ahead, MISSING],
    ["in progress before its time, printed", "in_progress", { ...ahead, [printed]: ago(4) }, null],
    ["in progress before its time, print requested", "in_progress", { ...ahead, [requested]: ago(1) }, null],
    ["in progress after its time", "in_progress", passed(600), null],
    ["done", "completed", ahead, null],
    ["cancelled", "cancelled", ahead, null],
  ])("%s", async (_name, state, fields, receipt) => {
    await at(NOW);
    place(ago(120), fields, { state });
    expect((await heute()).all[0]!.receipt).toEqual(receipt);
  });

  it("waits until the exact moment, also in the hour that comes twice", async () => {
    place("2027-10-30T12:00+02:00", { [wished]: "2027-10-31T04:00:00+01:00", [print]: "2027-10-31T02:30:00+01:00" });
    await at("2027-10-31T02:30:00+02:00");
    expect((await heute()).all[0]!.receipt!.state).toBe("waiting");
    await at("2027-10-31T02:30:00+01:00");
    expect((await heute()).all[0]!.receipt!.state).toBe("due");
  });
});

/* Table 2 in server/utils/preorders.ts: what is found when the tap arrives, whatever the tab still shows. */
describe("a tap on an order that may have changed", () => {
  const waiting = ["open", ahead] as const;
  const due = ["open", passed(1)] as const;
  const asked = ["open", { ...ahead, [requested]: ago(1) }] as const;
  const working = ["in_progress", { ...ahead, [printed]: ago(1) }] as const;
  const cancelled = ["cancelled", ahead] as const;
  const done = ["completed", ahead] as const;
  const plain = ["open", null] as const;
  const plainCancelled = ["cancelled", null] as const;
  const again = (message: string) => ({ message, askAgain: true });
  const final = (message: string) => ({ message, askAgain: false });
  const NOT_YET = "Der Bon dieser Bestellung druckt erst später. Bitte zuerst drucken.";
  const DUE = "Der Bon ist inzwischen fällig und kann jeden Moment drucken.";
  const REQUESTED = "Der Druck ist inzwischen angefordert.";
  const WORKING = "Die Bestellung ist inzwischen in Arbeit.";
  const CANCELLED = "Die Bestellung ist inzwischen storniert.";
  const DONE = "Die Bestellung ist inzwischen fertig.";

  type Tap = "storniert" | "fertig" | "drucken";
  // null = carried out
  it.each<[string, readonly [string, Fields], boolean, Tap, null | { message: string; askAgain: boolean }]>([
    ["waiting", waiting, true, "storniert", null],
    ["waiting", waiting, false, "storniert", again("Der Bon dieser Bestellung druckt erst später.")],
    ["waiting", waiting, true, "fertig", final(NOT_YET)],
    ["waiting", waiting, false, "fertig", final(NOT_YET)],
    ["waiting", waiting, true, "drucken", null],
    ["waiting", waiting, false, "drucken", null],
    ["due", due, true, "storniert", again(DUE)],
    ["due", due, true, "drucken", final(DUE)],
    ["due", due, false, "storniert", null],
    ["due", due, false, "drucken", null],
    ["requested", asked, true, "storniert", again(REQUESTED)],
    ["requested", asked, true, "drucken", final(REQUESTED)],
    ["in progress", working, true, "storniert", again(WORKING)],
    ["in progress", working, true, "drucken", final(WORKING)],
    ["in progress", working, true, "fertig", null],
    ["in progress", working, false, "fertig", null],
    ["in progress", working, false, "storniert", null],
    ["cancelled", cancelled, true, "storniert", final(CANCELLED)],
    ["cancelled", cancelled, true, "drucken", final(CANCELLED)],
    ["cancelled", cancelled, false, "drucken", final(CANCELLED)],
    ["done", done, true, "storniert", final(DONE)],
    ["done", done, true, "fertig", final(DONE)],
    ["done", done, true, "drucken", final(DONE)],
    ["done", done, false, "drucken", null],
    ["without the fields", plain, false, "storniert", null],
    ["without the fields", plain, false, "fertig", null],
    ["without the fields", plain, false, "drucken", null],
    ["without the fields, cancelled", plainCancelled, false, "drucken", null],
  ])("found %s (%j), missing receipt named: %s, tap: %s", async (_name, [state, fields], waits, tap, refusal) => {
    await at(NOW);
    const { id } = place(ago(120), fields, { state });
    const path = tap === "drucken" ? `/api/orders/${id}/print` : `/api/orders/${id}/status`;
    const body = { ...(tap !== "drucken" && { status: tap }), ...(waits && { waiting: true }) };
    const { status, json } = await call("POST", path, { body });
    if (refusal) {
      expect({ status, message: json.statusMessage, askAgain: json.data?.askAgain }).toEqual({
        status: 409,
        ...refusal,
      });
      expect(shopware.writes).toEqual([]);
    } else {
      expect(status).toBe(200);
      const write = {
        storniert: `POST /_action/order/${id}/state/cancel`,
        fertig: `POST /_action/order/${id}/state/complete`,
        drucken: `PATCH /order/${id}`,
      };
      expect(shopware.writes).toEqual([write[tap]]);
    }
  });

  it("an order of another branch does not exist", async () => {
    await asStaffOfSued(NOW);
    const { id } = place(ago(120), ahead);
    const cancel = await call("POST", `/api/orders/${id}/status`, { body: { status: "storniert", waiting: true } });
    const print = await call("POST", `/api/orders/${id}/print`, { body: { waiting: true } });
    expect([cancel.status, print.status]).toEqual([404, 404]);
    expect(shopware.writes).toEqual([]);
  });
});

describe("the orders of a holiday", () => {
  const closed = (start: string, end = start) =>
    (shopware.answers["/search/shopbite-holiday"] = () => ({
      data: [{ id: ID, start: `${start}T12:00:00.000+00:00`, end: `${end}T12:00:00.000+00:00` }],
    }));
  async function holidays(branch = NORD) {
    const { status, json } = await call("GET", "/api/holidays", { branch });
    expect(status).toBe(200);
    return json as HolidayWithOrders[];
  }

  it("are those still to be made on its days, with number, name, phone and time", async () => {
    closed("2027-01-02", "2027-01-03");
    const order = (day: string, change = {}) => place(ago(60), { [wished]: `${day}:00+01:00` }, change);
    order("2027-01-01T23:59");
    order("2027-01-03T23:59");
    order("2027-01-02T00:00", { state: "in_progress" });
    order("2027-01-04T00:00");
    order("2027-01-02T18:00", { state: "cancelled" });
    order("2027-01-02T18:00", { state: "completed" });
    order("2027-01-02T18:00", { salesChannelId: SUED });
    place(ago(60));
    const [holiday] = await holidays();
    expect(holiday!.orders).toEqual([
      {
        id: hex(3),
        number: "10003",
        customer: "Erika Muster",
        phone: "0123 456",
        when: "Samstag, 2. Januar um 00:00 Uhr",
      },
      {
        id: hex(2),
        number: "10002",
        customer: "Erika Muster",
        phone: "0123 456",
        when: "Sonntag, 3. Januar um 23:59 Uhr",
      },
    ]);
  });

  it("are complete, however many there are", async () => {
    closed("2027-01-02");
    for (let i = 0; i < 230; i++) place(ago(60), { [wished]: "2027-01-02T18:30:00+01:00" });
    expect((await holidays())[0]!.orders).toHaveLength(230);
  });

  it("are not read on, page after page, once they took too long", async () => {
    closed("2027-01-02");
    for (let i = 0; i < 230; i++) place(ago(60), { [wished]: "2027-01-02T18:30:00+01:00" });
    let deliver = () => {};
    const slow = new Promise<void>((resolve) => (deliver = resolve));
    shopware.answers["/search/order"] = async (body) => {
      const page = searchOrders(body);
      await slow;
      return page;
    };
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.now() });
    const reading = holidays();
    while (!searches.length) await idle();
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await reading)[0]!.orders).toBeNull();
    deliver();
    await idle();
    expect(searches).toHaveLength(1);
  });

  it("are not asked for when no closed day is ahead", async () => {
    closed("2026-12-31");
    place("2026-12-30T12:00+01:00", { [wished]: "2026-12-31T18:30:00+01:00" });
    expect((await holidays())[0]!.orders).toEqual([]);
    expect(searches).toEqual([]);
  });

  it("are left out, without a word, for a person who may not read orders", async () => {
    const data = {
      username: "zeiten",
      firstName: "",
      lastName: "",
      admin: false,
      customFields: { shopbite_sales_channel_ids: [NORD] },
      aclRoles: [{ privileges: ["shopbite_business_hour:create"] }],
    };
    shopware.profileAnswer = () => ({ data });
    await at(NOW, "zeiten");
    closed("2027-01-02");
    place(ago(60), { [wished]: "2027-01-02T18:30:00+01:00" });
    expect(await holidays()).toEqual([
      { id: ID, start: "2027-01-02", end: "2027-01-02", orders: [], reservations: [] },
    ]);
    expect(searches).toEqual([]);
    const saved = await call("POST", "/api/holidays", {
      branch: NORD,
      body: { start: "2027-01-05", end: "2027-01-05" },
    });
    expect(saved.status).toBe(200);
  });

  it.each([
    [403, []],
    [500, null],
  ])("Shopware answers %i for them: the closed days are there all the same", async (statusCode, orders) => {
    closed("2027-01-02");
    shopware.answers["/search/order"] = () => {
      throw Object.assign(new FetchError(`Shopware ${statusCode}`), { statusCode });
    };
    expect(await holidays()).toEqual([{ id: ID, start: "2027-01-02", end: "2027-01-02", orders, reservations: [] }]);
  });
});
