import type {
  Reservation,
  ReservationMode,
  ReservationRefusal,
  ReservationSettings,
  ReservationStep,
} from "#shared/types/backoffice";
import { isPassing } from "#shared/utils/outage";
import { FetchError } from "ofetch";

const RETRY_MS = 30_000;
const FRESH_MS = 5 * 60_000;

/**
 * Whether the shown branch keeps a reservation book, for the navigation. Asked by the layout and told by the pages.
 *
 * | known of the branch       | staff sees      | the management sees                      | asked again             |
 * | ------------------------- | --------------- | ---------------------------------------- | ----------------------- |
 * | nothing yet, or it failed | nothing         | nothing                                  | every 30 s              |
 * | missing (older plugin)    | nothing         | nothing                                  | with a page, every 5 min |
 * | off                       | nothing         | the settings, with what is set up rarely | the same                |
 * | book                      | "Reservierungen" | "Reservierungen"                        | the same                |
 *
 * A read that fails later changes nothing. An answer for the branch shown before is dropped.
 */
export function useReservationMode() {
  const known = useState<{ branch: string; mode: ReservationMode; overdue: boolean; at: number } | null>(
    "reservation-mode",
    () => null,
  );
  const { current } = useBranch();
  const mode = computed(() => (known.value?.branch === current.value ? known.value.mode : null));
  const put = (branch: string, next: ReservationMode, overdue = !!mode.value && known.value!.overdue) => {
    if (branch === current.value) known.value = { branch, mode: next, overdue, at: Date.now() };
  };
  /** old reservations are not deleted, though they should be */
  const isOverdue = computed(() => !!mode.value && known.value!.overdue);
  return { mode, isOverdue, put, isFresh: () => !!mode.value && Date.now() - known.value!.at < FRESH_MS };
}

/** A refusal for a table, with where to go on: the message stands at the button, the tables above it. */
export const takenMessage = (error: unknown) =>
  refusalOf(error)?.free?.tables.length
    ? `${errorMessage(error)} Weiter oben steht, was frei ist.`
    : errorMessage(error);

/** Keeps the mode of the shown branch up to date; for the layout. */
export function useReservationModeReads() {
  const api = useBackofficeApi();
  const session = useAuthState();
  const route = useRoute();
  const { current, shown } = useBranch();
  const { mode, put, isFresh } = useReservationMode();
  const mayAsk = computed(() => session.value?.loggedIn && session.value.capabilities.includes("reservations"));
  let running = "";

  async function read() {
    const branch = shown.value;
    if (!mayAsk.value || !branch || running === branch || isFresh()) return;
    running = branch;
    try {
      const { mode: next, deletionOverdue } = await api<ReservationSettings>("/api/reservations/settings", {
        branch,
        timeout: RETRY_MS,
      });
      put(branch, next, deletionOverdue);
    } catch {
      // nothing in the navigation depends on it any more than before
    } finally {
      if (running === branch) running = "";
    }
  }
  watch([shown, mayAsk, () => route.path], read, { immediate: true });
  const timer = setInterval(() => !mode.value && current.value && void read(), RETRY_MS);
  onScopeDispose(() => clearInterval(timer));
}

/** No answer, or an outage on the way: it may have been done. */
export const hasNoAnswer = (error: unknown) =>
  !refusalOf(error) &&
  !(error instanceof BranchSwitching) &&
  isPassing((error as { statusCode?: number } | null)?.statusCode);

/** How something ended that a form had sent when it was closed: the page says it. */
export interface LateAnswer {
  what: ReservationStep | "enter" | "walk-in";
  /** who it is about, in words */
  guest: string;
  reservation?: Reservation;
  error?: unknown;
}

/** Why the reservation book refused something, undefined for every other error. */
export const refusalOf = (error: unknown): ReservationRefusal | undefined => {
  const data = error instanceof FetchError ? error.data?.data : undefined;
  return typeof data?.reason === "string" ? data : undefined;
};
