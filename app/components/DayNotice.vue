<script setup lang="ts">
import { Undo2, WifiOff, X } from "@lucide/vue";

/**
 * What the last tap did, with the way back, and what is wrong with the page. It has a place of its own, so nothing
 * moves when it comes, and it stays until the next tap: nobody has to be quick to take something back.
 */
export interface Notice {
  kind: "done" | "error";
  message: string;
  canUndo?: boolean;
}
defineProps<{ notice: Notice | null; stale: boolean; busy: boolean }>();
defineEmits<{ undo: []; close: [] }>();
const line = useTemplateRef<HTMLElement>("line");
defineExpose({ focus: () => line.value?.focus({ preventScroll: true }) });
</script>

<template>
  <div class="min-w-0">
    <p v-if="stale && !notice" role="alert" class="flex items-start gap-2 text-sm font-medium text-warning-foreground">
      <WifiOff class="mt-0.5 size-4 shrink-0" aria-hidden="true" />Keine Verbindung. Neue Reservierungen fehlen hier
      vielleicht, es wird weiter versucht.
    </p>
    <!-- always in the page, so that screen readers say it -->
    <div
      :class="
        notice && [
          'flex min-h-12 flex-wrap items-center justify-end gap-x-2 rounded-xl py-0.5 pr-0.5 pl-3.5',
          notice.kind === 'done'
            ? 'bg-foreground text-background'
            : 'border border-destructive bg-card text-destructive',
        ]
      "
    >
      <p
        ref="line"
        role="status"
        tabindex="-1"
        class="min-w-0 flex-[1_1_9rem] text-base leading-snug font-medium outline-none"
        :class="notice && 'py-1.5'"
      >
        {{ notice?.message }}
      </p>
      <Button
        v-if="notice?.canUndo"
        size="touch-sm"
        class="shrink-0 border-background/40 bg-transparent text-background not-aria-disabled:hover:bg-background/15"
        :aria-disabled="busy"
        @click="busy || $emit('undo')"
        ><Undo2 aria-hidden="true" />Rückgängig</Button
      >
      <Button
        v-if="notice"
        variant="ghost"
        size="touch-icon"
        class="shrink-0 text-inherit not-aria-disabled:hover:bg-background/15 not-aria-disabled:hover:text-inherit"
        @click="$emit('close')"
        ><X aria-hidden="true" /><span class="sr-only">Meldung schließen</span></Button
      >
    </div>
  </div>
</template>
