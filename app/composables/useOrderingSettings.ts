import type { ShopSettings } from "#shared/types/backoffice";
import type { SaveState } from "./useSaveState";

export type SettingsChange = { orderingOpen?: boolean; pauseUntilTonight?: true; leadTimes?: Record<string, number> };

/**
 * The settings behind the ordering card of "Heute": loads and saves them and follows a timed pause to its end.
 *
 * A save can take seconds (it waits for the storefronts), and meanwhile the person may switch the branch or leave
 * the page. The card is always in exactly one state, for the chosen branch, and only "known" lets a tap write:
 *
 * | state       | meaning                              | the card shows                           | a tap  |
 * | ----------- | ------------------------------------ | ---------------------------------------- | ------ |
 * | unknown     | nothing was read for this branch     | "wird geladen" or "nicht bekannt"        | none   |
 * | known       | read, or answered by a save          | the state                                | writes |
 * | saving      | a save of this branch is on its way  | the state from before it, if there is one | none   |
 * | unconfirmed | a save failed, but may have worked   | "wird geprüft", the buttons stay in place | none   |
 * | elsewhere   | the session is on another branch     | which one, the buttons stay in place     | none   |
 *
 * | event                   | what happens                                                                      |
 * | ----------------------- | --------------------------------------------------------------------------------- |
 * | page load, poll: answer | → known. Polled every 20 s: unknown, unconfirmed, and known with a timed pause,    |
 * |                         | and elsewhere (the other tab may switch back). Else when `opening` is over        |
 * | page load, poll: failed | the state stays (unknown stays unknown, unconfirmed stays unconfirmed)            |
 * | tap in known            | → saving. Nothing is read for a branch while it is saving                         |
 * | save answered           | → known with that answer; reads still on their way are dropped                    |
 * | save failed             | → unconfirmed (unknown if the card had no state), and it is read again at once     |
 * | re-read answered        | → known                                                                           |
 * | re-read failed          | stays unconfirmed; the next poll that succeeds ends it                            |
 * | server: the session is  | → elsewhere, for a read as for a save (another tab switched it). Nothing was      |
 * | on another branch       | changed, so it is not read again at once. The layout asks which branch to show    |
 * | elsewhere: read         | → known (it was switched back). Only an answer in which the server confirms the   |
 * | answered                | branch counts, never one of a route that did not check it                         |
 * | elsewhere: stay here    | the state from before, and it is read again at once                               |
 * | elsewhere: go there     | a branch switch                                                                   |
 * | branch picked           | → unknown until the server has confirmed it. Not confirmed: as it was, read again |
 * | branch switch           | saving if that branch is, else unknown until it was read. Back again before the   |
 * |                         | other branch has answered: known or unconfirmed at once, as it was left           |
 * | answer for the branch   | dropped, the state stays                                                          |
 * | shown before            |                                                                                   |
 * | leaving and returning   | like a page load: saving if it still is, else unknown until it was read           |
 * | logout, 401             | → unknown. An answer to a save from before only causes a read, nothing else       |
 *
 * Whether the shop is open (`opening`) is a matter of its own: it changes by itself, and it can be unknown while the
 * card is "known". Taps do not depend on it.
 *
 * | the answer's `opening`                      | the card shows  | asked again              |
 * | ------------------------------------------- | --------------- | ------------------------ |
 * | counts still (`validForSeconds`)            | what it says    | no                       |
 * | over: opening, closing, midnight, or 10 min | what it says    | with the next tick, 20 s |
 * | over for more than `GRACE`: reads fail or   | "nicht bekannt" | with every tick          |
 * | hang, the tablet slept                      |                 |                          |
 * | null: hours or holidays could not be read   | "nicht bekannt" | with every tick          |
 * | the device's clock was set back (`GRACE`)   | "nicht bekannt" | with the next tick       |
 *
 * The time counts from the question, so an answer that a sleeping tablet finds hours later is over at once. A tablet
 * that wakes up ticks at once.
 *
 * The error of a failed save belongs to what that save wanted to change (`valueOf`: the pause, or the lead times it
 * named), and nothing else on the card matters to it:
 *
 * | a read brings for it                             | the error                                               |
 * | ------------------------------------------------ | ------------------------------------------------------- |
 * | what the save wanted                             | goes: it went through after all, or somebody else did it |
 * | anything else, for the first time after the save | stays: it did not happen, also when somebody else was   |
 * |                                                  | faster (409)                                            |
 * | the same again                                   | stays                                                   |
 * | another value than that first time               | goes: it is out of date                                 |
 * | nothing (the read failed)                        | stays                                                   |
 *
 * It also goes with the next tap, a branch switch and back once it was read, leaving the page, and a logout.
 */
