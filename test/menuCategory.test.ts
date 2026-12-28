import { FetchError } from "ofetch";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { call, idle, logIn, NORD, pick, reset, restartServer, shopware, SUED } from "./browser";

/*
 * Which category holds the menu, by what is known of the branch and what the plugin answers: the table at
 * `menuCategoryOf` in server/utils/salesChannel.ts, walked through the real middleware and handlers. The category is
 * the one the menu page asks Shopware for.
 */
const SETTINGS = "/_action/shopbite/settings";
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const fails =
  (statusCode?: number, data: unknown = {}) =>
  () =>
    Promise.reject(Object.assign(new FetchError(`Shopware ${statusCode}`), { statusCode, data }));
const ofShopware = (status: number) => fails(status, { errors: [{ status: String(status), detail: "secret detail" }] });
/** `menus` are the branches the plugin knows, each with its menu category. */
const settings = (menus: Record<string, string | null>) => (): unknown => ({
  channels: Object.fromEntries(Object.entries(menus).map(([id, menuCategoryId]) => [id, { menuCategoryId }])),
});

/** The categories whose sub-tree was searched. */
let roots: string[] = [];
const asked = () => shopware.requests.filter((request) => request === `GET ${SETTINGS}`).length;
const pass = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await idle();
};

/** What the person sees of the branch's menu: its category, or the error. */
async function menuOf(branch: string) {
  roots = [];
  const { status, json } = await call("GET", "/api/menu", { branch });
  return status === 200 ? roots[0] : { status, message: json.statusMessage };
}

beforeEach(async () => {
  reset();
  // time also ends what waits
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  // with nothing known
  await restartServer();
  shopware.tokenLife = 7 * 24 * 60 * 60;
  shopware.answers["/search/category"] = (body) => {
    const path = (body.filter as { field?: string; value: string }[]).find((f) => f.field === "path");
    if (path) roots.push(path.value.replaceAll("|", ""));
    return { data: [] };
  };
  await logIn();
});

const NAVIGATION = `nav-${NORD}`;
const RETRY = {
  status: 503,
  message: "Die Speisekarte lässt sich gerade nicht laden. Bitte gleich noch einmal versuchen.",
};
const FORBIDDEN = { status: 403, message: "Dafür fehlt dieser Anmeldung die Berechtigung" };
const OVER = expect.objectContaining({ status: 401 });

type Seen = string | object;
/** The answers of the table; what is seen with a value read < 24 h ago ("old"), and without one. */
const answers: [name: string, answer: () => unknown, stale: Seen, unknown: Seen][] = [
  ["the branch's settings", settings({ [NORD]: "new" }), "new", "new"],
  ["settings without a menu category", settings({ [NORD]: null }), NAVIGATION, NAVIGATION],
  ["settings without this branch", settings({ [SUED]: "sued" }), "old", RETRY],
  ["404 of Shopware (older plugin)", ofShopware(404), NAVIGATION, NAVIGATION],
  ["401", ofShopware(401), OVER, OVER],
  ["403", ofShopware(403), "old", FORBIDDEN],
  ["500", ofShopware(500), "old", RETRY],
  ["503 with a page", fails(503, "<h1>Wartung</h1>"), "old", RETRY],
  ["429", ofShopware(429), "old", RETRY],
  ["404 with a page of a proxy", fails(404, "404 page not found"), "old", RETRY],
  ["a page with status 200", () => "<h1>Wartung</h1>", "old", RETRY],
  ["nothing", () => undefined, "old", RETRY],
  ["half", () => Promise.reject(new TypeError("terminated")), "old", RETRY],
  ["no connection", fails(), "old", RETRY],
];

