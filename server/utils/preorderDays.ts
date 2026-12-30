import type { H3Event } from "h3";
import type { PreorderSettings } from "#shared/types/backoffice";
import { ordersBeyond } from "#shared/utils/preorderDays";
import { loadSchedule } from "./openingStatus";
import { DAY, dayOf, instantOf, isHoliday, MINUTE, servicesFrom, type Schedule, type Service } from "./orderingPause";
import { dayLabel } from "./preorders";
import type { SalesChannel } from "./salesChannel";
import type { PluginSettings } from "./settings";

/**
 * How many days ahead guests can order: the plugin's `preorderDays`, 0 (only for today) to 14, per branch. What it means
 * is said with a date, the last day a guest finds a time for, by the rule of the storefront's checkout and the plugin's
 * `OrderingWindow`. The days are those of the branch's time zone, never of the browser's.
 *
 * | a day of the range                                 | guests can order for it                                 |
 * | -------------------------------------------------- | ------------------------------------------------------- |
 * | holiday                                            | no                                                      |
 * | no opening hours, or none is as long as lead time  | no                                                      |
 * | only the hours after midnight of the day before,   | no, they belong to the day before, also when they are   |
 * | 18:00 to 02:00                                     | entered as two rows, 18:00 to 24:00 and 00:00 to 02:00  |
 * | else                                               | yes, in pause too: the pause has a card of its own      |
 *
 * | the range                                 | what is said                                                     |
 * | ----------------------------------------- | ---------------------------------------------------------------- |
 * | 0 days                                    | only for today                                                   |
 * | its last day can be ordered for           | until that day                                                   |
 * | guests find no time on its last days       | until the last day that is possible, and how many after it are not |
 * | none of its days is possible              | only for today, and that                                         |
 * | the hours could not be read               | the number of days, without a date                               |
 *
 * What a save does (`refusalOfDays`). `was` is the value the person started from, `told` how many orders beyond the new
 * range the page has named, null when it said that it could not check:
 *
 * | found when it arrives                                      | what happens                                    |
 * | ---------------------------------------------------------- | ----------------------------------------------- |
 * | the wanted value already                                   | nothing is written, it is saved                 |
 * | another value than `was`: somebody else changed it         | 409 with what is so now, the person looks again |
 * | it is lowered, and more orders lie beyond it than were told | 409 with them, the same                        |
 * | it is lowered, and the orders cannot be read               | written: they stay as they are in any case      |
 * | else                                                       | written                                         |
 */
export const MAX_PREORDER_DAYS = 14;

/** Between two times the storefront offers. */
const TIME_STEP = 5 * MINUTE;
/** Without a shipping method, like the storefront. */
const DEFAULT_LEAD_MINUTES = 30;

/** null = a plugin that does not know it, or an answer that is none */
export const preorderDaysOf = ({ preorderDays }: PluginSettings): number | null =>
  Number.isInteger(preorderDays) && preorderDays! >= 0 && preorderDays! <= MAX_PREORDER_DAYS ? preorderDays! : null;

/** The openings that begin on a day by the clock of the restaurant, holiday or not, each to its end after midnight. */
function openingsOf(schedule: Schedule, day: number): Service[] {
  const always = { ...schedule, holidays: [] };
  const midnight = (of: number) => instantOf(of, schedule.timeZone);
  /** up to 24:00, and not around the clock: goes on in one that opens at 00:00 and closes before the next midnight */
  const goesOn = (of: number) => (s: Service) => s.end === midnight(of + DAY) && s.start > midnight(of);
  const continues = (of: number) => (s: Service) => s.start === midnight(of) && s.end < midnight(of + DAY);
  const isContinued = servicesFrom(always, day - DAY).some(goesOn(day - DAY));
  return servicesFrom(always, day)
    .filter((service) => !isContinued || !continues(day)(service))
    .map((service) => {
      if (!goesOn(day)(service)) return service;
      const next = servicesFrom(always, day + DAY).filter(continues(day + DAY));
      return { ...service, end: Math.max(service.end, ...next.map(({ end }) => end)) };
    });
}

/** Whether a guest finds a time on that later day. */
function takesOrdersFor(schedule: Schedule, day: number, leadMinutes: number): boolean {
  if (isHoliday(schedule, day)) return false;
  const midnight = instantOf(day + DAY, schedule.timeZone);
  return openingsOf(schedule, day).some(({ start, end }) => {
    const first = Math.ceil((start + leadMinutes * MINUTE) / TIME_STEP) * TIME_STEP;
    // 24:00 is not offered
    return first <= (end === midnight ? end - TIME_STEP : end);
  });
}

/** `last`: the last day guests can order for, null = only today; `without`: how many days of the range come after it, on
 * which no order is possible (closed, or hours as short as the lead time). */
export interface PreorderRange {
  days: number;
  last: number | null;
  without: number;
}

