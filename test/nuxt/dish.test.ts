import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNuxtData, clearNuxtState, nextTick, useAuthState, useRouter } from "#imports";
import App from "../../app/app.vue";
import type { DishDetail, DishFormOptions, DishInput } from "../../shared/types/backoffice";
import { flush, loggedIn, server } from "./server";

/*
 * Saving a dish: the table at `save` in pages/speisekarte/[id].vue. A browser takes the focus from a disabled control,
 * jsdom does not, so that is asked as well. "guard": worked before the table was written.
 */
const ID = "c".repeat(32);
const PATH = `/api/dishes/${ID}`;
const SAVED = "Gespeichert";
const UNSAVED = "Ungespeicherte Änderungen";
const options: DishFormOptions = {
  sections: [],
  ingredients: [],
  propertyGroups: [],
  extraCandidates: [],
  extraGroups: [],
  tags: [],
};
let stored: DishDetail;
/** What the server does with a save: new lists of extras get an id. */
const store = () => {
  const { extras, ...input } = server.sent.at(-1)!.body as DishInput;
  return (stored = { ...stored, ...input, extras: extras.map((e, i) => ({ ...e, id: e.id ?? `id-${i}` })) });
};
const refuse = () =>
  new Response(JSON.stringify({ statusMessage: "Geht nicht" }), {
    status: 422,
    headers: { "content-type": "application/json" },
  });
const lost = () => new TypeError("Failed to fetch");
const saves = (answer: () => unknown) =>
  (server.data[PATH] = () => (server.calls.at(-1)!.startsWith("GET") ? stored : answer()));

let app: Awaited<ReturnType<typeof mountSuspended<typeof App>>>;
async function settle() {
  await flush();
  await nextTick();
  await flush();
}
const go = async (path: string) => (await useRouter().push(path), await settle(), await settle());
const input = (id: string) => app.get<HTMLInputElement>(`[id="${id}"]`);
const type = (id: string, text: string) => input(id).setValue(text);
const named = (label: string) => app.findAll("main button").find((b) => b.text() === label)!;
const save = () => app.get<HTMLElement>("main form [type=submit]").element;
const isUnavailable = () => save().getAttribute("aria-disabled") === "true";
const bar = () => save().parentElement!.textContent;
const sent = () => server.sent.map(({ body }) => body as DishInput);
const focused = () => {
  expect(document.activeElement!.matches(":disabled")).toBe(false);
  return document.activeElement as HTMLElement;
};
/** Enter on the button, or in a field: a browser presses the button then, unless that is disabled. */
async function enter(used: HTMLElement) {
  used.focus();
  save().click();
  await settle();
}
/** The next answer comes when the returned function is called. */
function late() {
  let release = () => {};
  server.hold.set(PATH, new Promise<void>((resolve) => (release = resolve)));
  return async () => {
    release();
    server.hold.delete(PATH);
    await settle();
    await settle();
  };
}

beforeEach(async () => {
  clearNuxtState();
  clearNuxtData();
  server.reset();
  useAuthState().value = loggedIn("nord");
  stored = {
    id: ID,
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
  server.data["/api/dishes/options"] = () => options;
  saves(store);
  app = await mountSuspended(App, { attachTo: document.body, route: `/speisekarte/${ID}` });
  await settle();
});
afterEach(() => app.unmount());

describe.each(["button", "field"])("Enter on the %s", (place) => {
  const used = () => (place === "button" ? save() : input("name").element);

  it.each<[string, () => unknown, string, boolean]>([
    ["stored", () => store(), SAVED, false],
    ["refused", refuse, "Geht nicht", true],
    ["the answer is lost", lost, "Das hat nicht geklappt", true],
  ])("%s: the focus stays and a second Enter sends nothing", async (_, answer, text, isUnsaved) => {
    saves(answer);
    await type("name", "Margherita groß");
    const release = late();
    const control = used();
    await enter(control);
    expect(focused()).toBe(control);
    expect(isUnavailable()).toBe(true);
    await enter(control);
    expect(sent()).toHaveLength(1);
    await release();
    expect(focused()).toBe(control);
    expect(isUnavailable()).toBe(false);
    expect(bar()).toContain(text);
    expect(bar()!.includes(UNSAVED)).toBe(isUnsaved);
    expect(input("name").element.value).toBe("Margherita groß");
  });
});

it("no answer in 30 s: the button can be used again", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    void late();
    await enter(save());
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
  } finally {
    vi.useRealTimers();
  }
  server.hold.clear();
  expect(bar()).toContain("Das hat nicht geklappt");
  expect(focused()).toBe(save());
  await enter(save());
  expect(sent()).toHaveLength(2);
  expect(bar()).toContain(SAVED);
});

it("what is typed while the save is on its way stays unsaved, and the next save sends it", async () => {
  await type("name", "Margherita groß");
  const release = late();
  await enter(save());
  await type("name", "Margherita riesig");
  await type("preis", "10,50");
  await release();
  expect([input("name").element.value, input("preis").element.value]).toEqual(["Margherita riesig", "10,50"]);
  expect(bar()).toContain(UNSAVED);
  await enter(save());
  expect(sent()[1]).toMatchObject({ name: "Margherita riesig", price: 10.5 });
  expect(bar()).not.toContain(UNSAVED);
});