describe.each(answers)("the plugin answers %s", (_name, answer, stale, unknown) => {
  it("read less than a minute ago: it is not asked", async () => {
    shopware.answers[SETTINGS] = settings({ [NORD]: "old", [SUED]: "sued" });
    await menuOf(NORD);
    await pass(59 * SECOND);
    shopware.answers[SETTINGS] = answer;
    expect(await menuOf(NORD)).toBe("old");
    expect(asked()).toBe(1);
  });

  it("read before", async () => {
    shopware.answers[SETTINGS] = settings({ [NORD]: "old", [SUED]: "sued" });
    await menuOf(NORD);
    await pass(23 * HOUR);
    shopware.answers[SETTINGS] = answer;
    expect(await menuOf(NORD)).toEqual(stale);
  });

  it("read more than a day ago", async () => {
    shopware.answers[SETTINGS] = settings({ [NORD]: "old", [SUED]: "sued" });
    await menuOf(NORD);
    await pass(24 * HOUR);
    shopware.answers[SETTINGS] = answer;
    expect(await menuOf(NORD)).toEqual(unknown);
  });

  it("never read", async () => {
    shopware.answers[SETTINGS] = answer;
    expect(await menuOf(NORD)).toEqual(unknown);
  });
});

describe("the plugin does not answer", () => {
  const never = () => new Promise(() => {});

  it.each([
    ["read before", true, "old"],
    ["never read", false, RETRY],
  ])("%s: waits 10 s", async (_name, known, seen) => {
    shopware.answers[SETTINGS] = settings({ [NORD]: "old", [SUED]: "sued" });
    if (known) await menuOf(NORD);
    await pass(MINUTE);
    shopware.answers[SETTINGS] = never;
    let result: unknown;
    void menuOf(NORD).then((r) => (result = r));
    await idle();
    await pass(9 * SECOND);
    expect(result).toBeUndefined();
    await pass(SECOND);
    expect(result).toEqual(seen);
  });
});

describe("after a failure", () => {
  it("with the last value the plugin is asked again after 10 s, and its answer counts", async () => {
    shopware.answers[SETTINGS] = settings({ [NORD]: "old", [SUED]: "sued" });
    await menuOf(NORD);
    await pass(MINUTE);
    shopware.answers[SETTINGS] = ofShopware(500);
    await menuOf(NORD);
    await menuOf(NORD);
    expect(asked()).toBe(2);
    shopware.answers[SETTINGS] = settings({ [NORD]: "new" });
    await pass(9 * SECOND);
    expect(await menuOf(NORD)).toBe("old");
    await pass(SECOND);
    expect(await menuOf(NORD)).toBe("new");
  });

  it("without one the next request asks again", async () => {
    shopware.answers[SETTINGS] = ofShopware(500);
    expect(await menuOf(NORD)).toEqual(RETRY);
    shopware.answers[SETTINGS] = settings({ [NORD]: "new" });
    expect(await menuOf(NORD)).toBe("new");
  });
});

describe("Shopware refuses the access token once and then answers", () => {
  /** 401, then with the renewed token `answer`. */
  const refusedOnce = (answer: () => unknown) => {
    let first = true;
    return () => {
      if (!first) return answer();
      first = false;
      return ofShopware(401)();
    };
  };

  it("404 for the settings: the navigation category", async () => {
    shopware.answers[SETTINGS] = refusedOnce(ofShopware(404));
    expect(await menuOf(NORD)).toBe(NAVIGATION);
  });

  it.each([
    [403, FORBIDDEN.message],
    [500, "Shopware ist gerade nicht erreichbar"],
    [401, "Shopware hat die Anfrage abgelehnt"],
  ])("%i for another request: Shopware's own text stays on the server", async (status, message) => {
    shopware.answers["/search/category"] = refusedOnce(ofShopware(status));
    const answer = await call("GET", "/api/menu", { branch: NORD });
    expect({ status: answer.status, message: answer.json.statusMessage }).toEqual({ status, message });
    expect(JSON.stringify(answer.json)).not.toContain("secret detail");
  });
});

it.each([
  ["leave out this branch", { [SUED]: "sued" }, 1],
  ["have it", { [NORD]: "nord" }, 0],
])("a warning only when the settings leave out the branch: they %s", async (_name, menus, warnings) => {
  shopware.answers[SETTINGS] = settings(menus);
  await menuOf(NORD);
  const lines = vi
    .mocked(console.warn)
    .mock.calls.filter(([line]) => String(line).includes(`leave out the branch ${NORD}`));
  expect(lines).toHaveLength(warnings);
});

