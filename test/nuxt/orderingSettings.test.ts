import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { computed, defineComponent } from "vue";
import { clearNuxtState, refreshNuxtData, useAuthState, useBranch } from "#imports";
import { useOrderingSettings, type OrderingState } from "../../app/composables/useOrderingSettings";
import type { ShopSettings } from "../../shared/types/backoffice";
import { firstRead, flush, loggedIn, paused, pausedUntil, server, state, type SettingsRequest } from "./server";

/*
 * The ordering card of "Heute" when answers come late: a save waits for the storefronts' cache purge
 * (seconds with a slow storefront), and meanwhile the person switches the branch, leaves or taps again.
 */
const POLL = 20_000;
const { last } = server;
let close: (() => void)[] = [];

vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
afterAll(() => void vi.useRealTimers());

/** the shown branch, "" after a logout */
const branch = computed({
  get: () => useBranch().shown.value,
  set: (id) => (useAuthState().value = id ? loggedIn(id) : { loggedIn: false }),
});
/** Mounts what the page does with the settings; the first read is still open. */
async function open() {
  let ordering!: Awaited<ReturnType<typeof useOrderingSettings>>;
  const Page = defineComponent({
    async setup() {
      ordering = await useOrderingSettings(branch);
      return () => null;
    },
  });
  const mounting = mountSuspended(Page);
  await firstRead(mounting);
  return async () => {
    const page = await mounting;
    close.push(() => page.unmount());
    return {
      ...ordering,
      saving: computed(() => ordering.state.value === "saving"),
      /** taps "Bestellungen pausieren": was anything sent? */
      tap: async () => {
        const sent = server.requests.length;
        void ordering.save({ orderingOpen: false }, "Pausiert.");
        await flush();
        return server.requests.slice(sent).some((r) => r.method === "PATCH");
      },
      message: () => ordering.saveState.value?.message ?? null,
      /** to another page */
      leave: async () => {
        close.pop()!();
        await flush();
      },
      /** what the header does: the server's session, the shown branch, then the page data again; returns that read */
      switchTo: (id: string) => {
        server.branch = id;
        branch.value = id;
        void refreshNuxtData();
        return last();
      },
    };
  };
}

/** Opens the page on Nord. */
async function card(change: Partial<ShopSettings> = {}) {
  const opened = await open();
  await last().answer(change);
  const page = await opened();
  server.requests = [];
  return page;
}

beforeEach(async () => {
  close.forEach((unmount) => unmount());
  close = [];
  await flush();
  clearNuxtState();
  server.reset();
  branch.value = "nord";
});

describe("saving", () => {
  it("shows what the save answers and the message, also when the server cannot be read afterwards", async () => {
    const { settings, save, saving, message } = await card();
    const done = save({ pauseUntilTonight: true }, "Pausiert.");
    expect(saving.value).toBe(true);
    expect(last()).toMatchObject({ method: "PATCH", body: { pauseUntilTonight: true } });
    await last().answer(pausedUntil);
    if (server.requests.length > 1) await last().fail();
    await done;
    expect(settings.value).toEqual(state("nord", pausedUntil));
    expect(message()).toBe("Pausiert.");
    expect(saving.value).toBe(false);
  });

  it("reads again after a refusal (409) and keeps the reason", async () => {
    const { settings, save, saving, message } = await card();
    const done = save({ pauseUntilTonight: true }, "Pausiert.");
    await last().fail();
    await last().answer(paused);
    await done;
    expect(settings.value).toEqual(state("nord", paused));
    expect(message()).toBe("Das hat nicht geklappt");
    expect(saving.value).toBe(false);
  });

  it("is not sure after a failed save until a read has succeeded", async () => {
    const { settings, state: cardState, save, message } = await card();
    const done = save({ pauseUntilTonight: true }, "Pausiert.");
    await last().fail();
    expect(cardState.value).toBe("unconfirmed");
    await last().fail();
    await done;
    // the buttons stay, and with them the focus
    expect(settings.value).toEqual(state("nord"));
    expect(cardState.value).toBe("unconfirmed");
    expect(message()).toBe("Das hat nicht geklappt");
    // the write had gone through after all
    await vi.advanceTimersByTimeAsync(POLL);
    await last().answer(pausedUntil);
    expect(settings.value).toEqual(state("nord", pausedUntil));
    expect(cardState.value).toBe("known");
  });

  it("does not come back to the state from before a failed save after switching away and back", async () => {
    const { state: cardState, save, switchTo } = await card();
    const done = save({ pauseUntilTonight: true }, "Pausiert.");
    const patch = last();
    switchTo("sued");
    await patch.fail();
    await switchTo("nord").fail();
    await done;
    expect(cardState.value).toBe("unconfirmed");
  });

  it("keeps what a save answered while the person was on a branch that never answered", async () => {
    const { settings, save, switchTo } = await card();
    const done = save({ pauseUntilTonight: true }, "Pausiert.");
    const patch = last();
    switchTo("sued");
    await patch.answer(pausedUntil);
    await done;
    // "offen" here would let a tap replace the timed pause by one without an end
    switchTo("nord");
    expect(settings.value).toEqual(state("nord", pausedUntil));
  });
});

