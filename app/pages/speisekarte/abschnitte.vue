<script setup lang="ts">
import { ArrowLeft, Plus } from "@lucide/vue";
import type { MenuSectionDetail } from "#shared/types/backoffice";

definePageMeta({ capability: "menu" });
useHead({ title: "Abschnitte" });
const api = useBranchApi();
// feedback at the section that changed, "neu" at the create forms
const saves = useSaveState();
const { data: sections, error, refresh } = await useBranchData<MenuSectionDetail[]>("sections", "/api/sections");
const parents = computed(() => (sections.value ?? []).map((s) => ({ id: s.id, name: s.name })));

const { drafts, toSend, saved } = useDrafts<SectionDraft>(() =>
  Object.fromEntries(
    (sections.value ?? [])
      .flatMap((section) => [section, ...section.children])
      .map(({ id, name, seo: { title, description, path } }) => [id, { name, title, description, path }]),
  ),
);
// forms that are open stay so when their section moves to another place
const open = ref<Record<string, boolean>>({});

// Only one write at a time, and no answer after the page was left: see useDrafts. The controls are aria-disabled
// meanwhile, never disabled, so that the used one does not lose the keyboard focus.
const busy = ref(false);
// a write without an answer must not block the buttons for good
const TIMEOUT = 30_000;
let left = false;
onUnmounted(() => (left = true));
/**
 * Shows the new tree. A section that stands elsewhere now is moved or mounted anew, which drops the keyboard focus: it
 * goes back to the same control, or to the next one there when that is disabled (first or last) or gone.
 */
async function show(list: MenuSectionDetail[]) {
  if (left) return;
  const used = document.activeElement?.id ?? "";
  sections.value = list;
  await nextTick();
  const id = used.slice(used.indexOf("-") + 1);
  const isFree = (element: HTMLElement | null) => !!element && !element.matches(":disabled");
  [used, `hoch-${id}`, `runter-${id}`, `mehr-${id}`]
    .map((control) => document.getElementById(control))
    .find(isFree)
    ?.focus();
}

async function write(key: string, url: string, method: string, body: object, message: string, stored = () => {}) {
  if (busy.value) return false;
  busy.value = true;
  const done = await saves.run(
    key,
    async () => {
      const list = await api<MenuSectionDetail[]>(url, { method, body, timeout: TIMEOUT }).catch(async (error) => {
        // it may be stored all the same: show it before the next tap creates or moves a second time
        if (!left) await api<MenuSectionDetail[]>("/api/sections", { timeout: TIMEOUT }).then(show, () => {});
        throw error;
      });
      stored();
      await show(list);
    },
    message,
  );
  busy.value = false;
  return done;
}
const patch = (section: MenuSectionDetail, body: object, message: string, stored?: () => void) =>
  write(section.id, `/api/sections/${section.id}`, "PATCH", body, message, stored);
function save(section: MenuSectionDetail) {
  const sent = toSend(section.id);
  const { name, ...seo } = sent;
  return patch(section, { name, seo }, `${name} gespeichert`, () => saved(section.id, sent));
}
const create = (name: string, parentId?: string) =>
  write("neu", "/api/sections", "POST", { name, parentId }, `${name} angelegt`);

const newName = ref("");
const newSub = ref<Record<string, string>>({});
// the field for a new sub-section opens on demand, so the list stays calm
const addingTo = ref<string | null>(null);
async function openAdd(id: string) {
  addingTo.value = id;
  await nextTick();
  document.getElementById(`neu-${id}`)?.focus();
}
async function createSection() {
  if (await create(newName.value)) newName.value = "";
}
async function createSub(parent: MenuSectionDetail) {
  const name = newSub.value[parent.id]?.trim();
  if (name && (await create(name, parent.id))) {
    newSub.value[parent.id] = "";
    addingTo.value = null;
  }
}
</script>

<template>
  <div class="space-y-6">
    <div>
      <Button variant="link" class="h-auto px-0 text-muted-foreground" as-child>
        <NuxtLink to="/speisekarte"><ArrowLeft aria-hidden="true" />Zur Speisekarte</NuxtLink>
      </Button>
      <h1 class="mt-1 text-2xl font-semibold">Abschnitte</h1>
      <p class="text-muted-foreground">
        Reihenfolge und Namen, wie Gäste sie im Shop sehen. Ein Abschnitt kann Unterabschnitte haben, z. B. Nudeln ›
        Spaghetti.
      </p>
    </div>
    <LoadError v-if="!sections" :error="error" :retry="refresh" />
    <p v-else-if="!sections.length" class="text-muted-foreground">
      Noch keine Abschnitte. Legen Sie unten den ersten an, z. B. „Pizza“; danach ordnen Sie Gerichte zu.
    </p>
    <ol class="space-y-3">
      <li v-for="(section, i) in sections" :key="section.id">
        <Card>
          <CardContent class="space-y-3">
            <SectionItem
              v-model:draft="drafts[section.id]!"
              v-model:open="open[section.id]"
              :section="section"
              :first="i === 0"
              :last="i === (sections?.length ?? 0) - 1"
              :parents="parents"
              :status="saves.state(section.id)"
              :busy="busy"
              @patch="(body, message) => patch(section, body, message)"
              @save="save(section)"
            />
            <ol
              v-if="section.children.length"
              class="space-y-3 border-l-2 pl-4"
              :aria-label="`Unterabschnitte von ${section.name}`"
            >
              <li v-for="(child, j) in section.children" :key="child.id">
                <SectionItem
                  v-model:draft="drafts[child.id]!"
                  v-model:open="open[child.id]"
                  :section="child"
                  :first="j === 0"
                  :last="j === section.children.length - 1"
                  :parents="parents"
                  :status="saves.state(child.id)"
                  :busy="busy"
                  @patch="(body, message) => patch(child, body, message)"
                  @save="save(child)"
                />
              </li>
            </ol>
            <form
              v-if="addingTo === section.id"
              class="flex flex-wrap items-end gap-2 pl-4"
              @submit.prevent="createSub(section)"
              @keydown.esc="addingTo = null"
            >
              <div class="grid min-w-48 flex-1 gap-2">
                <Label :for="`neu-${section.id}`" class="font-normal text-muted-foreground"
                  >Unterabschnitt in {{ section.name }}</Label
                >
                <Input :id="`neu-${section.id}`" v-model="newSub[section.id]" required placeholder="z. B. Spaghetti" />
              </div>
              <Button type="submit" :aria-disabled="busy">Anlegen</Button>
              <Button type="button" variant="ghost" @click="addingTo = null">Abbrechen</Button>
              <SaveStatus class="basis-full" :state="saves.state('neu')" />
            </form>
            <Button v-else variant="ghost" size="sm" class="ml-2 text-muted-foreground" @click="openAdd(section.id)">
              <Plus aria-hidden="true" />Unterabschnitt<span class="sr-only"> in {{ section.name }}</span>
            </Button>
          </CardContent>
        </Card>
      </li>
    </ol>

    <Card v-if="sections">
      <CardContent>
        <form class="flex flex-wrap items-end gap-2" @submit.prevent="createSection">
          <div class="grid min-w-48 flex-1 gap-2">
            <Label for="neu">Neuer Abschnitt</Label>
            <Input id="neu" v-model="newName" required placeholder="z. B. Mittagstisch" />
          </div>
          <Button type="submit" :aria-disabled="busy">Anlegen</Button>
          <SaveStatus class="basis-full" :state="saves.state('neu')" />
        </form>
      </CardContent>
    </Card>
  </div>
</template>
