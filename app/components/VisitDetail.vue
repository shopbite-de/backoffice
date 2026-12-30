<script setup lang="ts">
import { Check, LogIn, LogOut, Phone, StickyNote, TriangleAlert, Undo2 } from "@lucide/vue";
import type { Reservation, ReservationStep } from "#shared/types/backoffice";
import type { FailedStep } from "~/composables/useReservationDay";
import type { SaveState } from "~/composables/useSaveState";

/** One reservation with everything that is known, and every step that is possible now. */
const props = defineProps<{
  reservation: Reservation;
  blocked: boolean;
  /** what went wrong with the last step */
  note: SaveState | null;
  sending: ReservationStep | null;
  /** only its button says so and stands out, the others keep their words */
  failed?: FailedStep;
  /** a "no" that was tapped and is not sent yet (`useDecline`) */
  declining?: boolean;
  /** the same of the guests who still sit at the table */
  blocker: { blocked: boolean; note: SaveState | null; sending: ReservationStep | null };
}>();

const day = computed(() => {
  const { request } = props.reservation;
  // it is opened from the list of requests as well, whatever day the page shows
  return request && (asks.value || request.day !== "Heute") ? request.day : null;
});
/** a request that waits, and what became of one: the guest reads it only in the shop */
const asks = computed(() => awaitsAnswer(props.reservation));
const online = computed(() => {
  const { request, phase } = props.reservation;
  if (!request) return "";
  if (props.declining) return "Die Absage wird erst gesendet, wenn Sie das hier schließen.";
  if (asks.value) return "Ihre Antwort steht auf der Seite des Gastes im Shop. Eine Mail bekommt er nicht.";
  return phase === "expected" && request.answer ? `Im Shop angefragt. ${answerOf(request)}.` : "Im Shop angefragt.";
});
const emit = defineEmits<{ close: []; step: [step: ReservationStep]; undo: []; free: [id: string] }>();
const frame = useTemplateRef<{ focus: () => void }>("frame");
const name = useTemplateRef<HTMLElement>("name");
defineExpose({ focus: () => name.value?.focus({ preventScroll: true }), isTyped: () => false });

const LARGE: ReservationStep[] = ["confirm", "seat", "free", "restore", "resume"];
/** the likely one, as in the lists; who is late past the end has two that are as likely */
const main = computed(() => (props.declining ? undefined : props.reservation.steps.find((s) => LARGE.includes(s))));
/** a "no" that did not work is as large and comes first: it is what is left to do, and stays in view on a small phone */
const retry = computed(() => (props.failed?.step === "decline" && !props.declining ? "decline" : undefined));
const others = computed(() =>
  props.declining ? [] : props.reservation.steps.filter((s) => s !== main.value && s !== retry.value),
);
const tap = (step: ReservationStep) => props.blocked || emit("step", step);
const AGAIN: Partial<Record<ReservationStep, string>> = {
  confirm: "Noch einmal zusagen",
  decline: "Noch einmal ablehnen",
};
function wordsOf(step: ReservationStep) {
  if (props.sending === step) return "Speichert…";
  const again = props.failed?.step === step && AGAIN[step];
  if (!again) return stepLabel(step, props.reservation.phase);
  return props.failed!.kind === "unsure" ? "Wird geprüft…" : again;
}
const said = computed(() => {
  const { said, dayLabel, fromYesterday } = props.reservation;
  if (props.declining) return "Wird abgelehnt";
  return `${fromYesterday ? "Von gestern. " : ""}${said || dayLabel}`;
});
const rooms = computed(() => [...new Set(props.reservation.tables.map((t) => t.room))].join(", "));
</script>

