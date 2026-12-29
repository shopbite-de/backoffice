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
 * | tap on "Eintragen", tapped twice        | sends once, the button is deaf until the answer. Waits for the times and  |
 * |                                         | tables that are being read and sends only a time of the shown day         |
 * | stored as sent                          | to the page of that day, which says what was entered                      |
 * | refused: the table is taken             | keeps everything, says so and shows the free tables                       |
 * | refused: the time, a field              | keeps everything, says so                                                 |
 * | no answer, an outage                    | keeps everything, "vielleicht gespeichert": the same tap again is safe    |
 * | stored by an earlier try, but the form  | says what is stored, asks: leave it, or change it to what is in the form  |
 * | was changed since (`asSent: false`)     | now. That is not offered while no table is free for it                    |
 */
definePageMeta({ capability: "reservations" });
useHead({ title: "Neue Reservierung" });
const api = useBranchApi();
const route = useRoute();
const { tag } = route.query;

const people = ref<number | null>(null);
const visit = useVisitTime(typeof tag === "string" && /^2\d{3}-\d{2}-\d{2}$/.test(tag) ? tag : undefined);
const { startsAt } = visit;
const name = ref("");
const phone = ref("");
const note = ref("");
let attemptId = randomId();

/** what an earlier try has stored, when the form says something else by now */
const stored = shallowRef<Reservation | null>(null);
const mayChange = computed(() => !!stored.value?.steps.includes("change"));

const query = computed(() => {
  if (!people.value || !startsAt.value) return null;
  const asked = new URLSearchParams({ people: String(people.value), startsAt: startsAt.value });
  // its own table is free for it
  if (mayChange.value) asked.set("reservation", stored.value!.id);
  if (mayChange.value) asked.set("change", "1");
  return String(asked);
});
const choice = useTableChoice(
  query,
  () => people.value,
  () =>
    mayChange.value && people.value
      ? {
          tables: stored.value!.tables,
          people: people.value,
          needs: needsOf(stored.value!, people.value, startsAt.value),
        }
      : null,
);
/** Nothing is offered that would be refused at once: `noTable`. */
const replaces = computed(() => mayChange.value || stored.value?.phase === "cancelled");
const mayReplace = computed(() => replaces.value && !!choice.free.value?.tables.length);
const noTable = computed(() => replaces.value && choice.free.value?.tables.length === 0);

const sending = ref(false);
const error = ref<string | null>(null);
const problem = reactive<{ people?: string; time?: string; name?: string }>({});
watch(people, () => (problem.people = undefined));
watch([startsAt, visit.day], () => (problem.time = undefined));
watch(name, () => (problem.name = undefined));
const box = useTemplateRef<HTMLElement>("box");
const guestFields = useTemplateRef<{ focus: () => void }>("guestFields");
const peopleField = useTemplateRef<{ focus: () => void }>("peopleField");
/** what is missing, each at its field; the first one gets the focus */
async function isComplete() {
  if (!people.value) problem.people = "Bitte die Personenzahl wählen.";
  if (!startsAt.value && !visit.error.value) problem.time = "Bitte eine Uhrzeit wählen.";
  if (!name.value.trim()) problem.name = "Bitte einen Namen eintragen.";
  await nextTick();
  if (!people.value) peopleField.value?.focus();
  else if (!startsAt.value) document.querySelector<HTMLElement>("input[type=date]")?.focus();
  else if (problem.name) guestFields.value?.focus();
  else if (choice.free.value?.tables.length && !choice.selected.value.length) {
    error.value = "Bitte einen Tisch wählen.";
    await nextTick();
    box.value?.focus();
  } else return true;
  return false;
}

async function save() {
  if (sending.value) return;
  error.value = null;
  sending.value = true;
  try {
    // tapped before the times or the tables were there, or the day was changed meanwhile
    await visitSettled(visit, choice);
    if (!(await isComplete())) return;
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
    await showFailure(e, "Eintragen");
  } finally {
    sending.value = false;
  }
}

