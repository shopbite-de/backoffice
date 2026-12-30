<script setup lang="ts">
import { Check, MessageSquareText, Phone } from "@lucide/vue";
import type { Reservation, ReservationStep } from "#shared/types/backoffice";
import type { FailedStep } from "~/composables/useReservationDay";

/**
 * A request of a guest: three lines, more for long names and when others have the same number, and the two answers. A tap on the lines opens it, to choose another table or time.
 *
 * | it                                    | below the lines                                                         |
 * | ------------------------------------- | ----------------------------------------------------------------------- |
 * | waits for an answer                   | "Ablehnen" and "Zusagen", apart and unlike; filled for the most urgent  |
 * | was declined a moment ago             | "Wird abgelehnt", and the telephone number                              |
 * | was answered, or the guest cancelled  | what became of it, and the telephone number                             |
 * | a "no" or a yes did not work          | the button of that step says "Noch einmal …", only that one             |
 *
 * It is as high in every state, so that nothing below it moves. A long table name, a note and a long telephone number
 * take a line of their own, which depends on nothing that an answer or the clock changes: the time to answer has the
 * same width whatever it says, also when it is gone. A request that was changed moves the others (`hasMoved`).
 */
const props = defineProps<{
  reservation: Reservation;
  blocked: boolean;
  sending?: ReservationStep | null;
  failed?: FailedStep;
  /** tapped, but not sent yet (`useDecline`) */
  declining?: boolean;
  /** the most urgent one: the only filled button of the list */
  first?: boolean;
}>();
const emit = defineEmits<{ open: []; step: [step: "confirm" | "decline"] }>();
const request = computed(() => props.reservation.request);
const waits = computed(() => awaitsAnswer(props.reservation) && !props.declining);
/** what went wrong stands at the button that was tapped, the other one keeps its word */
function wordsOf(step: "confirm" | "decline") {
  if (props.sending === step) return "Speichert…";
  if (props.failed?.step !== step) return step === "confirm" ? "Zusagen" : "Ablehnen";
  if (props.failed.kind === "unsure") return "Wird geprüft…";
  return step === "confirm" ? "Noch einmal zusagen" : "Noch einmal ablehnen";
}
const tap = (step: "confirm" | "decline") => props.blocked || emit("step", step);
const outcome = computed(() =>
  props.declining ? "Wird abgelehnt" : (request.value?.answer ?? props.reservation.said),
);
</script>

<template>
  <li
    :data-reservation="reservation.id"
    class="rounded-xl border border-booked-line"
    :class="waits ? 'border-dashed bg-card' : 'border-border bg-muted/50'"
  >
    <button
      type="button"
      class="grid w-full cursor-pointer grid-cols-[3.625rem_minmax(0,1fr)] gap-x-2 rounded-xl px-2.5 pt-1 text-left text-[0.9375rem] leading-[1.1875rem]"
      :data-open="reservation.id"
      @click="emit('open')"
    >
      <span class="text-[1.0625rem] leading-5.5 font-semibold">{{ reservation.time }}</span>
      <span class="truncate text-[1.0625rem] leading-5.5 font-semibold"
        ><bdi>{{ guestName(reservation) }}</bdi></span
      >
      <span class="whitespace-nowrap" :class="request?.day === 'Heute' ? 'text-muted-foreground' : 'font-medium'">{{
        request?.day
      }}</span>
      <!-- never cut the table; the note takes what is left beside it, or the next line -->
      <span class="flex min-w-0 flex-wrap gap-x-2 text-muted-foreground">
        <span class="max-w-full wrap-anywhere" data-table
          >{{ reservation.people }} Pers. · {{ tablesLabel(reservation.tables) }}</span
        >
        <span v-if="reservation.note" class="flex min-w-0 flex-[1_1_7rem] items-center gap-1" data-note
          ><MessageSquareText class="size-4 shrink-0" aria-hidden="true" /><span class="sr-only">Notiz: </span
          ><span class="truncate"
            ><bdi>{{ reservation.note }}</bdi></span
          ></span
        >
      </span>
      <span class="col-span-2 flex flex-wrap gap-x-2 text-[0.8125rem] leading-[1.1875rem]">
        <span
          class="h-[1.1875rem] min-w-[10.25rem] whitespace-nowrap"
          data-hold
          :class="request?.isUrgent ? 'font-semibold text-late-foreground' : 'text-muted-foreground'"
          >{{ waits ? request?.hold : "" }}</span
        >
        <span class="ml-auto max-w-full wrap-anywhere text-muted-foreground" data-phone
          ><bdi>{{ reservation.phone }}</bdi></span
        >
      </span>
      <span v-if="request?.sameNumber" class="col-span-2 truncate text-[0.8125rem] leading-[1.1875rem] font-medium"
        ><span aria-hidden="true">{{ request.sameNumber }} weitere mit dieser Nummer</span
        ><span class="sr-only">{{ sameNumberLabel(reservation) }}</span></span
      >
    </button>
    <div v-if="waits" class="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 px-2 pt-1 pb-1.5">
      <Button
        variant="outline"
        size="touch-sm"
        class="px-0.5 text-destructive"
        :class="wordsOf('decline').length > 10 ? 'text-[0.8125rem] leading-tight whitespace-normal' : 'text-base'"
        :aria-disabled="blocked"
        @click="tap('decline')"
        >{{ wordsOf("decline") }}<span class="sr-only">, {{ guestName(reservation) }}</span></Button
      >
      <Button
        :variant="first ? 'go' : 'outline'"
        size="touch-sm"
        class="px-1.5"
        :class="[
          !first && 'border-seated-line bg-seated text-seated-foreground',
          wordsOf('confirm').length > 10 ? 'text-[0.8125rem] leading-tight whitespace-normal' : 'text-base',
        ]"
        :aria-disabled="blocked"
        @click="tap('confirm')"
        ><Check v-if="failed?.step !== 'confirm'" aria-hidden="true" />{{ wordsOf("confirm")
        }}<span class="sr-only">, {{ guestName(reservation) }}</span></Button
      >
    </div>
    <div v-else class="flex h-13.5 items-center justify-between gap-2 px-2.5 pb-1">
      <p class="flex min-w-0 flex-col text-[0.9375rem] leading-[1.1875rem]">
        <span class="line-clamp-2 font-semibold">{{ outcome }}</span>
        <span v-if="!declining && request?.by" class="truncate text-muted-foreground">{{ request.by }}</span>
      </p>
      <Button v-if="reservation.phone" variant="outline" size="touch-sm" class="shrink-0 bg-card" as-child>
        <a :href="telHref(reservation.phone)"
          ><Phone aria-hidden="true" />Anrufen<span class="sr-only">, {{ guestName(reservation) }}</span></a
        >
      </Button>
    </div>
  </li>
</template>
