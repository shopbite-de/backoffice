<script setup lang="ts">
import { CalendarOff, Copy, Phone, Plus, X } from "@lucide/vue";
import type {
  Capability,
  Holiday,
  HolidayWithOrders,
  OpeningInterval,
  PreorderSettings,
} from "#shared/types/backoffice";
import { FetchError } from "ofetch";
import {
  changedDays,
  closingHint,
  isEditable,
  isSameRow,
  isUnusual,
  problemsOf,
  WEEKDAYS,
} from "#shared/utils/openingWeek";

definePageMeta({ capability: "hours" });
useHead({ title: "Öffnungszeiten" });
const api = useBranchApi();
const saves = useSaveState();
const saving = ref(false);

/** What can be entered and what a save does with it: the tables in shared/utils/openingWeek.ts. */
type Times = {
  open: string;
  close: string;
  /** the row it was read from, for a closing time that the field cannot show (24:00) */
  read?: OpeningInterval;
};
const DEFAULT: Times = { open: "11:00", close: "22:00" };

// asked beside the others, so that the page does not wait longer
const preorders = useBranchData<PreorderSettings>("preorder-days", "/api/preorder-days");
const { data } = await useBranchData<OpeningInterval[]>("hours", "/api/hours");
const week = ref<Times[][]>([]);
// what a day had before it became a closed day, so switching it back on brings the times back
const remembered = new Map<number, Times[]>();
/** rows with a time that the fields cannot show: they stay until somebody removes them */
const unreadable = ref<OpeningInterval[]>([]);
/** a save was refused: from then on the days say why, until it is put right */
const isRefused = ref(false);

const timesOf = (rows: OpeningInterval[], day: number): Times[] =>
  rows
    .filter((h) => h.dayOfWeek === day + 1 && isEditable(h))
    .map((h) => ({ open: h.openingTime, close: h.closingTime === "24:00" ? "00:00" : h.closingTime, read: h }));
function toRow(day: number, { open, close, read }: Times): OpeningInterval {
  const isUnchanged = open === read?.openingTime && close === "00:00" && read.closingTime === "24:00";
  return { dayOfWeek: day + 1, openingTime: open, closingTime: isUnchanged ? "24:00" : close };
}
/** the week as it would be saved */
const rows = computed(() => [
  ...week.value.flatMap((times, day) => times.map((t) => toRow(day, t))),
  ...unreadable.value,
]);
const stored = computed(() => data.value ?? []);

/** What is stored now, on all days or on some; the others keep what the person has entered. */
function show(now: OpeningInterval[], keep: number[] = []) {
  week.value = WEEKDAYS.map((_, day) => (keep.includes(day + 1) ? week.value[day]! : timesOf(now, day)));
  unreadable.value = [
    ...now.filter((h) => !isEditable(h) && !keep.includes(h.dayOfWeek)),
    ...unreadable.value.filter((h) => keep.includes(h.dayOfWeek)),
  ];
}
/** set by a save, whose week is on the page already */
let known: OpeningInterval[] | null = null;
watch(data, (now) => now !== known && show(now ?? []), { immediate: true, flush: "sync" });

const problems = computed(() => problemsOf(rows.value, stored.value));
const problemsAt = (day: number) =>
  problems.value.filter((p) => p.days.includes(day + 1) && (isRefused.value || !p.refused));
/** Beside the button stands the first mistake that is left, and nothing once the last one is gone. */
watch(problems, (now) => {
  if (!isRefused.value) return;
  const problem = now.find((p) => p.refused);
  isRefused.value = !!problem;
  saves.set("week", problem ? notSaved(problem.text) : null);
});
const notSaved = (reason: string) => ({ kind: "error" as const, message: `Nicht gespeichert. ${reason}` });

const isStored = (row: OpeningInterval) => stored.value.some((h) => isSameRow(h, row));
function hintAt(day: number, times: Times) {
  const row = toRow(day, times);
  const text = closingHint(row, isStored(row));
  return text ? { text, isUnusual: isUnusual(row, isStored(row)) } : null;
}

