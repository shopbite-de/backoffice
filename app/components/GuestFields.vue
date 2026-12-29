<script setup lang="ts">
/** Who comes. The browser must not keep it for the next guest: no autocomplete. */
defineProps<{ problem?: string | null }>();
const name = defineModel<string>("name", { required: true });
const phone = defineModel<string>("phone", { required: true });
const note = defineModel<string>("note", { required: true });
const id = useId();
defineExpose({ focus: () => document.getElementById(`${id}-name`)?.focus() });
</script>

<template>
  <div class="space-y-4">
    <div class="space-y-2">
      <Label :for="`${id}-name`" class="text-base">Name</Label>
      <Input
        :id="`${id}-name`"
        v-model="name"
        required
        maxlength="100"
        autocomplete="off"
        autocapitalize="words"
        :aria-invalid="!!problem || undefined"
        :aria-describedby="`${id}-name-grund`"
      />
      <p :id="`${id}-name-grund`" role="status" class="font-medium text-destructive">{{ problem }}</p>
    </div>
    <div class="space-y-2">
      <Label :for="`${id}-telefon`" class="text-base">Telefon (freiwillig)</Label>
      <Input :id="`${id}-telefon`" v-model="phone" type="tel" maxlength="40" autocomplete="off" />
    </div>
    <div class="space-y-2">
      <Label :for="`${id}-notiz`" class="text-base">Notiz (freiwillig)</Label>
      <Input
        :id="`${id}-notiz`"
        v-model="note"
        maxlength="200"
        autocomplete="off"
        :aria-describedby="`${id}-notiz-hinweis`"
      />
      <p :id="`${id}-notiz-hinweis`" class="text-sm text-muted-foreground">
        Zum Beispiel „Kinderstuhl“. Bitte nichts zur Gesundheit, auch keine Allergien.
      </p>
    </div>
  </div>
</template>
