import type { WaitingRequests } from "#shared/types/backoffice";

const POLL_MS = 20_000;

/**
 * How many guests wait for an answer to their table request, in the shown branch: the number at "Reservierungen" on
 * every page, and the bell on "Heute" and on the reservation page. Only ids are kept, never guest data.
 *
 * The number counts every request that can still be answered, also when its time has run out: it goes when somebody has
 * answered, the guest has cancelled or the visit begins.
 *
 * Who asks for them, so that there is one request every 20 seconds and not two:
 *
 * | page                | the plugin takes requests        | it does not (any more)                  | an older plugin, |
 * |                     |                                  |                                         | or no book       |
 * | ------------------- | -------------------------------- | --------------------------------------- | ---------------- |
 * | the reservation page | the page itself, with its day   | the same                                | nobody           |
 * | any other           | the layout, every 20 s           | the layout once, and every 20 s while   | nobody           |
 * |                     |                                  | some still wait: they can be answered   |                  |
 *
 * | event                                         | the number               | rings                                    |
 * | --------------------------------------------- | ------------------------ | ---------------------------------------- |
 * | the first list of a branch, also after a      | its count                | no: all of them count as heard           |
 * | reload or a switch                            |                          |                                          |
 * | a later list has one that was not heard yet   | its count                | once, however many; on another page than |
 * |                                               |                          | the two as soon as one of them is opened |
 * | one was answered, cancelled, moved, or its    | its count                | no                                       |
 * | time ran out                                  |                          |                                          |
 * | a read fails                                  | stays                    | no                                       |
 * | this person may not see them any more (403)   | goes                     | no                                       |
 * | an answer for the branch shown before         | dropped                  | no                                       |
 * | logout                                        | goes, all is forgotten   | no                                       |
 */
interface Waiting {
  branch: string;
  ids: string[];
  heard: string[];
}
export function useTableRequests() {
  const known = useState<Waiting | null>("table-requests", () => null);
  const { current } = useBranch();
  const mine = computed(() => (known.value?.branch === current.value ? known.value : null));
  function tell(branch: string, ids: string[]) {
    if (branch !== current.value) return;
    known.value = { branch, ids, heard: mine.value?.heard ?? ids };
  }
  return {
    count: computed(() => mine.value?.ids.length ?? 0),
    /** not asked yet for this branch */
    isUnknown: computed(() => !mine.value),
    tell,
    /** those that nobody has heard of yet; asked once */
    takeUnheard() {
      if (!mine.value) return [];
      const { ids, heard } = mine.value;
      const unheard = ids.filter((id) => !heard.includes(id));
      if (unheard.length) known.value = { ...mine.value, heard: [...heard, ...unheard] };
      return unheard;
    },
    waiting: computed(() => mine.value?.ids ?? []),
  };
}

/** Rings for the requests that come in while a page with a bell is open. */
export function useNewRequestAlert(bell: Pick<ReturnType<typeof useBell>, "ring">) {
  const { waiting, takeUnheard } = useTableRequests();
  onMounted(() => {
    watch(waiting, () => takeUnheard().length && bell.ring("request"), { immediate: true });
  });
}

/** Keeps the number up to date; for the layout. */
export function useTableRequestReads() {
  const api = useBackofficeApi();
  const route = useRoute();
  const session = useAuthState();
  const { shown } = useBranch();
  const { mode, requests } = useReservationMode();
  const { count, isUnknown, tell } = useTableRequests();
  const mayAsk = computed(() => session.value?.loggedIn && session.value.capabilities.includes("reservations"));
  let running = "";

  async function read() {
    const branch = shown.value;
    if (!mayAsk.value || !branch || running === branch) return;
    if (mode.value !== "book" || requests.value === "missing") return;
    // the page reads them with its day
    if (route.path === "/reservierungen") return;
    if (requests.value === "off" && !isUnknown.value && !count.value) return;
    running = branch;
    try {
      const { ids } = await api<WaitingRequests>("/api/reservations/requests", { branch, timeout: 30_000 });
      if (shown.value === branch) tell(branch, ids ?? []);
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 403) tell(branch, []);
    } finally {
      if (running === branch) running = "";
    }
  }
  watch([shown, mode, requests, () => route.path], () => void read(), { immediate: true });
  const timer = setInterval(() => void read(), POLL_MS);
  onScopeDispose(() => clearInterval(timer));
}
