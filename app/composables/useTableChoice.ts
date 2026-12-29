import type { FreeTables } from "#shared/types/backoffice";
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
 * | refusal (409)                      | else the tables the reservation has (`own`) when all are free, else the       |
 * |                                    | suggestion, else nothing                                                      |
 * | tap on a table                     | this one; with "Mehrere Tische" on it is added or taken away                  |
 * | no single table fits               | "Mehrere Tische" is on                                                        |
 * | people, day or time change         | what is chosen stays until the new answer; an answer for before is dropped    |
 * | the read fails                     | nothing is chosen, `error` says why. A new entry goes without a table then:   |
 * |                                    | the plugin takes the best one                                                 |
 */
export function useTableChoice(query: Ref<TableQuery>, own: () => string[] = () => []) {
  const api = useBranchApi();
  const free = shallowRef<FreeTables | null>(null);
  const selected = ref<string[]>([]);
  const several = ref(false);
  const error = ref<string | null>(null);
  /** the time cannot be: the same words as when saving */
  const impossible = ref(false);
  const reading = ref(false);
  let byHand = false;
  let last: Promise<void> = Promise.resolve();
  let asked = 0;

  function put(next: FreeTables) {
    free.value = next;
    const isFree = (id: string) => next.tables.some((t) => t.id === id);
    const kept = selected.value.filter(isFree);
    const before = own();
    if (!next.tables.some((t) => t.fits)) several.value = true;
    else if (!byHand) several.value = before.length > 1;
    if (byHand && kept.length && kept.length === selected.value.length) return;
    byHand = false;
    selected.value = before.length && before.every(isFree) ? [...before] : [...next.suggested];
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
      selected.value = [];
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
    put,
    read,
    /** when the tables for what is entered now are there */
    settled: () => last,
    toggle(id: string) {
      byHand = true;
      if (!several.value) selected.value = [id];
      else if (selected.value.includes(id)) selected.value = selected.value.filter((other) => other !== id);
      else selected.value = [...selected.value, id];
    },
    setSeveral(on: boolean) {
      several.value = on;
      byHand = true;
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
