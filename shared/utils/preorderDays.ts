import type { PreorderSettings } from "../types/backoffice";

/** How many orders lie beyond a range of so many days; 0 also when that could not be read. */
export const ordersBeyond = ({ orders }: PreorderSettings, days: number) =>
  (orders ?? []).filter(({ ahead }) => ahead > days).reduce((sum, { count }) => sum + count, 0);
