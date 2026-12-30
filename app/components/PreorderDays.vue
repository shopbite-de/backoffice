<script setup lang="ts">
import { FetchError } from "ofetch";
import type { SaveState } from "~/composables/useSaveState";
import { ordersBeyond } from "#shared/utils/preorderDays";
import type { PreorderSettings } from "#shared/types/backoffice";

/**
 * How many days ahead guests can order. What is chosen counts only once it is saved, and stays until then:
 *
 * | the save                                      | the choice       | what is said                                     |
 * | --------------------------------------------- | ---------------- | ------------------------------------------------ |
 * | is on its way                                 | can be changed   | "Speichert…", a second tap does nothing; the     |
 * |                                               |                  | error of the last try stays until the answer     |
 * | answered                                      | is the value     | "Gespeichert"; one changed meanwhile stays open  |
 * | 409: somebody else, or new orders             | stays            | what is so now, the next tap saves               |
 * | failed or no answer, then it is read again:   |                  |                                                  |
 * | - the wanted value                            | is the value     | "Gespeichert", it went through after all         |
 * | - another one                                 | stays            | not saved, and why                               |
 * | - that failed too, the save had an answer     | stays            | not saved, and why (`Doubt`)                     |
 * | - that failed too, no answer to the save      | stays            | that nobody knows, please save again (`Doubt`)   |
 * | the branch is read later, with such a doubt   | as read          | "Gespeichert", or not saved and why              |
 * | another branch is active (412)                | stays            | the layout asks which one to show                |
 * | the branch was switched, or the page left     | goes             | the result, once the person comes back; what a   |
 * |                                               |                  | page has shown (`seen`) is gone after leaving it |
 */
const URL = "/api/preorder-days";
const props = defineProps<{ request: ReturnType<typeof useBranchData<PreorderSettings>> }>();
const { data, error, pending, refresh } = props.request;
const api = useBranchApi();
const { current, shown } = useBranch();
const branch = current.value;
const NAME = `preorder-days-${branch}`;

/** A save after which the branch could not be read, for example because another one was active by then. */
type Doubt = { wanted: number; reason?: string };
// per branch, and longer than the page: a save reports to whoever looks when it is done
const kept = useState("preorder-saves", () => shallowReactive(new Map<string, SaveState & { doubt?: Doubt }>()));
const states = kept.value;
const saves = useSaveState(states);
const state = computed(() => saves.state(branch));
/** The last error, also while the next try is on its way, so that nothing below jumps up and down again. */
const problem = shallowRef<SaveState | null>(null);
/** the next one is read out again, also with the same words */
const problems = ref(0);
watch(
  state,
  (now) => {
    if (now?.kind === "saving") return;
    problem.value = now?.kind === "error" ? now : null;
    if (problem.value) problems.value++;
  },
  { immediate: true },
);
const isSaving = computed(() => state.value?.kind === "saving");
/** The last result the person could read: not one that came while this page only waits for the next branch. */
let seen: SaveState | null = null;
watchPostEffect(() => {
  if (state.value && !isSaving.value && data.value && shown.value === branch) seen = state.value;
});

/** What the person has chosen and not saved, and the value it started from. */
const entry = ref<{ days: number; was: number } | null>(null);
const days = computed(() => entry.value?.days ?? data.value?.days ?? 0);
const isChanged = computed(() => days.value !== data.value?.days);
function choose(value: unknown) {
  const chosen = Number(value);
  entry.value = chosen === data.value!.days ? null : { days: chosen, was: entry.value?.was ?? data.value!.days! };
  if (state.value?.kind === "error") saves.set(branch, null);
}

const isLowered = computed(() => isChanged.value && days.value < data.value!.days!);
const beyond = computed(() => (data.value?.orders ?? []).filter(({ ahead }) => ahead > days.value));
const told = computed(() => (data.value?.orders ? ordersBeyond(data.value, days.value) : null));

/** What the server says is so now, when it refused because of that. */
const currentOf = (cause: unknown): PreorderSettings | undefined =>
  cause instanceof FetchError ? cause.data?.data?.current : undefined;
/** The words of the server; undefined = no answer, or only one of a proxy. */
const reasonOf = (cause: unknown): string | undefined =>
  cause instanceof FetchError ? cause.data?.statusMessage || undefined : undefined;
/** After a save without a clear answer: what is so now, null = nobody knows. */
const readAgain = () => api<PreorderSettings>(URL, { timeout: 30_000 }).catch(() => null);
/** What is so now; what the person has chosen beside it stays. */
function take(now: PreorderSettings) {
  data.value = now;
  if (entry.value?.days === now.days) entry.value = null;
  // a read that is still on its way was asked before
  if (pending.value) void refresh();
}
/** The person sees it, so the next save starts from it. */
function startFrom(now: PreorderSettings) {
  take(now);
  if (entry.value) entry.value.was = now.days!;
}
const notSaved = (reason = "Der Shop hat nicht geantwortet") =>
  `Nicht gespeichert. ${reason}. Bitte noch einmal speichern.`;
