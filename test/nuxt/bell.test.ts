import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "#imports";
import { useBell } from "../../app/composables/useBell";

/** The tables at useBell, with an `AudioContext` that obeys the rules of one browser. */
type Browser = "Safari" | "Chromium";
let browser: Browser;
/** inside of an event that the browser takes for the tap of a person */
let isTap = false;
let hadTap = false;
let contexts: Audio[] = [];
const note = vi.fn();
const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
class Audio extends EventTarget {
  state = "suspended";
  currentTime = 0;
  /** notes that would ring as soon as it runs again */
  late = 0;
  constructor() {
    super();
    contexts.push(this);
  }
  become(state: string) {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
  resume() {
    // Safari never answers one that nobody has tapped for
    if (!(isTap || (browser === "Chromium" && hadTap))) return new Promise<void>(() => {});
    return Promise.resolve().then(() => this.become("running"));
  }
  close = async () => {};
  private node = () => ({
    connect: (next: unknown) => next,
    disconnect: () => this.late--,
    gain: param,
    frequency: param,
    stop() {},
    start: () => {
      note();
      this.late++;
    },
  });
  createOscillator = this.node;
  createGain = this.node;
}

let page: Awaited<ReturnType<typeof mountSuspended>> | undefined;
let bell: ReturnType<typeof useBell>;
const settle = () => new Promise((resolve) => setTimeout(resolve));
async function open() {
  const setup = () => ((bell = useBell()), () => h("p"));
  page = await mountSuspended(defineComponent({ setup }), { route: false });
  await settle();
}
/** a finger: browsers count it when it is lifted */
async function tap() {
  document.dispatchEvent(new Event("pointerdown"));
  isTap = hadTap = true;
  document.dispatchEvent(new Event("pointerup"));
  document.dispatchEvent(new Event("click"));
  isTap = false;
  await settle();
}
async function press() {
  isTap = hadTap = true;
  document.dispatchEvent(new Event("keydown"));
  isTap = false;
  await settle();
}
/** the notes that are heard */
function heard() {
  note.mockClear();
  bell.ring("order");
  return note.mock.calls.length;
}

beforeEach(() => {
  browser = "Safari";
  hadTap = false;
  contexts = [];
  localStorage.clear();
  Object.defineProperty(window, "AudioContext", { value: Audio, configurable: true });
  Object.defineProperty(navigator, "userActivation", {
    get: () => ({ hasBeenActive: hadTap, isActive: isTap }),
    configurable: true,
  });
});
afterEach(() => {
  page?.unmount();
  page = undefined;
  Reflect.deleteProperty(window, "AudioContext");
  Reflect.deleteProperty(navigator, "userActivation");
  localStorage.clear();
});

describe("the bell", () => {
  it.each<[string, () => Promise<void>]>([
    ["tap", tap],
    ["key", press],
  ])(
    "Safari, a tap on an earlier page: it asks until a %s on this one, and rings for nothing gone by",
    async (_n, touch) => {
      hadTap = true;
      await open();
      expect(contexts[0]!.state).toBe("suspended");
      expect(bell.needsTap.value).toBe(true);
      expect(heard()).toBe(0);
      await touch();
      expect(contexts).toHaveLength(1);
      expect(bell.needsTap.value).toBe(false);
      expect(contexts[0]!.late).toBe(0);
      expect(heard()).toBe(2);
    },
  );
  it("Chromium, a tap on an earlier page: it rings without another one", async () => {
    browser = "Chromium";
    hadTap = true;
    await open();
    expect(bell.needsTap.value).toBe(false);
    expect(heard()).toBe(2);
  });
  it.each<Browser>(["Safari", "Chromium"])("%s, never tapped: it asks for the tap, then it rings", async (name) => {
    browser = name;
    await open();
    expect(bell.needsTap.value).toBe(true);
    expect(heard()).toBe(0);
    await tap();
    expect(bell.needsTap.value).toBe(false);
    expect(heard()).toBe(2);
  });
  it.each(["suspended", "interrupted"])("%s after a call: it asks again, and the next tap wakes it", async (state) => {
    await open();
    await tap();
    expect(heard()).toBe(2);
    contexts[0]!.become(state);
    expect(bell.needsTap.value).toBe(true);
    expect(contexts[0]!.late).toBe(0);
    expect(heard()).toBe(0);
    await tap();
    expect(contexts).toHaveLength(1);
    expect(bell.needsTap.value).toBe(false);
    expect(contexts[0]!.late).toBe(0);
    expect(heard()).toBe(2);
  });
  it("a browser without sound: no hint, because no tap helps, and no error", async () => {
    Reflect.deleteProperty(window, "AudioContext");
    await open();
    expect(bell.needsTap.value).toBe(false);
    await tap();
    expect(bell.needsTap.value).toBe(false);
    expect(heard()).toBe(0);
  });
  it("switched off: neither sound nor hint, whatever the browser does; switched on it rings", async () => {
    localStorage.setItem("sb-order-sound", "0");
    await open();
    await tap();
    expect(contexts).toHaveLength(0);
    expect(bell.needsTap.value).toBe(false);
    expect(heard()).toBe(0);
    // the switch is tapped: what wakes it comes in the same tap
    isTap = true;
    bell.soundOn.value = true;
    await Promise.resolve();
    isTap = false;
    await settle();
    expect(bell.needsTap.value).toBe(false);
    expect(heard()).toBe(2);
    bell.soundOn.value = false;
    await settle();
    contexts[0]!.become("suspended");
    expect(bell.needsTap.value).toBe(false);
    bell.soundOn.value = true;
    await settle();
    expect(bell.needsTap.value).toBe(true);
  });
});
