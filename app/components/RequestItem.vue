<script setup lang="ts">
import { Check, MessageSquareText, Phone } from "@lucide/vue";
import type { Reservation, ReservationStep } from "#shared/types/backoffice";
import type { FailedStep } from "~/composables/useReservationDay";

/**
 * A request of a guest: three lines and the two answers. A tap on the lines opens it, to choose another table or time.
 *
 * | it                                    | below the lines                                                         |
 * | ------------------------------------- | ----------------------------------------------------------------------- |
 * | waits for an answer                   | "Ablehnen" and "Zusagen", apart and unlike; filled for the most urgent  |
 * | was declined a moment ago             | "Wird abgelehnt", and the telephone number                              |
 * | was answered, or the guest cancelled  | what became of it, and the telephone number                             |
 *
 * It is as high in every state, so that nothing below it moves.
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
      <span class="flex flex-col">
        <span class="text-[1.0625rem] leading-5.5 font-semibold">{{ reservation.time }}</span>
        <span class="whitespace-nowrap" :class="request?.day === 'Heute' ? 'text-muted-foreground' : 'font-medium'">{{
          request?.day
        }}</span>
      </span>
      <span class="flex flex-col">
        <span class="truncate text-[1.0625rem] leading-5.5 font-semibold">{{ guestName(reservation) }}</span>
        <span class="flex justify-between gap-2 text-muted-foreground">
          <span class="truncate">{{ reservation.people }} Pers. · {{ tablesLabel(reservation.tables) }}</span>
          <span
            v-if="waits && request?.hold"
            class="shrink-0"
            :class="request.isUrgent && 'font-semibold text-late-foreground'"
            ><span class="sr-only">, Tisch gehalten: </span>{{ request.hold }}</span
          >
        </span>
        <span class="flex h-[1.1875rem] min-w-0 gap-1.5 text-muted-foreground">
          <span class="shrink-0">{{ reservation.phone }}</span>
          <span v-if="waits && request?.sameNumber" class="shrink-0 font-semibold text-foreground"
            ><span aria-hidden="true"
              >+{{ request.sameNumber }} {{ request.sameNumber === 1 ? "Anfrage" : "Anfragen" }}</span
            ><span class="sr-only">, {{ sameNumberLabel(reservation) }}</span></span
          >
          <span v-if="reservation.note" class="flex min-w-0 items-center gap-1"
            ><MessageSquareText class="size-4 shrink-0" aria-hidden="true" /><span class="sr-only">Notiz: </span
            ><span class="truncate">{{ reservation.note }}</span></span
          >
        </span>
      </span>
    </button>
    <div v-if="waits" class="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 px-2 pt-1 pb-1.5">
      <Button
        variant="outline"
        size="touch-sm"
        class="text-base text-destructive"
        :aria-disabled="blocked"
        @click="tap('decline')"
        >{{ sending === "decline" ? "Speichert…" : "Ablehnen"
        }}<span class="sr-only">, {{ guestName(reservation) }}</span></Button
      >
      <Button
        :variant="first ? 'go' : 'outline'"
        size="touch-sm"
        class="text-base"
        :class="[!first && 'border-seated-line bg-seated text-success', failed && 'px-1']"
        :aria-disabled="blocked"
        @click="tap('confirm')"
        ><Check v-if="!failed" aria-hidden="true" />{{
          sending === "confirm"
            ? "Speichert…"
            : failed === "unsure"
              ? "Wird nachgesehen…"
              : failed
                ? "Noch einmal zusagen"
                : "Zusagen"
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
