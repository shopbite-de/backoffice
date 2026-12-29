import type { RoomPlan } from "#shared/types/backoffice";

export default defineEventHandler(async (event): Promise<RoomPlan> =>
  reservationApi(event, await currentSalesChannel(event), "/tables"),
);