/** The row somebody types in: on the way to 23:00 it closes at 02:00, which a screen reader must not hear. */
const typing = ref<string | null>(null);
const heard = ref("");
function type(day: number, i: number) {
  typing.value = `${day}-${i}`;
  heard.value = "";
}
function typed(day: number, times: Times) {
  if (!typing.value) return;
  typing.value = null;
  const hint = hintAt(day, times);
  if (hint) heard.value = `${WEEKDAYS[day]} ${hint.text}`;
}

const isOpen = (day: number) => week.value[day]!.length > 0;
function setOpen(day: number, open: boolean) {
  if (open) {
    week.value[day] = (remembered.get(day) ?? [DEFAULT]).map((t) => ({ ...t }));
  } else {
    remembered.set(day, week.value[day]!);
    week.value[day] = [];
  }
}
function add(day: number) {
  const last = week.value[day]!.at(-1);
  // after a night, or shortly before 23:00, nobody can guess the second time
  const goesOn = last && last.open < last.close && last.close < "23:00";
  week.value[day]!.push(goesOn ? { open: last.close, close: "23:00" } : { open: "", close: "" });
}
function remove(day: number, index: number) {
  week.value[day]!.splice(index, 1);
}
async function removeUnreadable(index: number) {
  const [{ dayOfWeek }] = unreadable.value.splice(index, 1) as [OpeningInterval];
  await nextTick();
  // the next one there, else what is left of the day
  const next = document.querySelector<HTMLElement>(`[data-unreadable="${dayOfWeek - 1}"]`);
  (next ?? document.getElementById(`offen-${dayOfWeek - 1}`))?.focus();
}
// one day typed, the rest of the week copied; closed days stay closed
function copyToWeek(day: number) {
  const times = week.value[day]!;
  week.value = week.value.map((d, i) => (i === day || !d.length ? d : times.map((t) => ({ ...t }))));
  saves.set("week", { kind: "saved", message: `Zeiten von ${WEEKDAYS[day]} auf alle offenen Tage übernommen` });
}

// a save without an answer must not block the button for good
const TIMEOUT = 30_000;
let left = false;
onUnmounted(() => (left = true));
/**
 * What a save does with the week is in shared/utils/openingWeek.ts. The button is aria-disabled while a save runs,
 * never disabled, so that it keeps the keyboard focus: a click and Enter in a field still come here. Without a week
 * nothing can be saved, that one is disabled.
 *
 * event                            | the week                                        | the focus
 * ---------------------------------|-------------------------------------------------|-------------------------------
 * a second save while one runs     | nothing is sent                                 | stays
 * stored                           | stays as typed, also what was typed meanwhile   | stays
 * 409, somebody else has saved     | their days; the own entry stays                 | stays, or on the button when
 *                                  |                                                 |   they removed the field
 * refused, lost, no answer in 30 s | stays as typed and can be saved again           | stays
 * any, after the page was left     | shows nothing                                   | is not taken
 */
async function save() {
  if (saving.value || !data.value) return;
  const problem = problems.value.find((p) => p.refused);
  isRefused.value = !!problem;
  if (problem) return saves.set("week", notSaved(problem.text));
  saving.value = true;
  const intervals = rows.value;
  const ok = await saves.run(
    "week",
    async () => {
      try {
        await api("/api/hours", { method: "PUT", body: { was: stored.value, intervals }, timeout: TIMEOUT });
        if (!left) data.value = known = intervals;
      } catch (cause) {
        const current: unknown = cause instanceof FetchError && cause.statusCode === 409 && cause.data?.data?.current;
        if (Array.isArray(current) && !left)
          await keepFocus(
            () => {
              // what is typed by now counts, not what was sent
              show(current, changedDays(rows.value, stored.value));
              data.value = known = current;
            },
            () => document.getElementById("speichern"),
          );
        throw cause;
      }
    },
    "Öffnungszeiten gespeichert",
  );
  saving.value = false;
  // the last day guests can order for
  if (ok) void preorders.refresh();
}

// holidays and company vacations: saved at once, independent of the week
const { data: holidays, refresh: refreshHolidays } = await useBranchData<HolidayWithOrders[]>(
  "holidays",
  "/api/holidays",
);
const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
const newStart = ref(today);
const newEnd = ref("");
const fmt = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
const fmtShort = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit" });
const day = (s: string) => new Date(`${s}T12:00:00`);
const period = (h: Holiday) =>
  h.start === h.end ? fmt.format(day(h.start)) : `${fmtShort.format(day(h.start))} bis ${fmt.format(day(h.end))}`;
