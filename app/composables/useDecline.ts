import type { Reservation } from "#shared/types/backoffice";
import type { StepResult } from "./useReservationDay";

/** so long a logout waits for the answer to a "no" (`sendUnsent`); a switch of the branch sends it and waits for nothing */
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
 * | somebody else answers it or changes it, or the guest    | nothing is sent, the report says so                         |
 * | cancels (another revision)                              |                                                             |
 * | the same, but only the plugin knows it yet              | it refuses, and the report says so                          |
 * | the browser is killed                                   | nothing was sent: the request still waits for an answer     |
 *
 * Once it was sent it is a step like any other (`useReservationDay`), also when the answer is lost. By then anything can
 * be open, or the page left: so what did not work is said in one place only, above everything (`useDeclineReport`).
 */
export function useDecline(send: (reservation: Reservation) => Promise<StepResult>) {
  const waiting = shallowRef<Reservation | null>(null);
  const { report } = useDeclineReport();

  function drop() {
    const was = waiting.value;
    waiting.value = null;
    return was;
  }
  async function flush() {
    const now = drop();
    if (!now) return;
    const tell = report(now.id);
    const { kind } = await send(now);
    // blocked: another step of it was on its way
    tell(kind === "done" ? null : kind === "blocked" ? "refused" : kind);
  }
  /** somebody else was faster: it is not sent any more */
  function fail() {
    const was = drop();
    if (was) report(was.id)("refused");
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
    void flush();
    if (unsent.value === flush) unsent.value = null;
  });
  return { start, flush, drop, fail, isDeclining: (id: string) => waiting.value?.id === id, waiting };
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

export interface DeclineFailure {
  id: string;
  kind: "refused" | "unknown";
  branch: string;
}
/**
 * Every "no" that did not work, for the layout (`DeclineFailure.vue`): said on whatever page is open, also on the login
 * after a logout. So it holds nothing of the guest; only the reservation page can say who it is (`describe`).
 *
 * | event                                            | the report                                                      |
 * | ------------------------------------------------ | --------------------------------------------------------------- |
 * | refused, without an answer, or somebody else was | says it, above whatever is open                                 |
 * | faster while it waited                           |                                                                 |
 * | another one fails                                | counts both                                                     |
 * | the same one is declined after all               | says it no longer                                               |
 * | "Verstanden", or the way to the reservations     | goes                                                            |
 * | something else is done, opened, stored or left   | stays                                                           |
 * | the next person logs in                          | goes: they have nothing to do with it                           |
 */
export function useDeclineReport() {
  const failures = useState<DeclineFailure[]>("decline-failures", () => []);
  const describe = useState<((id: string) => string | null) | null>("decline-describe", () => null);
  const session = useAuthState();
  const { current } = useBranch();
  const thisLogin = useThisLogin();
  return {
    failures,
    describe,
    /** call it when sending, and the result when the answer is there; null: it was declined */
    report(id: string) {
      const isSameLogin = thisLogin();
      const branch = current.value;
      return (kind: DeclineFailure["kind"] | null) => {
        if (!isSameLogin() && session.value?.loggedIn) return;
        const others = failures.value.filter((f) => f.id !== id);
        if (kind) failures.value = [...others, { id, kind, branch }];
        else if (others.length < failures.value.length) failures.value = others;
      };
    },
  };
}
