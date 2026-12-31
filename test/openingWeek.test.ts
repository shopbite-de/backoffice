import { beforeEach, describe, expect, it } from "vitest";
import { call, logIn, NORD, reset, shopware } from "./browser";

/*
 * What "Öffnungszeiten" may save, through the real middleware and handlers in front of a fake Shopware that keeps the
 * rows. The table is in shared/utils/openingWeek.ts.
 */
type Row = { id?: string; dayOfWeek: number; openingTime: string; closingTime: string };
type Operation = { action: string; payload: (Row & { id: string })[] };

const row = (dayOfWeek: number, openingTime: string, closingTime: string): Row => ({
  dayOfWeek,
  openingTime,
  closingTime,
});
const [MO, DI, SA, SO] = [1, 2, 6, 7];
let stored: (Row & { id: string })[];
let operations: Operation[];
const store = (...rows: Row[]) => (stored = rows.map((r, i) => ({ ...r, id: `row-${i}` })));
const plain = ({ dayOfWeek, openingTime, closingTime }: Row) => row(dayOfWeek, openingTime, closingTime);
const week = () => stored.map(plain);

beforeEach(async () => {
  reset();
  store();
  operations = [];
  shopware.answers["/search/shopbite-business-hour"] = () => ({ data: stored });
  shopware.answers["/_action/sync"] = (body) => {
    for (const operation of Object.values(body) as Operation[]) {
      operations.push(operation);
      const ids = operation.payload.map(({ id }) => id);
      stored = stored.filter(({ id }) => !ids.includes(id));
      if (operation.action === "upsert") stored.push(...operation.payload);
    }
    return {};
  };
  await logIn();
});

const read = async (): Promise<Row[]> => (await call("GET", "/api/hours", { branch: NORD })).json;
/** Somebody opens the page, makes this of the rows and saves. */
async function save(change: (rows: Row[]) => Row[]) {
  const was = await read();
  return call("PUT", "/api/hours", { branch: NORD, body: { was, intervals: change(was) } });
}
const enter = (...rows: Row[]) => save(() => rows);

describe("is stored as it was entered, in one row", () => {
  it.each([
    ["within the day", row(MO, "11:00", "22:00")],
    ["past midnight", row(SA, "18:00", "02:00")],
    ["from Sunday to Monday", row(SO, "18:00", "02:00")],
    ["until midnight", row(SA, "18:00", "00:00")],
    ["until 10:00 the next day", row(SA, "18:00", "10:00")],
    ["around the clock", row(MO, "00:00", "23:59")],
  ])("%s", async (_name, entered) => {
    expect((await enter(entered)).status).toBe(200);
    expect(week()).toEqual([entered]);
  });

  it.each([
    ["two services that touch", [row(MO, "11:00", "15:00"), row(MO, "15:00", "22:00")]],
    ["a night and the next day from its end on", [row(SA, "18:00", "02:00"), row(SO, "02:00", "05:00")]],
    ["a night in two rows", [row(SA, "18:00", "00:00"), row(SO, "00:00", "02:00")]],
    ["Sunday night and Monday from its end on", [row(MO, "02:00", "05:00"), row(SO, "18:00", "02:00")]],
  ])("%s", async (_name, entered) => {
    expect((await enter(...entered)).status).toBe(200);
    expect(week()).toEqual(entered);
  });
});

describe("is refused with a sentence that names the day, and nothing is written", () => {
  it.each([
    ["closes when it opens", [row(SA, "18:00", "18:00")], "Samstag öffnet und schließt um 18:00."],
    ["00:00 to 00:00", [row(MO, "00:00", "00:00")], "Für rund um die Uhr bitte 00:00 bis 23:59 eintragen."],
    [
      "overlap on a day",
      [row(MO, "17:00", "22:00"), row(MO, "11:00", "18:00")],
      "Montag 11:00 bis 18:00 und 17:00 bis 22:00 überschneiden sich.",
    ],
    [
      "overlap after midnight on the same day's rows",
      [row(MO, "11:00", "02:00"), row(MO, "18:00", "23:00")],
      "Montag 11:00 bis 02:00 und 18:00 bis 23:00 überschneiden sich.",
    ],
    [
      "overlap with the next day",
      [row(SA, "18:00", "02:00"), row(SO, "01:00", "05:00")],
      "Samstag 18:00 bis 02:00 und Sonntag 01:00 bis 05:00 überschneiden sich.",
    ],
    [
      "overlap from Sunday to Monday",
      [row(MO, "00:00", "03:00"), row(SO, "18:00", "02:00")],
      "Sonntag 18:00 bis 02:00 und Montag 00:00 bis 03:00 überschneiden sich.",
    ],
    ["the same time twice", [row(DI, "11:00", "22:00"), row(DI, "11:00", "22:00")], "Dienstag 11:00 bis 22:00 und"],
    ["a time is missing", [row(DI, "11:00", "")], "Dienstag: Bitte beide Zeiten eintragen."],
  ])("%s", async (_name, entered, sentence) => {
    const { status, json } = await enter(...entered);
    expect(status).toBe(400);
    expect(json.statusMessage).toContain(sentence);
    expect(operations).toEqual([]);
  });
});

