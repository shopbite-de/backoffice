/**
 * Forms for the entries of a list, each edited on its own copy (draft) and saved on its own, while the list comes anew
 * with every answer. A field is edited while it differs from what it was taken from (`taken`: the stored state, after
 * an own save what was sent).
 *
 * event                                     | field not edited     | field edited
 * ------------------------------------------|----------------------|--------------------------------
 * list came with a change of another entry, | newest stored state  | stays
 *   with one of this entry that is no save  |                      |
 *   (order, visibility, place), or was read |                      |
 * own save stored                           | what was stored      | typed since the tap: stays
 * own save failed, or its answer is lost    | stays                | stays
 *   then the list is read again             | as in the first row, or as stored when it shows what was sent
 *                                           |   (extras groups: the table at `save` in pages/speisekarte/extras.vue)
 * own delete (extras groups only)           | the table at `gone` in pages/speisekarte/extras.vue
 * entry gone, or not in `stored` any more   | draft goes           | draft goes, nobody can save it
 * another branch                            | new page (app.vue), no draft moves on
 *
 * The page lets only one write run at a time, else a late answer could bring the list from before another one, and
 * shows no answer that comes after it was left.
 */
export function useDrafts<T extends object>(stored: () => Record<string, T>) {
  const drafts = ref({}) as Ref<Record<string, T>>;
  let taken: Record<string, T> = {};
  const copy = (entry: T): T => JSON.parse(JSON.stringify(entry));
  const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  // a space at the end is no change, but it stays while somebody may go on typing after it
  const trimmed = (value: unknown) => (typeof value === "string" ? value.trim() : value);

  watch(
    stored,
    (entries) => {
      const next = Object.entries(entries).map(([id, entry]): [string, T] => {
        const draft = drafts.value[id];
        const from = taken[id];
        const fresh = copy(entry);
        if (!draft || !from) return [id, fresh];
        for (const field of Object.keys(fresh) as (keyof T)[]) {
          const edited = !equal(trimmed(draft[field]), trimmed(from[field]));
          if (edited || equal(fresh[field], from[field])) fresh[field] = draft[field];
        }
        return [id, fresh];
      });
      drafts.value = Object.fromEntries(next);
      taken = Object.fromEntries(Object.entries(entries).map(([id, entry]) => [id, copy(entry)]));
    },
    { immediate: true },
  );

  return {
    drafts,
    /** what a save sends; call `saved` with it once it is stored, before the new list is shown */
    toSend: (id: string) => copy(drafts.value[id]!),
    saved: (id: string, sent: T) => (taken[id] = sent),
  };
}
