<script setup lang="ts">
import { ArrowLeft } from "@lucide/vue";
import type { Reservation } from "#shared/types/backoffice";
import { isPassing } from "#shared/utils/outage";

/**
 * A new entry, while the guest is on the phone: people, day, time, then the suggested table, name and phone.
 *
 * `attemptId` belongs to the entry, not to the tap, so whatever is sent again is stored once:
 *
 * | event                                   | the form                                                                  |
 * | --------------------------------------- | ------------------------------------------------------------------------- |
 * | tap on "Eintragen", tapped twice        | sends once, the button is deaf until the answer                           |
 * | stored as sent                          | to the page of that day, which says what was entered                      |
 * | refused: the table is taken             | keeps everything, says so and shows the free tables                       |
 * | refused: the time, a field              | keeps everything, says so                                                 |
 * | no answer, an outage                    | keeps everything, "vielleicht gespeichert": the same tap again is safe    |
 * | stored by an earlier try, but the form  | says what is stored, asks: leave it, or cancel it and enter what is in    |
 * | was changed since (`asSent: false`)     | the form now (a new `attemptId`)                                          |
 */
definePageMeta({ capability: "reservations" });
useHead({ title: "Neue Reservierung" });
const api = useBranchApi();
const route = useRoute();
const { tag } = route.query;

const people = ref<number | null>(null);
const day = ref<string | undefined>(typeof tag === "string" && /^2\d{3}-\d{2}-\d{2}$/.test(tag) ? tag : undefined);
const startsAt = ref("");
const name = ref("");
const phone = ref("");
const note = ref("");
let attemptId = randomId();

const COMMON = [1, 2, 3, 4, 5, 6, 7, 8];
const typedPeople = computed(() => (people.value && people.value > 8 ? people.value : ""));
function typePeople(value: string | number) {
  const number = Number(value);
  people.value = Number.isInteger(number) && number >= 1 && number <= 500 ? number : null;
}

const query = computed(() =>
  people.value && startsAt.value
    ? String(new URLSearchParams({ people: String(people.value), startsAt: startsAt.value }))
    : null,
);
const choice = useTableChoice(query);

const sending = ref(false);
const error = ref<string | null>(null);
const problem = reactive<{ people?: string; time?: string; name?: string }>({});
watch(people, () => (problem.people = undefined));
watch(startsAt, () => (problem.time = undefined));
watch(name, () => (problem.name = undefined));
/** what an earlier try has stored, when the form says something else by now */
const stored = shallowRef<Reservation | null>(null);

const box = useTemplateRef<HTMLElement>("box");
const id = useId();
async function focusOn(element: string) {
  await nextTick();
  document.getElementById(`${id}-${element}`)?.focus();
}

async function save() {
  if (sending.value) return;
  error.value = null;
  if (!people.value) problem.people = "Bitte die Personenzahl wählen.";
  if (!startsAt.value) problem.time = "Bitte eine Uhrzeit wählen.";
  if (!name.value.trim()) problem.name = "Bitte einen Namen eintragen.";
  if (problem.people) return focusOn("personen-1");
  if (problem.time) return document.querySelector<HTMLElement>("select[required]")?.focus();
  if (problem.name) return focusOn("name");

  sending.value = true;
  try {
    // tapped before the tables were there
    await nextTick();
    await choice.settled();
    const { reservation, asSent } = await api<{ reservation: Reservation; asSent: boolean }>("/api/reservations", {
      method: "POST",
      timeout: 30_000,
      body: {
        attemptId,
        people: people.value,
        startsAt: startsAt.value,
        name: name.value,
        phone: phone.value,
        note: note.value,
        // none could be read, or there is none: the plugin takes the best one or says what is free
        ...(choice.selected.value.length && { tableIds: choice.selected.value }),
      },
    });
    if (asSent) return await entered(reservation);
    stored.value = reservation;
    await nextTick();
    box.value?.focus();
  } catch (e) {
    const refusal = refusalOf(e);
    if (refusal?.free) choice.put(refusal.free);
    if (refusal?.reason === "time") problem.time = errorMessage(e);
    const isUnknown =
      !refusal && !(e instanceof BranchSwitching) && isPassing((e as { statusCode?: number }).statusCode);
    error.value = isUnknown
      ? "Keine Antwort. Vielleicht ist es trotzdem gespeichert. Bitte noch einmal auf „Eintragen“ tippen, es wird nichts doppelt eingetragen."
      : refusal?.reason === "taken" && choice.free.value?.tables.length
        ? `${errorMessage(e)} Unten stehen die freien Tische.`
        : errorMessage(e);
    await nextTick();
    box.value?.focus();
  } finally {
    sending.value = false;
  }
}

const notice = useState<{ id: string; message: string } | null>("reservation-notice", () => null);
async function entered(r: Reservation) {
  const shown = await navigateTo({ path: "/reservierungen", query: { tag: r.day } }, { replace: true });
  notice.value = {
    id: r.id,
    message: `Eingetragen: ${r.name}, ${personsLabel(r.people)}, ${r.time} Uhr, ${tablesLabel(r.tables)}.`,
  };
  return shown;
}