/* The table in useOrderingSettings.ts, row by row: how the card gets there, its state, and whether a tap writes. */
describe("a tap writes only in the state known", () => {
  type Card = Awaited<ReturnType<typeof card>>;
  const failSave = async (page: Card) => {
    void page.save({ pauseUntilTonight: true }, "Pausiert.");
    await last().fail();
    expect(last().method).toBe("GET");
  };
  /** another tab switches to Süd, then the person taps here */
  const tapElsewhere = async (page: Card) => {
    server.branch = "sued";
    void page.save({ orderingOpen: false }, "Pausiert.");
    await last().answer({});
    expect(page.settings.value).toEqual(state("nord"));
  };
  const comeBack = async (page: Card) => {
    await page.leave();
    return open();
  };
  const rows: [string, OrderingState, boolean, (page: Card) => Promise<unknown>][] = [
    ["read", "known", true, async () => {}],
    ["branch switch, not read yet", "unknown", false, async (page) => void page.switchTo("sued")],
    ["branch switch, read", "known", true, (page) => page.switchTo("sued").answer({})],
    ["branch switch, read failed", "unknown", false, (page) => page.switchTo("sued").fail()],
    [
      "branch switch, read failed, poll answered",
      "known",
      true,
      async (page) => {
        await page.switchTo("sued").fail();
        await vi.advanceTimersByTimeAsync(POLL);
        await last().answer({});
      },
    ],
    [
      "branch switch and back before the other branch answered",
      "known",
      true,
      async (page) => {
        page.switchTo("sued");
        page.switchTo("nord");
      },
    ],
    [
      "save failed, branch switch and back before the other branch answered",
      "unconfirmed",
      false,
      async (page) => {
        await failSave(page);
        page.switchTo("sued");
        page.switchTo("nord");
      },
    ],
    [
      "save failed, read again when another tab had switched the branch",
      "elsewhere",
      false,
      async (page) => {
        void page.save({ pauseUntilTonight: true }, "Pausiert.");
        const patch = last();
        server.branch = "sued";
        await patch.fail();
        await last().answer({});
      },
    ],
    ["another tab had switched the branch before the tap", "elsewhere", false, tapElsewhere],
    [
      "another tab had switched the branch, and back until the next poll",
      "known",
      true,
      async (page) => {
        await tapElsewhere(page);
        server.branch = "nord";
        await vi.advanceTimersByTimeAsync(POLL);
        await last().answer({});
      },
    ],
    [
      "another tab had switched the branch, still so at the next poll",
      "elsewhere",
      false,
      async (page) => {
        await tapElsewhere(page);
        await vi.advanceTimersByTimeAsync(POLL);
        await last().answer({});
      },
    ],
    [
      "branch picked, not confirmed yet",
      "unknown",
      false,
      async () => {
        useBranch().picked.value = "sued";
        await vi.advanceTimersByTimeAsync(POLL);
      },
    ],
    ["save on its way", "saving", false, async (page) => void page.save({ pauseUntilTonight: true }, "Pausiert.")],
    [
      "save answered",
      "known",
      true,
      async (page) => {
        void page.save({ pauseUntilTonight: true }, "Pausiert.");
        await last().answer(pausedUntil);
      },
    ],
    ["save failed, not read again yet", "unconfirmed", false, failSave],
    ["save failed, read again", "known", true, (page) => failSave(page).then(() => last().answer(pausedUntil))],
    ["save failed, reading again failed", "unconfirmed", false, (page) => failSave(page).then(() => last().fail())],
    [
      "save failed, reading again failed, the next poll too",
      "unconfirmed",
      false,
      async (page) => {
        await failSave(page);
        await last().fail();
        await vi.advanceTimersByTimeAsync(POLL);
        await last().fail();
      },
    ],
    [
      "save failed, reading again failed, poll answered",
      "known",
      true,
      async (page) => {
        await failSave(page);
        await last().fail();
        await vi.advanceTimersByTimeAsync(POLL);
        await last().answer(pausedUntil);
      },
    ],
    [
      "save failed, switched away and back, not read yet",
      "unknown",
      false,
      async (page) => {
        await failSave(page);
        await page.switchTo("sued").answer({});
        page.switchTo("nord");
      },
    ],
    [
      "back on the page while the save is on its way",
      "saving",
      false,
      async (page) => {
        void page.save({ pauseUntilTonight: true }, "Pausiert.");
        return (await comeBack(page))();
      },
    ],
    [
      "back on the page after a failed save, read failed",
      "unknown",
      false,
      async (page) => {
        await failSave(page);
        const opened = await comeBack(page);
        await last().fail();
        return opened();
      },
    ],
    ["logout", "unknown", false, async () => void (branch.value = "")],
  ];
  it.each(rows)("%s: %s, writes: %s", async (_name, expected, writes, bring) => {
    const first = await card();
    const page = ((await bring(first)) as Card | undefined) ?? first;
    const reached = page.state?.value;
    expect(await page.tap()).toBe(writes);
    expect(reached).toBe(expected);
  });
});

