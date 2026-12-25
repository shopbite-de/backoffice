import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as vue from "vue";
import type { ShopSettings } from "../shared/types/backoffice";

/*
 * The ordering card of "Heute" when answers come late: a save waits for the storefronts' cache purge
 * (seconds with a slow storefront), and meanwhile the person switches the branch or taps again.
 * The fake server answers a request only when the test says so, for the branch active when it was sent.
 */
interface Request {
  method: string;
  body?: unknown;
  /** the branch the server's session had when the request came in */
  channel: string;
  answer: (settings: Partial<ShopSettings>) => Promise<void>;
  fail: () => Promise<void>;
}
const POLL = 20_000;
let requests: Request[] = [];
let serverBranch = "nord";
let unmount: (() => void)[] = [];
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const state = (channelId: string, change: Partial<ShopSettings> = {}): ShopSettings => ({
  channelId,
  orderingOpen: true,
  pausedUntil: null,
  canPauseUntilTonight: true,
  shippingMethods: [],
  ...change,
});
const paused = { orderingOpen: false, canPauseUntilTonight: false };
const pausedUntil = { ...paused, pausedUntil: "22:00" };

vi.useFakeTimers();
afterAll(() => void vi.useRealTimers());
for (const name of ["ref", "computed", "reactive"] as const) vi.stubGlobal(name, vue[name]);
vi.stubGlobal("onMounted", (hook: () => void) => hook());
vi.stubGlobal("onBeforeUnmount", (hook: () => void) => unmount.push(hook));
vi.stubGlobal("errorMessage", () => "Das hat nicht geklappt");
vi.stubGlobal("useSaveState", (await import("../app/composables/useSaveState")).useSaveState);
vi.stubGlobal(
  "useBackofficeApi",
  () =>
    (_url: string, { method = "GET", body }: { method?: string; body?: unknown } = {}) =>
      new Promise((resolve, reject) => {
        const channel = serverBranch;
        requests.push({
          method,
          body,
          channel,
          answer: (change) => (resolve(state(channel, change)), flush()),
          fail: () => (reject(new Error("502")), flush()),
        });
      }),
);
/** Nuxt's useAsyncData as far as it matters here: the read started last wins, a failed one leaves no data. */
let refreshPage: () => Promise<void>;
vi.stubGlobal("useAsyncData", (_key: string, load: () => Promise<ShopSettings | undefined>) => {
  const data = vue.shallowRef<ShopSettings>();
  let latest: Promise<void> | undefined;
  const refresh = (): Promise<void> => {
    const read: Promise<void> = Promise.resolve(load())
      .catch(() => undefined)
      .then((value) => (read === latest ? void (data.value = value) : latest));
    return (latest = read);
  };
  refreshPage = refresh;
  return Object.assign(refresh(), { data, refresh });
});
const { useOrderingSettings } = await import("../app/composables/useOrderingSettings");

/** Opens the page on Nord. */
async function card(change: Partial<ShopSettings> = {}) {
  const branch = vue.ref("nord");
  const opening = useOrderingSettings(branch);
  await last().answer(change);
  const ordering = await opening;
  requests = [];
  return {
    ...ordering,
    message: () => ordering.saveState.value?.message ?? null,
    /** what the header does: the server's session, the shown branch, then the page data again; returns that read */
    switchTo: (id: string) => {
      serverBranch = id;
      branch.value = id;
      void refreshPage();
      return last();
    },
  };
}
const last = () => requests.at(-1)!;

beforeEach(() => {
  unmount.forEach((hook) => hook());
  unmount = [];
  requests = [];
  serverBranch = "nord";
});

describe("saving", () => {
  it("reads what is set after the write and shows the message", async () => {
    const { settings, save, saving, message } = await card();
    const done = save({ pauseUntilTonight: true }, "Pausiert.");
    expect(saving.value).toBe(true);
    expect(last()).toMatchObject({ method: "PATCH", body: { pauseUntilTonight: true } });
    await last().answer(pausedUntil);
    expect(last().method).toBe("GET");
    expect(saving.value).toBe(true);
    await last().answer(pausedUntil);
    await done;
    expect(settings.value).toEqual(state("nord", pausedUntil));
    expect(message()).toBe("Pausiert.");
    expect(saving.value).toBe(false);
  });

  it("does the same after a refusal (409) and keeps the reason", async () => {
    const { settings, save, saving, message } = await card();
    const done = save({ pauseUntilTonight: true }, "Pausiert.");
    await last().fail();
    await last().answer(paused);
    await done;
    expect(settings.value).toEqual(state("nord", paused));
    expect(message()).toBe("Das hat nicht geklappt");
    expect(saving.value).toBe(false);
  });

  it("keeps the state when the server does not answer at all", async () => {
    const { settings, save, saving } = await card(pausedUntil);
    const done = save({ orderingOpen: true }, "Offen.");
    await last().fail();
    await last().fail();
    await done;
    expect(settings.value).toEqual(state("nord", pausedUntil));
    expect(saving.value).toBe(false);
  });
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
    ["its message", "Pausiert.", (patch: Request) => patch.answer(paused)],
    ["a refusal", "Das hat nicht geklappt", (patch: Request) => patch.fail()],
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
    await switchTo("nord").answer(paused);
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
  it("does not win when it lands during the read after the save", async () => {
    const { settings, save, saving, switchTo } = await card();
    const done = save({ orderingOpen: false }, "Pausiert.");
    const patch = last();
    await switchTo("sued").answer({});
    const pageLoad = switchTo("nord");
    expect(saving.value).toBe(true);
    await patch.answer(paused);
    const reread = last();
    expect(reread).not.toBe(pageLoad);
    await pageLoad.answer({});
    await reread.answer(paused);
    await done;
    expect(settings.value).toEqual(state("nord", paused));
  });

  it("does not win when it lands after the read after the save", async () => {
    const { settings, save, switchTo } = await card();
    const done = save({ orderingOpen: false }, "Pausiert.");
    const patch = last();
    await switchTo("sued").answer({});
    const pageLoad = switchTo("nord");
    await patch.answer(paused);
    await last().answer(paused);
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

describe("an answer for another branch than the shown one", () => {
  it("is not shown: another tab switched the session", async () => {
    const { settings, message } = await card(pausedUntil);
    serverBranch = "sued";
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
    expect(requests).toHaveLength(2);
  });

  it.each([
    ["while the shop is open", {}],
    ["during a pause without an end", paused],
  ])("asks for nothing %s", async (_name, change) => {
    await card(change);
    await vi.advanceTimersByTimeAsync(3 * POLL);
    expect(requests).toEqual([]);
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
