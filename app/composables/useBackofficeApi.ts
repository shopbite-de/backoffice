import type { Capability, StaffRole } from "#shared/types/backoffice";
import { FetchError } from "ofetch";
import { BRANCH_HEADER } from "#shared/utils/branch";

/**
 * $fetch against the backoffice server; a lost session goes to the login. `branch` names the branch the request is
 * for; when another one is active the server refuses it, and `useBranch().elsewhere` says which.
 */
export function useBackofficeApi() {
  const stale = useStorefrontStale();
  const { shown, elsewhere, switches } = useBranch();
  // untyped on purpose: Nitro's typed routes overflow the type checker here
  const request = $fetch as unknown as (url: string, options?: object) => Promise<unknown>;
  return async <T>(
    url: string,
    {
      timeout,
      branch,
      ...options
    }: { method?: string; body?: unknown; query?: Record<string, unknown>; timeout?: number; branch?: string } = {},
  ) => {
    // not ofetch's own timeout: that one ends neither its repeated read nor a body that stops half way
    const limit = new AbortController();
    const timer = timeout ? setTimeout(() => limit.abort(), timeout) : undefined;
    const sent = switches.value;
    const stillShown = () => !!branch && branch === shown.value && sent === switches.value;
    try {
      const answer = (await request(url, {
        ...options,
        headers: branch ? { [BRANCH_HEADER]: branch } : undefined,
        signal: limit.signal,
        // a save that could not empty a storefront's cache (server/utils/storefrontCache.ts)
        onResponse: ({ response }: { response: Response }) => {
          if (options.method && options.method !== "GET") stale.value = response.headers.has("x-storefront-stale");
        },
      })) as T;
      if (stillShown()) elsewhere.value = null;
      return answer;
    } catch (error) {
      if (error instanceof FetchError && error.statusCode === 401) {
        await endSession();
      }
      if (isOtherBranch(error) && stillShown()) elsewhere.value = error.data.data.branch;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
}

/** To the login; what the last person saved is none of the next one's business. */
export async function endSession() {
  useAuthState().value = { loggedIn: false };
  // a save still on its way reports to the old state, which nobody shows any more
  clearNuxtState("ordering-saves");
  const { elsewhere, error } = useBranch();
  elsewhere.value = null;
  error.value = null;
  await navigateTo("/login");
}

/** Refused because another branch is active: nothing was changed. */
export const isOtherBranch = (error: unknown): error is FetchError =>
  error instanceof FetchError && error.statusCode === 412;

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
