import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNuxtData, clearNuxtState, nextTick, useAuthState } from "#imports";
import App from "../../app/app.vue";
import Heute from "../../app/pages/index.vue";
import Oeffnungszeiten from "../../app/pages/oeffnungszeiten.vue";
import type { PreorderSettings } from "../../shared/types/backoffice";
import { firstRead, flush, loggedIn, server } from "./server";

/* The section "Vorbestellungen" of "Öffnungszeiten", and what the staff sees of it on "Heute". */
const PATH = "/api/preorder-days";
const sentence = (days: number) => (days ? `Bis zum Tag ${days}.` : "Nur heute.");
const settings = (days: number | null, change: Partial<PreorderSettings> = {}): PreorderSettings => ({
  days,
  choices: days === null ? [] : Array.from({ length: 15 }, (_, n) => sentence(n)),
  orders: [],
  ...change,
});
const problem = (status: number, statusMessage?: string, data?: unknown) =>
  new Response(JSON.stringify({ statusMessage, data }), {
    status,
    headers: { "content-type": "application/json" },
  });
/** what the server has, and how it answers the next saves instead of saving */
let stored: PreorderSettings;
let answers: (() => unknown)[];
let page: Awaited<ReturnType<typeof mountSuspended<typeof Oeffnungszeiten>>>;

const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
async function settle() {
  await flush();
  await nextTick();
  await flush();
}
async function open() {
  page = await mountSuspended(Oeffnungszeiten, { attachTo: document.body });
  await settle();
}
const section = () => page.find("section[aria-labelledby=vorbestellungen]");
const text = () => squash(section().text());
const select = () => section().get("select").element as HTMLSelectElement;
const button = () => section().get("button[type=submit]");
async function choose(days: number) {
  await section().get("select").setValue(String(days));
  await settle();
}
async function save() {
  await section().get("form").trigger("submit");
  await settle();
}
const saves = () => server.sent.filter(({ path }) => path === PATH).map(({ body }) => body);
const reads = () => server.calls.filter((c) => c.startsWith(`GET ${PATH}`)).length;

beforeEach(() => {
  clearNuxtState();
  clearNuxtData();
  server.reset();
  useAuthState().value = loggedIn("nord");
  stored = settings(3);
  answers = [];
  let seen = 0;
  server.data[PATH] = () => {
    // the fake server does not tell a read from a save, but it notes the save first
    if (saves().length === seen) return stored;
    seen++;
    const answer = answers.shift();
    if (answer) return answer();
    stored = { ...stored, days: (saves().at(-1) as { days: number }).days };
    return stored;
  };
});
afterEach(() => page.unmount());

