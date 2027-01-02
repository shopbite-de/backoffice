import { beforeEach, describe, expect, it } from "vitest";
import { FetchError } from "ofetch";
import type { ReservationDay } from "../shared/types/backoffice";
import {
  answerOf,
  awaitsAnswer,
  isBooked,
  isFinished,
  sameNumberLabel,
  takesTable,
} from "../shared/utils/reservations";
import { call, ID, logIn, NORD, pick, reset, shopware, SUED } from "./browser";

/* What guests ask for in the shop, on the server: the table at `requestOf` in server/utils/reservations.ts and the routes. */
const { stillWaiting, tablesNow, toReservation, toSettings } = await import("../server/utils/reservations");
type Row = Parameters<typeof toReservation>[0];

const BERLIN = "Europe/Berlin";
const at = (time: string, day = "2027-01-02") => Date.parse(`${day}T${time}:00+01:00`);
const T2 = "2".repeat(32);
const row = (change: Partial<Row> = {}): Row => ({
  id: ID,
  revision: 1,
  state: "requested",
  day: "2027-01-02",
  startsAt: "2027-01-02T20:00:00+01:00",
  endsAt: "2027-01-02T22:00:00+01:00",
  freedAt: null,
  createdAt: "2027-01-02T17:00:00+01:00",
  people: 4,
  name: "Anna Muster",
  phone: "+49 123 456789",
  note: null,
  tables: [{ id: T2, name: "T2", roomName: "Gastraum" }],
  stateChangedAt: null,
  stateChangedBy: null,
  steps: ["confirm", "decline", "move", "change"],
  request: { holdUntil: "2027-01-02T19:00:00+01:00", cancelledBy: null },
  ...change,
});
const expired: Partial<Row> = { state: "expired", steps: ["confirm", "decline"] };
const answered = (state: string, by: string | null, cancelledBy: string | null = null): Partial<Row> => ({
  state,
  revision: 2,
  stateChangedAt: "2027-01-02T18:31:00+01:00",
  stateChangedBy: by,
  steps: [],
  request: { holdUntil: null, cancelledBy },
});

