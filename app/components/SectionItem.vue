<script setup lang="ts">
import { ArrowDown, ArrowUp } from "@lucide/vue";
import type { MenuSectionDetail } from "#shared/types/backoffice";
import type { SaveState } from "~/composables/useSaveState";
import type { SectionDraft } from "~/utils/sectionDraft";

/**
 * One section or sub-section on the sections page: order, visibility, name, SEO and
 * where it belongs. Changes go to the page, which saves and reloads the tree; it also keeps
 * what is typed (`draft`) and whether the form is open, because another place mounts this anew.
 */
const props = defineProps<{
  section: MenuSectionDetail;
  first: boolean;
  last: boolean;
  /** sections a sub-section can move to (top level only) */
  parents: { id: string; name: string }[];
  /** feedback of the last change to this section, shown right here */
  status: SaveState | null;
  /** a write is on its way: the page takes no other one */
  busy?: boolean;
}>();
const emit = defineEmits<{ patch: [body: Record<string, unknown>, message: string]; save: [] }>();
const draft = defineModel<SectionDraft>("draft", { required: true });
const open = defineModel<boolean>("open");
const isSub = computed(() => props.section.parentId !== null);
// a section with sub-sections stays a section (two levels, like the storefront)
const canMove = computed(() => isSub.value || props.section.children.length === 0);

// What the select shows: the place the section has, or the one asked for while that write runs. A place of its own, so
// that it goes back after a refusal and the same choice is a change again.
const here = computed(() => props.section.parentId ?? "");
const place = ref(here.value);
watch([here, () => props.busy], () => {
  if (!props.busy) place.value = here.value;
});

async function moveTo(value: unknown) {
  const before = place.value;
  place.value = String(value);
  if (props.busy) {
    // not taken: the select has to see the choice before it can go back
    await nextTick();
    place.value = props.busy ? before : here.value;
    return;
  }
  const parentId = value === "" ? null : String(value);
  const target = parentId ? props.parents.find((p) => p.id === parentId)?.name : "die Karte";
  emit("patch", { parentId }, `${props.section.name} nach ${target} verschoben`);
}
const id = (part: string) => `${part}-${props.section.id}`;
</script>

<template>
  <div class="space-y-2">
    <div class="flex flex-wrap items-center gap-3">
      <div class="flex gap-1">
        <Button
          variant="outline"
          size="icon"
          :id="id('hoch')"
          :disabled="first"
          :aria-disabled="busy"
          @click="emit('patch', { move: 'up' }, `${section.name} nach oben verschoben`)"
        >
          <ArrowUp aria-hidden="true" /><span class="sr-only">{{ section.name }} nach oben</span>
        </Button>
        <Button
          variant="outline"
          size="icon"
          :id="id('runter')"
          :disabled="last"
          :aria-disabled="busy"
          @click="emit('patch', { move: 'down' }, `${section.name} nach unten verschoben`)"
        >
          <ArrowDown aria-hidden="true" /><span class="sr-only">{{ section.name }} nach unten</span>
        </Button>
      </div>
      <p class="min-w-0 flex-1" :class="isSub ? 'font-medium' : 'font-semibold'">
        {{ section.name }}
        <span class="block text-sm font-normal text-muted-foreground sm:inline sm:text-base"
          >{{ section.dishCount }} Gerichte</span
        >
      </p>
      <div class="flex items-center gap-2">
        <Label :for="id('sichtbar')" class="font-normal" :class="{ 'text-muted-foreground': !section.visible }">
          {{ section.visible ? "Im Shop sichtbar" : "Ausgeblendet" }}<span class="sr-only">: {{ section.name }}</span>
        </Label>
        <Switch
          :id="id('sichtbar')"
          class="aria-disabled:cursor-default aria-disabled:opacity-50"
          :model-value="section.visible"
          :aria-disabled="busy"
          @update:model-value="
            emit(
              'patch',
              { visible: $event },
              `${section.name} ist ${$event ? 'wieder im Shop sichtbar' : 'ausgeblendet'}`,
            )
          "
        />
      </div>
    </div>
    <SaveStatus :state="status" />
    <details :open="open" @toggle="open = ($event.target as HTMLDetailsElement).open">
      <summary
        :id="id('mehr')"
        class="min-h-8 pointer-coarse:min-h-11 cursor-pointer py-2 text-sm text-muted-foreground"
      >
        Bearbeiten<span class="sr-only"> ({{ section.name }}: Name, Ort, Google)</span>
      </summary>
      <form class="mt-2 grid gap-4" @submit.prevent="emit('save')">
        <div class="grid gap-2">
          <Label :for="id('n')">Name</Label>
          <Input :id="id('n')" v-model="draft.name" required />
        </div>
        <div v-if="canMove && parents.length" class="grid gap-2">
          <Label :for="id('ort')">Gehört zu</Label>
          <NativeSelect
            :id="id('ort')"
            class="w-full has-[select[aria-disabled=true]]:pointer-events-none has-[select[aria-disabled=true]]:opacity-50"
            :aria-disabled="busy"
            :model-value="place"
            @update:model-value="moveTo"
          >
            <option value="">Karte (eigener Abschnitt)</option>
            <option v-for="p in parents.filter((p) => p.id !== section.id)" :key="p.id" :value="p.id">
              Unterabschnitt von {{ p.name }}
            </option>
          </NativeSelect>
        </div>
        <div class="grid gap-2">
          <Label :for="id('p')">Adresse im Shop</Label>
          <p :id="id('p-hint')" class="text-sm text-muted-foreground">
            Wie Speisekarte/Pizza/. Die alte Adresse leitet automatisch weiter.
          </p>
          <Input :id="id('p')" v-model="draft.path" :aria-describedby="id('p-hint')" />
        </div>
        <div class="grid gap-2">
          <Label :for="id('t')">Titel bei Google</Label>
          <Input :id="id('t')" v-model="draft.title" maxlength="255" />
        </div>
        <div class="grid gap-2">
          <Label :for="id('d')">Beschreibung bei Google</Label>
          <Textarea :id="id('d')" v-model="draft.description" maxlength="255" rows="2" />
        </div>
        <div>
          <Button type="submit" :aria-disabled="busy"
            >Speichern<span class="sr-only">{{ ` ${section.name}` }}</span></Button
          >
        </div>
      </form>
    </details>
  </div>
</template>
