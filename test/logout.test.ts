import { beforeEach, describe, expect, it } from "vitest";
import {
  call,
  cookies,
  expireToken,
  logInBeforeUpdate,
  logIns,
  logOut,
  NORD,
  pause,
  pick,
  redeem,
  reset,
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
