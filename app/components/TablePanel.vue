<script setup lang="ts">
import type { DayTable, Reservation, ReservationDay } from "#shared/types/backoffice";

/** Phones: one table of the day, its guests, and what can be done with it. */
const props = defineProps<{ day: ReservationDay; table: DayTable }>();
const emit = defineEmits<{ close: []; open: [r: Reservation]; reserve: []; seat: [] }>();
const frame = useTemplateRef<{ focus: () => void }>("frame");
defineExpose({ focus: () => frame.value?.focus(), isTyped: () => false });
const visits = computed(() =>
  props.day.reservations.filter((r) => r.phase !== "cancelled" && r.tables.some((t) => t.id === props.table.id)),
);
const canReserve = computed(() => props.table.active && props.day.views.some((v) => v.slots.length));
</script>

<template>
  <PanelFrame ref="frame" :title="tableTitle(table)" @close="emit('close')">
    <div class="space-y-3.5">
      <p class="text-base text-muted-foreground">
        Für {{ seatsLabel(table) }} Personen{{ table.now ? ` · ${table.now.said}` : ""
        }}{{ table.active ? "" : " · nimmt nichts Neues an" }}
      </p>
      <ul v-if="visits.length" class="space-y-2">
        <VisitItem
          v-for="r in visits"
          :key="r.id"
          :reservation="{ ...r, steps: [] }"
          blocked
          :note="null"
          @open="emit('open', r)"
        />
      </ul>
      <Button v-if="canReserve" size="touch" class="w-full" @click="emit('reserve')">Reservieren</Button>
      <Button v-if="table.now?.use === 'free'" variant="go" size="touch" class="w-full" @click="emit('seat')"
        >Gäste jetzt setzen</Button
      >
    </div>
  </PanelFrame>
</template>
