<script setup lang="ts">
import { Settings2 } from "@lucide/vue";
</script>

<template>
  <nav aria-label="Einrichtung" class="mt-4 flex flex-wrap gap-x-1 border-t pt-2">
    <Button variant="ghost" size="touch-sm" class="font-medium text-muted-foreground" as-child>
      <NuxtLink to="/reservierungen/tische"><Settings2 aria-hidden="true" />Räume und Tische</NuxtLink>
    </Button>
    <Button variant="ghost" size="touch-sm" class="font-medium text-muted-foreground" as-child>
      <NuxtLink to="/reservierungen/einstellungen">Einstellungen</NuxtLink>
    </Button>
  </nav>
</template>
