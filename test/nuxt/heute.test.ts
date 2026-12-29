import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNuxtState, nextTick, refreshNuxtData, useAuthState } from "#imports";
import Layout from "../../app/layouts/default.vue";
import Heute from "../../app/pages/index.vue";
import type { OpeningStatus, ShippingMethodLeadTime, ShopSettings } from "../../shared/types/backoffice";
import { firstRead, flush, loggedIn, paused, pausedUntil, server, serving, type SettingsRequest } from "./server";

/* The ordering card as the person sees and uses it, above all with Enter pressed twice and late answers. */
const { last } = server;
const delivery: ShippingMethodLeadTime = {
  id: "a".repeat(32),
  name: "Lieferung",
  fulfillment: "delivery",
  leadTimeMinutes: 30,
  leadTimeMinutesSet: true,
  editable: true,
};
const open: Partial<ShopSettings> = { shippingMethods: [delivery] };
let page: Awaited<ReturnType<typeof mountSuspended<typeof Heute>>>;

const button = (label: string) => page.findAll("button").find((b) => b.text() === label)!.element as HTMLButtonElement;
const focused = () => document.activeElement?.textContent?.trim();
/** Browsers take the focus from a button that gets disabled (jsdom does not). */
async function settle() {
  await flush();
  await nextTick();
  const active = document.activeElement as HTMLButtonElement;
  if (active.disabled) active.blur();
}
/** Focus and Enter, as with the keyboard. */
async function press(label: string): Promise<SettingsRequest> {
  button(label).focus();
  button(label).click();
  await settle();
  return last();
}

const logIn = (channelId = "nord") => {
  server.branch = channelId;
  useAuthState().value = loggedIn(channelId);
};
const title = () => page.get("#annahme").text();

async function visit(change: Partial<ShopSettings>) {
  const mounting = mountSuspended(Heute, { attachTo: document.body });
  await firstRead(mounting);
  await last().answer(change);
  page = await mounting;
}

beforeEach(async () => {
  clearNuxtState();
  server.reset();
  logIn();
  await visit(open);
});
afterEach(() => page.unmount());

it.each(["Bis heute Abend pausieren", "Bestellungen pausieren", "45 Min."])(
  "a failed save leaves the focus on the button that was used: %s",
  async (label) => {
    const save = await press(label);
    await save.fail();
    await last().answer(open);
    await settle();
    expect(focused()).toBe(label);
    // the second Enter asks for the same again
    expect((await press(focused()!)).body).toEqual(save.body);
  },
);

const orderingButtons = () => page.get("section").findAll("button");
const writes = () => server.requests.filter((r) => r.method === "PATCH");
/** Taps every button of the ordering card: all of them are blocked and nothing is sent. */
async function expectBlocked() {
  const sent = writes().length;
  for (const b of orderingButtons()) {
    expect(b.attributes("aria-disabled")).toBe("true");
    (b.element as HTMLElement).click();
  }
  await settle();
  expect(writes()).toHaveLength(sent);
}

it("blocks every ordering button after a failed save until the state was read again", async () => {
  const save = await press("Bis heute Abend pausieren");
  await save.fail();
  await settle();
  const read = last();
  expect(read.method).toBe("GET");
  await expectBlocked();
  expect(title()).toBe("Shop-Status wird geprüft");
  expect(focused()).toBe("Bis heute Abend pausieren");
  // the pause had gone through after all, and is still the timed one
  await read.answer({ ...open, ...pausedUntil });
  await settle();
  expect(title()).toBe("Shop pausiert bis 22:00");
  expect(button("Shop wieder öffnen").getAttribute("aria-disabled")).toBe("false");
});

