<script setup lang="ts">
import { ChevronRight } from "@lucide/vue";
import type { Reservation, WalkInTable, WalkInTables } from "#shared/types/backoffice";
import type { LateAnswer } from "~/composables/useReservationMode";

/**
 * Guests at the door: how many, then a tap on the table. Every choice (people and table) has one `attemptId`:
 *
 * | event                       | what happens                                                                          |
 * | --------------------------- | ------------------------------------------------------------------------------------- |
 * | tap on a table, twice       | sends once                                                                            |
 * | done                        | closes, the page says where they sit                                                  |
 * | refused: the table is taken | says so, the free tables are read anew                                                |
 * | no answer                   | "vielleicht sitzen sie schon": the same table again seats them once                   |
 * | closed before the answer    | the page says how it ended (`late`)                                                   |
 *
 * | the table that was tapped before | it stands                                                                        |
 * | -------------------------------- | -------------------------------------------------------------------------------- |
 * | free for the whole visit         | first, with the large button                                                     |
 * | free for a short time            | among the short ones, and a line above says how long; the large button has the   |
 * |                                  | suggestion                                                                       |
 * | too small, or no longer free     | nowhere, and the line says why                                                   |
 */
const props = defineProps<{
  people?: number;
  table?: { id: string; name: string; maxPeople: number };
  /** the answer came after it was closed */
  late: (answer: LateAnswer) => void;
}>();
const emit = defineEmits<{
  close: [];
  seated: [reservation: Reservation];
  later: [people: number];
  /** refused: the day of the page is no longer the right one */
  refused: [];
}>();
let isClosed = false;
onScopeDispose(() => (isClosed = true));
const api = useBranchApi();
const people = ref<number | null>(props.people ?? null);
const answer = shallowRef<{ people: number; tables: WalkInTables } | null>(null);
const failure = ref<string | null>(null);
const error = ref<string | null>(null);
const sending = ref<string | null>(null);
const box = useTemplateRef<HTMLElement>("box");
const frame = useTemplateRef<{ focus: () => void }>("frame");
defineExpose({ focus: () => frame.value?.focus(), isTyped: () => false });

let asked = 0;
async function read() {
  const number = ++asked;
  const count = people.value;
  if (!count) return void (answer.value = null);
  failure.value = null;
  try {
    const tables = await api<WalkInTables>(`/api/reservations/walk-in?people=${count}`, { timeout: 15_000 });
    if (number === asked) answer.value = { people: count, tables };
  } catch (e) {
    if (number !== asked) return;
    answer.value = null;
    failure.value = errorMessage(e);
  }
}
watch(people, () => {
  error.value = null;
  void read();
});
if (people.value) void read();
onScopeDispose(() => asked++);

interface Option {
  key: string;
  tables: WalkInTable[];
  said: string;
  until: string | null;
  seats: string;
}
const now = computed(() => (answer.value?.people === people.value ? answer.value.tables : null));
/** The best one first: the table that was tapped, if it is free for the whole visit, else the suggestion; then what fits, larger ones, and short stays, the longest first. */
const options = computed(() => {
  const count = people.value ?? 0;
  const found = now.value?.tables ?? [];
  const single = (t: WalkInTable): Option => ({
    key: t.id,
    tables: [t],
    said: t.stillSeated ? `noch besetzt, ${t.said}` : t.said,
    until: t.until,
    seats: `für ${seatsLabel(t)}`,
  });
  const large = found.filter((t) => t.maxPeople >= count);
  const suggested = found.filter((t) => now.value!.suggested.includes(t.id));
  const isGroup = suggested.length > 1;
  const order = (t: WalkInTable) => [
    !t.until && t.id === props.table?.id,
    !t.until && !t.stillSeated && suggested.includes(t),
    !t.until && !t.stillSeated,
    !t.until,
    t.fits,
  ];
  const sorted = large.toSorted((a, b) => {
    const [x, y] = [order(a), order(b)];
    // for a short time only: the longest one first
    if (a.until && b.until && a.until !== b.until) return a.until > b.until ? -1 : 1;
    const i = x.findIndex((value, n) => value !== y[n]);
    return i < 0 ? a.maxPeople - b.maxPeople : x[i] ? -1 : 1;
  });
  const group: Option[] = isGroup
    ? [
        {
          key: suggested.map((t) => t.id).join(),
          tables: suggested,
          said: "zusammen, bitte prüfen, ob sie nebeneinander stehen",
          until: null,
          seats: `${suggested.reduce((sum, t) => sum + t.maxPeople, 0)} Plätze`,
        },
      ]
    : [];
  return [...group, ...sorted.map(single)];
});
const best = computed(() => options.value[0]);
/** why the table that was tapped is not the first one */
const tapped = computed(() => {
  const { table } = props;
  if (!table || !now.value || best.value?.key === table.id) return null;
  if (table.maxPeople < (people.value ?? 0))
    return `${tableTitle(table)} ist zu klein für ${personsLabel(people.value!)}.`;
  const own = options.value.find((o) => o.key === table.id);
  return own ? `${tableTitle(table)}: ${own.said}.` : `${tableTitle(table)} ist gerade nicht frei.`;
});
const others = computed(() => options.value.slice(1).filter((o) => !o.until));
/** the next guests come too soon: never the one that is suggested */
const short = computed(() => options.value.filter((o) => o.until));

