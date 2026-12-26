import { createHmac, randomBytes } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";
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
 * here, so a flood costs the same small work per attempt. What it can fill has a fixed size, see `Refusals`.
 */
export const LIMITS = { user: 5, ip: 20 } as const;
export const WINDOW_MS = 15 * 60 * 1000;
/** When only attempts that are still running fill the limit; most take less than a second. */
export const BUSY_SECONDS = 5;
/**
 * How many entries `Refusals` has at most, for the names and for the addresses each. A normal day needs a few kB. The
 * memory of the whole process in Bun 1.4.4: 90 MB with 100,000 names and addresses; with everything full, which takes
 * over 2000 refusals a second, 224 MB, and up to 509 MB when they come without a pause.
 */
export const BOUNDS = { own: 100_000, shared: 65_536, known: 1000 };
/**
 * Attempts of everybody that are at Shopware at the same time. With so many it answers hardly anybody within the 20 s
 * that a login waits, so one more is told to come back in 5 s. About 500 addresses with 20 running attempts each fill it;
 * then that is everybody's answer, also for who has logged in before.
 */
export const MAX_RUNNING = 10_000;

interface LoginKey {
  kind: keyof typeof LIMITS;
  key: string;
}

/** Shopware took the password, refused it, or said nothing about it. */
type Outcome = "right" | "wrong" | "unknown";

const valid = (times: number[] = [], now: number) => times.filter((at) => now - at < WINDOW_MS);

/**
 * Times by key, forgotten one to two windows after the key was last set. Old ones go all at once, by dropping a map, so
 * no attempt ever looks for them.
 */
class RecentTimes {
  private latest = new Map<string, number[]>();
  private before = new Map<string, number[]>();
  private since = -Infinity;

  get size() {
    return this.latest.size + this.before.size;
  }
  get(key: string) {
    return this.latest.get(key) ?? this.before.get(key);
  }
  /** Before every `set`: what was set last before `since` is in `before`, so it is over a window later. */
  forgetOld(now: number) {
    const age = now - this.since;
    if (age < WINDOW_MS) return;
    this.before = age < 2 * WINDOW_MS ? this.latest : new Map();
    this.latest = new Map();
    this.since = now;
  }
  set(key: string, times: number[]) {
    this.before.delete(key);
    this.latest.set(key, times);
  }
  delete(key: string) {
    this.latest.delete(key);
    this.before.delete(key);
  }
}

/**
 * The refusals of the last 15 minutes, of names or of addresses. Everybody can fill this without a login, so its size is
 * fixed, but none is given up early to make room: that would give its name new attempts. Instead a name is counted in
 * one of three places:
 *
 * - `known`: it has logged in since the server was started. Its refusals are counted alone, however full the others
 *   are; nobody gets in here without a password.
 * - `own`: any other one, counted alone as well, as long as there is room.
 * - `shared`: without room, one of 65,536 counts, picked with a secret, so nobody can aim at the one of somebody else.
 *   It has the refusals of all its names, so none of them gets more attempts than alone.
 *
 * What remains: `own` is full after refusals for 100,000 names, that is more than 55 a second for up to 30 minutes. From
 * then on somebody who has not logged in since the start can be refused for wrong passwords of strangers, for 15 minutes
 * each time: every further name with five refusals does that to one in 65,536 of them. And when they get in, the wrong
 * ones they had in the shared count stay there for the others. For addresses it is the same with twenty.
 */
class Refusals {
  private known = new Map<string, number[]>();
  private own = new RecentTimes();
  private shared = new RecentTimes();

  constructor(
    private readonly limit: number,
    private readonly bounds: typeof BOUNDS,
  ) {}

  /** The times that count for it, the oldest first and no more than the limit. */
  recent(id: string, now: number) {
    return valid(this.known.get(id) ?? this.own.get(id) ?? this.shared.get(this.sharedCount(id)), now);
  }

  add(id: string, now: number) {
    if (this.known.has(id)) this.known.set(id, this.withRecent(id, [now], now));
    else this.keep(id, [now], now);
  }

  /** The right password was given. */
  reset(id: string, now: number) {
    this.own.delete(id);
    this.known.delete(id);
    this.known.set(id, []);
    if (this.known.size <= this.bounds.known) return;
    // the one whose login is the longest ago; its refusals still count
    const [oldest, times] = this.known.entries().next().value!;
    this.known.delete(oldest);
    if (valid(times, now).length) this.keep(oldest, times, now);
  }

  get size() {
    return { own: this.own.size, shared: this.shared.size, known: this.known.size };
  }

  /** An own entry takes with it what is in the shared one, so a name is never in two places. */
  private keep(id: string, times: number[], now: number) {
    const all = this.withRecent(id, times, now);
    this.own.forgetOld(now);
    this.shared.forgetOld(now);
    if (this.own.get(id) || this.own.size < this.bounds.own) this.own.set(id, all);
    else this.shared.set(this.sharedCount(id), all);
  }

