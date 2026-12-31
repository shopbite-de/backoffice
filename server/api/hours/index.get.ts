import type { OpeningInterval } from "#shared/types/backoffice";

export default defineEventHandler(async (event): Promise<OpeningInterval[]> => {
  const { hours } = await loadBusinessHours(event);
  return hours.map(toInterval);
});
