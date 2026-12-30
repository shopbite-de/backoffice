import type { Reservation, ReservationDay, ReservationStep } from "#shared/types/backoffice";
import { isPassing } from "#shared/utils/outage";
import type { SaveState } from "./useSaveState";

const POLL_MS = 20_000;
const TIMEOUT = 30_000;
/** After a step the buttons mean something else at the same place: a second tap of a nervous finger must not count. */
const SETTLE_MS = 800;
/** the two answers to a request stand side by side: the message names the one that was tapped */
const ANSWERS: Partial<Record<ReservationStep, string>> = { confirm: "die Zusage", decline: "die Absage" };
const notStored = (step: ReservationStep | undefined) => {
  const what = step && ANSWERS[step];
  return what
    ? `${what.replace("d", "D")} ist nicht gespeichert.`
    : "Keine Antwort, es ist nicht gespeichert. Bitte noch einmal tippen.";
};

/** The last step may be stored (`unsure`), or is not; only its own button says so. */
export type FailedStep = { step: ReservationStep; kind: "unsure" | "refused" } | null;
/** What a step sends besides the revision. */
export type StepChange = {
  people?: number;
  startsAt?: string;
  name?: string;
  phone?: string | null;
  note?: string | null;
  tableIds?: string[];
};
/**
 * `done`: the plugin has done it, or had already. `refused`: nothing was changed, `error` says why and is shown where
 * the person tapped. `unknown`: no answer, it may have been done. `blocked`: nothing was sent.
 */
export type StepResult =
  { kind: "done"; reservation: Reservation } | { kind: "refused" | "unknown"; error: unknown } | { kind: "blocked" };

/**
 * The page of a day. Without a day it is today's by the server, so it goes on to the next day by itself.
 *
 * The page is in one state:
 *
 * | state   | meaning                                 | shows                                         | steps |
 * | ------- | --------------------------------------- | --------------------------------------------- | ----- |
 * | loading | nothing read of this day yet            | "wird geladen"                                | none  |
 * | failed  | the first read failed                   | the error; read again every 20 s              | none  |
 * | known   | read                                    | the day                                       | yes   |
 * | stale   | known, but the last read failed         | the day, and that it may be old               | yes   |
 * | off     | switched off, or the plugin has no book | that, and for the management the way to it    | none  |
 *
 * | event                                | what happens                                                                 |
 * | ------------------------------------ | ---------------------------------------------------------------------------- |
 * | page load, 20 s, the tab is seen     | reads, unless a read is on its way                                           |
 * | again                                |                                                                              |
 * | another day is picked                | → loading; an answer for the day before is dropped                           |
 * | today's date was in the address      | the page takes it out, so that today stays today after midnight              |
 * | a read is answered                   | → known. Dropped, and read again, when a step was answered since it was sent: |
 * |                                      | it could show the reservation as it was before                               |
 * | a read fails                         | loading → failed, known → stale, failed and stale stay                       |
 * | a read is refused: off, missing      | → off                                                                        |
 * | a read is refused: this person may   | → failed, and the guests of the day are taken from the screen                |
 * | not see it (403)                     |                                                                              |
 * | another branch is active (412)       | the state stays, the layout asks which one to show; that choice reads again  |
 *
 * Each reservation has its own state, so a slow step holds up nothing else:
 *
 * | state   | meaning                                                          | its buttons                    |
 * | ------- | ---------------------------------------------------------------- | ------------------------------ |
 * | idle    |                                                                  | work                           |
 * | sending | a step is on its way                                             | `aria-disabled`, taps are lost |
 * | unknown | a step got no answer, and the day was not read since             | the same                       |
 * | settled | it looks different, or may stand elsewhere, for less than 0.8 s  | the same                       |
 *
 * A form or "Rückgängig" may send its step while the reservation is unknown or settled: it names the revision it was
 * opened with, and what it sends does not change under the finger.
 *
 * | event                                | what happens                                                                 |
 * | ------------------------------------ | ---------------------------------------------------------------------------- |
 * | tap on a step                        | idle → sending, with the revision that is shown                              |
 * | answered                             | → settled; the answer takes its place in the list, then the day is read. What |
 * |                                      | takes it back (`UNDO`) names the revision of the answer, so it works at once |
 * | a read shows another revision, phase | → settled: a finger on its way to "Gäste sind da" must not hit "Gäste sind    |
 * | or other steps than before, or that  | weg", whoever has changed it                                                 |
 * | somebody is still at its table       |                                                                              |
 * | a read or an answer shows others, in | all → settled: the list has moved. Who is there, and who is finished, stands  |
 * | another order, or one has sat down   | in another list                                                              |
 * | or is finished                       |                                                                              |
 * | anything else moves a card: a line   | → settled, each one that stands elsewhere on the page (`hasMoved`)           |
 * | above it, a message in another card  |                                                                              |
 * | the same step sent again             | the plugin answers with the present reservation: as answered                 |
 * | refused: somebody else was faster    | → settled; the present reservation takes its place, the message says so      |
 * | refused: a table is taken            | → idle; the page lets the person choose another one (`TableForm`), unless     |
 * |                                      | something else was opened meanwhile                                          |
 * | refused: it is gone                  | → idle, the day is read                                                      |
 * | no answer, or an outage              | → unknown, "vielleicht gespeichert"; a read that was sent before is dropped. |
 * |                                      | The next one that is answered → settled, and says what is so: another        |
 * |                                      | revision takes the message away, the same one was not stored, and that stays |
 * | the page is closed meanwhile         | the step goes on, its answer is shown by nobody                              |
 * | an entry was stored or refused       | `readAgain`: a read that is on its way was sent before it and is dropped     |
 */