  private withRecent(id: string, times: number[], now: number) {
    return [...this.recent(id, now), ...valid(times, now)].sort((a, b) => a - b).slice(-this.limit);
  }

  private sharedCount(id: string) {
    return String(parseInt(id.slice(0, 8), 16) % this.bounds.shared);
  }
}

/** Short and of one length for any key, and nobody outside can compute it. */
const SECRET = randomBytes(32);
const idOf = (key: string) => createHmac("sha256", SECRET).update(key).digest().toString("hex", 0, 16);

export class LoginLimiter {
  private refusals;
  /** how many attempts of a name or an address are at Shopware; no entry for none */
  private running = { user: new Map<string, number>(), ip: new Map<string, number>() };
  private places = 0;

  constructor(
    private readonly now: () => number = Date.now,
    bounds = BOUNDS,
  ) {
    this.refusals = { user: new Refusals(LIMITS.user, bounds), ip: new Refusals(LIMITS.ip, bounds) };
  }

  /**
   * A place for one attempt, before Shopware is asked. Its `end` gives the place back, only the first call counts. Or no
   * place: the seconds to wait, and whether refusals fill the limit or only attempts that are still running (`busy`).
   */
  reserve(keys: LoginKey[]): { end: (outcome: Outcome) => void } | { seconds: number; busy: boolean } {
    const now = this.now();
    const entries = keys.map(({ kind, key }) => {
      const [id, refusals, running, limit] = [idOf(key), this.refusals[kind], this.running[kind], LIMITS[kind]];
      return { id, refusals, running, limit, recent: refusals.recent(id, now) };
    });
    // when the oldest of as many as the limit is over
    const waits = entries.map(({ recent, limit }) => (recent.length < limit ? 0 : recent[0]! + WINDOW_MS - now));
    const seconds = Math.ceil(Math.max(...waits) / 1000);
    if (seconds) return { seconds, busy: false };
    const full = entries.some(({ id, recent, running, limit }) => recent.length + (running.get(id) ?? 0) >= limit);
    if (full || this.places >= MAX_RUNNING) return { seconds: BUSY_SECONDS, busy: true };
    this.places++;
    for (const { id, running } of entries) running.set(id, (running.get(id) ?? 0) + 1);
    let ended = false;
    const end = (outcome: Outcome) => {
      if (ended) return;
      ended = true;
      this.places--;
      for (const { id, running, refusals } of entries) {
        const left = running.get(id)! - 1;
        if (left) running.set(id, left);
        else running.delete(id);
        if (outcome === "wrong") refusals.add(id, this.now());
        if (outcome === "right") refusals.reset(id, this.now());
      }
    };
    return { end };
  }

  /** How many entries it has, for the tests. */
  get size() {
    return {
      user: this.refusals.user.size,
      ip: this.refusals.ip.size,
      running: this.running.user.size + this.running.ip.size,
    };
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

/**
 * What counts as one address. One connection has a whole IPv6 network of 2^64 addresses, so that is its /64. IPv4
 * written as IPv6 (`::ffff:192.0.2.1`, and `64:ff9b::` of a translator) is the IPv4 address. Some proxies add the port.
 * Everything that is no address counts as one, so made-up values get no attempts of their own.
 */
export function addressKey(ip = ""): string {
  const bare = ip.replace(/^\[([^\]]*)\](:\d+)?$/, "$1").replace(/^([\d.]+):\d+$/, "$1");
  // the zone only names an interface of this machine
  const address = bare.replace(/%.*$/s, "");
  if (isIPv4(address)) return address;
  if (!isIPv6(address)) return "unknown";
  // not with URL: in Bun it refuses some valid spellings with an IPv4 part
  const hex = address.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, ...bytes: string[]) => {
    const [a, b, c, d] = bytes.map(Number) as [number, number, number, number];
    return `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  });
  const [first, last = []] = hex.split("::").map((part) => (part ? part.split(":") : [])) as [string[], string[]?];
  const zeros = Array<string>(8 - first.length - last.length).fill("0");
  // lower case, no zeros in front
  const groups = [...first, ...zeros, ...last].map((group) => parseInt(group, 16).toString(16));
  if (["0:0:0:0:0:ffff", "64:ff9b:0:0:0:0"].includes(groups.slice(0, 6).join(":")))
    return groups
      .slice(6)
      .map((group) => parseInt(group, 16))
      .flatMap((value) => [value >> 8, value & 255])
      .join(".");
  return `${groups.slice(0, 4).join(":")}::/64`;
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
export function loginKeys(event: H3Event, username: string): LoginKey[] {
  const trustedProxies = Number(useRuntimeConfig(event).trustedProxies ?? 1);
  const ip = clientIpFrom(getRequestHeader(event, "x-forwarded-for"), getRequestIP(event), trustedProxies);
  return [
    { kind: "user", key: usernameKey(username) },
    { kind: "ip", key: addressKey(ip) },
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
