import type { H3Event } from "h3";
import { FetchError } from "ofetch";
import { isPassing } from "#shared/utils/outage";

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

/** Same OAuth client the Shopware Administration uses for its users. */
const CLIENT_ID = "administration";

/** This restaurant's own Shopware; one backoffice runs per installation. */
const baseUrl = () => useRuntimeConfig().shopwareUrl.replace(/\/$/, "");

async function requestToken(body: Record<string, string>, signal?: AbortSignal): Promise<TokenResponse> {
  return $fetch<TokenResponse>(`${baseUrl()}/api/oauth/token`, {
    method: "POST",
    signal,
    body: { client_id: CLIENT_ID, scope: "write", ...body },
  });
}

/** What the session keeps of a new token. */
function tokensOf(token: TokenResponse) {
  // a page of a proxy, for example, with status 200
  if (typeof token?.access_token !== "string" || typeof token.refresh_token !== "string" || !(token.expires_in > 0))
    throw new FetchError("Shopware answered without a token");
  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    // renew 30 s before Shopware's 10 minutes run out
    expiresAt: Date.now() + (token.expires_in - 30) * 1000,
  };
}
type Tokens = ReturnType<typeof tokensOf>;

/** A login: nothing of the session before it stays, whoever that was. */
async function startSession(event: H3Event, grant: Record<string, string>, extra: Partial<BackofficeSession> = {}) {
  // before Shopware is asked: a login it answers slowly must not count as newer than one sent meanwhile
  const sentAt = Date.now();
  const tokens = tokensOf(await requestToken(grant));
  const data = { ...tokens, ...(await fetchProfile(baseUrl(), tokens.accessToken)) };
  newLogin(event, sentAt);
  const session = await useShopwareSession(event);
  await session.update({ ...data, ...extra });
}

/**
 * A renewal: Shopware takes the refresh token (R1), once, and gives the next one (R2), then the person's rights are
 * read with it (the profile), so a changed role takes effect without a new login. Requests that go out together, or
 * while a slow save has not delivered the new cookie yet, all carry R1, so they share its renewal. In which state it is
 * decides what a request with R1 gets:
 *
 * | State           | The request gets        | Session cookie           | Kept in `renewals` for R1                     |
 * | --------------- | ----------------------- | ------------------------ | --------------------------------------------- |
 * | asked           | waits, up to 20 s       |                          | the request to Shopware, up to 60 s           |
 * | slow (> 20 s)   | 504                     | not written              | the same, the next request joins it           |
 * | lost (> 60 s)   | 504 or 502              | not written              | nothing, the next request asks with R1 again  |
 * | failed          | an error, never 401     | not written              | nothing, the next request asks with R1 again  |
 * | not delivered   | its answer              | R2 and the profile       | R2 for a day; expired by then, R2 is renewed  |
 * | delivered       | (comes with R2)         | R2 and the profile       | R2 for a day, for answers and requests with   |
 * |                 |                         |                          | R1 that are late                              |
 * | profile missing | an error, never 401     | R2 and `profileMissing`  | R2 for a day; the next request reads only the |
 * |                 |                         |                          | profile again                                 |
 * | refused         | 401, the login is over  | mark (session.ts)        | the refusal for a day, it is not asked again  |
 *
 * - Refused is only what Shopware says about the token (400, 401) or the person (401 of the profile). Everything else is
 *   a failure that passes, whatever it looks like: a 404 or 403 of a proxy, a page instead of JSON, half an answer.
 *   Shopware (6.7.17) has no 403 for the profile: a deactivated person gets 401, one without any role 200 and no rights.
 * - The profile is never kept, it is read by the request that writes it. While it is missing nothing else is asked of
 *   Shopware, so nobody works with rights from before. R2 is not used up for that: all answers lead to the same token,
 *   in whatever order they arrive.
 * - Lost: when Shopware did use R1, its next answer is a refusal and the person has to log in again. Nobody but Shopware
 *   knows R2 then. The same goes for a renewal nobody got before this server was restarted.
 */
const renewals = new Map<string, Promise<Tokens>>();
/** One small entry per login and 10 minutes of use. A tablet that slept over night still finds its token. */
const RENEWAL_KEPT_MS = 24 * 60 * 60_000;
const RENEWAL_LIMIT_MS = 60_000;
/** For the renewal and the profile; less than the 30 s the app waits, so it gets an answer that says what is wrong. */
const RENEWAL_WAIT_MS = 20_000;