it("stays blocked when that read fails too, keeps the focus and recovers by itself", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    page.unmount();
    await flush();
    await visit(open);
    await (await press("Bis heute Abend pausieren")).fail();
    await last().fail();
    await settle();
    expect(title()).toBe("Shop-Status wird geprüft");
    expect(page.get("section").text()).toContain(
      "Der Shop wird noch einmal gefragt. Bleibt das so, bitte die Seite neu laden.",
    );
    expect(focused()).toBe("Bis heute Abend pausieren");
    await expectBlocked();
    const before = last();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(last()).not.toBe(before);
    await last().answer(open);
    await settle();
    expect(title()).toBe("Shop ist offen");
    // the pause never happened
    expect(page.text()).toContain("Das hat nicht geklappt");
    expect(focused()).toBe("Bis heute Abend pausieren");
    expect((await press(focused()!)).body).toEqual({ pauseUntilTonight: true });
  } finally {
    vi.useRealTimers();
  }
});

/** The table of errors in useOrderingSettings, on the card. */
describe("the error of a failed save", () => {
  const ERROR = "Das hat nicht geklappt";
  const withLead = (leadTimeMinutes: number) => ({ shippingMethods: [{ ...delivery, leadTimeMinutes }] });
  async function readAgain(change: Partial<ShopSettings>) {
    void refreshNuxtData("settings");
    await settle();
    await last().answer(change);
    await settle();
    return page.text().includes(ERROR);
  }
  /** Presses, fails, and answers the read that follows at once. */
  async function failWith(label: string, change: Partial<ShopSettings>) {
    await (await press(label)).fail();
    await last().answer(change);
    await settle();
    return page.text().includes(ERROR);
  }

  it.each<[string, Partial<ShopSettings>]>([
    ["Bestellungen pausieren", { ...open, ...paused }],
    ["Bis heute Abend pausieren", { ...open, ...pausedUntil }],
    ["45 Min.", withLead(45)],
  ])("goes at once when it had gone through after all: %s", async (label, reached) => {
    expect(await failWith(label, reached)).toBe(false);
  });

  it("goes at once when the end of a pause had gone through after all", async () => {
    await readAgain({ ...open, ...paused });
    expect(await failWith("Shop wieder öffnen", open)).toBe(false);
  });

  it("stays when a colleague changes something else, and goes when the same thing changes", async () => {
    expect(await failWith("Bestellungen pausieren", open)).toBe(true);
    expect(await readAgain(withLead(60))).toBe(true);
    expect(await readAgain({ ...withLead(60), ...paused })).toBe(false);

    await readAgain(open);
    expect(await failWith("45 Min.", open)).toBe(true);
    expect(await readAgain({ ...open, ...paused })).toBe(true);
    expect(await readAgain({ ...withLead(60), ...paused })).toBe(false);
  });

  it("stays as the reason when somebody else had already paused without an end", async () => {
    expect(await failWith("Bis heute Abend pausieren", { ...open, ...paused })).toBe(true);
    expect(await readAgain({ ...open, ...paused })).toBe(true);
    expect(await readAgain(open)).toBe(false);
  });

  it("does not take a pause that ends by itself for one without an end", async () => {
    expect(await failWith("Bestellungen pausieren", { ...open, ...pausedUntil })).toBe(true);
  });
});

it.each<[string, Partial<ShopSettings>]>([
  ["Shop wieder öffnen", paused],
  ["Bestellungen pausieren", {}],
  ["Bis heute Abend pausieren", {}],
  ["45 Min.", {}],
])("claims no success when the answer to a save says otherwise: %s", async (label, now) => {
  const read = async (change: Partial<ShopSettings>) => {
    void refreshNuxtData("settings");
    await settle();
    await last().answer(change);
    await settle();
  };
  const alert = () => page.find("section [role=alert]");
  await read({ ...open, ...now });
  await (await press(label)).answer({ ...open, ...now });
  await settle();
  expect(page.get("section [role=status]").text()).toBe("");
  expect(alert().text()).toContain("Nicht übernommen, inzwischen gilt etwas anderes.");
  expect(title()).toBe(now === paused ? "Shop pausiert" : "Shop ist offen");
  // the same again changes nothing
  await read({ ...open, ...now });
  expect(alert().exists()).toBe(true);
});

