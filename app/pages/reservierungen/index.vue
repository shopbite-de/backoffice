<script setup lang="ts">
import { CalendarOff, Plus, Settings2, TriangleAlert } from "@lucide/vue";
import type { FreeTables, Reservation, ReservationStep } from "#shared/types/backoffice";
import type { StepResult } from "~/composables/useReservationDay";

/** One day of the reservation book, today first. States and events: useReservationDay. */
definePageMeta({ capability: "reservations" });
const route = useRoute();
const session = useAuthState();
const maySetUp = computed(() => session.value?.loggedIn && session.value.capabilities.includes("reservationSetup"));

const picked = computed(() => {
  const { tag } = route.query;
  return typeof tag === "string" && /^2\d{3}-\d{2}-\d{2}$/.test(tag) ? tag : undefined;
});
const { data, state, failure, off, read, step, hasMoved, isBlocked, note } = useReservationDay(picked);
const go = (day: string | undefined) => navigateTo({ query: day ? { tag: day } : {} });

const title = computed(() => (data.value?.isToday ? `Heute, ${data.value.label}` : data.value?.label));
useHead({ title: "Reservierungen" });

const open = computed(() => data.value?.reservations.filter((r) => !isFinished(r)) ?? []);
const finished = computed(() => data.value?.reservations.filter(isFinished) ?? []);
const people = computed(() => open.value.reduce((sum, r) => sum + r.people, 0));
const late = computed(() => open.value.filter((r) => r.phase === "late"));

const { isOverdue } = useReservationMode();

/** What was done last, for everybody who does not see the card: it may have moved down or to another day. */
const done = useState<{ id: string; message: string } | null>("reservation-notice", () => null);
onBeforeUnmount(() => (done.value = null));
// today by its date would stay on that day after midnight
watch(data, (now) => now?.isToday && picked.value && navigateTo({ query: {} }, { replace: true }));
/** Nothing of one day stays on the page of another one. */
watch(picked, (now) => {
  if (!now && data.value?.isToday) return;
  done.value = null;
  sheet.value = null;
  askCancel.value = false;
  refused.value = null;
});
/** Stays at the top while the page is scrolled; the scroll margin of the page keeps it off what gets the focus. */
const doneLine = useTemplateRef<HTMLElement>("doneLine");
const cards = useTemplateRef<{ $props: { reservation: Reservation }; focus: () => void }[]>("cards");

/** Lines come and go above the cards, and cards grow: what has moved must not be tapped by a finger on its way. */
const page = useTemplateRef<HTMLElement>("page");
let places = new Map<string, number>();
function lookForMoved() {
  const before = places;
  places = new Map();
  for (const row of page.value?.querySelectorAll<HTMLElement>("[data-reservation]") ?? []) {
    const id = row.dataset.reservation!;
    // on the page, not on the screen: scrolling is no reason
    const place = Math.round(row.getBoundingClientRect().top + window.scrollY);
    places.set(id, place);
    if (before.has(id) && before.get(id) !== place) hasMoved(id);
  }
}
onUpdated(lookForMoved);

const DONE: Record<ReservationStep, (r: Reservation) => string> = {
  seat: (r) => `${r.name} sitzt an ${tablesLabel(r.tables)}.`,
  free: (r) => `${tablesLabel(r.tables)} ist wieder frei (${r.name}).`,
  change: (r) =>
    `Geändert: ${r.name}, ${personsLabel(r.people)}, ${r.dayLabel}, ${timeOf(r)}, ${tablesLabel(r.tables)}.`,
  "no-show": (r) =>
    r.phase === "noShow"
      ? `${r.name} ist nicht gekommen, der Tisch ist wieder frei.`
      : `${r.name} wird wieder erwartet.`,
  cancel: (r) => `Reservierung von ${r.name} ist storniert.`,
};

/** After a step the focus goes where the person can read what has become of it, never to another button. */
async function follow(reservation: Reservation) {
  await nextTick();
  const card = cards.value?.find((c) => c.$props.reservation.id === reservation.id);
  if (card && reservation.said) card.focus();
  else doneLine.value?.focus({ preventScroll: true });
}

async function run(
  reservation: Reservation,
  name: ReservationStep,
  change = {},
  from?: "dialog" | "sheet",
): Promise<StepResult> {
  done.value = null;
  const result = await step(reservation, name, change, from);
  if (result.kind === "done") {
    done.value = { id: reservation.id, message: DONE[name](result.reservation) };
    await follow(result.reservation);
  }
  return result;
}

