import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNuxtData, clearNuxtState, nextTick, refreshNuxtData, useAuthState, useRouter } from "#imports";
import App from "../../app/app.vue";
import type { ExtraGroup, ExtraProduct } from "../../shared/types/backoffice";
import { flush, loggedIn, server } from "./server";

/*
 * What is typed in one extras group while something else happens: the table at `useDrafts`.
 * "guard": worked before the table was written and must stay so.
 */
const PATH = "/api/extra-groups";
const candidates: ExtraProduct[] = ["Oliven", "Käse", "Mais"].map((name) => ({ id: name, number: name, name }));
const group = (id: string, name: string, productIds: string[] = [], change: Partial<ExtraGroup> = {}): ExtraGroup => ({
  id,
  name,
  editable: true,
  productIds,
  products: candidates.filter((c) => productIds.includes(c.id)),
  dishCount: 0,
  ...change,
});

/** what Shopware has stored, by branch */
let stored: Record<string, ExtraGroup[]>;
/** Somebody else, or Shopware, changes a group. */
const change = (id: string, to: Partial<ExtraGroup>) =>
  (stored.nord = stored.nord!.map((g) => (g.id === id ? { ...g, ...to } : g)));
const drop = (id: string) => (stored.nord = stored.nord!.filter((g) => g.id !== id));
const refuse = () =>
  new Response(JSON.stringify({ statusMessage: "Geht nicht" }), {
    status: 422,
    headers: { "content-type": "application/json" },
  });

let app: Awaited<ReturnType<typeof mountSuspended<typeof App>>>;
async function settle() {
  await flush();
  await nextTick();
  await flush();
}
const card = (id: string) => app.findAll("main [data-slot=card]").find((c) => c.find(`#name-${id}`).exists());
const name = (id: string) => app.get<HTMLInputElement>(`#name-${id}`).element.value;
const ticks = (id: string) =>
  candidates
    .filter((c) => app.get(`[id="g-${id}-${c.id}"]`).attributes("aria-checked") === "true")
    .map((c) => c.name)
    .join(", ");
const unsaved = (id: string) => card(id)!.text().includes("Nicht gespeichert");
const type = (id: string, text: string) => app.get(`#name-${id}`).setValue(text);
const tick = (id: string, product: string) => app.get(`[id="g-${id}-${product}"]`).trigger("click");
const button = (id: string, label: string) =>
  card(id)!
    .findAll("button")
    .find((b) => b.text() === label)!;
async function tap(id: string, label: string) {
  await button(id, label).trigger("click");
  await settle();
}
async function create(text: string) {
  await app.get("#neu").setValue(text);
  await app
    .findAll("main button")
    .find((b) => b.text() === "Anlegen")!
    .trigger("click");
  await settle();
}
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
  stored = {
    nord: [group("a", "Pizza Extras", ["Oliven"]), group("b", "Salat Extras", ["Käse"]), group("c", "Leer")],
    sued: [group("b", "Süd Extras", ["Mais"])],
  };
  server.data[PATH] = (branch) => {
    if (server.calls.at(-1)!.startsWith("GET")) return { groups: stored[branch], candidates };
    stored.nord = [...stored.nord!, group("neu1", (server.sent.at(-1)!.body as { name: string }).name)];
    return { id: "neu1", groups: stored.nord };
  };
  for (const id of ["a", "b", "c"]) {
    server.data[`${PATH}/${id}`] = () => {
      if (server.calls.at(-1)!.startsWith("DELETE")) return drop(id);
      const body = server.sent.at(-1)!.body as { name: string; productIds: string[] };
      return change(id, { name: body.name.trim(), productIds: body.productIds });
    };
  }
  app = await mountSuspended(App, { attachTo: document.body, route: "/speisekarte/extras" });
  await settle();
  for (const toggle of app.findAll("main button[aria-expanded]")) await toggle.trigger("click");
});
afterEach(() => app.unmount());