it("a second Enter while it saves does nothing", async () => {
  const save = await press("Bis heute Abend pausieren");
  (document.activeElement as HTMLElement).click();
  await settle();
  expect(last()).toBe(save);
  expect(server.requests.filter((r) => r.method === "PATCH")).toHaveLength(1);
});

it.each([
  ["saved", (save: SettingsRequest) => save.answer(pausedUntil)],
  ["refused, already paused", (save: SettingsRequest) => save.fail().then(() => last().answer(paused))],
])("hands the focus to the only button left once the shop is paused (%s)", async (_name, answer) => {
  await answer(await press("Bis heute Abend pausieren"));
  await settle();
  expect(focused()).toBe("Shop wieder öffnen");
});

it.each([
  ["succeeds", (save: SettingsRequest) => save.answer(pausedUntil)],
  ["fails", (save: SettingsRequest) => save.fail().then(() => last().answer(open))],
])("never takes the focus from where the person went meanwhile, when the save %s", async (_name, answer) => {
  const save = await press("Bis heute Abend pausieren");
  const elsewhere = page.find("#ton").element as HTMLElement;
  elsewhere.focus();
  await answer(save);
  await settle();
  expect(document.activeElement).toBe(elsewhere);
});

it("claims neither open nor paused when the person is back while the save still runs", async () => {
  const save = await press("Bis heute Abend pausieren");
  page.unmount();
  await flush();
  const mounting = mountSuspended(Heute, { attachTo: document.body });
  await firstRead(mounting);
  if (last() !== save) await last().answer(open);
  page = await mounting;
  expect(page.get("#annahme").text()).toBe("Änderung wird gespeichert");
  await save.answer(pausedUntil);
  await settle();
  expect(page.get("#annahme").text()).toBe("Shop pausiert bis 22:00");
});

it("shows what the save answered when nothing can be read afterwards", async () => {
  const save = await press("Bis heute Abend pausieren");
  await save.answer(pausedUntil);
  if (last() !== save) await last().fail();
  await settle();
  expect(page.get("#annahme").text()).toBe("Shop pausiert bis 22:00");
});

it("shows and changes nothing after a switch until the new branch has answered", async () => {
  logIn("sued");
  void refreshNuxtData();
  await settle();
  const read = last();
  expect(title()).toBe("Shop-Status wird geladen");
  expect(page.text()).not.toContain("45 Min.");
  for (const b of page.get("section").findAll("button")) (b.element as HTMLElement).click();
  await settle();
  expect(last()).toBe(read);
  await read.answer({ ...open, ...pausedUntil });
  await settle();
  expect(title()).toBe("Shop pausiert bis 22:00");
  expect(button("Shop wieder öffnen").getAttribute("aria-disabled")).toBe("false");
});

it("changes nothing while the settings could not be read", async () => {
  logIn("sued");
  void refreshNuxtData();
  await last().fail();
  await settle();
  const read = last();
  expect(title()).toBe("Shop-Status nicht bekannt");
  page.get("section button").element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await settle();
  expect(last()).toBe(read);
});

it("stays blocked during the read after a refused save when the person is back", async () => {
  const save = await press("Bis heute Abend pausieren");
  page.unmount();
  await flush();
  page = await mountSuspended(Heute, { attachTo: document.body });
  await save.fail();
  await settle();
  const read = last();
  expect(read).not.toBe(save);
  expect(title()).toBe("Shop-Status wird geladen");
  page.get<HTMLElement>("section button").element.click();
  await settle();
  expect(last()).toBe(read);
  await read.answer(paused);
  await settle();
  expect(title()).toBe("Shop pausiert");
});

it("never scrolls to the button that has or gets the focus", async () => {
  const save = await press("Bis heute Abend pausieren");
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  await save.fail();
  await last().answer(open);
  await settle();
  // it never lost the focus
  expect(focus).not.toHaveBeenCalled();
  button("Bis heute Abend pausieren").click();
  await settle();
  await last().answer(pausedUntil);
  await settle();
  expect(focused()).toBe("Shop wieder öffnen");
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  focus.mockRestore();
});