describe("the error message", () => {
  it("goes when a later read ends the doubt", async () => {
    const { save, message } = await card();
    void save({ pauseUntilTonight: true }, "Pausiert.");
    await last().fail();
    await last().fail();
    expect(message()).toBe("Das hat nicht geklappt");
    await vi.advanceTimersByTimeAsync(POLL);
    await last().answer(pausedUntil);
    expect(message()).toBeNull();
  });

  it("goes when the branch is read again later", async () => {
    const { save, message, switchTo } = await card();
    void save({ pauseUntilTonight: true }, "Pausiert.");
    await last().fail();
    await last().answer(paused);
    expect(message()).toBe("Das hat nicht geklappt");
    await switchTo("sued").answer({});
    await switchTo("nord").answer({});
    expect(message()).toBeNull();
  });

  it("stays while the polls of a timed pause bring nothing new", async () => {
    const { save, message } = await card(pausedUntil);
    void save({ orderingOpen: true }, "Offen.");
    await last().fail();
    await last().answer(pausedUntil);
    await vi.advanceTimersByTimeAsync(POLL);
    await last().answer(pausedUntil);
    expect(message()).toBe("Das hat nicht geklappt");
  });
});

it("a save without an answer ends as a failed one, and the settings are read again", async () => {
  const { settings, save, saving, message } = await card();
  const done = save({ pauseUntilTonight: true }, "Pausiert.");
  const patch = last();
  await vi.advanceTimersByTimeAsync(29_000);
  expect(saving.value).toBe(true);
  await vi.advanceTimersByTimeAsync(1_000);
  await flush();
  expect(saving.value).toBe(false);
  expect(message()).toBe("Das hat nicht geklappt");
  expect(last()).not.toBe(patch);
  // the write had gone through after all
  await last().answer(pausedUntil);
  await done;
  expect(settings.value).toEqual(state("nord", pausedUntil));
});