describe("what is typed in another group stays", () => {
  /** name and ticks of "b" are changed, then something happens to another group */
  async function editB() {
    await type("b", "Salat groß");
    await tick("b", "Mais");
  }
  function expectB() {
    expect(name("b")).toBe("Salat groß");
    expect(ticks("b")).toBe("Käse, Mais");
    expect(unsaved("b")).toBe(true);
  }

  it("after a save", async () => {
    await editB();
    await type("a", "Pizza groß ");
    await tick("a", "Käse");
    await tap("a", "Speichern");
    expectB();
    // the saved one shows what was stored
    expect(name("a")).toBe("Pizza groß");
    expect(ticks("a")).toBe("Oliven, Käse");
    expect(unsaved("a")).toBe(false);
  });

  it("after a group is created", async () => {
    await editB();
    await create("Nudel Extras");
    expectB();
    expect(name("neu1")).toBe("Nudel Extras");
    expect(unsaved("neu1")).toBe(false);
  });

  it("after a group is deleted", async () => {
    await editB();
    await tap("c", "Gruppe löschen");
    expectB();
    expect(card("c")).toBeUndefined();
  });

  it("after the list is read again", async () => {
    await editB();
    await refreshNuxtData();
    await settle();
    expectB();
  });

  // guard
  it("after a save that fails", async () => {
    await editB();
    await type("a", "Pizza groß");
    server.data[`${PATH}/a`] = refuse;
    await tap("a", "Speichern");
    expectB();
    expect(name("a")).toBe("Pizza groß");
    expect(unsaved("a")).toBe(true);
    expect(card("a")!.text()).toContain("Geht nicht");
  });

  it("and is saved with what was typed", async () => {
    await editB();
    await type("a", "Pizza groß");
    await tap("a", "Speichern");
    await tap("b", "Speichern");
    expect(server.sent.at(-1)).toEqual({
      path: `${PATH}/b`,
      body: { name: "Salat groß", productIds: ["Käse", "Mais"] },
    });
    expect(unsaved("b")).toBe(false);
  });
});

describe("what is typed while the save of the same group is on its way stays", () => {
  it.each([
    ["more letters", "Pizza groß", "Pizza groß und klein"],
    ["a space to go on after", "Pizza", "Pizza "],
    ["the old name again", "Pizza groß", "Pizza Extras"],
  ])("%s", async (_, sent, typed) => {
    await type("a", sent);
    const answer = late(`${PATH}/a`);
    await tap("a", "Speichern");
    await type("a", typed);
    await answer();
    expect(name("a")).toBe(typed);
    expect(unsaved("a")).toBe(typed.trim() !== sent);
    expect(ticks("a")).toBe("Oliven");
  });

  it("a tick", async () => {
    await tick("a", "Käse");
    const answer = late(`${PATH}/a`);
    await tap("a", "Speichern");
    await tick("a", "Mais");
    await answer();
    expect(ticks("a")).toBe("Oliven, Käse, Mais");
    expect(unsaved("a")).toBe(true);
    await tap("a", "Speichern");
    expect(server.sent.at(-1)!.body).toEqual({ name: "Pizza Extras", productIds: ["Oliven", "Käse", "Mais"] });
    expect(unsaved("a")).toBe(false);
  });

  // guard
  it("also when the save fails", async () => {
    await type("a", "Pizza groß");
    server.data[`${PATH}/a`] = refuse;
    const answer = late(`${PATH}/a`);
    await tap("a", "Speichern");
    await type("a", "Pizza riesig");
    await answer();
    expect(name("a")).toBe("Pizza riesig");
    expect(unsaved("a")).toBe(true);
  });

  it("one write at a time, so that no late answer brings an old list", async () => {
    await type("a", "Pizza groß");
    await type("b", "Salat groß");
    const answer = late(`${PATH}/a`);
    await tap("a", "Speichern");
    for (const other of [button("b", "Speichern"), button("c", "Gruppe löschen")])
      expect(other.attributes("aria-disabled")).toBe("true");
    await tap("b", "Speichern");
    await tap("c", "Gruppe löschen");
    expect(server.sent).toHaveLength(1);
    await answer();
    expect(button("b", "Speichern").attributes("aria-disabled")).toBe("false");
    expect(name("b")).toBe("Salat groß");
  });
});

describe("a group that was changed elsewhere", () => {
  const saveA = async () => {
    await type("a", "Pizza groß");
    await tap("a", "Speichern");
  };

  // guard
  it("shows the newest state when nobody edits it", async () => {
    change("b", { name: "Salat neu", productIds: ["Mais"] });
    await saveA();
    expect(name("b")).toBe("Salat neu");
    expect(ticks("b")).toBe("Mais");
    expect(unsaved("b")).toBe(false);
  });

  it("keeps the edited field and takes the other one, so that a save does not undo it", async () => {
    await type("b", "Salat groß");
    change("b", { name: "Salat neu", productIds: ["Mais"] });
    await saveA();
    expect(name("b")).toBe("Salat groß");
    expect(ticks("b")).toBe("Mais");
    expect(unsaved("b")).toBe(true);
  });

  // guard
  it("takes the new name when only a space was typed", async () => {
    await type("b", "Salat Extras ");
    change("b", { name: "Salat neu" });
    await saveA();
    expect(name("b")).toBe("Salat neu");
    expect(unsaved("b")).toBe(false);
  });

  // guard
  it("goes when it was deleted, and one with rules of its own by now drops what was typed", async () => {
    await type("b", "Salat groß");
    await type("c", "Voll");
    drop("b");
    change("c", { editable: false });
    await saveA();
    expect(card("b")).toBeUndefined();
    expect(app.get("main").text()).not.toContain("Salat");
    expect(app.get("main").text()).toContain("Leer");
    expect(app.get("main").text()).not.toContain("Voll");
  });
});

