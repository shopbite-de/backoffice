import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNuxtData, clearNuxtState, nextTick, refreshNuxtData, useAuthState, useRouter } from "#imports";
import App from "../../app/app.vue";
import type { MenuSectionDetail } from "../../shared/types/backoffice";
import { flush, loggedIn, server } from "./server";

/*
 * What is typed in the form of one menu section while something else happens: the table at `useDrafts`.
 * "guard": worked before the page used that table and must stay so.
 */
const PATH = "/api/sections";
type Row = Omit<MenuSectionDetail, "children" | "dishCount">;
const row = (id: string, name: string, parentId: string | null = null): Row => ({
  id,
  name,
  parentId,
  visible: true,
  seo: { title: "", description: "", path: `Speisekarte/${name}/`, pathIsCustom: false },
});

/** what Shopware has stored, in menu order */
let stored: Row[];
const tree = (): MenuSectionDetail[] => {
  const children = (id: string | null): MenuSectionDetail[] =>
    stored.filter((r) => r.parentId === id).map((r) => ({ ...r, dishCount: 0, children: children(r.id) }));
  return children(null);
};
/** Somebody else, or Shopware, changes a section. */
function change(id: string, { seo, ...to }: Partial<Omit<Row, "seo">> & { seo?: Partial<Row["seo"]> }) {
  stored = stored.map((r) => (r.id === id ? { ...r, ...to, seo: { ...r.seo, ...seo } } : r));
}
interface Patch {
  name?: string;
  visible?: boolean;
  move?: "up" | "down";
  parentId?: string | null;
  seo?: { title: string; description: string; path: string };
}
/** Does what the server does with a PATCH: texts are trimmed, an empty path leaves the old one. */
function patch(id: string, { move, name, seo, ...body }: Patch) {
  if (move) {
    const siblings = stored.filter((r) => r.parentId === stored.find((s) => s.id === id)!.parentId);
    const from = siblings.findIndex((r) => r.id === id);
    const other = siblings[from + (move === "up" ? -1 : 1)]!;
    const swap = { [id]: other, [other.id]: siblings[from]! };
    stored = stored.map((r) => swap[r.id] ?? r);
  }
  change(id, {
    ...body,
    ...(name ? { name: name.trim() } : {}),
    seo: seo && {
      title: seo.title.trim(),
      description: seo.description.trim(),
      ...(seo.path.trim() ? { path: seo.path.trim() } : {}),
    },
  });
}

