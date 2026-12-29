import { FetchError } from "ofetch";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RoomPlan } from "../shared/types/backoffice";
import { call, ID, logIn, NORD, pick, reset, shopware } from "./browser";

/* The reservation book on the server: the tables in server/utils/reservations.ts, and the routes in front of the plugin. */
const { isAsSent, phaseOf, tablesNow, toReservation, toReservationDay, toTimes, todayOf } =
  await import("../server/utils/reservations");
const { stretches } = await import("../server/utils/holidays");
type Row = Parameters<typeof toReservation>[0];
type Day = Parameters<typeof toTimes>[0];

const BERLIN = "Europe/Berlin";
const at = (time: string, day = "2027-01-02") => Date.parse(`${day}T${time}:00+01:00`);
const T1 = "1".repeat(32);
const T2 = "2".repeat(32);
const STEPS = ["cancel", "seat", "no-show", "free", "change"];
const row = (change: Partial<Row> = {}): Row => ({
  id: ID,
  revision: 1,
  state: "confirmed",
  day: "2027-01-02",
  startsAt: "2027-01-02T19:00:00+01:00",
  endsAt: "2027-01-02T21:00:00+01:00",
  freedAt: null,
  createdAt: "2026-12-29T12:00:00+01:00",
  people: 4,
  name: "Anna Muster",
  phone: "+49 123 456789",
  note: null,
  tables: [{ id: T2, name: "T2", roomName: "Gastraum" }],
  stateChangedAt: null,
  stateChangedBy: null,
  steps: STEPS,
  ...change,
});
const seated = { state: "seated" };
const plan: RoomPlan = {
  revision: 1,
  rooms: [
    {
      id: "r".repeat(32),
      name: "Gastraum",
      active: true,
      tables: [
        { id: T1, name: "T1", minPeople: 1, maxPeople: 2, active: true, upcoming: 0 },
        { id: T2, name: "T2", minPeople: 2, maxPeople: 4, active: true, upcoming: 1 },
      ],
    },
  ],
};

