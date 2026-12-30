<script setup lang="ts">
import { ChevronDown } from "@lucide/vue";
import type { Reservation, ReservationDay, ReservationStep } from "#shared/types/backoffice";
import type { FailedStep } from "~/composables/useReservationDay";

/**
 * The guests of a day in the order of time: today who comes next and who is there, else noon and evening. A request that
 * waits for an answer has a list of its own (`RequestList`). One that the guest has cancelled in the shop stands where
 * the guests would come, until then, so that the staff notices.
 */
const props = defineProps<{
  day: ReservationDay;
  isBlocked: (id: string) => boolean;
  sending: (id: string) => ReservationStep | null;
  failed: (id: string) => FailedStep;
  quick?: boolean;
}>();
const emit = defineEmits<{ open: [r: Reservation]; step: [r: Reservation, step: ReservationStep]; rendered: [] }>();
// the page measures what has moved, also when only the list was drawn anew
onUpdated(() => emit("rendered"));

const people = (list: Reservation[]) => personsLabel(list.filter(isBooked).reduce((sum, r) => sum + r.people, 0));
const isHere = (r: Reservation) => r.phase === "seated" || r.phase === "over";
const sections = computed(() => {
  const open = props.day.reservations.filter((r) => (!isFinished(r) && !awaitsAnswer(r)) || r.request?.isNews);
  if (props.day.isToday)
    return [
      { title: "Als Nächstes", list: open.filter((r) => !isHere(r)) },
      { title: "Schon da", list: open.filter(isHere) },
    ].filter((s) => s.list.length);
  const { views } = props.day;
  // by its start: one that runs on into the evening is a guest of noon
  const partOf = (r: Reservation) =>
    Math.max(
      0,
      views.findLastIndex((v) => v.from <= r.from),
    );
  if (views.length < 2) return open.length ? [{ title: "Reservierungen", list: open }] : [];
  return views
    .map((v, i) => ({ title: v.label, list: open.filter((r) => partOf(r) === i) }))
    .filter((s) => s.list.length);
});
/** who is due and first in time: their button leads the eye */
const first = computed(
  () => props.day.reservations.find((r) => ["due", "late"].includes(r.phase) && r.steps[0] === "seat")?.id,
);
const finished = computed(() => props.day.reservations.filter((r) => isFinished(r) && !r.request?.isNews));
</script>

<template>
  <div class="@container space-y-3.5">
    <section v-for="s in sections" :key="s.title" :aria-label="s.title">
      <h2 class="mb-1.5 flex items-baseline justify-between gap-2 text-lg font-semibold">
        {{ s.title }}<span class="text-sm font-normal text-muted-foreground">{{ people(s.list) }}</span>
      </h2>
      <ul class="grid gap-1 @min-[20.5rem]:gap-1.5 @xl:grid-cols-2 @xl:items-start">
        <VisitItem
          v-for="r in s.list"
          :key="r.id"
          :reservation="r"
          :blocked="isBlocked(r.id)"
          :failed="failed(r.id)"
          :sending="sending(r.id)"
          :quick="quick"
          :first="r.id === first"
          :now="day.now?.at"
          @open="emit('open', r)"
          @step="emit('step', r, $event)"
        />
      </ul>
    </section>
    <div v-if="!sections.length" class="rounded-xl border border-dashed px-4 py-6 text-center">
      <p class="text-lg font-semibold">
        {{
          finished.length
            ? "Alles erledigt"
            : day.isPast || !day.hours || day.holiday
              ? "Keine Reservierungen"
              : "Noch keine Reservierung"
        }}
      </p>
      <p v-if="!finished.length && !day.isPast && day.hours && !day.holiday" class="text-base text-muted-foreground">
        Alle Tische sind frei.
      </p>
    </div>
    <details v-if="finished.length" class="group">
      <summary
        class="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg text-lg font-semibold [&::-webkit-details-marker]:hidden"
      >
        Erledigt<span class="text-sm font-normal text-muted-foreground">{{ finished.length }}</span
        ><ChevronDown
          class="ml-auto size-5 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </summary>
      <ul class="mt-2 grid gap-2 @xl:grid-cols-2 @xl:items-start">
        <VisitItem
          v-for="r in finished"
          :key="r.id"
          :reservation="r"
          :blocked="isBlocked(r.id)"
          :failed="failed(r.id)"
          @open="emit('open', r)"
          @step="emit('step', r, $event)"
        />
      </ul>
    </details>
  </div>
</template>
