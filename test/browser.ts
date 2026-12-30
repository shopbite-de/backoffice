import * as h3 from "h3";
import { FetchError } from "ofetch";
import { vi } from "vitest";

/*
 * A browser with several tabs (one cookie jar) whose answers arrive in any order, through the real middleware, handlers
 * and session cookies, in front of a fake Shopware that records what is written.
 */
export const NORD = "a".repeat(32);
export const SUED = "b".repeat(32);
export const ID = "c".repeat(32);
const SESSION_PASSWORD = "q8Vn2Lr0XwZ5tJ7bK1pM9sD3fH6yC4gA";
const BRANCH_HEADER = "x-backoffice-branch";

/**
 * How many calls of WebCrypto, which seals and opens the cookies, have not come back. They run in other threads, so on a
 * busy machine they take any time; everything else here runs in this one, on a clock and a Shopware of the test.
 */
let sealing = 0;
const webCrypto = SubtleCrypto.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
for (const name of Object.keys(webCrypto)) {
  const call = webCrypto[name];
  if (typeof call !== "function") continue;
  webCrypto[name] = async function (...args) {
    sealing++;
    try {
      return await call.apply(this, args);
    } finally {
      sealing--;
    }
  };
}
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
/**
 * Until the server is at rest: every request has its answer, or waits for Shopware or the clock of the test. However
 * long that takes; never wait a number of real milliseconds for it. What has not happened then does not happen by itself.
 */
export async function idle() {
  // a few turns, for what goes on between two calls (reading a body)
  for (let quiet = 0; quiet < 10; quiet = sealing ? 0 : quiet + 1) await nextTurn();
}

export const shopware = {
  /** branches of the logged-in person, null = all */
  bound: null as string[] | null,
  /** Management, else a role that may only see orders */
  admin: true,
  /** the query of the last request */
  search: "",
  /** of that other role, null = to see orders */
  privileges: null as string[] | null,
  /** each refresh token works once; one that comes again ends its whole family, as Shopware 6.7.17 does it */
  refreshTokens: new Map<string, { user: string; family: string; used: boolean }>(),
  /** false = a Shopware that only refuses the used token */
  families: true,
  down: false,
  /** the status of its token endpoint while it is down, undefined = no connection */
  downStatus: 500 as number | undefined,
  /** who the person is, is answered with this status */
  profileFails: null as number | null,
  /** what comes instead of the next token, which is not used then, and instead of the profile; may never come */
  renewalAnswer: null as (() => unknown) | null,
  profileAnswer: null as (() => unknown) | null,
  renewals: 0,
  /** how many seconds an access token lives */
  tokenLife: 600,
  /** how many writes and logins have come to `hold` and `holdLogin` */
  held: 0,
  writes: [] as string[],
  /** everything it was asked */
  requests: [] as string[],
  /** Shopware answers a write only after this */
  hold: Promise.resolve(),
  /** Shopware answers a login only after this */
  holdLogin: Promise.resolve(),
  /** Shopware answers a renewal only after this */
  holdRenewal: Promise.resolve(),
  /** Shopware refuses the access token of the next write, after `hold` */
  refuseNextWrite: false,
  /** what comes instead of its answer to a request without a refresh token, by path; may never come */
  answers: {} as Record<string, (body: Record<string, unknown>) => unknown>,
  /** Shopware refuses the access token of every request to these paths */
  refusedPaths: [] as string[],
};
/** What Shopware's token endpoint does with a refresh token: its successor, or null when it is refused. */
export function redeem(refreshToken: string) {
  const token = shopware.refreshTokens.get(refreshToken);
  if (!token) return null;
  if (token.used) {
    if (shopware.families)
      for (const [id, { family }] of shopware.refreshTokens)
        if (family === token.family) shopware.refreshTokens.delete(id);
    return null;
  }
  token.used = true;
  return issue(token.user, token.family);
}
function issue(user: string, family: string = crypto.randomUUID()) {
  const id = crypto.randomUUID();
  shopware.refreshTokens.set(id, { user, family, used: false });
  return {
    access_token: `${user}|${Date.now() + shopware.tokenLife * 1000}`,
    refresh_token: id,
    expires_in: shopware.tokenLife,
  };
}
const refusal = (status?: number) =>
  Object.assign(new FetchError(`Shopware ${status}`), { statusCode: status, status, data: {} });