describe("where a reservation stands, and its steps", () => {
  it.each<[string, Partial<Row>, string, string, string]>([
    ["17:59", {}, "expected", "", "seat change cancel"],
    ["18:01", {}, "expected", "In 59 Min.", "seat change cancel"],
    ["18:59", {}, "expected", "In 1 Min.", "seat change cancel"],
    ["19:00", {}, "due", "Jetzt erwartet", "seat change no-show cancel"],
    ["19:09", {}, "due", "Jetzt erwartet", "seat change no-show cancel"],
    ["19:10", {}, "late", "Seit 10 Min. überfällig", "seat no-show change cancel"],
    // entered as "Jetzt" at 19:12, on the quarter before
    ["19:12", { createdAt: "2027-01-02T19:12:30+01:00" }, "due", "Jetzt erwartet", "seat change no-show cancel"],
    [
      "19:23",
      { createdAt: "2027-01-02T19:12:30+01:00" },
      "late",
      "Seit 10 Min. überfällig",
      "seat no-show change cancel",
    ],
    ["20:05", {}, "late", "Seit 1 Std. 5 Min. überfällig", "seat no-show change cancel"],
    ["21:00", {}, "missed", "Zeit vorbei, nicht abgehakt", "no-show seat change cancel"],
    ["18:30", seated, "seated", "Am Tisch bis etwa 21:00", "free change no-show"],
    ["20:59", seated, "seated", "Am Tisch bis etwa 21:00", "free change no-show"],
    ["21:00", seated, "over", "Länger als geplant (21:00)", "free change no-show"],
    ["23:59", seated, "over", "Länger als geplant (21:00)", "free change no-show"],
    ["20:55", { ...seated, freedAt: "2027-01-02T20:50:00+01:00" }, "gone", "Gegangen um 20:50", ""],
    ["19:30", { state: "no_show", stateChangedBy: "Tom Theke" }, "noShow", "Nicht gekommen (Tom Theke)", "seat"],
    [
      "19:30",
      { state: "cancelled", stateChangedAt: "2027-01-02T12:00:00+01:00", stateChangedBy: "Tom Theke" },
      "cancelled",
      "Storniert am Samstag, 2. Januar um 12:00 Uhr (Tom Theke)",
      "",
    ],
    [
      "19:30",
      { state: "requested" },
      "other",
      "Unbekannter Stand, bitte das Backoffice aktualisieren",
      "seat free change no-show cancel",
    ],
  ])("%s %j: %s", (time, change, phase, said, steps) => {
    const seen = toReservation(row(change), at(time), BERLIN);
    expect([seen.phase, seen.said, seen.steps.join(" ")]).toEqual([phase, said, steps]);
  });

  it("three hours after the planned end nobody sits there any more", () => {
    expect(phaseOf(row(seated), at("00:00", "2027-01-03"))).toBe("gone");
  });
  it("shows no step that the plugin does not name", () => {
    expect(toReservation(row({ steps: ["cancel"] }), at("19:20"), BERLIN).steps).toEqual(["cancel"]);
    expect(toReservation(row({ steps: ["confirm"] }), at("19:20"), BERLIN).steps).toEqual([]);
  });
  it("seats nobody more than twelve hours ahead", () => {
    expect(toReservation(row(), at("06:59"), BERLIN).steps).toEqual(["change", "cancel"]);
    expect(toReservation(row(), at("07:00"), BERLIN).steps[0]).toBe("seat");
  });
  it("says what the time alone does not: after midnight, and which of two hours of the clock change", () => {
    const seen = (day: string, startsAt: string) => {
      const { time, timeNote, clock, dayLabel } = toReservation(row({ day, startsAt }), at("12:00"), BERLIN);
      return [time, timeNote, clock, dayLabel];
    };
    expect(seen("2027-01-02", "2027-01-02T19:00:00+01:00")).toEqual(["19:00", null, "19:00", "Samstag, 2. Januar"]);
    expect(seen("2027-01-01", "2027-01-02T03:15:00+01:00")).toEqual([
      "03:15",
      "nach Mitternacht",
      "27:15",
      "Freitag, 1. Januar",
    ]);
    const night = (offset: string) => seen("2027-10-30", `2027-10-31T02:15:00${offset}`);
    expect(night("+02:00")[1]).toBe("nach Mitternacht, Sommerzeit");
    expect(night("+01:00")[1]).toBe("nach Mitternacht, Winterzeit");
  });
  it("speaks in the restaurant's time zone and gives the start back as an instant", () => {
    const seen = toReservation(row(), at("12:00"), "Europe/London");
    expect([seen.time, seen.until, seen.startsAt]).toEqual(["18:00", "20:00", "2027-01-02T18:00:00.000Z"]);
  });
});

const service = (opensAt: string, closesAt: string) => ({ opensAt, closesAt });
const night: Day = {
  day: "2027-01-01",
  holiday: false,
  services: [service("2027-01-01T18:00:00+01:00", "2027-01-02T02:00:00+01:00")],
};
describe("which day is today", () => {
  it.each([
    ["while last night's service runs", night, "01:59", "2027-01-01"],
    ["when it has closed", night, "02:00", "2027-01-02"],
    ["when that day was a holiday", { ...night, holiday: true }, "01:00", "2027-01-02"],
    ["without services", { ...night, services: [] }, "01:00", "2027-01-02"],
  ])("%s", (_name, yesterday, time, today) => {
    expect(todayOf(yesterday, at(time), BERLIN)).toBe(today);
  });
});

describe("the tables at this moment", () => {
  const t2 = (time: string, ...rows: Partial<Row>[]) =>
    tablesNow(plan, rows.map(row), at(time), BERLIN).find((t) => t.id === T2);
  it.each<[string, Partial<Row>[], string, string]>([
    ["18:00", [{}], "free", "frei bis 19:00"],
    ["19:00", [{}], "reserved", "reserviert seit 19:00"],
    ["18:30", [seated], "seated", "besetzt bis 21:00"],
    ["21:10", [seated], "over", "noch besetzt, geplant bis 21:00"],
    ["19:30", [{ ...seated, freedAt: "2027-01-02T19:20:00+01:00" }], "free", "frei"],
    ["19:30", [{ state: "cancelled" }, { state: "no_show" }], "free", "frei"],
    ["21:10", [{}], "free", "frei"],
  ])("%s", (time, rows, use, said) => {
    expect(t2(time, ...rows)).toMatchObject({ use, said });
  });
  it("the guests who sit there count before those who wait for it", () => {
    const next = { startsAt: "2027-01-02T21:00:00+01:00", endsAt: "2027-01-02T23:00:00+01:00", name: "Nächste" };
    expect(t2("21:05", next, { ...seated, name: "Lang" })).toMatchObject({ use: "over", guest: "Lang" });
  });
  it("a table that is switched off shows only while it is taken", () => {
    const off = structuredClone(plan);
    off.rooms[0]!.tables[1]!.active = false;
    expect(tablesNow(off, [], at("19:00"), BERLIN).map((t) => t.name)).toEqual(["T1"]);
    expect(tablesNow(off, [row(seated)], at("19:00"), BERLIN).map((t) => t.name)).toEqual(["T1", "T2"]);
  });
});

