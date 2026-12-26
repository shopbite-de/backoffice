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
  /** The rights have not been read with this token: nothing may be done with it but that (`accessToken`) */
  profileMissing?: boolean;
  /** The branch of a login from before it had its own cookie; never written, see `activeBranch` */
  channelId?: string;
  /** Access token of a password confirmation (scope user-verified), for one passkey registration */
  verifiedToken?: string;
  verifiedUntil?: number;
}

const MAX_AGE = 60 * 60 * 24 * 7;

/** How far a login's number may be ahead of this server's clock; the clocks of instances differ a little. */
const MAX_AHEAD = 60 * 60 * 24 * 1000;

/**
 * An answer writes its cookies whenever it arrives, also after a logout or on top of the next login: the browser asks
 * nobody. So every login has a number, the time it was sent and higher than all the browser has sent with it, and
 * cookies of its own named after it.
 * The server decides when it reads: the highest number among all cookies counts, whatever the cookie is, and that login
 * is over when it has its mark or no session.
 *
 * | Answer, whenever it arrives     | -<n> (session) | -<n>-branch | -<n>-ended (mark) | cookies of lower numbers |
 * | ------------------------------- | -------------- | ----------- | ----------------- | ------------------------ |
 * | login n                         | writes         |             |                   | deletes                  |
 * | renewal in login n              | writes         |             |                   |                          |
 * | renewal without the profile (1) | writes         |             |                   |                          |
 * | failed renewal (2)              |                |             |                   |                          |
 * | switch of the branch            |                | writes      |                   |                          |
 * | refused renewal (3), logout     | deletes        | deletes     | writes            | deletes                  |
 * | request in a login that is over | deletes        | deletes     | writes            | deletes                  |
 * | request without a login         |                |             |                   |                          |
 *
 * (1) Shopware gave a new token and failed right after it: the session keeps the token and that the rights are missing.
 * (2) An error of that request, the login goes on. (3) Shopware does not take the token or the person any more.
 * What a renewal does in each case: the table at `Login` in adminApi.ts. All answers of a login lead to its newest
 * token, whichever session arrives last: an older token is followed there to the one that came from it.
 *
 * Only an answer that itself leaves a cookie of number n deletes lower ones, so the highest number in the browser never
 * goes down, and only a login raises it. A mark is deleted only together with a higher number. So a login that is over
 * or was replaced stays so in any order of answers, and the next login clears up what late answers have left. All of it
 * is in the browser, so it holds for several instances and after a restart. A copy of the cookies in another browser
 * never gets the mark: `endedLogins` refuses that one.
 */
const COOKIE = "sb-backoffice";
/** Number 0 is a login from before logins had numbers. */
const sessionCookie = (login: number) => (login ? `${COOKIE}-${login}` : COOKIE);
const branchCookie = (login: number) => `${sessionCookie(login)}-branch`;
const endedCookie = (login: number) => `${sessionCookie(login)}-ended`;

const cookieOptions = (event: H3Event) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: !import.meta.dev && useRuntimeConfig(event).session.secure !== false,
  path: "/",
});

/** The logins the browser has any cookie of. */
function sentLogins(event: H3Event) {
  return Object.entries(parseCookies(event)).flatMap(([name, value]) => {
    const match = value && name.match(/^sb-backoffice(?:-([1-9]\d{0,14}))?(?:-branch|-ended)?$/);
    return match ? [Number(match[1] ?? 0)] : [];
  });
}

/** The highest number the browser has a cookie of. One far in the future is none of ours, or from a wrong clock. */
function newestLogin(event: H3Event): number | undefined {
  const logins = sentLogins(event).filter((login) => login <= Date.now() + MAX_AHEAD);
  return logins.length ? Math.max(...logins) : undefined;
}

/** The login this request belongs to, null = not logged in. */
function currentLogin(event: H3Event): number | null {
  if (event.context.login === undefined) {
    const newest = newestLogin(event);
    const loggedIn =
      newest !== undefined && !!getCookie(event, sessionCookie(newest)) && !getCookie(event, endedCookie(newest));
    event.context.login = loggedIn ? newest : null;
  }
  return event.context.login;
}