/** The plugin's answers for a branch that keeps a book in which nothing is entered. */
function emptyBook(path: string) {
  if (path.endsWith("/tables")) return { revision: 0, rooms: [] };
  if (path.endsWith("/settings"))
    return {
      reservations: "book",
      features: ["freeTimes", "walkIn", "restore", "resume"],
      durations: [],
      deleteAfterDays: 30,
      deletion: { lastRunAt: null, overdue: false },
    };
  const day = new Date().toISOString().slice(0, 10);
  return { days: [day, day].map((d) => ({ day: d, holiday: false, services: [] })), reservations: [] };
}
function answer(path: string, method: string, body: Record<string, unknown>, user: string): unknown {
  if (path === "/oauth/token") {
    if (shopware.down) throw refusal(shopware.downStatus);
    // a passkey belongs to a person as well
    const { username, credential } = body as { username?: string; credential?: string };
    if (body.grant_type !== "refresh_token") return issue(username ?? JSON.parse(credential!).id);
    if (shopware.renewalAnswer) return shopware.renewalAnswer();
    const renewed = redeem(String(body.refresh_token));
    if (!renewed) throw refusal(400);
    shopware.renewals++;
    return renewed;
  }
  if (path === "/_info/me") {
    if (shopware.profileFails) throw refusal(shopware.profileFails);
    if (shopware.profileAnswer) return shopware.profileAnswer();
    const customFields = { shopbite_sales_channel_ids: shopware.bound };
    const aclRoles = [{ privileges: shopware.privileges ?? ["order:read"] }];
    const admin = shopware.admin && !shopware.privileges;
    return { data: { username: user, firstName: "", lastName: "", admin, customFields, aclRoles } };
  }
  if (path === "/search/sales-channel") {
    const filter = (body.filter as { field: string; value: string[] }[]).find((f) => f.field === "id");
    const data = [
      { id: NORD, name: "Nord" },
      { id: SUED, name: "Süd" },
    ].map(({ id, name }) => ({ id, translated: { name }, navigationCategoryId: `nav-${id}` }));
    return { data: data.filter((c) => !filter || filter.value.includes(c.id)) };
  }
  if (path === "/_action/shopbite/settings") {
    // only the branches of the person
    const ids = [NORD, SUED].filter((id) => !shopware.bound || shopware.bound.includes(id));
    return { channels: Object.fromEntries(ids.map((id) => [id, { menuCategoryId: `menu-${id}` }])) };
  }
  if (path.startsWith("/search/")) return { data: [] };
  if (method !== "GET") shopware.writes.push(`${method} ${path}`);
  if (path.startsWith("/_action/shopbite/reservations/")) return emptyBook(path);
  if (/\/passkey\/(login|register)-options$/.test(path)) return { challenge: "abc" };
  return { orderingOpen: true, shippingMethods: [] };
}
type Options = {
  method?: string;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};
vi.stubGlobal("$fetch", async (url: string, { method = "GET", body = {}, headers = {}, signal }: Options = {}) => {
  // like ofetch, whose request does not even leave
  if (signal?.aborted) throw new FetchError("aborted");
  const path = new URL(url).pathname.replace("/api", "");
  shopware.requests.push(`${method} ${path}`);
  shopware.search = new URL(url).search;
  if (method === "PATCH" && shopware.refuseNextWrite) {
    shopware.refuseNextWrite = false;
    await shopware.hold;
    throw refusal(401);
  }
  if (shopware.down && body.grant_type === "refresh_token") {
    await shopware.holdRenewal;
    throw refusal(shopware.downStatus);
  }
  if (shopware.answers[path] && body.grant_type !== "refresh_token") return shopware.answers[path](body);
  if (path === "/oauth/token" && body.grant_type !== "refresh_token") {
    shopware.held++;
    await shopware.holdLogin;
  }
  const [user = "", until] = headers.Authorization?.replace("Bearer ", "").split("|") ?? [];
  // an access token cannot be taken back, but it ends
  if (until && Number(until) <= Date.now()) throw refusal(401);
  if (shopware.refusedPaths.includes(path)) throw refusal(401);
  const result = answer(path, method, body, user);
  if (method === "PATCH") {
    shopware.held++;
    await shopware.hold;
  }
  if (body.grant_type === "refresh_token") await shopware.holdRenewal;
  return result;
});
vi.stubGlobal("useRuntimeConfig", () => ({
  shopwareUrl: "http://shopware",
  salesChannels: "",
  restaurantName: "Mein Restaurant",
  storefrontUrls: "",
  session: { password: SESSION_PASSWORD, secure: true },
}));

