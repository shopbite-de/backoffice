import { vi } from "vitest";
import type { ShopSettings } from "../../shared/types/backoffice";

/**
 * A backoffice server for the ordering card of "Heute" that answers a settings request only when the test
 * says so, for the branch that was active when the request was sent. Everything else answers at once.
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

export const state = (channelId: string, change: Partial<ShopSettings> = {}): ShopSettings => ({
  channelId,
  orderingOpen: true,
  pausedUntil: null,
  canPauseUntilTonight: true,
  shippingMethods: [],
  ...change,
});
export const paused = { orderingOpen: false, canPauseUntilTonight: false };
export const pausedUntil = { ...paused, pausedUntil: "22:00" };

export const server = {
  branch: "nord",
  requests: [] as SettingsRequest[],
  last: () => server.requests.at(-1)!,
  reset() {
    server.branch = "nord";
    server.requests = [];
  },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

vi.stubGlobal("fetch", (input: string | URL | Request, { method = "GET", body, signal }: RequestInit = {}) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.endsWith("/api/settings")) return Promise.resolve(json([]));
  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    signal?.addEventListener("abort", () => reject(signal.reason));
    const channel = server.branch;
    server.requests.push({
      method,
      body: typeof body === "string" ? JSON.parse(body) : undefined,
      channel,
      answer: (change) => (resolve(json(state(channel, change))), flush()),
      fail: (status = 403) => (resolve(json({ statusMessage: "Das hat nicht geklappt" }, status)), flush()),
    });
  });
});
