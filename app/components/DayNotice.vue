<script setup lang="ts">
import { Undo2, X } from "@lucide/vue";

/**
 * What the last tap did, with the way back. It has a place of its own where no button of a step is, so nothing moves
 * when it comes. Its own buttons are deaf for a moment all the same, for the finger that taps twice.
 *
 * | the message                                   | goes                                                              |
 * | --------------------------------------------- | ----------------------------------------------------------------- |
 * | something was done                            | after 8 s, or with the next tap; the opened reservation has the   |
 * |                                               | step back too                                                     |
 * | the same, the mouse or the keyboard is on it, | 8 s after that                                                    |
 * | or "Rückgängig" is on its way                 |                                                                   |
 * | the same, what it is about is open (`held`)   | 8 s after that                                                    |
 * | an error, or nobody knows whether it was done | with the next tap                                                 |
 *
 * With `sends` something is sent when it goes. There the keyboard holds it only on a button, not where the page has put
 * the focus: whoever walks away after a tap has it sent.
 *
 * The focus that the page itself puts here after a tap is not the keyboard: only one that is shown (`:focus-visible`) is.
 */
export interface Notice {
  kind: "done" | "error";
  message: string;
  canUndo?: boolean;
}
const props = defineProps<{ notice: Notice | null; busy: boolean; held?: boolean; sends?: boolean }>();
const emit = defineEmits<{ undo: []; close: [] }>();
const box = useTemplateRef<HTMLElement>("box");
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

const SHOWN_MS = 8000;
const isPointed = ref(false);
let going: ReturnType<typeof setTimeout> | undefined;
function goLater() {
  clearTimeout(going);
  if (props.notice?.kind !== "done") return;
  going = setTimeout(() => {
    const isHeld =
      isPointed.value ||
      props.busy ||
      props.held ||
      !!box.value?.querySelector(props.sends ? "button:focus-visible" : ":focus-visible");
    if (isHeld) goLater();
    else emit("close");
  }, SHOWN_MS);
}
watch([() => props.notice, () => props.held], goLater, { immediate: true });
onScopeDispose(() => clearTimeout(going));
function point(event: PointerEvent, isOn: boolean) {
  // a finger has no place where it stays
  if (event.pointerType === "touch") return;
  isPointed.value = isOn;
  if (!isOn) goLater();
}
const isDeaf = computed(() => props.busy || isFresh.value);
</script>

<template>
  <!-- always in the page, so that screen readers say it -->
  <div
    ref="box"
    :class="
      notice && [
        'flex min-h-12 min-w-0 items-center gap-x-1 rounded-xl p-0.5 shadow-lg',
        !notice.canUndo && 'pl-3.5',
        // why something failed takes more words: they get the whole width, the button the line below
        notice.canUndo && notice.kind === 'error' && 'flex-wrap',
        notice.kind === 'done' ? 'bg-foreground text-background' : 'border border-destructive bg-card text-destructive',
      ]
    "
    @pointerenter="point($event, true)"
    @pointerleave="point($event, false)"
    @focusout="goLater"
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
        notice && [
          'py-1.5',
          notice.canUndo && (notice.kind === 'done' ? 'pl-2 max-md:pr-2.5' : 'basis-[calc(100%-4rem)] pl-3'),
        ]
      "
    >
      <span :class="notice?.kind === 'done' && 'line-clamp-2'">{{ notice?.message }}</span>
    </p>
    <!-- phones: the words need its room beside "Rückgängig", and the message goes by itself -->
    <Button
      v-if="notice"
      variant="ghost"
      size="touch-icon"
      :class="notice.kind === 'done' && notice.canUndo && 'max-md:hidden'"
      class="shrink-0 text-inherit not-aria-disabled:hover:bg-background/15 not-aria-disabled:hover:text-inherit"
      :aria-disabled="isDeaf"
      @click="isDeaf || $emit('close')"
      ><X aria-hidden="true" /><span class="sr-only">Meldung schließen</span></Button
    >
  </div>
</template>