export type OrderingState = "unknown" | "known" | "saving" | "unconfirmed" | "elsewhere";

/** What was read last; no longer confirmed once a save after it has failed. */
type Reading = { settings: ShopSettings; confirmed: boolean; askedAt: number };
/** An error keeps what the save wanted, and the value the first read after it brought. */
type Message = SaveState & { change?: SettingsChange; seen?: string };

/** A request without an answer must not block the card for good. */
const TIMEOUT = 30_000;
/** For a tick and the answer to it, so that the card does not flicker at every opening and closing. */
const GRACE = 60_000;
/** What a change is about. Not the text of a pause's end: at midnight "morgen 02:00" becomes "02:00". */
const valueOf = ({ orderingOpen, pausedUntil, shippingMethods }: ShopSettings, { leadTimes }: SettingsChange) =>
  JSON.stringify(
    leadTimes
      ? shippingMethods.filter(({ id }) => id in leadTimes).map((m) => [m.id, m.leadTimeMinutes, m.leadTimeMinutesSet])
      : [orderingOpen, !!pausedUntil],
  );
const isReached = (settings: ShopSettings, { orderingOpen, pauseUntilTonight, leadTimes }: SettingsChange) => {
  if (leadTimes)
    return Object.entries(leadTimes).every(([id, minutes]) =>
      settings.shippingMethods.some((m) => m.id === id && m.leadTimeMinutesSet && m.leadTimeMinutes === minutes),
    );
  return pauseUntilTonight ? !!settings.pausedUntil : settings.orderingOpen === orderingOpen;
};