// guard
it("another branch shows its own groups only, also one with the same id, and so does the way back", async () => {
  const choose = async (branch: string) => {
    await app.get("#filiale-sidebar").setValue(branch);
    await settle();
    await settle();
    await app.get("main button[aria-expanded]").trigger("click");
  };
  await type("a", "Pizza groß");
  await type("b", "Salat groß");
  await choose("sued");
  expect(name("b")).toBe("Süd Extras");
  expect(ticks("b")).toBe("Mais");
  expect(unsaved("b")).toBe(false);
  expect(card("a")).toBeUndefined();
  await choose("nord");
  expect(name("a")).toBe("Pizza Extras");
  expect(unsaved("a")).toBe(false);
});

describe("a write that gets no answer", () => {
  /** Taps with a server that never answers, and lets the time until the app gives up pass. */
  async function giveUp(path: string, write: () => Promise<void>) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      server.hold.set(path, new Promise(() => {}));
      await write();
      expect(createButton().attributes("aria-disabled")).toBe("true");
      server.data[PATH] = () => ({ groups: stored.nord, candidates });
      const reads = () => server.calls.filter((c) => c.startsWith(`GET ${PATH}`)).length;
      const before = reads();
      // the read after a failed create is answered
      if (path === PATH) setTimeout(() => server.hold.delete(path), 29_999);
      await vi.advanceTimersByTimeAsync(30_000);
      await settle();
      return reads() - before;
    } finally {
      server.hold.clear();
      vi.useRealTimers();
    }
  }
  const createButton = () => app.findAll("main button").find((b) => b.text() === "Anlegen")!;

  it("a save gives the buttons back and keeps every draft", async () => {
    await type("a", "Pizza groß");
    await type("b", "Salat groß");
    const stores = server.data[`${PATH}/a`]!;
    server.data[`${PATH}/a`] = () => undefined;
    expect(await giveUp(`${PATH}/a`, () => tap("a", "Speichern"))).toBe(1);
    server.data[`${PATH}/a`] = stores;
    expect(app.find("main [role=alert]").exists()).toBe(true);
    for (const id of ["a", "b"]) {
      expect(button(id, "Speichern").attributes("aria-disabled")).toBe("false");
      expect(unsaved(id)).toBe(true);
    }
    expect([name("a"), name("b")]).toEqual(["Pizza groß", "Salat groß"]);
    await tap("b", "Speichern");
    expect(unsaved("b")).toBe(false);
    expect(createButton().attributes("aria-disabled")).toBe("false");
  });

  it("a create that was stored all the same shows the group, and the typed name and every draft stay", async () => {
    await type("b", "Salat groß");
    expect(await giveUp(PATH, () => create("Nudel Extras"))).toBe(1);
    expect(app.findAll("main button[aria-expanded]").map((b) => b.text())).toContainEqual(
      expect.stringContaining("Nudel Extras"),
    );
    expect(app.get<HTMLInputElement>("#neu").element.value).toBe("Nudel Extras");
    expect(createButton().attributes("aria-disabled")).toBe("false");
    expect(name("b")).toBe("Salat groß");
    expect(unsaved("b")).toBe(true);
  });
});