it.each([
  ["the session had ended (401)", (save: SettingsRequest) => save.fail(401)],
  ["the person logged out, then it failed", (save: SettingsRequest) => logOut().then(() => save.fail())],
  ["it failed, then the person logged out", (save: SettingsRequest) => save.fail().then(logOut)],
])("shows no message of a save from before the login: %s", async (_name, end) => {
  const save = await press("Bis heute Abend pausieren");
  page.unmount();
  await flush();
  await end(save);
  await settle();
  expect(useAuthState().value).toEqual({ loggedIn: false });
  logIn();
  await visit(open);
  expect(title()).toBe("Shop ist offen");
  expect(page.text()).not.toContain("Das hat nicht geklappt");
});
it("reads again instead of showing what a save from before the login answers", async () => {
  const save = await press("Bis heute Abend pausieren");
  page.unmount();
  await flush();
  await logOut();
  logIn();
  // meanwhile somebody paused without an end
  await visit(paused);
  const before = last();
  await save.answer(pausedUntil);
  expect(last()).not.toBe(before);
  await last().answer(paused);
  await settle();
  expect(title()).toBe("Shop pausiert");
});

it.each([
  ["fails", (save: SettingsRequest) => save.fail()],
  ["is answered", (save: SettingsRequest) => save.answer(paused)],
])("a save from before the login that %s does not disturb one after it", async (_name, settleOld) => {
  const old = await press("Bis heute Abend pausieren");
  page.unmount();
  await flush();
  await logOut();
  logIn();
  await visit(open);
  const save = await press("Bis heute Abend pausieren");
  await settleOld(old);
  await settle();
  expect(title()).toBe("Shop ist offen");
  expect(focused()).toBe("Bis heute Abend pausieren");
  await save.answer(pausedUntil);
  await settle();
  expect(title()).toBe("Shop pausiert bis 22:00");
});

it("does not claim an unknown state while logging out", async () => {
  useAuthState().value = { loggedIn: false };
  await nextTick();
  expect(title()).toBe("Shop-Status wird geladen");
});

async function logOut() {
  const layout = await mountSuspended(Layout);
  await layout
    .findAll("button")
    .find((b) => b.text().includes("Abmelden"))!
    .trigger("click");
  await flush();
  layout.unmount();
}

