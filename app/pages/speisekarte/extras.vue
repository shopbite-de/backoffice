<script setup lang="ts">
import { ArrowLeft, ChevronDown } from "@lucide/vue";
import type { ExtraGroup, ExtraGroupList, ExtraProduct } from "#shared/types/backoffice";
import type { SaveState } from "~/composables/useSaveState";

definePageMeta({ capability: "menu" });
useHead({ title: "Extras-Gruppen" });
const api = useBranchApi();
// feedback at the group that changed, "neu" at the create form
const saves = useSaveState();
// only one write at a time, and no answer after the page was left (`left`): see useDrafts
const busy = ref<string | null>(null);
// groups are closed by default: the name and what is in them is enough to find the right one
const open = ref(new Set<string>());
const toggleOpen = (id: string) => (open.value.has(id) ? open.value.delete(id) : open.value.add(id));
const { data, error, refresh } = await useBranchData<ExtraGroupList>("extra-groups", "/api/extra-groups");

// every group is edited on its own copy: the table at useDrafts; a read-only one has none
type Draft = Pick<ExtraGroup, "name" | "productIds">;
const { drafts, toSend, saved } = useDrafts<Draft>(() =>
  Object.fromEntries(
    (data.value?.groups ?? [])
      .filter((group) => group.editable)
      .map(({ id, name, productIds }) => [id, { name, productIds }]),
  ),
);
const sameTicks = (a: Draft, b: Draft) => a.productIds.join("|") === b.productIds.join("|");
const changed = (group: ExtraGroup) => {
  const draft = drafts.value[group.id];
  return !!draft && (draft.name.trim() !== group.name || !sameTicks(draft, group));
};
// products of the group that are no extras any more (e.g. got a section) stay visible to remove them
const choices = (group: ExtraGroup): ExtraProduct[] => {
  const candidates = data.value?.candidates ?? [];
  const others = group.products.filter(
    (p) => group.productIds.includes(p.id) && !candidates.some((c) => c.id === p.id),
  );
  return [...candidates, ...others];
};

function toggle(list: string[], value: string, on: boolean) {
  const i = list.indexOf(value);
  if (on && i < 0) list.push(value);
  if (!on && i >= 0) list.splice(i, 1);
}

async function run(key: string, action: () => Promise<string | SaveState>) {
  busy.value = key;
  await saves.run(key, action, (said) => said);
  busy.value = null;
}

// a write without an answer must not block the buttons for good
const TIMEOUT = 30_000;
let left = false;
onUnmounted(() => (left = true));
const show = (list: Partial<ExtraGroupList>) => {
  if (!left) data.value = { ...data.value!, ...list };
};

const save = (group: ExtraGroup) =>
  run(group.id, async () => {
    const sent = toSend(group.id);
    const groups = await api<ExtraGroup[]>(`/api/extra-groups/${group.id}`, {
      method: "PUT",
      body: sent,
      timeout: TIMEOUT,
    });
    saved(group.id, sent);
    if (fresh.value?.id === group.id) fresh.value = null;
    show({ groups });
    return group.dishCount
      ? `Gespeichert, gilt sofort an ${dishes(group.dishCount)}`
      : "Gespeichert. Die Gruppe gilt, sobald ein Gericht sie nutzt.";
  });

/**
 * "Gruppe löschen". What is unsaved in other groups stays in every row (the table at `useDrafts`).
 *
 * answer to the delete           | list read again   | the group                 | what is said
 * -------------------------------|-------------------|---------------------------|---------------------------------
 * deleted, also late             | -                 | goes, message at its place| "... gelöscht"
 * failed, lost, or 404 because   | without the group | the same                  | the same
 *   it is gone already           | with the group    | stays, can be deleted     | why it failed
 *                                | cannot be read    | stays, can be deleted     | why, and that the list is old
 * failed or lost                 | refused (412):    | stays                     | why, and that the list is old; the
 *                                |   another branch  |                           |   layout asks which branch to show
 *                                |   is active by now|                           |
 * another branch is active (412) | no                | stays                     | that (useSaveState)
 * any, after the page was left   | no                | the page shows nothing and takes no focus
 *
 * The focus, when it was in the group: on the message while there is one (with the keyboard it stays until the focus
 * goes on, and 4 s longer), else where it was, or on the group's first button when that control is gone.
 */