it("guests of yesterday who still have their table come with today", () => {
  const days = ["2027-01-01", "2027-01-02"].map((day) => ({
    day,
    holiday: false,
    services: [service(`${day}T00:00:00+01:00`, `${day}T23:59:00+01:00`)],
  }));
  const last = { day: "2027-01-01", startsAt: "2027-01-01T23:30:00+01:00", endsAt: "2027-01-02T01:30:00+01:00" };
  const answer = {
    days,
    reservations: [row({ ...last, ...seated, name: "Spät" }), row({ ...last, state: "cancelled" }), row()],
  };
  const today = toReservationDay(answer, "2027-01-02", "2027-01-02", plan, at("00:15"), BERLIN);
  expect(today.reservations.map((r) => [r.name, r.fromYesterday])).toEqual([
    ["Spät", true],
    ["Anna Muster", false],
  ]);
  expect(today).toMatchObject({
    isToday: true,
    label: "Samstag, 2. Januar",
    hours: "00:00 bis 23:59",
    previous: "2027-01-01",
  });
  const before = toReservationDay(answer, "2027-01-01", "2027-01-02", null, at("00:15"), BERLIN);
  expect(before.reservations).toHaveLength(2);
  expect(before.tables).toEqual([]);
});

it("names the hours of a day in their order", () => {
  const evening = service("2027-01-02T17:00:00+01:00", "2027-01-02T23:30:00+01:00");
  const noon = service("2027-01-02T11:30:00+01:00", "2027-01-02T14:30:00+01:00");
  const day = { day: "2027-01-02", holiday: false, services: [evening, noon] };
  const answer = { days: [day], reservations: [] };
  expect(toReservationDay(answer, day.day, day.day, null, at("10:00"), BERLIN).hours).toBe(
    "11:30 bis 14:30 und 17:00 bis 23:30",
  );
});