describe("a field for a comma list", () => {
  const fields: [string, string, (body: DishInput) => string[]][] = [
    ["Zutaten", "zutaten", (body) => body.ingredients],
    ["Werte", "eigw-0", (body) => body.properties[0]!.options],
    ["Stichwörter", "tags", (body) => body.tags],
    ["Andere Schreibweisen", "suchwoerter", (body) => body.searchKeywords],
  ];
  beforeEach(async () => {
    // a field in a closed fold cannot have the focus
    await app
      .findAll("main button")
      .find((b) => b.text().startsWith("Weitere Einstellungen"))!
      .trigger("click");
    await named("Eigenschaft").trigger("click");
    await type("eig-0", "Küche");
  });

  it.each(fields)("%s: what is typed while the save is on its way stays unsaved", async (_, id, listOf) => {
    await type(id, "Tomate");
    await input(id).trigger("change");
    const release = late();
    await enter(input(id).element);
    await type(id, "Tomate, Käse");
    await release();
    expect(input(id).element.value).toBe("Tomate, Käse");
    expect(bar()).toContain(UNSAVED);
    await enter(input(id).element);
    expect(sent().map(listOf)).toEqual([["Tomate"], ["Tomate", "Käse"]]);
    expect(bar()).not.toContain(UNSAVED);
  });

  describe("the answer has another order or spelling", () => {
    const text = () => input("zutaten").element.value;
    /** Saves `first` with Enter in the field, where `then` is typed before the answer. */
    async function answered(first: string, then: string, ingredients: string[]) {
      saves(() => (store(), (stored = { ...stored, ingredients })));
      await type("zutaten", first);
      await input("zutaten").trigger("change");
      const release = late();
      await enter(input("zutaten").element);
      await type("zutaten", then);
      await release();
    }

    it.each([
      ["a comma at the end", "Tomate, Käse", "Tomate, Käse, ", ["Käse", "Tomate"]],
      ["a comma in the middle", "Tomate, Käse", "Tomate, , Käse", ["Käse", "Tomate"]],
      ["a space in the middle", "Tomate, Käse", "Tomate , Käse", ["Käse", "Tomate"]],
      ["a space at the end", "Tomate, Käse", "Tomate, Käse ", ["Käse", "Tomate"]],
      ["another case", "käse", "käse, ", ["Käse"]],
      ["one entry twice", "Käse, käse", "Käse, käse, ", ["Käse"]],
    ])("%s: stays as typed and is no change, until the field is left", async (_, first, then, ingredients) => {
      await answered(first, then, ingredients);
      expect(text()).toBe(then);
      expect(bar()).not.toContain(UNSAVED);
      await type("zutaten", `${then} `);
      expect(text()).toBe(`${then} `);
      expect(bar()).not.toContain(UNSAVED);
      save().focus();
      await settle();
      expect(text()).toBe(ingredients.join(", "));
      expect(bar()).not.toContain(UNSAVED);
    });

    it("the next entry is one of its own, and the next save sends all", async () => {
      await answered("Tomate, Käse", "Tomate, , Käse", ["Käse", "Tomate"]);
      await type("zutaten", "Tomate, Basilikum, Käse");
      expect(bar()).toContain(UNSAVED);
      saves(store);
      await enter(input("zutaten").element);
      expect(sent()[1]!.ingredients).toEqual(["Tomate", "Basilikum", "Käse"]);
      expect(bar()).not.toContain(UNSAVED);
    });

    // guard
    it("without the focus the field shows at once what was stored", async () => {
      saves(() => (store(), (stored = { ...stored, ingredients: ["Käse", "Tomate"] })));
      await type("zutaten", "Tomate, käse");
      await enter(save());
      expect(text()).toBe("Käse, Tomate");
      expect(bar()).not.toContain(UNSAVED);
    });
  });

  it("is left alone while somebody types, and tidied when it is left", async () => {
    const field = input("zutaten");
    field.element.focus();
    for (const text of ["Tomate ", "Tomate ,", "Tomate ,  ", "Tomate ,  K", "Tomate ,  K,, "]) {
      await type("zutaten", text);
      expect(field.element.value).toBe(text);
      expect(bar()).toContain(UNSAVED);
    }
    save().focus();
    await settle();
    expect(field.element.value).toBe("Tomate, K");
  });
});

it("a new list of extras keeps its id when something was typed meanwhile, whatever the order of the answer", async () => {
  saves(() => (store(), (stored = { ...stored, extras: [...stored.extras].reverse() })));
  for (const [i, name] of ["Beilagen", "Soßen"].entries()) {
    await named("Liste nur für dieses Gericht").trigger("click");
    await type(`extra-${i}`, name);
  }
  const release = late();
  await enter(input("extra-1").element);
  await type("extra-1", "Soßen und Dips");
  const typing = input("extra-1").element;
  await release();
  expect(focused()).toBe(typing);
  await enter(save());
  expect(sent()[1]!.extras.map(({ id, name }) => [id, name])).toEqual([
    ["id-0", "Beilagen"],
    ["id-1", "Soßen und Dips"],
  ]);
});

