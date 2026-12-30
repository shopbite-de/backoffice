<script setup lang="ts">
/** How many requests of guests wait for an answer; nothing while none does. */
defineProps<{ count: number }>();
</script>

<template>
  <span
    v-if="count"
    class="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[0.8125rem] leading-none font-semibold text-primary-foreground tabular-nums"
    >{{ count }}<span class="sr-only"> {{ count === 1 ? "offene Anfrage" : "offene Anfragen" }}</span></span
  >
</template>
