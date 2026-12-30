<script setup lang="ts">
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
const emit = defineEmits<{ close: [] }>();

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
/** The question it may open would close at the same key, once that comes to the document. */
function onEscape(event: KeyboardEvent) {
  if (!props.open) return;
  event.stopPropagation();
  emit("close");
}
const onOpen = () => refocus() || props.focus();
</script>

<template>
  <Teleport :to="host"><slot v-if="open" /></Teleport>
  <aside
    v-if="isWide"
    class="flex min-h-0 flex-col overflow-hidden rounded-2xl border bg-card"
    :class="isForm && 'absolute inset-y-0 right-0 w-96'"
    :aria-label="open ? title : 'Gäste'"
    @keydown.esc="onEscape"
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
          ? 'inset-auto top-[var(--seen-top,0px)] left-0 h-[var(--seen,100dvh)]! w-full border-0'
          : 'max-h-[92dvh] rounded-t-2xl pb-[env(safe-area-inset-bottom)] ' + (isForm ? 'min-h-[62dvh]' : '')
      "
      @open-auto-focus.prevent="onOpen"
      @close-auto-focus.prevent
    >
      <SheetTitle class="sr-only">{{ title }}</SheetTitle>
      <div :ref="adopt" class="contents" />
    </SheetContent>
  </Sheet>
</template>
