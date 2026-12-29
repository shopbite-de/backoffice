<script setup lang="ts">
import type { FreeTables, Reservation } from "#shared/types/backoffice";
import type { StepChange, StepResult } from "~/composables/useReservationDay";

/**
 * `change`: the entry form with what is there, one save for everything. `seat`: only a table, for guests who sit down now
 * and whose own is taken. It keeps the reservation it was opened with, so the page behind it goes on reading without
 * changing anything here; when somebody else has changed it meanwhile the plugin refuses, and the page shows the
 * present one. Only what the person has changed is sent.
 *
 * | answer                          | the sheet                                                                  |
 * | ------------------------------- | -------------------------------------------------------------------------- |
 * | done                            | closes, the page says what is so now                                       |
 * | refused: a table                | stays with everything that was entered and shows the free tables           |
 * | refused: the time, a field      | stays, says so                                                             |
 * | refused: changed, gone          | closes, the page says why                                                  |
 * | no answer, an outage, any other | stays with the message; the same tap again changes nothing twice           |
 *
 * The state of the reservation decides what is asked: guests who are at the table come first with the table, because that
 * is what changes then, and have no other time.
 */
const props = defineProps<{
  reservation: Reservation;
  step: "change" | "seat";
  /** what a refused tap on "Gäste sind da" has named */
  free?: FreeTables;
  why?: string;
  send: (change: StepChange) => Promise<StepResult>;
}>();
const emit = defineEmits<{ close: [result?: StepResult] }>();

const before = props.reservation;
const isChange = props.step === "change";
const isHere = ["seated", "over"].includes(before.phase);
const visit = isChange && !isHere ? useVisitTime(undefined, before) : null;
const startsAt = computed(() => (visit ? visit.startsAt.value : before.startsAt));
const people = ref<number | null>(before.people);
const name = ref(before.name);
const phone = ref(before.phone ?? "");
const note = ref(before.note ?? "");

const query = computed(() => {
  if (!startsAt.value || !people.value) return null;
  const asked = new URLSearchParams({ reservation: before.id, [props.step]: "1" });
  if (people.value !== before.people) asked.set("people", String(people.value));
  if (startsAt.value !== before.startsAt) asked.set("startsAt", startsAt.value);
  return String(asked);
});
const choice = useTableChoice(
  query,
  () => people.value,
  () =>
    isChange
      ? {
          tables: before.tables,
          people: people.value ?? before.people,
          needs: needsOf(before, people.value ?? before.people, startsAt.value),
        }
      : null,
);
if (props.free) choice.put(props.free);

const change = computed<StepChange>(() => {
  const tableIds = choice.toSend();
  const form = {
    people: people.value,
    startsAt: startsAt.value,
    name: name.value,
    phone: phone.value,
    note: note.value,
  };
  return { ...(isChange && changeOf(before, form)), ...(tableIds && { tableIds }) };
});
const isSame = computed(() => isChange && !!startsAt.value && !!people.value && !Object.keys(change.value).length);

const problem = reactive<{ people?: string; time?: string; name?: string }>({});
watch(people, () => (problem.people = undefined));
watch([startsAt, () => visit?.day.value], () => (problem.time = undefined));
watch(name, () => (problem.name = undefined));
const error = ref<string | null>(props.why ?? null);
const sending = ref(false);
/** a try had no answer, so `before` may no longer be what is stored */
const isUnsure = ref(false);
const box = useTemplateRef<HTMLElement>("box");
const peopleField = useTemplateRef<{ focus: () => void }>("peopleField");
const guestFields = useTemplateRef<{ focus: () => void }>("guestFields");
const TITLES = { seat: "An welchen Tisch?", change: "Reservierung ändern" };

