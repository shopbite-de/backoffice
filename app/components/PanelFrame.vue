<script setup lang="ts">
import { X } from "@lucide/vue";

/** Title, content that scrolls, and what is always in sight below it. Without a keyboard on the screen nothing scrolls. */
defineProps<{ title?: string }>();
defineEmits<{ close: [] }>();
const heading = useTemplateRef<HTMLElement>("heading");
defineExpose({ focus: () => heading.value?.focus({ preventScroll: true }) });
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex items-center justify-between gap-2 py-2 pr-2 pl-4 short:py-1">
      <div v-if="$slots.title" class="min-w-0 flex-1"><slot name="title" /></div>
      <h2
        v-else-if="title"
        id="feld-titel"
        ref="heading"
        tabindex="-1"
        class="min-w-0 flex-1 text-xl leading-tight font-semibold wrap-anywhere outline-none"
      >
        {{ title }}
      </h2>
      <Button variant="ghost" size="touch-icon" @click="$emit('close')"
        ><X aria-hidden="true" /><span class="sr-only">Schließen</span></Button
      >
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto px-4 pt-0.5 pb-4 short:pb-2"><slot /></div>
    <div
      v-if="$slots.foot"
      class="space-y-2 border-t px-4 pt-2.5 short:pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
    >
      <slot name="foot" />
    </div>
  </div>
</template>
