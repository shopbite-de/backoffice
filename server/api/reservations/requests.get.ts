import type { WaitingRequests } from "#shared/types/backoffice";

/** Only which ones wait, for the number and the bell on every page; the reservation page has them with its day. */
export default defineEventHandler(async (event): Promise<WaitingRequests> => {
  const channel = await currentSalesChannel(event);
  const found = await loadRequests(event, channel, Date.now());
  return { ids: found && found.reservations.map(({ id }) => id) };
});
