import type { H3Event } from "h3";
import type { ShippingMethodLeadTime, ShopSettings } from "#shared/types/backoffice";
import { afterPause, loadSchedule, openingStatus } from "./openingStatus";
import { hasServiceLeft, pauseEndLabel, type Schedule } from "./orderingPause";
import type { SalesChannel } from "./salesChannel";

/** Answer of the plugin route `/_action/shopbite/settings/{salesChannelId}` (GET and PATCH). */
export interface PluginSettings {
  /** effective: false while a pause with or without an end is running */
  orderingOpen: boolean;
  /** end of a running timed pause, else null; plugins without timed pauses do not send the key */
  orderingPausedUntil?: string | null;
  shippingMethods: ShippingMethodLeadTime[];
}

/** Only the fields the backoffice knows reach the browser, times as text in the shop's time zone. */
export async function toShopSettings(
  event: H3Event,
  channel: SalesChannel,
  settings: PluginSettings,
): Promise<ShopSettings> {
  const { orderingOpen, orderingPausedUntil, shippingMethods } = settings;
  let schedule: Schedule | null = null;
  let mayPause = true;
  try {
    schedule = await loadSchedule(event, channel);
  } catch (error) {
    const { statusCode } = error as { statusCode?: number };
    if (statusCode === 401) throw error;
    if (!isError(error)) logShopwareError(error);
    // the pause ends with the opening hours; any other error may be over by the time somebody taps
    mayPause = statusCode !== 403;
  }
  const now = new Date();
  const pauseEnd = orderingPausedUntil ? new Date(orderingPausedUntil) : null;
  const leadTimes = shippingMethods.map((m) => m.leadTimeMinutes);
  return {
    channelId: channel.id,
    orderingOpen,
    pausedUntil: pauseEnd && pauseEndLabel(pauseEnd, channel.timeZone, now),
    opening: schedule && openingStatus(schedule, leadTimes, now),
    afterPause: schedule && pauseEnd && afterPause(schedule, pauseEnd, now),
    canPauseUntilTonight:
      orderingOpen && orderingPausedUntil !== undefined && (schedule ? hasServiceLeft(schedule, now) : mayPause),
    shippingMethods: shippingMethods.map(
      ({ id, name, fulfillment, leadTimeMinutes, leadTimeMinutesSet, editable }) => ({
        id,
        name,
        fulfillment,
        leadTimeMinutes,
        leadTimeMinutesSet,
        editable,
      }),
    ),
  };
}
