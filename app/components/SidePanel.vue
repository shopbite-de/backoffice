<script setup lang="ts">
import { useEventListener } from "@vueuse/core";

/**
 * What is open beside the plan. From 768 px it is a column of the page (upright tablets: below the plan), a form of the whole
 * height, so that it needs no scrolling; it shows the guests of the day while nothing is open. On phones a sheet, a form the whole screen.
 *
 * A device is turned in the middle of an entry, and then one becomes the other. What is open is therefore rendered once,
 * into `host`, an element that moves from the column to the sheet and back: whatever is in it stays, typed or sent.
 */
const props = defineProps<{
  open: boolean;
  title: string;
  isForm: boolean;
  isFull: boolean;
  isWide: boolean;
  focus: () => void;
}>();
const emit = defineEmits<{
  close: [];
  /** the sheet has come to the page: it is over whatever was there, also over a question that is open */
  sheet: [];
}>();

const host = document.createElement("div");
host.className = "contents";
/** the field that had the focus when the device was turned */
let kept: HTMLElement | null = null;
watch(
  () => props.isWide,
  () => (kept = host.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null),
  { flush: "sync" },
);
const adopt = (place: unknown) => {
  if (!(place instanceof HTMLElement) || host.parentElement === place) return;
  place.append(host);
  // the sheet puts the focus where it is told (`onOpen`), and takes it along a moment after it has gone
  if (props.isWide) setTimeout(refocus, 20);
};
function refocus() {
  const field = kept;
  kept = null;
  field?.focus();
  return !!field;
}
/**
 * Escape closes the column wherever the focus is, also on the plan beside it; a sheet and a question have their own.
 * The question it may open would close at the same key, once that comes to the window.
 */
useEventListener(document, "keydown", (event) => {
  if (event.key !== "Escape" || !props.isWide || !props.open) return;
  if (document.querySelector("[role=dialog], [role=alertdialog]")) return;
  event.stopPropagation();
  emit("close");
});
function onOpen() {
  if (!refocus()) props.focus();
  emit("sheet");
}
</script>

<template>
  <Teleport :to="host"><slot v-if="open" /></Teleport>
  <aside
    v-if="isWide"
    class="flex min-h-0 flex-col overflow-hidden rounded-2xl border bg-card"
    :class="isForm && 'absolute inset-y-0 right-0 w-96'"
    :aria-label="open ? title : 'Gäste'"
  >
    <div v-if="open" :ref="adopt" class="contents" />
    <slot v-else name="rest" />
  </aside>
  <Sheet v-else :open="open" @update:open="$event || emit('close')">
    <SheetContent
      side="bottom"
      :show-close-button="false"
      :aria-describedby="undefined"
      class="gap-0 text-base motion-reduce:animate-none"
      :class="
        isFull
          ? 'inset-auto top-[calc(var(--seen-top,0px)+var(--report,0px))] left-0 h-[calc(var(--seen,100dvh)-var(--report,0px))]! w-full border-0'
          : 'max-h-[min(92dvh,calc(100dvh-var(--report,0px)))] rounded-t-2xl pb-[env(safe-area-inset-bottom)] ' +
            (isForm ? 'min-h-[62dvh]' : '')
      "
      @open-auto-focus.prevent="onOpen"
      @close-auto-focus.prevent
    >
      <SheetTitle class="sr-only">{{ title }}</SheetTitle>
      <div :ref="adopt" class="contents" />
    </SheetContent>
  </Sheet>
</template>
