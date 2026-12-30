import { vi } from "vitest";
import type { AuthState } from "../../app/composables/useBackofficeApi";
import type { OpeningStatus, ShopSettings } from "../../shared/types/backoffice";
import { BRANCH_HEADER } from "../../shared/utils/branch";

/**
 * A backoffice server for the ordering card of "Heute" that answers a settings request only when the test
 * says so, for the branch that was active when the request was sent. Everything else answers at once, or after
 * `server.hold`. Like the real one it refuses (412) a request that names another branch than the active one.
 */
export interface SettingsRequest {
  method: string;
  body?: unknown;
  /** the branch the server's session had when the request came in */
  channel: string;
  answer: (settings: Partial<ShopSettings>) => Promise<void>;
  /** 403 by default, a status that ofetch does not retry */
  fail: (status?: number) => Promise<void>;
}

/** Lets everything run that waits for no answer and no clock. */
export const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Mounting has come as far as it can without an answer: its first read is out, or it needs none. */
export async function firstRead(mounting: Promise<unknown>) {
  const before = server.requests.length;
  let mounted = false;
  void mounting.then(() => (mounted = true));
  while (!mounted && server.requests.length === before) await flush();
}

/** what the server says of the hours and holidays, for the longest time it does */
export const serving: OpeningStatus = {
  open: true,
  reason: null,
  next: null,
  takesOrders: true,
  validForSeconds: 600,
};
export const state = (channelId: string, change: Partial<ShopSettings> = {}): ShopSettings => ({
  channelId,
  orderingOpen: true,
  pausedUntil: null,
  opening: serving,
  afterPause: null,
  canPauseUntilTonight: true,
  shippingMethods: [],
  ...change,
});
export const paused = { orderingOpen: false, canPauseUntilTonight: false };
export const pausedUntil = { ...paused, pausedUntil: "22:00", afterPause: { open: true, next: null } };

export const server = {
  branch: "nord",
  requests: [] as SettingsRequest[],
  /** everything but the settings, e.g. "PUT /api/hours for nord" */
  calls: [] as string[],
  /** what was sent with them, by path */
  sent: [] as { path: string; body: unknown }[],
  /** what other paths answer, by path */
  data: {} as Record<string, (branch: string) => unknown>,
  /** paths whose answers wait, after the server has done its part */
  hold: new Map<string, Promise<unknown>>(),
  refusal: "Andere Filiale aktiv",
  failure: "Das hat nicht geklappt",
  last: () => server.requests.at(-1)!,
  reset() {
    server.branch = "nord";
    Object.assign(server, {
      requests: [],
      calls: [],
      sent: [],
      data: {},
      hold: new Map(),
      failure: "Das hat nicht geklappt",
    });
  },
};

/** `named`: the server confirms the branch of the request */
const json = (body: unknown, status = 200, named: string | null = null) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...(named ? { [BRANCH_HEADER]: named } : {}) },
  });

export const BRANCHES = [
  { id: "nord", name: "Nord" },
  { id: "sued", name: "Süd" },
];
export const loggedIn = (channelId: string): AuthState => ({
  loggedIn: true,
  username: "chef",
  name: "Chefin",
  role: "management",
  capabilities: ["orders", "settings", "menu", "hours"],
  restaurant: "Mein Restaurant",
  channels: BRANCHES,
  channelId,
});
const refused = (active: string) =>
  json({ statusMessage: server.refusal, data: { branch: BRANCHES.find((b) => b.id === active) } }, 412);

vi.stubGlobal("fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
  const { method = "GET", body, signal } = init;
  const url = input instanceof Request ? input.url : String(input);
  const named = new Headers(init.headers).get(BRANCH_HEADER);
  const elsewhere = !!named && named !== server.branch;
  if (!url.endsWith("/api/settings")) {
    const path = url.slice(url.indexOf("/api"));
    server.calls.push(`${method} ${path}${named ? ` for ${named}` : ""}`);
    if (method !== "GET") server.sent.push({ path, body: typeof body === "string" ? JSON.parse(body) : undefined });
    // a repeated read with a signal that has ended already
    if (signal?.aborted) throw signal.reason;
    if (path === "/api/channels/active") server.branch = JSON.parse(String(body)).id;
    const active = server.branch;
    const answer = server.data[path]?.(active) ?? (path === "/api/auth/session" ? loggedIn(active) : []);
    await Promise.race([
      server.hold.get(path),
      new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason))),
    ]);
    // the connection breaks
    if (answer instanceof Error) throw answer;
    return answer instanceof Response ? answer : elsewhere ? refused(active) : json(answer, 200, named);
  }
  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    signal?.addEventListener("abort", () => reject(signal.reason));
    const channel = server.branch;
    server.requests.push({
      method,
      body: typeof body === "string" ? JSON.parse(body) : undefined,
      channel,
      answer: (change) => (resolve(elsewhere ? refused(channel) : json(state(channel, change), 200, named)), flush()),
      fail: (status = 403) => (resolve(json({ statusMessage: server.failure }, status)), flush()),
    });
  });
});
