import type { H3Event } from "h3";
import { USERNAME_COLLATION } from "./usernameCollation";

/**
 * Brute-force guard for the password login (#5). Failed attempts are counted per user name and
 * per IP in memory (one backoffice container per restaurant, a restart forgets them). The IP
 * limit is higher: a whole kitchen shares one IP, one person's typos must not lock out the rest.
 *
 * Only Shopware's refusal is a failed attempt (#58); an attempt without an answer about the password says nothing and is
 * not counted. So that parallel attempts cannot pass the limit before the first one has failed, each one takes a place
 * until it ends, and refusals and places together never exceed the limit. One more is refused at once: nobody waits
 * here, so a flood costs the same small work per attempt and keeps nothing.
 */
export const LIMITS = { user: 5, ip: 20 } as const;
export const WINDOW_MS = 15 * 60 * 1000;
const MAX_KEYS = 10_000;
/** When only attempts that are still running fill the limit; most take less than a second. */
export const BUSY_SECONDS = 5;

interface LoginKey {
  key: string;
  limit: number;
}

/** Shopware took the password, refused it, or said nothing about it. */
type Outcome = "right" | "wrong" | "unknown";

export class LoginLimiter {
  private failures = new Map<string, number[]>();
  /** how many attempts of a key are at Shopware; no entry for none */
  private running = new Map<string, number>();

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

  /**
   * A place for one attempt, before Shopware is asked. Its `end` gives the place back, only the first call counts. Or no
   * place: the seconds to wait, and whether refusals fill the limit or only attempts that are still running (`busy`).
   */
  reserve(keys: LoginKey[]): { end: (outcome: Outcome) => void } | { seconds: number; busy: boolean } {
    const seconds = this.retryAfter(keys);
    if (seconds) return { seconds, busy: false };
    const now = this.now();
    const taken = (key: string) => this.recent(key, now).length + (this.running.get(key) ?? 0);
    if (keys.some(({ key, limit }) => taken(key) >= limit)) return { seconds: BUSY_SECONDS, busy: true };
    const names = keys.map(({ key }) => key);
    for (const key of names) this.running.set(key, (this.running.get(key) ?? 0) + 1);
    let ended = false;
    const end = (outcome: Outcome) => {
      if (ended) return;
      ended = true;
      for (const key of names) {
        const left = this.running.get(key)! - 1;
        if (left) this.running.set(key, left);
        else this.running.delete(key);
      }
      if (outcome === "wrong") this.fail(names);
      if (outcome === "right") this.reset(names);
    };
    return { end };
  }

  /** How many keys it knows, for the tests. */
  get size() {
    return { failures: this.failures.size, running: this.running.size };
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

export const loginLimiter = new LoginLimiter();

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

/** The longest name the login takes, as long as the column in Shopware. */
const MAX_NAME = 255;

/** What Shopware's database reads for a character: "é", "Ｅ" and "ⓔ" are "E", "ß" is "SS", a zero width space nothing. */
const READS = new Map(
  USERNAME_COLLATION.trim()
    .split("\n")
    .flatMap((line) => {
      const [reads, characters] = line.split(":") as [string, string];
      const text = reads && String.fromCodePoint(...reads.split(" ").map((code) => parseInt(code, 16)));
      return characters.split(" ").flatMap((range) => {
        const [from, to = from] = range.split("-").map((code) => parseInt(code, 16)) as [number, number?];
        return Array.from({ length: to - from + 1 }, (_, i) => [String.fromCharCode(from + i), text] as const);
      });
    }),
);

/**
 * The same text for every spelling of a user name that logs the same person in (#60). Shopware looks the name up in a
 * column with the collation `utf8mb4_unicode_ci`, so this reads it with the table of that collation, not with Unicode's
 * rules: those miss some of its pairs (Hiragana and Katakana) and drop vowel signs that tell Hindi names apart.
 *
 * It is coarser than the database in these places, where at worst two people share the five attempts:
 * - White space at both ends does not count, whatever is around it. The login, Shopware and the database each cut off
 *   some of it, so this takes all three together.
 * - Ligatures can stand for up to 18 characters. Only the first 255 of the result count, so that a key stays small.
 * - Names that are longer than the login takes are all one name, and nobody reads them.
 */
export function usernameKey(username: string) {
  if (username.length > MAX_NAME) return "too long";
  let key = "";
  // for the database every character above U+FFFF (emoji, rare ideographs) is the same one
  for (const character of username) key += character.length > 1 ? "\u{10000}" : (READS.get(character) ?? character);
  return key.trim().slice(0, MAX_NAME);
}

/** The keys of one login attempt. */
export function loginKeys(event: H3Event, username: string) {
  const trustedProxies = Number(useRuntimeConfig(event).trustedProxies ?? 1);
  const ip = clientIpFrom(getRequestHeader(event, "x-forwarded-for"), getRequestIP(event), trustedProxies) ?? "unknown";
  return [
    { key: `user:${usernameKey(username)}`, limit: LIMITS.user },
    { key: `ip:${ip}`, limit: LIMITS.ip },
  ];
}

/**
 * One password attempt: 429 before Shopware is asked when too many have failed or are still running. When `signal`
 * aborts, nobody will learn its result any more, so it ends as unknown at once.
 */
export async function withinLoginLimit<T>(
  event: H3Event,
  username: string,
  signal: AbortSignal,
  attempt: () => Promise<T>,
): Promise<T> {
  const place = loginLimiter.reserve(loginKeys(event, username));
  if ("seconds" in place) {
    const reason = place.busy ? "Gerade laufen schon zu viele Anmeldungen." : "Zu viele Fehlversuche.";
    throw tooManyAttempts(event, reason, place.seconds);
  }
  const { end } = place;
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
  const wait =
    seconds < 60
      ? seconds === 1
        ? "einer Sekunde"
        : `${seconds} Sekunden`
      : minutes === 1
        ? "einer Minute"
        : `${minutes} Minuten`;
  return createError({
    statusCode: 429,
    statusMessage: `${reason} Bitte in ${wait} erneut versuchen.`,
  });
}