describe("what the page says after a write", () => {
  const status = () =>
    app
      .findAll("main [role=status]")
      .map((s) => s.text())
      .filter(Boolean);
  const alerts = () => app.findAll("main [role=alert]").map((s) => s.text());
  const texts = {
    created: "Nudel Extras angelegt. Haken Sie jetzt die Extras an und speichern Sie.",
    saved: "Gespeichert, gilt sofort an 2 Gerichten",
    unused: "Gespeichert. Die Gruppe gilt, sobald ein Gericht sie nutzt.",
    deleted: "Leer gelöscht",
  };
  const saveA = async () => (await type("a", "Pizza groß"), await tap("a", "Speichern"));
  const writes: [string, string, () => Promise<unknown>, string][] = [
    ["creating a group", PATH, () => create("Nudel Extras"), texts.created],
    ["saving a group", `${PATH}/a`, saveA, texts.saved],
    ["deleting a group", `${PATH}/c`, () => tap("c", "Gruppe löschen"), texts.deleted],
  ];
  beforeEach(async () => {
    change("a", { dishCount: 2 });
    await refreshNuxtData();
    await settle();
  });

  it.each(writes)("%s: the text written for it, also when the answer is late", async (_, path, write, text) => {
    const answer = late(path);
    await write();
    expect(status()).toEqual(["Speichert…"]);
    await answer();
    await settle();
    expect(status()).toEqual([text]);
    expect(alerts()).toEqual([]);
  });

  it("a new group says what to do next at its own name until it is saved, not at the form", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await create("Nudel Extras");
      await settle();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(card("neu1")!.text()).toContain(texts.created);
      expect(document.activeElement!.id).toBe("name-neu1");
      server.data[`${PATH}/neu1`] = refuse;
      await tick("neu1", "Mais");
      await tap("neu1", "Speichern");
      expect(card("neu1")!.text()).toContain(texts.created);
      server.data[`${PATH}/neu1`] = () => change("neu1", { productIds: ["Mais"] });
      await tap("neu1", "Speichern");
      expect(status()).toEqual([texts.unused]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a new group that is saved at once: what to do next is said nowhere any more", async () => {
    await create("Nudel Extras");
    server.data[`${PATH}/neu1`] = () => change("neu1", { productIds: ["Mais"] });
    await tick("neu1", "Mais");
    await tap("neu1", "Speichern");
    await settle();
    expect(app.get("main").text()).not.toContain("angelegt");
    expect(status()).toHaveLength(1);
  });

  it("saving a group that no dish uses: when it will count", async () => {
    await type("c", "Voll");
    await tap("c", "Speichern");
    await settle();
    expect(status()).toEqual([texts.unused]);
  });

  it("a deleted group leaves its message at its place, and goes with it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      drop("b");
      stored.nord!.push(group("d", "Weitere"));
      await refreshNuxtData();
      await settle();
      const cards = () => app.findAll("main [data-slot=card]").map((c) => c.text());
      await tap("c", "Gruppe löschen");
      await settle();
      expect(cards()[1]).toBe(texts.deleted);
      expect(cards()[2]).toContain("Weitere");
      await vi.advanceTimersByTimeAsync(4_000);
      expect(cards()[1]).toContain("Weitere");
    } finally {
      vi.useRealTimers();
    }
  });

  // guard
  it.each(writes)("%s: only the reason when it is refused", async (_, path, write) => {
    const read = server.data[path]!;
    server.data[path] = (branch) => (server.calls.at(-1)!.startsWith("GET") ? read(branch) : refuse());
    await write();
    await settle();
    expect(status()).toEqual([]);
    expect(alerts()).toEqual(["Geht nicht"]);
  });

  // guard
  it.each(writes)("%s: only an error when no answer comes", async (_, path, write) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      server.hold.set(path, new Promise(() => {}));
      // one that was stored all the same: see "saving a group" and "deleting a group"
      if (path !== PATH) server.data[path] = () => undefined;
      await write();
      setTimeout(() => server.hold.delete(path), 29_999);
      await vi.advanceTimersByTimeAsync(30_000);
      await settle();
    } finally {
      vi.useRealTimers();
    }
    expect(status()).toEqual([]);
    expect(alerts()).toHaveLength(1);
  });
});

/*
 * The table at "Gruppe löschen" in extras.vue, with something unsaved in the groups "a" and "b" and the focus on the
 * button. "guard": worked before that table was written.
 */
