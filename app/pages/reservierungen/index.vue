<script setup lang="ts">
import { CalendarOff, DoorOpen, Plus, Settings2, TriangleAlert } from "@lucide/vue";
import { useMediaQuery, useOnline } from "@vueuse/core";
import type { DayTable, FreeTables, Reservation, ReservationStep } from "#shared/types/backoffice";
import type { Notice } from "~/components/DayNotice.vue";
import type { StepResult } from "~/composables/useReservationDay";
import type { WantedTime } from "~/composables/useVisitTime";
import type { PlanSlot, VisitPreview } from "~/utils/timePlan";

/**
 * One day of the reservation book, today first. States of the day and of a step: useReservationDay.
 *
 * From 768 px it is the plan of the tables over time with a column beside it, on phones the guests in the order of time
 * or the tables. Whatever is opened takes that column, on phones a sheet or the whole screen:
 *
 * | panel     | what                                              | closes                                          |
 * | --------- | ------------------------------------------------- | ----------------------------------------------- |
 * | detail    | a reservation, as it is now                       | after a step that was done                      |
 * | new       | a new entry; the plan shows its day and its place | when it is stored                               |
 * | change    | the same form with what is there                  | when it is stored, or somebody was faster       |
 * | table     | another table for a step whose own one is taken   | the same                                        |
 * | walkIn    | guests at the door                                | when they sit                                   |
 * | tableCard | phones: one table of the day                      | when something else is opened                   |
 *
 * All of them close with their button, with Escape and with "back" of the browser (`zeige` in the address, which names
 * the panel only). A new entry with something typed asks first.
 */
definePageMeta({ capability: "reservations", fills: true });
const route = useRoute();
const router = useRouter();
const session = useAuthState();
const maySetUp = computed(() => session.value?.loggedIn && session.value.capabilities.includes("reservationSetup"));
const isWide = useMediaQuery("(min-width: 48rem)");
const isOnline = useOnline();
useHead({ title: "Reservierungen" });
useKeyboard();

type Table = Pick<DayTable, "id" | "name" | "maxPeople">;
type Panel =
  | { kind: "detail"; id: string }
  | { kind: "new"; time?: WantedTime; table?: Table; people?: number }
  | { kind: "change"; reservation: Reservation }
  | { kind: "table"; reservation: Reservation; step: ReservationStep; free: FreeTables }
  | { kind: "walkIn"; people?: number; table?: Table }
  | { kind: "tableCard"; id: string };
const panel = shallowRef<Panel | null>(null);
const preview = shallowRef<VisitPreview | null>(null);

const picked = computed(() => {
  const { tag } = route.query;
  return typeof tag === "string" && /^2\d{3}-\d{2}-\d{2}$/.test(tag) ? tag : undefined;
});
/** The day of the plan: that of the form while one is open, so that the person sees where the guests will sit. */
const day = computed(() => {
  const wanted = preview.value?.day;
  if (!wanted) return picked.value;
  // today by its date is today
  return !picked.value && data.value?.isToday && data.value.day === wanted ? undefined : wanted;
});
// `day` reads it only later

const book = useReservationDay(day);
const { data, state, failure, off, read, step, hasMoved, isBlocked, note } = book;
const { isOverdue } = useReservationMode();
/** without a network the layout says so */
const isStale = computed(() => state.value === "stale" && isOnline.value);
const go = (to: string | undefined) => {
  notice.value = null;
  return navigateTo({ query: to ? { tag: to } : {} });
};
// today by its date would stay on that day after midnight
watch(
  data,
  (now) => now?.isToday && picked.value === now.day && router.replace({ query: { ...route.query, tag: undefined } }),
);

