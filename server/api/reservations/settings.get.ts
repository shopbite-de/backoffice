import type { ReservationSettings } from "#shared/types/backoffice";

/** Answers for every shop: `missing` says that its plugin has no reservation book. */
export default defineEventHandler(async (event): Promise<ReservationSettings> =>
  loadReservationSettings(event, await currentSalesChannel(event)),
);