describe("Vorbestellungen", () => {
  it("shows the value and what it means, with nothing to save", async () => {
    await open();
    expect(select().value).toBe("3");
    expect([...select().options].map((o) => squash(o.text)).slice(0, 3)).toEqual([
      "Aus",
      "1 Tag vorher",
      "2 Tage vorher",
    ]);
    expect(select().options).toHaveLength(15);
    expect(text()).toContain("Bis zum Tag 3. Der Bon druckt am Wunschtag spätestens um 06:00 Uhr.");
    expect(button().attributes("aria-disabled")).toBe("true");
    await save();
    expect(saves()).toEqual([]);
  });

  it("says what a choice means before it is saved, and saves only that", async () => {
    await open();
    await choose(5);
    expect(text()).toContain("Bis zum Tag 5.");
    expect(saves()).toEqual([]);
    await save();
    expect(saves()).toEqual([{ days: 5, was: 3, told: 0 }]);
    expect(server.sent).toHaveLength(1);
    expect(text()).toContain("Gespeichert");
    expect(select().value).toBe("5");
    expect(button().attributes("aria-disabled")).toBe("true");
  });

  it("switched off nothing is said about the receipt", async () => {
    await open();
    await choose(0);
    expect(text()).toContain("Nur heute.");
    expect(text()).not.toContain("Bon");
    await save();
    expect(saves()).toEqual([{ days: 0, was: 3, told: 0 }]);
  });

  it("is missing with a plugin that does not know it, the rest of the page is there", async () => {
    stored = settings(null);
    await open();
    expect(section().exists()).toBe(false);
    expect(page.text()).not.toContain("Vorbestellungen");
    expect(page.text()).toContain("Feiertage und Urlaub");
  });

  it("could not be loaded: says so, with a retry", async () => {
    const load = server.data[PATH]!;
    server.data[PATH] = () => problem(502, "Shopware ist gerade nicht erreichbar");
    await open();
    expect(text()).toContain("Shopware ist gerade nicht erreichbar");
    expect(section().find("select").exists()).toBe(false);
    server.data[PATH] = load;
    let deliver = () => {};
    server.hold.set(PATH, new Promise<void>((resolve) => (deliver = resolve)));
    await section().get("button").trigger("click");
    await settle();
    // what is below does not jump up and down again
    expect(text()).toContain("Shopware ist gerade nicht erreichbar");
    deliver();
    await settle();
    expect(select().value).toBe("3");
  });

  it("names the orders beyond the range before it is lowered, and that they stay", async () => {
    stored = settings(3, {
      orders: [
        { ahead: 1, day: "Do., 31. Dezember", count: 4 },
        { ahead: 2, day: "Fr., 1. Januar", count: 1 },
        { ahead: 3, day: "Sa., 2. Januar", count: 2 },
      ],
    });
    await open();
    expect(text()).not.toContain("für spätere Tage");
    await choose(2);
    expect(text()).toContain("2 Bestellungen für spätere TageSa., 2. Januar.");
    await choose(1);
    expect(text()).toContain("3 Bestellungen für spätere TageFr., 1. Januar (1), Sa., 2. Januar (2). Sie bleiben, wie");
    await choose(5);
    expect(text()).not.toContain("für spätere Tage");
    await choose(1);
    await save();
    expect(saves()).toEqual([{ days: 1, was: 3, told: 3 }]);
    expect(text()).not.toContain("für spätere Tage");
  });

  it("says that nobody could check, never that there are none", async () => {
    stored = settings(3, { orders: null });
    await open();
    expect(text()).not.toContain("geprüft");
    await choose(0);
    expect(text()).toContain("Ob es für spätere Tage schon Bestellungen gibt, konnte nicht geprüft werden.");
    await save();
    expect(saves()).toEqual([{ days: 0, was: 3, told: null }]);
  });
});

