<script setup lang="ts">
/** A list as comma-separated text, with suggestions. Simple and fully keyboard friendly. */
const props = defineProps<{ id: string; label: string; hint?: string; suggestions?: string[] }>();
const model = defineModel<string[]>({ required: true });
const text = ref(model.value.join(", "));
const listOf = (typed: string) => [
  ...new Set(
    typed
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
/** With every letter, so that the form knows what is typed; the text itself is tidied only when the field is left. */
function type(typed: string | number) {
  text.value = String(typed);
  model.value = listOf(text.value);
}
const tidy = () => (text.value = model.value.join(", "));
watch(model, (value) => {
  if (value.join() === listOf(text.value).join()) return;
  // somebody is about to type the next entry
  const goesOn = document.activeElement?.id === props.id && /,\s*$/.test(text.value);
  tidy();
  if (goesOn) text.value += ", ";
});
</script>

<template>
  <div class="grid gap-2">
    <Label :for="id">{{ label }}</Label>
    <p v-if="hint" :id="`${id}-hint`" class="text-sm text-muted-foreground">{{ hint }}</p>
    <Input
      :id="id"
      :model-value="text"
      :list="suggestions?.length ? `${id}-list` : undefined"
      :aria-describedby="hint ? `${id}-hint` : undefined"
      @update:model-value="type"
      @blur="tidy"
    />
    <datalist v-if="props.suggestions?.length" :id="`${id}-list`">
      <option v-for="s in props.suggestions" :key="s" :value="s" />
    </datalist>
  </div>
</template>
