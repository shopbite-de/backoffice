import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, expect, it } from "vitest";
import { clearNuxtState, nextTick, useAuthState } from "#imports";
import Heute from "../../app/pages/index.vue";
import type { ShippingMethodLeadTime, ShopSettings } from "../../shared/types/backoffice";
import { firstRead, flush, paused, pausedUntil, server, type SettingsRequest } from "./server";

/* The keyboard focus on the ordering card: whoever presses Enter twice must not hit another button. */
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

async function visit(change: Partial<ShopSettings>) {
  const mounting = mountSuspended(Heute, { attachTo: document.body });
  await firstRead(mounting);
  await last().answer(change);
  page = await mounting;
}

beforeEach(async () => {
  clearNuxtState();
  server.reset();
  useAuthState().value = {
    loggedIn: true,
    username: "theke",
    name: "Theke",
    role: "personal",
    capabilities: ["orders", "settings"],
    restaurant: "Mein Restaurant",
    channels: [{ id: "nord", name: "Nord" }],
    channelId: "nord",
  };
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
