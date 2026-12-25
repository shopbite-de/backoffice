import type { ShopSettings } from "#shared/types/backoffice";

export type SettingsChange = { orderingOpen?: boolean; pauseUntilTonight?: true; leadTimes?: Record<string, number> };

/**
 * Saves the ordering card of "Heute" and follows a timed pause to its end.
 *
 * An answer can be late: a save waits for the storefronts' cache purge, and meanwhile the person may
 * switch the branch or tap again. So every answer names its branch (`channelId`) and is shown only while
 * the card still shows this branch in the state the request started from. Wait and message belong to the
 * branch that was saved.
 */
export function useOrderingSettings(settings: Ref<ShopSettings | undefined>, branch: Ref<string>) {
  const api = useBackofficeApi();
  const saves = useSaveState();
  const pending = reactive(new Set<string>());

  /** Shows an answer unless it is outdated; false when it was not shown. */
  function show(answer: ShopSettings | null, startedFrom: ShopSettings | undefined): boolean {
    if (!answer || answer.channelId !== branch.value || settings.value !== startedFrom) return false;
    settings.value = answer;
    return true;
  }

  /** What is set now. When the server does not answer, the card keeps what it shows instead of claiming "offen". */
  async function read(savedBranch?: string): Promise<ShopSettings | null> {
    const shown = settings.value;
    const answer = await api<ShopSettings>("/api/settings").catch(() => null);
    // a tap in the meantime is newer than this answer
    if (pending.has(branch.value) && branch.value !== savedBranch) return null;
    return show(answer, shown) ? answer : null;
  }

  async function save(change: SettingsChange, message: string) {
    const id = branch.value;
    const shown = settings.value;
    let answer: ShopSettings | null = null;
    pending.add(id);
    await saves.run(
      id,
      async () => (answer = await api<ShopSettings>("/api/settings", { method: "PATCH", body: change })),
      message,
    );
    // refused (maybe somebody else changed it) or outdated: ask what is set now
    if (!show(answer, shown)) await read(id);
    pending.delete(id);
  }

  // a timed pause ends by itself: ask the server, the clock of this device does not count
  async function poll() {
    const shown = settings.value;
    if (!shown?.pausedUntil || pending.has(branch.value)) return;
    const fresh = await read();
    if (fresh?.orderingOpen && fresh.channelId === shown.channelId) {
      saves.set(fresh.channelId, { kind: "saved", message: "Shop ist wieder offen." });
    }
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  onMounted(() => (timer = setInterval(poll, 20_000)));
  onBeforeUnmount(() => clearInterval(timer));

  return {
    save,
    /** a save of the shown branch is on its way */
    saving: computed(() => pending.has(branch.value)),
    saveState: computed(() => saves.state(branch.value)),
  };
}