/** Shopware does not take the token or the person any more. */
class Refused extends Error {}
const refusedBy =
  (...statuses: number[]) =>
  (error: unknown): never => {
    throw error instanceof FetchError && statuses.includes(error.statusCode!) ? new Refused() : error;
  };

/** Its result, or after that time an error, and what still runs is stopped. */
async function inTime<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new FetchError("Shopware takes too long"), { statusCode: 504 }));
      stop.abort();
    }, ms);
  });
  return Promise.race([work(stop.signal), late]).finally(() => clearTimeout(timer));
}

function renewOnce(refreshToken: string): Promise<Tokens> {
  let renewal = renewals.get(refreshToken);
  if (!renewal) {
    const grant = { grant_type: "refresh_token", refresh_token: refreshToken };
    renewal = inTime(RENEWAL_LIMIT_MS, (signal) => requestToken(grant, signal).then(tokensOf, refusedBy(400, 401)));
    renewals.set(refreshToken, renewal);
    const forget = () => renewals.delete(refreshToken);
    const later = () => void setTimeout(forget, RENEWAL_KEPT_MS).unref();
    renewal.then(later, (error) => (error instanceof Refused ? later() : forget()));
  }
  return renewal;
}

/** The newest token that has come from this one, usable for up to 10 minutes. */
async function renew(refreshToken: string): Promise<Tokens> {
  const kept = renewals.has(refreshToken);
  let tokens = await renewOnce(refreshToken);
  while (renewals.has(tokens.refreshToken)) tokens = await renewOnce(tokens.refreshToken);
  return kept && tokens.expiresAt <= Date.now() ? renewOnce(tokens.refreshToken) : tokens;
}

/**
 * Makes the refresh tokens of a login unusable after its logout, the one of a renewal still on its way included.
 * Shopware has no call for one login (`/_action/user/logout` ends those on all devices of the user), but it takes a
 * refresh token only once: an unused one is used up here and its successor thrown away, and a used one that comes again
 * makes Shopware (6.7.17) drop all tokens that came from it. An access token cannot be taken back, it ends after
 * Shopware's 10 minutes; no cookie with it is accepted any more (`endLogin`).
 */
export async function revokeTokens(refreshToken: string) {
  let newest = refreshToken;
  try {
    for (let running; (running = renewals.get(newest));) newest = (await running).refreshToken;
  } catch {
    // that renewal failed: the token is still good, or was used without an answer
  }
  try {
    await requestToken({ grant_type: "refresh_token", refresh_token: newest });
  } catch (error) {
    // used or expired before
    if (error instanceof FetchError && [400, 401].includes(error.statusCode!)) return;
    console.warn("[logout] Shopware did not take the refresh token back, it stays valid until it expires");
  }
}

/**
 * Logs in with a passkey: the signed WebAuthn assertion goes to the ShopBite plugin's
 * grant (grant_type=shopbite_passkey), which answers like a password login.
 */
export async function loginWithPasskey(event: H3Event, credential: unknown) {
  await startSession(event, { grant_type: "shopbite_passkey", credential: JSON.stringify(credential) });
}

/** Logs in with the person's Shopware user; the password is never stored. */
export async function loginWithPassword(event: H3Event, username: string, password: string) {
  await startSession(event, { grant_type: "password", username, password }, { username });
}

/** An access token with which the person's rights were read; the states of its renewal are at `renewals`. */
async function accessToken(event: H3Event, forceRefresh = false) {
  const session = await useShopwareSession(event);
  const { accessToken, refreshToken, expiresAt, profileMissing } = session.data;
  if (!refreshToken) {
    throw createError({ statusCode: 401, statusMessage: "Nicht angemeldet" });
  }
  let tokens: Tokens | undefined;
  if (!forceRefresh && accessToken && expiresAt && expiresAt > Date.now()) {
    if (!profileMissing) return accessToken;
    tokens = { accessToken, refreshToken, expiresAt };
  }
  let renewed;
  try {
    renewed = await inTime(RENEWAL_WAIT_MS, async (signal) => {
      tokens ??= await renew(refreshToken);
      const profile = await fetchProfile(baseUrl(), tokens.accessToken, signal).catch(refusedBy(401));
      return { ...tokens, ...profile, profileMissing: false };
    });
  } catch (error) {
    if (error instanceof Refused) {
      await session.clear();
      throw createError({ statusCode: 401, statusMessage: "Sitzung abgelaufen" });
    }
    if (tokens) await session.update({ ...tokens, profileMissing: true });
    throw renewalFailed(error);
  }
  await session.update(renewed);
  return renewed.accessToken;
}