describe("deleting a group", () => {
  const error = (status: number, statusMessage: string, data?: unknown) =>
    new Response(JSON.stringify({ statusMessage, data }), {
      status,
      headers: { "content-type": "application/json" },
    });
  const notFound = () => error(404, "Extras-Gruppe nicht gefunden");
  const lost = () => new TypeError("Failed to fetch");
  const readsAre = (answer: () => unknown) => (server.data[PATH] = answer);
  const list = () => ({ groups: stored.nord, candidates });
  const deletes = (answer: () => unknown) => (server.data[`${PATH}/c`] = answer);
  const reads = () => server.calls.filter((c) => c.startsWith(`GET ${PATH}`)).length;
  const said = (role: "status" | "alert") =>
    app
      .findAll(`main [role=${role}]`)
      .map((s) => s.text())
      .filter(Boolean);
  const focused = () => document.activeElement as HTMLElement;
  /** Taps "Gruppe löschen" at "c" as the keyboard does. */
  async function remove() {
    button("c", "Gruppe löschen").element.focus();
    await tap("c", "Gruppe löschen");
    await settle();
  }
  const DELETED = "Leer gelöscht";
  const FAILED = "Das hat nicht geklappt";
  const OLD = "Auch die Liste lässt sich gerade nicht laden, sie ist vielleicht nicht mehr aktuell.";

  beforeEach(async () => {
    stored.nord!.push(group("d", "Weitere"));
    await refreshNuxtData();
    await settle();
    await app.findAll("main button[aria-expanded]").at(-1)!.trigger("click");
    await type("a", "Pizza groß");
    await type("b", "Salat groß");
    await tick("b", "Mais");
  });
  const expectDrafts = () => {
    expect([name("a"), name("b"), ticks("b")]).toEqual(["Pizza groß", "Salat groß", "Käse, Mais"]);
    expect([unsaved("a"), unsaved("b")]).toEqual([true, true]);
  };

  it.each<[string, () => unknown, number]>([
    ["deleted", () => drop("c"), 0],
    ["the answer is lost, but it was stored", () => (drop("c"), lost()), 1],
    ["deleted, but the server could not read the list for the answer", () => (drop("c"), error(422, "Kaputt")), 1],
    ["it was gone already (404)", () => (drop("c"), notFound()), 1],
  ])("%s: shown as deleted, the focus at its place", async (_, answer, again) => {
    deletes(answer);
    const before = reads();
    // what the focus finds: the message comes after it, so that it is read out once, as a change
    const found: string[] = [];
    const note = () => found.push(focused().textContent.trim());
    document.addEventListener("focusin", note);
    await remove();
    document.removeEventListener("focusin", note);
    expect([said("status"), said("alert")]).toEqual([[DELETED], []]);
    expect(reads() - before).toBe(again);
    expect(focused().textContent.trim()).toBe(DELETED);
    expect(found.at(-1)).toBe("Speichert…");
    expect(app.findAll("main [data-slot=card]")[2]!.element).toBe(focused());
    expectDrafts();
  });

  it.each<[string, () => unknown, string]>([
    ["the answer is lost and nothing was stored", lost, FAILED],
    ["refused", () => error(422, "Geht nicht"), "Geht nicht"],
  ])("%s: the group stays with the error and can be deleted again", async (_, answer, why) => {
    deletes(answer);
    const before = reads();
    change("d", { name: "Von woanders" });
    await remove();
    expect([said("status"), said("alert")]).toEqual([[], [why]]);
    expect(reads() - before).toBe(1);
    expect(name("d")).toBe("Von woanders");
    expect(focused()).toBe(button("c", "Gruppe löschen").element);
    expectDrafts();
    deletes(() => drop("c"));
    await remove();
    expect([said("status"), said("alert")]).toEqual([[DELETED], []]);
    expectDrafts();
  });

  it("the answer is lost and the list cannot be read: both are said, and the next try finds the group gone", async () => {
    deletes(() => (drop("c"), lost()));
    readsAre(() => error(422, "Kaputt"));
    await remove();
    expect([said("status"), said("alert")]).toEqual([[], [`${FAILED}. ${OLD}`]]);
    expect(focused()).toBe(button("c", "Gruppe löschen").element);
    expectDrafts();
    deletes(notFound);
    readsAre(list);
    await remove();
    expect([said("status"), said("alert")]).toEqual([[DELETED], []]);
    expectDrafts();
  });

  it("no answer comes in time: the list is asked, and a group that is gone is shown as deleted", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      server.hold.set(`${PATH}/c`, new Promise(() => {}));
      await remove();
      expect(said("status")).toEqual(["Speichert…"]);
      await vi.advanceTimersByTimeAsync(30_000);
      await settle();
      expect([said("status"), said("alert")]).toEqual([[DELETED], []]);
      expectDrafts();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a dish uses it by now: the error stays and the focus is at the group, whose button is gone", async () => {
    deletes(() => (change("c", { dishCount: 1 }), error(409, "Die Gruppe ist noch an 1 Gericht")));
    await remove();
    expect(said("alert")).toEqual(["Die Gruppe ist noch an 1 Gericht"]);
    expect(button("c", "Gruppe löschen")).toBeUndefined();
    expect(focused()).toBe(card("c")!.get("button").element);
    expectDrafts();
  });

  it("the focus stays on the button while the answer is late, and a second tap sends nothing", async () => {
    const answer = late(`${PATH}/c`);
    await remove();
    expect(button("c", "Gruppe löschen").attributes("disabled")).toBeUndefined();
    await tap("c", "Gruppe löschen");
    expect(server.sent).toHaveLength(1);
    await answer();
    await settle();
    expect(said("status")).toEqual([DELETED]);
  });

  // guard
  it("the focus is not taken from where the person has gone meanwhile", async () => {
    const answer = late(`${PATH}/c`);
    await remove();
    app.get<HTMLElement>("#neu").element.focus();
    await answer();
    await settle();
    expect(said("status")).toEqual([DELETED]);
    expect(focused().id).toBe("neu");
  });

  it("the message stays while the keyboard is on it, and goes 4 s after that", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await remove();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(focused().textContent.trim()).toBe(DELETED);
      app.get<HTMLElement>("#neu").element.focus();
      await vi.advanceTimersByTimeAsync(3_900);
      expect(said("status")).toEqual([DELETED]);
      await vi.advanceTimersByTimeAsync(200);
      expect(said("status")).toEqual([]);
      expect(focused().id).toBe("neu");
      expectDrafts();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the only group: that there are none is said once its message has gone, so that it does not move", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      for (const id of ["a", "b", "d"]) drop(id);
      await refreshNuxtData();
      await settle();
      await tap("c", "Gruppe löschen");
      await settle();
      expect(said("status")).toEqual([DELETED]);
      expect(app.get("main").text()).not.toContain("Noch keine Extras-Gruppen");
      await vi.advanceTimersByTimeAsync(4_000);
      expect(said("status")).toEqual([]);
      expect(app.get("main").text()).toContain("Noch keine Extras-Gruppen");
    } finally {
      vi.useRealTimers();
    }
  });

  it("the answer is lost and another branch is active by now: both are said, and the layout asks", async () => {
    deletes(lost);
    readsAre(() => error(412, "Andere Filiale aktiv", { branch: { id: "sued", name: "Süd" } }));
    await remove();
    expect(said("alert")).toEqual([expect.stringContaining("jetzt auf „Süd“"), `${FAILED}. ${OLD}`]);
    expect(button("c", "Gruppe löschen").attributes("disabled")).toBeUndefined();
    expectDrafts();
  });

  // guard
  it("another branch is active: only that is said, and the list is not asked", async () => {
    deletes(() => error(412, "Andere Filiale aktiv", { branch: { id: "sued", name: "Süd" } }));
    const before = reads();
    await remove();
    // after the question of the layout
    expect(said("alert").at(-1)).toBe("Andere Filiale aktiv");
    expect(reads()).toBe(before);
  });

  it.each<[string, () => unknown]>([
    // guard
    ["deleted", () => drop("c")],
    // guard
    ["lost", lost],
  ])("the page was left and opened again meanwhile: nothing is shown or asked (%s)", async (_, happens) => {
    const go = async (path: string) => (await useRouter().push(path), await settle(), await settle());
    let answer = () => {};
    const waiting = new Promise<void>((resolve) => (answer = resolve));
    deletes(() => undefined);
    server.hold.set(
      `${PATH}/c`,
      waiting.then(() => {
        const result = happens();
        if (result instanceof Error) throw result;
      }),
    );
    await remove();
    await go("/speisekarte/abschnitte");
    await go("/speisekarte/extras");
    const before = reads();
    app.get<HTMLElement>("#gruppe-c button, main button[aria-expanded]").element.focus();
    const had = focused();
    answer();
    await settle();
    await settle();
    expect([said("status"), said("alert")]).toEqual([[], []]);
    expect(app.get("main").text()).toContain("Leer");
    expect(reads()).toBe(before);
    expect(focused()).toBe(had);
  });
});