/* What the plan shows of the day */
const pickedView = ref<string | null>(null);
// noon was picked: in the evening the plan goes on to the evening
watch(
  () => (data.value?.isToday ? data.value.view : null),
  () => (pickedView.value = null),
);
const view = computed(() => {
  const views = data.value?.views ?? [];
  const wanted = preview.value?.part ?? pickedView.value;
  return views.find((v) => v.label === wanted) ?? views[data.value?.view ?? 0] ?? null;
});
const viewOptions = computed(() =>
  (data.value?.views ?? []).map((v) => {
    const inIt = data.value!.reservations.filter(
      (r) => !["noShow", "cancelled"].includes(r.phase) && r.from < v.to && r.to > v.from,
    );
    return { value: v.label, label: v.label, count: inIt.length };
  }),
);
const hasTables = computed(() => !!data.value?.rooms.length);
/** phones: the guests, or the tables */
const tab = ref<"guests" | "tables">("guests");
const tabs = computed(() => {
  const open = data.value?.reservations.filter((r) => !isFinished(r)).length ?? 0;
  const free = data.value?.rooms.flatMap((r) => r.tables).filter((t) => t.now?.use === "free").length ?? 0;
  return [
    { value: "guests", label: "Gäste", count: open },
    { value: "tables", label: "Tische", ...(data.value?.isToday && { count: `${free} frei` }) },
  ];
});

/* Panels. The address follows them, so "back" closes one; it never opens one but the empty form. */
const panelView = useTemplateRef<{
  focus: () => void;
  isTyped: () => boolean;
  take?: (table: Table, time: WantedTime) => void;
}>("panelView");
/** the address has an entry of its own for the panel */
let isPushed = false;
let closing: Promise<void> | null = null;
/** where the focus goes back to: a bar or an entry of the list, a gap of the plan; else the button for a new one */
let opener: string | null = null;
async function show(next: Panel) {
  const wasOpen = !!panel.value;
  if (!wasOpen) {
    const { open, key } =
      document.activeElement?.closest<HTMLElement>("[data-open], [data-key]")?.dataset ?? ({} as DOMStringMap);
    opener = open ? `[data-open="${open}"]` : key ? `[data-key="${key}"]` : null;
  }
  notice.value = null;
  if (next.kind !== "new" && next.kind !== "change") preview.value = null;
  panel.value = next;
  await nextTick();
  panelView.value?.focus();
  await closing;
  if (panel.value !== next) return;
  const query = { ...route.query, zeige: next.kind };
  if (wasOpen && isPushed) return void router.replace({ query });
  isPushed = true;
  await router.push({ query });
}
/** `to`: the day to show then, when it is not the one from before */
async function hide(to?: string | null) {
  if (!panel.value) return;
  panel.value = null;
  preview.value = null;
  const query = { ...route.query, zeige: undefined, ...(to !== undefined && { tag: to ?? undefined }) };
  if (isPushed && to === undefined) {
    closing = new Promise((resolve) => {
      const stop = router.afterEach(() => (stop(), resolve()));
      router.back();
    });
  } else closing = router.replace({ query }).then(() => undefined);
  isPushed = false;
  await closing;
}
/** closed by the person: the focus goes back to what was opened */
async function dismiss() {
  void hide();
  await nextTick();
  const back = (opener && document.querySelector<HTMLElement>(opener)) || document.getElementById("neu");
  back?.focus({ preventScroll: true });
}
const askDiscard = ref(false);
const wouldLose = () => panel.value?.kind === "new" && !!panelView.value?.isTyped();
function requestClose() {
  if (wouldLose()) askDiscard.value = true;
  else void dismiss();
}
onScopeDispose(
  router.beforeEach((to, from) => {
    const isLeaving = to.path !== from.path;
    if (!wouldLose() || !(isLeaving || (isPushed && from.query.zeige && !to.query.zeige))) return;
    askDiscard.value = true;
    return false;
  }),
);
watch(
  () => route.query.zeige,
  (now) => {
    if (now || !isPushed) return;
    isPushed = false;
    panel.value = null;
    preview.value = null;
  },
);
onMounted(() => {
  const { zeige } = route.query;
  if (zeige === "new") void show({ kind: "new" });
  else if (zeige) void router.replace({ query: { ...route.query, zeige: undefined } });
});

