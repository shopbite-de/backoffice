import { FetchError } from "ofetch";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  call,
  cookies,
  expireToken,
  ID,
  idle,
  logIn,
  logInBeforeUpdate,
  logIns,
  logOut,
  loseSession,
  NORD,
  pause,
  pick,
  redeem,
  reset,
  restartServer,
  routes,
  send,
  shopware,
  SUED,
  tokensInBrowser,
} from "./browser";

/*
 * Answers that arrive after a logout or a new login, through the real middleware, handlers and cookies (browser.ts).
 * The rule is the comment at the top of the cookies in server/utils/session.ts.
 */
const who = async () => {
  const { json } = await call("GET", "/api/auth/session");
  return json.loggedIn ? json.username : null;
};
function gate() {
  let open = () => {};
  const closed = new Promise<void>((resolve) => (open = resolve));
  return { closed, open };
}

/** From now on time also ends what waits, not only tokens: `pass(ms)`. */
function useClock() {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
}
async function pass(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await idle();
}
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

beforeEach(async () => {
  reset();
  await logIns.password();
  await pick(NORD);
  shopware.writes = [];
});

/** What somebody could have copied from the browser. */
type Jar = Map<string, string>;
async function using<T>(jar: Jar, work: () => Promise<T>) {
  const mine = new Map(cookies);
  const swap = (to: Jar) => (cookies.clear(), to.forEach((value, name) => cookies.set(name, value)));
  swap(jar);
  try {
    return await work();
  } finally {
    swap(mine);
  }
}
/** Reads and writes with it, as often as somebody may try. */
async function statuses(jar: Jar) {
  const list: number[] = [];
  for (const request of [["GET", "/api/orders/today"] as const, pause(NORD)])
    list.push((await using(jar, () => send(...request).arrive())).status);
  return list;
}
const read = () => call("GET", "/api/orders/today");

/** Each sends a save, logs out while it is open and returns the save, whose answer has not arrived yet. */
const saves = {
  "had renewed the token before the logout": async () => {
    expireToken();
    const save = send(...pause(NORD));
    await save.done;
    await logOut().arrive();
    return save;
  },
  "was renewing the token during the logout": async () => {
    expireToken();
    const renewal = gate();
    shopware.holdRenewal = renewal.closed;
    const save = send(...pause(NORD));
    await idle();
    await logOut().arrive();
    renewal.open();
    await save.done;
    return save;
  },
  "renews the token only after the logout": async () => {
    const write = gate();
    shopware.hold = write.closed;
    shopware.refuseNextWrite = true;
    const save = send(...pause(NORD));
    await idle();
    await logOut().arrive();
    await idle();
    write.open();
    await save.done;
    return save;
  },
};
const names = Object.keys(saves) as (keyof typeof saves)[];

/**
 * After a logout: the tokens the login ever had, so many, without the last one, which the logout itself got and has
 * thrown away. The newest first: an old one coming again would end it as well.
 */
function tokensGiven(count: number) {
  const tokens = [...shopware.refreshTokens.keys()].slice(0, -1).reverse();
  expect(tokens).toHaveLength(count);
  return tokens;
}

describe("a save that is answered after the logout and", () => {
  it.each(names)("%s does not log in again", async (name) => {
    const save = await saves[name]();
    await save.arrive();
    expect(await who()).toBeNull();
    expect((await call("GET", "/api/orders/today")).status).toBe(401);
  });

  it.each(names)("%s leaves no usable token", async (name) => {
    const save = await saves[name]();
    await save.arrive();
    await idle();
    const count = name === "renews the token only after the logout" ? 1 : 2;
    for (const token of tokensGiven(count)) expect(redeem(token)).toBeNull();
  });
});

it("a Shopware that only refuses used tokens takes the renewed one back as well", async () => {
  shopware.families = false;
  const save = await saves["was renewing the token during the logout"]();
  await save.arrive();
  await idle();
  for (const token of tokensGiven(2)) expect(redeem(token)).toBeNull();
});

it("no late answer of several tabs logs in again", async () => {
  expireToken();
  const paths = ["/api/settings", "/api/orders/today", "/api/menu", "/api/auth/session"];
  const reads = paths.map((path) => send("GET", path));
  await Promise.all(reads.map((read) => read.done));
  await logOut().arrive();
  for (const read of reads) {
    await read.arrive();
    expect(await who()).toBeNull();
  }
});

it("a login from before the update does not come back either", async () => {
  const [refreshToken] = await tokensInBrowser();
  await logInBeforeUpdate({ refreshToken, accessToken: "chef", expiresAt: Date.now() - 1, capabilities: ["orders"] });
  const read = send("GET", "/api/orders/today");
  expect((await read.done).status).toBe(200);
  await logOut().arrive();
  await read.arrive();
  expect(await who()).toBeNull();
});

it("the logout works while Shopware does not answer", async () => {
  shopware.down = true;
  expect((await logOut().arrive()).status).toBe(200);
  await idle();
  expect(await who()).toBeNull();
});