/** The sheet with another table or time. */
const sheet = shallowRef<{ reservation: Reservation; step: "change" | "seat"; free?: FreeTables; why?: string } | null>(
  null,
);
const cancelling = shallowRef<Reservation | null>(null);
const askCancel = ref(false);

async function tap(reservation: Reservation, name: ReservationStep) {
  if (name === "cancel") {
    cancelling.value = reservation;
    askCancel.value = true;
    return;
  }
  if (name === "change") {
    done.value = null;
    sheet.value = { reservation, step: "change" };
    return;
  }
  const result = await run(reservation, name);
  if (name !== "seat" || result.kind !== "refused") return;
  const refusal = refusalOf(result.error);
  // their table is not free yet, or no longer
  if (refusal?.reason === "taken") {
    const why = `${tablesLabel(reservation.tables)} ist gerade nicht frei. Bitte einen anderen Tisch wählen.`;
    sheet.value = { reservation, step: "seat", free: refusal.free, why };
  }
}

/** Why the sheet closed without doing it. */
const refused = ref<string | null>(null);
async function closeSheet(result?: StepResult) {
  const was = sheet.value;
  sheet.value = null;
  refused.value = null;
  if (result?.kind === "refused") refused.value = errorMessage(result.error);
  if (was && result?.kind === "done") await follow(result.reservation);
}

async function confirmCancel() {
  if (cancelling.value) await run(cancelling.value, "cancel", {}, "dialog");
}
</script>

