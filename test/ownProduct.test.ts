import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuSection } from "../shared/types/backoffice";
import { call, logIn, NORD, pick, reset, restartServer, shopware, SUED } from "./browser";

/*
 * Only products of the branch's menu are read and written one by one: the table at `assertOwnProduct` in
 * server/utils/ownProduct.ts, through the real middleware and handlers, in front of a Shopware with two branches.
 */
const hex = (n: number) => n.toString(16).padStart(32, "0");
const [PIZZA, VEGAN, DEEP, DYNAMIC, SUSHI, TEASER] = [1, 2, 3, 4, 5, 6].map(hex) as [
  string,
  string,
  string,
  string,
  string,
  string,
];
const category = (id: string, name: string, ...above: string[]) => ({
  id,
  parentId: above.at(-1)!,
  afterCategoryId: null,
  path: `|root|${above.join("|")}|`,
  translated: { name },
  // a stream fills the section, no product has it as its category
  productStreamId: id === DYNAMIC ? hex(99) : null,
});
const categories = [
  category(PIZZA, "Pizza", `menu-${NORD}`),
  category(VEGAN, "Vegan", `menu-${NORD}`, PIZZA),
  category(DEEP, "Tief", `menu-${NORD}`, PIZZA, VEGAN),
  category(DYNAMIC, "Neu", `menu-${NORD}`),
  category(SUSHI, "Sushi", `menu-${SUED}`),
  category(TEASER, "Startseite", "footer"),
];

const product = (n: number, name: string, categoryIds: string[] | null, more: Record<string, unknown> = {}) => ({
  id: hex(n),
  productNumber: String(n),
  parentId: null as string | null,
  active: true,
  categoryIds,
  price: [{ currencyId: "c", gross: 9, net: 8, linked: true }],
  tax: { taxRate: 7 },
  translated: { name },
  customFields: null,
  properties: [],
  tags: [],
  configuratorSettings: [],
  crossSellings: [],
  children: [],
  visibleIn: [NORD],
  ...more,
});
const own = {
  "a dish": product(101, "Margherita", [PIZZA]),
  "a dish that is switched off": product(102, "Funghi", [PIZZA], { active: false }),
  "a dish in a sub-section": product(103, "Verdura", [VEGAN]),
  "a dish in a deeper category": product(104, "Rucola", [DEEP]),
  "a dish of both branches": product(105, "Cola", [SUSHI, PIZZA], { visibleIn: [NORD, SUED] }),
  "a dish that is also in a category outside the menu": product(106, "Tipp", [TEASER, PIZZA]),
  "a product only in a category outside the menu, visible in this shop": product(108, "Gutschein", [TEASER]),
  "a dish with a section that a dynamic one shows as well": product(107, "Neu", [PIZZA], { streamIds: [hex(99)] }),
};
/** What the menu page lists. */
const onMenu = Object.values(own).filter(
  (p) => p.categoryIds!.includes(PIZZA) || p.categoryIds!.some((c) => [VEGAN, DEEP].includes(c)),
);
const inNoMenu = {
  "an extra": product(110, "Käse", null),
  "a dish without a section": product(111, "Pause", []),
};
const variant = product(120, "Margherita groß", null, { parentId: own["a dish"].id });
const foreignDish = product(201, "Maki", [SUSHI], { visibleIn: [SUED] });
const foreign = {
  "a dish of the other branch": foreignDish,
  "a variant of the other branch": product(202, "Maki groß", null, { parentId: foreignDish.id, visibleIn: [] }),
  "a product only in a category outside every menu, not visible here": product(203, "Gutschein", [TEASER], {
    visibleIn: [SUED],
  }),
  "a product only a dynamic section shows, not visible here": product(204, "Aktion", [TEASER], {
    streamIds: [hex(99)],
    visibleIn: [],
  }),
};
const products = [...Object.values(own), ...Object.values(inNoMenu), variant, ...Object.values(foreign)];

type Filter = { type: string; field: string; value: unknown; queries?: Filter[] };
/** The part of Shopware's search that the routes use. */
function search(rows: Record<string, unknown>[], body: Record<string, unknown>) {
  const matches = (row: Record<string, unknown>, { type, field, value, queries }: Filter): boolean => {
    if (type === "not") return !queries!.some((query) => matches(row, query));
    const key = { "categories.id": "categoryIds", "visibilities.salesChannelId": "visibleIn" }[field] ?? field;
    const values = [row[key] ?? []].flat();
    if (type === "contains") return String(row[key]).includes(String(value));
    if (type === "equals") return value === null ? !values.length : values.includes(value);
    if (type === "equalsAny") return (value as unknown[]).some((v) => values.includes(v));
    throw new Error(`unknown filter ${type}`);
  };
  const { ids, filter = [] } = body as { ids?: string[]; filter?: Filter[] };
  const found = rows.filter((row) => !ids || ids.includes(row.id as string));
  return { data: structuredClone(found.filter((row) => filter.every((f) => matches(row, f)))) };
}

