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

export function useShopwareSession(event: H3Event) {
  const { session } = useRuntimeConfig(event);
  const problem = sessionPasswordProblem(session.password);
  if (problem) throw createError({ statusCode: 500, statusMessage: problem });
  return useSession<BackofficeSession>(event, {
    name: "sb-backoffice",
    password: session.password,
    maxAge: MAX_AGE,
    // only the cookie carries the session, never a request header
    sessionHeader: false,
    cookie: cookieOptions(event),
  });
}

const cookieOptions = (event: H3Event) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: !import.meta.dev && useRuntimeConfig(event).session.secure !== false,
});

/**
 * The active branch has a cookie of its own, written only by the switch, dropped by the logout and by every login. The session cookie
 * is written as a whole by every request that renews the Shopware token, so in there a late answer would bring back
 * the branch from before a switch. The id is no secret, and `currentSalesChannel` accepts only the person's branches.
 */
const BRANCH_COOKIE = "sb-backoffice-branch";

export async function activeBranch(event: H3Event): Promise<string | undefined> {
  return getCookie(event, BRANCH_COOKIE) ?? (await useShopwareSession(event)).data.channelId;
}

/** null at a logout and a login (the last session may have expired): the next person starts on their first branch. */
export function setActiveBranch(event: H3Event, id: string | null) {
  const options = { ...cookieOptions(event), path: "/" };
  if (id) setCookie(event, BRANCH_COOKIE, id, { ...options, maxAge: MAX_AGE });
  else deleteCookie(event, BRANCH_COOKIE, options);
}