/** The one that is open, as it is now; gone from the day it closes. */
const opened = computed(() => {
  const now = panel.value;
  return now?.kind === "detail" ? (data.value?.reservations.find((r) => r.id === now.id) ?? null) : null;
});
watch([opened, state], () => panel.value?.kind === "detail" && data.value && !opened.value && void hide());
const openedTable = computed(() => {
  const now = panel.value;
  if (now?.kind !== "tableCard") return null;
  return data.value?.rooms.flatMap((r) => r.tables).find((t) => t.id === now.id) ?? null;
});
const selected = computed(() => {
  const now = panel.value;
  if (now?.kind === "detail") return now.id;
  return now?.kind === "change" || now?.kind === "table" ? now.reservation.id : fresh.value;
});
/** the entry that was made last is marked on the plan */
const fresh = ref<string | null>(null);

function open(r: Reservation) {
  if (wouldLose())
    return void (notice.value = { kind: "error", message: `Belegt: ${guestName(r)}, ${r.time} bis ${r.until} Uhr` });
  fresh.value = null;
  void show({ kind: "detail", id: r.id });
}
function create(table: DayTable, slot: PlanSlot) {
  // a form is open: the tap moves it there
  if (panel.value?.kind === "new" || panel.value?.kind === "change") return panelView.value?.take?.(table, slot);
  void show({ kind: "new", table, time: slot });
}
const openNew = () => show({ kind: "new" });
const openWalkIn = async () => {
  if (data.value && !data.value.isToday) await navigateTo({ query: {} });
  await show({ kind: "walkIn" });
};

/* Steps */
type Undo = { reservation: Reservation; steps: ReservationStep[] };
const notice = ref<(Notice & { undo?: Undo }) | null>(null);
const noticeLine = useTemplateRef<{ focus: () => void }>("noticeLine");
const isUndoing = ref(false);
/** Nothing of one day stays on the page of another one. */
watch(picked, () => {
  notice.value = notice.value?.kind === "done" && fresh.value ? notice.value : null;
});

const areFree = (r: Reservation) => `${tablesLabel(r.tables)} ${r.tables.length > 1 ? "sind" : "ist"} wieder frei`;
const DONE: Record<ReservationStep, (r: Reservation) => string> = {
  seat: (r) => `${guestName(r)}: am ${tablesLabel(r.tables)}`,
  free: (r) => `${areFree(r)} (${guestName(r)})`,
  change: (r) =>
    `Geändert: ${guestName(r)}, ${personsLabel(r.people)}, ${r.dayLabel}, ${timeOf(r)}, ${tablesLabel(r.tables)}`,
  "no-show": (r) =>
    r.phase === "noShow" ? `${guestName(r)}: nicht gekommen, ${areFree(r)}` : `${guestName(r)} wird wieder erwartet`,
  cancel: (r) => `Storniert: ${guestName(r)}, ${timeOf(r)}`,
  restore: (r) => `Wieder eingetragen: ${guestName(r)}, ${timeOf(r)}, ${tablesLabel(r.tables)}`,
  resume: (r) => `${guestName(r)}: wieder am ${tablesLabel(r.tables)}`,
};

/** After a step the focus goes where the person can read what has become of it, never to another button. */
async function say(message: string, more: Partial<Notice & { undo: Undo }> = {}) {
  notice.value = { kind: "done", message, canUndo: !!more.undo, ...more };
  await nextTick();
  noticeLine.value?.focus();
}
function undoOf(before: ReservationStep, now: Reservation): Undo | undefined {
  const back = UNDO[before];
  // from here a `no-show` would be what it says
  if (!back || !now.steps.includes(back)) return undefined;
  return { reservation: now, steps: [back] };
}