let app: Awaited<ReturnType<typeof mountSuspended<typeof App>>>;
async function settle() {
  await flush();
  await nextTick();
  await flush();
}
const FIELDS = { name: "n", path: "p", title: "t", description: "d" } as const;
type Field = keyof typeof FIELDS;
const field = (id: string, name: Field) => app.get<HTMLInputElement>(`#${FIELDS[name]}-${id}`);
const value = (id: string, name: Field) => field(id, name).element.value;
const type = (id: string, name: Field, text: string) => field(id, name).setValue(text);
const opened = (id: string) => (field(id, "name").element.closest("details") as HTMLDetailsElement).open;
const button = (label: string) => app.findAll("main button").find((b) => b.text() === label)!;
const names = () => app.findAll("main summary").map((s) => /\((.*): Name/.exec(s.text())![1]);
async function tap(label: string) {
  await button(label).trigger("click");
  await settle();
}
const hide = async (id: string) => (await app.get(`#sichtbar-${id}`).trigger("click"), settle());
const place = async (id: string, parent: string) => (await app.get(`#ort-${id}`).setValue(parent), settle());
const writes = () => server.sent.map(({ path, body }) => [path.replace(`${PATH}/`, ""), body]);
const refuse = () =>
  new Response(JSON.stringify({ statusMessage: "Geht nicht" }), {
    status: 422,
    headers: { "content-type": "application/json" },
  });
/** The next answer of this path comes when the returned function is called. */
function late(path: string) {
  let release = () => {};
  server.hold.set(path, new Promise<void>((resolve) => (release = resolve)));
  return async () => {
    release();
    server.hold.delete(path);
    await settle();
  };
}

beforeEach(async () => {
  clearNuxtState();
  clearNuxtData();
  server.reset();
  useAuthState().value = loggedIn("nord");
  stored = [
    row("a", "Pizza"),
    row("b", "Salat"),
    row("c", "Nudeln"),
    row("c1", "Spaghetti", "c"),
    row("c2", "Penne", "c"),
  ];
  server.data[PATH] = () => {
    if (server.calls.at(-1)!.startsWith("POST")) {
      const { name, parentId } = server.sent.at(-1)!.body as { name: string; parentId?: string };
      stored = [...stored, row("neu1", name, parentId ?? null)];
    }
    return tree();
  };
  for (const { id } of stored) {
    server.data[`${PATH}/${id}`] = () => {
      patch(id, server.sent.at(-1)!.body as Patch);
      return tree();
    };
  }
  app = await mountSuspended(App, { attachTo: document.body, route: "/speisekarte/abschnitte" });
  await settle();
});
afterEach(() => app.unmount());

/** Every field of section "a" and one of the sub-section "c1" is edited. */
const typed: Record<Field, string> = {
  name: "Pizza groß",
  path: "Speisekarte/Pizza-gross/",
  title: "Pizza in Musterstadt",
  description: "Aus dem Steinofen",
};
async function edit() {
  for (const name of Object.keys(typed) as Field[]) await type("a", name, typed[name]);
  await type("c1", "description", "Mit Soße");
}
function expectTyped() {
  for (const name of Object.keys(typed) as Field[]) expect(value("a", name)).toBe(typed[name]);
  expect(value("c1", "description")).toBe("Mit Soße");
}

describe("what is typed stays", () => {
  const events: [what: string, happens: () => Promise<unknown>, done: () => void][] = [
    [
      "another section is saved",
      async () => (await type("b", "name", "Salate"), await tap("Speichern Salat")),
      () => expect(names()).toContain("Salate"),
    ],
    ["another section is moved", () => tap("Nudeln nach oben"), () => expect(names()[1]).toBe("Nudeln")],
    ["another section is hidden", () => hide("b"), () => expect(stored[1]!.visible).toBe(false)],
    [
      "another section gets another place",
      () => place("b", "c"),
      () => expect(names()).toEqual(["Pizza", "Nudeln", "Salat", "Spaghetti", "Penne"]),
    ],
    [
      "a section is created",
      async () => (await app.get("#neu").setValue("Mittagstisch"), await tap("Anlegen")),
      () => expect(value("neu1", "name")).toBe("Mittagstisch"),
    ],
    ["the section itself is moved", () => tap("Pizza nach unten"), () => expect(names()[1]).toBe("Pizza")],
    ["the section itself is hidden", () => hide("a"), () => expect(stored[0]!.visible).toBe(false)],
    ["the sections are read again", async () => (await refreshNuxtData(), await settle()), () => {}],
  ];
  it.each(events)("when %s", async (_, happens, done) => {
    await edit();
    await happens();
    done();
    expectTyped();
  });

  it("when the section itself gets another place, and its form stays open", async () => {
    await edit();
    for (const id of ["a", "c1"]) (field(id, "name").element.closest("details") as HTMLDetailsElement).open = true;
    await settle();
    await place("a", "b");
    await place("c1", "");
    expect(stored.find((r) => r.id === "a")!.parentId).toBe("b");
    expect(stored.find((r) => r.id === "c1")!.parentId).toBeNull();
    expectTyped();
    expect([opened("a"), opened("c1"), opened("b")]).toEqual([true, true, false]);
  });

  it("and is what the next save sends, with the newest state of the other fields", async () => {
    await type("a", "description", "Aus dem Steinofen");
    change("a", { seo: { title: "Von woanders" } });
    await tap("Nudeln nach oben");
    await tap("Speichern Pizza");
    expect(server.sent.at(-1)!.body).toEqual({
      name: "Pizza",
      seo: { title: "Von woanders", description: "Aus dem Steinofen", path: "Speisekarte/Pizza/" },
    });
  });
});

describe("after a save the form shows what the server stored", () => {
  // guard
  it("trimmed texts, and the old address for an empty one", async () => {
    await type("a", "name", "Pizza groß ");
    await type("a", "path", "");
    await tap("Speichern Pizza");
    expect(value("a", "name")).toBe("Pizza groß");
    expect(value("a", "path")).toBe("Speisekarte/Pizza/");
  });

  // guard
  it("the address that Shopware made for a new name", async () => {
    server.data[`${PATH}/a`] = () => (change("a", { name: "Pinsa", seo: { path: "Speisekarte/Pinsa/" } }), tree());
    await type("a", "name", "Pinsa");
    await tap("Speichern Pizza");
    expect([value("a", "name"), value("a", "path")]).toEqual(["Pinsa", "Speisekarte/Pinsa/"]);
  });

  it("but what was typed since the tap stays", async () => {
    await type("a", "name", "Pizza groß");
    const answer = late(`${PATH}/a`);
    await tap("Speichern Pizza");
    await type("a", "name", "Pizza groß und klein");
    await type("a", "title", "Neu");
    await answer();
    expect([value("a", "name"), value("a", "title")]).toEqual(["Pizza groß und klein", "Neu"]);
  });
});

describe("a section that was changed elsewhere", () => {
  // guard
  it("shows its new values when nobody edits it", async () => {
    change("b", { name: "Salate", seo: { title: "Frisch" } });
    await tap("Nudeln nach oben");
    expect([value("b", "name"), value("b", "title")]).toEqual(["Salate", "Frisch"]);
  });

  it("keeps the edited field and takes the others", async () => {
    await type("b", "description", "Knackig");
    change("b", { name: "Salate", seo: { title: "Frisch", description: "Von woanders" } });
    await tap("Nudeln nach oben");
    expect([value("b", "name"), value("b", "title"), value("b", "description")]).toEqual([
      "Salate",
      "Frisch",
      "Knackig",
    ]);
  });

  // guard
  it("goes when it was deleted", async () => {
    await type("b", "name", "Salat groß");
    stored = stored.filter((r) => r.id !== "b");
    await tap("Pizza nach unten");
    expect(names()).not.toContain("Salat");
    expect(app.find("#n-b").exists()).toBe(false);
  });
});

describe("a write that fails", () => {
  it.each([
    ["the save of the section", "a", () => tap("Speichern Pizza")],
    ["the save of another one", "b", () => tap("Speichern Salat")],
    ["a move of the section", "a", () => tap("Pizza nach unten")],
  ])("keeps what is typed and takes the newest of the rest: %s", async (_, id, happens) => {
    await edit();
    change("b", { name: "Salate" });
    server.data[`${PATH}/${id}`] = refuse;
    await happens();
    expect(app.get("main [role=alert]").text()).toBe("Geht nicht");
    expectTyped();
    expect(value("b", "name")).toBe("Salate");
  });
});

describe("a write that gets no answer", () => {
  const taps = () => app.findAll("main button[aria-disabled=true]").length;
  /** Taps with a server that stores but never answers, and lets the time until the app gives up pass. */
  async function giveUp(path: string, write: () => Promise<unknown>) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      server.hold.set(path, new Promise(() => {}));
      await write();
      expect(taps()).toBeGreaterThan(0);
      // the read after it is answered
      setTimeout(() => server.hold.delete(path), 29_999);
      await vi.advanceTimersByTimeAsync(30_000);
      await settle();
    } finally {
      server.hold.clear();
      vi.useRealTimers();
    }
    expect(app.find("main [role=alert]").exists()).toBe(true);
    expect(taps()).toBe(0);
  }

  it("a save gives the buttons back and keeps what is typed", async () => {
    await edit();
    await giveUp(`${PATH}/a`, () => tap("Speichern Pizza"));
    expectTyped();
    await tap("Salat nach oben");
    expect(names()[0]).toBe("Salat");
    expectTyped();
  });

  it("a move that was stored all the same shows the new order, so the next tap does not move twice", async () => {
    await edit();
    await giveUp(`${PATH}/a`, () => tap("Pizza nach unten"));
    expect(names().slice(0, 2)).toEqual(["Salat", "Pizza"]);
    expectTyped();
  });

  it("a section that was created all the same is shown, and its typed name stays", async () => {
    await edit();
    await app.get("#neu").setValue("Mittagstisch");
    await giveUp(PATH, () => tap("Anlegen"));
    expect(names()).toContain("Mittagstisch");
    expect(app.get<HTMLInputElement>("#neu").element.value).toBe("Mittagstisch");
    expectTyped();
  });
});

