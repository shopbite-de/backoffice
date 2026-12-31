import { z } from "zod";
import { changedDays, isSameWeek, problemsOf, rowsWithout, weekInWords } from "#shared/utils/openingWeek";

const Time = z.string().max(5);
// as many as loadBusinessHours reads
const Week = z
  .array(z.object({ dayOfWeek: z.number().int().min(1).max(7), openingTime: Time, closingTime: Time }))
  .max(100);
const Body = z.object({
  // a page from before this field was there
  was: z
    .array(z.unknown(), { error: "Nicht gespeichert, das Backoffice wurde aktualisiert. Bitte die Seite neu laden." })
    .pipe(Week),
  intervals: Week,
});

/**
 * Replaces the week the page has shown (the tables in shared/utils/openingWeek.ts), in one sync request: Shopware runs
 * it in a single transaction, so the storefront never sees a half-saved week. Rows that stay are not written.
 */
export default defineEventHandler(async (event) => {
  const { was, intervals } = await readValidBody(event, Body);
  const { channel, hours } = await loadBusinessHours(event);
  const stored = hours.map((h) => ({ id: h.id, ...toInterval(h) }));
  if (isSameWeek(stored, intervals)) {
    // the save that wrote it may not have reached the storefronts
    await purgeStorefronts(event, { layout: true });
    return { ok: true };
  }
  if (!isSameWeek(stored, was))
    throw createError({
      statusCode: 409,
      statusMessage: `Nicht gespeichert, die Zeiten wurden inzwischen geändert. Jetzt gilt: ${weekInWords(stored, changedDays(stored, was))}. Bitte prüfen und noch einmal speichern.`,
      data: { current: hours.map(toInterval) },
    });
  const problem = problemsOf(intervals, stored).find(({ refused }) => refused);
  if (problem) throw createError({ statusCode: 400, statusMessage: problem.text });

  const removed = rowsWithout(stored, intervals);
  const added = rowsWithout(intervals, stored);
  const operations = [];
  if (removed.length) {
    operations.push({
      key: "delete-hours",
      action: "delete",
      entity: "shopbite_business_hour",
      payload: removed.map(({ id }) => ({ id })),
    });
  }
  if (added.length) {
    operations.push({
      key: "write-hours",
      action: "upsert",
      entity: "shopbite_business_hour",
      payload: added.map((i) => ({
        id: crypto.randomUUID().replaceAll("-", ""),
        salesChannelId: channel.id,
        dayOfWeek: i.dayOfWeek,
        openingTime: i.openingTime,
        closingTime: i.closingTime,
      })),
    });
  }
  await adminApi(event, "/_action/sync", { method: "POST", body: operations });
  await purgeStorefronts(event, { layout: true });
  return { ok: true };
});
