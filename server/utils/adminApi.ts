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

/** What the session keeps of a new token. Its time runs from when Shopware was asked, never from a late answer. */
function tokensOf(token: TokenResponse, askedAt: number) {
  // a page of a proxy, for example, with status 200
  if (typeof token?.access_token !== "string" || typeof token.refresh_token !== "string" || !(token.expires_in > 0))
    throw new FetchError("Shopware answered without a token");
  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    // renew 30 s before Shopware's 10 minutes run out
    expiresAt: askedAt + (token.expires_in - 30) * 1000,
  };
}
type Tokens = ReturnType<typeof tokensOf>;

/** Runs the attempt, or refuses it; the password login passes its limiter. */
type Limit = <T>(signal: AbortSignal, attempt: () => Promise<T>) => Promise<T>;
const unlimited: Limit = (_signal, attempt) => attempt();

/**
 * A login: nothing of the session before it stays, whoever that was. What each failure means: the table in login.ts.
 * Nothing is written before Shopware has given the token and the profile.
 */
async function startSession(
  event: H3Event,
  grant: Record<string, string>,
  extra: Partial<BackofficeSession> = {},
  limit = unlimited,
) {
  // before Shopware is asked: a login it answers slowly must not count as newer than one sent meanwhile
  const sentAt = Date.now();
  let tokens: Tokens | undefined;
  let data;
  try {
    data = await inTime(LOGIN_WAIT_MS, (signal) =>
      limit(signal, async () => {
        tokens = await requestLogin(grant, signal);
        return { ...tokens, ...(await fetchProfile(baseUrl(), tokens.accessToken, signal).catch(refusedBy(401))) };
      }),
    );
  } catch (error) {
    if (!tokens) throw error;
    // nobody has got it; not awaited, Shopware is failing right now
    void revokeTokens(tokens.refreshToken);
    throw error instanceof Refused ? error : profileUnread(error);
  }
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
 * | State           | A request with R1 gets  | Session cookie           | Kept in `logins`                              |
 * | --------------- | ----------------------- | ------------------------ | --------------------------------------------- |
 * | asked           | waits, up to 20 s       |                          | the request to Shopware, up to 60 s           |
 * | slow (> 20 s)   | 504                     | not written              | the same, the next request joins it           |
 * | lost (> 60 s)   | 504 or 502              | not written              | nothing, the next request asks with R1 again  |
 * | failed          | an error, never 401     | not written              | nothing, the next request asks with R1 again  |
 * | not delivered   | its answer              | R2 and the profile       | R1 → R2 for a day; expired by then, R2 is     |
 * |                 |                         |                          | renewed                                       |
 * | profile missing | an error, never 401     | R2 and `profileMissing`  | the same; the next request reads only the     |
 * |                 |                         |                          | profile again                                 |
 * | successor seen  | its answer, 10 minutes  | the newest token and the | R1 for 10 more minutes, then it is Shopware's |
 * |                 | long, then as refused   | profile                  | to see that a used token comes again          |
 * | refused         | 401, the login is over  | mark (session.ts)        | as login ended                                |
 * | login ended     | 401, whichever token it | mark (session.ts)        | no token; `endedLogins` (session.ts) refuses  |
 * |                 | has, also an unexpired  |                          | every cookie of the login                     |
 *
 * - Refused is only what Shopware says about the token (400, 401) or the person (401 of the profile). Everything else is
 *   a failure that passes, whatever it looks like: a 404 or 403 of a proxy, a page instead of JSON, half an answer.
 *   Shopware (6.7.17) has no 403 for the profile: a deactivated person gets 401, one without any role 200 and no rights.
 * - The profile is never kept, it is read by the request that writes it. While it is missing nothing else is asked of
 *   Shopware, so nobody works with rights from before. R2 is not used up for that: all answers lead to the same token,
 *   in whatever order they arrive.
 * - An old cookie is worth the login only while nobody has shown to have the next one. Successor seen: a request came
 *   with R2 or a later token, so the browser has it. Login ended: by a logout, whether Shopware takes the token back or
 *   not, or by a refusal; a renewal that is still running then keeps nothing, and the requests that wait for it get 401
 *   (`update` of the session) before they ask Shopware for anything but the profile.
 * - Lost: when Shopware did use R1, its next answer is a refusal and the person has to log in again. Nobody but Shopware
 *   knows R2 then. The same goes for a renewal nobody got before this server was restarted.
 */
interface Login {
  /** the refresh token that has not been used, as far as this server knows */
  newest: string;
  /** what came with it, after a renewal */
  tokens?: Tokens;
  running?: Promise<Tokens>;
  ended?: boolean;
  /** all its refresh tokens in `logins`, oldest first, and until when */
  known: Map<string, { until: number; timer: ReturnType<typeof setTimeout> }>;
}
/** By refresh token. A login has two or three; one whose answers never arrive gets one more in 10 minutes. */
const logins = new Map<string, Login>();
/** The upper bound of a login, about 200 kB. */
const KNOWN_MAX = 200;
/** Nobody has got the next token: a tablet that slept over night still finds it. */
const UNDELIVERED_MS = 24 * 60 * 60_000;
/**
 * The browser has the next token. What can still come with the old one: a request that was on its way, and one after an
 * answer that was and wrote the old session. Node and the browsers give up on an answer after 5 minutes; as long again
 * for the person's next tap ("Heute" asks every 20 s).
 */
const SEEN_MS = 10 * 60_000;
const RENEWAL_LIMIT_MS = 60_000;
/** For the renewal and the profile; less than the 30 s the app waits, so it gets an answer that says what is wrong. */
const RENEWAL_WAIT_MS = 20_000;
/** The same for a login or a password confirmation. */
export const LOGIN_WAIT_MS = RENEWAL_WAIT_MS;

/** Shopware does not take the token, the person or the password. */
export class Refused extends Error {}
const refusedBy =
  (...statuses: number[]) =>
  (error: unknown): never => {
    throw error instanceof FetchError && statuses.includes(error.statusCode!) ? new Refused() : error;
  };

/**
 * What Shopware's token endpoint says about this app and not about the person, by `code`: unsupported grant, invalid
 * client, invalid scope, unauthorized client (league/oauth2-server), and an unknown client (Shopware 6.7.17, a 403).
 * All of it is checked before the password, so such an answer tells nothing about it. Any other 400 or 401 is a refusal
 * of the person.
 */
const APP_REFUSED = ["2", "4", "5", "14", "FRAMEWORK__API_INVALID_ACCESS_KEY"];

/** The token for a password or a passkey, or `Refused`. */
async function requestLogin(grant: Record<string, string>, signal: AbortSignal): Promise<Tokens> {
  const askedAt = Date.now();
  const token = await requestToken(grant, signal).catch((error) => {
    const code = shopwareError(error)?.code;
    if ([400, 401, 403].includes(error?.statusCode) && code && APP_REFUSED.includes(code))
      throw appRefused(error, grant.grant_type === "shopbite_passkey" && code === "2");
    return refusedBy(400, 401)(error);
  });
  return tokensOf(token, askedAt);
}

/** Its result, or after that time an error, and what still runs is stopped. */
export async function inTime<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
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

const loginOf = (refreshToken: string): Login => logins.get(refreshToken) ?? { newest: refreshToken, known: new Map() };

function forget(login: Login, token: string) {
  clearTimeout(login.known.get(token)?.timer);
  login.known.delete(token);
  if (logins.get(token) === login) logins.delete(token);
}

function keep(login: Login, token: string, ms: number) {
  clearTimeout(login.known.get(token)?.timer);
  const timer = setTimeout(() => forget(login, token), ms);
  timer.unref();
  login.known.set(token, { until: Date.now() + ms, timer });
  logins.set(token, login);
  if (login.known.size > KNOWN_MAX) forget(login, login.known.keys().next().value!);
}

/** A request carries this token, so the browser has it and needs the older ones only for what is on its way. */
function seen(refreshToken: string) {
  const login = logins.get(refreshToken);
  for (const [token, { until }] of login?.known ?? []) {
    if (token === refreshToken) return;
    if (until > Date.now() + SEEN_MS) keep(login!, token, SEEN_MS);
  }
}

/** Forgets the tokens of a login that is over, and a renewal that is still running keeps none. */
function endRenewals(login: Login) {
  login.ended = true;
  login.tokens = undefined;
  for (const token of [...login.known.keys()]) forget(login, token);
  // one that is being renewed for the first time
  logins.delete(login.newest);
}

/** The newest tokens of the login this one belongs to. */
function renew(refreshToken: string): Promise<Tokens> {
  const login = loginOf(refreshToken);
  if (login.running) return login.running;
  const { newest, tokens } = login;
  // somebody else has renewed it
  if (tokens && newest !== refreshToken && tokens.expiresAt > Date.now()) return Promise.resolve(tokens);
  logins.set(refreshToken, login);
  return (login.running = askForTokens(login));
}

async function askForTokens(login: Login): Promise<Tokens> {
  const used = login.newest;
  const askedAt = Date.now();
  const grant = { grant_type: "refresh_token", refresh_token: used };
  try {
    const tokens = await inTime(RENEWAL_LIMIT_MS, async (signal) =>
      tokensOf(await requestToken(grant, signal).catch(refusedBy(400, 401)), askedAt),
    );
    login.newest = tokens.refreshToken;
    if (!login.ended) {
      login.tokens = tokens;
      keep(login, used, UNDELIVERED_MS);
      keep(login, tokens.refreshToken, UNDELIVERED_MS);
    }
    return tokens;
  } catch (error) {
    if (error instanceof Refused) endRenewals(login);
    else if (!login.known.has(used)) logins.delete(used);
    throw error;
  } finally {
    login.running = undefined;
  }
}

/**
 * Makes the refresh tokens of a login unusable after its logout, the one of a renewal still on its way included.
 * This server forgets them at once. Shopware has no call for one login (`/_action/user/logout` ends those on all devices
 * of the user), but it takes a refresh token only once: an unused one is used up here and its successor thrown away, and
 * a used one that comes again makes Shopware (6.7.17) drop all tokens that came from it. An access token cannot be taken
 * back, it ends after Shopware's 10 minutes; no cookie with it is accepted any more (`endedLogins` in session.ts).
 */
export async function revokeTokens(refreshToken: string) {
  const login = loginOf(refreshToken);
  endRenewals(login);
  // when that renewal fails, the token is still good, or was used without an answer
  await login.running?.catch(() => {});
  try {
    await requestToken({ grant_type: "refresh_token", refresh_token: login.newest });
  } catch (error) {
    // used or expired before
    if (error instanceof FetchError && [400, 401].includes(error.statusCode!)) return;
    console.warn("[token] Shopware did not take the refresh token back, it stays valid until it expires");
  }
}

/**
 * Logs in with a passkey: the signed WebAuthn assertion goes to the ShopBite plugin's
 * grant (grant_type=shopbite_passkey), which answers like a password login.
 */
export async function loginWithPasskey(event: H3Event, credential: unknown) {
  await startSession(event, { grant_type: "shopbite_passkey", credential: JSON.stringify(credential) });
}

/** Logs in with the person's Shopware user, behind the login limiter; the password is never stored. */
export async function loginWithPassword(event: H3Event, username: string, password: string) {
  await startSession(event, { grant_type: "password", username, password }, { username }, (signal, attempt) =>
    withinLoginLimit(event, username, signal, attempt),
  );
}

/** An access token with which the person's rights were read; the states of its renewal are at `Login`. */
async function accessToken(event: H3Event, forceRefresh = false) {
  const session = await useShopwareSession(event);
  const { accessToken, refreshToken, expiresAt, profileMissing } = session.data;
  if (!refreshToken) {
    throw createError({ statusCode: 401, statusMessage: "Nicht angemeldet" });
  }
  // the token of its cookie, not one that this request has renewed itself and the browser may never get
  if (!event.context.tokenSeen) seen(refreshToken);
  event.context.tokenSeen = true;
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
      endRenewals(loginOf(refreshToken));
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
  const call = async (renewed = false) => callShopware<T>(await accessToken(event, renewed), path, options);
  try {
    return await call().catch((error) => {
      if (error instanceof FetchError && error.statusCode === 401) return call(true);
      throw error;
    });
  } catch (error) {
    // a second 401 stays one
    throw toH3Error(error);
  }
}

function callShopware<T>(token: string, path: string, options: Parameters<typeof $fetch>[1] = {}) {
  return $fetch<T>(`${baseUrl()}/api${path}`, {
    ...options,
    headers: {
      Accept: "application/json",
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(options.headers as Record<string, string> | undefined),
    },
  } as Parameters<typeof $fetch>[1]) as Promise<T>;
}

/**
 * A password login with the scope "user-verified", which Shopware (and the ShopBite plugin for
 * passkey registration) asks for before changes to the own user. Only its access token is used,
 * for one action; it never replaces the session's tokens, and a refresh would drop the scope.
 * Behind the login limiter, like the login itself.
 */
export function requestVerifiedToken(event: H3Event, username: string, password: string) {
  const grant = { grant_type: "password", scope: "write user-verified", username, password };
  return inTime(LOGIN_WAIT_MS, (signal) =>
    withinLoginLimit(event, username, signal, () => requestLogin(grant, signal)),
  );
}

/**
 * The WebAuthn options (a one-time challenge) for a passkey login, or with a verified token for a new passkey. Its
 * errors are for `loginProblem`, or say already what is wrong.
 */
export async function requestPasskeyOptions(
  step: "login-options" | "register-options",
  signal: AbortSignal,
  token = "",
) {
  const path = `/_action/shopbite/passkey/${step}`;
  const options = await callShopware<Record<string, unknown>>(token, path, { method: "POST", signal }).catch(
    (error) => {
      if (token && needsPassword(error)) throw passwordRequired();
      // no such route in Shopware (a 404 of a proxy is none of its errors), or not configured in the plugin
      if (shopwareError(error) && [400, 401, 404].includes(error.statusCode)) throw passkeysMissing();
      throw error;
    },
  );
  // the page of a proxy, for example
  if (typeof options?.challenge !== "string") throw new FetchError("Shopware answered without a challenge");
  return options;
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
    throw needsPassword(error) ? passwordRequired() : toH3Error(error);
  }
}

