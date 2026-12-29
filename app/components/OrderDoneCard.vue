<script setup lang="ts">
import { Printer } from "@lucide/vue";
import type { SaveState } from "~/composables/useSaveState";
import type { OrderSummary } from "#shared/types/backoffice";

/** An order that is done or cancelled. */
const props = defineProps<{ order: OrderSummary; now: number; printing: boolean; saveState: SaveState | null }>();
const emit = defineEmits<{ print: [] }>();
const printed = computed(() => printState(props.order, props.now));
</script>

<template>
  <Card class="text-muted-foreground">
    <CardContent class="space-y-1">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <p class="font-medium text-foreground">{{ order.customer }}</p>
        <p class="tabular-nums">{{ euro(order.total) }}</p>
      </div>
      <p class="text-sm">
        <template v-if="order.preorder"
          >{{ order.preorder.later ? ORDER_STATUS[order.status] : "Vorbestellt"
          }}<template v-if="order.preorder.time"> für {{ order.preorder.time }} Uhr</template></template
        ><template v-else>{{ time(order.createdAt) }}</template> · Nr. {{ order.number }} ·
        {{ order.lines.length }} Positionen
      </p>
      <div v-if="order.status !== 'storniert'" class="flex flex-wrap items-center gap-2 pt-1">
        <Button variant="outline" :disabled="printing" @click="emit('print')">
          <Printer aria-hidden="true" />Nochmal drucken<span class="sr-only">{{ ` ${order.number}` }}</span>
        </Button>
        <span v-if="printed" class="text-sm">{{ printed.label }}</span>
      </div>
      <SaveStatus :state="saveState" />
    </CardContent>
  </Card>
</template>