const attempts = new Map<string, string>();
async function seat(option: Option) {
  if (sending.value || !people.value) return;
  const key = `${people.value}:${option.key}`;
  if (!attempts.has(key)) attempts.set(key, randomId());
  sending.value = option.key;
  error.value = null;
  try {
    const body = {
      attemptId: attempts.get(key),
      people: people.value,
      tableIds: option.tables.map((t) => t.id),
      ...(option.until && { until: option.until }),
    };
    const path = "/api/reservations/walk-in";
    const reservation = await api<Reservation>(path, { method: "POST", body, timeout: 30_000 });
    if (isClosed) return props.late({ what: "walk-in", guest: "", reservation });
    emit("seated", reservation);
  } catch (e) {
    if (isClosed) return props.late({ what: "walk-in", guest: personsLabel(people.value), error: e });
    const isUnknown = hasNoAnswer(e);
    if (refusalOf(e)) emit("refused");
    error.value = isUnknown
      ? `Keine Antwort. Vielleicht sitzen sie schon an ${tablesLabel(option.tables)}. Bitte noch einmal denselben Tisch antippen, es wird nichts doppelt eingetragen.`
      : errorMessage(e);
    if (!isUnknown) void read();
    await nextTick();
    box.value?.focus();
  } finally {
    sending.value = null;
  }
}
const lead = computed(() => (props.table ? `${tableTitle(props.table)}. ` : ""));
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <PanelFrame ref="frame" title="Gäste jetzt setzen" @close="emit('close')">
      <div class="space-y-3.5">
        <PeopleField v-model="people" />
        <div ref="box" tabindex="-1" class="outline-none empty:hidden"><ErrorAlert :message="error" /></div>
        <p
          v-if="!people"
          class="flex min-h-[4.5rem] items-center rounded-xl border border-dashed px-3.5 text-base text-muted-foreground"
        >
          {{ lead }}Wie viele Gäste sind es? Dann stehen hier die Tische, die jetzt frei sind.
        </p>
        <div v-else-if="failure" class="space-y-2">
          <ErrorAlert :message="failure" />
          <Button variant="outline" size="touch-sm" @click="read">Erneut versuchen</Button>
        </div>
        <p
          v-else-if="!now"
          class="flex min-h-[4.5rem] items-center rounded-xl border bg-muted/60 px-3.5 text-base text-muted-foreground"
        >
          Freie Tische werden gesucht…
        </p>
        <div v-else-if="!best" role="status" class="space-y-2.5 rounded-xl border border-booked-line bg-booked p-3.5">
          <p class="text-lg leading-tight font-semibold">Gerade ist kein Tisch frei für {{ personsLabel(people) }}</p>
          <Button variant="outline" size="touch-sm" class="w-full bg-card" @click="emit('later', people)"
            >Für später reservieren</Button
          >
        </div>
        <template v-else>
          <p v-if="tapped" class="text-base font-medium">{{ tapped }}</p>
          <p v-if="best.until" class="text-base font-medium">
            Für die ganze Zeit ist kein Tisch frei, nur bis die nächsten Gäste kommen:
          </p>
          <button
            v-else
            type="button"
            class="flex min-h-17 w-full cursor-pointer flex-col justify-center rounded-xl bg-go px-4 py-2 text-left text-go-foreground aria-disabled:opacity-60"
            :aria-disabled="!!sending"
            @click="seat(best)"
          >
            <span class="text-xl leading-tight font-semibold">{{
              sending === best.key ? "Speichert…" : `An ${tablesLabel(best.tables)} setzen`
            }}</span>
            <span class="text-sm"
              >{{ best.said }} · <span class="whitespace-nowrap">{{ best.seats }}</span></span
            >
          </button>
          <section
            v-for="[title, list] in [
              ['Auch frei', others],
              ['Nur kurz frei', short],
            ] as const"
            :key="title"
          >
            <template v-if="list.length">
              <h3 v-if="list !== short || !best.until" class="mb-1.5 text-sm font-semibold">{{ title }}</h3>
              <ul class="space-y-1.5">
                <li v-for="o in list" :key="o.key">
                  <button
                    type="button"
                    class="chip min-h-14 w-full justify-between gap-3 px-3.5 py-1.5 text-left"
                    :aria-disabled="!!sending"
                    @click="seat(o)"
                  >
                    <span class="min-w-0">
                      <span class="block text-base leading-tight font-semibold wrap-anywhere">{{
                        tablesLabel(o.tables)
                      }}</span>
                      <span class="block text-sm text-muted-foreground"
                        >{{ o.said }} · <span class="whitespace-nowrap">{{ o.seats }}</span></span
                      >
                    </span>
                    <span class="sr-only">, hier setzen</span>
                    <ChevronRight class="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </button>
                </li>
              </ul>
            </template>
          </section>
          <Button v-if="best.until" variant="outline" size="touch-sm" class="w-full" @click="emit('later', people)"
            >Für später reservieren</Button
          >
        </template>
      </div>
    </PanelFrame>
  </div>
</template>
