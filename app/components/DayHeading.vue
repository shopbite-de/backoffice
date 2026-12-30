<script setup lang="ts">
import { ChevronLeft, ChevronRight } from "@lucide/vue";
import type { ReservationDay } from "#shared/types/backoffice";

/** The day that is shown, one back or on, and any other by a tap on its name. `picked` is undefined for today. */
const props = defineProps<{ day: ReservationDay | null; picked: string | undefined; fixed?: boolean }>();
const emit = defineEmits<{ pick: [day: string | undefined] }>();

// while the next day is read the last one still says where its buttons lead
const base = computed(() => props.picked ?? props.day?.day ?? "");
const step = (days: number) => base.value && emit("pick", shiftDay(base.value, days));
function typed(value: string) {
  // a date that is being typed has years like 0002
  if (/^2\d{3}-\d{2}-\d{2}$/.test(value) && value !== base.value) emit("pick", value);
}
const [weekday, date] = [
  computed(() => props.day?.label.split(", ")[0] ?? ""),
  computed(() => props.day?.label.split(", ")[1] ?? ""),
];
const isLong = computed(() => (props.day?.label.length ?? 0) > 20);
const count = computed(() => {
  const open = props.day?.reservations.filter((r) => !["noShow", "cancelled"].includes(r.phase)) ?? [];
  if (!open.length) return "";
  const people = personsLabel(open.reduce((sum, r) => sum + r.people, 0));
  return `${open.length === 1 ? "1 Reservierung" : `${open.length} Reservierungen`}, ${people}`;
});
/** when nothing is entered; else the plan says it */
const hours = computed(() => {
  if (!props.day) return "";
  if (props.day.holiday) return "Feiertag oder Urlaub";
  return props.day.hours || "Geschlossen";
});
function openPicker(event: Event) {
  try {
    (event.target as HTMLInputElement).showPicker();
  } catch {
    // the browser opens it by itself
  }
}
</script>

<template>
  <div class="flex min-w-0 items-center gap-2" role="group" aria-label="Tag wählen">
    <Button v-if="!fixed" variant="outline" size="touch-icon" class="bg-card" :aria-disabled="!base" @click="step(-1)">
      <ChevronLeft aria-hidden="true" /><span class="sr-only">Ein Tag zurück</span>
    </Button>
    <div
      class="relative min-w-0 flex-1 rounded-lg text-center has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-ring md:flex-none md:px-1 md:text-left"
    >
      <h1 class="text-xl leading-tight font-semibold whitespace-nowrap xl:text-2xl xl:leading-tight">
        <template v-if="!day">Reservierungen</template>
        <template v-else-if="day.isToday">Heute, {{ date }}</template>
        <!-- "Donnerstag, 30. September" is wider than the place between the two buttons of a phone -->
        <template v-else
          ><span v-if="isLong" aria-hidden="true" class="md:hidden">{{ weekday.slice(0, 2) }}.</span
          ><span :class="isLong && 'max-md:sr-only'">{{ weekday }}</span
          >, {{ date }}</template
        >
      </h1>
      <p class="min-h-5 truncate text-sm leading-tight text-muted-foreground">
        {{ count || hours }}
      </p>
      <input
        v-if="!fixed"
        type="date"
        aria-label="Anderer Tag"
        class="absolute inset-0 size-full cursor-pointer opacity-0"
        :value="base"
        @click="openPicker"
        @change="typed(($event.target as HTMLInputElement).value)"
      />
    </div>
    <Button v-if="!fixed" variant="outline" size="touch-icon" class="bg-card" :aria-disabled="!base" @click="step(1)">
      <ChevronRight aria-hidden="true" /><span class="sr-only">Ein Tag weiter</span>
    </Button>
  </div>
</template>
