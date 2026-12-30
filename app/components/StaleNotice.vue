<script setup lang="ts">
import { WifiOff } from "@lucide/vue";
defineProps<{ ofRequests?: boolean }>();
</script>

<template>
  <p role="alert" class="flex items-start gap-2 text-sm font-medium text-warning-foreground">
    <WifiOff class="mt-0.5 size-4 shrink-0" aria-hidden="true" />{{
      ofRequests
        ? "Tischanfragen lassen sich gerade nicht laden. Neue fehlen hier, es wird weiter versucht."
        : "Keine Verbindung. Neue Reservierungen fehlen hier vielleicht, es wird weiter versucht."
    }}
  </p>
</template>
