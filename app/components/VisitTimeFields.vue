<script setup lang="ts">
import type { ReservationTimes } from "#shared/types/backoffice";

/**
 * Day and time of a visit: only times within the opening hours, in the restaurant's time zone. The day is chosen with
 * two buttons or its date, the time from a list that phones show as a wheel.
 */
const props = defineProps<{
  /** the time the reservation has, which stays possible whatever the hours say now */
  present?: { day: string; startsAt: string; time: string };
  problem?: string | null;
}>();
const day = defineModel<string | undefined>("day", { required: true });
const startsAt = defineModel<string>("startsAt", { required: true });

const api = useBranchApi();
const id = useId();
const times = shallowRef<ReservationTimes | null>(null);
const error = ref<string | null>(null);
let asked = 0;
async function read() {
  const number = ++asked;
  try {
    const answer = await api<ReservationTimes>(`/api/reservations/times${day.value ? `?day=${day.value}` : ""}`, {
      timeout: 15_000,
    });
    if (number !== asked) return;
    times.value = answer;
    error.value = null;
  } catch (e) {
    if (number !== asked) return;
    times.value = null;
    error.value = errorMessage(e);
  }
}
watch(day, read, { immediate: true });
onScopeDispose(() => asked++);

const options = computed(() => {
  if (!times.value) return [];
  const { now, times: quarters, day: shown } = times.value;
  const list = [...(now ? [now] : []), ...quarters.filter((t) => t.startsAt !== now?.startsAt)];
  const { present } = props;
  if (!present || present.day !== shown) return list;
  return [
    { startsAt: present.startsAt, label: `${present.time} (wie bisher)` },
    ...list.filter((t) => t.startsAt !== present.startsAt),
  ];
});
// another day has other moments: the same time of day is what the guest meant
const wanted = ref(props.present?.time ?? "");
function choose(value: string) {
  startsAt.value = value;
  wanted.value = quarterLabel(value) || (props.present?.time ?? "");
}
const quarterLabel = (value: string) => times.value?.times.find((t) => t.startsAt === value)?.label ?? "";
watch(options, (list) => {
  if (!times.value || list.some((t) => t.startsAt === startsAt.value)) return;
  startsAt.value = times.value.times.find((t) => t.label === wanted.value)?.startsAt ?? "";
});

const CLOSED = {
  holiday: "An diesem Tag ist Feiertag oder Urlaub eingetragen.",
  closed: "An diesem Tag ist geschlossen.",
  over: "Heute ist schon geschlossen.",
};
const shownDay = computed(() => day.value ?? times.value?.day ?? "");
function typed(value: string | number) {
  if (/^2\d{3}-\d{2}-\d{2}$/.test(String(value))) day.value = String(value);
}
</script>

<template>
  <div class="space-y-5">
    <div class="space-y-2">
      <Label :for="`${id}-tag`" class="text-base">Tag</Label>
      <div class="flex flex-wrap items-center gap-2">
        <template v-if="times">
          <Button
            v-for="[label, value] in [
              ['Heute', times.today],
              ['Morgen', times.tomorrow],
            ] as const"
            :key="label"
            size="lg"
            :variant="shownDay === value ? 'default' : 'outline'"
            :aria-pressed="shownDay === value"
            @click="day = value"
            >{{ label }}</Button
          >
        </template>
        <Input
          :id="`${id}-tag`"
          type="date"
          required
          class="h-8 w-auto min-w-38 flex-1 tabular-nums sm:flex-none pointer-coarse:h-12"
          :min="times?.today"
          :model-value="shownDay"
          @update:model-value="typed"
        />
      </div>
      <p v-if="times" class="text-sm text-muted-foreground">{{ times.label }}</p>
    </div>
    <div class="space-y-2">
      <Label :for="`${id}-zeit`" class="text-base">Uhrzeit</Label>
      <NativeSelect
        :id="`${id}-zeit`"
        class="w-full sm:w-64"
        required
        :disabled="!options.length"
        :model-value="startsAt"
        :aria-invalid="!!problem || undefined"
        :aria-describedby="`${id}-grund`"
        @update:model-value="choose(String($event))"
      >
        <option value="" disabled>Bitte wählen</option>
        <option v-for="t in options" :key="t.startsAt" :value="t.startsAt">{{ t.label }}</option>
      </NativeSelect>
      <div :id="`${id}-grund`" role="status">
        <p v-if="times?.closed" class="font-medium">{{ CLOSED[times.closed] }}</p>
        <p v-if="problem" class="font-medium text-destructive">{{ problem }}</p>
      </div>
      <div v-if="error" class="flex flex-wrap items-center gap-3">
        <ErrorAlert :message="error" />
        <Button variant="outline" @click="read">Erneut versuchen</Button>
      </div>
    </div>
  </div>
</template>
