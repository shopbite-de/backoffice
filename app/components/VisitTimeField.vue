<script setup lang="ts">
import { CalendarDays } from "@lucide/vue";
import type { TimeOption } from "#shared/types/backoffice";
import type { VisitTime } from "~/composables/useVisitTime";

/**
 * Day and time of a visit with one tap each: the next days, then the half hours of noon or evening. A time that has no
 * table for so many people is crossed out, and can be tapped all the same: the page then says what is free instead.
 */
const props = defineProps<{ visit: VisitTime; problem?: string | null; view?: string }>();
const { day, shownDay, times, known, list, chosen, error, reading } = props.visit;
const id = useId();

const CLOSED = {
  past: "Dieser Tag ist schon vorbei.",
  holiday: "An diesem Tag ist Feiertag oder Urlaub eingetragen.",
  closed: "An diesem Tag ist geschlossen.",
  over: "Heute ist schon geschlossen.",
};
const days = computed(() => known.value?.days ?? []);
/** another day than those with a button, "Sa" and "9.1." */
const other = computed(() => {
  if (!shownDay.value || !known.value || days.value.some((d) => d.day === shownDay.value)) return null;
  const [, month, date] = shownDay.value.split("-").map(Number);
  return { name: times.value?.label.slice(0, 2) ?? "", date: `${date}.${month}.` };
});
function typed(value: string) {
  // a date that is being typed has years like 0002
  if (/^2\d{3}-\d{2}-\d{2}$/.test(value)) day.value = value;
}

const parts = computed(() => times.value?.parts ?? []);
const picked = ref<number | null>(null);
/** the part of the chosen time; without one that of the plan, or the last one that still has times */
const part = computed(() => {
  if (picked.value !== null && picked.value < parts.value.length) return picked.value;
  if (chosen.value) return chosen.value.part;
  const wished = parts.value.indexOf(props.view ?? "");
  return list.value.some((t) => t.part === wished) ? wished : (list.value.at(-1)?.part ?? 0);
});
watch(chosen, (now) => now && (picked.value = null));

/** The half hours; the chosen quarter stands in the place of its half hour. */
const shown = computed(() => {
  const all = list.value.filter((t) => t.part === part.value);
  const stops = all.filter((t, i) => i === 0 || /:[03]0$/.test(t.label));
  return stops.map((stop, i): TimeOption => {
    const isHere = chosen.value && chosen.value.at >= stop.at && chosen.value.at < (stops[i + 1]?.at ?? Infinity);
    return isHere && chosen.value!.part === part.value ? chosen.value! : stop;
  });
});
const place = computed(() => list.value.findIndex((t) => t.startsAt === chosen.value?.startsAt));
function move(by: number) {
  const next = list.value[place.value + by];
  if (place.value >= 0 && next) props.visit.choose(next);
}
const canMove = (by: number) => place.value >= 0 && !!list.value[place.value + by];
function openPicker(event: Event) {
  try {
    (event.target as HTMLInputElement).showPicker();
  } catch {
    // the browser opens it by itself
  }
}
defineExpose({ focus: () => document.querySelector<HTMLElement>(`[data-times="${id}"] button`)?.focus() });
</script>

<template>
  <div class="space-y-3.5 short:space-y-2.5">
    <div role="group" :aria-labelledby="`${id}-tag`" class="space-y-1.5 short:space-y-1">
      <p :id="`${id}-tag`" class="text-sm font-semibold">Tag</p>
      <div class="grid grid-cols-6 gap-1.5">
        <template v-if="days.length">
          <button
            v-for="d in days"
            :key="d.day"
            type="button"
            class="chip h-13 short:h-12 flex-col leading-tight"
            :class="{ 'chip-off': d.closed }"
            :aria-pressed="shownDay === d.day"
            :aria-label="`${d.name} ${d.closed ? 'zu' : d.date}, ${d.label}`"
            @click="day = d.day"
          >
            <span class="text-[0.8125rem]">{{ d.name }}{{ " " }}</span>
            <span class="text-base font-semibold">{{ d.closed ? "zu" : d.date }}</span>
          </button>
        </template>
        <span v-for="n in days.length ? 0 : 5" :key="n" class="h-13 short:h-12 rounded-lg bg-muted" />
        <label
          class="chip relative h-13 short:h-12 flex-col leading-tight has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring"
          :data-on="other ? true : undefined"
        >
          <template v-if="other">
            <span class="text-[0.8125rem]">{{ other.name }}</span>
            <span class="text-base font-semibold">{{ other.date }}</span>
          </template>
          <CalendarDays v-else class="size-5.5" aria-hidden="true" />
          <input
            type="date"
            aria-label="Anderer Tag"
            class="absolute inset-0 size-full cursor-pointer opacity-0"
            :min="known?.today"
            :value="shownDay"
            @click="openPicker"
            @change="typed(($event.target as HTMLInputElement).value)"
          />
        </label>
      </div>
      <!-- the buttons name today and tomorrow only by their number -->
      <p class="sr-only" role="status">{{ times?.label }}</p>
    </div>

    <div role="group" :aria-labelledby="`${id}-zeit`" :data-times="id" class="space-y-1.5 short:space-y-1">
      <div class="flex min-h-11 items-center gap-1.5">
        <p :id="`${id}-zeit`" :class="parts.length > 1 ? 'sr-only' : 'text-sm font-semibold'">Uhrzeit</p>
        <SegmentedChoice
          v-if="parts.length > 1"
          label="Teil des Tages"
          :options="parts.map((label, i) => ({ value: i, label }))"
          :model-value="part"
          @update:model-value="picked = Number($event)"
        />
        <template v-if="list.length">
          <button
            type="button"
            class="chip ml-auto h-11 px-2.5 text-sm"
            :aria-disabled="!canMove(-1)"
            @click="move(-1)"
          >
            −15 Min.
          </button>
          <button type="button" class="chip h-11 px-2.5 text-sm" :aria-disabled="!canMove(1)" @click="move(1)">
            +15 Min.
          </button>
        </template>
      </div>
      <div v-if="shown.length" class="grid grid-cols-6 gap-1.5">
        <button
          v-for="t in shown"
          :key="t.startsAt"
          type="button"
          class="chip h-12 short:h-11 text-base"
          :class="{ 'chip-off line-through': t.free === false }"
          :aria-pressed="t.startsAt === chosen?.startsAt"
          :aria-label="`${t.label} Uhr${t.note ? `, ${t.note}` : ''}${t.free === false ? ', voll' : ''}`"
          @click="visit.choose(t)"
        >
          {{ t.label }}
        </button>
      </div>
      <p v-else-if="reading" class="py-3 text-base text-muted-foreground">Uhrzeiten werden geladen…</p>
      <div role="status">
        <p v-if="chosen?.note" class="text-sm text-muted-foreground">{{ chosen.label }} Uhr, {{ chosen.note }}</p>
        <p v-if="times?.closed && !shown.length" class="text-base font-semibold">{{ CLOSED[times.closed] }}</p>
        <p v-else-if="times && !list.length && !reading" class="text-base font-semibold">
          Heute kann niemand mehr reservieren, es wird gleich geschlossen.
        </p>
        <p v-else-if="times && list.length && !shown.length" class="text-base text-muted-foreground">
          {{ parts[part] }} ist schon vorbei.
        </p>
        <p v-if="problem" class="text-sm font-semibold text-destructive">{{ problem }}</p>
      </div>
      <div v-if="error" class="space-y-2">
        <ErrorAlert :message="error" />
        <Button variant="outline" size="touch-sm" @click="visit.read()">Erneut versuchen</Button>
      </div>
    </div>
  </div>
</template>
