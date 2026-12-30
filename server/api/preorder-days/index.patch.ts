import { z } from "zod";
import type { PreorderSettings } from "#shared/types/backoffice";
import type { PluginSettings } from "../../utils/settings";

const Days = z.number().int().min(0).max(MAX_PREORDER_DAYS);
const Body = z.object({ days: Days, was: Days, told: z.number().int().min(0).nullable() });

/**
 * A route of its own and not a field of `/api/settings`: the plugin lets everybody with `shopbite_settings:update` write
 * it, also the staff that pauses the shop, but it belongs to the management (area `hours` in the auth middleware).
 */
export default defineEventHandler(async (event): Promise<PreorderSettings> => {
  const change = await readValidBody(event, Body);
  const channel = await currentSalesChannel(event);
  const current = await loadPreorderSettings(event, channel);
  if (current.days === null)
    throw createError({ statusCode: 404, statusMessage: "Das installierte Plugin kennt keine Vorbestellungen" });
  if (current.days === change.days) return current;
  const refusal = refusalOfDays(change, current);
  if (refusal) throw createError({ statusCode: 409, statusMessage: refusal, data: { current } });
  const settings = await adminApi<PluginSettings>(event, `/_action/shopbite/settings/${channel.id}`, {
    method: "PATCH",
    body: { preorderDays: change.days },
  });
  await purgeStorefronts(event, { layout: true });
  return { ...current, days: preorderDaysOf(settings) };
});