const isPast = (h: Holiday) => h.end < today;

const session = useAuthState();
const may = (capability: Capability) => session.value?.loggedIn && session.value.capabilities.includes(capability);
const { mode: reservationMode } = useReservationMode();
/** "Bestellungen", or with a reservation book "Bestellungen oder Reservierungen" */
const affected = computed(() =>
  [may("orders") && "Bestellungen", may("reservations") && reservationMode.value === "book" && "Reservierungen"].filter(
    Boolean,
  ),
);

/** The holiday is entered, but the list with its orders did not come: stays until the next try. */
const unchecked = ref<string | null>(null);
async function addHoliday() {
  unchecked.value = null;
  const start = newStart.value;
  const end = newEnd.value || start;
  if (end < start) {
    saves.set("holiday", { kind: "error", message: "Das Ende liegt vor dem Anfang." });
    return;
  }
  let added = "";
  const ok = await saves.run(
    "holiday",
    async () => (added = (await api<Holiday>("/api/holidays", { method: "POST", body: { start, end } })).id),
    "Eingetragen, der Shop nimmt an diesen Tagen keine Bestellungen an",
  );
  if (ok) {
    newEnd.value = "";
    void preorders.refresh();
    await refreshHolidays();
    const entered = holidays.value?.find((h) => h.id === added);
    // the list shows an entered day whose orders could not be read by itself
    if (!entered) {
      saves.set("holiday", null);
      unchecked.value = affected.value.length
        ? `Eingetragen. Ob es schon ${affected.value.join(" oder ")} gibt, konnte nicht geprüft werden. Bitte die Seite neu laden.`
        : "Eingetragen. Die Liste konnte nicht neu geladen werden. Bitte die Seite neu laden.";
    } else {
      const found = [entered.orders?.length && "Bestellungen", entered.reservations?.length && "Reservierungen"].filter(
        Boolean,
      );
      if (found.length)
        saves.set("holiday", {
          kind: "saved",
          message: `Eingetragen. Es gibt schon ${found.join(" und ")}, sie stehen in der Liste.`,
        });
    }
  }
}
const days = (h: Holiday) => (h.start === h.end ? "diesen Tag" : "diese Tage");
const countOf = (n: number, what: string) => (n === 1 ? `1 ${what}` : `${n} ${what}en`);
const ordersTitle = (h: HolidayWithOrders) => `Für ${days(h)} gibt es schon ${countOf(h.orders!.length, "Bestellung")}`;
const reservationsTitle = (h: HolidayWithOrders) =>
  `Für ${days(h)} gibt es schon ${countOf(h.reservations!.length, "Reservierung")}`;
async function removeHoliday(h: Holiday) {
  unchecked.value = null;
  await saves.run("holiday", () => api(`/api/holidays/${h.id}`, { method: "DELETE" }), "Schließtag entfernt");
  void preorders.refresh();
  await refreshHolidays();
}
await preorders;
</script>