async function run(reservation: Reservation, name: ReservationStep, change = {}, from?: "form"): Promise<StepResult> {
  notice.value = null;
  fresh.value = null;
  const result = await step(reservation, name, change, from);
  if (result.kind === "refused" && refusalOf(result.error)?.reason === "taken" && from !== "form") {
    // their table is not free yet, or no longer
    void show({ kind: "table", reservation, step: name, free: refusalOf(result.error)!.free! });
  }
  return result;
}
async function tap(reservation: Reservation, name: ReservationStep, stays = false) {
  if (name === "change") return void show({ kind: "change", reservation });
  const result = await run(reservation, name);
  if (result.kind !== "done") return;
  if (panel.value?.kind === "detail" && !stays) void hide();
  const undo = undoOf(name, result.reservation);
  await say(DONE[name](result.reservation), undo && { undo });
}
async function closeForm(result?: StepResult) {
  if (!result) return requestClose();
  const was = panel.value;
  if (was?.kind !== "change" && was?.kind !== "table") return;
  const name = was.kind === "change" ? "change" : was.step;
  if (result.kind === "done") {
    const { reservation } = result;
    void hide(name === "change" ? dayQuery(reservation.day) : undefined);
    fresh.value = reservation.id;
    const undo = undoOf(name, reservation);
    await say(DONE[name](reservation), undo && { undo });
  } else {
    void hide();
    await say(errorMessage((result as { error?: unknown }).error), { kind: "error" });
  }
}
/** what `tag` is for a day; none for today */
const dayQuery = (of: string) => (data.value?.isToday && data.value.day === of ? null : of);
async function entered(r: Reservation) {
  void hide(dayQuery(r.day));
  void read();
  if (r.phase === "cancelled") return;
  fresh.value = r.id;
  await say(
    `Eingetragen: ${guestName(r)}, ${personsLabel(r.people)}, ${r.dayLabel}, ${timeOf(r)}, ${tablesLabel(r.tables)}`,
  );
}
async function seated(r: Reservation) {
  void hide();
  void read();
  fresh.value = r.id;
  // nobody expects them: taken back, they are gone from the book
  await say(`${personsLabel(r.people)} an ${tablesLabel(r.tables)} gesetzt, bis etwa ${r.until} Uhr`, {
    undo: { reservation: r, steps: ["no-show", "cancel"] },
  });
}
async function undo() {
  const back = notice.value?.undo;
  if (!back || isUndoing.value) return;
  isUndoing.value = true;
  let now = back.reservation;
  try {
    for (const name of back.steps) {
      const result = await step(now, name, {}, "undo");
      if (result.kind === "blocked") return;
      if (result.kind !== "done") {
        const free = refusalOf(result.error)?.free;
        if (free) return void show({ kind: "table", reservation: now, step: name, free });
        return void (await say(errorMessage(result.error), { kind: "error" }));
      }
      now = result.reservation;
    }
    fresh.value = null;
    await say(back.steps.length > 1 ? "Zurückgenommen" : DONE[back.steps[0]!](now));
  } finally {
    isUndoing.value = false;
  }
}

/* Items of the list come and go above others: what has moved must not be tapped by a finger on its way. */
const list = useTemplateRef<HTMLElement>("list");
let places = new Map<string, number>();
onUpdated(() => {
  const before = places;
  places = new Map();
  for (const row of list.value?.querySelectorAll<HTMLElement>("[data-reservation]") ?? []) {
    const id = row.dataset.reservation!;
    // in the list, not on the screen: scrolling is no reason
    places.set(id, row.offsetTop);
    if (before.has(id) && before.get(id) !== row.offsetTop) hasMoved(id);
  }
});

const TITLES: Record<Panel["kind"], string> = {
  detail: "Reservierung",
  new: "Neue Reservierung",
  change: "Reservierung ändern",
  table: "An welchen Tisch?",
  walkIn: "Gäste jetzt setzen",
  tableCard: "Tisch",
};
const isForm = computed(() => !!panel.value && !["detail", "tableCard"].includes(panel.value.kind));
const LEGEND = [
  ["reserviert", LOOKS.booked],
  ["Gäste sind da", LOOKS.seated],
  ["überfällig", LOOKS.late],
];
</script>