/** Shopware does not take the token, or not as a verified one. */
const needsPassword = (error: unknown) =>
  error instanceof FetchError &&
  (error.statusCode === 401 ||
    (error.statusCode === 403 && shopwareError(error)?.code === "FRAMEWORK__INVALID_SCOPE_ACCESS_TOKEN"));

interface ShopwareError {
  code?: string;
  detail?: string;
  meta?: { parameters?: { seconds?: unknown } };
}
/** The first error of Shopware's answer, undefined when the answer is not from Shopware. */
export const shopwareError = (error: unknown) =>
  error instanceof FetchError ? (error.data as { errors?: ShopwareError[] } | undefined)?.errors?.[0] : undefined;

/**
 * An answer that broke off in the middle of its body is no `FetchError`, but the runtime's own TypeError: Bun gives it a
 * code like ECONNRESET and no stack, Node a cause with a code like UND_ERR_SOCKET. Their codes for wrong arguments and
 * the like start with ERR_ and are not meant here.
 */
function brokeOff(error: unknown) {
  const { code, cause } = (error ?? {}) as { code?: unknown; cause?: { code?: unknown } };
  return [code, cause?.code].some((c) => typeof c === "string" && /^(E[A-Z]+|UND_ERR_\w+|Connection\w+)$/.test(c));
}

