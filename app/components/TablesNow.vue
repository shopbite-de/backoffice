<script setup lang="ts">
import type { TableNow } from "#shared/types/backoffice";

/** Which tables are taken at this moment, in the restaurant's order. */
const props = defineProps<{ tables: TableNow[]; late: number }>();
// on a phone the reservations come first, on a tablet there is room for both
const isOpen = matchMedia("(min-width: 640px)").matches;
const rooms = computed(() => {
  const found = new Map<string, TableNow[]>();
  for (const table of props.tables) found.set(table.room, [...(found.get(table.room) ?? []), table]);
  return [...found].map(([name, tables]) => ({ name, tables }));
});
const taken = computed(() => props.tables.filter((t) => t.use === "seated" || t.use === "over").length);
const LOOK = {
  free: "border-border bg-card",
  seated: "border-success/50 bg-success/10",
  over: "border-warning-border bg-warning text-warning-foreground",
  reserved: "border-warning-border bg-card",
} satisfies Record<TableNow["use"], string>;
</script>

<template>
  <details class="group space-y-3" :open="isOpen">
    <summary
      class="flex min-h-8 cursor-pointer flex-wrap items-center gap-x-2 text-lg font-semibold pointer-coarse:min-h-11"
    >
      Tische jetzt
      <span class="font-normal text-muted-foreground"
        >{{ taken }} von {{ tables.length }} besetzt{{ late ? `, ${late} überfällig` : "" }}</span
      >
      <span class="ml-auto text-sm font-normal underline underline-offset-4"
        ><span class="group-open:hidden">zeigen</span><span class="hidden group-open:inline">einklappen</span></span
      >
    </summary>
    <section v-for="room in rooms" :key="room.name" class="space-y-1.5">
      <h3 v-if="rooms.length > 1" class="text-sm font-medium text-muted-foreground">{{ room.name }}</h3>
      <ul :aria-label="room.name" class="grid grid-cols-3 gap-1.5 sm:grid-cols-4 sm:gap-2">
        <li
          v-for="table in room.tables"
          :key="table.id"
          class="rounded-lg border px-2 py-1.5 sm:px-3"
          :class="LOOK[table.use]"
        >
          <p class="flex items-baseline justify-between gap-2">
            <span class="font-semibold wrap-anywhere">{{ table.name }}</span>
            <!-- phones have no room for it, the list says who sits where -->
            <span v-if="table.guest" class="hidden truncate text-sm sm:inline">{{ table.guest }}</span>
          </p>
          <p class="text-sm leading-tight" :class="table.use === 'free' ? 'text-muted-foreground' : 'font-medium'">
            {{ table.said }}
          </p>
        </li>
      </ul>
    </section>
  </details>
</template>