describe("rows from the Administration", () => {
  it("nobody has touched are not written when another day is changed", async () => {
    store(row(MO, "11:00", "22:00"), row(DI, "00:00", "24:00"), row(SA, "18:00", "02:00"), row(SO, "18:00", "24:00"));
    const { status } = await save((rows) => [row(MO, "12:00", "22:00"), ...rows.slice(1)]);
    expect(status).toBe(200);
    expect(week()).toContainEqual(row(MO, "12:00", "22:00"));
    expect(stored.map(({ id }) => id)).toEqual(expect.arrayContaining(["row-1", "row-2", "row-3"]));
    expect(operations.flatMap(({ payload }) => payload)).toHaveLength(2);
  });

  it.each([
    ["open for 24 hours", [row(SA, "18:00", "18:00")]],
    ["that overlap", [row(SA, "18:00", "02:00"), row(SO, "01:00", "05:00")]],
    ["that cannot be read", [row(SA, "9:00", "22:00")]],
  ])("%s do not keep another day from being saved", async (_name, rows) => {
    store(...rows);
    expect((await save((was) => [row(DI, "11:00", "22:00"), ...was])).status).toBe(200);
    expect(week()).toEqual([...rows, row(DI, "11:00", "22:00")]);
  });

  it("open for 24 hours count for an overlap", async () => {
    store(row(SA, "18:00", "18:00"));
    const { status, json } = await save((was) => [...was, row(SO, "11:00", "22:00")]);
    expect(status).toBe(400);
    expect(json.statusMessage).toContain("Samstag 18:00 bis 18:00 und Sonntag 11:00 bis 22:00 überschneiden sich.");
  });

  it("of no day of the week are not shown, so they stay", async () => {
    store(row(0, "11:00", "22:00"), row(MO, "11:00", "22:00"));
    expect(await read()).toEqual([row(MO, "11:00", "22:00")]);
    expect((await enter(row(MO, "12:00", "22:00"))).status).toBe(200);
    expect(week()).toEqual([row(0, "11:00", "22:00"), row(MO, "12:00", "22:00")]);
  });
});

describe("two people", () => {
  it("the second save does not undo the first, and says what is stored now", async () => {
    store(row(MO, "11:00", "22:00"), row(DI, "11:00", "22:00"));
    const was = await read();
    const body = (...intervals: Row[]) => ({ branch: NORD, body: { was, intervals } });
    await call("PUT", "/api/hours", body(row(MO, "11:00", "21:00")));
    operations = [];
    const { status, json } = await call(
      "PUT",
      "/api/hours",
      body(row(MO, "11:00", "22:00"), row(DI, "12:00", "22:00")),
    );
    expect(status).toBe(409);
    expect(json.statusMessage).toBe(
      "Nicht gespeichert, die Zeiten wurden inzwischen geändert. Jetzt gilt: Montag 11:00 bis 21:00, Dienstag Ruhetag. Bitte prüfen und noch einmal speichern.",
    );
    expect(json.data.current).toEqual([row(MO, "11:00", "21:00")]);
    expect(operations).toEqual([]);
  });

  it("the same save again, after an answer that was lost, is saved already", async () => {
    const was = await read();
    const request = { branch: NORD, body: { was, intervals: [row(SA, "18:00", "02:00")] } };
    await call("PUT", "/api/hours", request);
    operations = [];
    expect((await call("PUT", "/api/hours", request)).status).toBe(200);
    expect(operations).toEqual([]);
    expect(week()).toEqual([row(SA, "18:00", "02:00")]);
  });

  it("a page from before the update is asked to load again", async () => {
    const { status, json } = await call("PUT", "/api/hours", { branch: NORD, body: { intervals: [] } });
    expect(status).toBe(400);
    expect(json.statusMessage).toBe("Nicht gespeichert, das Backoffice wurde aktualisiert. Bitte die Seite neu laden.");
  });
});