/** The opening hours on the card, which stays open on a tablet all day: the table in useOrderingSettings. */
describe("the opening hours", () => {
  const TICK = 20_000;
  const closed: OpeningStatus = {
    open: false,
    reason: "hours",
    next: "17:30 Uhr",
    takesOrders: true,
    validForSeconds: 600,
  };
  const holiday: OpeningStatus = {
    ...closed,
    reason: "holiday",
    next: "Samstag, 02.01. um 17:30 Uhr",
    takesOrders: false,
  };
  const hint = () => page.get("#annahme + p").text();
  const isGreen = () => page.get("section").html().includes("border-success");
  const reads = () => server.requests.filter((r) => r.method === "GET").length;
  const pass = async (ms: number) => (await vi.advanceTimersByTimeAsync(ms), await settle());
  /** The tablet sleeps: its clock goes on, its timers do not. */
  async function sleep(ms: number) {
    vi.setSystemTime(Date.now() + ms);
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
  }
  async function visitWith(change: Partial<ShopSettings>) {
    await visit({ ...open, ...change });
    await settle();
  }

  beforeEach(async () => {
    page.unmount();
    await flush();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  });
  afterEach(() => void vi.useRealTimers());

  it("say open, with a green border, only while guests can order", async () => {
    await visitWith({ opening: serving });
    expect([title(), hint(), isGreen()]).toEqual(["Shop ist offen", "Gäste können online bestellen.", true]);
    page.unmount();
    await visitWith({ opening: { ...serving, takesOrders: false } });
    expect(isGreen()).toBe(false);
  });

  it("say closed, why and until when, without a green border", async () => {
    await visitWith({ opening: holiday, canPauseUntilTonight: false });
    expect(title()).toBe("Heute geschlossen (Feiertag oder Urlaub), öffnet Samstag, 02.01. um 17:30 Uhr");
    expect(isGreen()).toBe(false);
    expect(page.text()).not.toContain("Bis heute Abend pausieren");
    expect(page.text()).not.toContain("Shop ist offen");
  });

  it("never say open when they could not be read, and are asked for again with every tick", async () => {
    await visitWith({ opening: null });
    expect(title()).toBe("Öffnungszeiten nicht bekannt");
    expect(isGreen()).toBe(false);
    // the pause does not depend on them
    expect(button("Bestellungen pausieren").getAttribute("aria-disabled")).toBe("false");
    const before = reads();
    await pass(TICK);
    expect(reads()).toBe(before + 1);
    await last().answer({ ...open, opening: serving });
    await settle();
    expect(title()).toBe("Shop ist offen");
  });

  it("change by themselves, and nothing is asked before", async () => {
    await visitWith({ opening: { ...closed, validForSeconds: 90 } });
    expect(title()).toBe("Geschlossen, öffnet 17:30 Uhr");
    const before = reads();
    await pass(4 * TICK);
    expect(reads()).toBe(before);
    await pass(TICK);
    expect(reads()).toBe(before + 1);
    await last().answer({ ...open, opening: { ...serving, validForSeconds: 90 } });
    await settle();
    expect(title()).toBe("Shop ist offen");
    await pass(5 * TICK);
    await last().answer({ ...open, opening: closed });
    await settle();
    expect(title()).toBe("Geschlossen, öffnet 17:30 Uhr");
  });

  it.each([
    ["fail", true],
    ["hang", false],
  ])("are not known any more a minute after their time when the reads %s", async (_name, fails) => {
    await visitWith({ opening: { ...serving, validForSeconds: 10 } });
    for (let i = 0; i < 4; i++) {
      expect(title()).toBe("Shop ist offen");
      await pass(TICK);
      if (fails) await last().fail(503);
      await settle();
    }
    expect(title()).toBe("Öffnungszeiten nicht bekannt");
  });

  it("are not known when the tablet wakes up, until the answer that is asked for at once", async () => {
    await visitWith({ opening: serving });
    const before = reads();
    await sleep(60_000);
    expect([title(), reads()]).toEqual(["Shop ist offen", before]);
    await sleep(9 * 60 * 60_000);
    expect([title(), reads()]).toEqual(["Öffnungszeiten nicht bekannt", before + 1]);
    await last().answer({ ...open, opening: closed });
    await settle();
    expect(title()).toBe("Geschlossen, öffnet 17:30 Uhr");
  });

  it("do not come from an answer that waited while the tablet slept", async () => {
    await visitWith({ opening: { ...closed, validForSeconds: 10 } });
    await pass(TICK);
    const asked = last();
    await sleep(9 * 60 * 60_000);
    await asked.answer({ ...open, opening: serving });
    await settle();
    expect(title()).toBe("Öffnungszeiten nicht bekannt");
  });

  it("do not trust a clock of the tablet that was set back", async () => {
    await visitWith({ opening: serving });
    const before = reads();
    await sleep(-60 * 60_000);
    expect([title(), reads()]).toEqual(["Öffnungszeiten nicht bekannt", before + 1]);
  });

  it("keep the newer answer when an older one comes late", async () => {
    await visitWith({ opening: serving });
    void refreshNuxtData("settings");
    await settle();
    const older = last();
    void refreshNuxtData("settings");
    await settle();
    expect(last()).not.toBe(older);
    await last().answer({ ...open, opening: closed });
    await older.answer({ ...open, opening: serving });
    await settle();
    expect(title()).toBe("Geschlossen, öffnet 17:30 Uhr");
  });

  it("do not remove the message of a failed save when only their time goes on", async () => {
    await visitWith({ opening: { ...serving, validForSeconds: 50 } });
    await (await press("Bestellungen pausieren")).fail();
    await last().answer({ ...open, opening: { ...serving, validForSeconds: 30 } });
    await pass(2 * TICK);
    await last().answer({ ...open, opening: { ...serving, validForSeconds: 600 } });
    await settle();
    expect(page.text()).toContain("Das hat nicht geklappt");
  });

  it("are not claimed to be on when a pause ends on a closed day", async () => {
    await visitWith({ ...paused, opening: holiday });
    expect(title()).toBe("Shop pausiert");
    expect(hint()).toContain("Auch ohne Pause: Heute geschlossen (Feiertag oder Urlaub)");
    await (await press("Pause beenden")).answer({ ...open, opening: holiday });
    await settle();
    expect(page.text()).toContain("Die Pause ist beendet.");
    expect(page.text()).not.toContain("wieder offen");
  });

  it.each([
    ["a holiday was entered meanwhile", serving, holiday, "Die Pause ist beendet."],
    ["the hours could not be read", serving, null, "Die Pause ist beendet."],
    ["the shop has opened meanwhile", { ...closed, validForSeconds: 600 }, serving, "Shop ist wieder offen."],
  ])("say after a pause what its answer says, not the reading before: %s", async (_name, before, after, message) => {
    await visitWith({ ...paused, opening: before });
    await (await press(before.open ? "Shop wieder öffnen" : "Pause beenden")).answer({ ...open, opening: after });
    await settle();
    expect(page.get("section [role=status]").text()).toBe(message);
  });

  it.each<[string, Partial<ShopSettings>, Partial<ShopSettings>]>([
    ["the hours fail once", { opening: null }, { opening: serving }],
    ["the shop closes", { opening: closed, canPauseUntilTonight: false }, { opening: closed }],
  ])("do not remove the message of a failed save: %s", async (_name, first, second) => {
    const now = { ...open, opening: { ...serving, validForSeconds: 10 } };
    await visitWith(now);
    await (await press("Bestellungen pausieren")).fail();
    await last().answer(now);
    for (const change of [first, second]) {
      const before = last();
      await pass(TICK);
      if (change.opening && last() === before) await pass(600_000);
      await last().answer({ ...open, ...change });
      await settle();
      expect(page.text()).toContain("Das hat nicht geklappt");
    }
    // until the shop is paused after all
    void refreshNuxtData("settings");
    await settle();
    await last().answer({ ...open, ...paused });
    await settle();
    expect(page.text()).not.toContain("Das hat nicht geklappt");
  });

  it("do not remove the message of a failed save when midnight only renames the end of the pause", async () => {
    const until = (pausedUntil: string) => ({ ...open, ...paused, pausedUntil });
    await visitWith(until("morgen 02:00"));
    await (await press("Shop wieder öffnen")).fail();
    await last().answer(until("morgen 02:00"));
    await pass(TICK);
    await last().answer(until("02:00"));
    await settle();
    expect(title()).toBe("Shop pausiert bis 02:00");
    expect(page.text()).toContain("Das hat nicht geklappt");
  });

  it('hand the focus on when they take "Bis heute Abend pausieren" away', async () => {
    await visitWith({ opening: { ...serving, validForSeconds: 10 } });
    button("Bis heute Abend pausieren").focus();
    await pass(TICK);
    await last().answer({ ...open, opening: closed, canPauseUntilTonight: false });
    await settle();
    expect(page.text()).not.toContain("Bis heute Abend pausieren");
    expect(focused()).toBe("Bestellungen pausieren");
  });

  it("are not claimed to be on when a timed pause ends by itself after closing", async () => {
    await visitWith({ ...pausedUntil, afterPause: { open: false, next: "morgen um 17:30 Uhr" } });
    expect(hint()).toContain("Danach gelten wieder die Öffnungszeiten. Nächste Öffnung: morgen um 17:30 Uhr.");
    expect(hint()).not.toContain("öffnet der Shop von selbst");
    await pass(TICK);
    await last().answer({ ...open, opening: { ...closed, next: "morgen um 17:30 Uhr" } });
    await settle();
    expect(page.text()).toContain("Die Pause ist beendet.");
  });
});