describe("a save", () => {
  it("that fails keeps the entry and says so; the next one goes through", async () => {
    answers = [() => problem(502, "Shopware ist gerade nicht erreichbar")];
    await open();
    await choose(5);
    await save();
    expect(select().value).toBe("5");
    expect(text()).toContain("Nicht gespeichert. Shopware ist gerade nicht erreichbar. Bitte noch einmal speichern.");
    expect(button().attributes("aria-disabled")).toBe("false");
    // the error stays until the answer is there: what is below does not jump up and down again
    let deliver = () => {};
    server.hold.set(PATH, new Promise<void>((resolve) => (deliver = resolve)));
    await save();
    expect(text()).toContain("Speichert…");
    expect(text()).toContain("Nicht gespeichert.");
    deliver();
    await settle();
    expect(text()).toContain("Gespeichert");
    expect(text()).not.toContain("Nicht gespeichert");
  });

  it("whose answer is lost is saved when it went through", async () => {
    answers = [() => ((stored = settings(5)), problem(504))];
    await open();
    await choose(5);
    await save();
    expect(text()).toContain("Gespeichert");
    expect(text()).not.toContain("Nicht gespeichert");
    expect(button().attributes("aria-disabled")).toBe("true");
  });

  it("whose answer is lost and that nobody can check says that", async () => {
    await open();
    await choose(5);
    server.data[PATH] = () => problem(504);
    await save();
    await vi.waitFor(() => expect(text()).toContain("Ob gespeichert wurde, ist nicht sicher."));
    expect(select().value).toBe("5");
    expect(button().attributes("aria-disabled")).toBe("false");
  });

  it("after somebody else has changed it says so, keeps the entry and starts from the new value", async () => {
    const message = "Inzwischen gilt „9 Tage vorher“. Bitte prüfen und noch einmal speichern.";
    answers = [() => ((stored = settings(9)), problem(409, message, { current: stored }))];
    await open();
    await choose(5);
    await save();
    expect(text()).toContain(message);
    expect(select().value).toBe("5");
    await save();
    expect(saves().at(-1)).toEqual({ days: 5, was: 9, told: 0 });
    expect(text()).toContain("Gespeichert");
  });

  it("that is refused because of new orders names them", async () => {
    await open();
    await choose(1);
    const current = settings(3, { orders: [{ ahead: 2, day: "Fr., 1. Januar", count: 1 }] });
    answers = [() => problem(409, "Inzwischen gibt es weitere Bestellungen.", { current })];
    await save();
    expect(text()).toContain("1 Bestellung für spätere TageFr., 1. Januar. Sie bleibt, wie sie ist.");
    await save();
    expect(saves().at(-1)).toEqual({ days: 1, was: 3, told: 1 });
  });

  it("is sent once, however often it is tapped; the button keeps the focus", async () => {
    let deliver = () => {};
    await open();
    await choose(5);
    server.hold.set(PATH, new Promise<void>((resolve) => (deliver = resolve)));
    (button().element as HTMLElement).focus();
    await save();
    await save();
    expect(saves()).toHaveLength(1);
    expect(text()).toContain("Speichert…");
    expect(document.activeElement).toBe(button().element);
    // changed meanwhile: that one is not saved yet
    await choose(6);
    deliver();
    await settle();
    expect(select().value).toBe("6");
    expect(button().attributes("aria-disabled")).toBe("false");
    server.hold.clear();
    await save();
    expect(saves().at(-1)).toEqual({ days: 6, was: 5, told: 0 });
  });

  it("names its branch, and nothing is written once another one is active", async () => {
    await open();
    await choose(5);
    server.branch = "sued";
    await save();
    expect(server.calls).toContain(`PATCH ${PATH} for nord`);
    expect(select().value).toBe("5");
    expect(text()).not.toContain("Gespeichert");
  });

  it("that fails after the page was left says so when the person is back", async () => {
    let deliver = () => {};
    answers = [() => problem(502, "Shopware ist gerade nicht erreichbar")];
    await open();
    await choose(5);
    server.hold.set(PATH, new Promise<void>((resolve) => (deliver = resolve)));
    await save();
    page.unmount();
    server.hold.clear();
    deliver();
    await settle();
    await open();
    expect(select().value).toBe("3");
    expect(text()).toContain("Nicht gespeichert.");
    // seen
    page.unmount();
    await open();
    expect(text()).not.toContain("Nicht gespeichert.");
  });
});