describe("what a guest has asked for", () => {
  it.each<[string, Partial<Row>, string, string | null, boolean, string, string]>([
    ["18:00", {}, "asked", "Antwort bis 19:00", false, "", "confirm change decline"],
    ["18:30", {}, "asked", "Antwort bis 19:00", false, "", "confirm change decline"],
    ["18:31", {}, "asked", "Antwort bis 19:00", true, "", "confirm change decline"],
    ["18:59", {}, "asked", "Antwort bis 19:00", true, "", "confirm change decline"],
    ["19:10", expired, "unanswered", "Zeit vorbei", true, "", "confirm decline"],
    ["18:40", answered("confirmed", "theke"), "expected", null, false, "Zugesagt (theke, 18:31)", ""],
    ["18:40", answered("declined", "theke"), "declined", null, false, "Abgelehnt (theke, 18:31)", ""],
    ["18:40", answered("cancelled", null, "guest"), "cancelled", null, false, "Vom Gast storniert (18:31)", ""],
    ["18:40", answered("cancelled", "chef", "staff"), "cancelled", null, false, "Storniert (chef, 18:31)", ""],
  ])("%s %j: %s", (time, change, phase, hold, isUrgent, answer, steps) => {
    const seen = toReservation(row(change), at(time), BERLIN);
    expect([
      seen.phase,
      seen.request!.hold,
      seen.request!.isUrgent,
      answerOf(seen.request),
      seen.steps.join(" "),
    ]).toEqual([phase, hold, isUrgent, answer, steps]);
  });

  it("names the day of the visit and of the end of the hold time by the calendar of the restaurant", () => {
    const seen = (day: string, holdUntil: string) => {
      const { request } = toReservation(
        row({ day, startsAt: `${day}T20:00:00+01:00`, request: { holdUntil, cancelledBy: null } }),
        at("22:00"),
        BERLIN,
      );
      return [request!.day, request!.hold];
    };
    expect(seen("2027-01-02", "2027-01-02T23:00:00+01:00")).toEqual(["Heute", "Antwort bis 23:00"]);
    // "bis 23:30" would be read as the end of tomorrow's visit
    expect(seen("2027-01-03", "2027-01-02T23:30:00+01:00")).toEqual(["Morgen", "Antwort bis heute 23:30"]);
    expect(seen("2027-01-03", "2027-01-03T17:30:00+01:00")).toEqual(["Morgen", "Antwort bis morgen 17:30"]);
    expect(seen("2027-01-07", "2027-01-04T17:30:00+01:00")).toEqual(["Do.", "Antwort bis Mo. 17:30"]);
    expect(seen("2027-01-16", "2027-01-04T17:30:00+01:00")).toEqual(["Sa. 16.1.", "Antwort bis Mo. 17:30"]);
  });

  it("counts what is after midnight to the evening, for the visit, the end of the hold time and now", () => {
    const seen = (now: string, day: string, start: string, holdUntil: string) => {
      const startsAt = `${start}:00+01:00`;
      const endsAt = new Date(Date.parse(startsAt) + 90 * 60_000).toISOString();
      const request = { holdUntil: `${holdUntil}:00+01:00`, cancelledBy: null };
      const answer = toReservation(row({ day, startsAt, endsAt, request }), Date.parse(`${now}:00+01:00`), BERLIN);
      return [answer.request!.day, answer.request!.hold];
    };
    const tonight = ["2027-01-02", "2027-01-03T00:45", "2027-01-03T00:15"] as const;
    expect(seen("2027-01-02T23:30", ...tonight)).toEqual(["Heute", "Antwort bis 00:15"]);
    expect(seen("2027-01-03T00:05", ...tonight)).toEqual(["Heute", "Antwort bis 00:15"]);
    expect(seen("2027-01-01T23:30", ...tonight)).toEqual(["Morgen", "Antwort bis morgen 00:15"]);
    // another visit: its time to answer ends on the next day
    expect(seen("2027-01-02T23:30", "2027-01-03", "2027-01-03T12:00", "2027-01-03T00:30")).toEqual([
      "Morgen",
      "Antwort bis morgen 00:30",
    ]);
  });

  it("is news when the guest has cancelled, until the visit would begin", () => {
    const news = (time: string, change: Partial<Row>) => toReservation(row(change), at(time), BERLIN).request!.isNews;
    expect(news("19:59", answered("cancelled", null, "guest"))).toBe(true);
    expect(news("20:00", answered("cancelled", null, "guest"))).toBe(false);
    expect(news("19:59", answered("cancelled", "chef", "staff"))).toBe(false);
  });

  it("names other requests with the same number only while it waits, and none when the plugin does not say", () => {
    const seen = (change: Partial<Row>, sameNumber?: number) => {
      const { request } = row(change);
      const r = toReservation(row({ ...change, request: { ...request!, sameNumber } }), at("18:00"), BERLIN);
      return sameNumberLabel(r);
    };
    expect(seen({}, 2)).toBe("2 weitere Anfragen mit dieser Nummer");
    expect(seen(expired, 1)).toBe("1 weitere Anfrage mit dieser Nummer");
    expect([
      seen({}, 0),
      seen({}),
      seen({}, null as unknown as number),
      seen(answered("confirmed", "theke"), 2),
    ]).toEqual(["", "", "", ""]);
  });

  it("is nothing for a reservation that the staff has entered", () => {
    expect(toReservation(row({ state: "confirmed", request: undefined }), at("18:00"), BERLIN).request).toBeNull();
  });

  it("waits, holds its table and counts as a reservation by where it stands", () => {
    const seen = (time: string, change: Partial<Row>) => {
      const r = toReservation(row(change), at(time), BERLIN);
      return [awaitsAnswer(r), takesTable(r), isBooked(r), isFinished(r)];
    };
    expect(seen("18:00", {})).toEqual([true, true, false, false]);
    expect(seen("19:10", expired)).toEqual([true, false, false, false]);
    // the visit has begun, nobody can answer any more
    expect(seen("20:01", { ...expired, steps: [] })).toEqual([false, false, false, true]);
    expect(seen("18:40", answered("declined", "theke"))).toEqual([false, false, false, true]);
    expect(seen("18:40", answered("confirmed", "theke"))).toEqual([false, true, true, false]);
  });

  it("holds its table in the list of tables, and no longer when its time has run out", () => {
    const plan = {
      revision: 1,
      rooms: [
        {
          ...{ id: "r".repeat(32), name: "Gastraum", active: true },
          tables: [{ id: T2, name: "T2", minPeople: 2, maxPeople: 4, active: true, upcoming: 1 }],
        },
      ],
    };
    const said = (change: Partial<Row>) => tablesNow(plan, [row(change)], at("18:00"), BERLIN)[0]!.said;
    expect(said({})).toBe("frei bis 20:00");
    expect(said(expired)).toBe("frei");
  });
});

