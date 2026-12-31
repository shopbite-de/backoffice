import { describe, expect, it } from "vitest";
import { endOfTonight, hasServiceLeft, pauseEndLabel, shopTimeZone } from "../server/utils/orderingPause";

/*
 * "Bis heute Abend": the end is computed from the opening hours in the shop's time zone, with the
 * plugin's reading of intervals (OpeningHours). 2026-11-16 is a Monday.
 */
const BERLIN = "Europe/Berlin";
const MON = 1;
const TUE = 2;
const SAT = 6;
const SUN = 7;
const open = (dayOfWeek: number, openingTime: string, closingTime: string) => ({
  dayOfWeek,
  openingTime,
  closingTime,
});
const end = (hours: ReturnType<typeof open>[], now: string, timeZone = BERLIN) =>
  endOfTonight({ hours, holidays: [], timeZone }, new Date(now)).toISOString();

describe("endOfTonight", () => {
  it("is the end of today's interval, also before it opens", () => {
    const hours = [open(MON, "11:00", "22:00"), open(TUE, "11:00", "23:00")];
    expect(end(hours, "2026-11-16T18:00:00+01:00")).toBe("2026-11-16T21:00:00.000Z");
    expect(end(hours, "2026-11-16T08:00:00+01:00")).toBe("2026-11-16T21:00:00.000Z");
  });

  it("is the end of the last of several intervals, in any order", () => {
    const hours = [open(MON, "17:30", "22:30"), open(MON, "11:30", "14:00")];
    for (const now of ["10:00", "12:00", "15:00", "20:00"]) {
      expect(end(hours, `2026-11-16T${now}:00+01:00`)).toBe("2026-11-16T21:30:00.000Z");
    }
  });

  it("is midnight without opening hours today", () => {
    expect(end([], "2026-11-16T12:00:00+01:00")).toBe("2026-11-16T23:00:00.000Z");
    expect(end([open(TUE, "11:00", "22:00")], "2026-11-16T12:00:00+01:00")).toBe("2026-11-16T23:00:00.000Z");
  });

  it("is midnight once every interval of today is over, the closing minute included", () => {
    const hours = [open(MON, "11:30", "14:00"), open(MON, "17:30", "22:00")];
    expect(end(hours, "2026-11-16T22:30:00+01:00")).toBe("2026-11-16T23:00:00.000Z");
    expect(end(hours, "2026-11-16T22:00:00+01:00")).toBe("2026-11-16T23:00:00.000Z");
    expect(end(hours, "2026-11-16T21:59:59+01:00")).toBe("2026-11-16T21:00:00.000Z");
  });

  it.each(["00:00", "24:00"])("takes closing at %s as the end of the day", (closing) => {
    expect(end([open(MON, "17:00", closing)], "2026-11-16T18:00:00+01:00")).toBe("2026-11-16T23:00:00.000Z");
    // the interval is over at midnight: the new day counts
    expect(end([open(MON, "17:00", closing), open(TUE, "11:00", "22:00")], "2026-11-17T00:00:00+01:00")).toBe(
      "2026-11-17T21:00:00.000Z",
    );
  });

  it("runs past midnight until the interval closes", () => {
    const hours = [open(MON, "18:00", "02:00"), open(TUE, "18:00", "03:00")];
    expect(end(hours, "2026-11-16T20:00:00+01:00")).toBe("2026-11-17T01:00:00.000Z");
    // shortly after midnight "tonight" is still Monday's interval
    expect(end(hours, "2026-11-17T00:30:00+01:00")).toBe("2026-11-17T01:00:00.000Z");
    // closed: Tuesday's own evening
    expect(end(hours, "2026-11-17T02:00:00+01:00")).toBe("2026-11-18T02:00:00.000Z");
  });

  it("runs past midnight in two rows as in one", () => {
    const hours = [open(MON, "18:00", "24:00"), open(TUE, "00:00", "02:00"), open(TUE, "18:00", "22:00")];
    expect(end(hours, "2026-11-16T20:00:00+01:00")).toBe("2026-11-17T01:00:00.000Z");
    expect(end(hours, "2026-11-17T00:30:00+01:00")).toBe("2026-11-17T01:00:00.000Z");
    // Monday is a holiday: the night is closed, and Tuesday's evening is the next to wait for
    const holidays = [{ start: "2026-11-16", end: "2026-11-16" }];
    const onTuesday = endOfTonight({ hours, holidays, timeZone: BERLIN }, new Date("2026-11-17T00:30:00+01:00"));
    expect(onTuesday.toISOString()).toBe("2026-11-17T21:00:00.000Z");
    const nightOnly = { hours: hours.slice(0, 2), holidays, timeZone: BERLIN };
    expect(hasServiceLeft(nightOnly, new Date("2026-11-17T00:30:00+01:00"))).toBe(false);
  });

  it("carries Sunday's interval into Monday", () => {
    expect(end([open(SUN, "18:00", "01:00")], "2026-11-16T00:10:00+01:00")).toBe("2026-11-16T00:00:00.000Z");
  });

  it("ends at midnight on a holiday, and leaves out a service of yesterday's holiday", () => {
    const hours = [open(SUN, "18:00", "02:00"), open(MON, "18:00", "22:00")];
    const at = (now: string, day: string) =>
      endOfTonight(
        { hours, holidays: [{ start: day, end: day }], timeZone: BERLIN },
        new Date(`2026-11-16T${now}:00+01:00`),
      ).toISOString();
    expect(at("00:30", "2026-11-14")).toBe("2026-11-16T01:00:00.000Z");
    expect(at("00:30", "2026-11-15")).toBe("2026-11-16T21:00:00.000Z");
    expect(at("00:30", "2026-11-16")).toBe("2026-11-16T23:00:00.000Z");
  });

  it("takes the weekday of the shop's time zone, not of UTC", () => {
    const hours = [open(MON, "11:00", "22:00"), open(TUE, "11:00", "20:00")];
    // Monday 23:30 UTC is Tuesday 00:30 in Berlin
    expect(end(hours, "2026-11-16T23:30:00Z")).toBe("2026-11-17T19:00:00.000Z");
    // Tuesday 02:00 UTC is Monday 21:00 in New York
    expect(end(hours, "2026-11-17T02:00:00Z", "America/New_York")).toBe("2026-11-17T03:00:00.000Z");
  });

  it("follows the clock set forward (2026-03-29)", () => {
    const hours = [open(SUN, "11:00", "22:00")];
    expect(end(hours, "2026-03-29T00:30:00+01:00")).toBe("2026-03-29T20:00:00.000Z");
    expect(end([], "2026-03-29T00:30:00+01:00")).toBe("2026-03-29T22:00:00.000Z");
    expect(end([open(SAT, "18:00", "04:00")], "2026-03-28T20:00:00+01:00")).toBe("2026-03-29T02:00:00.000Z");
    // 02:30 does not exist that night, like in PHP it becomes 03:30
    expect(end([open(SAT, "18:00", "02:30")], "2026-03-28T20:00:00+01:00")).toBe("2026-03-29T01:30:00.000Z");
  });

  it("follows the clock set back (2026-10-25)", () => {
    const hours = [open(SUN, "11:00", "22:00")];
    expect(end(hours, "2026-10-25T00:30:00+02:00")).toBe("2026-10-25T21:00:00.000Z");
    expect(end([], "2026-10-25T00:30:00+02:00")).toBe("2026-10-25T23:00:00.000Z");
    expect(end([open(SAT, "18:00", "04:00")], "2026-10-24T20:00:00+02:00")).toBe("2026-10-25T03:00:00.000Z");
    // 02:30 occurs twice, as a closing time it is the second one
    expect(end([open(SAT, "18:00", "02:30")], "2026-10-24T20:00:00+02:00")).toBe("2026-10-25T01:30:00.000Z");
  });

  it("skips times the plugin cannot read either", () => {
    const hours = [open(MON, "11:00", "25:00"), open(MON, "9:00", "23:00"), open(MON, "11:00", "20:00")];
    expect(end(hours, "2026-11-16T12:00:00+01:00")).toBe("2026-11-16T19:00:00.000Z");
  });
});

