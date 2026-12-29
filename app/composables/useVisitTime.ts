import type { ReservationTimes } from "#shared/types/backoffice";

/**
 * Day and time of a visit. The moment is not kept but found: `startsAt` is the wanted time among the times of the day
 * that is shown, so a moment of another day cannot be shown or sent.
 *
 * | the times of the shown day        | `startsAt`                                                    | the page shows            |
 * | --------------------------------- | ------------------------------------------------------------- | ------------------------- |
 * | known, the wanted time is one     | that one                                                      | the time                  |
 * | known, it is none (closed, past)  | none; it stays wanted, for the next day that is picked        | "Bitte wählen", and why   |
 * | being read                        | none (`present`: only on the day the reservation has)         | "Wird geladen…"           |
 * | the read failed                   | the same                                                      | the error and a new try   |
 *
 * | event                             | what happens                                                                  |
 * | --------------------------------- | ----------------------------------------------------------------------------- |
 * | another day is picked             | its times are read, an answer for the day before is dropped                   |
 * | a time is picked                  | it is wanted from now on, by its time of day; "Jetzt" only while there is one |
 * | saving                            | waits for the read (`settled`), then takes `startsAt` or refuses              |
 */
export function useVisitTime(
  initial: string | undefined,
  /** the time a reservation has, which stays possible whatever the hours say now */
  present?: { day: string; startsAt: string; time: string; timeNote: string | null; clock: string },
) {
  const api = useBranchApi();
  /** undefined = today, by the server */
  const day = ref<string | undefined>(present?.day ?? initial);
  const answer = shallowRef<ReservationTimes | null>(null);
  const error = ref<string | null>(null);
  const reading = ref(false);
  const times = computed(() =>
    answer.value && (day.value === undefined || day.value === answer.value.day) ? answer.value : null,
  );
  const shownDay = computed(() => day.value ?? times.value?.day ?? "");

  let asked = 0;
  let last: Promise<void> = Promise.resolve();
  async function ask(number: number) {
    reading.value = true;
    error.value = null;
    try {
      const next = await api<ReservationTimes>(`/api/reservations/times${day.value ? `?day=${day.value}` : ""}`, {
        timeout: 15_000,
      });
      if (number === asked) answer.value = next;
    } catch (e) {
      if (number === asked) error.value = `Die Uhrzeiten konnten nicht geladen werden. ${errorMessage(e)}`;
    } finally {
      if (number === asked) reading.value = false;
    }
  }
  const read = () => (last = ask(++asked));
  // at once, not with the next rendering: nobody waits for an answer that belongs to the day before
  watch(day, () => void read(), { immediate: true, flush: "sync" });
  onScopeDispose(() => asked++);

  interface Option {
    startsAt: string;
    label: string;
    clock: string | null;
  }
  const options = computed<Option[]>(() => {
    const { now = null, times: quarters = [] } = times.value ?? {};
    const list: Option[] = [
      ...(now ? [{ ...now, clock: null }] : []),
      ...quarters.filter((t) => t.startsAt !== now?.startsAt),
    ];
    if (!present || present.day !== shownDay.value) return list;
    const { startsAt, time, timeNote, clock } = present;
    const label = `${time} (${[timeNote, "wie bisher"].filter(Boolean).join(", ")})`;
    const others = list.filter((t) => t.startsAt !== startsAt);
    // in its place, so that the list opens among the times around it
    const place = others.findIndex((t) => t.clock !== null && t.startsAt > startsAt);
    return others.toSpliced(place < 0 ? others.length : place, 0, { startsAt, label, clock });
  });
  const wanted = shallowRef<{ startsAt: string; clock: string | null } | null>(present ?? null);
  const startsAt = computed(() => {
    const want = wanted.value;
    if (!want) return "";
    const found =
      options.value.find((t) => t.startsAt === want.startsAt) ?? options.value.find((t) => t.clock === want.clock);
    return found?.startsAt ?? "";
  });

  return {
    day,
    shownDay,
    times,
    /** also while another day is read, for "Heute" and "Morgen" */
    known: answer,
    options,
    startsAt,
    error,
    reading,
    read,
    choose(moment: string) {
      wanted.value = options.value.find((t) => t.startsAt === moment) ?? null;
    },
    /** when the times of the day that is shown then are there, or could not be read */
    async settled() {
      let waited;
      do await (waited = last);
      while (waited !== last);
    },
  };
}
export type VisitTime = ReturnType<typeof useVisitTime>;