/** The stored one is not what the guest wants: cancel it and enter what the form says now. */
async function replaceStored() {
  const old = stored.value;
  if (!old || sending.value) return;
  sending.value = true;
  error.value = null;
  try {
    if (old.phase !== "cancelled") {
      const body = { revision: old.revision };
      await api(`/api/reservations/${old.id}/cancel`, { method: "POST", body, timeout: 30_000 });
    }
    attemptId = randomId();
    stored.value = null;
  } catch (e) {
    error.value = errorMessage(e);
    return;
  } finally {
    sending.value = false;
  }
  // its table is free again
  await choice.read();
  await save();
}
</script>

<template>
  <form class="max-w-xl space-y-7" autocomplete="off" novalidate @submit.prevent="save">
    <div class="space-y-1">
      <Button variant="ghost" class="-ml-2" as-child>
        <NuxtLink :to="{ path: '/reservierungen', query: route.query }"
          ><ArrowLeft aria-hidden="true" />Reservierungen</NuxtLink
        >
      </Button>
      <h1 class="text-2xl font-semibold">Neue Reservierung</h1>
    </div>

    <div role="group" :aria-labelledby="`${id}-personen`" class="space-y-2">
      <p :id="`${id}-personen`" class="text-base font-medium">Personen</p>
      <div class="grid grid-cols-4 gap-2 sm:grid-cols-8">
        <Button
          v-for="n in COMMON"
          :id="`${id}-personen-${n}`"
          :key="n"
          size="lg"
          class="px-0 text-base tabular-nums pointer-coarse:px-0 pointer-coarse:text-lg"
          :variant="people === n ? 'default' : 'outline'"
          :aria-pressed="people === n"
          @click="people = n"
          >{{ n }}<span class="sr-only">{{ n === 1 ? " Person" : " Personen" }}</span></Button
        >
      </div>
      <div class="flex items-center gap-3">
        <Label :for="`${id}-mehr`" class="font-normal">Mehr als 8</Label>
        <Input
          :id="`${id}-mehr`"
          type="number"
          inputmode="numeric"
          min="9"
          max="500"
          class="w-24"
          :model-value="typedPeople"
          @change="typePeople(($event.target as HTMLInputElement).value)"
        />
      </div>
      <p v-if="problem.people" role="alert" class="font-medium text-destructive">{{ problem.people }}</p>
    </div>

    <VisitTimeFields
      v-model:day="day"
      v-model:starts-at="startsAt"
      :problem="problem.time ?? (choice.impossible.value ? choice.error.value : null)"
    />

    <div ref="box" tabindex="-1" class="space-y-3">
      <ErrorAlert :message="error" />
      <div
        v-if="stored"
        role="alert"
        class="space-y-3 rounded-lg border border-warning-border bg-warning px-4 py-3 text-base text-warning-foreground"
      >
        <p class="font-medium">Der erste Versuch war schon gespeichert, mit anderen Angaben:</p>
        <p>
          {{ stored.name }}, {{ personsLabel(stored.people) }}, {{ stored.time }} Uhr, {{ tablesLabel(stored.tables)
          }}{{ stored.phase === "cancelled" ? " (storniert)" : "" }}.
        </p>
        <div class="flex flex-wrap gap-2">
          <Button size="lg" :aria-disabled="sending" @click="replaceStored"
            >Stornieren und neu eintragen, wie es jetzt hier steht</Button
          >
          <Button size="lg" variant="outline" class="text-foreground" @click="entered(stored)"
            >So lassen, wie es gespeichert ist</Button
          >
        </div>
      </div>
    </div>

    <TableChoice v-if="query && !choice.impossible.value" :choice="choice" :people="people!" />

    <div class="space-y-4">
      <div class="space-y-2">
        <Label :for="`${id}-name`" class="text-base">Name</Label>
        <Input
          :id="`${id}-name`"
          v-model="name"
          required
          maxlength="100"
          autocomplete="off"
          autocapitalize="words"
          :aria-invalid="!!problem.name || undefined"
          :aria-describedby="`${id}-name-grund`"
        />
        <p :id="`${id}-name-grund`" role="status" class="font-medium text-destructive">{{ problem.name }}</p>
      </div>
      <div class="space-y-2">
        <Label :for="`${id}-telefon`" class="text-base">Telefon</Label>
        <Input :id="`${id}-telefon`" v-model="phone" type="tel" maxlength="40" autocomplete="off" />
      </div>
      <div class="space-y-2">
        <Label :for="`${id}-notiz`" class="text-base">Notiz (freiwillig)</Label>
        <Input
          :id="`${id}-notiz`"
          v-model="note"
          maxlength="200"
          autocomplete="off"
          :aria-describedby="`${id}-notiz-hinweis`"
        />
        <p :id="`${id}-notiz-hinweis`" class="text-sm text-muted-foreground">
          Zum Beispiel „Kinderstuhl“. Bitte nichts zur Gesundheit, auch keine Allergien.
        </p>
      </div>
    </div>

    <Button v-if="!stored" type="submit" size="lg" class="w-full" :aria-disabled="sending">{{
      sending ? "Speichert…" : "Eintragen"
    }}</Button>
  </form>
</template>