/** what is missing, each at its field; the first one gets the focus */
async function isComplete() {
  if (!people.value) problem.people = "Bitte die Personenzahl wählen.";
  if (!startsAt.value && !visit?.error.value) problem.time = "Bitte eine Uhrzeit wählen.";
  if (!name.value.trim()) problem.name = "Bitte einen Namen eintragen.";
  if (!people.value) peopleField.value?.focus();
  else if (!startsAt.value) document.querySelector<HTMLElement>("[role=dialog] input[type=date]")?.focus();
  else if (problem.name) guestFields.value?.focus();
  else if (choice.free.value?.tables.length && !choice.selected.value.length) await say("Bitte einen Tisch wählen.");
  else return true;
  return false;
}

async function save() {
  if (sending.value) return;
  sending.value = true;
  error.value = null;
  // tapped before the times or the tables were there, or the day was changed meanwhile
  await visitSettled(visit, choice);
  const isReady = await isComplete();
  if (!isReady || isSame.value) {
    sending.value = false;
    if (isReady && isUnsure.value) {
      await say(
        "Der erste Versuch ist vielleicht gespeichert. Bitte abbrechen und in der Liste nachsehen, was dort steht.",
      );
    }
    return;
  }
  const result = await props.send(change.value);
  sending.value = false;
  if (result.kind === "done") return emit("close", result);
  if (result.kind === "blocked") return;
  const refusal = refusalOf(result.error);
  if (["changed", "gone", "off", "missing"].includes(refusal?.reason ?? "")) return emit("close", result);
  if (refusal?.free) choice.put(refusal.free);
  if (refusal?.reason === "time") {
    problem.time = errorMessage(result.error);
    await focusBox();
  } else if (result.kind === "unknown") {
    isUnsure.value = true;
    await say(
      "Keine Antwort. Vielleicht ist es trotzdem gespeichert. Bitte noch einmal tippen, es wird nichts doppelt geändert.",
    );
  } else await say(takenMessage(result.error));
}
async function say(message: string) {
  error.value = message;
  await focusBox();
}
async function focusBox() {
  await nextTick();
  box.value?.focus();
}
</script>

<template>
  <Sheet :open="true" @update:open="$event || emit('close')">
    <!-- the focus starts at the title: the first field is a date, on phones the dialog reads who it is about first -->
    <SheetContent
      :show-close-button="false"
      class="w-full overflow-y-auto data-[side=right]:w-full sm:max-w-md"
      @open-auto-focus.prevent="($event.target as HTMLElement).focus()"
    >
      <SheetHeader>
        <SheetTitle class="text-xl font-semibold">{{ TITLES[step] }}</SheetTitle>
        <SheetDescription class="text-base">
          {{ before.name }}, {{ personsLabel(before.people) }}, bisher {{ timeOf(before) }} an
          {{ tablesLabel(before.tables) }}.
        </SheetDescription>
      </SheetHeader>
      <form class="space-y-6 px-6 pb-6 pointer-coarse:text-base" autocomplete="off" novalidate @submit.prevent="save">
        <div ref="box" tabindex="-1"><ErrorAlert :message="error" /></div>
        <TableChoice v-if="isHere && query" :choice="choice" :people="people!" />
        <PeopleField v-if="isChange" ref="peopleField" v-model="people" :problem="problem.people" />
        <VisitTimeFields
          v-if="visit"
          :visit="visit"
          :problem="problem.time ?? (choice.impossible.value ? choice.error.value : null)"
        />
        <TableChoice v-if="!isHere && query && !choice.impossible.value" :choice="choice" :people="people!" />
        <GuestFields
          v-if="isChange"
          ref="guestFields"
          v-model:name="name"
          v-model:phone="phone"
          v-model:note="note"
          :problem="problem.name"
        />
        <div class="flex flex-col gap-2">
          <Button type="submit" size="lg" :aria-disabled="sending || (isSame && !isUnsure)">
            {{ sending ? "Speichert…" : isChange ? "Speichern" : "Hier sitzen sie" }}
          </Button>
          <Button size="lg" variant="outline" @click="emit('close')">Abbrechen</Button>
        </div>
      </form>
    </SheetContent>
  </Sheet>
</template>
