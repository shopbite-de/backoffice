import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearNuxtData, clearNuxtState, nextTick, refreshNuxtData, useAuthState } from "#imports";
import App from "../../app/app.vue";
import type {
  DishDetail,
  DishFormOptions,
  ExtraGroupList,
  MenuSection,
  MenuSectionDetail,
} from "../../shared/types/backoffice";
import { flush, loggedIn, server } from "./server";

/*
 * What the menu pages say when their data cannot be loaded: the error and a way to try again, never that there are no
 * sections or extras groups, or that all allergens are checked.
 */
const MESSAGE = "Die Speisekarte lässt sich gerade nicht laden. Bitte gleich noch einmal versuchen.";
const DISH = "c".repeat(32);
const menu: MenuSection[] = [
  {
    id: "s",
    name: "Pizza",
    subsections: [],
    dishes: [{ id: DISH, number: "1", name: "Margherita", onMenu: true, price: 9, allergensChecked: true }],
  },
];
const sections: MenuSectionDetail[] = [
  {
    id: "s",
    name: "Pizza",
    parentId: null,
    visible: true,
    dishCount: 1,
    children: [],
    seo: { title: "", description: "", path: "", pathIsCustom: false },
  },
];
const dish: DishDetail = {
  id: DISH,
  number: "1",
  name: "Margherita",
  description: "",
  onMenu: true,
  price: 9,
  taxRate: 7,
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
const options: DishFormOptions = {
  sections: [],
  ingredients: [],
  propertyGroups: [],
  extraCandidates: [],
  extraGroups: [],
  tags: [],
};
const extraGroups: ExtraGroupList = {
  groups: [{ id: "g", name: "Beläge", editable: true, productIds: [], products: [], dishCount: 1 }],
  candidates: [],
};
const answers: Record<string, unknown> = {
  "/api/menu": menu,
  "/api/sections": sections,
  [`/api/dishes/${DISH}`]: dish,
  "/api/dishes/options": options,
  "/api/extra-groups": extraGroups,
};

let app: Awaited<ReturnType<typeof mountSuspended<typeof App>>>;
async function settle() {
  await flush();
  await nextTick();
  await flush();
}
const works = (path: string) => (server.data[path] = () => answers[path]);
/** 422 is not repeated by ofetch, so one tap is one request; the page treats every status alike. */
const fails = (path: string, status = 422, body: object = { statusMessage: MESSAGE }) =>
  (server.data[path] = () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
async function open(path: string) {
  app = await mountSuspended(App, { attachTo: document.body, route: path });
  await settle();
}
const main = () => app.get("main").text();
const retry = () => app.findAll("main button").find((b) => b.text() === "Erneut versuchen");

beforeEach(() => {
  clearNuxtState();
  clearNuxtData();
  server.reset();
  useAuthState().value = loggedIn("nord");
  Object.keys(answers).forEach(works);
});
afterEach(() => app.unmount());

/** page, the request that fails, what the page shows with data, and what it must not say without */
const pages: [page: string, request: string, shown: string, never: string[]][] = [
  ["/speisekarte", "/api/menu", "(1)", ["Alle Gerichte haben", "Noch keine", "Gericht suchen"]],
  ["/speisekarte/abschnitte", "/api/sections", "Neuer Abschnitt", ["Noch keine Abschnitte", "Neuer Abschnitt"]],
  [`/speisekarte/${DISH}`, `/api/dishes/${DISH}`, "Nr. 1", ["Speichern"]],
  [`/speisekarte/${DISH}`, "/api/dishes/options", "Nr. 1", ["Speichern"]],
  ["/speisekarte/extras", "/api/extra-groups", "Beläge", ["Noch keine Extras-Gruppen", "Neue Gruppe"]],
];

describe.each(pages)("%s, %s fails", (page, request, shown, never) => {
  it("says so, and a retry brings the page", async () => {
    fails(request);
    await open(page);
    expect(app.get("main [role=alert]").text()).toBe(MESSAGE);
    for (const text of [shown, ...never]) expect(main()).not.toContain(text);

    // still broken
    await retry()!.trigger("click");
    await settle();
    expect(app.get("main [role=alert]").text()).toBe(MESSAGE);
    expect(retry()!.attributes("disabled")).toBeUndefined();

    works(request);
    server.calls = [];
    await retry()!.trigger("click");
    await settle();
    expect(server.calls).toEqual([`GET ${request} for nord`]);
    expect(main()).toContain(shown);
    expect(app.find("main [role=alert]").exists()).toBe(false);
    expect(retry()).toBeUndefined();
  });

  it("keeps what it shows when only a refresh fails", async () => {
    await open(page);
    fails(request);
    server.calls = [];
    await refreshNuxtData();
    await settle();
    expect(server.calls).toContain(`GET ${request} for nord`);
    expect(main()).toContain(shown);
    expect(main()).not.toContain(MESSAGE);
    expect(retry()).toBeUndefined();
  });

  it("leaves the question to the layout when another branch is active", async () => {
    server.branch = "sued";
    await open(page);
    expect(app.get("main [role=alert]").text()).toContain("„Süd“");
    expect(app.findAll("main [role=alert]")).toHaveLength(1);
    expect(retry()).toBeUndefined();
    for (const text of [shown, ...never]) expect(main()).not.toContain(text);
  });
});

it("the 503 of the server, which is asked twice, reaches the person", async () => {
  fails("/api/menu", 503);
  await open("/speisekarte");
  await expect.poll(() => app.find("main [role=alert]").exists()).toBe(true);
  expect(app.get("main [role=alert]").text()).toBe(MESSAGE);
});

it("a menu whose sections have no dishes says nothing about allergens", async () => {
  server.data["/api/menu"] = () => [{ ...menu[0], dishes: [] }];
  await open("/speisekarte");
  expect(main()).toContain("Noch keine Gerichte auf der Karte.");
  expect(main()).not.toContain("Alle Gerichte haben");
});

it("a menu without sections says that it is empty and how to add the first one", async () => {
  server.data["/api/menu"] = () => [];
  await open("/speisekarte");
  expect(main()).toContain("Die Speisekarte ist noch leer.");
  expect(main()).toContain("Legen Sie unter „Abschnitte bearbeiten“ den ersten Abschnitt an");
  expect(app.get('main a[href="/speisekarte/abschnitte"]').text()).toBe("Abschnitte bearbeiten");
  expect(main()).not.toContain("Alle Gerichte haben");
  expect(app.find("main [role=alert]").exists()).toBe(false);
  expect(retry()).toBeUndefined();
});

describe("extras groups", () => {
  const PAGE = "/speisekarte/extras";
  const PATH = "/api/extra-groups";

  it("the create form comes back with the groups after a retry", async () => {
    fails(PATH);
    await open(PAGE);
    expect(app.find("#neu").exists()).toBe(false);
    works(PATH);
    await retry()!.trigger("click");
    await settle();
    expect(main()).toContain("Beläge");
    expect(app.find("#neu").exists()).toBe(true);
  });

  it("without groups the page says so and offers the create form", async () => {
    server.data[PATH] = () => ({ groups: [], candidates: [] });
    await open(PAGE);
    expect(main()).toContain("Noch keine Extras-Gruppen. Legen Sie unten die erste an");
    expect(app.find("#neu").exists()).toBe(true);
    expect(app.find("main [role=alert]").exists()).toBe(false);
  });

  it("a failed load after a change of the branch shows the error, not the previous branch's groups", async () => {
    await open(PAGE);
    expect(main()).toContain("Beläge");
    fails(PATH);
    await app.get("#filiale-sidebar").setValue("sued");
    await settle();
    await settle();
    expect(server.calls).toContain(`GET ${PATH} for sued`);
    expect(app.get("main [role=alert]").text()).toBe(MESSAGE);
    for (const text of ["Beläge", "Noch keine Extras-Gruppen", "Neue Gruppe"]) expect(main()).not.toContain(text);
  });

  it("a failed refresh keeps what was typed", async () => {
    await open(PAGE);
    await app.get("main button[aria-expanded]").trigger("click");
    await app.get("#name-g").setValue("Beläge groß");
    fails(PATH);
    server.calls = [];
    await refreshNuxtData();
    await settle();
    expect(server.calls).toContain(`GET ${PATH} for nord`);
    expect(app.get<HTMLInputElement>("#name-g").element.value).toBe("Beläge groß");
    expect(main()).toContain("Nicht gespeichert");
  });
});