const gone = shallowRef<{ group: ExtraGroup; at: number; held?: boolean } | null>(null);
const deleted = (group: ExtraGroup): SaveState => ({ kind: "saved", message: `${group.name} gelöscht` });
const shown = computed(() => {
  const groups = [...(data.value?.groups ?? [])];
  if (gone.value && (gone.value.held || saves.state(gone.value.group.id)))
    groups.splice(gone.value.at, 0, gone.value.group);
  return groups;
});
async function remove(group: ExtraGroup) {
  // the button is not disabled during its own delete, so that it keeps the focus
  if (busy.value) return;
  await run(group.id, async () => {
    const at = data.value!.groups.findIndex(({ id }) => id === group.id);
    let failure: unknown;
    const list = await api<ExtraGroup[]>(`/api/extra-groups/${group.id}`, { method: "DELETE", timeout: TIMEOUT }).then(
      (groups) => ({ groups }),
      (error) => {
        if (left || otherBranch(error) || error instanceof BranchSwitching) throw error;
        failure = error;
        return api<ExtraGroupList>("/api/extra-groups", { timeout: TIMEOUT }).catch(() => null);
      },
    );
    if (!list) {
      const why = errorMessage(failure).replace(/\.$/, "");
      return {
        kind: "error",
        message: `${why}. Auch die Liste lässt sich gerade nicht laden, sie ist vielleicht nicht mehr aktuell.`,
      };
    }
    const isGone = !failure || !list.groups.some(({ id }) => id === group.id);
    if (!left) await showAfterDelete(group, list, isGone ? at : null);
    if (!isGone) throw failure;
    return deleted(group);
  });
}
/** `at`: the place of the group that is gone. Its message comes after this, as a change that screen readers announce. */
async function showAfterDelete(group: ExtraGroup, list: Partial<ExtraGroupList>, at: number | null) {
  const card = document.getElementById(`gruppe-${group.id}`);
  const used = document.activeElement as HTMLElement | null;
  const wasHere = card?.contains(used);
  if (at !== null) gone.value = { group, at };
  show(list);
  await nextTick();
  if (!card || !wasHere) return;
  if (at === null) return (used!.isConnected ? used : card.querySelector("button"))!.focus();
  card.focus();
  // the focus of a mouse or a finger is not shown, it does not keep the message
  gone.value = { group, at, held: card.matches(":focus-visible") };
}
function letGo() {
  // another window has the focus: it comes back here
  if (!gone.value?.held || document.activeElement?.id === `gruppe-${gone.value.group.id}`) return;
  saves.set(gone.value.group.id, deleted(gone.value.group));
  gone.value = { ...gone.value, held: false };
}

const newName = ref("");
// The group just created says what to do next at its name, where the focus goes: the create form is out of sight then.
// It says so until the group is saved, so that the extras do not move while they are ticked.
const fresh = ref<{ id: string; message: string } | null>(null);
const create = async () => {
  await run("neu", async () => {
    fresh.value = null;
    const name = newName.value.trim();
    const { id, groups } = await api<{ id: string; groups: ExtraGroup[] }>("/api/extra-groups", {
      method: "POST",
      body: { name, productIds: [] },
      timeout: TIMEOUT,
    }).catch(async (error) => {
      // it may be stored all the same: show it before the next tap creates it a second time
      if (!left) await api<ExtraGroupList>("/api/extra-groups", { timeout: TIMEOUT }).then(show, () => {});
      throw error;
    });
    show({ groups });
    newName.value = "";
    open.value.add(id);
    fresh.value = { id, message: "" };
    await nextTick();
    document.getElementById(`name-${id}`)?.focus();
    fresh.value.message = `${name} angelegt. Haken Sie jetzt die Extras an und speichern Sie.`;
    return fresh.value.message;
  });
  // said at the group: the form must not say it again when the group stops doing so
  if (fresh.value) saves.set("neu", null);
};

const dishes = (n: number) => (n === 1 ? "1 Gericht" : `${n} Gerichten`);
</script>