describe("switching the branch while a save waits", () => {
  it("never shows the answer on the other branch", async () => {
    const { settings, save, switchTo } = await card();
    const done = save({ orderingOpen: false }, "Pausiert.");
    const patch = last();
    await switchTo("sued").answer({});
    await patch.answer(paused);
    expect(settings.value).toEqual(state("sued"));
    await last().answer({});
    await done;
    expect(settings.value).toEqual(state("sued"));
  });

  it.each([
    ["its message", "Pausiert.", (patch: SettingsRequest) => patch.answer(paused)],
    ["a refusal", "Das hat nicht geklappt", (patch: SettingsRequest) => patch.fail()],
  ])("shows neither the wait nor %s on the other branch, but still on its own", async (_name, text, settle) => {
    const { save, saving, message, switchTo } = await card();
    const done = save({ orderingOpen: false }, "Pausiert.");
    const patch = last();
    await switchTo("sued").answer({});
    expect(saving.value).toBe(false);
    expect(message()).toBeNull();
    await settle(patch);
    await last().answer({});
    await done;
    expect(message()).toBeNull();
    // not paused, so the refusal still holds
    await switchTo("nord").answer({});
    expect(message()).toBe(text);
  });

  it("leaves a save on the other branch alone", async () => {
    const { settings, save, saving, switchTo } = await card();
    const first = save({ orderingOpen: false }, "Pausiert.");
    const north = last();
    await switchTo("sued").answer({});
    const second = save({ pauseUntilTonight: true }, "Bis heute Abend.");
    const south = last();
    await north.answer(paused);
    const before = last();
    expect(saving.value).toBe(true);
    await south.answer(pausedUntil);
    const after = last();
    // read before the save on this branch, answered after it
    await after.answer(pausedUntil);
    await before.answer({});
    await Promise.all([first, second]);
    expect(settings.value).toEqual(state("sued", pausedUntil));
    expect(saving.value).toBe(false);
  });
});

describe("a page load from before the write", () => {
  it("is not shown after switching away and back", async () => {
    const { settings, save, saving, switchTo } = await card();
    const done = save({ orderingOpen: false }, "Pausiert.");
    const patch = last();
    await switchTo("sued").answer({});
    const pageLoad = switchTo("nord");
    await flush();
    expect(saving.value).toBe(true);
    // the state from before the save may be out of date by now
    expect(settings.value).toBeUndefined();
    await patch.answer(paused);
    await pageLoad.answer({});
    await done;
    expect(settings.value).toEqual(state("nord", paused));
  });

  it("does not win over a tap made while it was still running", async () => {
    const { settings, save, switchTo } = await card();
    const pageLoad = switchTo("sued");
    const done = save({ orderingOpen: false }, "Pausiert.");
    const patch = last();
    await patch.answer(paused);
    if (last() !== patch) await last().answer(paused);
    await pageLoad.answer({});
    await done;
    expect(settings.value).toEqual(state("sued", paused));
  });
});

describe("leaving the page while a save runs", () => {
  it("waits for the save when the person is back before it is done, then shows its state", async () => {
    const first = await card();
    const done = first.save({ pauseUntilTonight: true }, "Pausiert.");
    const patch = last();
    await first.leave();
    const opened = await open();
    // the write is not through yet: a read now gets the old state
    if (last() !== patch) await last().answer({});
    const back = await opened();
    expect(back.settings.value).toBeUndefined();
    expect(back.saving.value).toBe(true);
    await patch.answer(pausedUntil);
    if (last() !== patch) await last().answer(pausedUntil);
    await done;
    expect(back.settings.value).toEqual(state("nord", pausedUntil));
    expect(back.saving.value).toBe(false);
    expect(back.message()).toBe("Pausiert.");
  });

  it("reads again and says so when that save is refused", async () => {
    const first = await card();
    const done = first.save({ pauseUntilTonight: true }, "Pausiert.");
    const patch = last();
    await first.leave();
    const opened = await open();
    if (last() !== patch) await last().answer({});
    const back = await opened();
    await patch.fail();
    expect(last()).not.toBe(patch);
    await last().answer(paused);
    await done;
    expect(back.settings.value).toEqual(state("nord", paused));
    expect(back.message()).toBe("Das hat nicht geklappt");
  });

  it("reads anew when the person is back after it, however long ago that was", async () => {
    const first = await card();
    const done = first.save({ orderingOpen: false }, "Pausiert.");
    const patch = last();
    await first.leave();
    await patch.answer(paused);
    if (last() !== patch) await last().answer(paused);
    await done;
    // meanwhile somebody opened the shop again
    const before = server.requests.length;
    const opened = await open();
    expect(server.requests).toHaveLength(before + 1);
    await last().answer({});
    const back = await opened();
    expect(back.settings.value).toEqual(state("nord"));
  });

  it("does not repeat a message that was seen", async () => {
    const first = await card();
    const done = first.save({ orderingOpen: false }, "Pausiert.");
    await last().fail();
    await last().answer({});
    await done;
    await first.leave();
    const back = await card();
    expect(back.message()).toBeNull();
  });
});

