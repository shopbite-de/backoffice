<script setup lang="ts">
import type { VisitTime } from "~/composables/useVisitTime";

/**
 * Day and time of a visit: only times within the opening hours, in the restaurant's time zone. The day is chosen with
 * two buttons or its date, the time from a list that phones show as a wheel. States: useVisitTime.
 */
const props = defineProps<{ visit: VisitTime; problem?: string | null }>();
const { day, shownDay, times, known, options, startsAt, error, reading } = props.visit;
const id = useId();

const CLOSED = {
  past: "Dieser Tag ist schon vorbei.",
  holiday: "An diesem Tag ist Feiertag oder Urlaub eingetragen.",
  closed: "An diesem Tag ist geschlossen.",
  over: "Heute ist schon geschlossen.",
};
function typed(value: string | number) {
  // a date that is being typed has years like 0002
  if (/^2\d{3}-\d{2}-\d{2}$/.test(String(value))) day.value = String(value);
}
</script>

<template>
  <div class="space-y-5">
    <div class="space-y-2">
      <Label :for="`${id}-tag`" class="text-base">Tag</Label>
      <div class="flex flex-wrap items-center gap-2">
        <template v-if="known">
          <Button
            v-for="[label, value] in [
              ['Heute', known.today],
              ['Morgen', known.tomorrow],
            ] as const"
            :key="label"
            size="lg"
            :variant="shownDay === value ? 'default' : 'outline'"
            :aria-pressed="shownDay === value"
            @click="day = value"
            >{{ label }}</Button
          >
        </template>
        <Input
          :id="`${id}-tag`"
          type="date"
          required
          class="h-8 w-auto min-w-38 flex-1 tabular-nums sm:flex-none pointer-coarse:h-12"
          :min="known?.today"
          :model-value="shownDay"
          @update:model-value="typed"
        />
      </div>
      <p v-if="times" class="text-sm text-muted-foreground">{{ times.label }}</p>
    </div>
    <div class="space-y-2">
      <Label :for="`${id}-zeit`" class="text-base">Uhrzeit</Label>
      <NativeSelect
        :id="`${id}-zeit`"
        class="w-full sm:w-64"
        required
        :disabled="!options.length"
        :model-value="startsAt"
        :aria-invalid="!!problem || undefined"
        :aria-describedby="`${id}-grund`"
        @update:model-value="visit.choose(String($event))"
      >
        <option value="" disabled>{{ reading ? "Wird geladen…" : "Bitte wählen" }}</option>
        <option v-for="t in options" :key="t.startsAt" :value="t.startsAt">{{ t.label }}</option>
      </NativeSelect>
      <div :id="`${id}-grund`" role="status">
        <p v-if="times?.closed" class="font-medium">{{ CLOSED[times.closed] }}</p>
        <p v-if="problem" class="font-medium text-destructive">{{ problem }}</p>
      </div>
      <div v-if="error" class="flex flex-wrap items-center gap-3">
        <ErrorAlert :message="error" />
        <Button variant="outline" @click="visit.read()">Erneut versuchen</Button>
      </div>
    </div>
  </div>
</template>
