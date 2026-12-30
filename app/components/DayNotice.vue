<script setup lang="ts">
import { Undo2, X } from "@lucide/vue";

/**
 * What the last tap did, with the way back. It has a place of its own where no button of a step is, so nothing moves
 * when it comes, and it stays until the next tap: nobody has to be quick to take something back. Its own buttons are
 * deaf for a moment all the same, for the finger that taps twice.
 */
export interface Notice {
  kind: "done" | "error";
  message: string;
  canUndo?: boolean;
}
const props = defineProps<{ notice: Notice | null; busy: boolean }>();
defineEmits<{ undo: []; close: [] }>();
const line = useTemplateRef<HTMLElement>("line");
defineExpose({ focus: () => line.value?.focus({ preventScroll: true }) });

const SETTLE_MS = 800;
const isFresh = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => props.notice,
  (now) => {
    clearTimeout(timer);
    isFresh.value = !!now;
    timer = setTimeout(() => (isFresh.value = false), SETTLE_MS);
  },
  { flush: "sync", immediate: true },
);
onScopeDispose(() => clearTimeout(timer));
const isDeaf = computed(() => props.busy || isFresh.value);
</script>

<template>
  <!-- always in the page, so that screen readers say it -->
  <div
    :class="
      notice && [
        'flex min-h-12 min-w-0 items-center gap-x-1 rounded-xl p-0.5 shadow-lg',
        !notice.canUndo && 'pl-3.5',
        // why something failed takes more words: they get the whole width, the button the line below
        notice.canUndo && notice.kind === 'error' && 'flex-wrap',
        notice.kind === 'done' ? 'bg-foreground text-background' : 'border border-destructive bg-card text-destructive',
      ]
    "
  >
    <Button
      v-if="notice?.canUndo"
      size="touch-sm"
      class="shrink-0 bg-transparent text-inherit not-aria-disabled:hover:bg-background/15"
      :class="notice.kind === 'done' ? 'border-background/40' : 'order-last mb-1 ml-2.5 border-destructive'"
      :aria-disabled="isDeaf"
      @click="isDeaf || $emit('undo')"
      ><Undo2 aria-hidden="true" />Rückgängig</Button
    >
    <p
      ref="line"
      role="status"
      tabindex="-1"
      class="min-w-0 flex-1 text-base leading-snug font-medium wrap-anywhere outline-none"
      :class="
        notice && ['py-1.5', notice.canUndo && (notice.kind === 'done' ? 'pl-2' : 'basis-[calc(100%-4rem)] pl-3')]
      "
    >
      {{ notice?.message }}
    </p>
    <Button
      v-if="notice"
      variant="ghost"
      size="touch-icon"
      class="shrink-0 text-inherit not-aria-disabled:hover:bg-background/15 not-aria-disabled:hover:text-inherit"
      :aria-disabled="isDeaf"
      @click="isDeaf || $emit('close')"
      ><X aria-hidden="true" /><span class="sr-only">Meldung schließen</span></Button
    >
  </div>
</template>
