import { describe, expect, it } from "vitest";
import { BUSY_SECONDS, LIMITS, LoginLimiter, usernameKey, WINDOW_MS } from "../server/utils/loginLimit";

/* Brute-force guard of the password login, with a fake clock. */
function setup() {
  let now = 1_000_000;
  const limiter = new LoginLimiter(() => now);
  const keys = [
    { key: "user:theke", limit: LIMITS.user },
    { key: "ip:10.0.0.1", limit: LIMITS.ip },
  ];
  const fail = (n: number, k = keys) => {
    for (let i = 0; i < n; i++) limiter.fail(k.map((x) => x.key));
  };
  return { limiter, keys, fail, tick: (ms: number) => (now += ms) };
}

describe("LoginLimiter", () => {
  it("blocks the sixth attempt after five failures in 15 minutes", () => {
    const { limiter, keys, fail } = setup();
    fail(4);
    expect(limiter.retryAfter(keys)).toBe(0);
    fail(1);
    expect(limiter.retryAfter(keys)).toBe(WINDOW_MS / 1000);
  });

  it("lets the user try again once the oldest failure is older than the window", () => {
    const { limiter, keys, fail, tick } = setup();
    fail(1);
    tick(60_000);
    fail(4);
    tick(WINDOW_MS - 60_000);
    expect(limiter.retryAfter(keys)).toBe(0);
  });

  it("resets the counter after a successful login", () => {
    const { limiter, keys, fail } = setup();
    fail(5);
    limiter.reset(keys.map((k) => k.key));
    expect(limiter.retryAfter(keys)).toBe(0);
  });

  it("allows more failures per IP than per user (a kitchen shares one IP)", () => {
    const { limiter, fail } = setup();
    const ip = { key: "ip:10.0.0.1", limit: LIMITS.ip };
    for (const user of ["a", "b", "c"]) fail(5, [{ key: `user:${user}`, limit: LIMITS.user }, ip]);
    // 15 failures from the IP: a fourth person still gets in
    expect(limiter.retryAfter([{ key: "user:d", limit: LIMITS.user }, ip])).toBe(0);
    fail(5, [{ key: "user:d", limit: LIMITS.user }, ip]);
    expect(limiter.retryAfter([{ key: "user:e", limit: LIMITS.user }, ip])).toBeGreaterThan(0);
  });
});

describe("a place in the LoginLimiter", () => {
  type Place = Extract<ReturnType<LoginLimiter["reserve"]>, { end: unknown }>;
  const end = (place: ReturnType<LoginLimiter["reserve"]>) => (place as Place).end;

  it("is refused at once when only running attempts fill the limit, and is free as soon as one ends", () => {
    const { limiter, keys } = setup();
    const running = Array.from({ length: 5 }, () => limiter.reserve(keys));
    expect(limiter.reserve(keys)).toEqual({ seconds: BUSY_SECONDS, busy: true });
    end(running[0]!)("unknown");
    expect(limiter.reserve(keys)).toHaveProperty("end");
  });

  it("is given back only once, however often it ends", () => {
    const { limiter, keys } = setup();
    const [first] = Array.from({ length: 5 }, () => limiter.reserve(keys));
    end(first!)("unknown");
    end(first!)("wrong");
    end(first!)("right");
    expect(limiter.reserve(keys)).toHaveProperty("end");
    expect(limiter.reserve(keys)).toEqual({ seconds: BUSY_SECONDS, busy: true });
    expect(limiter.size.failures).toBe(0);
  });

  it("becomes a failure when Shopware refuses, then the window counts", () => {
    const { limiter, keys } = setup();
    for (let i = 0; i < 5; i++) end(limiter.reserve(keys))("wrong");
    expect(limiter.reserve(keys)).toEqual({ seconds: WINDOW_MS / 1000, busy: false });
  });

  it("costs a flood nothing: nothing is kept of refused or finished ones", () => {
    const { limiter, keys } = setup();
    const other = [
      { key: "user:chef", limit: LIMITS.user },
      { key: "ip:10.0.0.2", limit: LIMITS.ip },
    ];
    const places = Array.from({ length: 6000 }, () => limiter.reserve(keys)).filter((place) => "end" in place);
    expect(places).toHaveLength(5);
    expect(limiter.size).toEqual({ failures: 0, running: 2 });
    end(limiter.reserve(other))("right");
    places.forEach((place) => place.end("unknown"));
    expect(limiter.size).toEqual({ failures: 0, running: 0 });
  });

  it("is never one too many and none is left over, in any mix", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const { limiter, tick } = setup();
      let state = seed;
      const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
      const open: { place: Place; user: number }[] = [];
      const wrong = [0, 0];
      // without time going by and without a success nothing is forgotten
      for (let step = 0; step < 300; step++) {
        if (next(2)) {
          const user = next(2);
          const place = limiter.reserve([
            { key: `user:${user}`, limit: LIMITS.user },
            { key: "ip:1", limit: LIMITS.ip },
          ]);
          if ("end" in place) open.push({ place, user });
        } else if (open.length) {
          const [{ place, user }] = open.splice(next(open.length), 1) as [(typeof open)[0]];
          const refused = next(4) === 0;
          place.end(refused ? "wrong" : "unknown");
          if (refused) wrong[user]!++;
          // a late answer after an abort
          if (next(2)) place.end("wrong");
        }
        for (const user of [0, 1])
          expect(wrong[user]! + open.filter((o) => o.user === user).length).toBeLessThanOrEqual(LIMITS.user);
      }
      open.forEach(({ place }) => place.end("unknown"));
      expect(limiter.size.running).toBe(0);
      tick(WINDOW_MS);
      expect(limiter.reserve([{ key: "user:0", limit: LIMITS.user }])).toHaveProperty("end");
    }
  });
});

describe("usernameKey", () => {
  it("stays small and quick for any name", () => {
    // U+FDFA stands for 18 characters, the others are the longest runs of marks and of ignored characters
    const names = ["\ufdfa", "e\u0301\u0323", "\u200b", "ﬃ", "😀", " "].map((part) => part.repeat(1_000_000));
    const start = performance.now();
    for (const name of names) {
      expect(usernameKey(name)).toBe("too long");
      for (let i = 0; i < 200; i++) expect(usernameKey(name.slice(0, 255)).length).toBeLessThanOrEqual(255);
    }
    // a fraction of this; it only has to notice work that grows with the length
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("reads nothing out of a name of ignored characters", () => {
    expect(usernameKey("\u200b\u0301")).toBe("");
  });
});