/** Not refused, so never 401 (the app would log out) and no other status that says something about the request. */
function renewalFailed(error: unknown) {
  const passing = error instanceof FetchError && isPassing(error.statusCode);
  return toH3Error(passing ? error : new FetchError(String(error)));
}

/**
 * Calls the Shopware Admin API as the logged-in user. Shopware checks the
 * user's ACL role on every request, so the backoffice never needs more
 * rights than the person using it.
 */
export async function adminApi<T>(
  event: H3Event,
  path: string,
  options: Parameters<typeof $fetch>[1] = {},
): Promise<T> {
  const call = (token: string) => callShopware<T>(token, path, options);
  try {
    return await call(await accessToken(event));
  } catch (error) {
    if (error instanceof FetchError && error.statusCode === 401) {
      return call(await accessToken(event, true));
    }
    throw toH3Error(error);
  }
}

function callShopware<T>(token: string, path: string, options: Parameters<typeof $fetch>[1] = {}) {
  return $fetch<T>(`${baseUrl()}/api${path}`, {
    ...options,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      ...(options.headers as Record<string, string> | undefined),
    },
  } as Parameters<typeof $fetch>[1]) as Promise<T>;
}

/**
 * A password login with the scope "user-verified", which Shopware (and the ShopBite plugin for
 * passkey registration) asks for before changes to the own user. Only its access token is used,
 * for one action; it never replaces the session's tokens, and a refresh would drop the scope.
 */
export function requestVerifiedToken(username: string, password: string) {
  return requestToken({ grant_type: "password", scope: "write user-verified", username, password });
}

/** The person has to confirm the password (again) before this action. */
export const passwordRequired = () =>
  createError({
    statusCode: 403,
    statusMessage: "Bitte zur Sicherheit Ihr Passwort eingeben",
    data: { passwordRequired: true },
  });

/**
 * Like adminApi(), but with an explicit token (a verified one) and without the refresh retry:
 * an expired or unverified token means asking for the password again.
 */
export async function adminApiWithToken<T>(
  token: string,
  path: string,
  options: Parameters<typeof $fetch>[1] = {},
): Promise<T> {
  try {
    return await callShopware<T>(token, path, options);
  } catch (error) {
    if (error instanceof FetchError) {
      const code = (error.data as { errors?: { code?: string }[] } | undefined)?.errors?.[0]?.code;
      if (error.statusCode === 401 || (error.statusCode === 403 && code === "FRAMEWORK__INVALID_SCOPE_ACCESS_TOKEN")) {
        throw passwordRequired();
      }
    }
    throw toH3Error(error);
  }
}

/** Shopware's error text stays in the server log; the browser gets a plain German message. */
export function toH3Error(error: unknown) {
  if (error instanceof FetchError) {
    const detail = (error.data as { errors?: { detail?: string }[] } | undefined)?.errors?.[0]?.detail;
    console.warn(`[shopware ${error.statusCode ?? "unreachable"}]`, detail ?? error.message);
    return createError({
      statusCode: error.statusCode ?? 502,
      statusMessage:
        error.statusCode === 403
          ? "Dafür fehlt dieser Anmeldung die Berechtigung"
          : !error.statusCode || error.statusCode >= 500
            ? "Shopware ist gerade nicht erreichbar"
            : "Shopware hat die Anfrage abgelehnt",
    });
  }
  return error;
}

export interface SearchResult<T> {
  data: T[];
  total?: number;
}

/** POST /api/search/<entity> with a criteria body. */
export function adminSearch<T>(event: H3Event, entity: string, criteria: Record<string, unknown>) {
  return adminApi<SearchResult<T>>(event, `/search/${entity}`, {
    method: "POST",
    body: criteria,
  });
}