describe("an answer for another branch than the shown one", () => {
  it("is not shown: another tab switched the session", async () => {
    const { settings, message } = await card(pausedUntil);
    server.branch = "sued";
    await vi.advanceTimersByTimeAsync(POLL);
    await last().answer({});
    expect(settings.value).toEqual(state("nord", pausedUntil));
    expect(message()).toBeNull();
  });

  it("does not keep the old branch's state either when the new one cannot be loaded", async () => {
    const { settings, switchTo } = await card(paused);
    await switchTo("sued").fail();
    expect(settings.value).toBeUndefined();
  });
});

describe("while a timed pause is shown", () => {
  it("opens by itself once the server says so", async () => {
    const { settings, message } = await card(pausedUntil);
    await vi.advanceTimersByTimeAsync(POLL);
    await last().answer(pausedUntil);
    expect(message()).toBeNull();
    await vi.advanceTimersByTimeAsync(POLL);
    await last().answer({});
    expect(settings.value).toEqual(state("nord"));
    expect(message()).toBe("Shop ist wieder offen.");
    await vi.advanceTimersByTimeAsync(3 * POLL);
    expect(server.requests).toHaveLength(2);
  });

  it("lets a slow read finish", async () => {
    const { settings, switchTo } = await card();
    const read = switchTo("sued");
    await vi.advanceTimersByTimeAsync(POLL + 5_000);
    expect(last()).toBe(read);
    await read.answer({});
    expect(settings.value).toEqual(state("sued"));
  });

  it.each([
    ["without an answer", 0],
    ["that failed once and then got no answer", 502],
  ])("gives up a read %s and asks again", async (_name, status) => {
    const { settings, loading, switchTo } = await card();
    const read = switchTo("sued");
    // ofetch repeats a read once by itself
    if (status) await read.fail(status);
    const sent = server.requests.length;
    await vi.advanceTimersByTimeAsync(29_000);
    expect(loading.value).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(loading.value).toBe(false);
    expect(settings.value).toBeUndefined();
    expect(server.requests).toHaveLength(sent);
    await vi.advanceTimersByTimeAsync(POLL);
    expect(server.requests).toHaveLength(sent + 1);
    await last().answer({});
    expect(settings.value).toEqual(state("sued"));
  });

  it("asks again for settings that could not be read", async () => {
    const { settings, message, switchTo } = await card();
    await switchTo("sued").fail();
    await vi.advanceTimersByTimeAsync(POLL);
    await last().answer({});
    expect(settings.value).toEqual(state("sued"));
    expect(message()).toBeNull();
  });

  it.each([
    ["while the shop is open", {}],
    ["during a pause without an end", paused],
  ])("asks for nothing %s", async (_name, change) => {
    await card(change);
    await vi.advanceTimersByTimeAsync(3 * POLL);
    expect(server.requests).toEqual([]);
  });

  it("keeps the pause when the server does not answer", async () => {
    const { settings } = await card(pausedUntil);
    await vi.advanceTimersByTimeAsync(POLL);
    await last().fail();
    expect(settings.value).toEqual(state("nord", pausedUntil));
  });

  it("a tap wins over an answer that was on its way", async () => {
    const { settings, save } = await card(pausedUntil);
    await vi.advanceTimersByTimeAsync(POLL);
    const poll = last();
    const done = save({ orderingOpen: true }, "Offen.");
    await last().answer({});
    await last().answer({});
    await done;
    await poll.answer(pausedUntil);
    expect(settings.value).toEqual(state("nord"));
  });

  it("does not say so for the branch the person switched to meanwhile", async () => {
    const { settings, message, switchTo } = await card(pausedUntil);
    await vi.advanceTimersByTimeAsync(POLL);
    const poll = last();
    const pageLoad = switchTo("sued");
    await poll.answer({});
    await pageLoad.answer({});
    expect(settings.value).toEqual(state("sued"));
    expect(message()).toBeNull();
  });
});
