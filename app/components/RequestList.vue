<script setup lang="ts">
import type { Reservation, ReservationStep } from "#shared/types/backoffice";
import type { FailedStep } from "~/composables/useReservationDay";

/** What guests have asked for in the shop, whatever the day; their order and what stays is the table at `useRequestList`. */
const props = defineProps<{
  requests: Reservation[];
  isBlocked: (id: string) => boolean;
  sending: (id: string) => ReservationStep | null;
  failed: (id: string) => FailedStep;
  isDeclining: (id: string) => boolean;
  /** the plugin has named only the first of those whose time has run out */
  isCut?: boolean;
}>();
const emit = defineEmits<{ open: [r: Reservation]; step: [r: Reservation, step: ReservationStep]; rendered: [] }>();
onUpdated(() => emit("rendered"));
const first = computed(() => props.requests.find((r) => awaitsAnswer(r) && !props.isDeclining(r.id))?.id);
</script>

<template>
  <section class="@container" aria-label="Anfragen">
    <ul v-if="requests.length" class="grid gap-1 @xl:grid-cols-2 @xl:gap-1.5">
      <RequestItem
        v-for="r in requests"
        :key="r.id"
        :reservation="r"
        :blocked="isBlocked(r.id)"
        :sending="sending(r.id)"
        :failed="failed(r.id)"
        :declining="isDeclining(r.id)"
        :first="r.id === first"
        @open="emit('open', r)"
        @step="emit('step', r, $event)"
      />
    </ul>
    <div v-else class="rounded-xl border border-dashed px-4 py-6 text-center">
      <p class="text-lg font-semibold">Keine offenen Anfragen</p>
      <p class="text-base text-muted-foreground">Fragt ein Gast im Shop nach einem Tisch, steht das hier.</p>
    </div>
    <p v-if="isCut" class="mt-2 text-sm font-medium">
      Das sind nicht alle: Weitere Anfragen, deren Zeit vorbei ist, fehlen hier.
    </p>
    <p v-if="requests.length" class="mt-2 text-sm text-muted-foreground">
      Ihre Antwort steht auf der Seite des Gastes im Shop. Eine Mail bekommt er nicht.
    </p>
  </section>
</template>