async function showFailure(e: unknown, button: string) {
  const refusal = refusalOf(e);
  if (refusal?.free) choice.put(refusal.free);
  if (refusal?.reason === "time") problem.time = errorMessage(e);
  const isUnknown = !refusal && !(e instanceof BranchSwitching) && isPassing((e as { statusCode?: number }).statusCode);
  error.value = isUnknown
    ? `Keine Antwort. Vielleicht ist es trotzdem gespeichert. Bitte noch einmal auf „${button}“ tippen, es wird nichts doppelt eingetragen.`
    : takenMessage(e);
  await nextTick();
  box.value?.focus();
}

const notice = useState<{ id: string; message: string } | null>("reservation-notice", () => null);
async function entered(r: Reservation) {
  const shown = await navigateTo({ path: "/reservierungen", query: { tag: r.day } }, { replace: true });
  if (r.phase === "cancelled") return shown;
  notice.value = {
    id: r.id,
    message: `Eingetragen: ${r.name}, ${personsLabel(r.people)}, ${r.dayLabel}, ${timeOf(r)}, ${tablesLabel(r.tables)}.`,
  };
  return shown;
}

/**
 * The stored one is not what the guest wants. It is changed in one step, so it is never lost for one that is refused;
 * when somebody has cancelled it meanwhile, this is a new entry.
 */
async function replaceStored() {
  const old = stored.value;
  if (!old || sending.value) return;
  if (old.phase === "cancelled") {
    attemptId = randomId();
    stored.value = null;
    return save();
  }
  sending.value = true;
  error.value = null;
  try {
    await visitSettled(visit, choice);
    if (!(await isComplete())) return;
    const form = {
      people: people.value,
      startsAt: startsAt.value,
      name: name.value,
      phone: phone.value,
      note: note.value,
    };
    const tableIds = choice.toSend();
    const change = { ...changeOf(old, form), ...(tableIds && { tableIds }) };
    if (!Object.keys(change).length) return await entered(old);
    const body = { revision: old.revision, ...change };
    await entered(
      await api<Reservation>(`/api/reservations/${old.id}/change`, { method: "POST", body, timeout: 30_000 }),
    );
  } catch (e) {
    const refusal = refusalOf(e);
    if (refusal?.reservation) stored.value = refusal.reservation;
    await showFailure(e, "Auf diese Angaben ändern");
  } finally {
    sending.value = false;
  }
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

    <PeopleField ref="peopleField" v-model="people" :problem="problem.people" />

    <VisitTimeFields :visit="visit" :problem="problem.time ?? (choice.impossible.value ? choice.error.value : null)" />

    <div ref="box" tabindex="-1" class="space-y-3">
      <ErrorAlert :message="error" />
      <div
        v-if="stored"
        role="alert"
        class="space-y-3 rounded-lg border border-warning-border bg-warning px-4 py-3 text-base text-warning-foreground"
      >
        <p class="font-medium">Der erste Versuch war schon gespeichert, mit anderen Angaben:</p>
        <p>
          {{ stored.name }}, {{ personsLabel(stored.people) }}, {{ stored.dayLabel }}, {{ timeOf(stored) }},
          {{ tablesLabel(stored.tables) }}{{ stored.phase === "cancelled" ? " (storniert)" : "" }}.
        </p>
        <p v-if="noTable">Für das, was jetzt hier steht, ist kein Tisch frei.</p>
        <div class="flex flex-wrap gap-2">
          <Button v-if="mayReplace" size="lg" :aria-disabled="sending" @click="replaceStored">{{
            stored.phase === "cancelled" ? "Neu eintragen" : "Auf diese Angaben ändern"
          }}</Button>
          <Button size="lg" variant="outline" class="text-foreground" @click="entered(stored)">So lassen</Button>
        </div>
      </div>
    </div>

    <TableChoice v-if="query && !choice.impossible.value" :choice="choice" :people="people!" />

    <GuestFields
      ref="guestFields"
      v-model:name="name"
      v-model:phone="phone"
      v-model:note="note"
      :problem="problem.name"
    />

    <Button v-if="!stored" type="submit" size="lg" class="w-full" :aria-disabled="sending">{{
      sending ? "Speichert…" : "Eintragen"
    }}</Button>
  </form>
</template>
