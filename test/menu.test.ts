import { FetchError } from "ofetch";
import { beforeEach, describe, expect, it } from "vitest";
import { call, logIn, NORD, reset, restartServer, shopware } from "./browser";

/* The menu of a new restaurant, whose menu category has no sections yet, through the real middleware and handlers. */
const MENU = `menu-${NORD}`;
const category = (id: string, name: string, parentId: string, afterCategoryId: string | null = null) => ({
  id,
  parentId,
  afterCategoryId,
  active: true,
  translated: { name, metaTitle: null, metaDescription: null },
});
const product = (id: string, name: string, categoryIds: string[]) => ({
  id,
  productNumber: id,
  active: true,
  categoryIds,
  price: [{ currencyId: "c", gross: 9 }],
  customFields: null,
  translated: { name },
});
const listed = (id: string, name: string) => ({
  id,
  number: id,
  name,
  onMenu: true,
  price: 9,
  allergensChecked: false,
});

type Body = { filter?: { type: string; value: unknown }[] };
let categories: ReturnType<typeof category>[];
/** What Shopware was asked about products. */
let searches: Body[];

beforeEach(async () => {
  reset();
  await restartServer();
  categories = [];
  searches = [];
  shopware.answers["/search/category"] = () => ({ data: categories });
  // as Shopware does it: equalsAny needs a value
  shopware.answers["/search/product"] = (body: Body) => {
    searches.push(body);
    if (body.filter?.some((f) => f.type === "equalsAny" && !(f.value as unknown[]).length))
      throw Object.assign(new FetchError("Shopware 400"), { statusCode: 400, status: 400, data: {} });
    return { data: [product("1", "Margherita", ["pizza"]), product("2", "Verdura", ["vegan"])] };
  };
  await logIn();
});

describe("a menu category without sections", () => {
  it("GET /api/menu: an empty list, without a search for dishes", async () => {
    const { status, json } = await call("GET", "/api/menu", { branch: NORD });
    expect({ status, json }).toEqual({ status: 200, json: [] });
    expect(searches).toEqual([]);
  });

  it("GET /api/sections: an empty list", async () => {
    const { status, json } = await call("GET", "/api/sections", { branch: NORD });
    expect({ status, json }).toEqual({ status: 200, json: [] });
  });

  it("GET /api/dishes/options: no sections to choose", async () => {
    const { status, json } = await call("GET", "/api/dishes/options", { branch: NORD });
    expect({ status, sections: json.sections }).toEqual({ status: 200, sections: [] });
  });
});

it("a menu with sections: one search for the dishes of all levels", async () => {
  categories = [
    category("pasta", "Pasta", MENU, "pizza"),
    category("pizza", "Pizza", MENU),
    category("vegan", "Vegan", "pizza"),
  ];
  const { status, json } = await call("GET", "/api/menu", { branch: NORD });
  expect(status).toBe(200);
  expect(json).toEqual([
    {
      id: "pizza",
      name: "Pizza",
      dishes: [listed("1", "Margherita")],
      subsections: [{ id: "vegan", name: "Vegan", dishes: [listed("2", "Verdura")] }],
    },
    { id: "pasta", name: "Pasta", dishes: [], subsections: [] },
  ]);
  expect(searches.map((s) => s.filter)).toEqual([
    [
      { type: "equals", field: "parentId", value: null },
      { type: "equalsAny", field: "categories.id", value: ["pasta", "pizza", "vegan"] },
    ],
  ]);
});
