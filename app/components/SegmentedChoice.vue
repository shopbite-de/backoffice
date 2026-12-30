<script setup lang="ts">
/** Two or three views of the same thing, side by side. */
defineProps<{
  label: string;
  /** `isLoud`: the count waits for somebody */
  options: { value: string | number; label: string; count?: number | string; isLoud?: boolean }[];
}>();
const value = defineModel<string | number>({ required: true });
</script>

<template>
  <div role="group" :aria-label="label" class="flex rounded-xl bg-segment p-1">
    <button
      v-for="o in options"
      :key="o.value"
      type="button"
      class="relative h-9 flex-1 rounded-lg text-base whitespace-nowrap text-muted-foreground after:absolute after:-inset-y-1 after:inset-x-0 aria-pressed:bg-segment-on aria-pressed:font-semibold aria-pressed:text-foreground aria-pressed:shadow-sm"
      :class="options.length > 2 ? 'px-1.5' : 'px-2.5'"
      :aria-pressed="o.value === value"
      @click="value = o.value"
    >
      {{ o.label
      }}<span
        v-if="o.count !== undefined"
        class="ml-1.5 inline-block text-sm font-normal tabular-nums"
        :class="
          o.isLoud &&
          'h-5.5 min-w-5.5 rounded-full bg-primary px-1.5 text-center leading-5.5 font-semibold text-primary-foreground'
        "
        >{{ o.count }}</span
      >
    </button>
  </div>
</template>
