import type { H3Event } from "h3";
import { loadSchedule } from "./openingStatus";
import { isReadable } from "./orderingPause";
import type { SalesChannel } from "./salesChannel";
import type { PluginSettings } from "./settings";

/**
 * Opening hours and lead times of a branch for the list of orders, which is read every 20 seconds and must neither wait
 * long nor fail for them. In memory per branch, the same for everybody:
 *
 * | the answer                                      | what counts                     | asked again                  |
 * | ----------------------------------------------- | ------------------------------- | ---------------------------- |
 * | readable                                        | it                              | after 10 minutes             |
 * | failed, too late, or cannot be read             | the last readable one, or null  | after a minute               |
 * | 403: this person may not read it, others may    | the last readable one, or null  | after a minute by the person |
 * | 401: the login is over                          | 401                             |                              |
 * | any of them, but 401, and a read that was asked | the one that came meanwhile     | as that one says             |
 * | later has brought a readable one meanwhile      |                                 |                              |
 *
 * The list waits `LIST_WAIT_MS` for all of it together; what has no time left is not asked, and the last readable one
 * counts. A failure is in the log when it is remembered, so once a minute and not with every poll.
 */
const FRESH_MS = 10 * 60_000;
const RETRY_MS = 60_000;
/** The new orders of now wait for it. */
export const LIST_WAIT_MS = 3_000;

/** `read` gives null for an answer that cannot be read. */
function remembered<T extends object>(
  name: string,
  read: (event: H3Event, channel: SalesChannel, waitMs: number) => Promise<T | null>,
) {
  const recent = new Map<string, { value: T | null; readable: boolean; askedAt: number }>();
  /** by branch and person, until when they are not asked again */
  const refused = new Map<string, number>();
  const isRecent = (at: number, forMs: number) => Date.now() >= at && Date.now() < at + forMs;

  return async (event: H3Event, channel: SalesChannel, waitMs = LIST_WAIT_MS): Promise<T | null> => {
    const { id } = channel;
    const known = recent.get(id);
    if (known && isRecent(known.askedAt, known.readable ? FRESH_MS : RETRY_MS)) return known.value;
    const person = `${id} ${(await useShopwareSession(event)).data.username}`;
    if (waitMs <= 0 || isRecent(refused.get(person) ?? Infinity, RETRY_MS)) return known?.value ?? null;

    const askedAt = Date.now();
    let value: T | null = null;
    let status: number | undefined;
    let failure: unknown = "the answer cannot be read";
    try {
      value = await read(event, channel, waitMs);
    } catch (error) {
      status = (error as { statusCode?: number }).statusCode;
      if (status === 401) throw error;
      if (!isError(error)) logShopwareError(error);
      failure = error;
    }
    // others may have asked while this one was on its way
    const latest = recent.get(id);
    if (value !== null) {
      if (latest !== known && latest?.readable && latest.askedAt >= askedAt) return latest.value;
      recent.set(id, { value, readable: true, askedAt });
      return value;
    }
    if (latest !== known && latest?.readable) return latest.value;
    console.warn(`[${name}] of the branch ${id} not read, the last ones count for a minute:`, String(failure));
    if (status === 403) {
      for (const [key, at] of refused) if (!isRecent(at, RETRY_MS)) refused.delete(key);
      refused.set(person, askedAt);
    } else recent.set(id, { value: latest?.value ?? null, readable: false, askedAt });
    return latest?.value ?? null;
  };
}

export const recentSchedule = remembered("opening hours", async (event, channel, waitMs) => {
  const schedule = await loadSchedule(event, channel, waitMs);
  return schedule.hours.every(isReadable) ? schedule : null;
});

/** Minutes by the id of the shipping method, from the settings route like the card of "Heute". */
export const recentLeadTimes = remembered("lead times", async (event, channel, waitMs) => {
  const { shippingMethods } = await inTime(waitMs, (signal) =>
    adminApi<PluginSettings>(event, `/_action/shopbite/settings/${channel.id}`, { signal }),
  );
  if (!Array.isArray(shippingMethods)) return null;
  return new Map(
    shippingMethods
      .filter((method) => Number.isFinite(method?.leadTimeMinutes) && method.leadTimeMinutes >= 0)
      .map(({ id, leadTimeMinutes }) => [id, leadTimeMinutes]),
  );
});
