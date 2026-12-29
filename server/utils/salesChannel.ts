import type { H3Event } from "h3";
import { FetchError } from "ofetch";
import { BRANCH_HEADER } from "#shared/utils/branch";

export interface SalesChannel {
  id: string;
  name: string;
  navigationCategoryId: string;
  currencyId: string;
  languageId: string;
  /** the shop's wall clock, for "today" and "tonight" */
  timeZone: string;
}

interface SalesChannelRow {
  id: string;
  translated: { name: string };
  navigationCategoryId: string;
  currencyId: string;
  languageId: string;
  businessTimeZone?: string | null; // Shopware 6.7.13+
}

/** NUXT_SALES_CHANNELS: "channelId:menuCategoryId,..." (menu category optional, the plugin configuration knows it). */
function configuredChannels() {
  return useRuntimeConfig()
    .salesChannels.split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [id, menuCategoryId] = entry.split(":");
      return { id: id!, menuCategoryId: menuCategoryId || undefined };
    });
}

/** Asked again after a minute; it changes rarely and every request to the menu needs it. */
const MENU_FRESH_MS = 60_000;
/** How long the last answer stands in for one that fails. */
const MENU_KNOWN_MS = 24 * 60 * 60_000;
/** After a failure, so that a save (several reads) and the next taps do not wait for the plugin each time. */
const MENU_RETRY_MS = 10_000;
/** Leaves the reads that follow enough of the 30 s after which a proxy or a person gives up. */
const MENU_WAIT_MS = 10_000;

/**
 * What the plugin said, per sales channel: a person bound to some branches only gets their settings, so one caller's
 * answer must not stand in for the branches it did not include. null = no menu category set.
 */
const menuCache = new Map<string, { menuCategoryId: string | null; readAt: number; askAt: number }>();

/** Asks for all branches of the person at once. Only channels of this Shopware come in, and none stays past its time. */
async function readMenuCategories(event: H3Event) {
  const answer = await inTime(MENU_WAIT_MS, (signal) =>
    adminApi<{ channels?: Record<string, { menuCategoryId?: string | null }> }>(event, "/_action/shopbite/settings", {
      signal,
    }),
  );
  // a page of a proxy, for example, with status 200
  if (!answer?.channels || typeof answer.channels !== "object")
    throw new FetchError("Shopware answered without settings");
  const readAt = Date.now();
  for (const [id, entry] of menuCache) if (readAt - entry.readAt >= MENU_KNOWN_MS) menuCache.delete(id);
  for (const [id, { menuCategoryId }] of Object.entries(answer.channels))
    menuCache.set(id, { menuCategoryId: menuCategoryId || null, readAt, askAt: readAt + MENU_FRESH_MS });
}

/**
 * Shopware says there is no such route. A 404 without Shopware's errors comes from a proxy, while Shopware restarts, and
 * one of the plugin itself has a code of its own.
 */
export const isRouteMissing = (error: { statusCode?: number; cause?: unknown }) =>
  error.statusCode === 404 &&
  !!shopwareError(error.cause) &&
  !shopwareError(error.cause)!.code?.startsWith("SHOPBITE__");

/**
 * The category that holds the branch's menu. NUXT_SALES_CHANNELS wins and needs no answer; else the plugin
 * configuration says it (shopware-plugin#35), and a branch without one there has its menu in the navigation category.
 * Nobody may guess it: a write would land in another part of the category tree. So by what is known of the branch and
 * what the plugin answers:
 *
 * | Answer                            | read < 1 min ago | read < 24 h ago        | never read, or longer ago |
 * | --------------------------------- | ---------------- | ---------------------- | ------------------------- |
 * | the branch's settings             | not asked        | the new value          | the new value             |
 * | settings without this branch      | not asked        | the last value         | 503                       |
 * | 404 of Shopware (older plugin)    | not asked        | navigation category    | navigation category       |
 * | 401 (the login is over)           | not asked        | 401                    | 401                       |
 * | 403 (role without the privilege)  | not asked        | the last value         | 403                       |
 * | anything else: 5xx, a 404 or page | not asked        | the last value         | 503                       |
 * | of a proxy, > 10 s, no connection |                  |                        |                           |
 *
 * With the last value the plugin is asked again after 10 s, without one by the next request. Only what works on the
 * menu calls this, so orders, hours, settings and the login do not depend on it.
 */