// guard
it("without anything typed meanwhile the form shows what was stored", async () => {
  saves(() => (store(), (stored = { ...stored, name: "Margherita" })));
  await type("name", " Margherita ");
  await type("preis", "9");
  await enter(save());
  expect([input("name").element.value, input("preis").element.value]).toEqual(["Margherita", "9,00"]);
  expect(bar()).not.toContain(UNSAVED);
});

describe("Enter in a field that the answer brings anew", () => {
  it("the name of a new list of extras: the focus is in it again", async () => {
    await named("Liste nur für dieses Gericht").trigger("click");
    await enter(input("extra-0").element);
    expect(stored.extras[0]!.id).toBe("id-0");
    expect(focused()).toBe(input("extra-0").element);
  });

  it("an empty choice of a variant, which is not stored: the focus is on the button", async () => {
    await named("Variante").trigger("click");
    await enter(input("opt-0-0").element);
    expect(app.find("#opt-0-0").exists()).toBe(false);
    expect(focused()).toBe(save());
  });
});

describe("leaving the page with something unsaved", () => {
  const dialog = () => document.querySelector("[role=alertdialog]");
  /** Asks for another page and answers the question. */
  async function leave(answer: string) {
    await go("/speisekarte/extras");
    if (answer === "Esc") dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    else [...dialog()!.querySelectorAll("button")].find((b) => b.textContent.trim() === answer)!.click();
    await settle();
    await settle();
    expect(dialog()).toBeNull();
  }
  const page = () => useRouter().currentRoute.value.path;
  beforeEach(() => {
    server.data["/api/extra-groups"] = () => ({ groups: [], candidates: [] });
  });

  // guard
  it("saves and goes", async () => {
    await type("name", "Margherita groß");
    await leave("Speichern");
    expect(sent()).toHaveLength(1);
    await expect.poll(page).toBe("/speisekarte/extras");
  });

  it.each([
    ["with nothing typed since: goes when it is stored, without a second save", "Margherita groß", 1],
    ["with something typed since: saves that too, and goes", "Margherita riesig", 2],
  ])("while a save runs, %s", async (_, name, count) => {
    await type("name", "Margherita groß");
    const release = late();
    await enter(save());
    await type("name", name);
    await leave("Speichern");
    expect(sent()).toHaveLength(1);
    expect(page()).toBe(`/speisekarte/${ID}`);
    await release();
    await settle();
    expect(sent()).toHaveLength(count);
    expect(stored.name).toBe(name);
    await expect.poll(page).toBe("/speisekarte/extras");
  });

  describe.each<[string, () => unknown]>([
    ["stored", () => store()],
    ["lost", lost],
    ["refused", refuse],
  ])('while an earlier "Speichern" waits for a save that is then %s, the latest answer counts:', (_, answer) => {
    it.each([
      ["Nicht speichern", "/speisekarte/extras"],
      ["Weiter bearbeiten", `/speisekarte/${ID}`],
      ["Esc", `/speisekarte/${ID}`],
    ])("%s", async (latest, path) => {
      saves(answer);
      await type("name", "Margherita groß");
      const release = late();
      await enter(save());
      await type("name", "Margherita verworfen");
      await leave("Speichern");
      await leave(latest);
      await release();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await settle();
      expect(sent().map(({ name }) => name)).toEqual(["Margherita groß"]);
      await expect.poll(page).toBe(path);
      if (latest !== "Nicht speichern") expect(input("name").element.value).toBe("Margherita verworfen");
    });
  });

  it('while an earlier "Speichern" waits, a second one saves once and goes', async () => {
    await type("name", "Margherita groß");
    const release = late();
    await enter(save());
    await type("name", "Margherita riesig");
    await leave("Speichern");
    await leave("Speichern");
    await release();
    await expect.poll(page).toBe("/speisekarte/extras");
    expect(sent().map(({ name }) => name)).toEqual(["Margherita groß", "Margherita riesig"]);
  });

  // guard
  it("stays when the save is refused", async () => {
    saves(refuse);
    await type("name", "Margherita groß");
    await leave("Speichern");
    expect(page()).toBe(`/speisekarte/${ID}`);
    expect(bar()).toContain("Geht nicht");
  });

  it("an answer after the page was left and opened again does not replace what is typed there", async () => {
    await type("name", "Margherita groß");
    const release = late();
    await enter(save());
    const hold = server.hold.get(PATH)!;
    await leave("Nicht speichern");
    await expect.poll(page).toBe("/speisekarte/extras");
    server.hold.delete(PATH);
    await go(`/speisekarte/${ID}`);
    await type("name", "Calzone");
    server.hold.set(PATH, hold);
    await release();
    expect(input("name").element.value).toBe("Calzone");
  });
});
