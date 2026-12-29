import type { Reservation, ReservationDay, ReservationStep } from "#shared/types/backoffice";
import { isPassing } from "#shared/utils/outage";
import type { SaveState } from "./useSaveState";

const POLL_MS = 20_000;
const TIMEOUT = 30_000;
/** After a step the buttons mean something else at the same place: a second tap of a nervous finger must not count. */
const SETTLE_MS = 800;

/** What a step sends besides the revision. */
export type StepChange = { startsAt?: string; tableIds?: string[] };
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
 * | state   | meaning                            | its buttons                    |
 * | ------- | ---------------------------------- | ------------------------------ |
 * | idle    |                                    | work                           |
 * | sending | a step is on its way               | `aria-disabled`, taps are lost |
 * | settled | answered less than 0.8 s ago       | the same                       |
 *
 * | event                                | what happens                                                                 |
 * | ------------------------------------ | ---------------------------------------------------------------------------- |
 * | tap on a step                        | idle → sending, with the revision that is shown                              |
 * | answered                             | → settled; the answer takes its place in the list, then the day is read      |
 * | the same step sent again             | the plugin answers with the present reservation: as answered                 |
 * | refused: somebody else was faster    | → settled; the present reservation takes its place, the message says so      |
 * | refused: a table is taken            | → idle; the page lets the person choose another one (`ReservationTableSheet`) |
 * | refused: it is gone                  | → idle, the day is read                                                      |
 * | no answer, or an outage              | → idle, "vielleicht gespeichert", the day is read; the next read says what   |
 * |                                      | is so and takes the message away, the same tap again changes nothing twice   |
 * | the page is closed meanwhile         | the step goes on, its answer is shown by nobody                              |
 */
export function useReservationDay(day: Ref<string | undefined>) {
  const api = useBranchApi();
  const { current, elsewhere } = useBranch();
  const { mode, put } = useReservationMode();
  const branch = current.value;

  const data = shallowRef<ReservationDay | null>(null);
  const failure = shallowRef<unknown>(null);
  const off = ref<string | null>(null);
  const state = computed(() => {
    if (off.value) return "off";
    if (!data.value) return failure.value ? "failed" : "loading";
    return failure.value ? "stale" : "known";
  });

  let closed = false;
  /** counts answered steps */
  let steps = 0;
  let reading: { day: string | undefined } | null = null;

  async function read(): Promise<void> {
    if (closed || (reading && reading.day === day.value)) return;
    const mine = (reading = { day: day.value });
    const before = steps;
    try {
      const answer = await api<ReservationDay>(`/api/reservations/day${mine.day ? `?day=${mine.day}` : ""}`, {
        timeout: TIMEOUT,
      });
      if (reading !== mine) return;
      if (before === steps) {
        data.value = answer;
        failure.value = null;
        off.value = null;
        if (mode.value !== "book") put(branch, "book");
        for (const [id, note] of notes) if (note.kind === "error" && unanswered.has(id)) notes.delete(id);
        unanswered.clear();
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

  watch(day, (now) => {
    // the same day by its other name, see the page
    if (!now && data.value?.isToday) return void read();
    data.value = null;
    failure.value = null;
    notes.clear();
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

  /** ids of reservations whose buttons are deaf */
  const blocked = shallowReactive(new Set<string>());
  /** what is said of a step, by reservation */
  const notes = shallowReactive(new Map<string, SaveState>());
  const unanswered = new Set<string>();

  function show(reservation: Reservation) {
    if (!data.value) return;
    const list = data.value.reservations;
    data.value = {
      ...data.value,
      reservations: list.map((r) =>
        r.id === reservation.id && r.revision <= reservation.revision
          ? { ...reservation, fromYesterday: r.fromYesterday }
          : r,
      ),
    };
  }

  /** `sheet`: the step was tapped in a sheet, which shows a refusal itself */
  async function step(
    { id, revision }: Reservation,
    name: ReservationStep,
    change: StepChange = {},
    sheet = false,
  ): Promise<StepResult> {
    if (blocked.has(id)) return { kind: "blocked" };
    blocked.add(id);
    unanswered.delete(id);
    if (!sheet) notes.set(id, { kind: "saving", message: "Speichert…" });
    else notes.delete(id);
    let settled = false;
    try {
      const body = { revision, ...change };
      const reservation = await api<Reservation>(`/api/reservations/${id}/${name}`, {
        method: "POST",
        body,
        timeout: TIMEOUT,
      });
      steps++;
      settled = true;
      notes.delete(id);
      show(reservation);
      return { kind: "done", reservation };
    } catch (error) {
      const refusal = refusalOf(error);
      const isUnknown = !refusal && isPassing((error as { statusCode?: number }).statusCode) && !isRefusedHere(error);
      if (refusal?.reservation) {
        steps++;
        settled = true;
        show(refusal.reservation);
      }
      const message = isUnknown
        ? "Keine Antwort. Vielleicht ist es trotzdem gespeichert, es wird gerade nachgesehen."
        : errorMessage(error);
      // a table is chosen in the sheet, which says why
      if (!sheet && refusal?.reason !== "taken") notes.set(id, { kind: "error", message });
      else if (!sheet) notes.delete(id);
      if (isUnknown) unanswered.add(id);
      return { kind: isUnknown ? "unknown" : "refused", error };
    } finally {
      if (settled) setTimeout(() => blocked.delete(id), SETTLE_MS);
      else blocked.delete(id);
      void read();
    }
  }

  return {
    data,
    state,
    failure,
    off,
    read,
    step,
    isBlocked: (id: string) => blocked.has(id),
    note: (id: string) => notes.get(id) ?? null,
  };
}

/** Refused before anything was sent. */
const isRefusedHere = (error: unknown) => error instanceof BranchSwitching;
