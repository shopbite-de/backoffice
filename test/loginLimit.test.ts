import { describe, expect, it } from "vitest";
import {
  addressKey,
  BOUNDS,
  BUSY_SECONDS,
  LIMITS,
  LoginLimiter,
  MAX_RUNNING,
  usernameKey,
  WINDOW_MS,
} from "../server/utils/loginLimit";

/* Brute-force guard of the password login, with a fake clock. */
type Keys = Parameters<LoginLimiter["reserve"]>[0];
/** Asks for a place as a login does, and gives it back at once. */
function attempt(limiter: LoginLimiter, keys: Keys, outcome: "right" | "wrong") {
  const place = limiter.reserve(keys);
  if ("end" in place) place.end(outcome);
  return "end" in place ? outcome : place.busy ? "busy" : "refused";
}
/** Seconds until the next attempt is allowed, 0 = now. */
function retryAfter(limiter: LoginLimiter, keys: Keys) {
  const place = limiter.reserve(keys);
  if ("end" in place) place.end("unknown");
  return "end" in place ? 0 : place.seconds;
}
function setup(bounds = BOUNDS) {
  let now = 1_000_000;
  const limiter = new LoginLimiter(() => now, bounds);
  const keys: Keys = [
    { kind: "user", key: "theke" },
    { kind: "ip", key: "10.0.0.1" },
  ];
  const fail = (n: number, k = keys) => {
    for (let i = 0; i < n; i++) attempt(limiter, k, "wrong");
  };
  return { limiter, keys, fail, tick: (ms: number) => (now += ms) };
}

/** How many names and addresses have an entry for their refusals. */
const kept = ({ size: { user, ip } }: LoginLimiter) => user.own + user.shared + ip.own + ip.shared;

describe("LoginLimiter", () => {
  it("blocks the sixth attempt after five failures in 15 minutes", () => {
    const { limiter, keys, fail } = setup();
    fail(4);
    expect(retryAfter(limiter, keys)).toBe(0);
    fail(1);
    expect(retryAfter(limiter, keys)).toBe(WINDOW_MS / 1000);
  });

  it("lets the user try again once the oldest failure is older than the window", () => {
    const { limiter, keys, fail, tick } = setup();
    fail(1);
    tick(60_000);
    fail(4);
    tick(WINDOW_MS - 60_000);
    expect(retryAfter(limiter, keys)).toBe(0);
  });

  it("resets the counter after a successful login", () => {
    const { limiter, keys, fail } = setup();
    fail(4);
    attempt(limiter, keys, "right");
    fail(4);
    expect(retryAfter(limiter, keys)).toBe(0);
  });

  it("allows more failures per IP than per user (a kitchen shares one IP)", () => {
    const { limiter, fail } = setup();
    const ip: Keys[0] = { kind: "ip", key: "10.0.0.1" };
    for (const user of ["a", "b", "c"]) fail(5, [{ kind: "user", key: `${user}` }, ip]);
    // 15 failures from the IP: a fourth person still gets in
    expect(retryAfter(limiter, [{ kind: "user", key: "d" }, ip])).toBe(0);
    fail(5, [{ kind: "user", key: "d" }, ip]);
    expect(retryAfter(limiter, [{ kind: "user", key: "e" }, ip])).toBeGreaterThan(0);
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
    expect(kept(limiter)).toBe(0);
  });

  it("becomes a failure when Shopware refuses, then the window counts", () => {
    const { limiter, keys } = setup();
    for (let i = 0; i < 5; i++) end(limiter.reserve(keys))("wrong");
    expect(limiter.reserve(keys)).toEqual({ seconds: WINDOW_MS / 1000, busy: false });
  });

  it("costs a flood nothing: nothing is kept of refused or finished ones", () => {
    const { limiter, keys } = setup();
    const other: Keys = [
      { kind: "user", key: "chef" },
      { kind: "ip", key: "10.0.0.2" },
    ];
    const places = Array.from({ length: 6000 }, () => limiter.reserve(keys)).filter((place) => "end" in place);
    expect(places).toHaveLength(5);
    expect([kept(limiter), limiter.size.running]).toEqual([0, 2]);
    end(limiter.reserve(other))("right");
    places.forEach((place) => place.end("unknown"));
    expect([kept(limiter), limiter.size.running]).toEqual([0, 0]);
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
            { kind: "user", key: `${user}` },
            { kind: "ip", key: "1" },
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
      expect(limiter.reserve([{ kind: "user", key: "0" }])).toHaveProperty("end");
    }
  });
});

