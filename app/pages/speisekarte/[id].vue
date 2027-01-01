<script setup lang="ts">
import { ArrowLeft, ChevronDown, Plus, X } from "@lucide/vue";
import { until, useEventListener } from "@vueuse/core";
import type { DishDetail, DishFormOptions, DishInput } from "#shared/types/backoffice";

definePageMeta({ capability: "menu" });
const route = useRoute();
const api = useBranchApi();
const id = route.params.id as string;
const saves = useSaveState();
const saving = ref(false);

const [dishData, optionsData] = await Promise.all([
  useBranchData<DishDetail>(`dish-${id}`, `/api/dishes/${id}`),
  useBranchData<DishFormOptions>("dish-options", "/api/dishes/options"),
]);
const { data: dish, error: dishError } = dishData;
const { data: options, error: optionsError } = optionsData;
/** Only what is missing. */
const retry = () =>
  Promise.all([dishData, optionsData].filter((request) => !request.data.value).map((request) => request.refresh()));
useHead({ title: () => dish.value?.name ?? "Gericht" });

// the form works on a copy; prices and measures are typed as German text
const form = ref<DishInput | null>(null);
const priceText = ref("");
const measures = ref({ width: "", height: "", length: "", weight: "" });
const surcharges = ref<string[][]>([]);

const toText = (n: number | null) => (n === null ? "" : String(n).replace(".", ","));
// money always with cents, like in the menu list (10,50)
const toMoney = (n: number | null) => (n === null ? "" : n.toFixed(2).replace(".", ","));
const toNumber = (s: string) => {
  const n = Number(s.trim().replace(",", "."));
  return s.trim() === "" || !Number.isFinite(n) ? null : n;
};

// what was loaded, to tell unsaved changes apart (built from plain copies, so it tracks only the dish)
const loaded = ref("");
const editState = (f: unknown, price: string, m: unknown, sur: unknown) => JSON.stringify([f, price, m, sur]);

/** typed while an own save was on its way: the form stays, it is compared with what was stored */
let goesOn = false;
const show = () => {
  if (!dish.value) return;
  const { id: _id, number: _number, taxRate: _tax, ...input } = structuredClone(toRaw(dish.value));
  const price = toMoney(input.price);
  const m = {
    width: toText(input.dimensions.width),
    height: toText(input.dimensions.height),
    length: toText(input.dimensions.length),
    weight: toText(input.dimensions.weight),
  };
  const sur = input.variants.map((g) => g.options.map((o) => toMoney(o.surcharge)));
  loaded.value = editState(input, price, m, sur);
  if (goesOn) return;
  form.value = input;
  priceText.value = price;
  measures.value = m;
  surcharges.value = sur;
};
watch(dish, show, { immediate: true, flush: "sync" });
const typed = () => editState(form.value, priceText.value, measures.value, surcharges.value);
const dirty = computed(() => !!form.value && typed() !== loaded.value);

// unsaved changes are never lost silently: ask before leaving the page or closing the tab
const leaveTo = ref<string | null>(null);
const askLeave = ref(false);
let leaving = false;
/** counts the questions: an answer to an earlier one does nothing any more (the table at `save`) */
let asked = 0;
onBeforeRouteLeave((to) => {
  asked++;
  if (!dirty.value || leaving) return true;
  leaveTo.value = to.fullPath;
  askLeave.value = true;
  return false;
});
useEventListener(window, "beforeunload", (event) => {
  if (dirty.value) event.preventDefault();
});
async function leave(saveFirst: boolean) {
  const to = leaveTo.value;
  if (!to) return;
  if (saveFirst) {
    const question = asked;
    const counts = () => question === asked && !left;
    // one on its way does not hold what was typed since
    await until(saving).toBe(false);
    if (!counts()) return;
    if (dirty.value) await save();
    if (dirty.value || !counts()) return;
  }
  leaving = true;
  await navigateTo(to);
}

