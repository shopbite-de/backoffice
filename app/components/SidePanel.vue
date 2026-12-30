<script setup lang="ts">
/**
 * What is open beside the plan. From 768 px it is a column of the page (upright tablets: below the plan), a form of the whole
 * height, so that it needs no scrolling; it shows the guests of the day while nothing is open. On phones a sheet, a form the whole screen.
 */
defineProps<{ open: boolean; title: string; isForm: boolean; isFull: boolean; isWide: boolean; focus: () => void }>();
defineEmits<{ close: [] }>();
</script>

<template>
  <aside
    v-if="isWide"
    class="flex min-h-0 flex-col overflow-hidden rounded-2xl border bg-card"
    :class="isForm && 'absolute inset-y-0 right-0 w-96'"
    :aria-label="open ? title : 'Gäste'"
    @keydown.esc="open && $emit('close')"
  >
    <slot v-if="open" />
    <slot v-else name="rest" />
  </aside>
  <Sheet v-else :open="open" @update:open="$event || $emit('close')">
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
      @open-auto-focus.prevent="focus()"
      @close-auto-focus.prevent
    >
      <SheetTitle class="sr-only">{{ title }}</SheetTitle>
      <slot />
    </SheetContent>
  </Sheet>
</template>
