import { z } from "zod";
import { SHARED_METHOD_HINT } from "#shared/utils/leadTimes";
import type { PluginSettings } from "../../utils/settings";

const Body = z
  .object({
    orderingOpen: z.boolean().optional(),
    /** pause that ends by itself; the server knows the opening hours and sets the time */
    pauseUntilTonight: z.literal(true).optional(),
    // per shipping method id; the plugin checks that the method belongs to this channel
    leadTimes: z
      .record(z.string().regex(/^[0-9a-f]{32}$/), z.number().int().min(1).max(1440))
      .refine((times) => Object.keys(times).length > 0)
      .optional(),
  })
  .refine((b) => Object.keys(b).length > 0)
  .refine((b) => b.orderingOpen === undefined || !b.pauseUntilTonight);

const ALREADY_PAUSED = "Der Shop war schon pausiert, bis ihn jemand wieder öffnet.";

/**
 * The ordering switch and the timed pause are written for this sales channel only, so other branches keep
 * theirs (plugin settings route, no system_config). A lead time belongs to the shipping method and so applies
 * to every branch using it; the plugin refuses it (403) to staff not bound to all of those branches.
 */
export default defineEventHandler(async (event) => {
  const { pauseUntilTonight, ...changes } = await readValidBody(event, Body);
  const channel = await currentSalesChannel(event);
  const body: typeof changes & { orderingPausedUntil?: string } = changes;
  if (pauseUntilTonight) {
    const { hours } = await loadBusinessHours(event, channel);
    body.orderingPausedUntil = endOfTonight(hours, channel.timeZone, new Date()).toISOString();
  }
  const settings = await adminApi<PluginSettings>(event, `/_action/shopbite/settings/${channel.id}`, {
    method: "PATCH",
    body,
  }).catch((error: unknown) => {
    // the plugin's detail stays in the server log (toH3Error)
    const { statusCode } = error as { statusCode?: number };
    // a lead time is refused for a shared method only
    if (body.leadTimes && statusCode === 403) {
      throw createError({ statusCode: 403, statusMessage: SHARED_METHOD_HINT });
    }
    // somebody else paused without an end; a time must not end that pause
    if (pauseUntilTonight && statusCode === 409) {
      throw createError({ statusCode: 409, statusMessage: ALREADY_PAUSED });
    }
    throw error;
  });
  await purgeStorefronts(event, { layout: true });
  return toShopSettings(event, channel, settings);
});
