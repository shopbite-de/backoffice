<script setup lang="ts">
import type { FreeTables, Reservation, ReservationStep } from "#shared/types/backoffice";
import type { StepChange, StepResult } from "~/composables/useReservationDay";
import type { LateAnswer } from "~/composables/useReservationMode";

/**
 * Only another table, for a step whose own one is taken: guests who sit down now, or who come back after a step was
 * taken back, or a request whose table is no longer held. Answers as in the table for a change (`VisitForm`).
 *
 * | the refusal, for the table they had        | says                | chosen at first                    |
 * | ------------------------------------------ | ------------------- | ---------------------------------- |
 * | it is not among the free ones              | not free            | the suggestion                     |
 * | it is, with fewer seats than people        | how many seats      | their own: a group squeezed in on  |
 * | (only when a step is taken back)           |                     | purpose gets it back by its name   |
 * | there is none any more                     | that it is gone     | the suggestion                     |
 */
const props = defineProps<{
  reservation: Reservation;
  step: ReservationStep;
  /** what the refusal has named */
  free: FreeTables;
  send: (change: StepChange) => Promise<StepResult>;
  /** the answer came after the form was closed */
  late: (answer: LateAnswer) => void;
}>();
const emit = defineEmits<{ close: [result?: StepResult] }>();
const { reservation, step } = props;
// guests who sit down take the table from now on; for the others the refusal has said what is free
const query = ref(step === "seat" ? `reservation=${reservation.id}&seat=1` : null);
const own = reservation.tables;
const seatsOfOwn = (free: FreeTables | null) => {
  const tables = free?.tables.filter((t) => own.some((o) => o.id === t.id)) ?? [];
  return own.length && tables.length === own.length ? tables.reduce((sum, t) => sum + t.maxPeople, 0) : null;
};
const seats = seatsOfOwn(props.free);
const isSmall = step !== "seat" && seats !== null && seats < reservation.people;
const choice = useTableChoice(
  query,
  () => reservation.people,
  () => (isSmall ? { tables: own, people: reservation.people, needs: "seats" } : null),
);
choice.put(props.free);
if (isSmall) choice.keepOwn();
const why = !own.length
  ? "Den bisherigen Tisch gibt es nicht mehr."
  : isSmall
    ? `${tablesLabel(own)} ${own.length > 1 ? "haben" : "hat"} nur ${seats} Plätze.`
    : `${tablesLabel(own)} ${own.length > 1 ? "sind" : "ist"} ${step === "confirm" ? "zu dieser Zeit nicht mehr" : "gerade nicht"} frei.`;

const error = ref<string | null>(null);
let isClosed = false;
onScopeDispose(() => (isClosed = true));
let isAboutChoice = false;
watch(choice.selected, () => isAboutChoice && (error.value = null), { flush: "sync" });
const sending = ref(false);
const box = useTemplateRef<HTMLElement>("box");
const frame = useTemplateRef<{ focus: () => void }>("frame");
defineExpose({ focus: () => frame.value?.focus(), isTyped: () => false });
async function say(message: string, ofChoice = true) {
  isAboutChoice = ofChoice;
  error.value = message;
  await nextTick();
  box.value?.focus();
}
async function save() {
  if (sending.value) return;
  sending.value = true;
  error.value = null;
  await visitSettled(null, choice);
  if (isClosed) return;
  const tableIds = choice.toSend();
  if (!tableIds) {
    sending.value = false;
    return say("Bitte einen Tisch wählen.");
  }
  const result = await props.send({ tableIds });
  sending.value = false;
  if (isClosed)
    return props.late({
      what: step,
      guest: guestName(reservation),
      ...(result as { reservation?: Reservation; error?: unknown }),
    });
  if (result.kind === "done") return emit("close", result);
  if (result.kind === "blocked") return;
  const refusal = refusalOf(result.error);
  if (["changed", "gone", "off", "missing"].includes(refusal?.reason ?? "")) return emit("close", result);
  if (refusal?.free) choice.put(refusal.free);
  await say(
    result.kind === "unknown"
      ? "Keine Antwort. Vielleicht ist es trotzdem gespeichert. Bitte noch einmal tippen, es wird nichts doppelt geändert."
      : takenMessage(result.error),
    result.kind !== "unknown",
  );
}
</script>

<template>
  <form class="flex min-h-0 flex-1 flex-col" @submit.prevent="save">
    <PanelFrame ref="frame" title="An welchen Tisch?" @close="emit('close')">
      <div class="space-y-3.5">
        <p class="text-base">
          <strong class="font-semibold"
            ><bdi>{{ guestName(reservation) }}</bdi
            >,
            <template v-if="step === 'confirm'">{{ reservation.request?.day }} {{ reservation.time }}, </template>
            {{ personsLabel(reservation.people) }}.</strong
          >
          {{ why }}
        </p>
        <p v-if="step === 'confirm' && !free.tables.length" class="text-base">
          Es ist auch kein anderer Tisch frei. Bitte rufen Sie den Gast an oder lehnen Sie die Anfrage ab.
        </p>
        <VisitTable
          v-else
          :choice="choice"
          :people="reservation.people"
          :time="null"
          :times="[]"
          is-asked
          missing=""
          is-picking
        />
      </div>
      <template #foot>
        <div ref="box" tabindex="-1" class="outline-none empty:hidden"><ErrorAlert :message="error" /></div>
        <Button
          v-if="step !== 'confirm' || free.tables.length"
          type="submit"
          size="touch"
          class="h-13 w-full text-lg"
          :aria-disabled="sending"
          >{{
            sending
              ? "Speichert…"
              : step === "seat"
                ? "Hier sitzen sie"
                : step === "confirm"
                  ? "Mit diesem Tisch zusagen"
                  : "Diesen Tisch nehmen"
          }}</Button
        >
      </template>
    </PanelFrame>
  </form>
</template>
