import { describe, expect, it } from "vitest";
import { openingStatus } from "../server/utils/openingStatus";
import { DAY, MINUTE, servicesFrom, servicesOn, type Interval, type Schedule } from "../server/utils/orderingPause";

/*
 * The backoffice and Shopware read the same opening hours: here against a port of the plugin's `OpeningHours` and
 * `OrderingWindow::closedReason()` (1.20.2), over random weeks, holidays and both clock changes of 2027 in Berlin.
 */
const SUMMER = [Date.UTC(2027, 2, 28, 1), Date.UTC(2027, 9, 31, 1)] as const;
const wallAt = (at: number) => at + (at >= SUMMER[0] && at < SUMMER[1] ? 120 : 60) * MINUTE;
/** First and last moment of a time on the clock; one that is skipped is an hour later. */
function moments(wall: number): { first: number; last: number } {
  const found = [wall - 120 * MINUTE, wall - 60 * MINUTE].filter((at) => wallAt(at) === wall);
  return { first: found[0] ?? wall - 60 * MINUTE, last: found.at(-1) ?? wall - 60 * MINUTE };
}
const midnightOf = (at: number) => wallAt(at) - (wallAt(at) % DAY);
const dateOf = (wall: number) => new Date(wall).toISOString().slice(0, 10);

type Row = { opens: number; closes: number; from: string }; // on the clock of the wall
const plugin = ({ hours, holidays }: Schedule) => {
  const isHoliday = (day: number) => holidays.some((h) => h.start <= dateOf(day) && dateOf(day) <= h.end);
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const rows = (day: number): Row[] =>
    hours
      .filter(({ dayOfWeek }) => dayOfWeek % 7 === new Date(day).getUTCDay())
      .map(({ openingTime, closingTime }) => {
        const [opens, closes] = [minutes(openingTime), minutes(closingTime)];
        return {
          opens: day + opens * MINUTE,
          closes: day + closes * MINUTE + (closes <= opens ? DAY : 0),
          from: openingTime,
        };
      })
      .filter(({ opens, closes }) => moments(opens).first < moments(closes).first);
  const runsUpTo = (midnight: number) => (row: Row) => row.closes === midnight && row.opens > midnight - DAY;
  const continues = (midnight: number) => (row: Row) => row.opens === midnight && row.closes < midnight + DAY;
  const ownServices = (day: number) => {
    const goesOn = rows(day - DAY).some(runsUpTo(day));
    return rows(day)
      .filter((row) => !goesOn || !continues(day)(row))
      .map((row) => {
        const rest = runsUpTo(day + DAY)(row) ? rows(day + DAY).filter(continues(day + DAY)) : [];
        const closes = Math.max(row.closes, ...rest.map((next) => next.closes));
        return { start: moments(row.opens).first, end: moments(closes).last, opens: row.from };
      })
      .sort((a, b) => a.start - b.start);
  };
  const servicesOf = (day: number) => (isHoliday(day) ? [] : ownServices(day));
  const servicesFor = (now: number) => {
    const today = midnightOf(now);
    return isHoliday(today) ? [] : [today - DAY, today].flatMap(servicesOf);
  };
  return {
    servicesOf,
    servicesFor,
    /** `closedReason()` is null */
    takesOrders: (now: number, lead: number) => servicesFor(now).some(({ end }) => end >= now + (lead - 5) * MINUTE),
  };
};

/** The same numbers in every run (mulberry32). */
function random(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return { below: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p };
}
type Random = ReturnType<typeof random>;
const pick = <T>(r: Random, list: T[]) => list[r.below(list.length)]!;