describe("several branches", () => {
  it("one answer serves all branches in it for a minute", async () => {
    shopware.answers[SETTINGS] = settings({ [NORD]: "nord", [SUED]: "sued" });
    expect(await menuOf(NORD)).toBe("nord");
    await pick(SUED);
    expect(await menuOf(SUED)).toBe("sued");
    expect(asked()).toBe(1);
    await pass(MINUTE);
    await menuOf(SUED);
    expect(asked()).toBe(2);
  });

  it("the answer for a person of one branch says nothing about the other branch", async () => {
    shopware.bound = [NORD];
    await logIn();
    shopware.answers[SETTINGS] = settings({ [NORD]: "nord" });
    expect(await menuOf(NORD)).toBe("nord");
    shopware.bound = [SUED];
    await logIn();
    shopware.answers[SETTINGS] = ofShopware(500);
    expect(await menuOf(SUED)).toEqual(RETRY);
    shopware.answers[SETTINGS] = settings({ [SUED]: "sued" });
    expect(await menuOf(SUED)).toBe("sued");
    expect(await menuOf(SUED)).toBe("sued");
    shopware.bound = [NORD];
    await logIn();
    expect(await menuOf(NORD)).toBe("nord");
  });
});

it("NUXT_SALES_CHANNELS wins and needs no answer of the plugin", async () => {
  const config = useRuntimeConfig();
  vi.stubGlobal("useRuntimeConfig", () => ({ ...config, salesChannels: `${NORD}:own,${SUED}` }));
  try {
    shopware.answers[SETTINGS] = ofShopware(500);
    expect(await menuOf(NORD)).toBe("own");
    expect(asked()).toBe(0);
    await pick(SUED);
    expect(await menuOf(SUED)).toEqual(RETRY);
  } finally {
    vi.stubGlobal("useRuntimeConfig", () => config);
  }
});

describe("while the menu category is unknown", () => {
  beforeEach(() => {
    shopware.answers[SETTINGS] = ofShopware(500);
    shopware.answers["/search/product"] = () => ({
      data: [
        {
          id: "c".repeat(32),
          parentId: null,
          categoryIds: ["d".repeat(32)],
          translated: { name: "Pizza" },
          tax: { taxRate: 7 },
          price: [],
        },
      ],
    });
  });
  const ID = "c".repeat(32);
  const dish = {
    name: "Pizza",
    description: "",
    onMenu: true,
    price: 9,
    sectionIds: [],
    ingredients: [],
    diet: null,
    properties: [],
    allergens: [],
    additives: [],
    allergensChecked: false,
    tags: [],
    searchKeywords: [],
    dimensions: { width: null, height: null, length: null, weight: null },
    upsell: false,
    printType: "number",
    deliveryTimeFactor: 1,
    seo: { title: "", description: "", keywords: "" },
    extras: [],
    extraGroupIds: [],
    variants: [],
  };

  it.each<[string, string, unknown]>([
    ["POST", "/api/sections", { name: "Pizza" }],
    ["PATCH", `/api/sections/${ID}`, { name: "Pizza" }],
    ["PUT", `/api/dishes/${ID}`, dish],
  ])("%s %s writes nothing and says so", async (method, path, body) => {
    const { status, json } = await call(method, path, { branch: NORD, body });
    expect({ status, message: json.statusMessage }).toEqual(RETRY);
    expect(shopware.writes).toEqual([]);
    expect(JSON.stringify(json)).not.toContain("secret detail");
  });

  it.each<[string, string, unknown]>([
    ["GET", "/api/auth/session", undefined],
    ["PUT", "/api/channels/active", { id: SUED }],
    ["GET", "/api/orders/today", undefined],
    ["GET", "/api/hours", undefined],
    ["GET", "/api/holidays", undefined],
    ["GET", "/api/settings", undefined],
    ["PATCH", "/api/settings", { orderingOpen: false }],
    ["GET", "/api/extra-groups", undefined],
    ["POST", "/api/auth/logout", undefined],
  ])("%s %s works and does not ask for it", async (method, path, body) => {
    const branch = /settings|hours|holidays|extra-groups/.test(path) ? NORD : undefined;
    expect((await call(method, path, { branch, body })).status).toBe(200);
    expect(asked()).toBe(0);
  });
});
