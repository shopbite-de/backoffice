<script setup lang="ts">
import { CircleAlert, LogIn, LogOut, MessageSquareText } from "@lucide/vue";
import type { PlanMinute, Reservation, ReservationStep } from "#shared/types/backoffice";
import type { FailedStep } from "~/composables/useReservationDay";

/**
 * A reservation in a list; a tap on it opens it. The lines are the same everywhere: name, how many and where, how it
 * stands, what is in the way, the note. The button beside them is the step that is likely now:
 *
 * | phase                              | button                                                  |
 * | ---------------------------------- | ------------------------------------------------------- |
 * | due, late                          | "Sind da"; filled for the first one (`first`)           |
 * | begins within a quarter of an hour | "Sind da"                                               |
 * | at the table                       | "Sind weg", when `quick`                                |
 * | longer than planned                | "Sind weg"                                              |
 * | missed                             | none, it is opened to say what was                      |
 *
 * Nothing is added while a step is saved or when it was refused, so the next one keeps its place under the finger: the
 * button says that it saves, the line of the state that it was not saved (the message of the page says why).
 */
const props = defineProps<{
  reservation: Reservation;
  blocked: boolean;
  /** the step that is on its way */
  sending?: ReservationStep | null;
  /** the last step may not be stored */
  failed?: FailedStep;
  /** phones: there is no plan beside it, so the frequent steps are one tap away */
  quick?: boolean;
  /** the one that comes next: the only filled button of the list */
  first?: boolean;
  now?: PlanMinute | null;
}>();
const emit = defineEmits<{ open: []; step: [step: ReservationStep] }>();
const look = computed(() => lookOf(props.reservation));
const EDGE = {
  asked: "border-dashed border-booked-line bg-card",
  booked: "border-l-booked-line bg-card",
  seated: "border-l-seated-line bg-card",
  late: "border-l-late-line bg-late/60",
  past: "border-l-border bg-card",
};
const SOON = 15;
const isSoon = computed(() => {
  const { phase, from } = props.reservation;
  return phase === "expected" && typeof props.now === "number" && from - props.now <= SOON;
});
const button = computed(() => {
  const { phase, steps } = props.reservation;
  const step = steps[0];
  if (step === "seat" && (phase === "due" || phase === "late" || isSoon.value)) return step;
  if (step === "free" && (props.quick || phase === "over")) return step;
  return null;
});
/** the time says it already for those who come later */
const state = computed(() => {
  const { phase, said, until, fromYesterday, request } = props.reservation;
  if (request?.isNews) return request.answer!;
  const now = phase === "seated" ? `bis ${until}` : phase === "expected" && !isSoon.value ? "" : said;
  return `${fromYesterday ? "Von gestern. " : ""}${now}`;
});
const isDone = computed(() => isFinished(props.reservation));
/** the guest has cancelled in the shop: it stands where the guests would come, until then */
const isNews = computed(() => !!props.reservation.request?.isNews);
</script>

<template>
  <li :data-reservation="reservation.id" class="relative rounded-xl border border-l-[5px]" :class="EDGE[look]">
    <button
      type="button"
      class="grid min-h-13 w-full cursor-pointer grid-cols-[2.875rem_minmax(0,1fr)] content-center gap-x-2 rounded-xl py-1 pr-2 @min-[20.5rem]:py-1.5 pl-2 text-left text-[0.9375rem] leading-5"
      :data-open="reservation.id"
      @click="emit('open')"
    >
      <span class="text-[1.0625rem] leading-5.5" :class="isDone ? 'text-muted-foreground' : 'font-semibold'">{{
        reservation.time
      }}</span>
      <!-- beside the button; what is in the way and the note have the whole width -->
      <span class="flex flex-col" :class="button && 'pr-[5.375rem] @min-[20.5rem]:pr-29'">
        <span
          class="text-[1.0625rem] leading-5.5 wrap-anywhere"
          :class="[isDone ? 'text-muted-foreground' : 'font-semibold', isNews && 'line-through']"
          ><bdi>{{ guestName(reservation) }}</bdi></span
        >
        <span class="text-muted-foreground"
          >{{ reservation.people }} Pers. · {{ tablesLabel(reservation.tables)
          }}<template v-if="reservation.timeNote"> · {{ reservation.timeNote }}</template></span
        >
        <span
          v-if="state"
          :class="
            look === 'late'
              ? 'font-semibold text-late-foreground'
              : isNews
                ? 'font-semibold'
                : isDone
                  ? 'text-muted-foreground'
                  : 'font-medium'
          "
          class="relative"
          ><span :class="failed && 'invisible'">{{ state }}</span
          ><span v-if="failed" class="absolute inset-0 font-semibold whitespace-nowrap text-destructive">{{
            failed.kind === "unsure" ? "Vielleicht gespeichert" : "Nicht gespeichert"
          }}</span></span
        >
      </span>
      <span v-if="reservation.blockedBy" class="col-start-2 flex items-start gap-1.5 font-semibold"
        ><CircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />{{
          reservation.tables.length > 1 ? "Tische noch besetzt" : "Tisch noch besetzt"
        }}</span
      >
      <span
        v-if="reservation.note && !isDone"
        class="col-start-2 flex items-start gap-1.5 text-muted-foreground"
        :class="button && !state && 'pr-24'"
        ><MessageSquareText class="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span class="sr-only">Notiz: </span
        ><span class="line-clamp-2 min-w-0 wrap-anywhere hyphens-auto"
          ><bdi>{{ reservation.note }}</bdi></span
        ></span
      >
    </button>
    <Button
      v-if="button"
      size="touch-sm"
      :variant="first ? 'go' : 'outline'"
      class="absolute top-1 right-1 @min-[20.5rem]:top-1.5 @min-[20.5rem]:right-1.5"
      :class="first ? '' : 'border-seated-line bg-card text-success'"
      :aria-disabled="blocked"
      @click="blocked || emit('step', button)"
      ><component :is="button === 'seat' ? LogIn : LogOut" class="hidden @min-[20.5rem]:block" aria-hidden="true" />{{
        sending === button ? "Speichert…" : button === "seat" ? "Sind da" : "Sind weg"
      }}<span class="sr-only">, {{ guestName(reservation) }}</span></Button
    >
  </li>
</template>
