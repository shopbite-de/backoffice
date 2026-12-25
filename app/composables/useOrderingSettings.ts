import type { ShopSettings } from "#shared/types/backoffice";

export type SettingsChange = { orderingOpen?: boolean; pauseUntilTonight?: true; leadTimes?: Record<string, number> };

/** Saves the ordering card of "Heute" and follows a timed pause to its end. */
export function useOrderingSettings(settings: Ref<ShopSettings | undefined>, _branch: Ref<string>) {
  const api = useBackofficeApi();
  const saves = useSaveState();
  const saving = ref(false);

  async function save(change: SettingsChange, message: string) {
    saving.value = true;
    const saved = await saves.run(
      "settings",
      async () => (settings.value = await api<ShopSettings>("/api/settings", { method: "PATCH", body: change })),
      message,
    );
    // refused, maybe because somebody else changed it: show what is set now
    if (!saved) settings.value = (await load()) ?? settings.value;
    saving.value = false;
  }

  /** null when the server does not answer: the card then keeps what it shows instead of claiming "offen" */
  const load = () => api<ShopSettings>("/api/settings").catch(() => null);

  // a timed pause ends by itself: ask the server, the clock of this device does not count
  async function poll() {
    const shown = settings.value;
    if (!shown?.pausedUntil || saving.value) return;
    const fresh = await load();
    // a tap in the meantime is newer than this answer
    if (!fresh || saving.value || settings.value !== shown) return;
    settings.value = fresh;
    if (fresh.orderingOpen) saves.set("settings", { kind: "saved", message: "Shop ist wieder offen." });
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  onMounted(() => (timer = setInterval(poll, 20_000)));
  onBeforeUnmount(() => clearInterval(timer));

  return { save, saving, saveState: computed(() => saves.state("settings")) };
}