<template>
  <div ref="page" class="space-y-5 [&_:is(a,button,summary)]:scroll-mt-28">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-2xl font-semibold">Reservierungen</h1>
      <Button v-if="state !== 'off'" size="lg" class="w-full sm:w-auto" as-child>
        <NuxtLink :to="{ path: '/reservierungen/neu', query: data?.isPast ? {} : route.query }"
          ><Plus aria-hidden="true" />Neue Reservierung</NuxtLink
        >
      </Button>
    </div>

    <template v-if="state === 'off'">
      <Card>
        <CardContent class="space-y-3 text-base">
          <p class="font-medium">
            {{
              off === "missing"
                ? "Für Reservierungen ist eine neuere Version des ShopBite-Plugins nötig."
                : "Reservierungen sind ausgeschaltet."
            }}
          </p>
          <Button v-if="maySetUp && off === 'off'" size="lg" as-child>
            <NuxtLink to="/reservierungen/einstellungen">Reservierungen einrichten</NuxtLink>
          </Button>
        </CardContent>
      </Card>
    </template>

    <template v-else>
      <DaySteps :day="data" :picked="picked" @pick="go" />

      <!-- what the last tap did, in sight also when the card far down is gone; always in the page, so that screen readers say it -->
      <p
        ref="doneLine"
        role="status"
        tabindex="-1"
        :class="
          done &&
          'sticky top-2 z-20 rounded-lg border border-success/50 bg-card px-4 py-2 text-base font-medium text-success'
        "
      >
        {{ done?.message }}
      </p>
      <ErrorAlert :message="refused" />

      <p v-if="state === 'loading'" class="text-base text-muted-foreground">Reservierungen werden geladen…</p>
      <LoadError v-else-if="state === 'failed'" :error="failure as Error" :retry="read" />
      <ErrorAlert
        v-else-if="state === 'stale'"
        message="Die Reservierungen konnten gerade nicht geladen werden, neue fehlen hier vielleicht. Es wird alle 20 Sekunden noch einmal versucht."
      />

      <template v-if="data">
        <div class="space-y-1">
          <h2 class="text-xl font-semibold">{{ title }}</h2>
          <p v-if="data.holiday" class="flex items-center gap-1.5 text-base font-medium">
            <CalendarOff class="size-4 shrink-0" aria-hidden="true" />Feiertag oder Urlaub, geschlossen
          </p>
          <p v-else class="text-base text-muted-foreground">
            {{ data.hours ? `Geöffnet ${data.hours} Uhr` : "Geschlossen" }}
          </p>
          <p v-if="open.length" class="text-base">
            {{ open.length === 1 ? "1 Reservierung" : `${open.length} Reservierungen` }}, {{ personsLabel(people) }}
          </p>
          <p
            v-if="late.length"
            class="flex items-start gap-1.5 rounded-lg border border-warning-border bg-warning px-3 py-2 text-base font-medium text-warning-foreground"
          >
            <TriangleAlert class="mt-1 size-4 shrink-0" aria-hidden="true" />
            Überfällig: {{ late.map((r) => `${r.name} (${r.time})`).join(", ") }}
          </p>
        </div>

        <Card v-if="data.isToday && !data.tables.length">
          <CardContent class="space-y-3 text-base">
            <p>Es sind noch keine Tische eingerichtet.</p>
            <Button v-if="maySetUp" size="lg" as-child>
              <NuxtLink to="/reservierungen/tische">Tische einrichten</NuxtLink>
            </Button>
          </CardContent>
        </Card>
        <TablesNow v-else-if="data.isToday" :tables="data.tables" :late="late.length" />

        <section aria-labelledby="liste" class="space-y-3">
          <h2 id="liste" class="text-lg font-semibold">
            {{ data.isToday ? "Reservierungen heute" : "Reservierungen an diesem Tag" }}
          </h2>
          <p v-if="!open.length" class="text-base text-muted-foreground">
            {{ finished.length ? "Alles erledigt." : "Noch keine Reservierung." }}
          </p>
          <ul v-else class="grid items-start gap-3 lg:grid-cols-2">
            <li v-for="reservation in open" :key="reservation.id" :data-reservation="reservation.id">
              <ReservationCard
                ref="cards"
                :reservation="reservation"
                :blocked="isBlocked(reservation.id)"
                :note="note(reservation.id)"
                @step="tap(reservation, $event)"
              />
            </li>
          </ul>
        </section>

        <section v-if="finished.length" aria-labelledby="erledigt" class="space-y-3">
          <h2 id="erledigt" class="text-lg font-semibold">
            Erledigt <span class="font-normal text-muted-foreground">({{ finished.length }})</span>
          </h2>
          <Card class="py-0">
            <ul class="divide-y">
              <li
                v-for="r in finished"
                :key="r.id"
                :data-reservation="r.id"
                class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5 text-base"
              >
                <div class="min-w-0">
                  <p class="wrap-anywhere">
                    <span class="font-medium tabular-nums">{{ r.time }}</span>{{ r.timeNote ? ` (${r.timeNote})` : "" }}
                    {{ r.name }},
                    {{ personsLabel(r.people) }}
                  </p>
                  <p class="text-sm text-muted-foreground">{{ r.said }}</p>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <SaveStatus :state="note(r.id)" />
                  <Button
                    v-for="name in r.steps"
                    :key="name"
                    variant="outline"
                    :aria-disabled="isBlocked(r.id)"
                    @click="isBlocked(r.id) || tap(r, name)"
                    >{{ stepLabel(name, r.phase) }}<span class="sr-only">, {{ r.name }}</span></Button
                  >
                </div>
              </li>
            </ul>
          </Card>
        </section>
      </template>

      <p
        v-if="isOverdue"
        class="flex items-start gap-1.5 rounded-lg border border-warning-border bg-warning px-3 py-2 text-base text-warning-foreground"
      >
        <TriangleAlert class="mt-1 size-4 shrink-0" aria-hidden="true" />Alte Reservierungen werden gerade nicht
        gelöscht. {{ maySetUp ? "Mehr dazu in den Einstellungen." : "Bitte geben Sie der Leitung Bescheid." }}
      </p>

      <nav v-if="maySetUp" aria-label="Einrichtung" class="flex flex-wrap gap-2 border-t pt-4">
        <Button variant="outline" as-child>
          <NuxtLink to="/reservierungen/tische"><Settings2 aria-hidden="true" />Räume und Tische</NuxtLink>
        </Button>
        <Button variant="outline" as-child>
          <NuxtLink to="/reservierungen/einstellungen"><Settings2 aria-hidden="true" />Einstellungen</NuxtLink>
        </Button>
      </nav>
    </template>

    <ReservationSheet
      v-if="sheet"
      :key="sheet.reservation.id"
      v-bind="sheet"
      :send="(change) => run(sheet!.reservation, sheet!.step, change, 'sheet')"
      @close="closeSheet"
    />

    <AlertDialog v-model:open="askCancel">
      <AlertDialogContent v-if="cancelling">
        <AlertDialogHeader>
          <AlertDialogTitle>Reservierung von {{ cancelling.name }} stornieren?</AlertDialogTitle>
          <AlertDialogDescription>
            {{ cancelling.dayLabel }}, {{ timeOf(cancelling) }}, {{ personsLabel(cancelling.people) }},
            {{ tablesLabel(cancelling.tables) }}. Das lässt sich nicht rückgängig machen.<template
              v-if="cancelling.phone"
            >
              Der Gast wird nicht benachrichtigt.</template
            >
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Nicht stornieren</AlertDialogCancel>
          <AlertDialogAction variant="destructive" @click="confirmCancel">Ja, stornieren</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