const input = {
  name: "Neuer Name",
  description: "",
  onMenu: true,
  price: 10,
  sectionIds: [],
  ingredients: [],
  diet: null,
  properties: [],
  allergens: [],
  additives: [],
  allergensChecked: true,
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
type Request = [method: string, path: (id: string) => string, body: unknown, writes: (id: string) => string[]];
const PURGE = "POST /_cache/purge";
const requests: Record<string, Request> = {
  "switch off": ["PATCH", (id) => `/api/products/${id}`, { onMenu: false }, (id) => [`PATCH /product/${id}`, PURGE]],
  price: ["PATCH", (id) => `/api/products/${id}`, { price: 10 }, (id) => [`PATCH /product/${id}`, PURGE]],
  save: ["PUT", (id) => `/api/dishes/${id}`, input, () => ["POST /_action/sync", PURGE]],
  open: ["GET", (id) => `/api/dishes/${id}`, undefined, () => []],
};
/** Status and what reached Shopware and the storefront. */
async function run(name: string, id: string, branch: string) {
  const [method, path, body] = requests[name]!;
  shopware.writes = [];
  const { status, json } = await call(method, path(id), { body, branch });
  return { status, json, writes: shopware.writes };
}

const config = useRuntimeConfig();
beforeEach(async () => {
  reset();
  await restartServer();
  vi.stubGlobal("useRuntimeConfig", () => ({
    ...config,
    storefrontUrls: "http://storefront",
    cachePurgeSecret: "secret",
  }));
  shopware.answers["/search/product"] = (body) => search(products, body);
  shopware.answers["/search/category"] = (body) => search(categories, body);
  await logIn();
  await pick(NORD);
});

const all = Object.keys(requests);
const cases = (kinds: Record<string, { id: string }>) =>
  Object.entries(kinds).flatMap(([kind, { id }]) => all.map((request) => [request, kind, id] as const));

describe("not of this branch's menu: 404, nothing is written or purged", () => {
  it.each(cases({ ...foreign, "an unknown product": { id: hex(999) } }))("%s: %s", async (request, _kind, id) => {
    const { status, json, writes } = await run(request, id, NORD);
    expect({ status, message: json.statusMessage, writes }).toEqual({
      status: 404,
      message: "Gericht nicht gefunden",
      writes: [],
    });
  });

  it("for a person bound to the branch as well", async () => {
    shopware.bound = [NORD];
    await logIn();
    expect(await run("price", foreignDish.id, NORD)).toMatchObject({ status: 404, writes: [] });
  });
});

describe("of this branch: as before", () => {
  // the editor opens only the dish and saves its variants with it
  const variantCases = ["switch off", "price"].map((request) => [request, "a variant", variant.id] as const);

  it.each([...cases({ ...own, ...inNoMenu }), ...variantCases])("%s: %s", async (request, _kind, id) => {
    const { status, writes } = await run(request, id, NORD);
    expect({ status, writes }).toEqual({ status: 200, writes: requests[request]![3](id) });
  });

  it("the other branch opens and saves its own dish", async () => {
    await pick(SUED);
    for (const request of all) expect((await run(request, foreignDish.id, SUED)).status).toBe(200);
    expect((await run("price", own["a dish"].id, SUED)).status).toBe(404);
  });

  it.each([NORD, SUED])("everything the pages list can be edited (%s)", async (branch) => {
    await pick(branch);
    const menu: MenuSection[] = (await call("GET", "/api/menu", { branch })).json;
    const dishes = menu.flatMap((s) => [...s.dishes, ...s.subsections.flatMap((sub) => sub.dishes)]);
    const { extraCandidates } = (await call("GET", "/api/dishes/options", { branch })).json;
    expect(dishes.map((d) => d.id).sort()).toEqual(
      branch === NORD ? onMenu.map((p) => p.id) : [own["a dish of both branches"].id, foreignDish.id],
    );
    expect(extraCandidates).toHaveLength(2);
    for (const { id } of [...dishes, ...extraCandidates])
      for (const request of all) expect((await run(request, id, branch)).status).toBe(200);
  });
});

describe("remove from the menu, then undo in the open editor", () => {
  type Operation = { action: string; entity: string; payload: Record<string, unknown>[] };
  let stored: ReturnType<typeof product>[];
  beforeEach(() => {
    stored = structuredClone(products);
    shopware.answers["/search/product"] = (body) => search(stored, body);
    // the sections of a save, as Shopware stores them
    shopware.answers["/_action/sync"] = (body) => {
      for (const { action, entity, payload } of body as unknown as Operation[])
        for (const row of payload) {
          const dish = stored.find((p) => p.id === (row.productId ?? row.id));
          if (!dish) continue;
          if (entity === "product_category" && action === "delete")
            dish.categoryIds = dish.categoryIds!.filter((id) => id !== row.categoryId);
          if (entity === "product" && row.categories) {
            const added = (row.categories as { id: string }[]).map((c) => c.id);
            dish.categoryIds = [...new Set([...(dish.categoryIds ?? []), ...added])];
          }
        }
      return {};
    };
  });

  it.each([
    ["a dish of this branch only", "a dish", [PIZZA]],
    ["a dish of both branches", "a dish of both branches", [SUSHI, PIZZA]],
    [
      "a dish that is also in a category outside the menu",
      "a dish that is also in a category outside the menu",
      [TEASER, PIZZA],
    ],
  ] as const)("%s", async (_name, kind, before) => {
    const { id } = own[kind];
    const save = (sectionIds: string[]) =>
      call("PUT", `/api/dishes/${id}`, { branch: NORD, body: { ...input, sectionIds } });
    expect(await save([])).toMatchObject({ status: 200, json: { sectionIds: [] } });
    expect((await call("PATCH", `/api/products/${id}`, { branch: NORD, body: { price: 11 } })).status).toBe(200);
    expect(await save([PIZZA])).toMatchObject({ status: 200, json: { sectionIds: [PIZZA] } });
    expect(stored.find((p) => p.id === id)!.categoryIds!.sort()).toEqual([...before].sort());
  });
});

it("one request asks for the sales channels once", async () => {
  shopware.requests = [];
  await call("PUT", `/api/dishes/${own["a dish"].id}`, { branch: NORD, body: input });
  expect(shopware.requests.filter((r) => r === "POST /search/sales-channel")).toHaveLength(1);
});
