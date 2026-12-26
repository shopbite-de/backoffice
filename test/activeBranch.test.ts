import * as h3 from "h3";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The active branch, through the real middleware, handlers and session cookies: a browser with several tabs (one
 * cookie jar) whose answers arrive in any order, in front of a fake Shopware that records what is written.
 */
const NORD = "a".repeat(32);
const SUED = "b".repeat(32);
const ID = "c".repeat(32);
const BRANCH_HEADER = "x-backoffice-branch";

const shopware = {
  /** branches of the logged-in person, null = all */
  bound: null as string[] | null,
  /** Management, else a role that may only see orders */
  admin: true,
  /** valid refresh tokens; each works once, like in Shopware */
  refreshTokens: new Set<string>(),
  renewals: 0,
  writes: [] as string[],
  /** Shopware answers a write only after this */
  hold: Promise.resolve(),
};
function answer(path: string, method: string, body: Record<string, unknown>): unknown {
  if (path === "/oauth/token") {
    if (body.grant_type === "refresh_token") {
      if (!shopware.refreshTokens.delete(String(body.refresh_token))) throw new Error("Token has been revoked");
      shopware.renewals++;
    }
    const token = crypto.randomUUID();
    shopware.refreshTokens.add(token);
    return { access_token: "t", refresh_token: token, expires_in: 600 };
  }
  if (path === "/_info/me") {
    const customFields = { shopbite_sales_channel_ids: shopware.bound };
    const aclRoles = [{ privileges: ["order:read"] }];
    return { data: { username: "chef", firstName: "", lastName: "", admin: shopware.admin, customFields, aclRoles } };
  }
  if (path === "/search/sales-channel") {
    const filter = (body.filter as { field: string; value: string[] }[]).find((f) => f.field === "id");
    const data = [
      { id: NORD, name: "Nord" },
      { id: SUED, name: "Süd" },
    ].map(({ id, name }) => ({ id, translated: { name }, navigationCategoryId: `menu-${id}` }));
    return { data: data.filter((c) => !filter || filter.value.includes(c.id)) };
  }
  if (path === "/_action/shopbite/settings") return { channels: {} };
  if (path.startsWith("/search/")) return { data: [] };
  if (method !== "GET") shopware.writes.push(`${method} ${path}`);
  return { orderingOpen: true, shippingMethods: [] };
}
vi.stubGlobal("$fetch", async (url: string, { method = "GET", body = {} }: { method?: string; body?: object } = {}) => {
  const path = new URL(url).pathname.replace("/api", "");
  const result = answer(path, method, body as Record<string, unknown>);
  if (method === "PATCH") await shopware.hold;
  return result;
});
vi.stubGlobal("useRuntimeConfig", () => ({
  shopwareUrl: "http://shopware",
  salesChannels: "",
  restaurantName: "Mein Restaurant",
  storefrontUrls: "",
  session: { password: "q8Vn2Lr0XwZ5tJ7bK1pM9sD3fH6yC4gA", secure: true },
}));

// what Nitro imports by itself: h3, server/utils and shared/utils
type Module = Record<string, unknown>;
const provide = (module: Module) => Object.entries(module).forEach(([name, value]) => vi.stubGlobal(name, value));
provide(h3);
provide(await import("../shared/utils/labels"));
for (const load of Object.values(import.meta.glob<Module>("../server/utils/*.ts"))) provide(await load());

// server/api/hours/index.put.ts → PUT /api/hours
type Method = "get" | "post" | "put" | "patch" | "delete";
const routes = await Promise.all(
  Object.entries(import.meta.glob<{ default: h3.EventHandler }>("../server/api/**/*.ts")).map(async ([file, load]) => {
    const [, path, method] = file.match(/server(.+)\.(\w+)\.ts$/)!;
    return {
      path: path!.replace(/\/index$/, "").replace(/\[(\w+)\]/g, ":$1"),
      method: method as Method,
      handler: (await load()).default,
    };
  }),
);
const router = h3.createRouter();
routes.forEach((r) => router[r.method](r.path, r.handler));
const { default: middleware } = await import("../server/middleware/auth");
const handle = h3.toWebHandler(
  h3
    .createApp({ debug: false, onError: () => {} })
    .use(middleware)
    .use(router),
);

let cookies = new Map<string, string>();
/** Sends with the cookies of now; `arrive()` is when the browser gets the answer and stores its cookies. */
function send(
  method: string,
  path: string,
  { body, branch, site = "same-origin" }: { body?: unknown; branch?: string; site?: string } = {},
) {
  const headers: Record<string, string> = {
    cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
    "sec-fetch-site": site,
    "content-type": "application/json",
  };
  if (branch) headers[BRANCH_HEADER] = branch;
  const pending = handle(
    new Request(`http://backoffice${path}`, {
      method,
      headers,
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    }),
  );
  return {
    done: pending,
    async arrive() {
      const response = await pending;
      for (const cookie of response.headers.getSetCookie()) {
        const [, name, value] = cookie.match(/^([^=]+)=([^;]*)/)!;
        if (value) cookies.set(name!, value);
        else cookies.delete(name!);
      }
      return { status: response.status, json: await response.json(), confirmed: response.headers.get(BRANCH_HEADER) };
    },
  };
}
const call = (...request: Parameters<typeof send>) => send(...request).arrive();
const pick = (id: string) => call("PUT", "/api/channels/active", { body: { id } });
const active = async () => (await call("GET", "/api/auth/session")).json.channelId;
const pause = (branch?: string) => ["PATCH", "/api/settings", { body: { orderingOpen: false }, branch }] as const;
const paused = (id: string) => `PATCH /_action/shopbite/settings/${id}`;
/** Shopware's 10 minutes are over: the next requests renew the token. */
const expireToken = () => vi.setSystemTime(Date.now() + 10 * 60_000);
const logIn = () => call("POST", "/api/auth/login", { body: { username: "chef", password: "geheim" } });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  Object.assign(shopware, { bound: null, admin: true, renewals: 0, hold: Promise.resolve() });
  cookies = new Map();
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
    // the fake Shopware has no dish
    expect(status).toBe(path === "/api/dishes/:id" ? 404 : 200);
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
  const passkey = { credential: { id: "k", rawId: "k", type: "public-key" } };
  const logIns = { password: logIn, passkey: () => call("POST", "/api/auth/passkey/login", { body: passkey }) };

  it.each(["password", "passkey"] as const)("starts on the first branch (%s)", async (way) => {
    await pick(SUED);
    // the browser drops the session cookie, or a refused renewal does
    cookies.delete("sb-backoffice");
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
  const event = h3.createEvent({ headers: {} } as never, { setHeader() {}, getHeader() {} } as never);
  const session = { name: "sb-backoffice", password: "q8Vn2Lr0XwZ5tJ7bK1pM9sD3fH6yC4gA" };
  const data = { refreshToken: "from before", accessToken: "t", expiresAt: Date.now() + 60_000, channelId: SUED };
  await h3.updateSession(event, session, data);
  cookies = new Map([["sb-backoffice", await h3.sealSession(event, session)]]);
  expect(await active()).toBe(SUED);
  await pick(NORD);
  expect(await active()).toBe(NORD);
});