/* Everybody can send as many names and addresses as they like. */
describe("a flood of names and addresses", { timeout: 60_000 }, () => {
  const FLOOD = 200_000;
  /** The same rules in less time. */
  const SMALL = { own: 1000, shared: 64, known: 10 };
  const of = (user: string, ip: string): Keys => [
    { kind: "user", key: user },
    { kind: "ip", key: ip },
  ];
  const kitchen = "192.0.2.1";
  /** Each from an address of its own, so only the names and the bounds count. */
  function flood(limiter: LoginLimiter, names: number, each = 1) {
    for (let i = 0; i < names; i++)
      for (let j = 0; j < each; j++) attempt(limiter, of(`made up ${i}`, `10.${j}.${i}`), "wrong");
  }

  it("has a fixed size, and gives a name no further attempts, whether it has reached its limit or not", () => {
    const { limiter } = setup();
    for (let i = 0; i < 5; i++) attempt(limiter, of("chef", `10.8.0.${i}`), "wrong");
    for (let i = 0; i < 4; i++) attempt(limiter, of("theke", `10.8.1.${i}`), "wrong");
    flood(limiter, FLOOD);
    for (const { own, shared } of [limiter.size.user, limiter.size.ip]) {
      expect(own).toBe(BOUNDS.own);
      expect(shared).toBeLessThanOrEqual(BOUNDS.shared);
    }
    expect(attempt(limiter, of("chef", "10.8.0.1"), "right")).toBe("refused");
    expect(attempt(limiter, of("theke", "10.8.1.1"), "wrong")).toBe("wrong");
    expect(attempt(limiter, of("theke", "10.8.1.1"), "right")).toBe("refused");
  });

  it("does not make the known ones grow, and they keep their refusals", () => {
    const { limiter } = setup(SMALL);
    attempt(limiter, of("chef", kitchen), "right");
    for (let i = 0; i < 5; i++) attempt(limiter, of("chef", `10.0.0.${i}`), "wrong");
    for (let i = 0; i < 50; i++) attempt(limiter, of(`person ${i}`, `10.1.${i}`), "right");
    expect([limiter.size.user.known, limiter.size.ip.known]).toEqual([SMALL.known, SMALL.known]);
    expect(attempt(limiter, of("chef", kitchen), "right")).toBe("refused");
  });

  it("keeps no more times of one count than its limit", () => {
    const { limiter, tick } = setup({ own: 0, shared: 1, known: 0 });
    const chef: Keys = [{ kind: "user", key: "chef" }];
    // all names share one count, and all of these are let in before the first is refused
    const places = Array.from({ length: 100 }, (_, i) => limiter.reserve(of(`made up ${i}`, `10.0.${i}`)));
    for (const place of places) {
      if ("end" in place) place.end("wrong");
      tick(1000);
    }
    // the oldest one that counts is the fifth from the end
    expect(retryAfter(limiter, chef)).toBe((WINDOW_MS - 5000) / 1000);
    tick(WINDOW_MS - 5001);
    expect(retryAfter(limiter, chef)).toBe(1);
    tick(1);
    expect(retryAfter(limiter, chef)).toBe(0);
  });

  it("costs one attempt the same as in an empty memory", () => {
    /** Everything an attempt does with the memory, looking through it included. */
    function steps(work: () => void) {
      let count = 0;
      const proto = Map.prototype as unknown as Record<PropertyKey, (...args: unknown[]) => unknown>;
      const names = ["get", "set", "delete", "has"];
      const walks = ["keys", "values", "entries", "forEach", Symbol.iterator];
      const real = new Map([...names, ...walks].map((name) => [name, proto[name]!] as const));
      const each = [...real];
      for (const [name, call] of each)
        proto[name] = function (this: Map<unknown, unknown>, ...args) {
          count += walks.includes(name) ? this.size : 1;
          return call.apply(this, args);
        };
      try {
        work();
      } finally {
        for (const [name, call] of each) proto[name] = call;
      }
      return count;
    }
    const { limiter, tick } = setup();
    const some = () => steps(() => attempt(limiter, of("one", "10.9.9.9"), "wrong"));
    const more = () => steps(() => attempt(limiter, of("another", "10.9.9.8"), "wrong"));
    const empty = some();
    expect(empty).toBeGreaterThan(0);
    expect(empty).toBeLessThan(50);
    flood(limiter, FLOOD);
    expect(more()).toBeLessThan(50);
    // the moment in which all of it gets old
    tick(WINDOW_MS);
    expect(more()).toBeLessThan(50);
  });

  it("gives no name more than five when the memory is full of names at their limit", () => {
    const { limiter } = setup(SMALL);
    flood(limiter, SMALL.own, 5);
    // the addresses have a memory of their own
    const wrong = Array.from({ length: 20 }, () => attempt(limiter, [{ kind: "user", key: "chef" }], "wrong"));
    expect(wrong.filter((outcome) => outcome === "wrong")).toHaveLength(5);
  });

  it("has room again later, and a name takes its refusals along", () => {
    const { limiter, tick } = setup(SMALL);
    flood(limiter, SMALL.own);
    tick(1.5 * WINDOW_MS);
    const wrong = (count: number) =>
      Array.from({ length: count }, (_, i) => attempt(limiter, of("chef", `10.8.${count}.${i}`), "wrong"));
    // the flood is over, but not forgotten yet
    expect(wrong(3)).toEqual(["wrong", "wrong", "wrong"]);
    expect(limiter.size.user).toMatchObject({ own: SMALL.own, shared: 1 });
    tick(WINDOW_MS - 1);
    flood(limiter, 1);
    expect(limiter.size.user.own).toBe(SMALL.own);
    expect(wrong(4)).toEqual(["wrong", "wrong", "refused", "refused"]);
    // a long time later nothing is left of all that
    tick(2 * WINDOW_MS);
    flood(limiter, 1);
    expect(limiter.size.user).toMatchObject({ own: 1, shared: 0 });
  });

  it("does not keep out who has logged in before, and still counts their wrong ones", () => {
    const { limiter } = setup(SMALL);
    expect(attempt(limiter, of("chef", kitchen), "right")).toBe("right");
    // until every shared count is at its limit as well
    flood(limiter, 5000, 20);
    expect(attempt(limiter, of("somebody else", "10.8.0.1"), "right")).toBe("refused");
    expect(attempt(limiter, of("chef", kitchen), "right")).toBe("right");
    for (let i = 0; i < 5; i++) expect(attempt(limiter, of("chef", kitchen), "wrong")).toBe("wrong");
    expect(attempt(limiter, of("chef", kitchen), "right")).toBe("refused");
  });

  it("does not keep out others either, as long as there is room", () => {
    const { limiter } = setup();
    flood(limiter, 20_000, 5);
    for (let i = 0; i < 1000; i++) expect(attempt(limiter, of(`person ${i}`, `10.7.${i}`), "right")).toBe("right");
  });

  it("has a bound for the attempts at Shopware as well", () => {
    const { limiter } = setup();
    const places = Array.from({ length: MAX_RUNNING }, (_, i) => limiter.reserve(of(`made up ${i}`, `10.0.${i}`)));
    expect(places.every((place) => "end" in place)).toBe(true);
    expect(limiter.reserve(of("chef", kitchen))).toEqual({ seconds: BUSY_SECONDS, busy: true });
    expect(limiter.size.running).toBe(2 * MAX_RUNNING);
    (places[0] as { end: (outcome: "unknown") => void }).end("unknown");
    expect(limiter.reserve(of("chef", kitchen))).toHaveProperty("end");
  });
});

