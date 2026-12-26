import type { H3Event } from "h3";
import { FetchError } from "ofetch";

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

/** Same OAuth client the Shopware Administration uses for its users. */
const CLIENT_ID = "administration";

/** This restaurant's own Shopware; one backoffice runs per installation. */
const baseUrl = () => useRuntimeConfig().shopwareUrl.replace(/\/$/, "");

async function requestToken(body: Record<string, string>): Promise<TokenResponse> {
  return $fetch<TokenResponse>(`${baseUrl()}/api/oauth/token`, {
    method: "POST",
    body: { client_id: CLIENT_ID, scope: "write", ...body },
  });
}

/** What the session keeps of a new token. */
const tokensOf = (token: TokenResponse) => ({
  accessToken: token.access_token,
  refreshToken: token.refresh_token,
  // renew 30 s before Shopware's 10 minutes run out
  expiresAt: Date.now() + (token.expires_in - 30) * 1000,
});
type Tokens = ReturnType<typeof tokensOf>;

/**
 * Role and branches are read again with every new token (every 10 minutes), so a changed role in Shopware takes effect
 * without a new login.
 */
const withProfile = async (tokens: Tokens) => ({
  ...tokens,
  ...(await fetchProfile(baseUrl(), tokens.accessToken)),
});

/** A login: nothing of the session before it stays, whoever that was. */
async function startSession(event: H3Event, grant: Record<string, string>, extra: Partial<BackofficeSession> = {}) {
  // before Shopware is asked: a login it answers slowly must not count as newer than one sent meanwhile
  const sentAt = Date.now();
  const data = await withProfile(tokensOf(await requestToken(grant)));
  newLogin(event, sentAt);
  const session = await useShopwareSession(event);
  await session.update({ ...data, ...extra });
}

/** Shopware is unreachable, too slow, busy or fails: it has not said anything about the token or the person. */
const isPassing = (error: unknown) =>
  error instanceof FetchError &&
  (!error.statusCode || error.statusCode >= 500 || [408, 429].includes(error.statusCode));

/** Longer than a request may take (30 s): until then the browser may still send the cookie from before a renewal. */
const RENEWAL_KEPT_MS = 60_000;
/**
 * How long a request waits for a renewal; twice as long is still less than the 30 s the app waits, whose reads try once
 * more. The renewal itself goes on: a slow Shopware may have used the token already, so its answer is still needed.
 */
const RENEWAL_WAIT_MS = 10_000;
interface Renewal {
  tokens: Promise<Tokens>;
  session?: ReturnType<typeof withProfile>;
}
const renewals = new Map<string, Renewal>();

/**
 * Shopware takes a refresh token only once. Requests that go out together, or while a slow save has not delivered
 * the new cookie yet, all carry the same one: they share its renewal, else all but the first would log the person out.
 * The new token and a refusal are kept, a passing failure is shared only by the requests that wait for it: the next
 * one tries again, and after a failed profile it only reads that again.
 */
function renew(refreshToken: string): Renewal & Required<Pick<Renewal, "session">> {
  let renewal = renewals.get(refreshToken);
  if (!renewal) {
    const grant = { grant_type: "refresh_token", refresh_token: refreshToken };
    renewal = { tokens: requestToken(grant).then(tokensOf) };
    renewals.set(refreshToken, renewal);
    const forget = () => renewals.delete(refreshToken);
    const later = () => void setTimeout(forget, RENEWAL_KEPT_MS).unref();
    renewal.tokens.then(later, (error) => (isPassing(error) ? forget() : later()));
  }
  const shared = renewal;
  const session = (shared.session ??= shared.tokens.then(withProfile));
  session.catch((error) => {
    if (isPassing(error) && shared.session === session) shared.session = undefined;
  });
  return { tokens: shared.tokens, session };
}

/** Its result, or a passing failure when that takes too long. */
async function inTime<T>(renewal: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    const error = Object.assign(new FetchError("the renewal takes too long"), { statusCode: 504 });
    timer = setTimeout(() => reject(error), RENEWAL_WAIT_MS);
  });
  return Promise.race([renewal, late]).finally(() => clearTimeout(timer));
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
    for (let running; (running = renewals.get(newest));) newest = (await running.tokens).refreshToken;
  } catch {
    // that renewal failed: the token is still good, or was used without an answer
  }
  try {
    await requestToken({ grant_type: "refresh_token", refresh_token: newest });
  } catch (error) {
    // used or expired before
    if (!isPassing(error)) return;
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

async function accessToken(event: H3Event, forceRefresh = false) {
  const session = await useShopwareSession(event);
  const { accessToken, refreshToken, expiresAt } = session.data;
  if (!refreshToken) {
    throw createError({ statusCode: 401, statusMessage: "Nicht angemeldet" });
  }
  if (!forceRefresh && accessToken && expiresAt && expiresAt > Date.now()) {
    return accessToken;
  }
  const renewal = renew(refreshToken);
  try {
    const renewed = await inTime(renewal.session);
    await session.update(renewed);
    return renewed.accessToken;
  } catch (error) {
    if (!isPassing(error)) {
      await session.clear();
      throw createError({ statusCode: 401, statusMessage: "Sitzung abgelaufen" });
    }
    // the refresh token before is used up, so the browser needs the new one; as an expired one, because the person's
    // rights have not been read: nothing is asked of Shopware with it but the next renewal
    const tokens = await Promise.race([renewal.tokens, null]).catch(() => null);
    if (tokens) await session.update({ ...tokens, expiresAt: 0 });
    // never 401: the app would log out
    throw toH3Error(error);
  }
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
