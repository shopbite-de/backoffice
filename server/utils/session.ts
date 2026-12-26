import type { H3Event } from "h3";
import type { Capability, StaffRole } from "#shared/types/backoffice";

/**
 * The Shopware Admin API tokens live in a sealed, httpOnly cookie. The
 * browser only talks to this server (backend for frontend), so a token can
 * never leak into client code.
 */
export interface BackofficeSession {
  username?: string;
  name?: string;
  role?: StaffRole;
  capabilities?: Capability[];
  /** null = all branches, otherwise only these sales channels */
  channelIds?: string[] | null;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  /** The branch of a login from before it had its own cookie; never written, see `activeBranch` */
  channelId?: string;
  /** Access token of a password confirmation (scope user-verified), for one passkey registration */
  verifiedToken?: string;
  verifiedUntil?: number;
}

const MAX_AGE = 60 * 60 * 24 * 7;

/**
 * An answer writes its cookies whenever it arrives, also after a logout or on top of the next login: the browser asks
 * nobody. So every login has a number, higher than all before it in this browser, and cookies of its own named after
 * it. A late answer can only write or delete those of the login it was sent with. Which login counts is decided by the
 * server when it reads: the one with the highest number, unless ENDED says that it is over. Only a logout and a login
 * write ENDED. All of it is in the browser, so it holds for several instances and after a restart.
 */
const COOKIE = "sb-backoffice";
/** Every login up to this number is over. */
const ENDED = `${COOKIE}-ended`;
/** Number 0 is a login from before logins had numbers. */
const sessionCookie = (login: number) => (login ? `${COOKIE}-${login}` : COOKIE);
const branchCookie = (login: number) => `${sessionCookie(login)}-branch`;

const cookieOptions = (event: H3Event) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: !import.meta.dev && useRuntimeConfig(event).session.secure !== false,
  path: "/",
});

/** The logins the browser has cookies of, the newest first. */
function sentLogins(event: H3Event) {
  return Object.entries(parseCookies(event))
    .flatMap(([name, value]) => {
      const match = value && name.match(/^sb-backoffice(?:-(\d{1,15}))?(?:-branch)?$/);
      return match ? [Number(match[1] ?? 0)] : [];
    })
    .sort((a, b) => b - a);
}

function endedLogin(event: H3Event) {
  const ended = getCookie(event, ENDED) ?? "";
  return /^\d{1,15}$/.test(ended) ? Number(ended) : -1;
}

/** The login this request belongs to, null = not logged in. */
function currentLogin(event: H3Event): number | null {
  if (event.context.login === undefined) {
    const newest = sentLogins(event)[0];
    event.context.login = newest !== undefined && newest > endedLogin(event) ? newest : null;
  }
  return event.context.login;
}

function endLoginsUpTo(event: H3Event, last: number) {
  setCookie(event, ENDED, String(last), { ...cookieOptions(event), maxAge: MAX_AGE });
  for (const login of sentLogins(event)) dropCookies(event, login);
}

function dropCookies(event: H3Event, login: number) {
  deleteCookie(event, sessionCookie(login), cookieOptions(event));
  deleteCookie(event, branchCookie(login), cookieOptions(event));
}

/** A login: the ones before it are over, whoever that was, and nothing of them stays. */
export function newLogin(event: H3Event) {
  const login = Math.max(Date.now(), endedLogin(event) + 1, (sentLogins(event)[0] ?? 0) + 1);
  endLoginsUpTo(event, login - 1);
  event.context.login = login;
}

/** A logout: whatever is still answered for this login does not count any more. */
export function endLogin(event: H3Event) {
  const login = currentLogin(event);
  if (login !== null) endLoginsUpTo(event, login);
  event.context.login = null;
}

export interface ShopwareSession {
  readonly data: BackofficeSession;
  update(change: Partial<BackofficeSession>): Promise<unknown>;
  clear(): Promise<void>;
}

/** The session of the current login. Without one it is empty and writes no cookie. */
export function useShopwareSession(event: H3Event): Promise<ShopwareSession> {
  const { session } = useRuntimeConfig(event);
  const problem = sessionPasswordProblem(session.password);
  if (problem) throw createError({ statusCode: 500, statusMessage: problem });
  const login = currentLogin(event);
  return login === null ? Promise.resolve(NO_SESSION) : sessionOfLogin(event, login, session.password);
}

const NO_SESSION: ShopwareSession = {
  data: {},
  update: () => Promise.reject(createError({ statusCode: 401, statusMessage: "Nicht angemeldet" })),
  clear: () => Promise.resolve(),
};

async function sessionOfLogin(event: H3Event, login: number, password: string): Promise<ShopwareSession> {
  const session = await useSession<BackofficeSession>(event, {
    name: sessionCookie(login),
    password,
    maxAge: MAX_AGE,
    // only the cookie carries the session, never a request header
    sessionHeader: false,
    cookie: cookieOptions(event),
  });
  return {
    get data() {
      return session.data;
    },
    update: (change) => session.update(change),
    async clear() {
      await session.clear();
      // h3 leaves an empty cookie, and every login has another name
      dropCookies(event, login);
      event.context.login = null;
    },
  };
}

/**
 * The active branch has a cookie of its own, written only by the switch. The session cookie is written as a whole by
 * every request that renews the Shopware token, so in there a late answer would bring back the branch from before a
 * switch. It belongs to one login, so the next person starts on their first branch. The id is no secret, and
 * `currentSalesChannel` accepts only the person's branches.
 */
export async function activeBranch(event: H3Event): Promise<string | undefined> {
  const login = currentLogin(event);
  if (login === null) return undefined;
  return getCookie(event, branchCookie(login)) ?? (await useShopwareSession(event)).data.channelId;
}

export function setActiveBranch(event: H3Event, id: string) {
  const login = currentLogin(event);
  if (login !== null) setCookie(event, branchCookie(login), id, { ...cookieOptions(event), maxAge: MAX_AGE });
}