describe("addressKey", () => {
  it.each([
    ["IPv4", "192.0.2.7", "192.0.2.7"],
    ["with a port", "192.0.2.7:51234", "192.0.2.7"],
    ["written as IPv6", "::ffff:192.0.2.7", "192.0.2.7"],
    ["written as IPv6, in hex", "::FFFF:c000:207", "192.0.2.7"],
    ["written as IPv6, in full", "0:0:0:0:0:ffff:c000:0207", "192.0.2.7"],
    ["written as IPv6, by a translator", "64:ff9b::192.0.2.7", "192.0.2.7"],
    ["written as IPv6, half in full", "0:0:0::ffff:1.2.3.4", "1.2.3.4"],
    ["IPv6 with an IPv4 part after the zeros", "1:2:3:4::1.2.3.4", "1:2:3:4::/64"],
    ["IPv6 with an IPv4 part and one group", "1:2:3::5:1.2.3.4", "1:2:3:0::/64"],
    ["IPv6 with an IPv4 part and two groups", "1:2::4:5:1.2.3.4", "1:2:0:0::/64"],
    ["IPv6 with an IPv4 part, in full", "1:2:3:4:5:6:1.2.3.4", "1:2:3:4::/64"],
    ["IPv6", "2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["another one of the same network", "2001:db8:1:2:ffff::1", "2001:db8:1:2::/64"],
    ["upper case and zeros", "2001:0DB8:0001:0002::0001", "2001:db8:1:2::/64"],
    ["zeros in the network, left out", "2001:db8::1", "2001:db8:0:0::/64"],
    ["zeros in the network, written", "2001:db8:0:0:1::", "2001:db8:0:0::/64"],
    ["in brackets with a port", "[2001:db8:1:2::1]:443", "2001:db8:1:2::/64"],
    ["with a zone", "fe80::1%eth0", "fe80:0:0:0::/64"],
    ["this machine", "::1", "0:0:0:0::/64"],
  ])("%s", (_kind, ip, key) => {
    expect(addressKey(ip)).toBe(key);
  });

  it("tells the next network and the next IPv4 address apart", () => {
    expect(addressKey("2001:db8:1:3::1")).not.toBe(addressKey("2001:db8:1:2::1"));
    expect(addressKey("::ffff:192.0.2.8")).not.toBe(addressKey("::ffff:192.0.2.7"));
  });

  it("takes everything that is no address as one", () => {
    const garbage = [
      undefined,
      "",
      "unknown",
      "_hidden",
      "999.1.1.1",
      "1.2.3",
      "1:2:3",
      "::1::2",
      "2001:db8::g",
      "[::1",
    ];
    garbage.push("[]", "[]:80", ":", "::ffff:1.2.3.999", "%", "%eth0", "http://a", "a".repeat(100_000));
    garbage.push(":".repeat(100_000), "[".repeat(100_000), "1".repeat(100_000));
    for (const ip of garbage) expect(addressKey(ip), ip?.slice(0, 20)).toBe("unknown");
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