/** What each choice means, by its number of days. */
export function preorderRanges(schedule: Schedule, leadTimes: number[], now: number): PreorderRange[] {
  const today = dayOf(now, schedule.timeZone);
  const lead = leadTimes.length ? Math.min(...leadTimes) : DEFAULT_LEAD_MINUTES;
  const ranges: PreorderRange[] = [{ days: 0, last: null, without: 0 }];
  for (let days = 1; days <= MAX_PREORDER_DAYS; days++) {
    const { last, without } = ranges.at(-1)!;
    const day = today + days * DAY;
    ranges.push(
      takesOrdersFor(schedule, day, lead) ? { days, last: day, without: 0 } : { days, last, without: without + 1 },
    );
  }
  return ranges;
}

const inDays = (days: number) => (days === 1 ? "1 Tag vorher" : `${days} Tage vorher`);
// `last` is a wall clock already
const lastLabel = (last: number) => dayLabel(last, "UTC");

/** "Gäste können bis Mittwoch, 6. Januar bestellen." */
export function rangeSentence(days: number, range: PreorderRange | null): string {
  if (days === 0) return "Gäste können nur für heute bestellen.";
  if (!range) return `Gäste können bis zu ${inDays(days)} bestellen.`;
  const until = range.last === null ? "nur für heute" : `bis ${lastLabel(range.last)}`;
  const after = range.without === 1 ? "am Tag danach" : `an den ${range.without} Tagen danach`;
  return `Gäste können ${until} bestellen${range.without ? `, ${after} geht es nicht` : ""}.`;
}

/** The same behind the word "Vorbestellungen": "bis Mittwoch, 6. Januar" */
export function rangeLabel(days: number, range: PreorderRange | null): string {
  if (days === 0) return "aus";
  if (!range) return inDays(days);
  return range.last === null ? "zurzeit nur für heute" : `bis ${lastLabel(range.last)}`;
}

/** Orders still to be made for days after today, by the day, and how many days ahead its service begins. */
export function countByDay(
  orders: { at: number; day: number }[],
  schedule: Schedule | null,
  timeZone: string,
  now: number,
): NonNullable<PreorderSettings["orders"]> {
  const today = dayOf(now, timeZone);
  const found = new Map<string, NonNullable<PreorderSettings["orders"]>[number]>();
  for (const { at, day } of orders) {
    // 00:30 in Friday's 18:00 to 02:00 is ordered for Friday
    const isOfNightBefore =
      !!schedule &&
      openingsOf(schedule, day - DAY).some(
        ({ start, end }) => start <= at && at <= end && end > instantOf(day, timeZone),
      );
    const ahead = (day - today) / DAY - (isOfNightBefore ? 1 : 0);
    if (ahead < 1) continue;
    const label = new Intl.DateTimeFormat("de-DE", {
      weekday: "short",
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    }).format(day);
    const key = `${day} ${ahead}`;
    const entry = found.get(key) ?? { ahead, day: label, count: 0 };
    found.set(key, { ...entry, count: entry.count + 1 });
  }
  return [...found.values()];
}

/** What the page shows; `days: null` = the plugin does not know it, and nothing else is asked then. */
export async function loadPreorderSettings(event: H3Event, channel: SalesChannel): Promise<PreorderSettings> {
  const settings = await adminApi<PluginSettings>(event, `/_action/shopbite/settings/${channel.id}`);
  const days = preorderDaysOf(settings);
  if (days === null) return { days, choices: [], orders: [] };
  const now = Date.now();
  const [schedule, orders] = await Promise.all([
    loadSchedule(event, channel).catch((error) => {
      if ((error as { statusCode?: number }).statusCode === 401) throw error;
      if (!isError(error)) logShopwareError(error);
      return null;
    }),
    ordersAhead(event, channel, now),
  ]);
  const leadTimes = settings.shippingMethods.map((m) => m.leadTimeMinutes);
  const ranges = schedule && preorderRanges(schedule, leadTimes, now);
  return {
    days,
    choices: Array.from({ length: MAX_PREORDER_DAYS + 1 }, (_, n) => rangeSentence(n, ranges?.[n] ?? null)),
    orders: orders && countByDay(orders, schedule, channel.timeZone, now),
  };
}

export interface DaysChange {
  days: number;
  was: number;
  told: number | null;
}

/** Why a save is not carried out, null = it is (the last table above). */
export function refusalOfDays({ days, was, told }: DaysChange, now: PreorderSettings): string | null {
  if (now.days !== was)
    return `Inzwischen gilt ${now.days ? `„${inDays(now.days)}“` : "„Aus“"}. Bitte prüfen und noch einmal speichern.`;
  if (days < was && ordersBeyond(now, days) > (told ?? 0))
    return "Inzwischen gibt es weitere Bestellungen. Bitte prüfen und noch einmal speichern.";
  return null;
}
