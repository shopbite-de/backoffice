<script setup lang="ts">
import { ChevronLeft, ChevronRight } from "@lucide/vue";
import type { ReservationDay } from "#shared/types/backoffice";

/** One day back or on, or any other by its date. `picked` is undefined for today. */
const props = defineProps<{ day: ReservationDay | null; picked: string | undefined }>();
const emit = defineEmits<{ pick: [day: string | undefined] }>();

// while the next day is read the last one still says where its buttons lead
const base = computed(() => props.picked ?? props.day?.day ?? "");
const step = (days: number) => {
  if (base.value) emit("pick", shiftDay(base.value, days));
};
function typed(value: string | number) {
  // a date that is being typed has years like 0002
  if (/^2\d{3}-\d{2}-\d{2}$/.test(String(value)) && value !== base.value) emit("pick", String(value));
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Tag wählen">
    <Button variant="outline" size="icon-lg" :aria-disabled="!base" @click="step(-1)">
      <ChevronLeft aria-hidden="true" /><span class="sr-only">Ein Tag zurück</span>
    </Button>
    <Label for="tag" class="sr-only">Tag</Label>
    <Input
      id="tag"
      type="date"
      class="h-8 w-auto min-w-0 flex-1 tabular-nums sm:flex-none pointer-coarse:h-12"
      :model-value="base"
      @update:model-value="typed"
    />
    <Button variant="outline" size="icon-lg" :aria-disabled="!base" @click="step(1)">
      <ChevronRight aria-hidden="true" /><span class="sr-only">Ein Tag weiter</span>
    </Button>
    <Button v-if="picked && !day?.isToday" variant="outline" size="lg" @click="emit('pick', undefined)">Heute</Button>
  </div>
</template>
