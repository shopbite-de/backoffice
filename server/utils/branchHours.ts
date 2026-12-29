import type { H3Event } from "h3";
import { loadSchedule } from "./openingStatus";
import { isReadable } from "./orderingPause";
import type { SalesChannel } from "./salesChannel";
import type { PluginSettings } from "./settings";

/**
 * Opening hours and lead times of a branch for the list of orders, which is read every 20 seconds and must neither wait
 * long nor fail for them. In memory per branch, the same for everybody:
 *
 * | the answer                                      | what counts                     | asked again      |
 * | ----------------------------------------------- | ------------------------------- | ---------------- |
 * | readable                                        | it                              | after 10 minutes |
 * | failed, over 3 seconds, or cannot be read       | the last readable one, or null  | after a minute   |
 * | 403: this person may not read it, others may    | the last readable one, or null  | by the next read |
 * | 401: the login is over                          | 401                             |                  |
 */
const FRESH_MS = 10 * 60_000;
const RETRY_MS = 60_000;
/** The new orders of now wait for it. */
const WAIT_MS = 3_000;

/** `read` gives null for an answer that cannot be read. */
function remembered<T extends object>(read: (event: H3Event, channel: SalesChannel) => Promise<T | null>) {
  const recent = new Map<string, { value: T | null; readAt: number; countsFor: number }>();
  return async (event: H3Event, channel: SalesChannel): Promise<T | null> => {
    const known = recent.get(channel.id);
    const age = known ? Date.now() - known.readAt : -1;
    if (known && age >= 0 && age < known.countsFor) return known.value;
    const next = { value: known?.value ?? null, readAt: Date.now(), countsFor: RETRY_MS };
    try {
      const value = await read(event, channel);
      if (value !== null) {
        next.value = value;
        next.countsFor = FRESH_MS;
      }
    } catch (error) {
      const { statusCode } = error as { statusCode?: number };
      if (statusCode === 401) throw error;
      if (statusCode === 403) return next.value;
    }
    recent.set(channel.id, next);
    return next.value;
  };
}

export const recentSchedule = remembered(async (event, channel) => {
  const schedule = await loadSchedule(event, channel, WAIT_MS);
  return schedule.hours.every(isReadable) ? schedule : null;
});

/** Minutes by the id of the shipping method, from the settings route like the card of "Heute". */
export const recentLeadTimes = remembered(async (event, channel) => {
  const { shippingMethods } = await inTime(WAIT_MS, (signal) =>
    adminApi<PluginSettings>(event, `/_action/shopbite/settings/${channel.id}`, { signal }),
  );
  if (!Array.isArray(shippingMethods)) return null;
  return new Map(
    shippingMethods
      .filter((method) => Number.isFinite(method?.leadTimeMinutes) && method.leadTimeMinutes >= 0)
      .map(({ id, leadTimeMinutes }) => [id, leadTimeMinutes]),
  );
});
