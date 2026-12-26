import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  call,
  cookies,
  expireToken,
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
/** Lets the server finish what it does after an answer. */
const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
function gate() {
  let open = () => {};
  const closed = new Promise<void>((resolve) => (open = resolve));
  return { closed, open };
}

beforeEach(async () => {
  reset();
  await logIns.password();
  await pick(NORD);
  shopware.writes = [];
});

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
    await settle();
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
    await settle();
    await logOut().arrive();
    await settle();
    write.open();
    await save.done;
    return save;
  },
};
const names = Object.keys(saves) as (keyof typeof saves)[];

describe("a save that is answered after the logout and", () => {
  it.each(names)("%s does not log in again", async (name) => {
    const save = await saves[name]();
    await save.arrive();
    expect(await who()).toBeNull();
    expect((await call("GET", "/api/orders/today")).status).toBe(401);
  });

  it.each(names)("%s leaves no usable token", async (name) => {
    const [before] = await tokensInBrowser();
    const save = await saves[name]();
    await save.arrive();
    await settle();
    // the renewed one first: the old one coming again would end it as well
    for (const token of [...(await tokensInBrowser()), before!]) expect(redeem(token)).toBeNull();
  });
});

it("a Shopware that only refuses used tokens takes the renewed one back as well", async () => {
  shopware.families = false;
  const save = await saves["was renewing the token during the logout"]();
  await save.arrive();
  await settle();
  const [renewed] = await tokensInBrowser();
  expect(redeem(renewed!)).toBeNull();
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
  await settle();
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
    await settle();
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
  expect((await read.done).status).toBe(401);
  await settle();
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
  const ENDS = ["failed renewal", "logout", "second logout"];
  const ANSWERS = [...ENDS, "renewed save", "switch", "login of aushilfe"];
  const pairs = ANSWERS.flatMap((first) => ANSWERS.filter((a) => a !== first).map((second) => ({ first, second })));

  it.each(pairs)("$first, then $second", async ({ first, second }) => {
    const answers = new Map<string, ReturnType<typeof send>>();
    const sent = async (name: string, answer: ReturnType<typeof send>) => {
      answers.set(name, answer);
      await answer.done;
      await settle();
    };
    // all sent with the cookies of login 1, none has arrived
    await sent("failed renewal", await failedRenewal());
    await restartServer();
    await sent("renewed save", send(...pause(NORD)));
    await sent("switch", send("PUT", "/api/channels/active", { body: { id: SUED } }));
    await sent("logout", logOut());
    await sent("second logout", logOut());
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

it("a login ended by a failed renewal does not come back after a logout in another tab", async () => {
  const read = await failedRenewal();
  await restartServer();
  const save = send(...pause(NORD));
  expect((await save.done).status).toBe(200);
  await read.arrive();
  await logOut().arrive();
  await save.arrive();
  expect(await who()).toBeNull();
  for (let i = 0; i < 5; i++) expireToken();
  expect(await who()).toBeNull();
});

it("requests that are open at the same time share a failed renewal", async () => {
  expireToken();
  shopware.down = true;
  const { closed, open } = gate();
  shopware.holdRenewal = closed;
  const [read, save] = [send("GET", "/api/orders/today"), send(...pause(NORD))];
  await settle();
  // Shopware is back, but the renewal both wait for fails
  shopware.down = false;
  open();
  expect((await read.done).status).toBe(401);
  expect((await save.done).status).toBe(401);
  expect(shopware.renewals).toBe(0);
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
  await settle();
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
    await settle();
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
  const HOUR = 60 * 60_000;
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
 * arrived the one sent last counts, until the answer of its logout or of its refused renewal has arrived.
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
    const next = random(seed);
    const any = <T>(list: T[]) => list[Math.floor(next() * list.length)]!;
    type Login = { person: string; sent: number; over: boolean };
    const none: Login = { person: "", sent: -1, over: true };
    let shown = none;
    const open: (() => Promise<void>)[] = [];
    const log: string[] = [];

    for (let step = 0; step < 40; step++) {
      vi.setSystemTime(Date.now() + 1 + Math.floor(next() * 5000));
      if (next() < 0.15) expireToken();
      if (next() < 0.1) await restartServer();
      if (open.length && next() < 0.5) {
        await open.splice(Math.floor(next() * open.length), 1)[0]!();
        const now = await send("GET", "/api/auth/session").done;
        // two renewals after a restart: this request itself may be refused, which only logs out
        if (now.status === 401 && !shown.over) continue;
        const { username } = await now.json();
        expect(username, log.join(" ")).toBe(shown.over ? undefined : shown.person);
        continue;
      }
      const kind = any(["login", "login", "login", "logout", "save", "save", "switch", "failed renewal"]);
      const login = kind === "login" ? { person: any(["chef", "theke"]), sent: step, over: false } : shown;
      const { closed, open: release } = gate();
      if (kind === "login") shopware.holdLogin = closed;
      shopware.down = kind === "failed renewal";
      const request = {
        login: () => send("POST", "/api/auth/login", { body: { username: login.person, password: "geheim" } }),
        logout: logOut,
        save: () => send(...pause(NORD)),
        switch: () => send("PUT", "/api/channels/active", { body: { id: SUED } }),
        "failed renewal": () => send("GET", "/api/orders/today"),
      }[kind as "login"]();
      await settle(2);
      Object.assign(shopware, { down: false, holdLogin: Promise.resolve() });
      log.push(`${step}: ${kind} ${login.person} sent;`);
      open.push(async () => {
        release();
        const ended = (await request.done).headers.getSetCookie().some((cookie) => /-ended=1/.test(cookie));
        await request.arrive();
        log.push(`${step}: ${kind} arrived${ended ? ", ended" : ""};`);
        if (kind === "login" && login.sent > shown.sent) shown = login;
        if (kind === "logout" || ended) login.over = true;
      });
    }
    for (const arrive of open) await arrive();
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
