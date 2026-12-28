import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSchedule } from "../server/utils/openingStatus";
import { endOfTonight } from "../server/utils/orderingPause";

/*
 * "Bis heute Abend" through the settings routes: the server turns it into the plugin's
 * `orderingPausedUntil`, and the browser only gets a ready text for the end.
 */
const channel = { id: "c".repeat(32), timeZone: "Europe/Berlin" };
const PATH = `/_action/shopbite/settings/${channel.id}`;
const UNTIL = "2026-11-16T21:00:00+00:00"; // Monday 22:00 in Berlin
const monday = { dayOfWeek: 1, openingTime: "11:00", closingTime: "22:00" };

let body: unknown = {};
let plugin: Record<string, unknown> = {};
let refuse: { statusCode: number; statusMessage: string } | null = null;
let hoursError: { statusCode: number; statusMessage: string } | null = null;
const calls: { path: string; options?: { method?: string; body?: unknown } }[] = [];
let holidays: { start: string; end: string }[] = [];
const purges: unknown[] = [];

vi.useFakeTimers({ now: new Date("2026-11-16T18:00:00+01:00"), toFake: ["Date"] });
afterAll(() => void vi.useRealTimers());

const refusal = (input: { statusCode: number; statusMessage: string }) =>
  Object.assign(new Error(input.statusMessage), input);
const FORBIDDEN = { statusCode: 403, statusMessage: "Dafür fehlt dieser Anmeldung die Berechtigung" };
vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
vi.stubGlobal("createError", refusal);
vi.stubGlobal("readValidBody", async (_event: unknown, schema: { parse: (v: unknown) => unknown }) =>
  schema.parse(body),
);
vi.stubGlobal("isError", () => true);
vi.stubGlobal("toH3Error", (error: unknown) => error);
vi.stubGlobal("inTime", (_ms: number, work: (signal: AbortSignal) => unknown) => work(new AbortController().signal));
vi.stubGlobal("endOfTonight", endOfTonight);
vi.stubGlobal("loadSchedule", loadSchedule);
vi.stubGlobal("toShopSettings", (await import("../server/utils/settings")).toShopSettings);
vi.stubGlobal("currentSalesChannel", async () => channel);
vi.stubGlobal("adminApi", async (_event: unknown, path: string, options?: { method?: string; body?: unknown }) => {
  if (path.startsWith("/_proxy/")) {
    expect(path).toMatch(new RegExp(`^/_proxy/store-api/${channel.id}/shopbite/(business-hour|holiday)$`));
    if (hoursError) throw refusal(hoursError);
    return path.endsWith("/holiday") ? { holidays } : { businessHours: [monday] };
  }
  calls.push({ path, options });
  if (refuse) throw refusal(refuse);
  return plugin;
});
vi.stubGlobal("purgeStorefronts", async (_event: unknown, target: unknown) => {
  purges.push(target);
});

type Handler = (event: never) => Promise<unknown>;
const get = (await import("../server/api/settings/index.get")).default as Handler;
const patch = (await import("../server/api/settings/index.patch")).default as Handler;
const event = {} as never;

beforeEach(() => {
  calls.length = 0;
  purges.length = 0;
  vi.setSystemTime(new Date("2026-11-16T18:00:00+01:00"));
  body = { pauseUntilTonight: true };
  refuse = null;
  hoursError = null;
  holidays = [];
  plugin = { orderingOpen: true, orderingPausedUntil: null, shippingMethods: [] };
});