describe("the times to choose from", () => {
  const labels = (day: Day, now: number) => toTimes(day, "2027-01-02", now, BERLIN).times.map((t) => t.label);
  it("begin with the opening, go on every quarter of an hour, and end before the closing", () => {
    const day = { ...night, services: [service("2027-01-01T17:20:00+01:00", "2027-01-01T18:00:00+01:00")] };
    expect(labels(day, at("12:00", "2027-01-01"))).toEqual(["17:20", "17:30", "17:45"]);
  });
  it("say which are after midnight, and leave out those that have passed", () => {
    expect(labels(night, at("01:20"))).toEqual(["01:30 (nach Mitternacht)", "01:45 (nach Mitternacht)"]);
  });
  it("offer this moment while the restaurant is open, on the quarter it is in", () => {
    const now = (time: string) => toTimes(night, "2027-01-01", at(time), BERLIN).now;
    expect(now("01:20")).toEqual({ startsAt: "2027-01-02T00:15:00.000Z", label: "Jetzt (01:15)" });
    expect(now("01:15")!.startsAt).toBe("2027-01-02T00:15:00.000Z");
    expect(now("01:29")!.startsAt).toBe("2027-01-02T00:15:00.000Z");
    // never before the opening, the plugin would refuse it
    const odd = { ...night, services: [service("2027-01-01T17:20:00+01:00", "2027-01-01T18:00:00+01:00")] };
    expect(toTimes(odd, "2027-01-01", at("17:25", "2027-01-01"), BERLIN).now!.label).toBe("Jetzt (17:20)");
    expect(toTimes(night, "2027-01-01", at("17:00", "2027-01-01"), BERLIN).now).toBeNull();
  });
  it("say why there are none", () => {
    const before = at("12:00", "2027-01-01");
    expect(toTimes({ ...night, holiday: true }, "2027-01-01", before, BERLIN)).toMatchObject({
      closed: "holiday",
      times: [],
    });
    expect(toTimes({ ...night, services: [] }, "2027-01-01", before, BERLIN).closed).toBe("closed");
    expect(toTimes(night, "2027-01-01", at("03:00"), BERLIN).closed).toBe("over");
    expect(toTimes(night, "2027-01-02", at("03:00"), BERLIN).closed).toBe("past");
    expect(toTimes(night, "2027-01-01", before, BERLIN).closed).toBeNull();
  });
  it("tell the hour apart that the clock change brings twice, and leave out the one it takes", () => {
    const back = {
      day: "2027-10-30",
      holiday: false,
      services: [service("2027-10-31T01:45:00+02:00", "2027-10-31T03:15:00+01:00")],
    };
    const autumn = toTimes(back, "2027-10-30", at("12:00", "2027-10-30"), BERLIN).times.map((t) => t.label);
    expect(autumn).toHaveLength(10);
    expect(autumn[1]).toBe("02:00 (nach Mitternacht, Sommerzeit)");
    expect(autumn[5]).toBe("02:00 (nach Mitternacht, Winterzeit)");
    expect(new Set(autumn).size).toBe(10);
    const on = {
      day: "2027-03-27",
      holiday: false,
      services: [service("2027-03-28T01:30:00+01:00", "2027-03-28T03:30:00+02:00")],
    };
    const spring = toTimes(on, "2027-03-27", at("12:00", "2027-03-27"), BERLIN).times.map((t) => t.label.slice(0, 5));
    expect(spring).toEqual(["01:30", "01:45", "03:00", "03:15"]);
  });
});

describe("an entry that is sent again", () => {
  const sent = {
    attemptId: "a".repeat(32),
    people: 4,
    startsAt: "2027-01-02T18:00:30.000Z",
    name: " Anna  Muster",
    phone: "+49 123 456789",
    note: null,
    tableIds: [T2],
  };
  it("is as sent when the plugin has only cleaned it", () => {
    expect(isAsSent(sent, row())).toBe(true);
    expect(isAsSent({ ...sent, tableIds: undefined }, row())).toBe(true);
  });
  it.each([
    ["people", { people: 5 }, {}],
    ["time", { startsAt: "2027-01-02T18:15:00Z" }, {}],
    ["name", { name: "Anna Master" }, {}],
    ["phone", { phone: null }, {}],
    ["note", { note: "Fenster" }, {}],
    ["table", { tableIds: [T1] }, {}],
    ["somebody has cancelled it meanwhile", {}, { state: "cancelled" }],
  ])("is not when it differs: %s", (_name, change, stored) => {
    expect(isAsSent({ ...sent, ...change }, row(stored))).toBe(false);
  });
});

