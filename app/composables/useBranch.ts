import type { AuthState } from "./useBackofficeApi";

/** A request without an answer must not block the pages for good. */
const TIMEOUT = 30_000;

/** Thrown for a tap on a page that still shows the previous branch. */
export class BranchSwitching extends Error {
  constructor() {
    super("Nicht gespeichert, die Filiale wird gerade gewechselt. Bitte gleich noch einmal.");
  }
}

/**
 * The branch this tab shows. The active branch belongs to the login and so to all its tabs: every request for a
 * branch names the shown one (`useBackofficeApi`), and the server refuses it (412) when another one is active.
 */
export function useBranch() {
  const session = useAuthState();
  /** picked, but not confirmed by the server yet */
  const picked = useState<string | null>("branch-picked", () => null);
  return {
    picked,
    /** the branch the pages belong to */
    current: computed(() => (session.value?.loggedIn ? session.value.channelId : "")),
    /** the same, but "" while it is being switched: then no page shows the picked branch yet */
    shown: computed(() => (session.value?.loggedIn && !picked.value ? session.value.channelId : "")),
    /** the active branch, once the server has said that it is not the shown one */
    elsewhere: useState<{ id: string; name: string } | null>("branch-elsewhere", () => null),
    /** why the last switch did not work */
    error: useState<string | null>("branch-error", () => null),
    /** counts finished switches, to tell answers from before one */
    switches: useState("branch-switches", () => 0),
  };
}

/** Makes a branch the active one, for the header and for the choice after "another branch is active". */
export function useBranchSwitch() {
  const api = useBackofficeApi();
  const session = useAuthState();
  const { picked, elsewhere, error, switches } = useBranch();
  const thisLogin = useThisLogin();

  return async function switchTo(id: string) {
    const running = !!picked.value;
    picked.value = id;
    // one after the other, so that the last choice wins and not the last answer
    if (running) return;
    error.value = null;
    const sameLogin = thisLogin();
    try {
      let asked: string;
      do {
        asked = picked.value;
        await api("/api/channels/active", { method: "PUT", body: { id: asked }, timeout: TIMEOUT });
        const next = await api<AuthState>("/api/auth/session", { timeout: TIMEOUT });
        // logged out meanwhile, somebody else may be logged in
        if (!sameLogin()) return;
        if (!next.loggedIn) return await endSession();
        session.value = next;
      } while (picked.value !== asked);
      elsewhere.value = null;
    } catch (e) {
      if (sameLogin()) error.value = `Die Filiale wurde nicht gewechselt: ${errorMessage(e)}`;
    } finally {
      if (sameLogin()) {
        picked.value = null;
        switches.value++;
      }
    }
    if (!sameLogin()) return;
    // "Heute" stays open during a switch, the other pages are mounted anew (app.vue)
    await refreshNuxtData("settings");
  };
}

/**
 * `useBackofficeApi` for a page of one branch: it names the branch the page was opened for. app.vue mounts these pages
 * anew after a switch; until then the previous one is still visible, and a tap there writes nothing.
 */
export function useBranchApi() {
  const api = useBackofficeApi();
  const { current, shown } = useBranch();
  const branch = current.value;
  return async <T>(
    url: string,
    options: { method?: string; body?: unknown; timeout?: number; keepalive?: boolean } = {},
  ) => {
    if (options.method && shown.value !== branch) throw new BranchSwitching();
    return api<T>(url, { ...options, branch });
  };
}

/** What a page shows of its branch. Reading it again keeps what is there when that fails. */
export function useBranchData<T>(name: string, url: string) {
  const api = useBranchApi();
  const { current, elsewhere } = useBranch();
  const request = useAsyncData(`${name}-${current.value}`, async (): Promise<T> => {
    try {
      return await api<T>(url);
    } catch (error) {
      if (request.data.value) return request.data.value as T;
      throw error;
    }
  });
  // stayed on this branch after all: load what was refused, but leave a form with changes alone
  watch(elsewhere, (now) => {
    if (!now && !request.data.value) void request.refresh();
  });
  return request;
}