/** What was read since says it. */
function settleDoubt(now: PreorderSettings | undefined) {
  const doubt = states.get(branch)?.doubt;
  if (!doubt || !now) return;
  if (now.days !== doubt.wanted) return saves.set(branch, { kind: "error", message: notSaved(doubt.reason) });
  if (entry.value?.days === now.days) entry.value = null;
  saves.set(branch, { kind: "saved", message: "Gespeichert" });
}
watch(data, settleDoubt, { immediate: true });

async function save() {
  if (!isChanged.value || isSaving.value) return;
  const { days: wanted, was } = entry.value!;
  let failure: SaveState & { doubt?: Doubt } = { kind: "error", message: "" };
  const isTooLate = shown.value !== branch;
  await saves.run(branch, async () => {
    try {
      const body = { days: wanted, was, told: told.value };
      startFrom(await api<PreorderSettings>(URL, { method: "PATCH", body, timeout: 30_000 }));
    } catch (cause) {
      const now = currentOf(cause);
      if (now) startFrom(now);
      if (now || otherBranch(cause) || cause instanceof BranchSwitching) throw cause;
      const again = await readAgain();
      if (again) take(again);
      if (again?.days === wanted) return;
      const reason = reasonOf(cause);
      failure = {
        kind: "error",
        message:
          again || reason
            ? notSaved(reason)
            : "Keine Verbindung. Ob gespeichert wurde, ist nicht sicher. Bitte noch einmal speichern.",
        doubt: again ? undefined : { wanted, reason },
      };
      throw cause;
    }
  });
  if (failure.message) states.set(branch, failure);
  // the answer to a tap during a switch, true only now
  if (isTooLate) seen = states.get(branch) ?? null;
  // this page may be closed and opened anew
  if (isGone) await refreshNuxtData(NAME);
}

let isGone = false;
// the days move on over night, and orders come in
const onWake = () => document.visibilityState === "visible" && !isSaving.value && void refresh();
onMounted(() => document.addEventListener("visibilitychange", onWake));
onBeforeUnmount(() => {
  isGone = true;
  document.removeEventListener("visibilitychange", onWake);
  if (seen && seen === states.get(branch)) states.delete(branch);
});
</script>

<template>
  <section v-if="error ? !data : data?.days != null" aria-labelledby="vorbestellungen" class="space-y-4">
    <div class="flex items-baseline justify-between gap-3">
      <h2 id="vorbestellungen" class="text-xl font-semibold">Vorbestellungen</h2>
      <!-- beside the heading, where it moves nothing -->
      <SaveStatus :state="state?.kind === 'error' ? null : state" />
    </div>
    <LoadError v-if="!data" :error="error" :retry="refresh" />
    <Card v-else class="py-0">
      <form class="flex flex-col gap-2 px-4 py-3" @submit.prevent="save">
        <div class="flex items-center gap-2">
          <NativeSelect
            class="min-w-0 flex-1 sm:max-w-60"
            aria-labelledby="vorbestellungen"
            aria-describedby="vorbestellungen-heisst"
            :model-value="String(days)"
            @update:model-value="choose"
          >
            <option v-for="(_, n) in data.choices" :key="n" :value="String(n)">
              {{ n === 0 ? "Aus" : n === 1 ? "1 Tag vorher" : `${n} Tage vorher` }}
            </option>
          </NativeSelect>
          <!-- never disabled, so that it keeps the keyboard focus -->
          <Button type="submit" :aria-disabled="!isChanged || isSaving"
            >Speichern<span class="sr-only"> (Vorbestellungen)</span></Button
          >
        </div>
        <p id="vorbestellungen-heisst" aria-live="polite" class="text-sm pointer-coarse:text-base">
          {{ data.choices[days] }}
          <template v-if="days">Der Bon druckt am Wunschtag spätestens um 06:00&nbsp;Uhr.</template>
        </p>
        <div role="status" class="contents">
          <div
            v-if="isLowered && (beyond.length || !data.orders)"
            class="rounded-lg border border-warning-border bg-warning px-3 py-2 text-sm text-warning-foreground pointer-coarse:text-base"
          >
            <template v-if="beyond.length">
              <p class="font-medium">{{ told }} {{ told === 1 ? "Bestellung" : "Bestellungen" }} für spätere Tage</p>
              <p>
                {{ beyond.map(({ day, count }) => (beyond.length > 1 ? `${day} (${count})` : day)).join(", ") }}.
                {{ told === 1 ? "Sie bleibt, wie sie ist." : "Sie bleiben, wie sie sind." }}
              </p>
            </template>
            <p v-else>
              Ob es für spätere Tage schon Bestellungen gibt, konnte nicht geprüft werden. Vorhandene bleiben, wie sie
              sind.
            </p>
          </div>
        </div>
        <SaveStatus :key="problems" :state="problem" />
      </form>
    </Card>
  </section>
</template>