describe("a new login after the logout stays, with its own branch, when", () => {
  /** Each logs out and returns an answer from before the new login that has not arrived yet. */
  const late: Record<string, () => Promise<{ arrive: () => Promise<unknown> }>> = {
    "a save that had renewed the token is answered": saves["had renewed the token before the logout"],
    "a save whose renewal was refused is answered": saves["renews the token only after the logout"],
    "a switch of the branch is answered": async () => {
      const change = send("PUT", "/api/channels/active", { body: { id: SUED } });
      await change.done;
      await logOut().arrive();
      return change;
    },
    "a request without a login is answered": async () => {
      await logOut().arrive();
      const read = send("GET", "/api/orders/today");
      await read.done;
      return read;
    },
    "the logout itself is answered": async () => {
      const logout = logOut();
      await logout.done;
      return logout;
    },
  };
  const cases = Object.keys(late).flatMap((name) =>
    (["password", "passkey"] as const).flatMap((way) => ["chef", "theke"].map((person) => ({ name, way, person }))),
  );

  it.each(cases)("$name ($person, $way)", async ({ name, way, person }) => {
    const answer = await late[name]!();
    expect((await logIns[way](person)).status).toBe(200);
    await answer.arrive();
    await idle();
    const { json } = await call("GET", "/api/auth/session");
    expect(json).toMatchObject({ loggedIn: true, username: person, channelId: NORD });
    // and its token can still be renewed
    expireToken();
    expect(await who()).toBe(person);
  });
});

it("a login that another one has replaced does not come back after the logout of that one", async () => {
  expireToken();
  const save = send(...pause(NORD));
  await save.done;
  await logIns.password("theke");
  await logOut().arrive();
  await save.arrive();
  expect(await who()).toBeNull();
});

it("a new login removes what late answers have left in the browser", async () => {
  const save = await saves["had renewed the token before the logout"]();
  await save.arrive();
  await logIns.password("theke");
  expect(await tokensInBrowser()).toHaveLength(1);
  expect(cookies.size).toBeLessThanOrEqual(2);
});

/** A request whose renewal fails because Shopware is away for a moment. */
async function failedRenewal() {
  expireToken();
  shopware.down = true;
  const read = send("GET", "/api/orders/today");
  expect((await read.done).status).toBe(500);
  await idle();
  shopware.down = false;
  return read;
}
const laterLogin = (person: string) => {
  vi.setSystemTime(Date.now() + 1000);
  return send("POST", "/api/auth/login", { body: { username: person, password: "geheim" } });
};

/*
 * The table of server/utils/session.ts: every pair of late answers of login 1 in both orders, then a login 2 on top,
 * its logout, and the answers that are still missing. "aushilfe" is a login sent just before, answered late.
 */
describe("whatever arrives in whatever order", () => {
  const ENDS = ["refused renewal", "logout", "second logout"];
  const ANSWERS = [...ENDS, "failed renewal", "failed profile", "renewed save", "switch", "login of aushilfe"];
  const pairs = ANSWERS.flatMap((first) => ANSWERS.filter((a) => a !== first).map((second) => ({ first, second })));

  it.each(pairs)("$first, then $second", async ({ first, second }) => {
    const answers = new Map<string, ReturnType<typeof send>>();
    const sent = async (name: string, answer: ReturnType<typeof send>) => {
      answers.set(name, answer);
      const { status } = await answer.done;
      await idle();
      return status;
    };
    // all sent with the cookies of login 1, none has arrived
    await sent("failed renewal", await failedRenewal());
    shopware.profileFails = 500;
    expect(await sent("failed profile", send("GET", "/api/orders/today"))).toBe(500);
    shopware.profileFails = null;
    await sent("renewed save", send(...pause(NORD)));
    await sent("switch", send("PUT", "/api/channels/active", { body: { id: SUED } }));
    await sent("logout", logOut());
    await sent("second logout", logOut());
    await restartServer();
    expect(await sent("refused renewal", send("GET", "/api/orders/today"))).toBe(401);
    await sent("login of aushilfe", laterLogin("aushilfe"));

    const arrived: string[] = [];
    const arrive = async (name: string) => {
      await answers.get(name)!.arrive();
      answers.delete(name);
      arrived.push(name);
    };
    for (const name of [first, second]) {
      await arrive(name);
      if (arrived.includes("login of aushilfe")) expect(await who()).toBe("aushilfe");
      else if (arrived.some((a) => ENDS.includes(a))) expect(await who()).toBeNull();
    }

    await laterLogin("theke").arrive();
    const [next, ...rest] = answers.keys();
    await arrive(next!);
    const { json } = await call("GET", "/api/auth/session");
    expect(json).toMatchObject({ loggedIn: true, username: "theke", channelId: NORD });

    expireToken();
    const save = send(...pause(NORD));
    await save.done;
    await logOut().arrive();
    for (const name of rest) {
      await arrive(name);
      expect(await who()).toBeNull();
    }
    await save.arrive();
    expect(await who()).toBeNull();

    // nothing piles up
    await laterLogin("chef").arrive();
    expect(await who()).toBe("chef");
    expect(cookies.size).toBeLessThanOrEqual(2);
  });
});

it("a logout after a failed renewal ends the login and what a save has renewed meanwhile", async () => {
  const read = await failedRenewal();
  const save = send(...pause(NORD));
  expect((await save.done).status).toBe(200);
  await read.arrive();
  await logOut().arrive();
  await save.arrive();
  expect(await who()).toBeNull();
  await idle();
  for (const token of tokensGiven(2)) expect(redeem(token)).toBeNull();
  for (let i = 0; i < 5; i++) expireToken();
  expect(await who()).toBeNull();
});

it("requests that are open at the same time share a failed renewal", async () => {
  expireToken();
  shopware.down = true;
  const { closed, open } = gate();
  shopware.holdRenewal = closed;
  const [read, save] = [send("GET", "/api/orders/today"), send(...pause(NORD))];
  await idle();
  // Shopware is back, but the renewal both wait for fails
  shopware.down = false;
  open();
  expect((await read.done).status).toBe(500);
  expect((await save.done).status).toBe(500);
  expect(shopware.renewals).toBe(0);
});