export function useReservationDay(
  day: Ref<string | undefined>,
  /** the requests on the page, as `<id>@<day>`: the answer says what became of those that wait no longer */
  asked: () => string[] = () => [],
) {
  const api = useBranchApi();
  const { current, elsewhere } = useBranch();
  const { mode, put } = useReservationMode();
  const branch = current.value;

  const data = shallowRef<ReservationDay | null>(null);
  /** everything of an answer: a request that waits, or was just answered, can be of any day */
  const everyOf = (d: ReservationDay) => [...(d.requests ?? []), ...d.answered, ...d.reservations];
  const failure = shallowRef<unknown>(null);
  const off = ref<string | null>(null);
  /** a plugin that is too old for this page answers the day all the same */
  const isOld = computed(() => mode.value === "missing");
  const state = computed(() => {
    if (off.value || isOld.value) return "off";
    if (!data.value) return failure.value ? "failed" : "loading";
    return failure.value ? "stale" : "known";
  });

  let closed = false;
  /** counts steps that have ended, with or without an answer */
  let steps = 0;
  let reading: { day: string | undefined } | null = null;

  async function read(): Promise<void> {
    if (closed || (reading && reading.day === day.value)) return;
    const mine = (reading = { day: day.value });
    const before = steps;
    try {
      const query = [mine.day && `day=${mine.day}`, ...asked().map((r) => `asked=${r}`)].filter(Boolean).join("&");
      const answer = await api<ReservationDay>(`/api/reservations/day${query && `?${query}`}`, { timeout: TIMEOUT });
      if (reading !== mine) return;
      if (before === steps) {
        settleChanged(data.value, answer);
        const all = everyOf(answer);
        data.value = answer;
        failure.value = null;
        off.value = null;
        if (mode.value === "off") put(branch, "book");
        for (const [id, revision] of unanswered) {
          if (notes.has(id) && all.some((r) => r.id === id && r.revision === revision)) {
            unsaved.set(id, revision);
            notes.set(id, { kind: "error", message: notStored(tried.get(id)) });
          } else notes.delete(id);
          settle(id);
        }
        unanswered.clear();
        for (const [id, revision] of unsaved) {
          if (all.some((r) => r.id === id && r.revision === revision)) continue;
          unsaved.delete(id);
          notes.delete(id);
        }
      }
    } catch (error) {
      if (reading !== mine || otherBranch(error)) return;
      const reason = refusalOf(error)?.reason;
      if (reason === "off" || reason === "missing") {
        off.value = reason;
        data.value = null;
        put(branch, reason);
      } else if (!isPassing((error as { statusCode?: number }).statusCode)) data.value = null;
      failure.value = error;
    } finally {
      if (reading === mine) reading = null;
    }
    if (before !== steps) await read();
  }
  /** something was done that a read on its way does not know yet */
  function readAgain() {
    steps++;
    void read();
  }

  watch(day, (now) => {
    // the same day by its other name, see the page
    if (!now && data.value?.isToday) return void read();
    data.value = null;
    failure.value = null;
    notes.clear();
    unsaved.clear();
    unanswered.clear();
    void read();
  });
  // stayed on this branch after all
  watch(elsewhere, (now) => !now && void read());
  const seen = () => document.visibilityState === "visible" && void read();
  let timer: ReturnType<typeof setInterval> | undefined;
  onMounted(() => {
    void read();
    timer = setInterval(() => void read(), POLL_MS);
    document.addEventListener("visibilitychange", seen);
  });
  onBeforeUnmount(() => {
    closed = true;
    reading = null;
    clearInterval(timer);
    document.removeEventListener("visibilitychange", seen);
  });

  // ids of reservations whose buttons are deaf, by the reason
  const sending = shallowReactive(new Map<string, ReservationStep>());
  /** with the revision that was sent */
  const unanswered = shallowReactive(new Map<string, number>());
  const settling = shallowReactive(new Map<string, ReturnType<typeof setTimeout>>());
  function settle(id: string) {
    clearTimeout(settling.get(id));
    settling.set(
      id,
      setTimeout(() => settling.delete(id), SETTLE_MS),
    );
  }
  const looks = (r: Reservation) => [r.id, r.revision, r.phase, r.steps, !!r.blockedBy].join();
  /** as on the page: who is there and who is finished have lists of their own */
  const order = (list: Reservation[]) => {
    const isHere = (r: Reservation) => r.phase === "seated" || r.phase === "over";
    const lists = [
      list.filter((r) => !isHere(r) && !isFinished(r)),
      list.filter(isHere),
      list.filter((r) => isFinished(r)),
    ];
    return lists.map((l) => l.map((r) => r.id).join()).join("|");
  };
  function settleChanged(before: ReservationDay | null, now: ReservationDay) {
    if (!before) return;
    const haveMoved = order(before.reservations) !== order(now.reservations);
    const known = new Set(everyOf(before).map(looks));
    if (haveMoved) for (const r of now.reservations) settle(r.id);
    for (const r of everyOf(now)) if (!known.has(looks(r))) settle(r.id);
  }
  /** a step that has changed nothing, by reservation, with its revision: said until there is another one */
  const unsaved = shallowReactive(new Map<string, number>());
  /** the last step that was sent, by reservation */
  const tried = new Map<string, ReservationStep>();
  /** what went wrong with a step, by reservation */
  const notes = shallowReactive(new Map<string, SaveState>());

  function show(reservation: Reservation) {
    if (!data.value) return;
    const before = data.value;
    const put = (list: Reservation[]) =>
      list.map((r) =>
        r.id === reservation.id && r.revision <= reservation.revision
          ? { ...reservation, fromYesterday: r.fromYesterday && !isFinished(reservation) }
          : r,
      );
    data.value = {
      ...before,
      reservations: put(before.reservations),
      requests: before.requests && put(before.requests),
      answered: put(before.answered),
    };
    settleChanged(before, data.value);
  }

  /** `form`: tapped in a form, which shows a refusal itself; `undo`: takes back what was just done */
  async function step(
    { id, revision }: Reservation,
    name: ReservationStep,
    change: StepChange = {},
    from: "card" | "undo" | "form" = "card",
  ): Promise<StepResult> {
    const isForm = from === "form";
    if (sending.has(id) || (from === "card" && (unanswered.has(id) || settling.has(id)))) return { kind: "blocked" };
    sending.set(id, name);
    tried.set(id, name);
    unanswered.delete(id);
    notes.delete(id);
    unsaved.delete(id);
    try {
      const body = { revision, ...change };
      const reservation = await api<Reservation>(`/api/reservations/${id}/${name}`, {
        method: "POST",
        body,
        timeout: TIMEOUT,
        // a "no" that waited is sent when the page is closed at the latest
        ...(name === "decline" && { keepalive: true }),
      });
      steps++;
      settle(id);
      show(reservation);
      return { kind: "done", reservation };
    } catch (error) {
      const refusal = refusalOf(error);
      const isUnknown = hasNoAnswer(error);
      // a read from before it still shows what was refused as possible
      if (refusal) steps++;
      if (refusal?.reservation) {
        settle(id);
        show(refusal.reservation);
      }
      const message = isUnknown
        ? `Keine Antwort. Vielleicht ist ${ANSWERS[name] ?? "es"} trotzdem gespeichert, es wird gerade nachgesehen.`
        : !refusal && ANSWERS[name]
          ? `${notStored(name)} ${errorMessage(error)}`
          : errorMessage(error);
      // a table is chosen in the form, which says why
      if (!isForm && refusal?.reason !== "taken") {
        notes.set(id, { kind: "error", message });
        if (!isUnknown && !refusal?.reservation) unsaved.set(id, revision);
      }
      // opened meanwhile, its button grows there
      if (name === "decline") settle(id);
      if (isUnknown) {
        steps++;
        unanswered.set(id, revision);
      }
      return { kind: isUnknown ? "unknown" : "refused", error };
    } finally {
      sending.delete(id);
      void read();
    }
  }

  return {
    data,
    state,
    failure,
    off: computed(() => off.value ?? (isOld.value ? "missing" : null)),
    read,
    readAgain,
    step,
    /** it stands elsewhere on the page, whatever the reason */
    hasMoved: settle,
    isBlocked: (id: string) => sending.has(id) || unanswered.has(id) || settling.has(id),
    /** the step that is on its way: its button says so, nothing is added for it */
    sending: (id: string) => sending.get(id) ?? null,
    note: (id: string) => notes.get(id) ?? null,
    /** the last step may be stored, or is not; null also when the present state is shown instead */
    failed: (id: string): FailedStep => {
      const kind = unanswered.has(id) ? "unsure" : unsaved.has(id) ? "refused" : null;
      return kind && { step: tried.get(id)!, kind };
    },
  };
}