/** Deletes everything the browser has sent, implausible numbers too. Only for an answer that leaves a cookie of the newest login or a new one. */
function dropLogins(event: H3Event) {
  for (const login of sentLogins(event))
    for (const cookie of [sessionCookie, branchCookie, endedCookie])
      deleteCookie(event, cookie(login), cookieOptions(event));
}

/**
 * A login: in this browser the ones before it are over, whoever that was, and nothing of them stays. A copy of their
 * cookies still works: only a logout or a refusal puts a login into `endedLogins`.
 */
export function newLogin(event: H3Event, sentAt: number) {
  dropLogins(event);
  event.context.login = Math.max(sentAt, (newestLogin(event) ?? 0) + 1);
}

/**
 * A logout, or a login that cannot go on: whatever is still answered for it does not count any more. Also without a
 * session, as long as the browser has a cookie of the login: its session may be on the way.
 */
export function endLogin(event: H3Event) {
  const login: number | undefined = event.context.login ?? newestLogin(event);
  event.context.login = null;
  dropLogins(event);
  if (login === undefined) return;
  // of a login that is refused at once, the browser has not sent anything
  deleteCookie(event, sessionCookie(login), cookieOptions(event));
  setCookie(event, endedCookie(login), "1", { ...cookieOptions(event), maxAge: MAX_AGE });
}

/**
 * The logins that are over, by a logout or a refusal, so a copy of any of their cookies is refused at once: whichever
 * token is in it, and whether Shopware has heard of the logout or not. By the id of the session: it is sealed in the
 * cookie, random for each login and the same in all its cookies (the number is only the cookie's name, which a copy can
 * change). Until when: a session cookie counts for `MAX_AGE` from its login, however often it was written since, and
 * Shopware's refresh tokens live as long (`P1W`), so `MAX_AGE` after the end there is nothing left to refuse. Only in
 * memory: a restart forgets it.
 */
const endedLogins = new Map<string, number>();
/** The upper bound; at under 200 bytes each, 2 MB. Each took a login that worked: nobody fills it without a password. */
const ENDED_MAX = 10_000;

export const hasEnded = (id?: string) => !!id && (endedLogins.get(id) ?? 0) > Date.now();

export function rememberEnded(id: string) {
  if (hasEnded(id)) return;
  endedLogins.set(id, Date.now() + MAX_AGE * 1000);
  // the oldest come first
  for (const [old, until] of endedLogins) {
    if (until > Date.now() && endedLogins.size <= ENDED_MAX) return;
    endedLogins.delete(old);
  }
}

export interface ShopwareSession {
  readonly data: BackofficeSession;
  /** 401 when the login has ended since the request came in */
  update(change: Partial<BackofficeSession>): Promise<unknown>;
  /** Ends the login, for every copy of its cookies too. */
  clear(): Promise<void>;
}

/** The session of the current login. Without one, or when it is over, it is empty and cannot be written. */
export function useShopwareSession(event: H3Event): Promise<ShopwareSession> {
  const { session } = useRuntimeConfig(event);
  const problem = sessionPasswordProblem(session.password);
  if (problem) throw createError({ statusCode: 500, statusMessage: problem });
  const login = currentLogin(event);
  return login === null ? Promise.resolve(NO_SESSION) : sessionOfLogin(event, login, session.password);
}

const notLoggedIn = () => createError({ statusCode: 401, statusMessage: "Nicht angemeldet" });

const NO_SESSION: ShopwareSession = {
  data: {},
  update: () => Promise.reject(notLoggedIn()),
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
  // `clear()` takes it from the session, but other calls of the same request may still be running
  const { id } = session;
  if (hasEnded(id)) {
    endLogin(event);
    return NO_SESSION;
  }
  return {
    get data() {
      return session.data;
    },
    async update(change) {
      if (hasEnded(id)) {
        endLogin(event);
        throw notLoggedIn();
      }
      await session.update(change);
    },
    async clear() {
      // a cookie that is none of ours has an id as well, a new one each time
      if (id && session.data.refreshToken) rememberEnded(id);
      await session.clear();
      endLogin(event);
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