describe("a passing failure of Shopware during a renewal", () => {
  it.each([
    ["500", 500],
    ["503", 503],
    ["too many requests", 429],
    ["no connection", undefined],
  ])("is an error of that request, and the next one goes on (%s)", async (_name, status) => {
    expireToken();
    Object.assign(shopware, { down: true, downStatus: status });
    const failed = send("GET", "/api/orders/today");
    expect((await failed.done).status).toBe(status ?? 502);
    expect((await failed.done).headers.getSetCookie()).toEqual([]);
    await failed.arrive();
    shopware.down = false;
    expect((await call("GET", "/api/orders/today")).status).toBe(200);
    expect(await who()).toBe("chef");
  });

  /** Shopware's answers that say nothing about the token or the person, whatever their status is. */
  const nonsense: [string, () => unknown][] = [
    ["404", () => Promise.reject(Object.assign(new FetchError("404"), { statusCode: 404 }))],
    ["403", () => Promise.reject(Object.assign(new FetchError("403"), { statusCode: 403 }))],
    ["a page with status 200", () => "<h1>Wartung</h1>"],
    ["half an answer", () => Promise.reject(new TypeError("terminated"))],
    ["no data", () => ({ data: {} })],
    ["nothing", () => undefined],
  ];
  it.each(nonsense)("is %s instead of a token", async (_name, answer) => {
    expireToken();
    shopware.renewalAnswer = answer;
    for (const request of [["GET", "/api/orders/today"] as const, pause(NORD)]) {
      const failed = send(...request);
      expect((await failed.done).status).toBe(502);
      expect((await failed.done).headers.getSetCookie()).toEqual([]);
      await failed.arrive();
    }
    expect(shopware.writes).toEqual([]);
    shopware.renewalAnswer = null;
    expect((await call("GET", "/api/orders/today")).status).toBe(200);
    expect(await who()).toBe("chef");
  });

  it.each(nonsense)("is %s instead of the profile", async (_name, answer) => {
    expireToken();
    shopware.profileAnswer = answer;
    expect((await call("GET", "/api/orders/today")).status).toBe(502);
    shopware.profileAnswer = null;
    expect((await call("GET", "/api/orders/today")).status).toBe(200);
    expect(await who()).toBe("chef");
    expect(shopware.renewals).toBe(1);
  });
});

/** The states "slow", "lost" and "not delivered" of the table at `renewals` in server/utils/adminApi.ts. */
describe("a renewal that Shopware answers slowly", () => {
  beforeEach(() => {
    expireToken();
    useClock();
  });
  const read = () => send("GET", "/api/orders/today");
  /** The status, and the answer has arrived, after these seconds; undefined while it is still waited for. */
  async function after(seconds: number, request: ReturnType<typeof send>) {
    let status: number | undefined;
    void request.arrive().then((answer) => (status = answer.status));
    await idle();
    await pass(seconds * SECOND);
    return () => status;
  }

  it("within 15 s only makes the save wait", async () => {
    const { closed, open } = gate();
    shopware.holdRenewal = closed;
    const status = await after(15, send(...pause(NORD)));
    expect(status()).toBeUndefined();
    open();
    await idle();
    expect(status()).toBe(200);
    expect(shopware.writes).toHaveLength(1);
  });

  it.each([
    ["at once", 0, 1],
    ["80 s later", 80 * SECOND, 1],
    ["10 minutes later", 600 * SECOND, 2],
    ["the next day", 18 * HOUR, 2],
  ])("is an error after 20 s, and its token is there %s", async (_name, later, renewals) => {
    const { closed, open } = gate();
    shopware.holdRenewal = closed;
    expect((await after(20, send(...pause(NORD))))()).toBe(504);
    expect((await after(20, read()))()).toBe(504);
    open();
    await pass(later);
    expect((await call("GET", "/api/orders/today")).status).toBe(200);
    expect(await who()).toBe("chef");
    expect(shopware.renewals).toBe(renewals);
    expect(shopware.writes).toEqual([]);
  });

  it("never, is asked for again after a minute", async () => {
    shopware.renewalAnswer = () => new Promise(() => {});
    expect((await after(20, read()))()).toBe(504);
    shopware.renewalAnswer = null;
    expect((await after(20, read()))()).toBe(504);
    // the third shares the end of the first
    expect((await after(20, read()))()).toBe(504);
    expect((await call("GET", "/api/orders/today")).status).toBe(200);
    expect(await who()).toBe("chef");
  });

  it("never, though it has used the token, ends the login, and the next one works", async () => {
    shopware.holdRenewal = new Promise(() => {});
    for (let i = 0; i < 3; i++) expect((await after(20, read()))()).toBe(504);
    shopware.holdRenewal = Promise.resolve();
    expect((await call("GET", "/api/orders/today")).status).toBe(401);
    expect(await who()).toBeNull();
    await laterLogin("chef").arrive();
    expect(await who()).toBe("chef");
  });

  it("is revoked by a logout meanwhile", async () => {
    const { closed, open } = gate();
    shopware.holdRenewal = closed;
    const save = await after(20, send(...pause(NORD)));
    expect(save()).toBe(504);
    await logOut().arrive();
    shopware.holdRenewal = Promise.resolve();
    open();
    await idle();
    expect(await who()).toBeNull();
    // the renewal and, with the token from it, the logout: what is left was given to nobody
    expect(shopware.renewals).toBe(2);
  });

  it("in 45 s, counts the life of its token from the start", async () => {
    shopware.tokenLife = 100;
    const { closed, open } = gate();
    shopware.holdRenewal = closed;
    expect((await after(20, read()))()).toBe(504);
    await pass(25 * SECOND);
    open();
    shopware.holdRenewal = Promise.resolve();
    // over at Shopware since 5 s
    await pass(60 * SECOND);
    expect((await call("GET", "/api/orders/today")).status).toBe(200);
    expect(await who()).toBe("chef");
  });

  it("only for the profile, keeps the new token", async () => {
    shopware.profileAnswer = () => new Promise(() => {});
    expect((await after(20, read()))()).toBe(504);
    expect((await after(20, read()))()).toBe(504);
    await restartServer();
    shopware.profileAnswer = null;
    expect((await call("GET", "/api/orders/today")).status).toBe(200);
    expect(await who()).toBe("chef");
    expect(shopware.renewals).toBe(1);
  });
});

