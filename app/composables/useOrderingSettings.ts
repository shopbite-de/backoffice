import type { ShopSettings } from "#shared/types/backoffice";
import type { SaveState } from "./useSaveState";

export type SettingsChange = { orderingOpen?: boolean; pauseUntilTonight?: true; leadTimes?: Record<string, number> };

/** A request without an answer must not block the card for good. */
const TIMEOUT = 30_000;

/**
 * The settings behind the ordering card of "Heute": loads and saves them and follows a timed pause to its end.
 *
 * A save can take seconds (it waits for the storefronts), and meanwhile the person may switch the branch or
 * leave the page. So wait and message are kept per branch and outlive the page. While a branch is saving
 * nothing is read for it, what the save answers is shown, and reads from before it are dropped.
 * Settings of another branch than the chosen one count as unknown, and so do those from before a failed save
 * until a read has succeeded. Without settings nothing is saved.
 */
export async function useOrderingSettings(branch: Ref<string>) {
  const api = useBackofficeApi();
  const kept = useState("ordering-saves", () => shallowReactive(new Map<string, SaveState>()));
  const states = kept.value;
  /** false after a logout, see `endSession` */
  const sameSession = () => kept.value === states;
  const saves = useSaveState(states);
  const isSaving = (id: string) => saves.state(id)?.kind === "saving";

  const request = useAsyncData("settings", load);
  const { data, pending: loading, refresh, clear } = request;
  const settings = computed(() => (data.value?.channelId === branch.value ? data.value : undefined));

  async function load(): Promise<ShopSettings | undefined> {
    // the state from before the save or the one after it, nobody knows: wait for its answer
    if (!isSaving(branch.value)) {
      try {
        const answer = await api<ShopSettings>("/api/settings", { timeout: TIMEOUT });
        if (answer.channelId === branch.value) return answer;
      } catch (error) {
        if (!settings.value) throw error;
      }
    }
    // nothing for this branch: keep what it shows instead of claiming "offen"
    return settings.value;
  }

  /** The answer of a save is the newest state; `clear` drops reads still on their way. */
  function show(answer: ShopSettings) {
    if (answer.channelId !== branch.value || !sameSession()) return;
    clear();
    data.value = answer;
  }

  async function save(change: SettingsChange, message: string) {
    const id = branch.value;
    if (isSaving(id) || !settings.value) return;
    const options = { method: "PATCH", body: change, timeout: TIMEOUT };
    const patch = async () => show(await api<ShopSettings>("/api/settings", options));
    const saved = await saves.run(id, patch, message);
    if (saved && sameSession()) return;
    // Failed: maybe the write went through, or somebody else changed it. An answer from before a logout may be old.
    const before = data.value;
    // through Nuxt, because this page may be closed or opened anew
    if (branch.value === id) await refreshNuxtData("settings");
    // still the same object: no read has succeeded since
    if (before?.channelId === id && data.value === before && !isSaving(id)) data.value = undefined;
  }

  // a timed pause ends by itself: ask the server, the clock of this device does not count.
  // Settings that could not be read are asked for again too.
  async function poll() {
    const id = branch.value;
    const before = settings.value;
    if (loading.value || isSaving(id) || (before && !before.pausedUntil)) return;
    await refresh();
    if (before && branch.value === id && !isSaving(id) && settings.value?.orderingOpen) {
      saves.set(id, { kind: "saved", message: "Shop ist wieder offen." });
    }
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  onMounted(() => (timer = setInterval(poll, 20_000)));
  onBeforeUnmount(() => {
    clearInterval(timer);
    // messages that were seen; a running save still reports when the person is back
    states.forEach((state, id) => state.kind !== "saving" && states.delete(id));
  });

  await request;
  return {
    /** undefined while the state of the chosen branch is not known */
    settings,
    loading,
    save,
    /** a save of the shown branch is on its way */
    saving: computed(() => isSaving(branch.value)),
    saveState: computed(() => saves.state(branch.value)),
  };
}
