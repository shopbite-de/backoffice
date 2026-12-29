<script setup lang="ts">
/** The number of guests: a button up to 8, a field for more. Only one of both shows a number. */
defineProps<{ problem?: string | null }>();
const people = defineModel<number | null>({ required: true });
const id = useId();
const COMMON = [1, 2, 3, 4, 5, 6, 7, 8];
const typed = ref<string | number>(people.value && people.value > 8 ? people.value : "");
function type(value: string | number) {
  typed.value = value;
  const number = Number(value);
  people.value = Number.isInteger(number) && number >= 1 && number <= 500 ? number : null;
}
/** 5 is typed: its button shows it. */
function leave() {
  if (people.value && people.value <= 8) typed.value = "";
}
function tap(number: number) {
  people.value = number;
  typed.value = "";
}
defineExpose({ focus: () => document.getElementById(`${id}-1`)?.focus() });
</script>

<template>
  <div role="group" :aria-labelledby="id" class="@container space-y-2">
    <p :id="id" class="text-base font-medium">Personen</p>
    <div class="grid grid-cols-4 gap-2 @md:grid-cols-8">
      <Button
        v-for="n in COMMON"
        :id="`${id}-${n}`"
        :key="n"
        size="lg"
        class="px-0 text-base tabular-nums pointer-coarse:px-0 pointer-coarse:text-lg"
        :variant="people === n ? 'default' : 'outline'"
        :aria-pressed="people === n"
        @click="tap(n)"
        >{{ n }}<span class="sr-only">{{ n === 1 ? " Person" : " Personen" }}</span></Button
      >
    </div>
    <div class="flex items-center gap-3">
      <Label :for="`${id}-mehr`" class="font-normal">Mehr als 8</Label>
      <Input
        :id="`${id}-mehr`"
        type="number"
        inputmode="numeric"
        min="9"
        max="500"
        class="w-24"
        :model-value="typed"
        @update:model-value="type"
        @change="leave"
      />
    </div>
    <p v-if="problem" role="alert" class="font-medium text-destructive">{{ problem }}</p>
  </div>
</template>
