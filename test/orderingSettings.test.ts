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
const { useOrderingSettings } = await import("../app/composables/useOrderingSettings");

function card(change: Partial<ShopSettings> = {}) {
  const settings = vue.ref<ShopSettings | undefined>(state("nord", change));
  const branch = vue.ref("nord");
  const ordering = useOrderingSettings(settings, branch);
  /** what the header does: the server's session, the shown branch, then the page data again */
  const switchTo = (id: string, loaded: Partial<ShopSettings> = {}) => {
    serverBranch = id;
    branch.value = id;
    settings.value = state(id, loaded);
  };
  return { settings, ...ordering, message: () => ordering.saveState.value?.message ?? null, switchTo };
}
const last = () => requests.at(-1)!;

beforeEach(() => {
  unmount.forEach((hook) => hook());
  unmount = [];
  requests = [];
  serverBranch = "nord";
});

describe("saving", () => {
  it("shows the answer of the save without asking again", async () => {
    const { settings, save, saving, message } = card();
    const done = save({ pauseUntilTonight: true }, "Pausiert.");
    expect(saving.value).toBe(true);
    expect(last()).toMatchObject({ method: "PATCH", body: { pauseUntilTonight: true } });
    await last().answer(pausedUntil);
    await done;
    expect(settings.value).toEqual(state("nord", pausedUntil));
    expect(message()).toBe("Pausiert.");
    expect(saving.value).toBe(false);
    expect(requests).toHaveLength(1);
  });

  it("reads the state again after a refusal (409) and keeps the reason", async () => {
    const { settings, save, saving, message } = card();
    const done = save({ pauseUntilTonight: true }, "Pausiert.");
    await last().fail();
    expect(last().method).toBe("GET");
    expect(saving.value).toBe(true);
    await last().answer(paused);
    await done;
    expect(settings.value).toEqual(state("nord", paused));
    expect(message()).toBe("Das hat nicht geklappt");
    expect(saving.value).toBe(false);
  });

  it("keeps the state when the server does not answer at all", async () => {
    const { settings, save, saving } = card(pausedUntil);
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
    const { settings, save, switchTo } = card();
    const done = save({ orderingOpen: false }, "Pausiert.");
    const patch = last();
    switchTo("sued");
    await patch.answer(paused);
    expect(settings.value).toEqual(state("sued"));
    if (last() !== patch) await last().answer({});
    await done;
    expect(settings.value).toEqual(state("sued"));
  });

  it("never shows its message or the wait on the other branch, but still on its own", async () => {
    const { save, saving, message, switchTo } = card();
    const done = save({ orderingOpen: false }, "Pausiert.");
    const patch = last();
    switchTo("sued");
    expect(saving.value).toBe(false);
    expect(message()).toBeNull();
    await patch.answer(paused);
    if (last() !== patch) await last().answer({});
    await done;
    expect(message()).toBeNull();
    switchTo("nord", paused);
    expect(message()).toBe("Pausiert.");
  });

  it("never shows a refusal on the other branch either", async () => {
    const { settings, save, message, switchTo } = card();
    const done = save({ pauseUntilTonight: true }, "Pausiert.");
    const patch = last();
    switchTo("sued");
    await patch.fail();
    if (last() !== patch) await last().answer({});
    await done;
    expect(settings.value).toEqual(state("sued"));
    expect(message()).toBeNull();
  });

  it("does not show the state read after a refusal when the branch changed during that read", async () => {
    const { settings, save, switchTo } = card();
    const done = save({ pauseUntilTonight: true }, "Pausiert.");
    await last().fail();
    const read = last();
    switchTo("sued");
    await read.answer(paused);
    await done;
    expect(settings.value).toEqual(state("sued"));
  });

  it("reads again when the person is back before the answer: the page may have loaded the old state", async () => {
    const { settings, save, saving, switchTo } = card();
    const done = save({ orderingOpen: false }, "Pausiert.");
    const patch = last();
    switchTo("sued");
    switchTo("nord");
    expect(saving.value).toBe(true);
    await patch.answer(paused);
    expect(last().method).toBe("GET");
    await last().answer(paused);
    await done;
    expect(settings.value).toEqual(state("nord", paused));
  });

  it("leaves a save on the other branch alone", async () => {
    const { settings, save, saving, switchTo } = card();
    const first = save({ orderingOpen: false }, "Pausiert.");
    const north = last();
    switchTo("sued");
    const second = save({ pauseUntilTonight: true }, "Bis heute Abend.");
    const south = last();
    await north.answer(paused);
    const read = last();
    expect(saving.value).toBe(true);
    await south.answer(pausedUntil);
    await second;
    // read before the save on this branch, answered after it
    if (read !== south) await read.answer({});
    await first;
    expect(settings.value).toEqual(state("sued", pausedUntil));
    expect(saving.value).toBe(false);
  });
});

describe("while a timed pause is shown", () => {
  it("opens by itself once the server says so", async () => {
    const { settings, message } = card(pausedUntil);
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
    card(change);
    await vi.advanceTimersByTimeAsync(3 * POLL);
    expect(requests).toEqual([]);
  });

  it("keeps the pause when the server does not answer", async () => {
    const { settings } = card(pausedUntil);
    await vi.advanceTimersByTimeAsync(POLL);
    await last().fail();
    expect(settings.value).toEqual(state("nord", pausedUntil));
  });

  it("a tap wins over an answer that was on its way", async () => {
    const { settings, save } = card(pausedUntil);
    await vi.advanceTimersByTimeAsync(POLL);
    const poll = last();
    const done = save({ orderingOpen: true }, "Offen.");
    await poll.answer(pausedUntil);
    await last().answer({});
    await done;
    expect(settings.value).toEqual(state("nord"));

    // the other order: the answer comes after the save is through
    const pausing = save({ pauseUntilTonight: true }, "Pausiert.");
    await last().answer(pausedUntil);
    await pausing;
    await vi.advanceTimersByTimeAsync(POLL);
    const late = last();
    const reopening = save({ orderingOpen: true }, "Offen.");
    await last().answer({});
    await reopening;
    await late.answer(pausedUntil);
    expect(settings.value).toEqual(state("nord"));
  });

  it("does not show an answer of the branch left meanwhile", async () => {
    const { settings, message, switchTo } = card(pausedUntil);
    await vi.advanceTimersByTimeAsync(POLL);
    const poll = last();
    switchTo("sued", paused);
    await poll.answer({});
    expect(settings.value).toEqual(state("sued", paused));
    expect(message()).toBeNull();
  });

  it("does not say the shop reopened when the answer is the other branch's", async () => {
    const { settings, message } = card(pausedUntil);
    // another tab switched the session; this page still shows Nord
    serverBranch = "sued";
    await vi.advanceTimersByTimeAsync(POLL);
    await last().answer({});
    expect(settings.value).toEqual(state("nord", pausedUntil));
    expect(message()).toBeNull();
  });
});
