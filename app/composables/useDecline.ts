import type { Reservation } from "#shared/types/backoffice";
import type { StepResult } from "./useReservationDay";

/** a save on its way holds up a logout or a switch of the branch for so long */
const PATIENCE_MS = 3000;

/**
 * "Ablehnen" with one tap, and no harm from a slip: the plugin cannot take a "no" back, so it is sent only after a
 * while. Until then "Rückgängig" stands in a message of its own (`DayNotice`), and nothing has happened. That message
 * has the only clock: when it goes, the "no" is sent.
 *
 * | event, while a "no" waits                               | what happens                                                |
 * | ------------------------------------------------------- | ----------------------------------------------------------- |
 * | "Rückgängig", in the message or the opened request      | nothing is sent, it can be answered as before               |
 * | 8 seconds, and neither the mouse nor the keyboard is on | it is sent                                                  |
 * | the message                                             |                                                             |
 * | the request itself is opened                            | it waits as long as it is open, which says so; closed, for  |
 * |                                                         | 8 seconds more                                              |
 * | the message is closed, or a tap that does something     | it is sent                                                  |
 * | else: another answer or step, another request, a form,  |                                                             |
 * | another day                                             |                                                             |
 * | a second "no" for another request                       | the first one is sent, the second one waits                 |
 * | something that nobody has tapped now, like the error of | nothing: it has a message of its own beside it              |
 * | the answer before                                       |                                                             |
 * | the page is left, the branch switched, the logout, the  | it is sent                                                  |
 * | screen goes dark or the tab is closed                   |                                                             |
 * | its time runs out                                       | nothing: the plugin takes the late "no" as well             |
 * | somebody else answers it or changes it, or the guest    | nothing is sent, the message says what is so now            |
 * | cancels (another revision)                              |                                                             |
 * | the same, but only the plugin knows it yet              | it refuses, and the message says what is so now             |
 * | the browser is killed                                   | nothing was sent: the request still waits for an answer     |
 *
 * Once it was sent it is a step like any other (`useReservationDay`), also when the answer is lost. When the page is
 * closed by then, what did not work is said on the page that is open instead (`useDeclineReport`).
 */
export function useDecline(
  send: (reservation: Reservation) => Promise<StepResult>,
  say: (r: Reservation, result: StepResult) => void,
) {
  const waiting = shallowRef<Reservation | null>(null);
  const { report } = useDeclineReport();
  let isClosed = false;

  function drop() {
    const was = waiting.value;
    waiting.value = null;
    return was;
  }
  async function flush() {
    const now = drop();
    if (!now) return;
    const tell = report();
    const result = await send(now);
    if (result.kind === "done" || result.kind === "blocked") return;
    if (isClosed) tell(result.kind);
    else say(now, result);
  }
  function start(reservation: Reservation) {
    void flush();
    waiting.value = reservation;
  }

  const unsent = useUnsent();
  unsent.value = flush;
  const hidden = () => document.visibilityState === "hidden" && void flush();
  onMounted(() => document.addEventListener("visibilitychange", hidden));
  onBeforeUnmount(() => {
    document.removeEventListener("visibilitychange", hidden);
    isClosed = true;
    void flush();
    if (unsent.value === flush) unsent.value = null;
  });
  return { start, flush, drop, isDeclining: (id: string) => waiting.value?.id === id, waiting };
}

/** What a page still has to send before the branch is switched or the person logs out: afterwards it could not. */
export const useUnsent = () => useState<(() => Promise<void>) | null>("unsent", () => null);

/** Sends it, and waits a moment for the answer: a server that hangs must not keep anybody from leaving. */
export async function sendUnsent(unsent: (() => Promise<void>) | null) {
  if (!unsent) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([unsent(), new Promise((resolve) => (timer = setTimeout(resolve, PATIENCE_MS)))]);
  clearTimeout(timer);
}

/**
 * A "no" that did not work after its page was closed, for the layout: said on whatever page is open, also on the login
 * after a logout, so without anything of the guest. The next person who logs in does not see it.
 */
export function useDeclineReport() {
  const failure = useState<{ kind: "refused" | "unknown"; branch: string } | null>("decline-failure", () => null);
  const session = useAuthState();
  const { current } = useBranch();
  const thisLogin = useThisLogin();
  return {
    failure,
    /** call it when sending, and the result when the answer is there */
    report() {
      const isSameLogin = thisLogin();
      const branch = current.value;
      return (kind: "refused" | "unknown") => {
        if (isSameLogin() || !session.value?.loggedIn) failure.value = { kind, branch };
      };
    },
  };
}