describe("the routes", () => {
  const PLUGIN = `/_action/shopbite/reservations/${NORD}`;
  const refuse =
    (status: number, code: string, meta: object = {}) =>
    () => {
      throw Object.assign(new FetchError("Shopware"), {
        statusCode: status,
        status,
        data: { errors: [{ status: String(status), code, detail: "English", meta }] },
      });
    };
  const entry = {
    attemptId: "a".repeat(32),
    people: 4,
    startsAt: "2027-01-02T18:00:00Z",
    name: "Anna Muster",
    phone: "",
    note: "",
    tableIds: [T2],
  };
  const enter = (body: object = entry) => call("POST", "/api/reservations", { branch: NORD, body });
  const step = (name: string, body: object = { revision: 1 }) =>
    call("POST", `/api/reservations/${ID}/${name}`, { branch: NORD, body });

  beforeEach(async () => {
    reset();
    await logIn();
    await pick(NORD);
    shopware.writes = [];
  });

  it("hands an entry on with its attemptId and nothing instead of an empty phone", async () => {
    let got: object = {};
    shopware.answers[PLUGIN] = (body) => ((got = body), row({ phone: null }));
    const { status, json } = await enter();
    expect(status).toBe(200);
    expect(got).toEqual({ ...entry, phone: null, note: null });
    expect(json).toMatchObject({ asSent: true, reservation: { id: ID, name: "Anna Muster", time: "19:00" } });
  });

  it("names the free tables when the table was given away meanwhile", async () => {
    shopware.answers[PLUGIN] = refuse(409, "SHOPBITE__RESERVATION_TABLE_TAKEN", {
      tableIds: [T2],
      suggestedTableIds: [T1],
      freeTables: [
        { id: T1, name: "T1", roomName: "Gastraum", minPeople: 1, maxPeople: 2, fits: false, stillSeated: ID },
      ],
    });
    const { status, json } = await enter();
    expect(status).toBe(409);
    expect(json.data).toEqual({
      reason: "taken",
      tableIds: [T2],
      free: {
        suggested: [T1],
        tables: [{ id: T1, name: "T1", room: "Gastraum", minPeople: 1, maxPeople: 2, fits: false, stillSeated: true }],
      },
    });
    expect(json.statusMessage).toBe("Dieser Tisch ist zu dieser Zeit schon vergeben.");
  });

  it("shows the present reservation when somebody else was faster", async () => {
    shopware.answers[`${PLUGIN}/${ID}/seat`] = refuse(409, "SHOPBITE__RESERVATION_CHANGED", {
      reservation: row({ revision: 2, state: "cancelled" }),
    });
    const { status, json } = await step("seat");
    expect([status, json.data.reason, json.data.reservation.phase]).toEqual([409, "changed", "cancelled"]);
  });

  it.each([
    [400, "SHOPBITE__RESERVATION_CLOSED", "time"],
    [400, "SHOPBITE__RESERVATION_HOLIDAY", "time"],
    [400, "SHOPBITE__RESERVATION_TOO_FAR", "time"],
    [400, "SHOPBITE__RESERVATION_OVER", "time"],
    [400, "SHOPBITE__RESERVATION_INVALID", "invalid"],
    [404, "SHOPBITE__RESERVATION_NOT_FOUND", "gone"],
    [409, "SHOPBITE__RESERVATIONS_OFF", "off"],
    [409, "SHOPBITE__RESERVATION_NO_TABLE", "taken"],
    [503, "SHOPBITE__RESERVATION_BUSY", "busy"],
    [404, "0", "missing"],
  ])("%s %s is %s, in German", async (status, code, reason) => {
    shopware.answers[PLUGIN] = refuse(status, code);
    const answer = await enter();
    expect([answer.status, answer.json.data.reason]).toEqual([status, reason]);
    expect(answer.json.statusMessage).not.toMatch(/English|SHOPBITE/);
  });

  it("an outage says nothing about the entry, and a 404 of a proxy nothing about the plugin", async () => {
    shopware.answers[PLUGIN] = () => {
      throw Object.assign(new FetchError("proxy"), { statusCode: 502, data: "<html>" });
    };
    expect(await enter()).toMatchObject({
      status: 502,
      json: { statusMessage: "Shopware ist gerade nicht erreichbar" },
    });
    shopware.answers[PLUGIN] = () => {
      throw Object.assign(new FetchError("proxy"), { statusCode: 404, data: "<html>" });
    };
    expect((await enter()).json.data?.reason).toBeUndefined();
  });

  it.each([
    ["a step that does not exist", "confirm", { revision: 1 }, 404],
    ["no revision", "seat", {}, 400],
    ["a change of nothing", "change", { revision: 1 }, 400],
    ["a time without an offset", "change", { revision: 1, startsAt: "2027-01-02T19:00:00" }, 400],
    ["a field that is not for this step", "cancel", { revision: 1, tableIds: [T1] }, 400],
  ])("asks the plugin nothing for %s", async (_name, name, body, status) => {
    shopware.requests = [];
    expect((await step(name, body)).status).toBe(status);
    expect(shopware.requests.filter((r) => r.includes("reservations"))).toEqual([]);
  });

  it("a change hands on what is changed only, and null for what is emptied", async () => {
    let got: object = {};
    shopware.answers[`${PLUGIN}/${ID}/change`] = (body) => ((got = body), row({ revision: 2, people: 5 }));
    const body = { revision: 1, people: 5, name: " Anna  Muster ", phone: "", note: null };
    expect((await step("change", body)).status).toBe(200);
    expect(got).toEqual({ revision: 1, people: 5, name: "Anna  Muster", phone: null, note: null });
  });

  it.each([
    ["NO_TABLE", { people: 5 }, "Am bisherigen Tisch sind zu wenige Plätze für so viele Personen."],
    [
      "TABLE_TAKEN",
      { people: 5 },
      "Mit so vielen Personen dauert der Besuch länger, und danach ist der Tisch schon vergeben.",
    ],
    ["TABLE_TAKEN", { startsAt: "2027-01-02T19:00:00Z" }, "Zu dieser Zeit ist der bisherige Tisch schon vergeben."],
    ["TABLE_TAKEN", { tableIds: [T1] }, "Dieser Tisch ist zu dieser Zeit schon vergeben."],
  ])("a change refused with %s for %j says why", async (code, change, message) => {
    shopware.answers[`${PLUGIN}/${ID}/change`] = refuse(409, `SHOPBITE__RESERVATION_${code}`);
    const { json } = await step("change", { revision: 1, ...change });
    expect([json.data.reason, json.statusMessage]).toEqual(["taken", message]);
  });

  it("the free tables for a change are those for its own length", async () => {
    shopware.answers[`${PLUGIN}/free-tables`] = () => ({ suggestedTableIds: [], freeTables: [] });
    await call("GET", `/api/reservations/free-tables?reservation=${ID}&people=5&change=1`, { branch: NORD });
    expect(shopware.search).toBe(`?people=5&reservationId=${ID}&step=change`);
  });

  it("the settings say when the plugin has no book, or it is off", async () => {
    const settings = () => call("GET", "/api/reservations/settings", { branch: NORD });
    shopware.answers[`${PLUGIN}/settings`] = refuse(404, "0");
    expect(await settings()).toMatchObject({ status: 200, json: { mode: "missing" } });
    shopware.answers[`${PLUGIN}/settings`] = () => ({
      reservations: "off",
      durations: [{ upToPeople: null, minutes: 90 }],
      deleteAfterDays: 30,
      deletion: { lastRunAt: "2026-12-29T03:00:12+01:00", overdue: true },
    });
    expect((await settings()).json).toEqual({
      mode: "off",
      durations: [{ upToPeople: null, minutes: 90 }],
      deleteAfterDays: 30,
      lastDeletion: "Dienstag, 29. Dezember um 03:00 Uhr",
      deletionOverdue: true,
    });
  });

  it("the settings go to the plugin under its names", async () => {
    let got: object = {};
    const answer = {
      reservations: "book",
      durations: [],
      deleteAfterDays: 14,
      deletion: { lastRunAt: null, overdue: false },
    };
    shopware.answers[`${PLUGIN}/settings`] = (body) => ((got = body), answer);
    const patch = (body: object) => call("PATCH", "/api/reservations/setup/settings", { branch: NORD, body });
    const durations = [
      { upToPeople: 2, minutes: 90 },
      { upToPeople: null, minutes: 120 },
    ];
    expect(await patch({ mode: "book", durations, deleteAfterDays: 14 })).toMatchObject({
      status: 200,
      json: { mode: "book" },
    });
    expect(got).toEqual({ reservations: "book", durations, deleteAfterDays: 14 });
    got = {};
    expect((await patch({ durations: [...durations].reverse() })).status).toBe(400);
    expect((await patch({ deleteAfterDays: 0 })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
    expect(got).toEqual({});
  });

  it("a person who may only see orders gets nothing of the book", async () => {
    shopware.admin = false;
    shopware.bound = [NORD];
    await logIn();
    shopware.requests = [];
    for (const [method, path] of [
      ["GET", "/api/reservations/day"],
      ["GET", "/api/reservations/settings"],
      ["POST", "/api/reservations"],
      ["PATCH", "/api/reservations/setup/settings"],
      ["PUT", "/api/reservations/setup/tables"],
    ] as const)
      expect((await call(method, path, { branch: NORD })).status).toBe(403);
    expect(shopware.requests.filter((r) => r.includes("reservations"))).toEqual([]);
  });

  it("the staff keeps the book but does not set it up", async () => {
    shopware.bound = [NORD];
    shopware.privileges = ["order:read", "shopbite_reservation_desk:read", "shopbite_reservation_desk:update"];
    await logIn();
    shopware.answers[PLUGIN] = () => row();
    expect((await enter()).status).toBe(200);
    expect((await call("PUT", "/api/reservations/setup/tables", { branch: NORD })).status).toBe(403);
    expect((await call("PATCH", "/api/reservations/setup/settings", { branch: NORD })).status).toBe(403);
  });

  describe("a new holiday", () => {
    const closed = (...periods: [string, string][]) =>
      (shopware.answers["/search/shopbite-holiday"] = () => ({
        data: periods.map(([start, end], i) => ({
          id: String(i).repeat(32),
          start: `${start}T12:00:00Z`,
          end: `${end}T12:00:00Z`,
        })),
      }));
    const holidays = async () => (await call("GET", "/api/holidays", { branch: NORD })).json;
    const asked = () => shopware.requests.filter((r) => r === `GET ${PLUGIN}`).length;
    beforeEach(() => {
      vi.setSystemTime("2026-12-29T12:00:00+01:00");
      shopware.requests = [];
      closed(["2026-12-25", "2026-12-26"], ["2027-01-02", "2027-01-03"], ["2027-01-10", "2027-01-10"]);
    });

    it("lists the reservations that still wait for their guests, each at its own period", async () => {
      shopware.answers[PLUGIN] = () => ({
        days: [],
        reservations: [
          row({ startsAt: "2027-01-02T20:00:00+01:00", name: "Zweite" }),
          row({ name: "Erste" }),
          row({ state: "cancelled" }),
          row({ day: "2027-01-05" }),
          row({ day: "2027-01-10", startsAt: "2027-01-11T00:30:00+01:00", name: "Dritte", phone: null }),
        ],
      });
      const [past, first, second] = await holidays();
      expect(past.reservations).toEqual([]);
      expect(first.reservations.map((r: { name: string }) => r.name)).toEqual(["Erste", "Zweite"]);
      expect(second.reservations).toEqual([
        { id: ID, day: "2027-01-10", name: "Dritte", people: 4, phone: null, when: "Montag, 11. Januar um 00:30 Uhr" },
      ]);
      expect(asked()).toBe(1);
    });
    it("asks for no day while the book is off, and says nothing", async () => {
      shopware.answers[`${PLUGIN}/settings`] = () => ({
        reservations: "off",
        durations: [],
        deleteAfterDays: 30,
        deletion: { lastRunAt: null, overdue: false },
      });
      expect((await holidays())[1].reservations).toEqual([]);
      expect(asked()).toBe(0);
    });
    it("says when they could not be read, and the closed days are there all the same", async () => {
      shopware.answers[PLUGIN] = refuse(500, "X");
      const [past, first] = await holidays();
      expect([past.reservations, first.reservations]).toEqual([[], null]);
    });
  });
});

describe("the days asked for", () => {
  const holiday = (start: string, end = start) => ({ id: ID, start, end });
  it.each([
    ["one", [holiday("2027-01-02")], [["2027-01-02", "2027-01-02"]]],
    ["one that has begun", [holiday("2026-12-20", "2027-01-02")], [["2026-12-29", "2027-01-02"]]],
    ["two close to each other", [holiday("2027-02-10"), holiday("2027-01-02")], [["2027-01-02", "2027-02-10"]]],
    [
      "one within another",
      [holiday("2027-01-02", "2027-01-20"), holiday("2027-01-05")],
      [["2027-01-02", "2027-01-20"]],
    ],
    [
      "two far apart",
      [holiday("2027-01-02"), holiday("2027-06-01")],
      [
        ["2027-01-02", "2027-01-02"],
        ["2027-06-01", "2027-06-01"],
      ],
    ],
    [
      "a long one",
      [holiday("2027-01-01", "2027-03-31")],
      [
        ["2027-01-01", "2027-03-03"],
        ["2027-03-04", "2027-03-31"],
      ],
    ],
    ["one further ahead than anybody can reserve", [holiday("2028-06-01")], []],
  ])("for %s", (_name, holidays, days) => {
    expect(stretches(holidays, "2026-12-29").map(({ from, until }) => [from, until])).toEqual(days);
  });
});