<template>
  <div class="space-y-8">
    <form class="space-y-4" @submit.prevent="save">
      <h1 class="text-2xl font-semibold">Öffnungszeiten</h1>
      <Card class="py-0">
        <ul class="divide-y">
          <li v-for="(times, d) in week" :key="d" class="space-y-3 px-4 py-3">
            <div class="flex items-center justify-between gap-3">
              <h2 class="font-medium">{{ WEEKDAYS[d] }}</h2>
              <div class="flex items-center gap-2">
                <Label :for="`offen-${d}`" class="font-normal" :class="{ 'text-muted-foreground': !isOpen(d) }">
                  {{ isOpen(d) ? "Geöffnet" : "Ruhetag" }}
                </Label>
                <Switch :id="`offen-${d}`" :model-value="isOpen(d)" @update:model-value="setOpen(d, $event)" />
              </div>
            </div>
            <template v-if="isOpen(d)">
              <div
                v-for="(h, i) in times"
                :key="i"
                class="flex flex-wrap items-center gap-2"
                @input="type(d, i)"
                @focusout="typed(d, h)"
              >
                <Label :for="`auf-${d}-${i}`" class="sr-only">{{ WEEKDAYS[d] }} öffnet</Label>
                <Input :id="`auf-${d}-${i}`" v-model="h.open" type="time" required class="w-28 tabular-nums" />
                <span aria-hidden="true">bis</span>
                <Label :for="`zu-${d}-${i}`" class="sr-only">{{ WEEKDAYS[d] }} schließt</Label>
                <Input
                  :id="`zu-${d}-${i}`"
                  v-model="h.close"
                  type="time"
                  required
                  class="w-28 tabular-nums"
                  :aria-describedby="hintAt(d, h) && typing !== `${d}-${i}` ? `nacht-${d}-${i}` : undefined"
                />
                <Button v-if="times.length > 1" type="button" variant="ghost" size="icon" @click="remove(d, i)">
                  <X aria-hidden="true" /><span class="sr-only">{{ WEEKDAYS[d] }} {{ h.open }} entfernen</span>
                </Button>
                <!-- always there, so that nothing below moves while somebody types -->
                <p
                  :id="`nacht-${d}-${i}`"
                  class="min-h-lh basis-full text-sm pointer-coarse:text-base"
                  :class="
                    hintAt(d, h)?.isUnusual
                      ? 'rounded bg-warning font-medium text-warning-foreground'
                      : 'text-muted-foreground'
                  "
                >
                  {{ hintAt(d, h)?.text }}
                </p>
              </div>
              <div class="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" @click="add(d)">
                  <Plus aria-hidden="true" />Zweite Zeit<span class="sr-only"> am {{ WEEKDAYS[d] }}</span>
                </Button>
                <Button type="button" variant="ghost" size="sm" @click="copyToWeek(d)">
                  <Copy aria-hidden="true" />Für alle Tage übernehmen
                </Button>
              </div>
            </template>
            <template v-for="(h, i) in unreadable" :key="`fremd-${i}`">
              <div v-if="h.dayOfWeek === d + 1" class="flex items-center justify-between gap-3">
                <p class="text-sm pointer-coarse:text-base">
                  Gespeichert ist auch „{{ h.openingTime }} bis {{ h.closingTime }}“. Diese Zeit lässt sich hier nicht
                  bearbeiten.
                </p>
                <Button type="button" variant="outline" size="sm" :data-unreadable="d" @click="removeUnreadable(i)"
                  >Entfernen<span class="sr-only"> ({{ WEEKDAYS[d] }} {{ h.openingTime }})</span></Button
                >
              </div>
            </template>
            <p
              v-for="problem in problemsAt(d)"
              :key="problem.text"
              class="text-sm font-medium text-destructive pointer-coarse:text-base"
            >
              {{ problem.text }}
            </p>
          </li>
        </ul>
      </Card>
      <p role="status" class="sr-only">{{ heard }}</p>
      <div class="flex flex-wrap items-center gap-3">
        <Button
          id="speichern"
          type="submit"
          size="lg"
          class="w-full sm:w-auto"
          :disabled="!data"
          :aria-disabled="saving"
          >Öffnungszeiten speichern</Button
        >
        <SaveStatus :state="saves.state('week')" />
      </div>
    </form>

    <PreorderDays :request="preorders" />

    <section aria-labelledby="schliesstage" class="space-y-4">
      <div>
        <h2 id="schliesstage" class="text-xl font-semibold">Feiertage und Urlaub</h2>
        <p class="text-muted-foreground">An diesen Tagen ist der Shop geschlossen, Gäste sehen einen Hinweis.</p>
      </div>
      <Card class="py-0">
        <ul v-if="holidays?.length" class="divide-y">
          <li v-for="h in holidays" :key="h.id" class="px-4 py-2" :class="{ 'text-muted-foreground': isPast(h) }">
            <div class="flex items-center justify-between gap-3">
              <span class="flex items-center gap-2"
                ><CalendarOff class="size-4" aria-hidden="true" />{{ period(h) }}</span
              >
              <Button type="button" variant="ghost" size="icon" @click="removeHoliday(h)">
                <X aria-hidden="true" /><span class="sr-only">{{ period(h) }} entfernen</span>
              </Button>
            </div>
            <div
              v-if="h.orders?.length"
              class="mt-1 mb-2 space-y-2 rounded-lg border border-warning-border bg-warning px-3 py-2 text-warning-foreground"
            >
              <p class="font-medium">{{ ordersTitle(h) }}</p>
              <p class="text-sm pointer-coarse:text-base">
                Nichts wird von selbst storniert. Bitte anrufen, stornieren können Sie auf „Heute“.
              </p>
              <ul class="divide-y divide-warning-border/40">
                <li v-for="order in h.orders" :key="order.id" class="py-1.5">
                  <p class="font-medium">{{ order.when }}</p>
                  <p class="flex flex-wrap items-center gap-x-2">
                    <span>Nr. {{ order.number }} · {{ order.customer }}</span>
                    <a
                      v-if="order.phone"
                      :href="telHref(order.phone)"
                      class="inline-flex min-h-8 items-center gap-1.5 underline underline-offset-4 pointer-coarse:min-h-11"
                      ><Phone class="size-4 shrink-0" aria-hidden="true" />{{ order.phone
                      }}<span class="sr-only"> anrufen, {{ order.customer }}</span></a
                    >
                    <span v-else>keine Telefonnummer</span>
                  </p>
                </li>
              </ul>
            </div>
            <p v-else-if="h.orders === null" class="pb-1 text-sm pointer-coarse:text-base">
              Ob es für {{ days(h) }} schon Bestellungen gibt, konnte gerade nicht geprüft werden. Bitte die Seite neu
              laden.
            </p>
            <div
              v-if="h.reservations?.length"
              class="mt-1 mb-2 space-y-2 rounded-lg border border-warning-border bg-warning px-3 py-2 text-warning-foreground"
            >
              <p class="font-medium">{{ reservationsTitle(h) }}</p>
              <p class="text-sm pointer-coarse:text-base">
                Nichts wird von selbst storniert. Bitte anrufen. Ein Tipp auf die Zeit führt zur Reservierung, dort
                können Sie stornieren oder ändern.
              </p>
              <ul class="divide-y divide-warning-border/40">
                <li v-for="r in h.reservations" :key="r.id" class="py-1.5">
                  <NuxtLink
                    :to="{ path: '/reservierungen', query: { tag: r.day } }"
                    class="inline-flex min-h-8 items-center font-medium underline underline-offset-4 pointer-coarse:min-h-11"
                    >{{ r.when }}</NuxtLink
                  >
                  <p class="flex flex-wrap items-center gap-x-2">
                    <span>{{ r.name }}, {{ personsLabel(r.people) }}</span>
                    <a
                      v-if="r.phone"
                      :href="telHref(r.phone)"
                      class="inline-flex min-h-8 items-center gap-1.5 underline underline-offset-4 pointer-coarse:min-h-11"
                      ><Phone class="size-4 shrink-0" aria-hidden="true" />{{ r.phone
                      }}<span class="sr-only"> anrufen, {{ r.name }}</span></a
                    >
                    <span v-else>keine Telefonnummer</span>
                  </p>
                </li>
              </ul>
            </div>
            <p v-else-if="h.reservations === null" class="pb-1 text-sm pointer-coarse:text-base">
              Ob es für {{ days(h) }} schon Reservierungen gibt, konnte gerade nicht geprüft werden. Bitte die Seite neu
              laden.
            </p>
          </li>
        </ul>
        <CardContent v-else class="py-4 text-muted-foreground">Keine Schließtage eingetragen.</CardContent>
      </Card>
      <form class="flex flex-wrap items-end gap-3" @submit.prevent="addHoliday">
        <div class="grid gap-2">
          <Label for="von">Geschlossen ab</Label>
          <Input id="von" v-model="newStart" type="date" required :min="today" />
        </div>
        <div class="grid gap-2">
          <Label for="bis">Bis (leer: nur dieser Tag)</Label>
          <Input id="bis" v-model="newEnd" type="date" :min="newStart" />
        </div>
        <Button type="submit"><Plus aria-hidden="true" />Eintragen</Button>
        <SaveStatus class="basis-full" :state="saves.state('holiday')" />
        <!-- in the DOM from the start, so that screen readers announce the text; without a box, so without a gap -->
        <div role="status" class="contents">
          <p
            v-if="unchecked"
            class="basis-full rounded-lg border border-warning-border bg-warning px-3 py-2 font-medium text-warning-foreground"
          >
            {{ unchecked }}
          </p>
        </div>
      </form>
    </section>
  </div>
</template>
