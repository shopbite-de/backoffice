import { beforeEach, describe, expect, it } from "vitest";
import {
  active,
  call,
  expireToken,
  ID,
  logIn,
  logInBeforeUpdate,
  logIns,
  loseSession,
  NORD,
  pause,
  paused,
  pick,
  reset,
  routes,
  send,
  shopware,
  SUED,
} from "./browser";

/* The active branch, through the real middleware, handlers and cookies (browser.ts). */

beforeEach(async () => {
  reset();
  await logIn();
  await pick(NORD);
  shopware.writes = [];
});

/** Every route of a branch, found in server/api: a new one is checked here without being added. */
const branchRoutes = routes.filter(({ path }) => !/^\/api\/(auth|channels|passkeys|orders)(\/|$)/.test(path));
const branchWrites = branchRoutes.filter(({ method }) => method !== "get");
const branchReads = branchRoutes.filter(({ method }) => method === "get");

describe("two tabs, the second one has switched to Süd", () => {
  it("a pause in the first tab pauses neither branch and says which one is active", async () => {
    await pick(SUED);
    const { status, json } = await call(...pause(NORD));
    expect(shopware.writes).toEqual([]);
    expect(status).toBe(412);
    expect(json.data).toEqual({ branch: { id: SUED, name: "Süd" } });
  });

  it.each(branchWrites)("refuses $method $path for Nord", async ({ method, path }) => {
    await pick(SUED);
    const { status } = await call(method.toUpperCase(), path.replace(":id", ID), { branch: NORD });
    expect(status).toBe(412);
    expect(shopware.writes).toEqual([]);
  });

  it.each(branchReads)("does not answer GET $path for Nord with Süd", async ({ path }) => {
    await pick(SUED);
    expect((await call("GET", path.replace(":id", ID), { branch: NORD })).status).toBe(412);
    const { status, confirmed } = await call("GET", path.replace(":id", ID), { branch: SUED });
    // the fake Shopware has no dish, and tables are for a number of people
    expect(status).toBe(
      { "/api/dishes/:id": 404, "/api/reservations/walk-in": 400, "/api/reservations/free-tables": 400 }[path] ?? 200,
    );
    expect(confirmed).toBe(SUED);
  });

  it("each branch can still be changed by the tab that shows it", async () => {
    await call(...pause(NORD));
    await pick(SUED);
    await call(...pause(SUED));
    expect(shopware.writes).toEqual([paused(NORD), paused(SUED)]);
  });
});

it.each(branchWrites)("refuses $method $path without a branch (page from before an update)", async (route) => {
  const { status } = await call(route.method.toUpperCase(), route.path.replace(":id", ID));
  expect(status).toBe(428);
  expect(shopware.writes).toEqual([]);
});

it("a person with a single branch still saves from a page from before an update", async () => {
  shopware.bound = [NORD];
  await logIn();
  expect((await call(...pause())).status).toBe(200);
  expect(shopware.writes).toEqual([paused(NORD)]);
});

it.each([
  ["the active branch is gone and another one remains", [NORD]],
  ["no branch is left", ["f".repeat(32)]],
])("refuses a write without a branch when %s", async (_name, bound) => {
  await pick(SUED);
  shopware.bound = bound;
  expireToken();
  const { status } = await call("PATCH", `/api/products/${ID}`, { body: { onMenu: false } });
  expect(status).toBe(428);
  expect(shopware.writes).toEqual([]);
});

describe("a new login after the session has expired", () => {
  it.each(["password", "passkey"] as const)("starts on the first branch (%s)", async (way) => {
    await pick(SUED);
    // the browser drops the session cookie, or a refused renewal does
    loseSession();
    expect((await logIns[way]()).status).toBe(200);
    expect(await active()).toBe(NORD);
  });

  it("while the renewed session of the same person keeps the branch", async () => {
    await pick(SUED);
    expireToken();
    expect(await active()).toBe(SUED);
    expect(shopware.renewals).toBe(1);
  });
});