export async function menuCategoryOf(event: H3Event, channel: SalesChannel): Promise<string> {
  const configured = configuredChannels().find((c) => c.id === channel.id)?.menuCategoryId;
  if (configured) return configured;
  const known = () => {
    const entry = menuCache.get(channel.id);
    return entry && Date.now() - entry.readAt < MENU_KNOWN_MS ? entry : undefined;
  };
  let entry = known();
  if (!entry || entry.askAt <= Date.now()) {
    let failure: { statusCode?: number } | undefined;
    try {
      await readMenuCategories(event);
      if (known() === entry) console.warn(`[menu] the plugin's settings leave out the branch ${channel.id}`);
    } catch (error) {
      failure = error as { statusCode?: number };
      if (failure.statusCode === 401) throw error;
      if (isRouteMissing(failure)) return channel.navigationCategoryId;
      // adminApi has logged the errors it made readable
      if (!isError(error)) logShopwareError(error);
    }
    entry = known();
    if (!entry) {
      if (failure?.statusCode === 403) throw failure;
      throw createError({
        statusCode: 503,
        statusMessage: "Die Speisekarte lässt sich gerade nicht laden. Bitte gleich noch einmal versuchen.",
      });
    }
    entry.askAt = Math.max(entry.askAt, Date.now() + MENU_RETRY_MS);
  }
  return entry.menuCategoryId ?? channel.navigationCategoryId;
}

async function searchChannels(event: H3Event, listed: string[], channelIds?: string[] | null) {
  const filter: Record<string, unknown>[] = listed.length
    ? [{ type: "equalsAny", field: "id", value: listed }]
    : [{ type: "equals", field: "active", value: true }];
  if (channelIds) filter.push({ type: "equalsAny", field: "id", value: channelIds.length ? channelIds : ["-"] });
  const { data } = await adminSearch<SalesChannelRow>(event, "sales-channel", {
    filter,
    includes: {
      sales_channel: ["id", "translated", "navigationCategoryId", "currencyId", "languageId", "businessTimeZone"],
    },
  });
  return data;
}

/**
 * The branches (sales channels) the logged-in person works for: the
 * configured list in its order, else every active channel of the instance,
 * narrowed to the person's own branches (user custom field, see profile.ts).
 */
export async function restaurantChannels(event: H3Event): Promise<SalesChannel[]> {
  const listed = configuredChannels().map((c) => c.id);
  const session = await useShopwareSession(event);
  // once per request, which asks for its branch several times
  event.context.channelRows ??= searchChannels(event, listed, session.data.channelIds);
  const result: SalesChannelRow[] = await event.context.channelRows;
  // a search may have renewed the token, and with it the person's branches
  const allowed = session.data.channelIds;
  const rows = result.filter((row) => !allowed || allowed.includes(row.id));
  const order = (id: string) => (listed.includes(id) ? listed.indexOf(id) : 0);
  return rows
    .sort((a, b) => order(a.id) - order(b.id))
    .map((row) => ({
      id: row.id,
      name: row.translated.name,
      navigationCategoryId: row.navigationCategoryId,
      currencyId: row.currencyId,
      languageId: row.languageId,
      timeZone: shopTimeZone(row.businessTimeZone),
    }));
}

/**
 * The channel picked in the header; menu, hours and settings are per channel. A request that names its branch gets
 * this one or 412, never another: a second tab may have switched it.
 */
export async function currentSalesChannel(event: H3Event): Promise<SalesChannel> {
  const active = await activeBranch(event);
  const channels = await restaurantChannels(event);
  const channel = channels.find((c) => c.id === active) ?? channels[0];
  if (!channel) {
    throw createError({ statusCode: 500, statusMessage: "Kein Verkaufskanal gefunden" });
  }
  const named = getRequestHeader(event, BRANCH_HEADER);
  if (named && named !== channel.id) {
    throw createError({
      statusCode: 412,
      statusMessage: "Nicht gespeichert, inzwischen ist eine andere Filiale aktiv. Bitte oben entscheiden.",
      data: { branch: { id: channel.id, name: channel.name } },
    });
  }
  return channel;
}

/**
 * Runs before every route of a branch (auth middleware), also where the handler itself needs no channel: a request that
 * names its branch gets it confirmed in the same header or is refused, and a write has to name one.
 */
export async function assertBranch(event: H3Event) {
  if (getRequestHeader(event, BRANCH_HEADER)) {
    setResponseHeader(event, BRANCH_HEADER, (await currentSalesChannel(event)).id);
    return;
  }
  if (isRead(event.method)) return;
  // a page from before an update of the backoffice: it can only show the person's single branch, unless that changed
  const channels = await restaurantChannels(event);
  const active = await activeBranch(event);
  if (channels.length !== 1 || (active && active !== channels[0]!.id)) {
    throw createError({
      statusCode: 428,
      statusMessage: "Nicht gespeichert, das Backoffice wurde aktualisiert. Bitte die Seite neu laden.",
    });
  }
}