function addVariantGroup() {
  form.value!.variants.push({ group: "Größe", options: [{ name: "", surcharge: 0 }] });
  surcharges.value.push(["0,00"]);
}
function addVariantOption(g: number) {
  form.value!.variants[g]!.options.push({ name: "", surcharge: 0 });
  surcharges.value[g]!.push("0,00");
}
function removeVariantOption(g: number, o: number) {
  form.value!.variants[g]!.options.splice(o, 1);
  surcharges.value[g]!.splice(o, 1);
  if (!form.value!.variants[g]!.options.length) {
    form.value!.variants.splice(g, 1);
    surcharges.value.splice(g, 1);
  }
}

function toggle(list: string[], value: string, on: boolean) {
  const i = list.indexOf(value);
  if (on && i < 0) list.push(value);
  if (!on && i >= 0) list.splice(i, 1);
}

// a save without an answer must not block the button for good
const TIMEOUT = 30_000;
let left = false;
onUnmounted(() => (left = true));
/**
 * The result shows in the save bar. The button is aria-disabled while a save runs, never disabled, so that it keeps the
 * keyboard focus: a click and Enter in a field still come here.
 *
 * event                            | the form                                        | the focus
 * ---------------------------------|-------------------------------------------------|-------------------------------
 * a second save while one runs     | nothing is sent                                 | stays
 * stored                           | as stored                                       | stays, or on the button when the
 *                                  |                                                 |   field went (an empty choice)
 * stored, something typed meanwhile| stays as typed, unsaved; a new list of extras   | stays
 *   (also half of a comma list)    |   gets its id, so the next save keeps it        |
 * refused, lost, no answer in 30 s | stays as typed, unsaved, and can be saved       | stays
 * "Speichern" on leaving the page  | waits for the save that runs, then saves what   | on the page that opens
 *                                  |   is unsaved; leaves only when nothing is       |
 * while that waits, another link   | the waiting answer no longer counts, only the   | in the question
 *                                  |   next one; the save that runs goes on          |
 *   then "Nicht speichern"         | nothing more is sent, the page is left          | on the page that opens
 *   then "Weiter bearbeiten", Esc  | nothing more is sent, the page stays            | stays on the page
 * any, after the page was left     | shows nothing                                   | is not taken
 */
async function save() {
  if (!form.value || saving.value) return;
  const price = toNumber(priceText.value);
  if (!price || price <= 0) {
    saves.set("dish", { kind: "error", message: "Bitte einen Preis wie 8,50 eingeben." });
    return;
  }
  const body: DishInput = {
    ...form.value,
    price,
    dimensions: {
      width: toNumber(measures.value.width),
      height: toNumber(measures.value.height),
      length: toNumber(measures.value.length),
      weight: toNumber(measures.value.weight),
    },
    variants: form.value.variants
      .map((g, gi) => ({
        group: g.group.trim(),
        options: g.options
          .map((o, oi) => ({ name: o.name.trim(), surcharge: toNumber(surcharges.value[gi]![oi]!) ?? 0 }))
          .filter((o) => o.name),
      }))
      .filter((g) => g.group && g.options.length),
    properties: form.value.properties.filter((p) => p.group.trim() && p.options.length),
    extras: form.value.extras.filter((e) => e.name.trim()),
  };
  saving.value = true;
  const sent = typed();
  const newLists = form.value.extras
    .filter((list) => !list.id)
    .map((list) => ({ list, name: list.name.trim(), products: list.productIds.join() }));
  const known = body.extras.map((list) => list.id);
  await saves.run("dish", async () => {
    const stored = await api<DishDetail>(`/api/dishes/${id}`, { method: "PUT", body, timeout: TIMEOUT });
    if (left) return;
    await keepFocus(
      () => {
        goesOn = typed() !== sent;
        dish.value = stored;
        goesOn = false;
        // in no order: a new list is known by what was sent
        const added = stored.extras.filter((list) => !known.includes(list.id));
        for (const { list, name, products } of newLists) {
          const at = added.findIndex((a) => a.name === name && a.productIds.join() === products);
          if (at >= 0) list.id = added.splice(at, 1)[0]!.id;
        }
      },
      () => document.getElementById("speichern"),
    );
  });
  saving.value = false;
}