export async function useOrderingSettings(branch: Ref<string>) {
  const api = useBackofficeApi();
  const { elsewhere } = useBranch();
  // per branch, and longer than the page: a save reports to whoever looks when it is done
  const kept = useState("ordering-saves", () => shallowReactive(new Map<string, Message>()));
  const states = kept.value;
  /** false after a logout, see `endSession` */
  const sameSession = () => kept.value === states;
  const saves = useSaveState(states);
  const isSaving = (id: string) => saves.state(id)?.kind === "saving";

  const request = useAsyncData("settings", load);
  const { data, pending: loading, refresh, clear } = request;
  const reading = computed(() => (data.value?.settings.channelId === branch.value ? data.value : undefined));
  const settings = computed(() => reading.value?.settings);
  /** as of the last tick or answer */
  const now = ref(Date.now());
  watch(data, () => (now.value = Date.now()), { flush: "sync" });
  /** ms since the answer's `opening` stopped counting; negative while it counts */
  const over = () => {
    const { settings, askedAt } = reading.value ?? {};
    if (!settings?.opening || askedAt! - now.value > GRACE) return Infinity;
    return now.value - askedAt! - settings.opening.validForSeconds * 1000;
  };
  const isOpeningKnown = computed(() => over() < GRACE);
  const state = computed<OrderingState>(() => {
    if (isSaving(branch.value)) return "saving";
    if (branch.value && elsewhere.value) return "elsewhere";
    if (!reading.value) return "unknown";
    return reading.value.confirmed ? "known" : "unconfirmed";
  });

  async function load(_app: unknown, { signal }: { signal: AbortSignal }): Promise<Reading | undefined> {
    // logged out, or the picked branch is not confirmed yet
    if (!branch.value) return undefined;
    // the state from before the save or the one after it, nobody knows: wait for its answer
    if (isSaving(branch.value)) return reading.value;
    const askedAt = Date.now();
    try {
      const answer = await api<ShopSettings>("/api/settings", { branch: branch.value, timeout: TIMEOUT });
      const settings = answer.channelId === branch.value ? answer : undefined;
      // Nuxt drops the result of a read that was overtaken, so it must not touch the message either
      if (settings && !signal.aborted) reviewError(settings);
      if (settings) return { settings, confirmed: true, askedAt };
    } catch (error) {
      if (!reading.value) throw error;
    }
    // nothing for this branch: what is there stays as it is
    return reading.value;
  }

  /** After a read that succeeded: does the error of a failed save still hold? See the table above. */
  function reviewError(answer: ShopSettings) {
    const message = states.get(branch.value);
    if (message?.kind !== "error" || !message.change) return;
    const value = valueOf(answer, message.change);
    const isOld = message.seen !== undefined && (message.seen !== value || state.value === "unknown");
    if (isReached(answer, message.change) || isOld) states.delete(branch.value);
    else message.seen = value;
  }

  /** What a save says about its branch; `clear` drops reads still on their way, they are older. */
  function put(next: Reading) {
    const id = next.settings.channelId;
    if (id === branch.value) clear();
    // another branch is shown and being read: only correct what is left of this one
    else if (data.value?.settings.channelId !== id) return;
    data.value = next;
  }

  /**
   * `message` once it is saved; as a function it gets the answer, for what the reading before cannot know. When the
   * answer says otherwise, somebody else was faster: the card shows it, and no success is claimed.
   */
  async function save(change: SettingsChange, message: string | ((answer: ShopSettings) => string)) {
    if (state.value !== "known") return;
    const id = branch.value;
    let refused = false;
    const saved = await saves.run(
      id,
      async () => {
        const askedAt = Date.now();
        try {
          const answer = await api<ShopSettings>("/api/settings", {
            method: "PATCH",
            body: change,
            branch: id,
            timeout: TIMEOUT,
          });
          if (sameSession()) put({ settings: answer, confirmed: true, askedAt });
          return answer;
        } catch (error) {
          // maybe the write went through, or somebody else changed it; refused for its branch it did neither
          refused = !!otherBranch(error);
          if (!refused && sameSession() && data.value?.settings.channelId === id)
            put({ ...data.value, confirmed: false });
          throw error;
        }
      },
      (answer) => (!isReached(answer, change) ? null : typeof message === "string" ? message : message(answer)),
    );
    const failure = states.get(id);
    if (!saved && failure?.kind === "error") failure.change = change;
    // the card and the layout say what is going on
    if (refused && elsewhere.value && branch.value === id) return saves.set(id, null);
    // through Nuxt, because this page may be closed or opened anew
    if ((!saved || !sameSession()) && branch.value === id) await refreshNuxtData("settings");
  }

  // a timed pause ends by itself, and the shop opens and closes: ask the server, the clock of this device does not
  // count. A state that is not known is asked for again too.
  async function poll() {
    now.value = Date.now();
    const id = branch.value;
    const wasKnown = state.value === "known";
    const wasPaused = !!settings.value?.pausedUntil;
    if (!id || loading.value || state.value === "saving" || (wasKnown && !wasPaused && over() < 0)) return;
    await refresh();
    if (wasKnown && wasPaused && branch.value === id && state.value === "known" && settings.value?.orderingOpen) {
      saves.set(id, { kind: "saved", message: pauseOverMessage(settings.value) });
    }
  }
  const onWake = () => document.visibilityState === "visible" && void poll();
  let timer: ReturnType<typeof setInterval> | undefined;
  onMounted(() => {
    now.value = Date.now();
    timer = setInterval(poll, 20_000);
    document.addEventListener("visibilitychange", onWake);
  });
  onBeforeUnmount(() => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onWake);
    // messages that were seen; a running save still reports when the person is back
    states.forEach((state, id) => state.kind !== "saving" && states.delete(id));
  });

  await request;
  return {
    /** what was read last for the chosen branch, undefined without any; the present state only while "known" */
    settings,
    /** see the table above */
    state,
    /** whether the shop is open, null while nobody knows; the pause is not part of it */
    opening: computed(() => (isOpeningKnown.value ? settings.value!.opening : null)),
    loading,
    save,
    saveState: computed(() => saves.state(branch.value)),
  };
}
