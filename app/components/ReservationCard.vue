<script setup lang="ts">
import { Armchair, ChevronDown, Phone, StickyNote, Users } from "@lucide/vue";
import type { Reservation, ReservationStep } from "#shared/types/backoffice";
import type { SaveState } from "~/composables/useSaveState";

/** A reservation somebody still has to do something with. */
const props = defineProps<{ reservation: Reservation; blocked: boolean; note: SaveState | null }>();
const emit = defineEmits<{ step: [step: ReservationStep] }>();

const more = ref(false);
/** "Tisch ist frei" cannot be taken back, so it is asked about here */
const asking = ref(false);
const question = useTemplateRef<HTMLElement>("question");
const answers = useTemplateRef<HTMLElement>("answers");
const buttons = useTemplateRef<HTMLElement>("buttons");
const said = useTemplateRef<HTMLElement>("said");
const main = computed(() => mainSteps(props.reservation));
const others = computed(() => moreSteps(props.reservation));
// what is behind "Mehr", and a question, belong to the state they were opened in
watch([() => props.reservation.phase, () => props.reservation.revision], () => {
  more.value = false;
  asking.value = false;
});
async function tap(step: ReservationStep) {
  if (props.blocked) return;
  if (step !== "free") return emit("step", step);
  asking.value = true;
  await nextTick();
  question.value?.focus({ preventScroll: true });
  // on a phone they may be behind the navigation
  answers.value?.scrollIntoView?.({ block: "nearest" });
}
async function leaveAsking() {
  asking.value = false;
  await nextTick();
  buttons.value?.querySelector("button")?.focus({ preventScroll: true });
}
function confirm() {
  if (props.blocked) return;
  asking.value = false;
  emit("step", "free");
}
defineExpose({ focus: () => said.value?.focus({ preventScroll: true }) });

const isLate = computed(() => ["late", "missed", "over"].includes(props.reservation.phase));
const isHere = computed(() => ["seated", "over"].includes(props.reservation.phase));
</script>

<template>
  <Card
    class="gap-0 py-0"
    :class="{ 'ring-warning-border': isLate, 'ring-success/50': reservation.phase === 'seated' }"
  >
    <!-- the state first, in words and colour; it takes the focus after a step, so a second Enter does nothing -->
    <p
      v-if="reservation.said || reservation.fromYesterday"
      ref="said"
      tabindex="-1"
      class="rounded-t-lg px-4 py-1.5 font-medium"
      :class="
        isLate
          ? 'bg-warning text-warning-foreground'
          : isHere
            ? 'bg-success/5 text-success'
            : 'bg-muted text-foreground'
      "
    >
      <template v-if="reservation.fromYesterday">Von gestern. </template>{{ reservation.said }}
    </p>
    <CardContent class="space-y-3 px-4 py-3">
      <div class="flex items-start gap-4">
        <p class="text-2xl leading-tight font-semibold tabular-nums">
          {{ reservation.time
          }}<span v-if="reservation.timeNote" class="block max-w-28 text-sm font-normal text-muted-foreground">{{
            reservation.timeNote
          }}</span>
        </p>
        <div class="min-w-0 flex-1">
          <h3 class="text-lg leading-tight font-semibold wrap-anywhere">{{ reservation.name }}</h3>
          <p class="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-base">
            <span class="inline-flex items-center gap-1.5 whitespace-nowrap"
              ><Users class="size-4 text-muted-foreground" aria-hidden="true" />{{
                personsLabel(reservation.people)
              }}</span
            >
            <span class="inline-flex items-center gap-1.5 font-medium"
              ><Armchair class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />{{
                tablesLabel(reservation.tables)
              }}</span
            >
          </p>
        </div>
      </div>
      <div v-if="reservation.phone || reservation.note" class="space-y-1">
        <p v-if="reservation.phone">
          <a
            :href="telHref(reservation.phone)"
            class="inline-flex min-h-8 items-center gap-1.5 text-base underline decoration-border underline-offset-4 hover:decoration-foreground pointer-coarse:min-h-11"
            ><Phone class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />{{ reservation.phone
            }}<span class="sr-only"> anrufen, {{ reservation.name }}</span></a
          >
        </p>
        <p v-if="reservation.note" class="flex items-start gap-1.5 text-base wrap-anywhere">
          <StickyNote class="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />{{ reservation.note }}
        </p>
      </div>

      <!-- the answer that counts is where "Mehr" was, right of the button that was tapped: a second tap never hits it,
           also when the page has scrolled to show both -->
      <div
        v-if="asking"
        role="group"
        :aria-labelledby="`frage-${reservation.id}`"
        class="space-y-2"
        @keydown.esc="leaveAsking"
      >
        <p :id="`frage-${reservation.id}`" ref="question" tabindex="-1" class="text-base font-medium">
          Sind alle gegangen? Das lässt sich nicht zurücknehmen.
        </p>
        <div ref="answers" class="flex scroll-mb-[calc(var(--nav-bottom)+0.75rem)] gap-2">
          <Button size="lg" variant="outline" class="flex-1" @click="leaveAsking">Nein, noch da</Button>
          <Button size="lg" class="px-3" :aria-disabled="blocked" @click="confirm"
            >Ja, frei<span class="sr-only">, {{ tablesLabel(reservation.tables) }}</span></Button
          >
        </div>
      </div>
      <div v-else-if="reservation.steps.length" ref="buttons" class="flex flex-wrap gap-2">
        <Button
          v-for="(step, i) in main"
          :key="step"
          size="lg"
          class="min-w-32 flex-1"
          :variant="i || step === 'change' ? 'outline' : 'default'"
          :aria-disabled="blocked"
          @click="tap(step)"
        >
          {{ stepLabel(step, reservation.phase) }}<span class="sr-only">, {{ reservation.name }}</span>
        </Button>
        <Button
          v-if="others.length"
          size="lg"
          variant="outline"
          :aria-expanded="more"
          :aria-controls="`mehr-${reservation.id}`"
          @click="more = !more"
        >
          Mehr<span class="sr-only"> für {{ reservation.name }}</span>
          <ChevronDown class="transition-transform" :class="{ 'rotate-180': more }" aria-hidden="true" />
        </Button>
        <div v-show="more" :id="`mehr-${reservation.id}`" class="flex basis-full flex-wrap gap-2">
          <Button
            v-for="step in others"
            :key="step"
            size="lg"
            class="min-w-32 flex-1"
            :variant="step === 'cancel' ? 'destructive' : 'outline'"
            :aria-disabled="blocked"
            @click="tap(step)"
          >
            {{ stepLabel(step, reservation.phase) }}<span class="sr-only">, {{ reservation.name }}</span>
          </Button>
        </div>
      </div>
      <SaveStatus :state="note" />
    </CardContent>
  </Card>
</template>
