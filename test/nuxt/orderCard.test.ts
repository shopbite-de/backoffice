import { mountSuspended } from "@nuxt/test-utils/runtime";
import { beforeEach, describe, expect, it } from "vitest";
import { clearNuxtData, clearNuxtState, useAuthState } from "#imports";
import App from "../../app/app.vue";
import OrderCard from "../../app/components/OrderCard.vue";
import OrderDoneCard from "../../app/components/OrderDoneCard.vue";
import SectionItem from "../../app/components/SectionItem.vue";
import type {
  DishDetail,
  DishFormOptions,
  MenuSectionDetail,
  OrderStatus,
  OrderSummary,
} from "../../shared/types/backoffice";
import { flush, loggedIn, server } from "./server";

/* The guest's message on the card of an order, and names of buttons that end in a hidden number or name. */
const order = (status: OrderStatus, comment: string | null = null): OrderSummary => ({
  id: "o",
  number: "10007",
  channel: "Nord",
  createdAt: "2027-01-01T10:00:00.000Z",
  status,
  total: 10,
  mode: "abholung",
  customer: "Erika Muster",
  address: null,
  phone: null,
  wishedTime: "18:30",
  comment,
  payment: null,
  lines: [],
  printRequestedAt: null,
  printedAt: null,
  preorder: null,
  leftFrom: null,
  receipt: null,
  quiet: false,
});
const show = (status: OrderStatus, comment?: string) =>
  mountSuspended(OrderCard, {
    props: { order: order(status, comment), now: 0, multiChannel: false, printing: false, saveState: null },
  });
type Mounted = { element: Element };
const names = ({ element }: Mounted) =>
  [...element.querySelectorAll("button")].map((b) => b.textContent!.replace(/\s+/g, " ").trim());

beforeEach(() => {
  clearNuxtState();
  clearNuxtData();
  server.reset();
  useAuthState().value = loggedIn("nord");
});

describe("the guest's message", () => {
  const message = (card: Mounted) =>
    [...card.element.querySelectorAll("p")].find((p) => p.textContent!.includes("Hinweis des Gasts:"))!;

  it("keeps its line breaks, and a long word wraps", async () => {
    const p = message(await show("neu", "Bitte klingeln\n2. Stock\nDanke"));
    // jsdom has no layout: the text has the breaks, the classes show and wrap them
    expect(p.textContent).toBe("Hinweis des Gasts: Bitte klingeln\n2. Stock\nDanke");
    expect([...p.classList]).toEqual(expect.arrayContaining(["whitespace-pre-line", "wrap-anywhere"]));
  });
});

describe("a space stands before the hidden end of a button's name", () => {
  it("on the card of an order", async () => {
    expect(names(await show("in_arbeit"))).toEqual(["Fertig 10007", "Jetzt drucken 10007", "Stornieren 10007"]);
  });

  it("on the card of an order that is done", async () => {
    const card = await mountSuspended(OrderDoneCard, {
      props: { order: order("fertig"), now: 0, printing: false, saveState: null },
    });
    expect(names(card)).toEqual(["Nochmal drucken 10007"]);
  });

  it("at a section of the menu", async () => {
    const section: MenuSectionDetail = {
      id: "s",
      name: "Pizza",
      parentId: null,
      visible: true,
      dishCount: 0,
      children: [],
      seo: { title: "", description: "", path: "", pathIsCustom: false },
    };
    const item = await mountSuspended(SectionItem, {
      props: {
        section,
        draft: { name: "Pizza", title: "", description: "", path: "" },
        first: true,
        last: true,
        parents: [],
        status: null,
      },
    });
    expect(names(item)).toContain("Speichern Pizza");
  });

  it("at a list of extras of a dish", async () => {
    const id = "c".repeat(32);
    const dish: DishDetail = {
      id,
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
      extras: [{ id: "e", name: "Beilagen", productIds: [] }],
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
    server.data[`/api/dishes/${id}`] = () => dish;
    server.data["/api/dishes/options"] = () => options;
    const app = await mountSuspended(App, { route: `/speisekarte/${id}` });
    await flush();
    expect(names(app)).toContain("Liste entfernen Beilagen");
    app.unmount();
  });
});