const variantCount = computed(
  () => form.value?.variants.reduce((n, g) => n * Math.max(1, g.options.filter((o) => o.name.trim()).length), 1) ?? 1,
);
// one section is the home of a dish; more are possible but rare, so they sit behind a fold
const sectionOptions = computed(() =>
  (options.value?.sections ?? []).flatMap((s) => [
    { id: s.id, name: s.name },
    ...s.children.map((c) => ({ id: c.id, name: `${s.name} › ${c.name}` })),
  ]),
);
const mainSection = computed({
  get: () => form.value?.sectionIds[0] ?? "",
  set: (id: unknown) => {
    const rest = form.value!.sectionIds.filter((s) => s !== id).slice(form.value!.sectionIds.length ? 1 : 0);
    form.value!.sectionIds = typeof id === "string" && id ? [id, ...rest] : rest;
  },
});
const otherSections = computed(() => sectionOptions.value.filter((o) => o.id !== mainSection.value));
const moreSections = ref(false);
// a dish's own extras list has 40 candidates: closed it shows what is chosen, open it is the grid
const openExtras = ref(new Set<number>());
const chosenExtras = (ids: string[]) =>
  (options.value?.extraCandidates ?? []).filter((c) => ids.includes(c.id)).map((c) => c.name);
// everything a restaurant rarely touches (ingredients, receipt, measures, SEO) sits behind one fold
const more = ref(false);

const diets = [
  { value: "keine", label: "Keine Angabe" },
  { value: "vegetarisch", label: "Vegetarisch" },
  { value: "vegan", label: "Vegan" },
];
const diet = computed({
  get: () => form.value?.diet ?? "keine",
  set: (v: string) => (form.value!.diet = v === "keine" ? null : (v as "vegan" | "vegetarisch")),
});
</script>

