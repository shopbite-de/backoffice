import type { ReservationTimes, TimeOption } from "#shared/types/backoffice";

/** The time a visit has or should have: this moment, else the same time of day. */
export type WantedTime = Pick<TimeOption, "startsAt" | "clock">;

/**
 * Day and time of a visit. The moment is not kept but found: `chosen` is the wanted time among the times of the day
 * that is shown, so a moment of another day cannot be shown or sent.
 *
 * | the times of the shown day        | `chosen`                                                      | the page shows            |
 * | --------------------------------- | ------------------------------------------------------------- | ------------------------- |
 * | known, the wanted time is one     | that one                                                      | the time                  |
 * | known, it is none (closed, past)  | none; it stays wanted, for the next day that is picked        | the times, and why        |
 * | being read                        | none                                                          | "Uhrzeiten werden geladen" |
 * | the read failed                   | none (`present`: only on the day the reservation has)         | the error and a new try   |
 *
 * | event                             | what happens                                                                  |
 * | --------------------------------- | ----------------------------------------------------------------------------- |
 * | another day is picked             | its times are read, an answer for the day before is dropped                   |
 * | another number of people          | the same; the times of the day stay, but none is called full until the answer |
 * | a time is picked                  | it is wanted from now on, by its time of day                                  |
 * | saving                            | waits for the read (`settled`), then takes `chosen` or refuses                |
 */
export function useVisitTime(options: {
  /** undefined = today, by the server */
  day?: string;
  people: () => number | null;
  wanted?: WantedTime;
  /** the one that is changed; its time stays possible whatever the hours say now */
  present?: { id: string; day: string; startsAt: string; time: string; timeNote: string | null; clock: string } & {
    from: number;
    to: number;
  };
}) {
  const api = useBranchApi();
  const { present } = options;
  const day = ref<string | undefined>(present?.day ?? options.day);
  const answer = shallowRef<{ people: number | null; times: ReservationTimes } | null>(null);
  const error = ref<string | null>(null);
  const reading = ref(false);
  const times = computed(() => {
    const now = answer.value?.times;
    return now && (day.value === undefined || day.value === now.day) ? now : null;
  });
  const shownDay = computed(() => day.value ?? times.value?.day ?? "");

  let asked = 0;
  let last: Promise<void> = Promise.resolve();
  async function ask(number: number, people: number | null) {
    reading.value = true;
    error.value = null;
    const query = new URLSearchParams();
    if (day.value) query.set("day", day.value);
    if (people) query.set("people", String(people));
    if (people && present) query.set("reservation", present.id);
    if (people && present) query.set("own", present.startsAt);
    const search = String(query);
    try {
      const next = await api<ReservationTimes>(`/api/reservations/times${search && `?${search}`}`, { timeout: 15_000 });
      if (number === asked) answer.value = { people, times: next };
    } catch (e) {
      if (number === asked) error.value = `Die Uhrzeiten konnten nicht geladen werden. ${errorMessage(e)}`;
    } finally {
      if (number === asked) reading.value = false;
    }
  }
  const read = () => (last = ask(++asked, options.people()));
  // at once, not with the next rendering: nobody waits for an answer that belongs to the day before
  watch([day, options.people], () => void read(), { immediate: true, flush: "sync" });
  onScopeDispose(() => asked++);

  const list = computed<TimeOption[]>(() => {
    const isAsked = answer.value?.people === options.people();
    const found = (times.value?.times ?? []).map((t) => (isAsked ? t : { ...t, free: null }));
    if (!present || present.day !== shownDay.value || found.some((t) => t.startsAt === present.startsAt)) return found;
    // the read has failed, or this day has no times any more
    const { startsAt, time: label, timeNote: note, clock, from: at, to } = present;
    const part = found.findLast((t) => t.at <= at)?.part ?? 0;
    return [...found, { startsAt, label, note, clock, at, to, part, free: true }].sort((a, b) => a.at - b.at);
  });
  const wanted = shallowRef<WantedTime | null>(present ?? options.wanted ?? null);
  const chosen = computed(() => {
    const want = wanted.value;
    if (!want) return null;
    return (
      list.value.find((t) => t.startsAt === want.startsAt) ?? list.value.find((t) => t.clock === want.clock) ?? null
    );
  });

  return {
    day,
    shownDay,
    times,
    /** also while another day is read, for the days to choose from */
    known: computed(() => answer.value?.times ?? null),
    list,
    chosen,
    startsAt: computed(() => chosen.value?.startsAt ?? ""),
    wanted,
    error,
    reading,
    read,
    choose(time: WantedTime) {
      wanted.value = { startsAt: time.startsAt, clock: time.clock };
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