describe("a renewal whose profile cannot be read", () => {
  /** Shopware gives the new token and fails right after it. */
  async function withoutProfile(path = "/api/orders/today") {
    expireToken();
    shopware.profileFails = 503;
    const read = send("GET", path);
    expect((await read.done).status).toBe(503);
    await idle();
    return read;
  }
  /** what the person could still use at Shopware */
  const usable = () => [...shopware.refreshTokens].filter(([, { used }]) => !used).map(([token]) => token);

  it("does not lose the new token", async () => {
    await (await withoutProfile()).arrive();
    // in another instance, nothing is left but the cookie
    await restartServer();
    shopware.profileFails = null;
    expect((await call("GET", "/api/orders/today")).status).toBe(200);
    expect(await who()).toBe("chef");
  });

  it("does not lose it either when that answer never arrives", async () => {
    await withoutProfile();
    shopware.profileFails = null;
    expect((await call("GET", "/api/orders/today")).status).toBe(200);
    expect(await who()).toBe("chef");
    expect(shopware.renewals).toBe(1);
  });

  it("reads only the profile again, so a late answer cannot bring a used token back", async () => {
    const read = await withoutProfile();
    shopware.profileFails = null;
    // sent before that answer has arrived, and slow
    const { closed, open } = gate();
    shopware.hold = closed;
    const save = send(...pause(NORD));
    await idle();
    await read.arrive();
    expect((await call("GET", "/api/orders/today")).status).toBe(200);
    open();
    expect((await save.arrive()).status).toBe(200);
    expect(shopware.renewals).toBe(1);
    // ten minutes later, in another instance
    await restartServer();
    expireToken();
    expect(await who()).toBe("chef");
  });

  it("renews the token when it has expired meanwhile", async () => {
    await (await withoutProfile()).arrive();
    expireToken();
    expect((await call("GET", "/api/orders/today")).status).toBe(503);
    shopware.profileFails = null;
    expect((await call("GET", "/api/orders/today")).status).toBe(200);
    expect(await who()).toBe("chef");
    expect(shopware.renewals).toBe(2);
  });

  it("lets nobody go on with the rights from before", async () => {
    await (await withoutProfile("/api/menu")).arrive();
    // no longer Management
    Object.assign(shopware, { admin: false, bound: [SUED] });
    for (let i = 0; i < 3; i++) {
      expect((await call(...pause(NORD))).status).toBe(503);
      expect((await call("GET", "/api/orders/today")).status).toBe(503);
    }
    expect(shopware.writes).toEqual([]);
    shopware.profileFails = null;
    expect((await call("GET", "/api/orders/today")).status).toBe(200);
    expect((await call("GET", "/api/menu")).status).toBe(403);
    expect((await call(...pause(NORD))).status).toBe(403);
    expect(shopware.writes).toEqual([]);
  });

  it.each(["has arrived", "is still on its way", "comes from another instance"])(
    "is revoked by a logout when its answer %s",
    async (when) => {
      const read = await withoutProfile();
      const [renewed] = usable();
      if (when === "has arrived") await read.arrive();
      if (when === "comes from another instance") await restartServer();
      await logOut().arrive();
      await idle();
      if (when !== "has arrived") await read.arrive();
      expect(await who()).toBeNull();
      expect(redeem(renewed!)).toBeNull();
    },
  );
});