// what Nitro imports by itself: h3, server/utils and shared/utils
type Module = Record<string, unknown>;
const provide = (module: Module) => Object.entries(module).forEach(([name, value]) => vi.stubGlobal(name, value));
provide(h3);
provide(await import("../shared/utils/labels"));
const utils = Object.values(import.meta.glob<Module>("../server/utils/*.ts"));
/** The server forgets what it only has in memory; the next request may as well go to another instance. */
export async function restartServer() {
  vi.resetModules();
  for (const load of utils) provide(await load());
}
await restartServer();

// server/api/hours/index.put.ts → PUT /api/hours
type Method = "get" | "post" | "put" | "patch" | "delete";
export const routes = await Promise.all(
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

export const cookies = new Map<string, string>();
/** Sends with the cookies of now; `arrive()` is when the browser gets the answer and stores its cookies. */
export function send(
  method: string,
  path: string,
  { body, branch, site = "same-origin", from }: { body?: unknown; branch?: string; site?: string; from?: string } = {},
) {
  const headers: Record<string, string> = {
    cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
    "sec-fetch-site": site,
    "content-type": "application/json",
  };
  if (branch) headers[BRANCH_HEADER] = branch;
  // the address, as the reverse proxy writes it
  if (from) headers["x-forwarded-for"] = from;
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
export const call = (...request: Parameters<typeof send>) => send(...request).arrive();
export const pick = (id: string) => call("PUT", "/api/channels/active", { body: { id } });
export const active = async () => (await call("GET", "/api/auth/session")).json.channelId;
export const pause = (branch?: string) =>
  ["PATCH", "/api/settings", { body: { orderingOpen: false }, branch }] as const;
export const paused = (id: string) => `PATCH /_action/shopbite/settings/${id}`;
/** Shopware's 10 minutes are over: the next requests renew the token. */
export const expireToken = () => vi.setSystemTime(Date.now() + 10 * 60_000);
/** Management or staff by name; `geheim` is everybody's password. */
export const logIns = {
  password: (username = "chef") => call("POST", "/api/auth/login", { body: { username, password: "geheim" } }),
  passkey: (id = "chef") =>
    call("POST", "/api/auth/passkey/login", { body: { credential: { id, rawId: id, type: "public-key" } } }),
};
export const logIn = () => logIns.password();
export const logOut = () => send("POST", "/api/auth/logout");

/** A new browser and an unchanged Shopware. */
export function reset() {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["Date"] });
  Object.assign(shopware, {
    bound: null,
    admin: true,
    privileges: null,
    renewals: 0,
    writes: [],
    requests: [],
    families: true,
    down: false,
  });
  Object.assign(shopware, {
    hold: Promise.resolve(),
    holdLogin: Promise.resolve(),
    holdRenewal: Promise.resolve(),
    refuseNextWrite: false,
    refusedPaths: [],
    answers: {},
  });
  Object.assign(shopware, {
    downStatus: 500,
    profileFails: null,
    renewalAnswer: null,
    profileAnswer: null,
    tokenLife: 600,
  });
  shopware.refreshTokens.clear();
  cookies.clear();
}
const isSession = (name: string) => /^sb-backoffice(-\d+)?$/.test(name);
/** The session is gone, by its age or because Shopware refused its renewal; its other cookies stay. */
export const loseSession = () => [...cookies.keys()].filter(isSession).forEach((name) => cookies.delete(name));

const event = () => h3.createEvent({ headers: {} } as never, { setHeader() {}, getHeader() {} } as never);
/** The refresh tokens in the browser's cookies, whether the server still accepts them or not. */
export async function tokensInBrowser() {
  const sessions = [...cookies].filter(([name]) => isSession(name)).map(([, sealed]) => sealed);
  const opened = sessions.map((sealed) => h3.unsealSession(event(), { password: SESSION_PASSWORD }, sealed));
  return (await Promise.all(opened)).flatMap(({ data }) => (data?.refreshToken ? [String(data.refreshToken)] : []));
}
/** The browser of somebody who logged in before logins had cookies of their own. */
export async function logInBeforeUpdate(data: Record<string, unknown>) {
  const session = { name: "sb-backoffice", password: SESSION_PASSWORD };
  const sealing = event();
  await h3.updateSession(sealing, session, data);
  cookies.clear();
  cookies.set("sb-backoffice", await h3.sealSession(sealing, session));
}
