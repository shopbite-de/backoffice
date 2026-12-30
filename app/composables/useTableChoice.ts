import type { FreeTables, Reservation } from "#shared/types/backoffice";
import type { VisitTime } from "./useVisitTime";
import { isPassing } from "#shared/utils/outage";

/** What the free tables are asked for: `/api/reservations/free-tables?…`, null = not enough is known yet. */
export type TableQuery = string | null;

/**
 * The tables of one visit: which are free, and which are chosen. The plugin suggests, the person may choose others.
 *
 * | event                              | the choice                                                                    |
 * | ---------------------------------- | ----------------------------------------------------------------------------- |
 * | free tables read, or named by a    | made by hand: stays as far as it is still free, else as below                 |
 * | refusal (409)                      | else the tables the reservation has (`own`), when they do; else the           |
 * |                                    | suggestion, else nothing                                                      |
 * | tap on a table                     | this one; with "Mehrere" on it is added or taken away                         |
 * | the suggestion is several tables,  | "Mehrere" is on                                                               |
 * | or no single one has enough seats  |                                                                               |
 * | wished for on the plan (`wish`)    | it, when it is free and large enough; else as above, and `missed` says why    |
 * | people, day or time change         | what is chosen stays until the new answer; an answer for before is dropped    |
 * | the read fails                     | nothing is chosen, `error` says why. A new entry goes without a table then:   |
 * |                                    | the plugin takes the best one; one that needs nothing new keeps its own       |
 *
 * | what the visit needs (`needsOf`)   | its own tables do                                  | `ownState` when not      |
 * | ---------------------------------- | -------------------------------------------------- | ------------------------ |
 * | nothing new: a name, fewer people  | always, also when others have them after the       | hidden: not in the list  |
 * |                                    | planned end                                        |                          |
 * | time                               | when they are free                                 | taken                    |
 * | seats: more people                 | when they are free and have as many seats. Else    | taken, small             |
 * |                                    | the person can keep them on purpose                |                          |
 *
 * `toSend`: the chosen tables; none when they are the ones it has, except those kept on purpose with too few seats:
 * naming them tells the plugin not to count.
 */
export interface OwnTables {
  tables: Reservation["tables"];
  people: number;
  needs: "nothing" | "time" | "seats";
}
export function useTableChoice(
  query: Ref<TableQuery>,
  people: () => number | null,
  own: () => OwnTables | null = () => null,
  /** the table of the place on the plan that was tapped */
  wished: { id: string; name: string; maxPeople: number } | null = null,
) {
  const api = useBranchApi();
  const free = shallowRef<FreeTables | null>(null);
  const selected = ref<string[]>([]);
  const several = ref(false);
  const error = ref<string | null>(null);
  /** the time cannot be: the same words as when saving */
  const impossible = ref(false);
  const reading = ref(false);
  const wish = shallowRef(wished);
  let byHand = false;
  let last: Promise<void> = Promise.resolve();
  let asked = 0;

  const isFree = (id: string) => !!free.value?.tables.some((t) => t.id === id);
  const seatsOf = (ids: string[]) =>
    (free.value?.tables ?? []).reduce((sum, t) => sum + (ids.includes(t.id) ? t.maxPeople : 0), 0);
  const ownIds = () => own()?.tables.map((t) => t.id) ?? [];
  const ownState = computed(() => {
    const ids = ownIds();
    const { needs, people } = own() ?? { needs: "nothing", people: 0 };
    if (!ids.length || !free.value) return null;
    if (!ids.every(isFree)) return needs === "nothing" ? "hidden" : "taken";
    return needs === "seats" && seatsOf(ids) < people ? "small" : null;
  });
  const isOwn = () => {
    const ids = ownIds();
    return ids.length > 0 && ids.length === selected.value.length && ids.every((id) => selected.value.includes(id));
  };

  const missed = computed(() => {
    const table = wish.value;
    if (!table || !free.value) return null;
    if (!isFree(table.id)) return `${tableTitle(table)} ist dann belegt`;
    return table.maxPeople < (people() ?? 1) ? `${tableTitle(table)} ist zu klein` : null;
  });

  function put(next: FreeTables) {
    free.value = next;
    const kept = selected.value.filter(isFree);
    const before = ownIds();
    if (next.suggested.length > 1 || !next.tables.some((t) => t.maxPeople >= (people() ?? 1))) several.value = true;
    else if (!byHand) several.value = before.length > 1;
    if (byHand && kept.length && kept.length === selected.value.length) return;
    byHand = false;
    if (wish.value && !missed.value) {
      selected.value = [wish.value.id];
      several.value = false;
      return;
    }
    const keeps = before.length && (!ownState.value || ownState.value === "hidden");
    selected.value = keeps ? before : [...next.suggested];
  }

  async function ask(now: string, number: number) {
    reading.value = true;
    try {
      const answer = await api<FreeTables>(`/api/reservations/free-tables?${now}`, { timeout: 15_000 });
      if (number !== asked) return;
      error.value = null;
      impossible.value = false;
      put(answer);
    } catch (e) {
      if (number !== asked) return;
      free.value = null;
      selected.value = own()?.needs === "nothing" ? ownIds() : [];
      byHand = false;
      impossible.value = refusalOf(e)?.reason === "time";
      error.value =
        impossible.value || !isPassing((e as { statusCode?: number }).statusCode)
          ? errorMessage(e)
          : "Die freien Tische konnten nicht geladen werden.";
    } finally {
      if (number === asked) reading.value = false;
    }
  }
  function read() {
    const number = ++asked;
    if (query.value) last = ask(query.value, number);
    else {
      free.value = null;
      selected.value = [];
      error.value = null;
      reading.value = false;
      byHand = false;
    }
    return last;
  }
  watch(query, read, { immediate: true });
  onScopeDispose(() => asked++);

  return {
    free,
    selected,
    several,
    error,
    impossible,
    reading,
    own: computed(() => own()?.tables ?? []),
    ownState,
    isOwn,
    missed,
    /** the table of the plan that is meant, until another one is chosen by hand */
    wish: computed(() => wish.value),
    /** another place on the plan was tapped */
    wishFor(table: NonNullable<typeof wished>) {
      wish.value = table;
      byHand = false;
      if (free.value) put(free.value);
    },
    toSend: () => (!selected.value.length || (isOwn() && ownState.value !== "small") ? undefined : [...selected.value]),
    /** although they have too few seats */
    keepOwn() {
      byHand = true;
      several.value = ownIds().length > 1;
      selected.value = ownIds();
    },
    put,
    read,
    /** when the tables for what is entered now are there */
    settled: () => last,
    toggle(id: string) {
      byHand = true;
      wish.value = null;
      if (!several.value) selected.value = [id];
      else if (selected.value.includes(id)) selected.value = selected.value.filter((other) => other !== id);
      else selected.value = [...selected.value, id];
    },
    setSeveral(on: boolean) {
      several.value = on;
      byHand = true;
      wish.value = null;
      if (!on) selected.value = selected.value.slice(0, 1);
    },
  };
}
/** Nothing is being read any more that a visit is made of, whatever was changed while waiting. */
export async function visitSettled(visit: VisitTime | null, choice: TableChoiceState) {
  let before;
  do {
    before = choice.settled();
    await visit?.settled();
    await nextTick();
    await choice.settled();
  } while (before !== choice.settled());
}
export type TableChoiceState = ReturnType<typeof useTableChoice>;
