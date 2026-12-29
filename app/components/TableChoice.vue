<script setup lang="ts">
import { Check, TriangleAlert } from "@lucide/vue";
import type { TableChoiceState } from "~/composables/useTableChoice";

/** The free tables as large buttons, the suggested one first and already chosen. */
const props = defineProps<{ choice: TableChoiceState; people: number }>();
const id = useId();
const all = ref(false);
const FEW = 4;

const tables = computed(() => props.choice.free.value?.tables ?? []);
const chosen = computed(() => tables.value.filter((t) => props.choice.selected.value.includes(t.id)));
// none for this number: a larger one still seats them
const larger = computed(() =>
  tables.value.filter((t) => t.maxPeople >= props.people).toSorted((a, b) => a.maxPeople - b.maxPeople),
);
const whyNone = computed(() => {
  const none = `Für ${personsLabel(props.people)} ist zu dieser Zeit kein`;
  const together = tables.value.reduce((sum, t) => sum + (larger.value.includes(t) ? 0 : t.maxPeople), 0);
  const isEnough = together >= props.people;
  if (larger.value.length) return `${none} Tisch frei, nur größere${isEnough ? " oder mehrere zusammen" : ""}:`;
  if (isEnough) return `${none} einzelner Tisch frei. Bitte mehrere zusammen wählen.`;
  return `Für ${personsLabel(props.people)} ist zu dieser Zeit nichts frei, alle freien Tische haben zusammen ${together} Plätze.`;
});
// a single table: those that fit, the best ones first; for a group every free one can be part of it
const shown = computed(() => {
  if (props.choice.several.value || all.value) return tables.value;
  const fitting = tables.value.filter((t) => t.fits);
  const first = (fitting.length ? fitting : larger.value).slice(0, FEW);
  const { own, selected } = props.choice;
  const present = (id: string) => own.value.some((t) => t.id === id) || selected.value.includes(id);
  return [...first, ...tables.value.filter((t) => present(t.id) && !first.includes(t))];
});
const seats = computed(() => chosen.value.reduce((sum, t) => sum + t.maxPeople, 0));
const stillSeated = computed(() => chosen.value.filter((t) => t.stillSeated));
const ownLabel = computed(() => tablesLabel(props.choice.own.value));
const several = props.choice.several;
</script>

<template>
  <div role="group" :aria-labelledby="id" class="@container space-y-3" :aria-busy="choice.reading.value">
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <p :id="id" class="text-base font-medium">Tisch</p>
      <div v-if="tables.length > 1" class="flex items-center gap-2">
        <Switch :id="`${id}-mehrere`" :model-value="several" @update:model-value="choice.setSeveral(Boolean($event))" />
        <Label :for="`${id}-mehrere`" class="font-normal">Mehrere Tische zusammen</Label>
      </div>
    </div>
    <p v-if="!choice.free.value && choice.reading.value" class="text-muted-foreground">Freie Tische werden gesucht…</p>
    <ErrorAlert :message="choice.error.value" />
    <p v-if="choice.free.value && !tables.length" class="font-medium">Zu dieser Zeit ist kein Tisch frei.</p>
    <p v-else-if="choice.free.value && !tables.some((t) => t.fits) && !choice.isOwn()" class="font-medium">
      {{ whyNone }}
    </p>
    <template v-if="choice.free.value">
      <p v-if="tables.length && choice.ownState.value === 'taken'" class="font-medium">
        Bisher {{ ownLabel }}, dafür nicht frei.
      </p>
      <p v-else-if="choice.ownState.value === 'hidden' && choice.isOwn()" class="font-medium">
        Bleibt: {{ ownLabel }}.
      </p>
      <div v-else-if="choice.ownState.value === 'small' && !choice.isOwn()" class="space-y-2">
        <p class="font-medium">Bisher {{ ownLabel }}, dort sind zu wenige Plätze.</p>
        <Button variant="outline" size="lg" class="w-full" @click="choice.keepOwn()">Trotzdem dort lassen</Button>
      </div>
    </template>
    <div v-if="shown.length" class="grid grid-cols-2 gap-2 @md:grid-cols-3">
      <Button
        v-for="table in shown"
        :key="table.id"
        variant="outline"
        class="h-auto flex-col items-start justify-start gap-0.5 px-3 py-2 text-left whitespace-normal pointer-coarse:h-auto pointer-coarse:min-h-16 pointer-coarse:gap-0.5 pointer-coarse:px-3"
        :class="{ 'border-primary bg-accent text-accent-foreground': choice.selected.value.includes(table.id) }"
        :aria-pressed="choice.selected.value.includes(table.id)"
        @click="choice.toggle(table.id)"
      >
        <span class="flex w-full items-center justify-between gap-2 text-base font-semibold wrap-anywhere"
          >{{ table.name }}<Check v-if="choice.selected.value.includes(table.id)" class="size-5" aria-hidden="true"
        /></span>
        <span class="text-sm font-normal wrap-anywhere">{{ table.room }}</span>
        <span class="text-sm font-normal">{{
          table.minPeople === table.maxPeople
            ? personsLabel(table.maxPeople)
            : `${table.minPeople} bis ${table.maxPeople} Personen`
        }}</span>
        <span v-if="table.stillSeated" class="text-sm font-medium">Gäste sitzen noch</span>
        <span v-else-if="choice.own.value.some((t) => t.id === table.id)" class="text-sm font-medium">Bisher</span>
        <span v-else-if="choice.free.value?.suggested.includes(table.id)" class="text-sm font-medium">Vorschlag</span>
      </Button>
    </div>
    <Button v-if="!several && !all && shown.length < tables.length" variant="ghost" size="lg" @click="all = true">
      Alle {{ tables.length }} freien Tische zeigen
    </Button>
    <p v-if="chosen.length && seats < people" role="status" class="flex items-start gap-1.5 font-medium">
      <TriangleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />{{ seats }} Plätze für
      {{ personsLabel(people) }}.
    </p>
    <p v-else-if="chosen.length > 1" role="status" class="text-muted-foreground">
      {{ chosen.length }} Tische, {{ seats }} Plätze.
    </p>
    <p v-if="stillSeated.length" role="status" class="flex items-start gap-1.5 font-medium">
      <TriangleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />An
      {{ stillSeated.map((t) => t.name).join(", ") }} sitzen noch Gäste, die länger bleiben als geplant. Bitte
      nachsehen.
    </p>
  </div>
</template>