describe("an old token of a login", () => {
  let old: Jar;
  beforeEach(async () => {
    useClock();
    old = new Map(cookies);
    for (let i = 0; i < 3; i++) {
      await pass(10 * MINUTE);
      expect((await read()).status).toBe(200);
    }
  });

  it("is worth nothing after the logout", async () => {
    await logOut().arrive();
    await idle();
    expect(await statuses(old)).toEqual([401, 401]);
    await pass(10 * MINUTE);
    expect(await statuses(old)).toEqual([401, 401]);
    expect(shopware.writes).toEqual([]);
  });

  it("is worth nothing after a logout that Shopware does not hear of, nor is the newest one", async () => {
    const newest = new Map(cookies);
    shopware.down = true;
    await logOut().arrive();
    await idle();
    shopware.down = false;
    expect(await statuses(newest)).toEqual([401, 401]);
    expect(await statuses(old)).toEqual([401, 401]);
    expect(shopware.writes).toEqual([]);
  });

  it.each([
    ["taken back", false],
    ["not taken back", true],
  ])("is worth nothing after a logout in the middle of a renewal, whose token is %s", async (_name, down) => {
    await pass(10 * MINUTE);
    const { closed, open } = gate();
    shopware.holdRenewal = closed;
    const before = new Map(cookies);
    const save = send(...pause(NORD));
    await idle();
    await logOut().arrive();
    shopware.holdRenewal = Promise.resolve();
    shopware.down = down;
    open();
    await save.done;
    await idle();
    shopware.down = false;
    shopware.writes = [];
    expect(await statuses(before)).toEqual([401, 401]);
    expect(await statuses(old)).toEqual([401, 401]);
    expect(shopware.writes).toEqual([]);
    await save.arrive();
    expect(await who()).toBeNull();
  });

  it.each(["token", "profile"])("is worth nothing after a refusal of the %s", async (what) => {
    await pass(10 * MINUTE);
    if (what === "token") Object.assign(shopware, { down: true, downStatus: 400 });
    else shopware.profileFails = 401;
    expect((await read()).status).toBe(401);
    Object.assign(shopware, { down: false, profileFails: null });
    expect(await statuses(old)).toEqual([401, 401]);
    expect(shopware.writes).toEqual([]);
  });

  it("is worth nothing late in a live login, and Shopware sees that it comes again", async () => {
    for (let i = 0; i < 20; i++) {
      await pass(10 * MINUTE);
      await read();
    }
    expect(await who()).toBe("chef");
    expect(await statuses(old)).toEqual([401, 401]);
    expect(shopware.writes).toEqual([]);
    expect(shopware.refreshTokens.size).toBe(0);
  });

  it("still leads to the newest one 9 minutes after the browser has shown that, not after 11", async () => {
    await pass(10 * MINUTE);
    const before = new Map(cookies);
    await read();
    // it has got the next one, and this request shows it
    await read();
    await pass(9 * MINUTE);
    expect((await using(before, read)).status).toBe(200);
    // neither that nor the browser itself makes it longer
    await read();
    await pass(2 * MINUTE);
    expect((await using(before, read)).status).toBe(401);
  });

  it("in a late answer does no harm, whatever the order", async () => {
    const orders = (list: number[]): number[][] =>
      list.length < 2 ? [list] : list.flatMap((x) => orders(list.filter((y) => y !== x)).map((rest) => [x, ...rest]));
    for (const order of orders([0, 1, 2, 3])) {
      reset();
      useClock();
      shopware.tokenLife = 60;
      await logIns.password();
      const late: ReturnType<typeof send>[] = [];
      for (let i = 0; i < 4; i++) {
        await pass(MINUTE);
        shopware.profileFails = i === 2 ? 503 : null;
        late.push(send(...pause(NORD)));
        await late[i]!.done;
        shopware.profileFails = null;
        if (i % 2) await read();
      }
      for (const i of order) await late[i]!.arrive();
      for (let i = 0; i < 3; i++) {
        await pass(MINUTE);
        expect((await read()).status, order.join()).toBe(200);
      }
    }
  });

  it("does not make the memory grow, however long the login goes on", async () => {
    const timers = vi.getTimerCount();
    for (let i = 0; i < 20; i++) {
      await pass(10 * MINUTE);
      await read();
      await read();
    }
    expect(vi.getTimerCount()).toBeLessThanOrEqual(timers);
    // answers that never arrive, for most of a day
    for (let i = 0; i < 140; i++) {
      await pass(10 * MINUTE);
      expect((await send("GET", "/api/orders/today").done).status).toBe(200);
    }
    expect(vi.getTimerCount() - timers).toBeLessThanOrEqual(145);
    await logOut().arrive();
    await idle();
    expect(vi.getTimerCount()).toBeLessThanOrEqual(timers);
  });

  it("is one of 200 at most, also when Shopware's tokens never last", async () => {
    shopware.tokenLife = 1;
    for (let i = 0; i < 250; i++) {
      vi.setSystemTime(Date.now() + SECOND);
      await send("GET", "/api/orders/today").done;
    }
    expect(vi.getTimerCount()).toBeLessThanOrEqual(201);
  });
});

it("a renewal that is answered after the logout keeps its token nowhere in memory", async () => {
  useClock();
  const [old] = await tokensInBrowser();
  expireToken();
  const timers = vi.getTimerCount();
  const renewal = gate();
  shopware.holdRenewal = renewal.closed;
  const save = send(...pause(NORD));
  await idle();
  await logOut().arrive();
  shopware.holdRenewal = Promise.resolve();
  renewal.open();
  await save.arrive();
  await idle();
  // each token that is kept has a timer to forget it
  expect(vi.getTimerCount()).toBe(timers);
  // `endedLogins` hides it from every cookie of this login; one with the same token and another id would find it
  await logInBeforeUpdate({
    refreshToken: old,
    accessToken: "chef",
    expiresAt: Date.now() - 1,
    capabilities: ["orders"],
  });
  shopware.requests = [];
  expect((await read()).status).toBe(401);
  // Shopware was asked, and has refused the token
  expect(shopware.requests).toEqual(["POST /oauth/token"]);
});

