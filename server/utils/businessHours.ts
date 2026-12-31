import type { H3Event } from "h3";
import type { OpeningInterval } from "#shared/types/backoffice";

interface BusinessHour {
  id: string;
  dayOfWeek: number;
  openingTime: string;
  closingTime: string;
}

export const toInterval = ({ dayOfWeek, openingTime, closingTime }: BusinessHour): OpeningInterval => ({
  dayOfWeek,
  openingTime,
  closingTime,
});

/**
 * Opening hours of the backoffice's sales channel (ShopBite plugin entity). A row of no day of the week, which only the
 * API can write, is none: no page shows it, so nothing here may delete it.
 */
export async function loadBusinessHours(event: H3Event) {
  const channel = await currentSalesChannel(event);
  const result = await adminSearch<BusinessHour>(event, "shopbite-business-hour", {
    limit: 100,
    filter: [{ type: "equals", field: "salesChannelId", value: channel.id }],
    sort: [
      { field: "dayOfWeek", order: "ASC" },
      { field: "openingTime", order: "ASC" },
    ],
  });
  return { channel, hours: result.data.filter(({ dayOfWeek }) => dayOfWeek >= 1 && dayOfWeek <= 7) };
}