<template>
  <div class="space-y-6">
    <div>
      <Button variant="link" class="h-auto px-0 text-muted-foreground" as-child>
        <NuxtLink to="/speisekarte"><ArrowLeft aria-hidden="true" />Zur Speisekarte</NuxtLink>
      </Button>
      <h1 class="mt-1 text-2xl font-semibold">Extras-Gruppen</h1>
      <p class="text-muted-foreground">
        Eine Gruppe wie „Pizza Extras“ wird einmal gepflegt und gilt an allen Gerichten, die sie nutzen. Welche Gerichte
        das sind, legen Sie im Gericht unter Extras fest.
      </p>
    </div>
    <LoadError v-if="!data" :error="error" :retry="refresh" />
    <!-- not above the message of the last group, which it would push down -->
    <p v-else-if="!shown.length" class="text-muted-foreground">
      Noch keine Extras-Gruppen. Legen Sie unten die erste an, z. B. „Pizza Extras“, und haken Sie die Extras an.
    </p>

    <Card
      v-for="group in shown"
      :id="`gruppe-${group.id}`"
      :key="group.id"
      :tabindex="group.id === gone?.group.id ? -1 : undefined"
      @focusout="letGo"
    >
      <CardContent v-if="group.id === gone?.group.id">
        <SaveStatus :state="saves.state(group.id) ?? deleted(group)" />
      </CardContent>
      <CardContent v-else class="space-y-4">
        <button
          type="button"
          class="flex min-h-8 w-full items-center gap-3 rounded-md text-left focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none pointer-coarse:min-h-11"
          :aria-expanded="open.has(group.id)"
          @click="toggleOpen(group.id)"
        >
          <ChevronDown
            class="size-5 shrink-0 text-muted-foreground transition-transform"
            :class="{ '-rotate-90': !open.has(group.id) }"
            aria-hidden="true"
          />
          <span class="min-w-0 flex-1">
            <span class="font-medium">{{ drafts[group.id]?.name ?? group.name }}</span>
            <Badge variant="secondary" class="ml-2">an {{ dishes(group.dishCount) }}</Badge>
            <span v-if="!open.has(group.id)" class="mt-1 block truncate text-sm text-muted-foreground">
              {{ group.products.length ? group.products.map((p) => p.name).join(", ") : "Noch keine Extras" }}
            </span>
          </span>
        </button>
        <SaveStatus v-if="!open.has(group.id)" :state="saves.state(group.id)" />
        <template v-if="open.has(group.id) && group.editable && drafts[group.id]">
          <form class="space-y-4" @submit.prevent="save(group)">
            <div class="flex flex-wrap items-end gap-2">
              <div class="grid min-w-48 flex-1 gap-2">
                <Label :for="`name-${group.id}`">Name der Gruppe</Label>
                <Input :id="`name-${group.id}`" v-model="drafts[group.id]!.name" required />
              </div>
            </div>
            <div v-if="fresh?.id === group.id">
              <SaveStatus :state="fresh.message ? { kind: 'saved', message: fresh.message } : null" />
            </div>
            <fieldset>
              <legend class="mb-2 text-sm font-medium">
                Extras ({{ drafts[group.id]!.productIds.length }} angehakt)
              </legend>
              <div class="grid grid-cols-2 gap-x-4 lg:grid-cols-3">
                <div
                  v-for="c in choices(group)"
                  :key="c.id"
                  class="flex min-h-8 pointer-coarse:min-h-11 items-center gap-2"
                >
                  <Checkbox
                    :id="`g-${group.id}-${c.id}`"
                    :model-value="drafts[group.id]!.productIds.includes(c.id)"
                    @update:model-value="toggle(drafts[group.id]!.productIds, c.id, $event === true)"
                  />
                  <Label :for="`g-${group.id}-${c.id}`" class="flex-1 self-stretch font-normal">{{ c.name }}</Label>
                </div>
              </div>
            </fieldset>
            <div class="flex flex-wrap items-center gap-2">
              <Button type="submit" :disabled="!changed(group) || !!busy">Speichern</Button>
              <Button
                v-if="!group.dishCount"
                type="button"
                variant="outline"
                :disabled="!!busy && busy !== group.id"
                :aria-disabled="busy === group.id"
                @click="remove(group)"
              >
                Gruppe löschen
              </Button>
              <span v-if="changed(group)" class="text-sm text-muted-foreground">Nicht gespeichert</span>
              <SaveStatus :state="saves.state(group.id)" />
            </div>
          </form>
        </template>
        <template v-else-if="open.has(group.id)">
          <p class="text-sm text-muted-foreground">
            Diese Gruppe wählt ihre Extras nach eigenen Regeln aus. Ändern geht nur in der Shopware Administration
            (Kataloge › Dynamische Produktgruppen).
          </p>
          <p v-if="group.products.length" class="text-sm">{{ group.products.map((p) => p.name).join(", ") }}</p>
        </template>
      </CardContent>
    </Card>

    <Card v-if="data">
      <CardContent>
        <form class="flex flex-wrap items-end gap-2" @submit.prevent="create">
          <div class="grid min-w-48 flex-1 gap-2">
            <Label for="neu">Neue Gruppe</Label>
            <Input id="neu" v-model="newName" required placeholder="z. B. Nudel Extras" />
          </div>
          <Button type="submit" :disabled="!!busy">Anlegen</Button>
          <SaveStatus class="basis-full" :state="fresh ? null : saves.state('neu')" />
        </form>
      </CardContent>
    </Card>
  </div>
</template>