describe("a copy of any cookie of a login that has ended", () => {
  const DAY = 24 * HOUR;
  let copies: Record<string, Jar>;
  const copy = () => new Map(cookies);
  /** The newest one has a token that Shopware takes for 9 more minutes. */
  beforeEach(async () => {
    useClock();
    copies = { "the first": copy() };
    for (const name of ["an older", "the one before", "the newest"]) {
      await pass(10 * MINUTE);
      expect((await read()).status).toBe(200);
      copies[name] = copy();
    }
    await pass(MINUTE);
    Object.assign(shopware, { writes: [], requests: [] });
  });

  /** What ends it; each token in the copies was good until then, but for its age. */
  const ends: Record<string, () => Promise<unknown>> = {
    "a logout": () => logOut().arrive(),
    "a logout that Shopware does not hear of": async () => {
      shopware.down = true;
      await logOut().arrive();
      await idle();
      shopware.down = false;
    },
    "a logout whose answer never arrives": () => logOut().done,
    "a logout in the middle of a renewal": async () => {
      const { closed, open } = gate();
      Object.assign(shopware, { holdRenewal: closed, refuseNextWrite: true });
      const save = send(...pause(NORD));
      await idle();
      await logOut().arrive();
      expect(await refusedEverywhere()).toEqual([]);
      shopware.holdRenewal = Promise.resolve();
      open();
      expect((await save.arrive()).status).toBe(401);
      copies["the one of that renewal"] = copy();
    },
    "a refusal of the token": async () => {
      Object.assign(shopware, { refuseNextWrite: true, down: true, downStatus: 400 });
      expect((await call(...pause(NORD))).status).toBe(401);
      shopware.down = false;
    },
    "a refusal of the person": async () => {
      Object.assign(shopware, { refuseNextWrite: true, profileFails: 401 });
      expect((await call(...pause(NORD))).status).toBe(401);
      shopware.profileFails = null;
    },
  };
  /** The copies that still get anything but 401. */
  async function refusedEverywhere() {
    const good: string[] = [];
    for (const [name, jar] of Object.entries(copies)) {
      const got = await statuses(jar);
      if (got.join() !== "401,401") good.push(`${name}: ${got.join()}`);
    }
    return good;
  }

  it.each(Object.keys(ends))("is refused at once and for good, without asking Shopware: %s", async (name) => {
    await ends[name]!();
    await idle();
    shopware.requests = [];
    const past: string[] = [];
    let now = 0;
    for (const at of [0, 10 * MINUTE, HOUR, 25 * HOUR, 7 * DAY - HOUR, 8 * DAY]) {
      await pass(at - now);
      now = at;
      past.push(...(await refusedEverywhere()).map((good) => `after ${at / MINUTE} min, ${good}`));
    }
    expect(past).toEqual([]);
    expect(shopware.requests).toEqual([]);
    expect(shopware.writes).toEqual([]);
  });

  it("ends the other calls of the same request too when the person is refused in one", async () => {
    const reads = ["/search/product-stream", "/search/product"];
    shopware.refusedPaths = reads;
    // both renew the token and read the profile: the first is refused, the second gets it later
    const { closed, open } = gate();
    const me = { username: "chef", firstName: "", lastName: "", admin: true, customFields: {}, aclRoles: [] };
    let profiles = 0;
    shopware.profileAnswer = () =>
      profiles++
        ? closed.then(() => ({ data: me }))
        : Promise.reject(Object.assign(new FetchError("401"), { statusCode: 401 }));
    expect((await call("GET", "/api/extra-groups", { branch: NORD })).status).toBe(401);
    expect(profiles).toBe(2);
    shopware.requests = [];
    open();
    await idle();
    expect(shopware.requests).toEqual([]);
  });

  describe("among many", () => {
    /** Of the server as it runs now. */
    async function fill(count: number) {
      const { hasEnded, rememberEnded } = await import("../server/utils/session");
      for (let i = 0; i < count; i++) rememberEnded(`login ${i}`);
      return { hasEnded, rememberEnded };
    }

    it("is forgotten first after 10,000 later ones", async () => {
      await restartServer();
      const { hasEnded, rememberEnded } = await fill(10_000);
      expect(hasEnded("login 0")).toBe(true);
      rememberEnded("one more");
      expect(["login 0", "login 1", "one more"].map(hasEnded)).toEqual([false, true, true]);
    });

    it("is not pushed out by a logout with a cookie that is none of ours", async () => {
      await restartServer();
      await logOut().arrive();
      // now it is full
      await fill(9_999);
      await using(new Map([["sb-backoffice-5", "made up"]]), () => logOut().arrive());
      expect(await statuses(copies["the newest"]!)).toEqual([401, 401]);
    });
  });

  it("is refused under another number as well", async () => {
    await logOut().arrive();
    const [[name, sealed]] = [...copies["the newest"]!].filter(([name]) => /-\d+$/.test(name)) as [[string, string]];
    const later = name.replace(/\d+$/, (number) => String(Number(number) + 1000));
    expect(await statuses(new Map([[later, sealed]]))).toEqual([401, 401]);
  });

  it("is not logged in for the session route, and gets nothing from any other", async () => {
    await logOut().arrive();
    await idle();
    shopware.requests = [];
    for (const { method, path } of routes.filter(({ path }) => !/^\/api\/auth\/.*(login|options)$/.test(path))) {
      const request = [method.toUpperCase(), path.replace(":id", ID), { branch: NORD }] as const;
      const { status, json } = await using(copies["the newest"]!, () => call(...request));
      if (path === "/api/auth/session") expect(json).toEqual({ loggedIn: false });
      else expect(status, `${method} ${path}`).toBe(path === "/api/auth/logout" ? 200 : 401);
    }
    expect(shopware.requests).toEqual([]);
  });

  describe("with a confirmed password", () => {
    const confirm = () => send("POST", "/api/passkeys/options", { body: { password: "geheim" } });
    const register = () =>
      call("POST", "/api/passkeys", { body: { name: "Handy", credential: { id: "x", type: "public-key" } } });

    it("adds no passkey", async () => {
      expect((await confirm().arrive()).status).toBe(200);
      const confirmed = copy();
      await logOut().arrive();
      await idle();
      shopware.requests = [];
      expect((await using(confirmed, register)).status).toBe(401);
      expect(shopware.requests).toEqual([]);
    });

    it("does not get one during the logout", async () => {
      const { closed, open } = gate();
      shopware.holdLogin = closed;
      const confirmation = confirm();
      await idle();
      await logOut().arrive();
      open();
      expect((await confirmation.arrive()).status).toBe(401);
      expect(shopware.writes).toEqual([]);
      expect(await who()).toBeNull();
    });
  });

  it("logs its browser out for good, also when the answer to the logout got lost", async () => {
    await logOut().done;
    expect((await read()).status).toBe(401);
    // the mark is in the browser now
    await restartServer();
    expect(await who()).toBeNull();
  });

  it.each(["chef", "theke"])("does not touch another login, sent in the same moment (%s)", async (person) => {
    const mine = copy();
    cookies.clear();
    // two browsers whose logins have the same number
    await logIns.password("chef");
    const first = copy();
    cookies.clear();
    await logIns.password(person);
    expect([...cookies.keys()]).toEqual([...first.keys()]);
    await using(first, () => logOut().arrive());
    await idle();
    expect(await statuses(first)).toEqual([401, 401]);
    // the other browser, and the one from before
    for (let i = 0; i < 3; i++) {
      expect(await who()).toBe(person);
      expect(await using(mine, async () => (await read()).status)).toBe(200);
      await using(mine, async () => {
        await read();
        copy().forEach((value, name) => mine.set(name, value));
      });
      await pass(10 * MINUTE);
    }
    // the same browser again
    await using(first, async () => {
      await laterLogin(person).arrive();
      expect(await who()).toBe(person);
      expect((await call(...pause(NORD))).status).toBe(200);
    });
  });
});

