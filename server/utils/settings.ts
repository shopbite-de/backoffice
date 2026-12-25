import type { H3Event } from "h3";
import type { ShippingMethodLeadTime, ShopSettings } from "#shared/types/backoffice";
import type { SalesChannel } from "./salesChannel";

/** Answer of the plugin route `/_action/shopbite/settings/{salesChannelId}` (GET and PATCH). */
export interface PluginSettings {
  /** effective: false while a pause with or without an end is running */
  orderingOpen: boolean;
  /** end of a running timed pause, else null; plugins without timed pauses do not send the key */
  orderingPausedUntil?: string | null;
  shippingMethods: ShippingMethodLeadTime[];
}

/** Only the fields the backoffice knows reach the browser, the pause end as text in the shop's time zone. */
export async function toShopSettings(
  event: H3Event,
  channel: SalesChannel,
  settings: PluginSettings,
): Promise<ShopSettings> {
  const { orderingOpen, orderingPausedUntil, shippingMethods } = settings;
  return {
    channelId: channel.id,
    orderingOpen,
    pausedUntil: orderingPausedUntil
      ? pauseEndLabel(new Date(orderingPausedUntil), channel.timeZone, new Date())
      : null,
    canPauseUntilTonight: orderingOpen && orderingPausedUntil !== undefined && (await canReadHours(event, channel)),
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

/**
 * The end of the pause comes from the opening hours; a role that may not read them (403) gets no button.
 * Any other error may be over by the time somebody taps, so it keeps the button.
 */
const canReadHours = (event: H3Event, channel: SalesChannel) =>
  loadBusinessHours(event, channel).then(
    () => true,
    (error: { statusCode?: number }) => error.statusCode !== 403,
  );