<template>
  <form v-if="form && dish && options" class="space-y-6 pb-28" novalidate @submit.prevent="save">
    <div>
      <Button variant="link" class="h-auto px-0 text-muted-foreground" as-child>
        <NuxtLink to="/speisekarte"><ArrowLeft aria-hidden="true" />Zur Speisekarte</NuxtLink>
      </Button>
      <h1 class="mt-1 text-2xl font-semibold">{{ dish.name }}</h1>
      <p class="text-muted-foreground">Nr. {{ dish.number }} · {{ dish.taxRate }} % MwSt.</p>
    </div>

    <FormSection title="Grunddaten">
      <div class="grid gap-2">
        <Label for="name">Name</Label>
        <Input id="name" v-model="form.name" required />
      </div>
      <div class="grid gap-2">
        <Label for="beschreibung">Beschreibung</Label>
        <Textarea id="beschreibung" v-model="form.description" rows="3" />
      </div>
      <div class="flex items-center justify-between gap-4">
        <Label for="aufkarte">Auf der Karte</Label>
        <Switch id="aufkarte" v-model="form.onMenu" />
      </div>
      <div class="grid gap-2">
        <Label for="abschnitt">Abschnitt</Label>
        <NativeSelect id="abschnitt" v-model="mainSection" class="w-full sm:max-w-sm">
          <option value="">Kein Abschnitt (nicht in der Karte)</option>
          <option v-for="o in sectionOptions" :key="o.id" :value="o.id">{{ o.name }}</option>
        </NativeSelect>
      </div>
      <div>
        <button
          type="button"
          class="flex min-h-8 items-center gap-2 text-sm font-medium focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none pointer-coarse:min-h-11"
          :aria-expanded="moreSections"
          @click="moreSections = !moreSections"
        >
          <ChevronDown
            class="size-4 transition-transform"
            :class="{ '-rotate-90': !moreSections }"
            aria-hidden="true"
          />
          Auch in weiteren Abschnitten zeigen
          <span v-if="form.sectionIds.length > 1" class="font-normal text-muted-foreground"
            >({{ form.sectionIds.length - 1 }})</span
          >
        </button>
        <fieldset v-if="moreSections" class="mt-2">
          <legend class="sr-only">Weitere Abschnitte</legend>
          <div class="grid gap-x-6 sm:grid-cols-2">
            <div v-for="o in otherSections" :key="o.id" class="flex min-h-8 items-center gap-2 pointer-coarse:min-h-11">
              <Checkbox
                :id="`abschnitt-${o.id}`"
                :model-value="form.sectionIds.includes(o.id)"
                @update:model-value="toggle(form.sectionIds, o.id, $event === true)"
              />
              <Label :for="`abschnitt-${o.id}`" class="flex-1 self-stretch font-normal">{{ o.name }}</Label>
            </div>
          </div>
        </fieldset>
      </div>
      <fieldset>
        <legend class="mb-2 text-sm font-medium">Ernährung</legend>
        <RadioGroup v-model="diet" class="flex flex-wrap gap-x-6">
          <div v-for="d in diets" :key="d.value" class="flex min-h-8 pointer-coarse:min-h-11 items-center gap-2">
            <RadioGroupItem :id="`diet-${d.value}`" :value="d.value" />
            <Label :for="`diet-${d.value}`" class="flex-1 self-stretch font-normal">{{ d.label }}</Label>
          </div>
        </RadioGroup>
      </fieldset>
    </FormSection>

    <FormSection
      title="Allergene und Zusatzstoffe"
      hint="Pflichtangaben für Online-Bestellungen. Der Shop zeigt sie beim Gericht mit Kürzel."
    >
      <fieldset>
        <legend class="mb-2 text-sm font-medium">Allergene</legend>
        <FoodLabelTiles v-model="form.allergens" :labels="ALLERGENS" id-prefix="allergen" />
      </fieldset>
      <Separator />
      <fieldset>
        <legend class="mb-2 text-sm font-medium">Zusatzstoffe</legend>
        <FoodLabelTiles v-model="form.additives" :labels="ADDITIVES" id-prefix="zusatz" />
      </fieldset>
      <Separator />
      <div class="flex items-start gap-3 rounded-lg bg-muted p-3">
        <Checkbox id="geprueft" v-model="form.allergensChecked" class="mt-0.5" />
        <div class="grid gap-1">
          <Label for="geprueft">Angaben geprüft</Label>
          <p class="text-sm text-muted-foreground">
            Die Auswahl oben ist vollständig, auch wenn nichts angehakt ist. Ohne Häkchen gilt das Gericht als
            „Allergene fehlen“.
          </p>
        </div>
      </div>
    </FormSection>

    <FormSection
      title="Preis und Varianten"
      hint="Varianten sind z. B. Größen. Jede Kombination wird ein eigenes bestellbares Gericht, der Preis ist Grundpreis plus Aufpreise."
    >
      <div class="grid max-w-40 gap-2">
        <Label for="preis">Preis in Euro</Label>
        <Input id="preis" v-model="priceText" inputmode="decimal" required />
      </div>
      <div v-for="(group, g) in form.variants" :key="g" class="space-y-3 rounded-lg border p-4">
        <div class="grid max-w-60 gap-2">
          <Label :for="`gruppe-${g}`">Variante</Label>
          <Input :id="`gruppe-${g}`" v-model="group.group" placeholder="z. B. Größe" />
        </div>
        <div v-for="(option, o) in group.options" :key="o" class="flex flex-wrap items-end gap-2">
          <div class="grid min-w-40 flex-1 gap-2">
            <Label :for="`opt-${g}-${o}`" class="flex-1 self-stretch font-normal">Auswahl</Label>
            <Input :id="`opt-${g}-${o}`" v-model="option.name" placeholder="z. B. Groß 40 cm" />
          </div>
          <div class="grid w-32 gap-2">
            <Label :for="`auf-${g}-${o}`" class="flex-1 self-stretch font-normal">Aufpreis €</Label>
            <Input :id="`auf-${g}-${o}`" v-model="surcharges[g]![o]" inputmode="decimal" />
          </div>
          <Button variant="ghost" size="icon" @click="removeVariantOption(g, o)">
            <X aria-hidden="true" /><span class="sr-only">{{ option.name || "Auswahl" }} entfernen</span>
          </Button>
        </div>
        <Button variant="outline" @click="addVariantOption(g)"><Plus aria-hidden="true" />Auswahl</Button>
      </div>
      <div class="flex flex-wrap items-center gap-3">
        <Button v-if="form.variants.length < 3" variant="outline" @click="addVariantGroup"
          ><Plus aria-hidden="true" />Variante</Button
        >
        <p v-if="form.variants.length" class="text-sm text-muted-foreground">{{ variantCount }} Kombinationen</p>
      </div>
    </FormSection>

    <FormSection title="Extras" hint="Listen, aus denen Gäste beim Bestellen wählen, z. B. Extras oder Beilagen.">
      <fieldset v-if="options.extraGroups.length" class="space-y-2">
        <legend class="mb-2 text-sm font-medium">Extras-Gruppen</legend>
        <p class="text-sm text-muted-foreground">
          Einmal gepflegt, an vielen Gerichten genutzt. Was in einer Gruppe steht, ändern Sie unter
          <NuxtLink to="/speisekarte/extras" class="underline underline-offset-4">Extras-Gruppen</NuxtLink>.
        </p>
        <div v-for="group in options.extraGroups" :key="group.id" class="flex gap-2 py-1">
          <Checkbox
            :id="`gruppe-${group.id}`"
            :model-value="form.extraGroupIds.includes(group.id)"
            :aria-describedby="`gruppe-${group.id}-inhalt`"
            class="mt-0.5"
            @update:model-value="toggle(form.extraGroupIds, group.id, $event === true)"
          />
          <div class="grid gap-1">
            <Label :for="`gruppe-${group.id}`">{{ group.name }}</Label>
            <p :id="`gruppe-${group.id}-inhalt`" class="text-sm text-muted-foreground">
              {{ group.products.length }} Extras<template v-if="group.products.length"
                >: {{ group.products.map((p) => p.name).join(", ") }}</template
              >
            </p>
          </div>
        </div>
      </fieldset>
      <div v-for="(extra, e) in form.extras" :key="e" class="space-y-3 rounded-lg border p-4">
        <div class="flex flex-wrap items-end gap-2">
          <div class="grid min-w-48 flex-1 gap-2">
            <Label :for="`extra-${e}`">Name der Liste</Label>
            <Input :id="`extra-${e}`" v-model="extra.name" />
          </div>
          <Button variant="outline" @click="form.extras.splice(e, 1)">
            Liste entfernen<span class="sr-only">{{ ` ${extra.name}` }}</span>
          </Button>
        </div>
        <button
          type="button"
          class="flex min-h-8 w-full items-center gap-2 text-left text-sm focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none pointer-coarse:min-h-11"
          :aria-expanded="openExtras.has(e)"
          @click="openExtras.has(e) ? openExtras.delete(e) : openExtras.add(e)"
        >
          <ChevronDown
            class="size-4 shrink-0 transition-transform"
            :class="{ '-rotate-90': !openExtras.has(e) }"
            aria-hidden="true"
          />
          <span class="flex-1">
            <span class="font-medium"
              >{{ extra.productIds.length }} von {{ options.extraCandidates.length }} gewählt</span
            >
            <span v-if="extra.productIds.length" class="block text-muted-foreground">{{
              chosenExtras(extra.productIds).join(", ")
            }}</span>
          </span>
        </button>
        <fieldset v-if="openExtras.has(e)">
          <legend class="sr-only">Extras in {{ extra.name }}</legend>
          <div class="grid gap-x-4 sm:grid-cols-2">
            <div
              v-for="c in options.extraCandidates"
              :key="c.id"
              class="flex min-h-8 pointer-coarse:min-h-11 items-center gap-2"
            >
              <Checkbox
                :id="`extra-${e}-${c.id}`"
                :model-value="extra.productIds.includes(c.id)"
                @update:model-value="toggle(extra.productIds, c.id, $event === true)"
              />
              <Label :for="`extra-${e}-${c.id}`" class="flex-1 self-stretch font-normal">{{ c.name }}</Label>
            </div>
          </div>
        </fieldset>
      </div>
      <Button variant="outline" @click="form.extras.push({ id: null, name: 'Extras', productIds: [] })"
        ><Plus aria-hidden="true" />Liste nur für dieses Gericht</Button
      >
    </FormSection>

    <div class="space-y-6">
      <button
        type="button"
        class="flex min-h-11 w-full items-center gap-2 rounded-lg border bg-card px-4 text-left font-medium focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        :aria-expanded="more"
        @click="more = !more"
      >
        <ChevronDown class="size-5 transition-transform" :class="{ '-rotate-90': !more }" aria-hidden="true" />
        Weitere Einstellungen
        <span class="text-sm font-normal text-muted-foreground">Zutaten, Bon, Maße, Google</span>
      </button>
      <div v-show="more" class="space-y-6">
        <FormSection title="Zutaten und Kennzeichnung">
          <ListField
            id="zutaten"
            v-model="form.ingredients"
            label="Zutaten"
            hint="Mit Komma trennen. Gäste können Zutaten abwählen."
            :suggestions="options.ingredients"
          />
          <div v-for="(prop, p) in form.properties" :key="p" class="flex flex-wrap items-end gap-2">
            <div class="grid w-48 gap-2">
              <Label :for="`eig-${p}`" class="flex-1 self-stretch font-normal">Eigenschaft</Label>
              <Input :id="`eig-${p}`" v-model="prop.group" list="gruppen" placeholder="z. B. Küche" />
            </div>
            <div class="min-w-48 flex-1">
              <ListField
                :id="`eigw-${p}`"
                v-model="prop.options"
                label="Werte"
                :suggestions="options.propertyGroups.find((g) => g.name === prop.group)?.options"
              />
            </div>
            <Button variant="ghost" size="icon" @click="form.properties.splice(p, 1)">
              <X aria-hidden="true" /><span class="sr-only">{{ prop.group || "Eigenschaft" }} entfernen</span>
            </Button>
          </div>
          <datalist id="gruppen">
            <option v-for="g in options.propertyGroups" :key="g.name" :value="g.name" />
            <option value="Küche" />
          </datalist>
          <Button variant="outline" @click="form.properties.push({ group: '', options: [] })"
            ><Plus aria-hidden="true" />Eigenschaft</Button
          >
        </FormSection>

        <FormSection title="Bestellung und Bon">
          <div class="flex min-h-8 pointer-coarse:min-h-11 items-center gap-2">
            <Checkbox id="upsell" v-model="form.upsell" />
            <Label for="upsell" class="flex-1 self-stretch font-normal"
              >Vor dem Bestellen als Ergänzung vorschlagen</Label
            >
          </div>
          <fieldset>
            <legend class="mb-2 text-sm font-medium">Auf dem Bon</legend>
            <RadioGroup v-model="form.printType" class="flex flex-wrap gap-x-6">
              <div class="flex min-h-8 pointer-coarse:min-h-11 items-center gap-2">
                <RadioGroupItem id="print-number" value="number" />
                <Label for="print-number" class="flex-1 self-stretch font-normal">Nummer</Label>
              </div>
              <div class="flex min-h-8 pointer-coarse:min-h-11 items-center gap-2">
                <RadioGroupItem id="print-label" value="label" />
                <Label for="print-label" class="flex-1 self-stretch font-normal">Name</Label>
              </div>
            </RadioGroup>
          </fieldset>
          <div class="grid max-w-60 gap-2">
            <Label for="faktor">Braucht länger als üblich</Label>
            <p id="faktor-hint" class="text-sm text-muted-foreground">
              1 = normale Lieferzeit, 2 = doppelt so lang. Gäste sehen die längere Zeit.
            </p>
            <Input
              id="faktor"
              v-model.number="form.deliveryTimeFactor"
              type="number"
              min="1"
              max="10"
              aria-describedby="faktor-hint"
              class="w-24"
            />
          </div>
        </FormSection>

        <FormSection title="Maße und Gewicht">
          <div class="grid gap-4 sm:grid-cols-4">
            <div
              v-for="m in [
                { k: 'width', l: 'Breite (mm)' },
                { k: 'height', l: 'Höhe (mm)' },
                { k: 'length', l: 'Länge (mm)' },
                { k: 'weight', l: 'Gewicht (kg)' },
              ] as const"
              :key="m.k"
              class="grid gap-2"
            >
              <Label :for="`mass-${m.k}`">{{ m.l }}</Label>
              <Input :id="`mass-${m.k}`" v-model="measures[m.k]" inputmode="decimal" />
            </div>
          </div>
        </FormSection>

        <FormSection title="Suche und Suchmaschinen">
          <ListField
            id="tags"
            v-model="form.tags"
            label="Stichwörter (nur intern)"
            hint="Zum Sortieren für Sie selbst, z. B. Klassiker, Neu. Gäste sehen sie nicht."
            :suggestions="options.tags"
          />
          <ListField
            id="suchwoerter"
            v-model="form.searchKeywords"
            label="Andere Schreibweisen"
            hint="Damit Gäste das Gericht in der Suche auch so finden, z. B. Margarita."
          />
          <div class="grid gap-2">
            <Label for="metatitle">Titel bei Google</Label>
            <Input id="metatitle" v-model="form.seo.title" maxlength="255" aria-describedby="metatitle-count" />
            <p id="metatitle-count" class="text-sm text-muted-foreground">
              {{ form.seo.title.length }} von etwa 60 Zeichen
            </p>
          </div>
          <div class="grid gap-2">
            <Label for="metadesc">Beschreibung bei Google</Label>
            <Textarea
              id="metadesc"
              v-model="form.seo.description"
              maxlength="255"
              rows="2"
              aria-describedby="metadesc-count"
            />
            <p id="metadesc-count" class="text-sm text-muted-foreground">
              {{ form.seo.description.length }} von etwa 155 Zeichen
            </p>
          </div>
          <div class="grid gap-2">
            <Label for="keywords">Suchbegriffe für Google (optional)</Label>
            <Input id="keywords" v-model="form.seo.keywords" maxlength="255" />
          </div>
        </FormSection>
      </div>
    </div>

    <div
      class="fixed inset-x-0 bottom-[var(--nav-bottom)] border-t bg-card/95 px-4 py-3 backdrop-blur md:left-64 md:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
    >
      <div class="mx-auto flex max-w-4xl flex-wrap items-center gap-x-4 gap-y-2 md:px-4">
        <Button id="speichern" type="submit" size="lg" class="w-full sm:w-auto" :aria-disabled="saving"
          >Speichern</Button
        >
        <p v-if="dirty && saves.state('dish')?.kind !== 'saving'" class="text-sm font-medium pointer-coarse:text-base">
          Ungespeicherte Änderungen
        </p>
        <SaveStatus :state="saves.state('dish')" />
      </div>
    </div>

    <AlertDialog v-model:open="askLeave">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Änderungen speichern?</AlertDialogTitle>
          <AlertDialogDescription>
            An {{ dish.name }} wurde etwas geändert und noch nicht gespeichert.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Weiter bearbeiten</AlertDialogCancel>
          <AlertDialogAction variant="outline" @click="leave(false)">Nicht speichern</AlertDialogAction>
          <AlertDialogAction @click="leave(true)">Speichern</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </form>
  <div v-else class="space-y-6">
    <div>
      <Button variant="link" class="h-auto px-0 text-muted-foreground" as-child>
        <NuxtLink to="/speisekarte"><ArrowLeft aria-hidden="true" />Zur Speisekarte</NuxtLink>
      </Button>
      <h1 class="mt-1 text-2xl font-semibold">Gericht</h1>
    </div>
    <LoadError :error="dishError ?? optionsError" :retry="retry" />
  </div>
</template>
