<script setup lang="ts">
import { Check, TriangleAlert } from "@lucide/vue";
import type { TimeOption } from "#shared/types/backoffice";
import type { TableChoiceState } from "~/composables/useTableChoice";

/**
 * The answer for the guest on the phone: which table is free, or what is instead. States, first match:
 *
 * | what is known                      | shows                                                                       |
 * | ---------------------------------- | --------------------------------------------------------------------------- |
 * | people or time are missing         | what to tap next                                                            |
 * | the tables could not be read       | the error; an entry goes without a table, the plugin takes the best         |
 * | not read yet                       | "wird gesucht", in the same height                                          |
 * | another table is wanted, or its    | the free ones to tap, alone or several together                             |
 * | own is too small                   |                                                                             |
 * | a table is chosen                  | it, its time, and "Anderer Tisch"                                           |
 * | none fits                          | "voll", the nearest times that are free, and the free tables to squeeze in  |
 */
const props = defineProps<{
  choice: TableChoiceState;
  people: number | null;
  time: TimeOption | null;
  /** of the shown day, in their order */
  times: TimeOption[];
  /** what the tables are asked about, null = not enough is known */
  isAsked: boolean;
  missing: string;
  /** the times are being read, so it is not known yet which are free */
  isSearching?: boolean;
  /** guests who sit there already: only the table is asked */
  isPicking?: boolean;
}>();
const emit = defineEmits<{ time: [time: TimeOption] }>();
const id = useId();
const isOpen = ref(!!props.isPicking);
const { free, selected, several, error, reading, own, ownState, missed } = props.choice;

const tables = computed(() => free.value?.tables ?? []);
const chosen = computed(() =>
  props.choice.isOwn() ? own.value : tables.value.filter((t) => selected.value.includes(t.id)),
);
const seats = computed(() =>
  tables.value.reduce((sum, t) => sum + (selected.value.includes(t.id) ? t.maxPeople : 0), 0),
);
const room = computed(() => tables.value.find((t) => t.id === selected.value[0])?.room ?? own.value[0]?.room ?? "");
const isTight = computed(
  () => !!props.people && seats.value > 0 && seats.value < props.people && ownState.value !== "hidden",
);
const stillSeated = computed(() => tables.value.filter((t) => t.stillSeated && selected.value.includes(t.id)));
/** a single table: the ones with enough seats, the best first; none has: all */
const offered = computed(() => {
  if (several.value) return tables.value;
  const large = tables.value.filter((t) => t.maxPeople >= (props.people ?? 1) || selected.value.includes(t.id));
  return large.length
    ? large.toSorted((a, b) => Number(b.fits) - Number(a.fits) || a.maxPeople - b.maxPeople)
    : tables.value;
});
const allSeats = computed(() => tables.value.reduce((sum, t) => sum + t.maxPeople, 0));

const nearest = computed(() => {
  const at = props.time?.at ?? 0;
  const isFree = (t: TimeOption) => t.free === true;
  return [props.times.findLast((t) => isFree(t) && t.at < at), props.times.find((t) => isFree(t) && t.at > at)].filter(
    (t) => !!t,
  );
});
const others = computed(() => {
  if (nearest.value.length) return "Frei wäre:";
  if (props.times.every((t) => t.free !== null)) return "An diesem Tag ist auch sonst nichts frei.";
  return props.isSearching ? "Andere freie Zeiten werden gesucht…" : "";
});
const heading = useTemplateRef<HTMLElement>("heading");
async function open() {
  isOpen.value = true;
  await nextTick();
  heading.value?.focus({ preventScroll: true });
}
async function pick(tableId: string) {
  props.choice.toggle(tableId);
  if (several.value || props.isPicking) return;
  isOpen.value = false;
  await nextTick();
  heading.value?.focus({ preventScroll: true });
}
async function keepOwn() {
  props.choice.keepOwn();
  if (props.isPicking) return;
  isOpen.value = false;
  await nextTick();
  heading.value?.focus({ preventScroll: true });
}
const head = computed(() => {
  if (!chosen.value.length) return "";
  const label = tablesLabel(chosen.value);
  const isSame = props.choice.isOwn() && ownState.value !== "small";
  return isSame ? `Bleibt: ${label}` : `${label} ${chosen.value.length > 1 ? "sind" : "ist"} frei`;
});
const when = computed(() =>
  props.time ? `${props.time.label}${free.value?.until ? ` bis ${free.value.until}` : ""}` : "",
);
</script>