<template>
  <div class="relative flex flex-col gap-3 md:min-h-0 md:flex-1" :class="isForm && 'md:pr-[24.75rem]'">
    <template v-if="state === 'off'">
      <h1 class="text-2xl font-semibold">Reservierungen</h1>
      <Card class="max-w-2xl">
        <CardContent class="space-y-3 text-base">
          <p class="font-medium">
            {{
              off === "missing"
                ? "Für Reservierungen ist eine neuere Version des ShopBite-Plugins nötig."
                : "Reservierungen sind ausgeschaltet."
            }}
          </p>
          <Button v-if="maySetUp && off === 'off'" size="touch" as-child>
            <NuxtLink to="/reservierungen/einstellungen">Reservierungen einrichten</NuxtLink>
          </Button>
        </CardContent>
      </Card>
    </template>

    <template v-else>
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2.5">
        <DayHeading :day="data" :picked="day" :fixed="isWide && !!preview" class="w-full lg:w-auto" @pick="go" />
        <SegmentedChoice
          v-if="isWide && viewOptions.length > 1 && view"
          label="Teil des Tages"
          :options="viewOptions"
          :model-value="view.label"
          @update:model-value="pickedView = String($event)"
        />
        <div v-if="isWide && !isForm" class="ml-auto flex gap-2">
          <Button v-if="data && !data.isToday" variant="outline" size="touch" class="bg-card" @click="go(undefined)"
            >Heute</Button
          >
          <Button
            v-else-if="hasTables"
            variant="outline"
            size="touch"
            class="bg-card lg:max-xl:px-3"
            @click="openWalkIn"
            ><DoorOpen class="lg:max-xl:hidden" aria-hidden="true" />Gäste jetzt setzen</Button
          >
          <Button id="neu" size="touch" class="lg:max-xl:px-3" @click="openNew"
            ><Plus aria-hidden="true" />Reservierung</Button
          >
        </div>
      </div>

      <p
        v-if="data?.holiday && data.reservations.some((r) => !isFinished(r))"
        class="flex items-start gap-2 rounded-xl border border-warning-border bg-warning px-3.5 py-2.5 text-base font-medium text-warning-foreground"
      >
        <CalendarOff class="mt-0.5 size-5 shrink-0" aria-hidden="true" />An diesem Tag ist geschlossen, es gibt aber
        Reservierungen. Bitte rufen Sie die Gäste an.
      </p>
      <p
        v-if="isOverdue"
        class="flex items-start gap-2 rounded-xl border border-warning-border bg-warning px-3.5 py-2 text-base text-warning-foreground"
      >
        <TriangleAlert class="mt-0.5 size-5 shrink-0" aria-hidden="true" />Alte Reservierungen werden gerade nicht
        gelöscht. {{ maySetUp ? "Mehr dazu in den Einstellungen." : "Bitte geben Sie der Leitung Bescheid." }}
      </p>
      <!-- tablets and wider: the plan, and beside it who comes next or what is open -->
      <div
        class="gap-3 md:grid md:min-h-0 md:flex-1"
        :class="
          isForm
            ? 'md:grid-rows-1'
            : 'md:max-lg:grid-rows-[minmax(0,max-content)_minmax(16rem,1fr)] lg:grid-cols-[minmax(0,1fr)_18.5rem] 2xl:grid-cols-[minmax(0,1fr)_23rem]'
        "
      >
        <LoadError v-if="state === 'failed'" :error="failure as Error" :retry="read" />
        <!-- phones: who comes next, or the tables -->
        <template v-else-if="!isWide">
          <SegmentedChoice
            class="mb-3"
            label="Ansicht"
            :options="tabs"
            :model-value="tab"
            @update:model-value="tab = $event as 'guests' | 'tables'"
          />
          <p v-if="!data" class="py-10 text-center text-base text-muted-foreground">Reservierungen werden geladen…</p>
          <div v-else ref="list" class="relative pb-32">
            <div v-if="!hasTables" class="space-y-3 rounded-xl border border-dashed px-4 py-6 text-center">
              <p class="text-lg font-semibold">Es sind noch keine Tische eingerichtet</p>
              <Button v-if="maySetUp" size="touch" as-child
                ><NuxtLink to="/reservierungen/tische">Tische einrichten</NuxtLink></Button
              >
            </div>
            <TableTiles
              v-else-if="tab === 'tables'"
              :day="data"
              @open="(table) => show({ kind: 'tableCard', id: table.id })"
            />
            <VisitList v-else :day="data" :is-blocked="isBlocked" :note="note" quick @open="open" @step="tap" />
            <nav v-if="maySetUp" aria-label="Einrichtung" class="mt-5 flex flex-wrap gap-2 border-t pt-3">
              <Button variant="ghost" size="touch-sm" class="font-medium text-muted-foreground" as-child>
                <NuxtLink to="/reservierungen/tische"><Settings2 aria-hidden="true" />Räume und Tische</NuxtLink>
              </Button>
              <Button variant="ghost" size="touch-sm" class="font-medium text-muted-foreground" as-child>
                <NuxtLink to="/reservierungen/einstellungen">Einstellungen</NuxtLink>
              </Button>
            </nav>
          </div>
        </template>
        <div
          v-else-if="!data"
          class="grid place-items-center rounded-2xl border bg-card text-base text-muted-foreground"
        >
          Reservierungen werden geladen…
        </div>
        <div v-else-if="!hasTables" class="grid place-items-center rounded-2xl border bg-card p-6">
          <div class="space-y-3 text-center">
            <p class="text-lg font-semibold">Es sind noch keine Tische eingerichtet</p>
            <Button v-if="maySetUp" size="touch" as-child
              ><NuxtLink to="/reservierungen/tische">Tische einrichten</NuxtLink></Button
            >
          </div>
        </div>
        <div v-else-if="!view" class="grid place-items-center rounded-2xl border bg-card p-6 text-center">
          <div class="space-y-1">
            <CalendarOff class="mx-auto mb-2 size-8 text-muted-foreground" aria-hidden="true" />
            <p class="text-lg font-semibold">
              {{ data.holiday ? "Feiertag oder Urlaub, geschlossen" : "An diesem Tag ist geschlossen" }}
            </p>
          </div>
        </div>
        <TimePlan
          v-else
          :day="data"
          :view="view"
          :selected="selected"
          :preview="preview"
          @open="open"
          @create="create"
        />

        <SidePanel
          :open="!!panel"
          :title="panel ? TITLES[panel.kind] : ''"
          :is-form="isForm"
          :is-full="panel?.kind === 'new' || panel?.kind === 'change'"
          :is-wide="isWide"
          :focus="() => panelView?.focus()"
          @close="requestClose"
        >
          <template v-if="panel">
            <VisitDetail
              v-if="panel.kind === 'detail' && opened"
              ref="panelView"
              :key="panel.id"
              :reservation="opened"
              :blocked="isBlocked(opened.id)"
              :note="note(opened.id)"
              @close="dismiss"
              @step="tap(opened, $event)"
              @free="
                (id) =>
                  tap(
                    data!.reservations.find((r) => r.id === id)!,
                    'free',
                    true,
                  )
              "
            />
            <VisitForm
              v-else-if="panel.kind === 'new' || panel.kind === 'change'"
              ref="panelView"
              :key="panel.kind"
              :day="data?.isPast ? undefined : picked"
              :view="view?.label"
              v-bind="
                panel.kind === 'new'
                  ? { time: panel.time, table: panel.table, people: panel.people }
                  : {
                      before: panel.reservation,
                      send: (c) => run((panel as { reservation: Reservation }).reservation, 'change', c, 'form'),
                    }
              "
              @preview="preview = $event"
              @entered="entered"
              @close="closeForm"
            />
            <TableForm
              v-else-if="panel.kind === 'table'"
              ref="panelView"
              :key="`${panel.reservation.id}-${panel.step}`"
              :reservation="panel.reservation"
              :step="panel.step"
              :free="panel.free"
              :send="
                (c) =>
                  run(
                    (panel as { reservation: Reservation }).reservation,
                    (panel as { step: ReservationStep }).step,
                    c,
                    'form',
                  )
              "
              @close="closeForm"
            />
            <WalkIn
              v-else-if="panel.kind === 'walkIn'"
              ref="panelView"
              :people="panel.people"
              :table="panel.table"
              @close="dismiss"
              @seated="seated"
              @later="(people) => show({ kind: 'new', people })"
            />
            <TablePanel
              v-else-if="panel.kind === 'tableCard' && openedTable"
              ref="panelView"
              :day="data!"
              :table="openedTable"
              @close="dismiss"
              @open="open"
              @reserve="show({ kind: 'new', table: openedTable })"
              @seat="show({ kind: 'walkIn', table: openedTable })"
            />
          </template>
          <template #rest>
            <div
              ref="list"
              class="relative min-h-0 flex-1 overflow-y-auto overscroll-contain p-3.5 [scrollbar-gutter:stable]"
            >
              <VisitList v-if="data" :day="data" :is-blocked="isBlocked" :note="note" @open="open" @step="tap" />
            </div>
          </template>
        </SidePanel>
      </div>

      <!-- below the plan: what the last tap did, else what the colours mean -->
      <div v-if="isWide" v-show="!isForm || notice || isStale" class="flex min-h-12 items-center gap-x-5 gap-y-1">
        <DayNotice
          ref="noticeLine"
          class="max-w-3xl"
          :class="(notice || isStale) && 'flex-1'"
          :notice="notice"
          :stale="isStale"
          :busy="isUndoing"
          @undo="undo"
          @close="notice = null"
        />
        <ul v-if="!notice && !isStale && view" class="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <li v-for="[name, look] in LEGEND" :key="name" class="flex items-center gap-1.5">
            <span class="size-3.5 rounded border" :class="look" />{{ name }}
          </li>
        </ul>
        <nav v-if="maySetUp && !isForm" aria-label="Einrichtung" class="ml-auto flex">
          <Button variant="ghost" size="touch-sm" class="font-medium text-muted-foreground" as-child>
            <NuxtLink to="/reservierungen/tische"><Settings2 aria-hidden="true" />Tische</NuxtLink>
          </Button>
          <Button variant="ghost" size="touch-sm" class="font-medium text-muted-foreground" as-child>
            <NuxtLink to="/reservierungen/einstellungen">Einstellungen</NuxtLink>
          </Button>
        </nav>
      </div>

      <!-- phones: the two buttons are always within reach of the thumb -->
      <div v-else class="fixed inset-x-0 bottom-[var(--nav-bottom)] z-30 space-y-2 border-t bg-card px-3 py-2">
        <DayNotice
          ref="noticeLine"
          :notice="notice"
          :stale="isStale"
          :busy="isUndoing"
          @undo="undo"
          @close="notice = null"
        />
        <div class="grid grid-cols-2 gap-2">
          <Button v-if="data && !data.isToday" variant="outline" size="touch" class="px-2" @click="go(undefined)"
            >Zurück zu heute</Button
          >
          <Button v-else variant="outline" size="touch" class="px-2" :aria-disabled="!hasTables" @click="openWalkIn"
            >Gäste jetzt setzen</Button
          >
          <Button id="neu" size="touch" class="px-2" @click="openNew"><Plus aria-hidden="true" />Reservierung</Button>
        </div>
      </div>
    </template>
    <AlertDialog v-model:open="askDiscard">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Eintrag verwerfen?</AlertDialogTitle>
          <AlertDialogDescription>Was Sie eingetippt haben, ist dann weg.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Weiter eintragen</AlertDialogCancel>
          <AlertDialogAction variant="destructive" @click="dismiss">Verwerfen</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
