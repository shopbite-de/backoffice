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
/**
 * What the save of a typed list has brought, in the order and spelling of the server. The text stays as typed while the
 * field has the focus, and stands for that list until another entry is typed: a space alone is no change.
 */
let stored: { typed: string; list: string[] } | null = null;
/** With every letter, so that the form knows what is typed; the text itself is tidied only when the field is left. */
function type(typed: string | number) {
  text.value = String(typed);
  const list = listOf(text.value);
  model.value = stored?.typed === list.join() ? stored.list : list;
}
function tidy() {
  stored = null;
  text.value = model.value.join(", ");
}
/** The server knows names without regard to case (`optionId` in server/utils/dishes.ts) and keeps no order. */
const entriesOf = (list: string[]) => [...new Set(list.map((s) => s.toLowerCase()))].sort().join();
watch(model, (value) => {
  const list = listOf(text.value);
  if (value.join() === list.join()) return;
  if (document.activeElement?.id !== props.id || entriesOf(value) !== entriesOf(list)) return tidy();
  stored = { typed: list.join(), list: value };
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
