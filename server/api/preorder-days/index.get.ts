import type { PreorderSettings } from "#shared/types/backoffice";

/** How many days ahead guests can order in this branch (tables: server/utils/preorderDays.ts). */
export default defineEventHandler(async (event): Promise<PreorderSettings> =>
  loadPreorderSettings(event, await currentSalesChannel(event)),
);
