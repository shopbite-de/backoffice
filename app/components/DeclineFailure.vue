<script setup lang="ts">
import { TriangleAlert } from "@lucide/vue";
import { useEventListener, useResizeObserver } from "@vueuse/core";

/**
 * Every "no" that did not work, on whatever page is open (`useDeclineReport`), until the person taps it away.
 *
 * It lies over the page and over every sheet, form and question, and takes no room from them: its height is `--report`,
 * and what is at the top of the screen starts below it. A sheet that is open takes a tap or the focus elsewhere for its
 * end, so neither gets out of here. Its buttons are deaf for a moment, for the finger that was on its way to something else.
 */
const route = useRoute();
const session = useAuthState();
const { failures, describe } = useDeclineReport();

const SETTLE_MS = 800;
const isDeaf = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
watch(
  failures,
  (now) => {
    clearTimeout(timer);
    isDeaf.value = now.length > 0;
    timer = setTimeout(() => (isDeaf.value = false), SETTLE_MS);
  },
  { immediate: true },
);
onScopeDispose(() => clearTimeout(timer));

const auth = computed(() => (session.value?.loggedIn ? session.value : null));
/** the branches it is about, unless it is the one that is shown */
const elsewhere = computed(() => {
  const ids = failures.value.map((f) => f.branch).filter((id) => id !== auth.value?.channelId);
  return (auth.value?.channels ?? []).filter((c) => ids.includes(c.id)).map((c) => `„${c.name}“`);
});
const title = computed(() => {
  const who = failures.value.length === 1 ? "Eine Tischanfrage wurde" : `${failures.value.length} Tischanfragen wurden`;
  const isSure = failures.value.every((f) => f.kind === "refused");
  const where = elsewhere.value.length ? ` (${elsewhere.value.join(", ")})` : "";
  return `${who} ${isSure ? "nicht" : "vielleicht nicht"} abgelehnt${where}`;
});
const details = computed(() => failures.value.map((f) => describe.value?.(f.id)).filter((d) => !!d));

const box = useTemplateRef<HTMLElement>("box");
function measure() {
  const { style } = document.documentElement;
  const height = failures.value.length ? box.value?.offsetHeight : 0;
  if (height) style.setProperty("--report", `${height}px`);
  else style.removeProperty("--report");
}
useResizeObserver(box, measure);
watch(failures, measure, { flush: "post", immediate: true });
onBeforeUnmount(() => document.documentElement.style.removeProperty("--report"));
for (const name of ["pointerdown", "focusin"] as const) useEventListener(box, name, (event) => event.stopPropagation());

function close() {
  if (isDeaf.value) return;
  // with the keyboard: the button goes away
  if (box.value?.contains(document.activeElement)) document.getElementById("inhalt")?.focus({ preventScroll: true });
  failures.value = [];
}
</script>

<template>
  <Teleport to="body">
    <!-- always there, so that screen readers say it, also while a sheet is open -->
    <div
      ref="box"
      aria-live="assertive"
      data-report
      class="fixed inset-x-0 top-[var(--seen-top,0px)] z-[70]"
      :class="[
        failures.length ? 'pointer-events-auto p-1 pt-[calc(env(safe-area-inset-top)+0.25rem)]' : 'pointer-events-none',
        auth && 'md:left-[5.5rem] xl:left-[16rem]',
      ]"
      @mousedown.prevent
    >
      <div
        v-if="failures.length"
        class="mx-auto flex max-w-3xl flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-warning-border bg-warning p-2.5 text-base leading-snug text-warning-foreground shadow-lg"
      >
        <div class="flex min-w-0 flex-[1_1_18rem] items-start gap-2">
          <TriangleAlert class="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <div class="min-w-0 wrap-anywhere">
            <p class="font-semibold">{{ title }}</p>
            <p v-for="(detail, i) in details" :key="i">
              <bdi>{{ detail }}</bdi>
            </p>
            <p>Bitte bei den Anfragen nachsehen.</p>
          </div>
        </div>
        <div class="flex flex-auto flex-wrap justify-end gap-2">
          <Button
            v-if="auth && !elsewhere.length && route.path !== '/reservierungen'"
            size="touch-sm"
            :aria-disabled="isDeaf"
            as-child
            ><NuxtLink to="/reservierungen" @click="close">Zu den Reservierungen</NuxtLink></Button
          >
          <Button
            variant="outline"
            size="touch-sm"
            class="bg-card text-foreground"
            :aria-disabled="isDeaf"
            @click="close"
            >Verstanden</Button
          >
        </div>
      </div>
    </div>
  </Teleport>
</template>
