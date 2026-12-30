import type { Reservation } from "#shared/types/backoffice";

const WAIT_MS = 8000;

/**
 * "Ablehnen" with one tap, and no harm from a slip: the plugin cannot take a "no" back, so it is sent only after 8
 * seconds. Until then "Rückgängig" stands in the message, and nothing has happened.
 *
 * | event, while a "no" waits                               | what happens                                                |
 * | ------------------------------------------------------- | ----------------------------------------------------------- |
 * | "Rückgängig", or the request itself is opened           | nothing is sent, it can be answered as before               |
 * | 8 seconds, the message is closed or another one comes,  | it is sent                                                  |
 * | the page is left, the branch switched, the logout, the  |                                                             |
 * | screen goes dark or the tab is closed                   |                                                             |
 * | a second "no" for another request                       | the first one is sent, the second one waits                 |
 * | its time runs out                                       | nothing: the plugin takes the late "no" as well             |
 * | somebody else answers it or changes it, or the guest    | nothing is sent, the message says what is so now            |
 * | cancels (another revision)                              |                                                             |
 * | the same, but only the plugin knows it yet              | it refuses, and the message says what is so now             |
 * | the browser is killed                                   | nothing was sent: the request still waits for an answer     |
 *
 * Once it was sent it is a step like any other (`useReservationDay`), also when the answer is lost.
 */
export function useDecline(send: (reservation: Reservation) => Promise<void>) {
  const waiting = shallowRef<Reservation | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function drop() {
    clearTimeout(timer);
    const was = waiting.value;
    waiting.value = null;
    return was;
  }
  async function flush() {
    const now = drop();
    if (now) await send(now);
  }
  function start(reservation: Reservation) {
    void flush();
    waiting.value = reservation;
    timer = setTimeout(() => void flush(), WAIT_MS);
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
  return {
    start,
    flush,
    drop,
    isDeclining: (id: string) => waiting.value?.id === id,
    waiting,
  };
}

/** What a page still has to send before the branch is switched or the person logs out: afterwards it could not. */
export const useUnsent = () => useState<(() => Promise<void>) | null>("unsent", () => null);