describe("a refusal ends the login", () => {
  it.each([400, 401])("of the renewal (%i)", async (status) => {
    expireToken();
    Object.assign(shopware, { down: true, downStatus: status });
    expect((await call("GET", "/api/orders/today")).status).toBe(401);
    shopware.down = false;
    expect(await who()).toBeNull();
  });

  it("of the person right after it (deactivated)", async () => {
    expireToken();
    shopware.profileFails = 401;
    expect((await call("GET", "/api/orders/today")).status).toBe(401);
    shopware.profileFails = null;
    expect(await who()).toBeNull();
  });
});

it("a failed renewal whose answer never arrives does not log out once Shopware is back", async () => {
  await failedRenewal();
  expect((await call("GET", "/api/orders/today")).status).toBe(200);
  expect(await who()).toBe("chef");
});

it("a refused renewal is not asked for again", async () => {
  expireToken();
  shopware.refreshTokens.clear();
  expect((await send("GET", "/api/orders/today").done).status).toBe(401);
  await idle();
  const asked = vi.spyOn(shopware.refreshTokens, "get");
  expect((await send("GET", "/api/orders/today").done).status).toBe(401);
  expect(asked).not.toHaveBeenCalled();
});

describe.each(["password", "passkey"] as const)("a login that Shopware answers slowly (%s)", (way) => {
  /** Chef's login waits at Shopware while Theke logs in. */
  async function slowLogin() {
    await logOut().arrive();
    const { closed, open } = gate();
    shopware.holdLogin = closed;
    const answer = logIns[way]("chef");
    await idle();
    shopware.holdLogin = Promise.resolve();
    await laterLogin("theke").arrive();
    vi.setSystemTime(Date.now() + 5000);
    return () => (open(), answer);
  }

  it("does not replace a login that was sent later", async () => {
    const answer = await slowLogin();
    await answer();
    expect(await who()).toBe("theke");
  });

  it("does not log in after the logout of that one", async () => {
    const answer = await slowLogin();
    await logOut().arrive();
    await answer();
    expect(await who()).toBeNull();
  });
});

it("a login from a time when the clock was wrong does not come back later", async () => {
  await logOut().arrive();
  vi.setSystemTime(Date.now() + 48 * HOUR);
  await logIn();
  vi.setSystemTime(Date.now() - 48 * HOUR);
  expect(await who()).toBeNull();
  await laterLogin("theke").arrive();
  expect(await who()).toBe("theke");
  expect(cookies.size).toBe(1);
  await logOut().arrive();
  vi.setSystemTime(Date.now() + 25 * HOUR);
  expect(await who()).toBeNull();
});

/*
 * Random requests of several tabs whose answers arrive in random order. The rule from outside: of the logins that have
 * arrived the one sent last counts, until its logout or a refused renewal: at once, or, when the server was restarted
 * since, as soon as the answer has arrived. A renewal that only fails changes nothing.
 */