const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
/** Mostly nights in one row and in two, and whatever else can be entered. */
function week(r: Random): Interval[] {
  const night = ["00:30", "01:30", "02:00", "02:30", "03:00", "06:00", "13:00"];
  return [1, 2, 3, 4, 5, 6, 7].flatMap((dayOfWeek) => {
    const row = (openingTime: string, closingTime: string, on = dayOfWeek) => ({
      dayOfWeek: on,
      openingTime,
      closingTime,
    });
    const next = (dayOfWeek % 7) + 1;
    switch (r.below(9)) {
      case 0:
        return [];
      case 1:
        return [row("18:00", pick(r, night))];
      case 2:
      case 3:
      case 4:
        return [row("18:00", "24:00"), row("00:00", pick(r, night), next)];
      case 5:
        return [row("00:00", pick(r, [...night, "24:00", "00:00"]))];
      case 6:
        return [row("17:30", pick(r, ["22:00", "23:59", "00:00"])), row("11:30", "14:00")];
      case 7:
        return [row(pick(r, night), pick(r, night))];
      default:
        return [row(clock(5 * r.below(288)), clock(5 * r.below(289)))];
    }
  });
}

const WEEKS = 30;
describe.each([
  ["an ordinary week", Date.UTC(2027, 5, 14)],
  ["the clock is set forward", Date.UTC(2027, 2, 25)],
  ["the clock is set back", Date.UTC(2027, 9, 28)],
])("reads opening hours like the plugin: %s", (_name, first) => {
  const r = random(first / DAY);
  const days = [0, 1, 2, 3, 4, 5, 6].map((n) => first + n * DAY);
  const schedules = Array.from({ length: WEEKS }, (): Schedule => {
    const holidays = days.filter(() => r.chance(0.15)).map((day) => ({ start: dateOf(day), end: dateOf(day) }));
    return { hours: week(r), holidays, timeZone: "Europe/Berlin" };
  });

  it("the services of each day", { timeout: 60_000 }, () => {
    for (const schedule of schedules) {
      const { servicesOf } = plugin(schedule);
      for (const day of days) expect(servicesFrom(schedule, day), JSON.stringify(schedule)).toEqual(servicesOf(day));
    }
  });

  it("the card: open, the next opening, the last order", { timeout: 60_000 }, () => {
    for (const schedule of schedules) {
      const { servicesOf, servicesFor, takesOrders } = plugin(schedule);
      // around every change, and at any other time
      const changes = days.flatMap((day) => servicesOn(schedule, day).flatMap(({ start, end }) => [start, end]));
      const around = Array.from({ length: 12 }, () =>
        changes.length ? pick(r, changes) + (r.below(120) - 60) * MINUTE : first,
      );
      const anytime = Array.from({ length: 12 }, () => first + r.below(7 * 24 * 60) * MINUTE);
      for (const now of [...around, ...anytime]) {
        const lead = pick(r, [0, 15, 30, 45]);
        const card = openingStatus(schedule, [lead], new Date(now));
        const seen = `${new Date(now).toISOString()} ${lead} ${JSON.stringify(schedule)}`;
        // the closing minute counts on the card
        const open = servicesFor(now).some(({ start, end }) => start <= now && now < end + MINUTE);
        expect(card.open, seen).toBe(open);
        // the storefront's last time is up to 5 minutes before the end, and the plugin gives 5 minutes of grace
        if (card.takesOrders) expect(takesOrders(now, lead), seen).toBe(true);
        else expect(takesOrders(now, lead + 10), seen).toBe(false);
        if (open) continue;
        const next = Array.from({ length: 14 }, (_, n) => midnightOf(now) + n * DAY)
          .flatMap((day) => servicesOf(day).map((service) => ({ ...service, day })))
          .find(({ start }) => start > now);
        if (!next) {
          expect(card.next, seen).toBeNull();
          continue;
        }
        const ahead = (next.day - midnightOf(now)) / DAY;
        const [, month, day] = dateOf(next.day).split("-");
        const words = ahead === 0 ? "" : ahead === 1 ? "morgen um " : `, ${day}.${month}. um `;
        expect(card.next, seen).toMatch(new RegExp(`${ahead > 1 ? "" : "^"}${words}${next.opens} Uhr$`));
      }
    }
  });
});
