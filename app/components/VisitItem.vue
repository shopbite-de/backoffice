<script setup lang="ts">
import { CircleAlert, LogIn, LogOut } from "@lucide/vue";
import type { Reservation, ReservationStep } from "#shared/types/backoffice";
import type { SaveState } from "~/composables/useSaveState";

/**
 * A reservation in a list; a tap on it opens it. The button is the step that is likely now:
 *
 * | phase                          | button                                   |
 * | ------------------------------ | ---------------------------------------- |
 * | due, late                      | "Gäste sind da", large                   |
 * | within the hour                | "Sind da", small, when `quick`           |
 * | at the table                   | "Sind weg", small, when `quick`          |
 * | longer than planned            | "Sind weg", small                        |
 * | missed                         | none, it is opened to say what was       |
 */
const props = defineProps<{
  reservation: Reservation;
  blocked: boolean;
  note: SaveState | null;
  /** phones: there is no plan beside it, so the frequent steps are one tap away */
  quick?: boolean;
}>();
const emit = defineEmits<{ open: []; step: [step: ReservationStep] }>();
const look = computed(() => lookOf(props.reservation));
const EDGE = {
  booked: "border-l-booked-line bg-card",
  seated: "border-l-seated-line bg-card",
  late: "border-l-late-line bg-late/60",
  past: "border-l-border bg-card",
};
const button = computed(() => {
  const { phase, steps, said } = props.reservation;
  const step = steps[0];
  if (step === "seat" && (phase === "due" || phase === "late")) return { step, size: "large" } as const;
  if (step === "seat" && props.quick && phase === "expected" && said) return { step, size: "small" } as const;
  if (step === "free" && (props.quick || phase === "over")) return { step, size: "small" } as const;
  return null;
});
/** nothing to do about it yet: it stands beside the rest */
const soon = computed(() => {
  const { phase, said, until } = props.reservation;
  if (phase === "seated") return `bis ${until}`;
  return phase === "expected" || phase === "due" ? said : "";
});
const isDone = computed(() => isFinished(props.reservation));
</script>

<template>
  <li
    :data-reservation="reservation.id"
    class="grid grid-cols-[minmax(0,1fr)_auto] items-center rounded-xl border border-l-[5px]"
    :class="EDGE[look]"
  >
    <button
      type="button"
      class="grid min-h-14 cursor-pointer grid-cols-[3rem_minmax(0,1fr)] content-center gap-x-2.5 rounded-xl px-3 py-2 text-left"
      :data-open="reservation.id"
      @click="emit('open')"
    >
      <span class="text-lg leading-tight" :class="isDone ? 'text-muted-foreground' : 'font-semibold'">{{
        reservation.time
      }}</span>
      <span class="text-lg leading-tight wrap-anywhere" :class="isDone ? 'text-muted-foreground' : 'font-semibold'">{{
        guestName(reservation)
      }}</span>
      <span class="col-start-2 flex flex-wrap gap-x-2 text-sm text-muted-foreground"
        ><span
          >{{ reservation.people }} Pers. · {{ tablesLabel(reservation.tables)
          }}<template v-if="reservation.timeNote"> · {{ reservation.timeNote }}</template></span
        ><span v-if="soon" class="font-medium whitespace-nowrap text-foreground">{{ soon }}</span></span
      >
      <span v-if="reservation.note && !isDone" class="col-start-2 text-sm wrap-anywhere">{{ reservation.note }}</span>
      <span
        v-if="(reservation.said && !soon) || reservation.fromYesterday"
        class="col-start-2 text-sm"
        :class="
          look === 'late' ? 'font-semibold text-late-foreground' : isDone ? 'text-muted-foreground' : 'font-medium'
        "
        >{{ reservation.fromYesterday ? "Von gestern. " : "" }}{{ soon ? "" : reservation.said }}</span
      >
      <span v-if="reservation.blockedBy" class="col-start-2 flex items-start gap-1 text-sm font-semibold"
        ><CircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />{{ reservation.blockedBy.said }}</span
      >
    </button>
    <Button
      v-if="button?.size === 'small'"
      size="touch-sm"
      :variant="'outline'"
      class="mr-2 border-seated-line text-success"
      :aria-disabled="blocked"
      @click="blocked || emit('step', button.step)"
      ><component :is="button.step === 'seat' ? LogIn : LogOut" aria-hidden="true" />{{
        button.step === "seat" ? "Sind da" : "Sind weg"
      }}<span class="sr-only">, {{ guestName(reservation) }}</span></Button
    >
    <div v-else-if="button" class="col-span-2 px-3 pb-3">
      <Button
        variant="go"
        size="touch"
        class="w-full"
        :aria-disabled="blocked"
        @click="blocked || emit('step', button.step)"
        ><LogIn aria-hidden="true" />{{ stepLabel(button.step, reservation.phase)
        }}<span class="sr-only">, {{ guestName(reservation) }}</span></Button
      >
    </div>
    <p v-if="note" class="col-span-2 px-3 pb-2.5"><SaveStatus :state="note" /></p>
  </li>
</template>
