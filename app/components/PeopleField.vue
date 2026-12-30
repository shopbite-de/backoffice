<script setup lang="ts">
/** The number of guests: one tap up to 11, a number to type for more. Only one of both shows it. */
defineProps<{ problem?: string | null }>();
const people = defineModel<number | null>({ required: true });
const id = useId();
const COMMON = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const isTyping = ref((people.value ?? 0) > 11);
const typed = ref<string | number>(isTyping.value ? people.value! : "");
const input = useTemplateRef<HTMLInputElement>("input");
async function typeMore() {
  isTyping.value = true;
  typed.value = "";
  people.value = null;
  await nextTick();
  input.value?.focus();
}
function type(value: string) {
  typed.value = value;
  const number = Number(value);
  people.value = Number.isInteger(number) && number >= 1 && number <= 500 ? number : null;
}
/** 5 is typed: its button shows it; left empty: the button is back. */
function leave() {
  if (!people.value || people.value <= 11) isTyping.value = false;
}
function tap(number: number) {
  people.value = number;
  isTyping.value = false;
}
defineExpose({ focus: () => document.getElementById(`${id}-2`)?.focus() });
</script>

<template>
  <div role="group" :aria-labelledby="id" class="space-y-1.5 short:space-y-1">
    <p :id="id" class="text-sm font-semibold">Personen</p>
    <div class="grid grid-cols-6 gap-1.5">
      <button
        v-for="n in COMMON"
        :id="`${id}-${n}`"
        :key="n"
        type="button"
        class="chip h-12 short:h-11 text-lg tabular-nums"
        :aria-pressed="people === n && !isTyping"
        @click="tap(n)"
      >
        {{ n }}<span class="sr-only">{{ n === 1 ? " Person" : " Personen" }}</span>
      </button>
      <input
        v-if="isTyping"
        ref="input"
        type="number"
        inputmode="numeric"
        enterkeyhint="done"
        min="1"
        max="500"
        aria-label="Anzahl der Personen"
        class="h-12 w-full short:h-11 min-w-0 appearance-none rounded-lg border-2 border-foreground bg-card text-center text-lg font-semibold tabular-nums [&::-webkit-inner-spin-button]:appearance-none"
        :value="typed"
        @input="type(($event.target as HTMLInputElement).value)"
        @keydown.enter.prevent="input?.blur()"
        @blur="leave"
      />
      <button v-else type="button" class="chip h-12 short:h-11 text-lg" aria-pressed="false" @click="typeMore">
        12+<span class="sr-only"> Personen, Anzahl eintippen</span>
      </button>
    </div>
    <p v-if="problem" role="alert" class="text-sm font-semibold text-destructive">{{ problem }}</p>
  </div>
</template>