/** Anything but an answer, or a lost one, may be a mistake of ours: with its stack, so it can be found. */
export function logShopwareError(error: unknown) {
  if (error instanceof FetchError)
    console.warn(`[shopware ${error.statusCode ?? "unreachable"}]`, shopwareError(error)?.detail ?? error.message);
  else if (brokeOff(error)) console.warn("[shopware unreachable]", String(error));
  else console.error("[shopware] unexpected error:", (error as Error | undefined)?.stack ?? String(error));
}

/** Shopware's error text stays in the server log; the browser gets a plain German message. */
export function toH3Error(error: unknown) {
  if (error instanceof FetchError) {
    logShopwareError(error);
    return createError({
      statusCode: error.statusCode ?? 502,
      statusMessage:
        error.statusCode === 403
          ? "Dafür fehlt dieser Anmeldung die Berechtigung"
          : !error.statusCode || error.statusCode >= 500
            ? "Shopware ist gerade nicht erreichbar"
            : "Shopware hat die Anfrage abgelehnt",
      // for the server only, never sent
      cause: error,
    });
  }
  return error;
}

export interface SearchResult<T> {
  data: T[];
  total?: number;
}

/** POST /api/search/<entity> with a criteria body. */
export function adminSearch<T>(
  event: H3Event,
  entity: string,
  criteria: Record<string, unknown>,
  signal?: AbortSignal,
) {
  return adminApi<SearchResult<T>>(event, `/search/${entity}`, {
    method: "POST",
    body: criteria,
    signal,
  });
}