describe("the branch is switched during a save, and the answer comes while the other one is shown", () => {
  /** Süd is shown when the answer comes; then back to Nord. */
  async function switchDuringSave(answer: () => unknown) {
    let deliver = () => {};
    answers = [answer];
    await open();
    await choose(5);
    server.hold.set(PATH, new Promise<void>((resolve) => (deliver = resolve)));
    await save();
    page.unmount();
    server.branch = "sued";
    useAuthState().value = loggedIn("sued");
    server.hold.clear();
    deliver();
    // the read after the failure is refused, because Süd is active
    await settle();
    server.branch = "nord";
    useAuthState().value = loggedIn("nord");
    await open();
  }

  it("a refused save says why", async () => {
    await switchDuringSave(() => problem(502, "Shopware ist gerade nicht erreichbar"));
    expect(select().value).toBe("3");
    expect(text()).toContain("Nicht gespeichert. Shopware ist gerade nicht erreichbar. Bitte noch einmal speichern.");
    expect(text()).not.toContain("Keine Verbindung");
  });

  it("a lost answer: not saved, as the branch says when it is read again", async () => {
    await switchDuringSave(() => new TypeError("Failed to fetch"));
    expect(text()).toContain("Nicht gespeichert. Der Shop hat nicht geantwortet. Bitte noch einmal speichern.");
  });

  it("a lost answer: saved, as the branch says when it is read again", async () => {
    await switchDuringSave(() => ((stored = settings(5)), new TypeError("Failed to fetch")));
    expect(select().value).toBe("5");
    expect(text()).toContain("Gespeichert");
    expect(text()).not.toMatch(/Nicht gespeichert|Keine Verbindung/);
  });
});

/* With app.vue: the page of Nord stays until the server has switched and the page of Süd can be shown. */
describe("the answer comes between the tap on another branch and its page", () => {
  const REFUSED = "Nicht gespeichert. Shopware ist gerade nicht erreichbar. Bitte noch einmal speichern.";
  const refusal = () => problem(502, "Shopware ist gerade nicht erreichbar");
  const lost = () => new TypeError("Failed to fetch");
  let canRead: boolean;

  beforeEach(() => {
    canRead = true;
    const nord = server.data[PATH]!;
    server.data[PATH] = (active) => {
      const call = server.calls.at(-1)!;
      // refused by the fake server
      if (!call.endsWith(` for ${active}`)) return null;
      if (active === "sued") return settings(1);
      return canRead || !call.startsWith("GET") ? nord(active) : problem(400, "Lesen geht nicht");
    };
  });

  /** The next request to the path waits until it is let go; those after it do not. */
  function holdNext(path: string) {
    let release = () => {};
    server.hold.set(path, new Promise<void>((resolve) => (release = resolve)));
    return {
      sent: () => server.hold.delete(path),
      letGo: async () => {
        release();
        await settle();
        await settle();
      },
    };
  }
  async function pick(branch: string) {
    await page.get("#filiale-sidebar").setValue(branch);
    await settle();
    await settle();
  }
  async function saveInNord(answer: () => unknown) {
    answers = [answer];
    page = (await mountSuspended(App, { attachTo: document.body, route: "/oeffnungszeiten" })) as typeof page;
    await settle();
    await choose(5);
    const saving = holdNext(PATH);
    await save();
    saving.sent();
    return saving;
  }
  /** Süd is picked, the save is answered, and only then Süd is shown. */
  async function answeredDuringSwitch(answer: () => unknown, waiting: string) {
    const saving = await saveInNord(answer);
    const switching = holdNext(waiting);
    await pick("sued");
    switching.sent();
    await saving.letGo();
    await switching.letGo();
    expect(select().value).toBe("1");
    expect(text()).not.toMatch(/espeichert|Keine Verbindung/);
  }

  describe.each(["/api/channels/active", "/api/hours"])("while %s waits", (waiting) => {
    it.each<[string, () => unknown, string, string]>([
      ["a refused save", refusal, "3", REFUSED],
      ["a lost answer, not saved", lost, "3", "Nicht gespeichert. Der Shop hat nicht geantwortet."],
      ["a lost answer, saved", () => ((stored = settings(5)), lost()), "5", "Gespeichert"],
      [
        "a conflict",
        () => ((stored = settings(9)), problem(409, "Inzwischen gilt 9", { current: stored })),
        "9",
        "Inzwischen gilt 9",
      ],
    ])("%s is told back in Nord, once", async (_, answer, value, message) => {
      await answeredDuringSwitch(answer, waiting);
      await pick("nord");
      expect(select().value).toBe(value);
      expect(text()).toContain(message);
      // it was shown, so it is gone after leaving
      await pick("sued");
      await pick("nord");
      expect(text()).not.toMatch(/espeichert|Inzwischen|Keine Verbindung/);
    });
  });

  it("is told after quick switches there and back", async () => {
    const saving = await saveInNord(refusal);
    const switching = holdNext("/api/channels/active");
    for (const branch of ["sued", "nord", "sued", "nord"]) {
      void page.get("#filiale-sidebar").setValue(branch);
      await nextTick();
    }
    await settle();
    switching.sent();
    await saving.letGo();
    await switching.letGo();
    expect(select().value).toBe("3");
    expect(text()).toContain(REFUSED);
  });

  it("is told by a page that stays, because the switch fails, and then is gone after leaving", async () => {
    const saving = await saveInNord(refusal);
    server.data["/api/channels/active"] = () => ((server.branch = "nord"), problem(400, "Geht nicht"));
    const switching = holdNext("/api/channels/active");
    await pick("sued");
    switching.sent();
    await saving.letGo();
    await switching.letGo();
    expect(text()).toContain(REFUSED);
    delete server.data["/api/channels/active"];
    await pick("sued");
    await pick("nord");
    expect(text()).not.toContain("Nicht gespeichert");
  });

  it("waits while Nord cannot be read, also when the person leaves again", async () => {
    const saving = await saveInNord(refusal);
    await pick("sued");
    await saving.letGo();
    canRead = false;
    await pick("nord");
    expect(text()).toContain("Lesen geht nicht");
    canRead = true;
    await pick("sued");
    await pick("nord");
    expect(text()).toContain(REFUSED);
  });

  it("a tap on save during the switch is answered at once, and not again later", async () => {
    const saving = await saveInNord(refusal);
    await saving.letGo();
    const switching = holdNext("/api/hours");
    await pick("sued");
    switching.sent();
    await save();
    // the page of Nord says so while it is still there
    expect(text()).toContain("die Filiale wird gerade gewechselt");
    await switching.letGo();
    await pick("nord");
    expect(text()).not.toMatch(/espeichert/);
  });
});