/** The list of today's orders: what its polls show when they fail, hang or overtake each other. */
describe("the orders", () => {
  const PATH = "/api/orders/today";
  const order = (customer: string) => ({
    id: customer,
    number: "10001",
    status: "neu",
    customer,
    createdAt: new Date().toISOString(),
    total: 12,
    lines: [],
  });
  const answers = (...customers: string[]) => (server.data[PATH] = () => customers.map(order));
  const fails = (status: number) =>
    (server.data[PATH] = () => new Response("{}", { status, headers: { "content-type": "application/json" } }));
  const warning = () => (page.find("[role=alert]").exists() ? page.get("[role=alert]").text() : null);
  const asked = () => server.calls.filter((call) => call === `GET ${PATH}`).length;
  async function read() {
    void refreshNuxtData("orders");
    await settle();
  }
  /** The next read waits, with the answer of now. */
  async function slowRead() {
    let open = () => {};
    server.hold.set(PATH, new Promise<void>((resolve) => (open = resolve)));
    await read();
    server.hold.clear();
    return async () => (open(), await settle());
  }

  beforeEach(async () => {
    answers("Erika Muster");
    await read();
    expect(page.text()).toContain("Erika Muster");
    expect(warning()).toBeNull();
  });

  it("stay when a poll fails, with a warning until the next one", async () => {
    fails(503);
    await read();
    expect(page.text()).toContain("Erika Muster");
    expect(warning()).toContain("neue fehlen hier vielleicht");
    expect(useAuthState().value?.loggedIn).toBe(true);
    answers("Max Beispiel");
    await read();
    expect(warning()).toBeNull();
    expect(page.text()).toContain("Max Beispiel");
  });

  it("do not stay when this person may not see them any more", async () => {
    fails(403);
    await read();
    expect(page.text()).not.toContain("Erika Muster");
    expect(warning()).toContain("Bestellungen");
  });

  it.each([
    [403, false],
    [503, true],
  ])("take an open question about one of them along when they go (%i)", async (status, stays) => {
    page
      .findAll("button")
      .find((b) => b.text().startsWith("Stornieren"))!
      .element.click();
    await settle();
    const question = () => document.body.textContent!.includes("Bestellung 10001 stornieren?");
    expect(question()).toBe(true);
    fails(status);
    await read();
    await vi.waitFor(() => expect(question()).toBe(stays));
  });

  it("get a warning when a poll hangs, which no other poll replaces", async () => {
    page.unmount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      await visit(open);
      server.hold.set(PATH, new Promise(() => {}));
      const before = asked();
      await vi.advanceTimersByTimeAsync(20_000);
      await settle();
      expect(asked()).toBe(before + 1);
      await vi.advanceTimersByTimeAsync(20_000);
      await settle();
      expect(asked()).toBe(before + 1);
      expect(warning()).toBeNull();
      await vi.advanceTimersByTimeAsync(10_000);
      await settle();
      expect(warning()).toContain("neue fehlen hier vielleicht");
      expect(page.text()).toContain("Erika Muster");
      server.hold.clear();
      await vi.advanceTimersByTimeAsync(10_000);
      await settle();
      expect(asked()).toBe(before + 2);
      expect(warning()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("get no warning from a read that was overtaken and fails late", async () => {
    fails(403);
    const arrive = await slowRead();
    answers("Max Beispiel");
    await read();
    await arrive();
    expect(page.text()).toContain("Max Beispiel");
    expect(warning()).toBeNull();
  });

  it("keep their warning when a read that was overtaken succeeds late", async () => {
    answers("Max Beispiel");
    const arrive = await slowRead();
    fails(503);
    await read();
    await arrive();
    expect(page.text()).not.toContain("Max Beispiel");
    expect(warning()).toContain("neue fehlen hier vielleicht");
  });

  it("are not said to be none when they could not be read", async () => {
    page.unmount();
    fails(503);
    await visit(open);
    await settle();
    expect(warning()).toContain("Bestellungen");
    expect(warning()).not.toContain("neue fehlen");
    expect(page.text()).not.toContain("Keine neuen Bestellungen");
    expect(page.text()).not.toMatch(/Neu\s*\(0\)/);
  });
});