describe("pauseEndLabel", () => {
  const label = (until: string, now: string, timeZone = BERLIN) =>
    pauseEndLabel(new Date(until), timeZone, new Date(now));

  it("shows the time in the shop's time zone and names the day when it is not today", () => {
    expect(label("2026-11-16T21:00:00Z", "2026-11-16T12:00:00Z")).toBe("22:00");
    expect(label("2026-11-16T21:00:00Z", "2026-11-16T12:00:00Z", "America/New_York")).toBe("16:00");
    expect(label("2026-11-17T01:00:00Z", "2026-11-16T19:00:00Z")).toBe("morgen 02:00");
    expect(label("2026-11-17T01:00:00Z", "2026-11-16T23:30:00Z")).toBe("02:00");
    expect(label("2026-11-18T01:00:00Z", "2026-11-16T19:00:00Z")).toBe("Mittwoch 02:00");
  });

  it("calls the end of today midnight, also when the clock changes that day", () => {
    expect(label("2026-11-16T23:00:00Z", "2026-11-16T12:00:00Z")).toBe("Mitternacht");
    expect(label("2026-10-25T23:00:00Z", "2026-10-25T00:30:00Z")).toBe("Mitternacht");
    expect(label("2026-11-17T23:00:00Z", "2026-11-16T12:00:00Z")).toBe("Mittwoch 00:00");
  });
});

describe("shopTimeZone", () => {
  it("falls back to Europe/Berlin like the plugin", () => {
    expect(shopTimeZone("America/New_York")).toBe("America/New_York");
    for (const unset of [undefined, null, "", "Nowhere/City", 7]) expect(shopTimeZone(unset)).toBe(BERLIN);
  });
});