describe("random orders", () => {
  function random(seed: number) {
    let state = seed;
    // mulberry32
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
  }
  const seeds = Array.from({ length: 25 }, (_, i) => i + 1);

  it.each(seeds)("seed %i", async (seed) => {
    reset();
    useClock();
    // a new token every minute, so late answers come from several of them
    shopware.tokenLife = 90;
    const next = random(seed);
    const any = <T>(list: T[]) => list[Math.floor(next() * list.length)]!;
    /** `spent`: Shopware may refuse its token, after a logout or because a restarted server renews it twice */
    type Login = { person: string; sent: number; over: boolean; spent?: true; refused?: boolean };
    const none: Login = { person: "", sent: -1, over: true };
    let shown = none;
    const logins: Login[] = [];
    const open: { sentAt: number; arrive: () => Promise<void> }[] = [];
    const log: string[] = [];
    const ends = ({ headers }: Response) => headers.getSetCookie().some((cookie) => /-ended=1/.test(cookie));
    /** The next request of the browser, whose answer it gets. */
    async function check() {
      const { status, json } = await call("GET", "/api/auth/session");
      // the server knows that it is over, and now the browser does
      if (shown.refused) shown.over = true;
      // two renewals after a restart: this request itself may be refused, which only logs out
      if (status === 401 && !shown.over && shown.spent) return void (shown.over = true);
      expect(json.username, log.join(" ")).toBe(shown.over ? undefined : shown.person);
    }
    /** Time goes by; an answer comes within 5 minutes or not at all. */
    async function wait(ms: number) {
      while (open.length && open[0]!.sentAt + 300 * SECOND < Date.now() + ms) {
        await open.shift()!.arrive();
        await check();
      }
      await pass(ms);
    }

    for (let step = 0; step < 40; step++) {
      await wait(1 + Math.floor(next() * 5000));
      if (next() < 0.15) await wait(60 * SECOND);
      // half of the seeds without, there nobody may ever lose a login
      if (seed % 2 && next() < 0.1) {
        await restartServer();
        logins.forEach((login) => Object.assign(login, { spent: true, refused: false }));
      }
      if (open.length && next() < 0.5) {
        await open.splice(Math.floor(next() * open.length), 1)[0]!.arrive();
        await check();
        // and still so once the token of now has expired
        if (next() < 0.3) {
          await wait(60 * SECOND);
          log.push("expired;");
          await check();
        }
        continue;
      }
      const kind = any([
        "login",
        "login",
        "login",
        "logout",
        "save",
        "save",
        "slow save",
        "slow save",
        "switch",
        "failed renewal",
        "failed profile",
      ]);
      const login: Login = kind === "login" ? { person: any(["chef", "theke"]), sent: step, over: false } : shown;
      if (kind === "login") logins.push(login);
      if (kind === "logout") login.spent = true;
      const { closed, open: release } = gate();
      if (kind === "login") shopware.holdLogin = closed;
      if (kind === "slow save") shopware.hold = closed;
      shopware.down = kind === "failed renewal";
      shopware.profileFails = kind === "failed profile" ? 500 : null;
      const before = shopware.held;
      const request = {
        login: () => send("POST", "/api/auth/login", { body: { username: login.person, password: "geheim" } }),
        logout: logOut,
        save: () => send(...pause(NORD)),
        "slow save": () => send(...pause(NORD)),
        switch: () => send("PUT", "/api/channels/active", { body: { id: SUED } }),
        "failed renewal": () => send("GET", "/api/orders/today"),
        "failed profile": () => send("GET", "/api/orders/today"),
      }[kind as "login"]();
      // until it is answered or held, else it would run into the gate of the next one
      let answered = false;
      void request.done.then(() => (answered = true));
      await idle();
      expect(answered || shopware.held > before, log.join(" ")).toBe(true);
      // Shopware answers a login when the browser gets the answer, or after 15 s: after 20 s nobody waits for it
      if (kind === "login") setTimeout(release, 15 * SECOND);
      if (answered && ends(await request.done)) login.refused = true;
      Object.assign(shopware, {
        down: false,
        profileFails: null,
        holdLogin: Promise.resolve(),
        hold: Promise.resolve(),
      });
      log.push(`${step}: ${kind} ${login.person} sent;`);
      const arrive = async () => {
        release();
        const { status } = await request.done;
        const ended = ends(await request.done);
        if (status >= 500 || !login.spent) expect(ended, log.join(" ")).toBe(false);
        await request.arrive();
        log.push(`${step}: ${kind} arrived${ended ? ", ended" : ""};`);
        if (kind === "login" && status === 200 && login.sent > shown.sent) shown = login;
        if (kind === "logout" || ended) login.over = true;
      };
      open.push({ sentAt: Date.now(), arrive });
    }
    for (const { arrive } of open) {
      await arrive();
      await check();
    }
    await pass(HOUR);
    await check();
    await laterLogin("chef").arrive();
    expect(await who()).toBe("chef");
    expect(cookies.size).toBe(1);
  });
});

it("a late second logout does not bring back the login after it", async () => {
  const [first, second] = [logOut(), logOut()];
  await second.done;
  await first.arrive();
  await laterLogin("theke").arrive();
  expireToken();
  const save = send(...pause(NORD));
  await save.done;
  await logOut().arrive();
  await second.arrive();
  await save.arrive();
  expect(await who()).toBeNull();
});

it("the late answer to a login does not log in after a newer login has logged out", async () => {
  await logOut().arrive();
  const late = laterLogin("chef");
  await late.done;
  await laterLogin("theke").arrive();
  await logOut().arrive();
  await late.arrive();
  expect(await who()).toBeNull();
});

describe("a cookie with an implausible number", () => {
  it.each(["ended", "999999999999999", "999999999999999-branch", "999999999999999-ended"])(
    "(%s) locks nobody out",
    async (name) => {
      cookies.set(`sb-backoffice-${name}`, "999999999999999");
      await logIn();
      expect(await who()).toBe("chef");
      await logOut().arrive();
      expect(await who()).toBeNull();
      await logIn();
      expect(await who()).toBe("chef");
    },
  );
});

it("a request without a login writes no cookie when only the branch of one is left", async () => {
  loseSession();
  expect(cookies.size).toBeGreaterThan(0);
  const response = await send("GET", "/api/orders/today").done;
  expect(response.status).toBe(401);
  expect(response.headers.getSetCookie()).toEqual([]);
});