describe("the last day follows", () => {
  it("the opening hours and the holidays once they are saved, and keeps what is chosen", async () => {
    await open();
    await choose(5);
    const before = reads();
    await page.get("form").trigger("submit");
    await settle();
    expect(reads()).toBe(before + 1);
    await page.findAll("form").at(-1)!.trigger("submit");
    await settle();
    expect(reads()).toBe(before + 2);
    expect(select().value).toBe("5");
  });

  it("the clock and other people, when the tablet wakes up", async () => {
    await open();
    stored = settings(9);
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(select().value).toBe("9");
    // but an entry stays, and is still one over the value it began with
    await choose(5);
    stored = settings(7);
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(select().value).toBe("5");
    await save();
    expect(saves()).toEqual([{ days: 5, was: 9, told: 0 }]);
  });
});

describe("Heute", () => {
  async function visit(capabilities: string[], preorders?: string) {
    useAuthState().value = { ...loggedIn("nord"), capabilities } as never;
    const mounting = mountSuspended(Heute, { attachTo: document.body });
    await firstRead(mounting);
    await server.last().answer({ preorders });
    page = (await mounting) as unknown as typeof page;
    await settle();
    return squash(page.get("section[aria-labelledby=annahme]").text());
  }

  it("shows the staff the value, without anything to change it", async () => {
    expect(await visit(["orders", "settings"], "bis Samstag, 2. Januar")).toContain(
      "Vorbestellungen bis Samstag, 2. Januar",
    );
    expect(page.find("select").exists()).toBe(false);
    expect(server.calls.join()).not.toContain(PATH);
  });

  it("does not repeat it to the management, and says nothing with an older plugin", async () => {
    expect(await visit(["orders", "settings", "hours"], "aus")).not.toContain("Vorbestellungen");
    page.unmount();
    expect(await visit(["orders", "settings"])).not.toContain("Vorbestellungen");
  });
});
