import type { ShopSettings } from "#shared/types/backoffice";

export type SettingsChange = { orderingOpen?: boolean; pauseUntilTonight?: true; leadTimes?: Record<string, number> };

/**
 * The settings behind the ordering card of "Heute": loads and saves them and follows a timed pause to its end.
 *
 * Every read is a refresh of the same useAsyncData, where the read started last wins, and every save ends
 * with one. So a page load or poll from before the write never replaces what is read after it. Wait and
 * message belong to the branch that was saved: the person may switch while a save waits for the storefronts.
 */
export async function useOrderingSettings(branch: Ref<string>) {
  const api = useBackofficeApi();
  const saves = useSaveState();
  const pending = reactive(new Set<string>());

  const request = useAsyncData("settings", load);
  const { data: settings, refresh } = request;

  async function load(): Promise<ShopSettings | undefined> {
    try {
      const answer = await api<ShopSettings>("/api/settings");
      if (answer.channelId === branch.value) return answer;
    } catch (error) {
      if (settings.value?.channelId !== branch.value) throw error;
    }
    // no answer, or one for another branch: keep what this branch shows instead of claiming "offen"
    return settings.value?.channelId === branch.value ? settings.value : undefined;
  }

  async function save(change: SettingsChange, message: string) {
    const id = branch.value;
    pending.add(id);
    await saves.run(id, () => api("/api/settings", { method: "PATCH", body: change }), message);
    // also after a refusal: maybe somebody else changed it
    await refresh();
    pending.delete(id);
  }

  // a timed pause ends by itself: ask the server, the clock of this device does not count
  async function poll() {
    const id = branch.value;
    if (!settings.value?.pausedUntil || pending.has(id)) return;
    await refresh();
    if (branch.value === id && !pending.has(id) && settings.value?.orderingOpen) {
      saves.set(id, { kind: "saved", message: "Shop ist wieder offen." });
    }
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  onMounted(() => (timer = setInterval(poll, 20_000)));
  onBeforeUnmount(() => clearInterval(timer));

  await request;
  return {
    settings,
    save,
    /** a save of the shown branch is on its way */
    saving: computed(() => pending.has(branch.value)),
    saveState: computed(() => saves.state(branch.value)),
  };
}
