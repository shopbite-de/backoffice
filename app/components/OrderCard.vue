<script setup lang="ts">
import { Bike, CalendarClock, Clock, MapPin, Phone, Printer, ShoppingBag } from "@lucide/vue";
import type { SaveState } from "~/composables/useSaveState";
import type { OrderSummary } from "#shared/types/backoffice";

/** An order somebody still works on, or that waits for its day. */
const props = defineProps<{
  order: OrderSummary;
  now: number;
  /** the person sees several branches, so each order names its own */
  multiChannel: boolean;
  printing: boolean;
  saveState: SaveState | null;
}>();
const emit = defineEmits<{ print: []; finish: []; cancel: [] }>();

const printed = computed(() => printState(props.order, props.now));
// opens the maps app on phones and tablets
const mapsUrl = (address: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
</script>

<template>
  <Card :class="{ 'border-primary/50': isNew(order) }">
    <CardContent class="space-y-3">
      <div class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4">
        <!-- a row of its own: a long payment leaves the name little room -->
        <p v-if="order.leftFrom" class="col-span-2 font-medium">Von gestern, {{ order.leftFrom }}</p>
        <div class="min-w-0">
          <p class="text-sm text-muted-foreground pointer-coarse:text-base">
            {{ order.preorder ? "Vorbestellung" : time(order.createdAt) }} · Nr. {{ order.number }}
            <Badge v-if="multiChannel" variant="secondary" class="ml-1">{{ order.channel }}</Badge>
            <!-- in the list of later days no heading says it -->
            <Badge v-if="order.preorder?.later && order.status !== 'neu'" variant="outline" class="ml-1">{{
              ORDER_STATUS[order.status]
            }}</Badge>
          </p>
          <p class="text-lg font-semibold">{{ order.customer }}</p>
        </div>
        <div class="text-right">
          <p class="text-lg font-semibold tabular-nums">{{ euro(order.total) }}</p>
          <p
            v-if="order.payment"
            class="text-sm pointer-coarse:text-base"
            :class="order.payment.paid ? 'text-success' : ''"
          >
            {{ order.payment.paid ? `Bezahlt (${order.payment.method})` : `Kassieren: ${order.payment.method}` }}
          </p>
        </div>
      </div>

      <p v-if="order.preorder?.time" class="flex items-center gap-2 font-medium">
        <CalendarClock class="size-4 shrink-0" aria-hidden="true" />{{
          order.mode === "abholung" ? "Abholung" : "Lieferung"
        }}
        {{ order.preorder.later || order.leftFrom ? `am ${order.preorder.dayLabel}` : "heute" }} um
        {{ order.preorder.time }} Uhr
      </p>
      <p v-else-if="order.wishedTime" class="flex items-center gap-2 font-medium">
        <Clock class="size-4 shrink-0" aria-hidden="true" />{{ order.mode === "abholung" ? "Abholung" : "Lieferung" }}
        um
        {{ order.wishedTime }}
      </p>
      <p v-if="order.preorder && !order.preorder.time" class="flex items-center gap-2 font-medium">
        <CalendarClock class="size-4 shrink-0" aria-hidden="true" />Wunschtermin nicht lesbar, Bon geplant für
        {{ order.preorder.dayLabel }}
      </p>
      <p v-if="order.preorder" class="text-sm text-muted-foreground pointer-coarse:text-base">
        Bestellt am {{ order.preorder.placed }}
      </p>
      <p class="flex items-center gap-2 pointer-coarse:text-base">
        <component
          :is="order.mode === 'abholung' ? ShoppingBag : Bike"
          class="size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <template v-if="order.mode === 'abholung'">Abholung im Restaurant</template>
        <a
          v-else-if="order.address"
          :href="mapsUrl(order.address)"
          target="_blank"
          rel="noopener"
          class="inline-flex min-h-8 items-center gap-1 underline decoration-border underline-offset-4 hover:decoration-foreground pointer-coarse:min-h-11"
          >{{ order.address }}<MapPin class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><span
            class="sr-only"
          >
            (Karte öffnen)</span
          ></a
        >
        <span v-else>Lieferung, keine Adresse</span>
      </p>
      <p v-if="order.phone" class="flex items-center gap-2 pointer-coarse:text-base">
        <Phone class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <a
          :href="telHref(order.phone)"
          class="inline-flex min-h-8 items-center underline decoration-border underline-offset-4 hover:decoration-foreground pointer-coarse:min-h-11"
          >{{ order.phone }}<span class="sr-only"> anrufen</span></a
        >
      </p>

      <ul class="space-y-1 pointer-coarse:text-base">
        <li v-for="(line, i) in order.lines" :key="i">
          <span class="font-medium tabular-nums">{{ line.quantity }}×</span> {{ line.label }}
          <span v-if="line.extras.length" class="text-sm text-muted-foreground">(+ {{ line.extras.join(", ") }})</span>
        </li>
      </ul>
      <p
        v-if="order.comment"
        class="whitespace-pre-line wrap-anywhere rounded-lg bg-muted px-3 py-2 pointer-coarse:text-base"
      >
        <span class="font-medium">Hinweis des Gasts:</span> {{ order.comment }}
      </p>

      <div class="flex flex-wrap items-center gap-2 pt-1">
        <Button v-if="order.status === 'in_arbeit'" size="lg" @click="emit('finish')">
          Fertig<span class="sr-only">{{ ` ${order.number}` }}</span>
        </Button>
        <Button variant="outline" size="lg" :disabled="printing" @click="emit('print')">
          <Printer aria-hidden="true" />Jetzt drucken<span class="sr-only">{{ ` ${order.number}` }}</span>
        </Button>
        <span
          v-if="printed"
          class="text-sm pointer-coarse:text-base"
          :class="printed.warn ? 'font-medium text-destructive' : 'text-muted-foreground'"
          >{{ printed.label }}</span
        >
        <!-- kept apart from "Jetzt drucken" so a slip does not cancel -->
        <Button variant="destructive" class="ml-auto" @click="emit('cancel')">
          Stornieren<span class="sr-only">{{ ` ${order.number}` }}</span>
        </Button>
      </div>
      <SaveStatus :state="saveState" />
    </CardContent>
  </Card>
</template>