describe("the checks see the decoded path", () => {
  /** The same address with one letter of the segment written as %xx. */
  const encoded = (path: string, segment: number) => {
    const parts = path.replace(":id", ID).split("/");
    parts[segment] = `%${parts[segment]!.charCodeAt(0).toString(16)}${parts[segment]!.slice(1)}`;
    return parts.join("/");
  };

  it.each(branchWrites)("$method $path needs a branch", async ({ method, path }) => {
    expect((await call(method.toUpperCase(), encoded(path, 2))).status).toBe(428);
    expect((await call(method.toUpperCase(), encoded(path, 1))).status).toBe(428);
    expect(shopware.writes).toEqual([]);
  });

  it("the role, the login and the origin count", async () => {
    shopware.admin = false;
    shopware.bound = [NORD];
    await logIn();
    expect((await call("GET", encoded("/api/menu", 2))).status).toBe(403);
    expect((await call("GET", encoded("/api/orders/today", 2))).status).toBe(200);
    const foreign = { body: { id: NORD }, site: "cross-site" };
    expect((await call("PUT", encoded("/api/channels/active", 1), foreign)).status).toBe(403);
    await call("POST", "/api/auth/logout");
    expect((await call("GET", encoded("/api/orders/today", 1))).status).toBe(401);
  });

  it("a path that cannot be decoded is refused", async () => {
    expect((await call("GET", "/api/orders/%ff")).status).toBe(400);
    expect((await call("GET", "/api/orders/%")).status).toBe(400);
  });
});

describe("answers that arrive after a switch", () => {
  it("a save that renewed the token does not bring the previous branch back", async () => {
    expireToken();
    let release = () => {};
    shopware.hold = new Promise((resolve) => (release = resolve));
    const save = send(...pause(NORD));
    expect((await pick(SUED)).status).toBe(200);
    release();
    expect((await save.arrive()).status).toBe(200);
    expect(shopware.writes).toEqual([paused(NORD)]);
    expect(await active()).toBe(SUED);
    await call(...pause(SUED));
    expect(shopware.writes).toEqual([paused(NORD), paused(SUED)]);
  });

  it("no read that renewed the token does either", async () => {
    expireToken();
    const reads = ["/api/settings", "/api/orders/today", "/api/menu", "/api/auth/session"].map((p) => send("GET", p));
    await Promise.all(reads.map((read) => read.done));
    await pick(SUED);
    for (const read of reads) await read.arrive();
    expect(await active()).toBe(SUED);
  });

  it("requests that go out together renew the token once, and nobody is logged out", async () => {
    expireToken();
    const requests = [1, 2, 3].map(() => send("GET", "/api/orders/today"));
    const answers = await Promise.all(requests.map((r) => r.arrive()));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    expect(shopware.renewals).toBe(1);
    expireToken();
    expect((await call("GET", "/api/orders/today")).status).toBe(200);
  });

  it("a switch that renewed the token keeps the branch when an older answer overwrites its session", async () => {
    expireToken();
    const read = send("GET", "/api/orders/today");
    const change = send("PUT", "/api/channels/active", { body: { id: SUED } });
    await change.arrive();
    await read.arrive();
    expect(await active()).toBe(SUED);
  });

  it("a save answered after the logout leaves no branch for the next person", async () => {
    await pick(SUED);
    expireToken();
    const save = send(...pause(SUED));
    await save.done;
    await call("POST", "/api/auth/logout");
    await save.arrive();
    await logIn();
    expect(await active()).toBe(NORD);
  });
});

describe("a branch the person may not see", () => {
  it("cannot be picked or written", async () => {
    shopware.bound = [NORD];
    await logIn();
    expect((await pick(SUED)).status).toBe(404);
    const { status, json } = await call(...pause(SUED));
    expect(status).toBe(412);
    expect(json.data.branch.id).toBe(NORD);
    expect(shopware.writes).toEqual([]);
  });

  it("is refused in the very request whose renewal takes it away", async () => {
    await pick(SUED);
    expireToken();
    shopware.bound = [NORD];
    // a write whose handler does not look at the branch itself
    const { status } = await call("PATCH", `/api/products/${ID}`, { body: { onMenu: false }, branch: SUED });
    expect(status).not.toBe(200);
    expect(shopware.writes).toEqual([]);
    expect((await call(...pause(SUED))).status).toBe(412);
    expect(await active()).toBe(NORD);
  });
});

it("keeps the branch of a login from before the update", async () => {
  // such a session carries the branch itself and there is no branch cookie
  await logInBeforeUpdate({
    refreshToken: "from before",
    accessToken: "chef",
    expiresAt: Date.now() + 60_000,
    channelId: SUED,
  });
  expect(await active()).toBe(SUED);
  await pick(NORD);
  expect(await active()).toBe(NORD);
});
