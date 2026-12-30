import type { Capability, StaffRole } from "#shared/types/backoffice";
import { FetchError } from "ofetch";
import { BRANCH_HEADER } from "#shared/utils/branch";

/**
 * $fetch against the backoffice server; a lost session goes to the login. `branch` names the branch the request is
 * for; when another one is active the server refuses it, and `useBranch().elsewhere` says which. Only an answer in which
 * the server confirms the branch ends that again.
 */
export function useBackofficeApi() {
  const stale = useStorefrontStale();
  const { shown, elsewhere, switches } = useBranch();
  const thisLogin = useThisLogin();
  // untyped on purpose: Nitro's typed routes overflow the type checker here
  const request = $fetch as unknown as (url: string, options?: object) => Promise<unknown>;
  return async <T>(
    url: string,
    {
      timeout,
      branch,
      ...options
    }: {
      method?: string;
      body?: unknown;
      query?: Record<string, unknown>;
      timeout?: number;
      branch?: string;
      keepalive?: boolean;
    } = {},
  ) => {
    // not ofetch's own timeout: that one ends neither its repeated read nor a body that stops half way
    const limit = new AbortController();
    const timer = timeout ? setTimeout(() => limit.abort(), timeout) : undefined;
    const sent = switches.value;
    const sameLogin = thisLogin();
    const stillShown = () => !!branch && branch === shown.value && sent === switches.value && sameLogin();
    let confirmed = false;
    try {
      const answer = (await request(url, {
        ...options,
        headers: branch ? { [BRANCH_HEADER]: branch } : undefined,
        signal: limit.signal,
        // a save that could not empty a storefront's cache (server/utils/storefrontCache.ts)
        onResponse: ({ response }: { response: Response }) => {
          confirmed = response.ok && response.headers.get(BRANCH_HEADER) === branch;
          if (options.method && options.method !== "GET" && sameLogin())
            stale.value = response.headers.has("x-storefront-stale");
        },
      })) as T;
      if (confirmed && stillShown()) elsewhere.value = null;
      return answer;
    } catch (error) {
      if (error instanceof FetchError && error.statusCode === 401 && sameLogin()) {
        await endSession();
      }
      const other = otherBranch(error);
      if (other && stillShown()) elsewhere.value = other;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
}

/** counts ended sessions, to tell answers from before a logout */
const useEndedSessions = () => useState("ended-sessions", () => 0);

/** Call the result when sending: it tells when the answer is there whether that login is still the one of this tab. */
export function useThisLogin() {
  const ended = useEndedSessions();
  return () => {
    const sent = ended.value;
    return () => sent === ended.value;
  };
}

/** To the login; what the last person saved is none of the next one's business. */
export async function endSession() {
  useAuthState().value = { loggedIn: false };
  useEndedSessions().value++;
  // a save still on its way reports to the old state, which nobody shows any more
  clearNuxtState(["ordering-saves", "preorder-saves", "table-requests"]);
  useStorefrontStale().value = false;
  const { picked, elsewhere, error } = useBranch();
  picked.value = null;
  elsewhere.value = null;
  error.value = null;
  await navigateTo("/login");
}

/**
 * The active branch when the server refused a request because it is not the named one: nothing was changed.
 * Shopware has a 412 of its own, that one is an error like any other.
 */
export function otherBranch(error: unknown): { id: string; name: string } | undefined {
  if (!(error instanceof FetchError) || error.statusCode !== 412) return undefined;
  const branch = error.data?.data?.branch;
  return typeof branch?.id === "string" ? branch : undefined;
}

export function errorMessage(error: unknown): string {
  if (error instanceof BranchSwitching) return error.message;
  if (error instanceof FetchError) {
    return error.data?.statusMessage ?? error.statusMessage ?? "Das hat nicht geklappt";
  }
  return "Das hat nicht geklappt";
}

export type AuthState =
  | { loggedIn: false }
  | {
      loggedIn: true;
      username: string;
      name: string;
      role: StaffRole;
      capabilities: Capability[];
      restaurant: string;
      channels: { id: string; name: string }[];
      channelId: string;
    };

export function useAuthState() {
  return useState<AuthState | null>("backoffice-session", () => null);
}

/** true after a save whose change the shop may show only later (cache not emptied). */
export function useStorefrontStale() {
  return useState("storefront-stale", () => false);
}
