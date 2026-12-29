<script setup lang="ts">
import type { FreeTables, Reservation } from "#shared/types/backoffice";
import type { StepResult } from "~/composables/useReservationDay";

/**
 * Another time or table for a reservation (`move`), or a table for guests who sit down now and whose own is taken
 * (`seat`). It keeps the reservation it was opened with, so the page behind it goes on reading without changing
 * anything here; when somebody else has changed it meanwhile the plugin refuses, and the page shows the present one.
 *
 * | answer                          | the sheet                                                                  |
 * | ------------------------------- | -------------------------------------------------------------------------- |
 * | done                            | closes, the page says what is so now                                       |
 * | refused: a table is taken       | stays with everything that was chosen and shows the free tables            |
 * | refused: the time               | stays, says so at the time                                                 |
 * | refused: changed, gone          | closes, the page says why                                                  |
 * | no answer, an outage, any other | stays with the message; the same tap again changes nothing twice           |
 */
const props = defineProps<{
  reservation: Reservation;
  step: "move" | "seat";
  /** what a refused tap on "Gäste sind da" has named */
  free?: FreeTables;
  why?: string;
  send: (change: { startsAt?: string; tableIds?: string[] }) => Promise<StepResult>;
}>();
const emit = defineEmits<{ close: [result?: StepResult] }>();

const before = props.reservation;
// guests who are here only change the table
const mayMoveTime = props.step === "move" && !["seated", "over"].includes(before.phase);
const day = ref<string | undefined>(before.day);
const startsAt = ref(before.startsAt);

const query = computed(() => {
  if (!startsAt.value) return null;
  const asked = new URLSearchParams({ reservation: before.id });
  if (startsAt.value !== before.startsAt) asked.set("startsAt", startsAt.value);
  if (props.step === "seat") asked.set("seat", "1");
  return String(asked);
});
const choice = useTableChoice(query, () => (props.step === "move" ? before.tables.map((t) => t.id) : []));
if (props.free) choice.put(props.free);

const timeProblem = ref<string | null>(null);
watch(startsAt, () => (timeProblem.value = null));
const error = ref<string | null>(props.why ?? null);
const sending = ref(false);
const box = useTemplateRef<HTMLElement>("box");

const isSame = computed(
  () =>
    startsAt.value === before.startsAt &&
    choice.selected.value.length === before.tables.length &&
    before.tables.every((t) => choice.selected.value.includes(t.id)),
);
const TITLES = { seat: "An welchen Tisch?", time: "Reservierung verschieben", table: "Tisch wechseln" };
const title = TITLES[props.step === "seat" ? "seat" : mayMoveTime ? "time" : "table"];

async function save() {
  if (sending.value) return;
  sending.value = true;
  error.value = null;
  await nextTick();
  await choice.settled();
  if (!choice.selected.value.length || !startsAt.value) {
    sending.value = false;
    error.value = startsAt.value ? "Bitte einen Tisch wählen." : "Bitte eine Uhrzeit wählen.";
    await focusError();
    return;
  }
  const result = await props.send({
    ...(startsAt.value !== before.startsAt && { startsAt: startsAt.value }),
    tableIds: choice.selected.value,
  });
  sending.value = false;
  if (result.kind === "done") return emit("close", result);
  if (result.kind === "blocked") return;
  const refusal = refusalOf(result.error);
  if (["changed", "gone", "off", "missing"].includes(refusal?.reason ?? "")) return emit("close", result);
  if (refusal?.free) choice.put(refusal.free);
  if (refusal?.reason === "time") timeProblem.value = errorMessage(result.error);
  else
    error.value =
      result.kind === "unknown"
        ? "Keine Antwort. Vielleicht ist es trotzdem gespeichert. Bitte noch einmal tippen, es wird nichts doppelt geändert."
        : errorMessage(result.error);
  await focusError();
}
async function focusError() {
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
        <SheetTitle class="text-xl font-semibold">{{ title }}</SheetTitle>
        <SheetDescription class="text-base">
          {{ before.name }}, {{ personsLabel(before.people) }}, bisher {{ before.time }} Uhr an
          {{ tablesLabel(before.tables) }}.
        </SheetDescription>
      </SheetHeader>
      <form class="space-y-6 px-6 pb-6 pointer-coarse:text-base" @submit.prevent="save">
        <div ref="box" tabindex="-1"><ErrorAlert :message="error" /></div>
        <VisitTimeFields
          v-if="mayMoveTime"
          v-model:day="day"
          v-model:starts-at="startsAt"
          :present="before"
          :problem="timeProblem ?? (choice.impossible.value ? choice.error.value : null)"
        />
        <TableChoice v-if="query && !choice.impossible.value" :choice="choice" :people="before.people" />
        <div class="flex flex-col gap-2">
          <Button type="submit" size="lg" :aria-disabled="sending || (step === 'move' && isSame)">
            {{ sending ? "Speichert…" : step === "seat" ? "Hier sitzen sie" : "Speichern" }}
          </Button>
          <Button size="lg" variant="outline" @click="emit('close')">Abbrechen</Button>
        </div>
      </form>
    </SheetContent>
  </Sheet>
</template>