describe("GET /api/settings", () => {
  it("offers the button while the shop is open", async () => {
    expect(await get(event)).toMatchObject({ orderingOpen: true, pausedUntil: null, canPauseUntilTonight: true });
  });

  it("offers no button with a plugin that has no timed pause", async () => {
    plugin = { orderingOpen: true, shippingMethods: [] };
    expect(await get(event)).toMatchObject({ orderingOpen: true, pausedUntil: null, canPauseUntilTonight: false });
  });

  it("offers no button to a role that may not read the opening hours, the rest stays", async () => {
    hoursError = FORBIDDEN;
    expect(await get(event)).toMatchObject({ orderingOpen: true, canPauseUntilTonight: false });
  });

  it("keeps the button when the opening hours fail for another reason", async () => {
    hoursError = { statusCode: 502, statusMessage: "Shopware ist gerade nicht erreichbar" };
    expect(await get(event)).toMatchObject({ orderingOpen: true, canPauseUntilTonight: true });
  });

  it.each([
    ["a holiday", () => (holidays = [{ start: "2026-11-16T12:00:00Z", end: "2026-11-16T12:00:00Z" }])],
    ["a closing day", () => vi.setSystemTime(new Date("2026-11-17T12:00:00+01:00"))],
    ["after closing", () => vi.setSystemTime(new Date("2026-11-16T22:30:00+01:00"))],
  ])("offers no button without an evening to wait for: %s", async (_name, arrange) => {
    arrange();
    expect(await get(event)).toMatchObject({ orderingOpen: true, canPauseUntilTonight: false });
  });

  it("gives the end of a running pause in the shop's time zone, never the raw time", async () => {
    plugin = { orderingOpen: false, orderingPausedUntil: UNTIL, shippingMethods: [] };
    expect(await get(event)).toEqual({
      channelId: channel.id,
      orderingOpen: false,
      pausedUntil: "22:00",
      canPauseUntilTonight: false,
      opening: { open: true, reason: null, next: null, takesOrders: true, validForSeconds: 600 },
      // it ends with today's service, so nothing opens by itself then
      afterPause: { open: false, next: "Montag, 23.11. um 11:00 Uhr" },
      shippingMethods: [],
    });
  });

  it("shows a pause without an end as before", async () => {
    plugin = { orderingOpen: false, orderingPausedUntil: null, shippingMethods: [] };
    expect(await get(event)).toMatchObject({ orderingOpen: false, pausedUntil: null, canPauseUntilTonight: false });
  });
});

describe("PATCH /api/settings", () => {
  it("sends the end of today's opening hours, empties the layout data and answers with the new state", async () => {
    plugin = { orderingOpen: false, orderingPausedUntil: UNTIL, shippingMethods: [] };
    expect(await patch(event)).toMatchObject({ orderingOpen: false, pausedUntil: "22:00" });
    expect(calls).toEqual([
      { path: PATH, options: { method: "PATCH", body: { orderingPausedUntil: "2026-11-16T21:00:00.000Z" } } },
    ]);
    expect(purges).toEqual([{ layout: true }]);
  });

  it.each([true, false])("passes orderingOpen %s on alone", async (orderingOpen) => {
    body = { orderingOpen };
    await patch(event);
    expect(calls[0]!.options?.body).toEqual({ orderingOpen });
  });

  it.each([
    ["together with the switch", { pauseUntilTonight: true, orderingOpen: false }],
    ["false", { pauseUntilTonight: false }],
  ])("rejects a pause %s", async (_name, input) => {
    body = input;
    await expect(patch(event)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it("lasts until midnight when a page from before the holiday still asks for it", async () => {
    holidays = [{ start: "2026-11-14T12:00:00Z", end: "2026-11-16T12:00:00Z" }];
    await patch(event);
    expect(calls[0]!.options?.body).toEqual({ orderingPausedUntil: "2026-11-16T23:00:00.000Z" });
  });

  it("never takes the end from the browser", async () => {
    body = { pauseUntilTonight: true, orderingPausedUntil: "2026-11-17T10:00:00Z" };
    await patch(event);
    expect(calls[0]!.options?.body).toEqual({ orderingPausedUntil: "2026-11-16T21:00:00.000Z" });
  });

  it("says so when somebody already paused without an end (409)", async () => {
    refuse = { statusCode: 409, statusMessage: "Shopware hat die Anfrage abgelehnt" };
    await expect(patch(event)).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: "Der Shop war schon pausiert, bis ihn jemand wieder öffnet.",
    });
    expect(purges).toEqual([]);
  });

  it("writes nothing when the opening hours cannot be read", async () => {
    hoursError = FORBIDDEN;
    await expect(patch(event)).rejects.toMatchObject({ statusCode: 403 });
    expect(calls).toEqual([]);
    expect(purges).toEqual([]);
  });
});
