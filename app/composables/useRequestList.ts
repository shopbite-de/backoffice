import type { Reservation, ReservationDay } from "#shared/types/backoffice";

const CALM_MS = 10_000;
const SHOWN_MS = 60_000;

/**
 * The requests as they stand on the page. While somebody uses it nothing moves: an answer, a new request or one whose
 * time has run out changes words at its place, and only a calm page is put in order.
 *
 * | event                                          | the list                                                             |
 * | ---------------------------------------------- | -------------------------------------------------------------------- |
 * | it is opened                                   | those that wait, the most urgent first                               |
 * | a new one, nobody has touched the page for 10 s | at its place by urgency                                             |
 * | a new one, somebody has                        | at the end, until the page is calm                                   |
 * | answered here or by somebody else, cancelled   | stays at its place and says what became of it, without the two       |
 * | by the guest                                   | buttons, for a minute at least                                       |
 * | its time runs out                              | stays, says so; both buttons stay, because the answer can be late    |
 * | changed: another time, table or number         | stays with what is so now; its buttons are deaf for a moment         |
 * | another one with its telephone number comes or | its line about that stays as it is until the page is calm            |
 * | goes                                           |                                                                      |
 * | the requests could not be read                 | stays, with what the days say of them                                |
 * | it is in no list any more                      | stays, "Schon beantwortet"                                           |
 * | the page is calm, with every reading           | those that wait in their order, below them what was answered less    |
 * |                                                | than a minute ago. The one that is open stays                        |
 * | the other list is shown                        | put in order at once, without what was answered                      |
 *
 * A touch is a finger, a key or scrolling, anywhere on the page.
 */
export function useRequestList(isShown: () => boolean, openedId: () => string | null) {
  const shown = shallowRef<Reservation[]>([]);
  /** answered less than a minute ago */
  const fresh = new Map<string, ReturnType<typeof setTimeout>>();
  let isCalm = true;
  let calm: ReturnType<typeof setTimeout> | undefined;
  function touched() {
    isCalm = false;
    clearTimeout(calm);
    calm = setTimeout(() => (isCalm = true), CALM_MS);
  }
  const EVENTS = ["pointerdown", "keydown", "scroll", "touchmove", "wheel"] as const;
  onMounted(() => EVENTS.forEach((e) => document.addEventListener(e, touched, { capture: true, passive: true })));
  onBeforeUnmount(() => {
    EVENTS.forEach((e) => document.removeEventListener(e, touched, { capture: true }));
    clearTimeout(calm);
    fresh.forEach((timer) => clearTimeout(timer));
  });

  const gone = (r: Reservation): Reservation => ({
    ...r,
    phase: "other",
    steps: [],
    said: "Schon beantwortet",
    request: r.request && { ...r.request, hold: null, isUrgent: false, answer: "Schon beantwortet", by: null },
  });
  /** the line about the same number makes a card higher */
  const keepHeight = (was: Reservation, now: Reservation): Reservation =>
    isCalm || !now.request || !was.request
      ? now
      : { ...now, request: { ...now.request, sameNumber: was.request.sameNumber } };
  function put(day: ReservationDay | null) {
    // while another day is read they stay
    if (!day) return;
    const waiting = day.requests ?? [];
    const all = [...waiting, ...day.answered, ...day.reservations];
    const isKnown = day.requestsAre !== "failed";
    const now = shown.value.map((r) =>
      keepHeight(r, all.find((a) => a.id === r.id) ?? (awaitsAnswer(r) && isKnown ? gone(r) : r)),
    );
    for (const [i, r] of now.entries()) {
      if (!awaitsAnswer(shown.value[i]!) || awaitsAnswer(r)) continue;
      fresh.set(
        r.id,
        setTimeout(() => fresh.delete(r.id), SHOWN_MS),
      );
    }
    const added = waiting.filter((r) => awaitsAnswer(r) && !now.some((n) => n.id === r.id));
    shown.value = [...now, ...added];
    if (isCalm || !isShown()) tidy(waiting);
  }
  function tidy(waiting: Reservation[]) {
    const place = new Map(waiting.map((r, i) => [r.id, i]));
    const open = shown.value.filter(awaitsAnswer);
    const done = shown.value.filter((r) => !awaitsAnswer(r) && ((isShown() && fresh.has(r.id)) || r.id === openedId()));
    shown.value = [...open.sort((a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0)), ...done];
  }
  return {
    shown,
    put,
    /** the list is opened */
    tidy: (day: ReservationDay | null) => tidy(day?.requests ?? []),
    isCalm: () => isCalm,
    /** those the page wants to hear about, should they wait no longer: `asked` of the day */
    asked: () => shown.value.filter(awaitsAnswer).map((r) => `${r.id}@${r.day}`),
  };
}