<template>
  <PanelFrame ref="frame" @close="emit('close')">
    <template #title>
      <p class="inline-block rounded-lg border px-2.5 py-1 text-base font-semibold" :class="LOOKS[lookOf(reservation)]">
        {{ said }}
      </p>
    </template>
    <div class="@container">
      <div class="grid gap-3.5 @xl:grid-cols-2 @xl:grid-rows-[auto_auto_auto_1fr] @xl:gap-x-5 @xl:gap-y-2.5">
        <div class="space-y-3.5 @xl:contents @xl:space-y-0 @xl:*:col-start-1">
          <h2
            id="feld-titel"
            ref="name"
            tabindex="-1"
            class="text-2xl leading-tight font-semibold wrap-anywhere outline-none @xl:order-first"
          >
            <bdi>{{ guestName(reservation) }}</bdi>
          </h2>
          <dl class="flex border-y py-2.5 [&>div]:flex-1 [&>div+div]:border-l [&>div+div]:pl-3">
            <div>
              <dt class="sr-only">Zeit</dt>
              <dd class="text-xl leading-tight font-semibold">{{ reservation.time }}</dd>
              <dd class="text-sm text-muted-foreground">
                <template v-if="day">{{ day }}, </template>bis {{ reservation.until
                }}<template v-if="reservation.timeNote">, {{ reservation.timeNote }}</template>
              </dd>
            </div>
            <div>
              <dt class="sr-only">Personen</dt>
              <dd class="text-xl leading-tight font-semibold tabular-nums">{{ reservation.people }}</dd>
              <dd class="text-sm text-muted-foreground">{{ reservation.people === 1 ? "Person" : "Personen" }}</dd>
            </div>
            <div class="min-w-0">
              <dt class="sr-only">Tisch</dt>
              <dd class="text-xl leading-tight font-semibold wrap-anywhere">
                {{ tablesLabel(reservation.tables) }}
              </dd>
              <dd class="text-sm text-muted-foreground wrap-anywhere">{{ rooms }}</dd>
            </div>
          </dl>
          <p v-if="reservation.note" class="flex items-start gap-2 text-base wrap-anywhere">
            <StickyNote class="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" /><bdi>{{
              reservation.note
            }}</bdi>
          </p>
          <p v-if="sameNumberLabel(reservation)" class="text-base font-semibold">{{ sameNumberLabel(reservation) }}</p>
          <p v-if="online" class="text-sm text-muted-foreground">{{ online }}</p>
        </div>
        <!-- what comes and goes stands where it moves no button: above them in a sheet, which grows upwards, below them in the column, and beside them right after the name where the column is low (upright tablets) -->
        <!-- a "no" failed before this was opened: its message is above them at once, where it is seen without scrolling -->
        <div
          class="space-y-2 empty:hidden @xl:order-none @xl:row-start-2 @xl:col-start-1"
          :class="!retry && 'md:order-last'"
        >
          <div
            v-if="reservation.blockedBy"
            class="space-y-2 rounded-xl border border-warning-border bg-warning p-3 text-warning-foreground @xl:space-y-1.5 @xl:p-2.5"
          >
            <p class="flex items-start gap-2 text-base font-semibold">
              <TriangleAlert class="mt-0.5 size-5 shrink-0" aria-hidden="true" />{{ reservation.blockedBy.said }}
            </p>
            <Button
              variant="outline"
              size="touch-sm"
              class="w-full bg-card text-foreground"
              :aria-disabled="blocker.blocked"
              @click="blocker.blocked || emit('free', reservation.blockedBy.id)"
              ><LogOut aria-hidden="true" />{{ blocker.sending ? "Speichert…" : "Die sind schon weg" }}</Button
            >
            <p v-if="blocker.note" role="alert" class="text-base font-semibold">{{ blocker.note.message }}</p>
          </div>
          <p v-if="note"><SaveStatus :state="note" /></p>
        </div>
        <div class="flex flex-wrap content-start gap-2 @xl:col-start-2 @xl:row-span-4 @xl:row-start-1">
          <Button v-if="declining" variant="outline" size="touch" class="h-13 w-full text-lg" @click="emit('undo')"
            ><Undo2 aria-hidden="true" />Rückgängig</Button
          >
          <Button
            v-if="retry && reservation.steps.includes(retry)"
            variant="outline"
            size="touch"
            class="h-13 w-full border-destructive text-lg text-destructive"
            :aria-disabled="blocked"
            @click="tap(retry)"
            >{{ wordsOf(retry) }}</Button
          >
          <Button
            v-if="main"
            :variant="main === 'confirm' || main === 'seat' || main === 'free' ? 'go' : 'outline'"
            size="touch"
            class="h-13 w-full text-lg"
            :aria-disabled="blocked"
            @click="tap(main)"
            ><Check v-if="main === 'confirm'" aria-hidden="true" /><LogIn
              v-else-if="main === 'seat'"
              aria-hidden="true"
            /><LogOut v-else-if="main === 'free'" aria-hidden="true" />{{ wordsOf(main) }}</Button
          >
          <Button
            v-if="reservation.phone"
            variant="outline"
            size="touch"
            class="h-auto min-h-12 w-full max-w-full shrink px-3 py-1.5 whitespace-normal @xl:w-auto @xl:flex-auto"
            as-child
          >
            <a :href="telHref(reservation.phone)"
              ><Phone aria-hidden="true" /><span class="sr-only">Anrufen: </span
              ><span class="min-w-0 wrap-anywhere">{{ reservation.phone }}</span></a
            >
          </Button>
          <Button
            v-for="step in others"
            :key="step"
            variant="outline"
            size="touch"
            class="flex-auto px-3 font-medium"
            :class="{ 'text-destructive': step === 'cancel' || step === 'decline' }"
            :aria-disabled="blocked"
            @click="tap(step)"
            >{{ wordsOf(step) }}</Button
          >
        </div>
      </div>
    </div>
  </PanelFrame>
</template>
