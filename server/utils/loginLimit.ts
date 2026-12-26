import type { H3Event } from "h3";

/**
 * Brute-force guard for the password login (#5). Failed attempts are counted per user name and
 * per IP in memory (one backoffice container per restaurant, a restart forgets them). The IP
 * limit is higher: a whole kitchen shares one IP, one person's typos must not lock out the rest.
 *
 * Only Shopware's refusal is a failed attempt (#58); an attempt without an answer about the password says nothing and is
 * not counted. So that parallel attempts cannot pass the limit before the first one has failed, no more of them are at
 * Shopware than could fail; the others wait for one to end.
 */
export const LIMITS = { user: 5, ip: 20 } as const;
export const WINDOW_MS = 15 * 60 * 1000;
const MAX_KEYS = 10_000;

interface LoginKey {
  key: string;
  limit: number;
}

export class LoginLimiter {
  private failures = new Map<string, number[]>();
  /** how many attempts of a key are at Shopware */
  private running = new Map<string, number>();
  private waiting = new Set<() => void>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Seconds until the next attempt is allowed, 0 = go ahead. */
  retryAfter(keys: LoginKey[]): number {
    const now = this.now();
    let wait = 0;
    for (const { key, limit } of keys) {
      const recent = this.recent(key, now);
      if (recent.length >= limit) wait = Math.max(wait, recent[recent.length - limit]! + WINDOW_MS - now);
    }
    return Math.ceil(wait / 1000);
  }

  /** Waits until the attempt may ask Shopware (0, then call `end`) or is refused (seconds as in `retryAfter`). */
  async start(keys: LoginKey[], signal: AbortSignal): Promise<number> {
    for (;;) {
      signal.throwIfAborted();
      const seconds = this.retryAfter(keys);
      if (seconds) return seconds;
      const now = this.now();
      if (keys.every(({ key, limit }) => this.recent(key, now).length + (this.running.get(key) ?? 0) < limit)) {
        for (const { key } of keys) this.running.set(key, (this.running.get(key) ?? 0) + 1);
        return 0;
      }
      await new Promise<void>((resolve) => {
        this.waiting.add(resolve);
        signal.addEventListener("abort", () => (this.waiting.delete(resolve), resolve()), { once: true });
      });
    }
  }

  /** Shopware took the password, refused it, or said nothing about it. */
  end(keys: LoginKey[], outcome: "right" | "wrong" | "unknown") {
    const names = keys.map(({ key }) => key);
    for (const key of names) {
      const left = this.running.get(key)! - 1;
      if (left) this.running.set(key, left);
      else this.running.delete(key);
    }
    if (outcome === "wrong") this.fail(names);
    if (outcome === "right") this.reset(names);
    const waiting = [...this.waiting];
    this.waiting.clear();
    waiting.forEach((goOn) => goOn());
  }

  fail(keys: string[]) {
    const now = this.now();
    if (this.failures.size > MAX_KEYS) this.prune(now);
    for (const key of keys) this.failures.set(key, [...this.recent(key, now), now]);
  }

  reset(keys: string[]) {
    for (const key of keys) this.failures.delete(key);
  }

  private recent(key: string, now: number) {
    return (this.failures.get(key) ?? []).filter((at) => now - at < WINDOW_MS);
  }

  private prune(now: number) {
    for (const key of [...this.failures.keys()]) {
      if (!this.recent(key, now).length) this.failures.delete(key);
    }
  }
}

const limiter = new LoginLimiter();

/**
 * The client address from X-Forwarded-For. Its left entries are whatever the client sent, so
 * only the entry appended by our own reverse proxy counts: with `trustedProxies` proxies in front
 * of the container (default 1, Traefik) that is the `trustedProxies`-th entry from the right.
 * 0 = no proxy, the socket address is the client.
 */
export function clientIpFrom(forwardedFor: string | undefined, socketIp: string | undefined, trustedProxies: number) {
  const hops = (forwardedFor ?? "")
    .split(",")
    .map((ip) => ip.trim())
    .filter(Boolean);
  if (trustedProxies <= 0 || !hops.length) return socketIp;
  return hops[Math.max(0, hops.length - trustedProxies)];
}

/** The keys of one login attempt. */
export function loginKeys(event: H3Event, username: string) {
  const trustedProxies = Number(useRuntimeConfig(event).trustedProxies ?? 1);
  const ip = clientIpFrom(getRequestHeader(event, "x-forwarded-for"), getRequestIP(event), trustedProxies) ?? "unknown";
  return [
    { key: `user:${username.trim().toLowerCase()}`, limit: LIMITS.user },
    { key: `ip:${ip}`, limit: LIMITS.ip },
  ];
}

/**
 * One password attempt: 429 before Shopware is asked when too many have failed. When `signal` aborts, nobody will learn
 * its result any more, so it ends as unknown at once.
 */
export async function withinLoginLimit<T>(
  event: H3Event,
  username: string,
  signal: AbortSignal,
  attempt: () => Promise<T>,
): Promise<T> {
  const keys = loginKeys(event, username);
  const seconds = await limiter.start(keys, signal);
  if (seconds) throw tooManyAttempts(event, "Zu viele Fehlversuche.", seconds);
  let ended = false;
  const end = (outcome: Parameters<LoginLimiter["end"]>[1]) => {
    if (!ended) limiter.end(keys, outcome);
    ended = true;
  };
  signal.addEventListener("abort", () => end("unknown"), { once: true });
  try {
    const result = await attempt();
    end("right");
    return result;
  } catch (error) {
    end(error instanceof Refused ? "wrong" : "unknown");
    throw error;
  }
}

/** 429 with `Retry-After`; from this limiter or from Shopware's own. */
export function tooManyAttempts(event: H3Event, reason: string, seconds: number) {
  setResponseHeader(event, "Retry-After", seconds);
  const minutes = Math.ceil(seconds / 60);
  return createError({
    statusCode: 429,
    statusMessage: `${reason} Bitte in ${minutes === 1 ? "einer Minute" : `${minutes} Minuten`} erneut versuchen.`,
  });
}
