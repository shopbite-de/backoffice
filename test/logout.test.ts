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
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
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

it("requests with the same token fail together, so a failed renewal leaves no usable token", async () => {
  const read = await failedRenewal();
  const save = send(...pause(NORD));
  expect((await save.done).status).toBe(401);
  expect(shopware.renewals).toBe(0);
  await save.arrive();
  await read.arrive();
  expect(await tokensInBrowser()).toEqual([]);
  expect((await logIns.password()).status).toBe(200);
  expect(await who()).toBe("chef");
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
