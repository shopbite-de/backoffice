<script setup lang="ts">
import type { DayTable, ReservationDay } from "#shared/types/backoffice";

/** Phones: every table with what is so now, or on another day who sits there when. A tap opens it. */
const props = defineProps<{ day: ReservationDay }>();
defineEmits<{ open: [table: DayTable] }>();
const USES = {
  free: "",
  seated: LOOKS.seated,
  over: LOOKS.seated,
  reserved: LOOKS.booked,
};
const visitsOf = (table: DayTable) =>
  props.day.reservations.filter((r) => takesTable(r) && r.tables.some((t) => t.id === table.id));
function lines(table: DayTable): string[] {
  if (table.now) return [table.now.said, ...(table.now.guest ? [table.now.guest] : [])];
  const visits = visitsOf(table).map((r) => `${r.time} ${guestName(r)}${r.phase === "asked" ? " (Anfrage)" : ""}`);
  return visits.length ? visits : ["frei"];
}
function lookOfTable(table: DayTable) {
  const visits = visitsOf(table);
  if (!table.now) return visits.length ? (visits.every((r) => r.phase === "asked") ? LOOKS.asked : LOOKS.booked) : "";
  return table.now.use === "reserved" && visits.some((r) => r.phase === "late") ? LOOKS.late : USES[table.now.use];
}
</script>

<template>
  <div class="space-y-4">
    <section v-for="room in day.rooms" :key="room.id" :aria-label="room.name">
      <h2 class="mb-2 text-lg font-semibold wrap-anywhere">{{ room.name }}</h2>
      <ul class="grid grid-cols-2 gap-2">
        <li v-for="table in room.tables" :key="table.id" class="flex">
          <button
            type="button"
            class="flex min-h-16 w-full cursor-pointer flex-col rounded-xl border px-3 py-2 text-left"
            :class="lookOfTable(table) || 'bg-card'"
            :data-open="table.id"
            @click="$emit('open', table)"
          >
            <span class="flex items-baseline justify-between gap-2">
              <span class="min-w-0 text-lg leading-tight font-semibold wrap-anywhere">{{ tableTitle(table) }}</span>
              <span class="shrink-0 text-sm text-muted-foreground"
                >{{ seatsLabel(table) }}<span class="sr-only"> Personen</span></span
              >
            </span>
            <span v-for="(line, i) in lines(table)" :key="i" class="block text-sm wrap-anywhere">{{ line }}</span>
            <span v-if="!table.active" class="block text-sm font-medium">ausgeschaltet</span>
          </button>
        </li>
      </ul>
    </section>
  </div>
</template>