describe("those that wait", () => {
  const ask = (name: string, change: Partial<Row>) => row({ id: name.repeat(32), name, ...change });
  const until = (time: string) => ({ request: { holdUntil: `2027-01-02T${time}:00+01:00`, cancelledBy: null } });
  it("stand by when their table is given back, those whose time has run out below", () => {
    const list = [
      ask("a", { ...until("20:00") }),
      ask("b", { ...until("18:30") }),
      ask("c", { ...expired, startsAt: "2027-01-05T20:00:00+01:00" }),
      ask("d", expired),
    ];
    expect(stillWaiting(list, [])!.map((r) => r.name)).toEqual(["b", "a", "d", "c"]);
  });
  it("are as the days say, which were read later", () => {
    const known = [ask("a", answered("confirmed", "theke")), ask("b", { revision: 2, people: 6 })];
    expect(stillWaiting([ask("a", {}), ask("b", {})], known)!.map((r) => [r.name, r.people])).toEqual([["b", 6]]);
    expect(stillWaiting(null, known)).toBeNull();
  });
});

describe("the routes", () => {
  const PLUGIN = `/_action/shopbite/reservations/${NORD}`;
  const day = (reservations: Row[]) => () => ({
    days: ["2027-01-01", "2027-01-02"].map((d) => ({ day: d, holiday: false, services: [] })),
    reservations,
  });
  const refuse =
    (status: number, code: string, meta = {}) =>
    () => {
      const data = { errors: [{ status: String(status), code, detail: "English", meta }] };
      throw Object.assign(new FetchError("refused"), { statusCode: status, status, data });
    };
  const read = async (query = "") =>
    (await call("GET", `/api/reservations/day${query}`, { branch: NORD })).json as ReservationDay;
  beforeEach(async () => {
    reset();
    await logIn("chef");
    await pick(NORD);
  });

  it("the day has what waits, whatever its day, and what became of those the page has shown", async () => {
    const other = "e".repeat(32);
    const later = "f".repeat(32);
    shopware.answers[`${PLUGIN}/requests`] = () => ({ reservations: [row({ id: later, day: "2027-01-09" })] });
    shopware.answers[PLUGIN] = day([row({ id: other, ...answered("declined", "theke") })]);
    const now = await read(`?asked=${other}@2027-01-05&asked=${later}@2027-01-09&asked=${ID}@2027-01-05`);
    expect(now.requests!.map((r) => r.id)).toEqual([later]);
    // the third one is nowhere any more
    expect(now.answered.map((r) => [r.id, r.phase])).toEqual([[other, "declined"]]);
  });
  it("asks for no other day while nothing has gone", async () => {
    shopware.answers[`${PLUGIN}/requests`] = () => ({ reservations: [row()] });
    shopware.requests = [];
    await read(`?asked=${ID}@2027-01-02`);
    expect(shopware.requests.filter((r) => r === `GET ${PLUGIN}`)).toHaveLength(1);
  });
  it("what is asked in other words is left out", async () => {
    shopware.answers[`${PLUGIN}/requests`] = () => ({ reservations: [] });
    expect((await read("?asked=../../x@1&asked=")).answered).toEqual([]);
  });
  it("the number for the navigation comes without guest data", async () => {
    shopware.answers[`${PLUGIN}/requests`] = () => ({ reservations: [row()] });
    const { json } = await call("GET", "/api/reservations/requests", { branch: NORD });
    expect(json).toEqual({ ids: [ID] });
  });

  it("confirms with the revision, at another table when it is named, and declines", async () => {
    const got: object[] = [];
    const done = (state: string) => (body: object) => (got.push(body), row(answered(state, "chef")));
    shopware.answers[`${PLUGIN}/${ID}/confirm`] = done("confirmed");
    shopware.answers[`${PLUGIN}/${ID}/decline`] = done("declined");
    const step = (name: string, body: object) =>
      call("POST", `/api/reservations/${ID}/${name}`, { branch: NORD, body });
    expect((await step("confirm", { revision: 1 })).status).toBe(200);
    expect((await step("confirm", { revision: 1, tableIds: [T2] })).status).toBe(200);
    expect((await step("decline", { revision: 1 })).json.phase).toBe("declined");
    expect((await step("decline", { revision: 1, tableIds: [T2] })).status).toBe(400);
    expect(got).toEqual([{ revision: 1 }, { revision: 1, tableIds: [T2] }, { revision: 1 }]);
  });
  it("a second answer is refused with what the first one was", async () => {
    const meta = { reservation: row(answered("declined", "theke")) };
    shopware.answers[`${PLUGIN}/${ID}/confirm`] = refuse(409, "SHOPBITE__RESERVATION_CHANGED", meta);
    const { json } = await call("POST", `/api/reservations/${ID}/confirm`, { branch: NORD, body: { revision: 1 } });
    expect(json.statusMessage).toBe("Nicht zugesagt. Abgelehnt (theke, 18:31).");
    expect(json.data).toMatchObject({ reason: "changed", reservation: { phase: "declined" } });
  });
  it("a request that was only changed is decided anew", async () => {
    const meta = { reservation: row({ revision: 2 }) };
    shopware.answers[`${PLUGIN}/${ID}/decline`] = refuse(409, "SHOPBITE__RESERVATION_CHANGED", meta);
    const { json } = await call("POST", `/api/reservations/${ID}/decline`, { branch: NORD, body: { revision: 1 } });
    expect(json.statusMessage).toMatch(/bitte noch einmal entscheiden/);
  });

  const settings = {
    reservations: "online",
    features: ["freeTimes", "walkIn", "restore", "resume", "requests"],
    durations: [],
    deleteAfterDays: 30,
    deletion: { lastRunAt: null, overdue: false },
    minimumNoticeMinutes: 90,
    daysAhead: 30,
    lastArrivalMinutes: 45,
    largestOnlineGroup: 6,
    holdMinutes: 60,
  };
  it("the settings for guests are there with the book, and only with a plugin that knows them", () => {
    const online = {
      isOn: true,
      minimumNoticeMinutes: 90,
      daysAhead: 30,
      lastArrivalMinutes: 45,
      largestOnlineGroup: 6,
      holdMinutes: 60,
    };
    expect(toSettings(settings, BERLIN)).toMatchObject({ mode: "book", online });
    expect(toSettings({ ...settings, reservations: "book" }, BERLIN).online).toEqual({ ...online, isOn: false });
    expect(toSettings({ ...settings, reservations: "off" }, BERLIN)).toMatchObject({ mode: "off", online: null });
    const older = { ...settings, reservations: "book", features: settings.features.slice(0, 4) };
    expect(toSettings(older, BERLIN)).toMatchObject({ mode: "book", online: null });
  });
  it("the management switches them on and sets them, within the limits of the plugin", async () => {
    let got: object = {};
    shopware.answers[`${PLUGIN}/settings`] = (body) => ((got = body), settings);
    const patch = (body: object) => call("PATCH", "/api/reservations/setup/settings", { branch: NORD, body });
    expect((await patch({ mode: "online" })).json.online.isOn).toBe(true);
    expect(got).toEqual({ reservations: "online" });
    expect((await patch({ holdMinutes: 60, largestOnlineGroup: 6 })).status).toBe(200);
    expect(got).toEqual({ holdMinutes: 60, largestOnlineGroup: 6 });
    for (const wrong of [
      { holdMinutes: 14 },
      { minimumNoticeMinutes: 59 },
      { daysAhead: 366 },
      { lastArrivalMinutes: 721 },
      { largestOnlineGroup: 0 },
    ])
      expect((await patch(wrong)).status).toBe(400);
  });
  it("messages to guests are there with the book, and only with a plugin that knows them", async () => {
    const features = [...settings.features, "push"];
    const messages = (change: object) => toSettings({ ...settings, features, push: true, ...change }, BERLIN).messages;
    expect(messages({})).toBe(true);
    expect(messages({ push: false })).toBe(false);
    // who asked before the requests were switched off can still have them
    expect(messages({ reservations: "book" })).toBe(true);
    expect(messages({ reservations: "off" })).toBeNull();
    expect(messages({ features: settings.features, push: undefined })).toBeNull();
    // 1.22.0 sends none when the staff cancels
    const tells = (names: string[]) => toSettings({ ...settings, features: names, push: true }, BERLIN).tellsCancelled;
    expect([tells(features), tells([...features, "pushCancelled"])]).toEqual([false, true]);

    let got: object = {};
    shopware.answers[`${PLUGIN}/settings`] = (body) => ((got = body), { ...settings, features, ...body });
    const patch = (body: object) => call("PATCH", "/api/reservations/setup/settings", { branch: NORD, body });
    for (const isOn of [true, false]) {
      expect((await patch({ messages: isOn })).json.messages).toBe(isOn);
      expect(got).toEqual({ push: isOn });
    }
    // every other save sends nothing that an older plugin refuses
    await patch({ deleteAfterDays: 14 });
    expect(got).toEqual({ deleteAfterDays: 14 });
    expect((await patch({ messages: "yes" })).status).toBe(400);
  });
  it("staff of a branch answers there, reads no other one and changes no settings", async () => {
    reset();
    shopware.bound = [NORD];
    shopware.privileges = ["order:read", "shopbite_reservation_desk:read", "shopbite_reservation_desk:update"];
    await logIn("theke");
    shopware.answers[`${PLUGIN}/requests`] = () => ({ reservations: [row()] });
    expect((await call("GET", "/api/reservations/requests", { branch: NORD })).json.ids).toEqual([ID]);
    expect((await call("GET", "/api/reservations/requests", { branch: SUED })).status).toBe(412);
    for (const body of [{ mode: "online" }, { messages: true }])
      expect((await call("PATCH", "/api/reservations/setup/settings", { branch: NORD, body })).status).toBe(403);
  });

  it("when they cannot be read the day comes all the same, with what the day says of those on the page", async () => {
    shopware.answers[`${PLUGIN}/requests`] = refuse(500, "0");
    shopware.answers[PLUGIN] = day([row()]);
    const { status, json } = await call("GET", `/api/reservations/day?asked=${ID}@2027-01-02`, { branch: NORD });
    expect([status, json.requests, json.requestsAre]).toEqual([200, null, "failed"]);
    expect(json.answered.map((r: { id: string }) => r.id)).toEqual([ID]);
    // the number in the navigation stays as it was
    expect((await call("GET", "/api/reservations/requests", { branch: NORD })).status).toBeGreaterThanOrEqual(500);
  });
  it("says when the plugin has not named all of them", async () => {
    shopware.answers[`${PLUGIN}/requests`] = () => ({ truncated: true, reservations: [row()] });
    expect((await read()).requestsAre).toBe("cut");
    shopware.answers[`${PLUGIN}/requests`] = () => ({ truncated: false, reservations: [row()] });
    expect((await read()).requestsAre).toBe("known");
  });

  it("with an older plugin there are none, and it is not asked again with every reading", async () => {
    shopware.answers[`${PLUGIN}/requests`] = refuse(404, "0");
    shopware.requests = [];
    expect((await read()).requests).toBeNull();
    expect((await read()).requests).toBeNull();
    expect(shopware.requests.filter((r) => r.endsWith("/requests"))).toHaveLength(1);
  });
});