it("one write at a time, so that no late answer brings an old tree, and the focus stays on the arrow", async () => {
  await type("b", "name", "Salat groß");
  const answer = late(`${PATH}/c`);
  (button("Nudeln nach oben").element as HTMLElement).focus();
  await tap("Nudeln nach oben");
  await tap("Speichern Salat");
  await tap("Pizza nach unten");
  await hide("b");
  await app.get("#neu").setValue("Mittagstisch");
  await tap("Anlegen");
  expect(app.get("#ort-b").attributes("disabled")).toBeDefined();
  expect(writes()).toEqual([["c", { move: "up" }]]);
  expect(document.activeElement!.textContent).toBe("Nudeln nach oben");
  await answer();
  expect(app.get<HTMLInputElement>("#neu").element.value).toBe("Mittagstisch");
  await tap("Speichern Salat");
  expect(names()).toEqual(["Pizza", "Nudeln", "Spaghetti", "Penne", "Salat groß"]);
});

it("an answer that comes after the page was left and opened again does not bring its old tree", async () => {
  const go = async (path: string) => {
    await useRouter().push(path);
    await settle();
    await settle();
  };
  server.data["/api/extra-groups"] = () => ({ groups: [], candidates: [] });
  const answer = late(`${PATH}/a`);
  await tap("Pizza nach unten");
  await go("/speisekarte/extras");
  change("b", { name: "Salate" });
  await go("/speisekarte/abschnitte");
  expect(names()).toContain("Salate");
  await answer();
  expect(names()).toContain("Salate");
});

// guard
it("another branch shows its own sections only", async () => {
  await type("a", "name", "Pizza groß");
  await app.get("#filiale-sidebar").setValue("sued");
  await settle();
  await settle();
  expect(value("a", "name")).toBe("Pizza");
});