<template>
  <div role="group" :aria-labelledby="id" :aria-busy="reading">
    <p :id="id" class="sr-only">Tisch</p>
    <p
      v-if="!isAsked"
      class="flex min-h-[4.5rem] items-center rounded-xl border border-dashed px-3.5 text-base text-muted-foreground"
    >
      {{ missing }}
    </p>
    <ErrorAlert v-else-if="error" :message="error" />
    <p
      v-else-if="!free"
      class="flex min-h-[4.5rem] items-center rounded-xl border bg-muted/60 px-3.5 text-base text-muted-foreground"
    >
      Freier Tisch wird gesucht…
    </p>

    <div v-else-if="isOpen && tables.length" class="space-y-2 rounded-xl border bg-muted/60 p-3">
      <div class="flex min-h-11 items-center justify-between gap-2">
        <p ref="heading" tabindex="-1" class="text-lg leading-tight font-semibold" role="status">
          {{ several ? (chosen.length ? `${seats} von ${people} Plätzen` : "Welche Tische?") : "Welcher Tisch?" }}
        </p>
        <div class="flex gap-1.5">
          <Button
            v-if="tables.length > 1"
            variant="outline"
            size="touch-sm"
            :aria-pressed="several"
            :class="several && 'border-foreground'"
            @click="choice.setSeveral(!several)"
            ><Check v-if="several" aria-hidden="true" />Mehrere</Button
          >
          <Button v-if="several && !isPicking && chosen.length" size="touch-sm" @click="isOpen = false">Fertig</Button>
        </div>
      </div>
      <p v-if="ownState === 'taken'" class="text-base">Bisher {{ tablesLabel(own) }}, dafür nicht frei.</p>
      <template v-else-if="ownState === 'small' && !choice.isOwn()">
        <Button variant="outline" size="touch-sm" class="w-full" @click="keepOwn"
          >Trotzdem an {{ tablesLabel(own) }} lassen</Button
        >
      </template>
      <div class="grid grid-cols-[repeat(auto-fill,minmax(5.25rem,1fr))] gap-1.5">
        <button
          v-for="t in offered"
          :key="t.id"
          type="button"
          class="chip min-h-14 flex-col px-1.5 py-1 leading-tight"
          :aria-pressed="selected.includes(t.id)"
          @click="pick(t.id)"
        >
          <span v-if="tableTitle(t) !== t.name" class="sr-only">Tisch </span>
          <span class="max-w-full text-base font-semibold wrap-anywhere">{{ t.name }}</span>
          <span class="text-[0.8125rem] whitespace-nowrap">für {{ seatsLabel(t) }}</span>
          <span v-if="t.stillSeated" class="text-[0.8125rem]">noch besetzt</span>
          <span class="sr-only">, {{ t.room }}</span>
        </button>
      </div>
    </div>

    <div
      v-else-if="chosen.length"
      role="status"
      class="flex min-h-[4.5rem] flex-wrap items-center gap-x-2 gap-y-2 rounded-xl border bg-muted/60 py-2.5 pr-2.5 pl-3 short:min-h-16 short:py-2"
      :class="{ 'opacity-60': reading }"
    >
      <div class="min-w-0 flex-1">
        <p ref="heading" tabindex="-1" class="text-lg leading-tight font-semibold wrap-anywhere">{{ head }}</p>
        <p class="text-[0.9375rem] leading-snug text-muted-foreground">
          {{ [missed, when, missed ? "" : room].filter(Boolean).join(", ") }}
        </p>
      </div>
      <Button v-if="tables.length" variant="outline" size="touch-sm" class="px-2.5" @click="open">Anderer Tisch</Button>
      <p v-if="isTight || stillSeated.length" class="flex basis-full items-start gap-1.5 text-sm font-semibold">
        <TriangleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {{
          isTight
            ? `Nur ${seats} Plätze für ${personsLabel(people!)}.`
            : `An ${stillSeated.map((t) => t.name).join(", ")} sitzen noch Gäste, die länger bleiben als geplant.`
        }}
      </p>
    </div>

    <div v-else role="status" class="space-y-2 rounded-xl border border-booked-line bg-booked px-3.5 py-2.5">
      <p ref="heading" tabindex="-1" class="text-lg leading-tight font-semibold">
        {{ time ? `${time.label} Uhr` : "Diese Zeit" }} ist voll für {{ personsLabel(people ?? 0) }}
      </p>
      <p class="text-sm">{{ missed && tables.length ? `${missed}. ` : "" }}{{ others }}</p>
      <div class="flex flex-wrap gap-1.5">
        <Button
          v-for="t in nearest"
          :key="t.startsAt"
          variant="outline"
          size="touch-sm"
          class="flex-1 border-booked-line bg-card text-base tabular-nums"
          @click="emit('time', t)"
          >{{ t.label }} Uhr</Button
        >
        <Button
          v-if="tables.length && allSeats"
          variant="outline"
          size="touch-sm"
          class="flex-1 border-booked-line bg-card"
          @click="open"
          >Tisch selbst wählen</Button
        >
      </div>
    </div>
  </div>
</template>
