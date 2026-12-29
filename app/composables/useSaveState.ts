export type SaveState = {
  kind: "saving" | "saved" | "error";
  message: string;
  /** refused, because another branch is active: gone once the person has decided */
  refused?: true;
};

/**
 * Save feedback per row or button (key), shown where the person tapped (`SaveStatus`).
 * "Gespeichert" fades after a few seconds, an error stays until the next try.
 * Pass `states` to keep the feedback longer than the page that started the save.
 */
export function useSaveState(states = shallowReactive(new Map<string, SaveState>())) {
  const { elsewhere } = useBranch();
  watch(elsewhere, (now) => {
    if (!now) states.forEach((state, key) => state.refused && states.delete(key));
  });

  function set(key: string, state: SaveState | null) {
    if (!state) {
      states.delete(key);
      return;
    }
    states.set(key, state);
    // only this message: the key may be saving again by then
    if (state.kind === "saved") setTimeout(() => states.get(key) === state && states.delete(key), 4_000);
  }

  /**
   * Runs a save; false when it failed (the error is shown at the key). `done` may depend on the save's answer, which
   * can also be no success.
   */
  async function run<T>(
    key: string,
    save: () => Promise<T>,
    done: string | ((answer: T) => string | SaveState) = "Gespeichert",
  ): Promise<boolean> {
    set(key, { kind: "saving", message: "Speichert…" });
    try {
      const answer = await save();
      const said = typeof done === "string" ? done : done(answer);
      set(key, typeof said === "string" ? { kind: "saved", message: said } : said);
      return true;
    } catch (e) {
      if (!otherBranch(e)) set(key, { kind: "error", message: errorMessage(e) });
      else if (elsewhere.value) set(key, { kind: "error", message: errorMessage(e), refused: true });
      // answered after the decision
      else set(key, { kind: "error", message: "Nicht gespeichert, die Filiale wurde gewechselt. Bitte noch einmal." });
      return false;
    }
  }

  return { state: (key: string) => states.get(key) ?? null, set, run };
}