/*
 * The tables at "Speichern" and at `create` in extras.vue, with something unsaved in "b" too. A browser takes the focus
 * from a disabled control, jsdom does not, so that is asked as well. "guard": worked before.
 */
describe("the keyboard", () => {
  const error = (status: number, statusMessage: string, data?: unknown) =>
    new Response(JSON.stringify({ statusMessage, data }), {
      status,
      headers: { "content-type": "application/json" },
    });
  const lost = () => new TypeError("Failed to fetch");
  const FAILED = "Das hat nicht geklappt";
  const SAVED = "Gespeichert. Die Gruppe gilt, sobald ein Gericht sie nutzt.";
  const saves = (answer: () => unknown) => (server.data[`${PATH}/a`] = answer);
  const store = () => {
    const { name, productIds } = server.sent.at(-1)!.body as { name: string; productIds: string[] };
    return change("a", { name: name.trim(), productIds });
  };
  const reads = () => server.calls.filter((c) => c.startsWith(`GET ${PATH}`)).length;
  const said = () =>
    app
      .findAll("main [role=status], main [role=alert]")
      .map((s) => s.text())
      .filter(Boolean);
  const focused = () => {
    expect(document.activeElement!.matches(":disabled")).toBe(false);
    return document.activeElement as HTMLElement;
  };
  const isUnavailable = (element: HTMLElement) => element.getAttribute("aria-disabled") === "true";
  /** Enter on a button, or in a field: a browser presses the button of the form then, unless that is disabled. */
  async function enter(element: HTMLElement) {
    element.focus();
    (element.closest("form")!.querySelector("[type=submit]") as HTMLElement).click();
    await settle();
  }

  describe("saves a group", () => {
    const saveA = () => button("a", "Speichern").element as HTMLElement;
    beforeEach(async () => {
      await type("a", "Pizza groß");
      await type("b", "Salat groß");
    });

    describe.each(["button", "field"])("with Enter on the %s", (place) => {
      it.each<[string, () => unknown, number, string, boolean]>([
        ["stored", () => store(), 0, SAVED, false],
        ["the answer is lost, but it was stored", () => (store(), lost()), 1, SAVED, false],
        ["the answer is lost and nothing was stored", lost, 1, FAILED, true],
        ["refused", () => error(422, "Geht nicht"), 1, "Geht nicht", true],
      ])("%s: the focus stays, a second Enter sends nothing", async (_, answer, again, text, isUnsaved) => {
        const used = place === "button" ? saveA() : app.get<HTMLElement>("#name-a").element;
        saves(answer);
        change("c", { name: "Von woanders" });
        const before = reads();
        const release = late(`${PATH}/a`);
        await enter(used);
        expect(focused()).toBe(used);
        expect(isUnavailable(saveA())).toBe(true);
        await enter(used);
        expect(server.sent).toHaveLength(1);
        await release();
        await settle();
        expect(focused()).toBe(used);
        expect(said()).toEqual([text]);
        expect(reads() - before).toBe(again);
        expect([name("a"), unsaved("a"), isUnavailable(saveA())]).toEqual(["Pizza groß", isUnsaved, !isUnsaved]);
        expect([name("b"), unsaved("b")]).toEqual(["Salat groß", true]);
        expect(name("c")).toBe("Von woanders");
      });
    });

    it("the answer is lost and the list cannot be read: both are said", async () => {
      saves(lost);
      server.data[PATH] = () => error(422, "Kaputt");
      await enter(saveA());
      expect(said()).toEqual([
        `${FAILED}. Auch die Liste lässt sich gerade nicht laden, sie ist vielleicht nicht mehr aktuell.`,
      ]);
      expect(focused()).toBe(saveA());
      expect([unsaved("a"), isUnavailable(saveA())]).toEqual([true, false]);
    });

    it("the answer is lost and another branch is active by now: both are said, and the layout asks", async () => {
      saves(lost);
      server.data[PATH] = () => error(412, "Andere Filiale aktiv", { branch: { id: "sued", name: "Süd" } });
      await enter(saveA());
      expect(app.findAll("main [role=alert]").map((s) => s.text())).toEqual([
        expect.stringContaining("jetzt auf „Süd“"),
        `${FAILED}. Auch die Liste lässt sich gerade nicht laden, sie ist vielleicht nicht mehr aktuell.`,
      ]);
      expect(focused()).toBe(saveA());
      expect([name("a"), unsaved("a"), isUnavailable(saveA())]).toEqual(["Pizza groß", true, false]);
    });

    it("no answer comes in time: the list is asked, and what was stored is shown as saved", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        saves(() => store());
        server.hold.set(`${PATH}/a`, new Promise(() => {}));
        await enter(saveA());
        await vi.advanceTimersByTimeAsync(30_000);
        await settle();
        expect(said()).toEqual([SAVED]);
        expect(unsaved("a")).toBe(false);
        expect(focused()).toBe(saveA());
      } finally {
        vi.useRealTimers();
      }
    });

    it("the answer is lost, but it was stored: what was typed meanwhile stays, also the old name", async () => {
      saves(() => (store(), lost()));
      const release = late(`${PATH}/a`);
      await enter(saveA());
      await type("a", "Pizza Extras");
      await release();
      await settle();
      expect(said()).toEqual([SAVED]);
      expect([name("a"), unsaved("a")]).toEqual(["Pizza Extras", true]);
    });

    it("the new name has another place in the list: the focus moves along", async () => {
      saves(() => {
        const [a, ...others] = store();
        return (stored.nord = [...others, a!]);
      });
      await enter(saveA());
      expect(app.findAll("main form input[id^=name]").map((i) => i.element.id)).toEqual(["name-b", "name-c", "name-a"]);
      expect(focused()).toBe(saveA());
    });

    it("the group is gone by now: said at its place, with the focus", async () => {
      saves(() => (drop("a"), error(404, "Extras-Gruppe nicht gefunden")));
      await enter(saveA());
      const text = "Nicht gespeichert. Die Gruppe Pizza Extras gibt es nicht mehr.";
      expect(said()).toEqual([text]);
      expect(focused()).toBe(app.findAll("main [data-slot=card]")[0]!.element);
      expect(focused().textContent.trim()).toBe(text);
      app.get<HTMLElement>("#neu").element.focus();
      await settle();
      // an error stays
      expect(said()).toEqual([text]);
      expect([name("b"), unsaved("b")]).toEqual(["Salat groß", true]);
    });

    it("the group has rules of its own by now: the focus is on its first button", async () => {
      saves(() => (change("a", { editable: false }), error(409, "Geht nicht")));
      await enter(saveA());
      expect(focused()).toBe(app.findAll("main [data-slot=card]")[0]!.get("button").element);
    });

    it("nothing is changed: the button can have the focus, says that it is unavailable, and sends nothing", async () => {
      const save = button("c", "Speichern").element as HTMLElement;
      expect(isUnavailable(save)).toBe(true);
      await enter(save);
      expect(focused()).toBe(save);
      expect(server.sent).toEqual([]);
      expect(said()).toEqual([]);
    });

    // guard
    it("another branch is active: only that is said, and the list is not asked", async () => {
      saves(() => error(412, "Andere Filiale aktiv", { branch: { id: "sued", name: "Süd" } }));
      const before = reads();
      await enter(saveA());
      expect(said().at(-1)).toBe("Andere Filiale aktiv");
      expect(reads()).toBe(before);
    });

    // guard
    it("the page was left meanwhile: a lost answer asks and says nothing", async () => {
      saves(lost);
      const release = late(`${PATH}/a`);
      await enter(saveA());
      await useRouter().push("/speisekarte/abschnitte");
      await settle();
      const before = reads();
      await release();
      await settle();
      expect(reads()).toBe(before);
      expect(said()).toEqual([]);
    });
  });

  describe("creates a group", () => {
    const createButton = () => app.get("#neu").element.closest("form")!.querySelector("button")!;
    const field = () => app.get<HTMLInputElement>("#neu").element;
    beforeEach(() => app.get("#neu").setValue("Nudel Extras"));

    it.each<[string, () => unknown, string]>([
      ["refused", () => error(422, "Geht nicht"), "Geht nicht"],
      ["the answer is lost", lost, FAILED],
    ])("%s: the focus stays, a second Enter sends nothing", async (_, answer, text) => {
      const read = server.data[PATH]!;
      server.data[PATH] = (branch) => (server.calls.at(-1)!.startsWith("GET") ? read(branch) : answer());
      const release = late(PATH);
      await enter(createButton());
      expect(focused()).toBe(createButton());
      expect(isUnavailable(createButton())).toBe(true);
      await enter(createButton());
      expect(server.sent).toHaveLength(1);
      await release();
      await settle();
      expect(said()).toEqual([text]);
      expect(focused()).toBe(createButton());
      expect(field().value).toBe("Nudel Extras");
    });

    it("the next name that is typed meanwhile stays, and the focus with it", async () => {
      const release = late(PATH);
      await enter(field());
      await app.get("#neu").setValue("Salat Extras 2");
      await release();
      await settle();
      expect(field().value).toBe("Salat Extras 2");
      expect(focused()).toBe(field());
      expect(said()).toEqual(["Nudel Extras angelegt. Haken Sie jetzt die Extras an und speichern Sie."]);
    });

    it("the focus is not taken from where the person has gone meanwhile", async () => {
      const release = late(PATH);
      await enter(createButton());
      app.get<HTMLElement>("#name-b").element.focus();
      await release();
      await settle();
      expect(focused().id).toBe("name-b");
      expect(field().value).toBe("");
    });
  });
});

it("an answer that comes after the page was left and opened again does not bring its old list", async () => {
  const go = async (path: string) => {
    await useRouter().push(path);
    await settle();
    await settle();
  };
  await type("a", "Pizza groß");
  const answer = late(`${PATH}/a`);
  await tap("a", "Speichern");
  await go("/speisekarte/abschnitte");
  change("b", { name: "Salat neu" });
  await go("/speisekarte/extras");
  expect(app.get("main").text()).toContain("Salat neu");
  await answer();
  expect(app.get("main").text()).toContain("Salat neu");
  expect(app.get("main").text()).toContain("Pizza groß");
});
