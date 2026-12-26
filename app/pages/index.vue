<script setup lang="ts">
import { BellRing, Bike, Clock, MapPin, Phone, Printer, ShoppingBag, Volume2 } from "@lucide/vue";
import type { FetchError } from "ofetch";
import type { VNode } from "vue";
import { isPassing } from "#shared/utils/outage";
import type { OrderStatus, OrderSummary, ShippingMethodLeadTime } from "#shared/types/backoffice";

definePageMeta({ capability: "orders" });
const api = useBackofficeApi();
// feedback where it was tapped, by order id; the ordering card has its own (useOrderingSettings)
const saves = useSaveState();

const session = useAuthState();
const { shown: branch, elsewhere } = useBranch();
const {
  settings,
  state: orderingState,
  loading: loadingSettings,
  save: saveSettings,
  saveState,
} = await useOrderingSettings(branch);
const ordersFailed = ref(false);
const ordersRequest = useAsyncData("orders", async (_app, { signal }): Promise<OrderSummary[]> => {
  // Nuxt drops the result of a read that was overtaken, so it must not touch the message either
  const failed = (is: boolean) => !signal.aborted && (ordersFailed.value = is);
  try {
    const answer = await api<OrderSummary[]>("/api/orders/today", { timeout: 30_000 });
    failed(false);
    return answer;
  } catch (error) {
    failed(true);
    // what is there stays while Shopware is away, but not when this person may not see it any more
    if (orders.value && isPassing((error as FetchError).statusCode)) return orders.value;
    throw error;
  }
});
const { data: orders, pending: loadingOrders, refresh: refreshOrders } = ordersRequest;
await ordersRequest;

// new orders arrive without a reload; the kitchen tablet stays on this page
function pollOrders() {
  // a read that hangs must come to its end, else nobody hears that it failed
  if (!loadingOrders.value) void refreshOrders();
}
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => (timer = setInterval(pollOrders, 20_000)));
onBeforeUnmount(() => clearInterval(timer));

const orderingOpen = computed(() => settings.value?.orderingOpen ?? true);
// what the card says instead of "offen" or "pausiert" while that is not certain (states: useOrderingSettings)
const uncertain = computed(() => {
  const hint = "Gleich steht hier, ob Gäste bestellen können.";
  if (orderingState.value === "unconfirmed") {
    return {
      title: "Shop-Status wird geprüft",
      hint: "Vielleicht ist die Änderung trotzdem angekommen. Der Shop wird noch einmal gefragt. Bleibt das so, bitte die Seite neu laden.",
    };
  }
  if (orderingState.value === "elsewhere") {
    return {
      title: "Andere Filiale aktiv",
      hint: `Diese Anmeldung ist jetzt auf „${elsewhere.value!.name}“. Bitte oben wählen, welche Filiale Sie hier bedienen.`,
    };
  }
  if (settings.value) return null;
  if (orderingState.value === "saving") return { title: "Änderung wird gespeichert", hint };
  if (loadingSettings.value || !branch.value) return { title: "Shop-Status wird geladen", hint };
  return { title: "Shop-Status nicht bekannt", hint: "Bleibt das so, bitte die Seite neu laden." };
});
const blocked = computed(() => orderingState.value !== "known");

// The ordering buttons are aria-disabled while blocked, never disabled: so they keep the keyboard focus.
// Only "Bis heute Abend pausieren" goes away once the shop is paused and hands its focus to "Shop wieder öffnen".
const pauseButton = useTemplateRef("pauseButton");
function handFocusOn({ el }: VNode) {
  if (orderingOpen.value || document.activeElement !== el) return;
  void nextTick(() => pauseButton.value?.$el.focus({ preventScroll: true }));
}

// one time per shipping method of this branch, the usual steps as big buttons
const shippingMethods = computed(() => settings.value?.shippingMethods ?? []);
const anyEditable = computed(() => shippingMethods.value.some((m) => m.editable));
function saveLeadTime(method: ShippingMethodLeadTime, minutes: number) {
  // an unset method may take its default explicitly
  if (isChosen(method, minutes)) return;
  saveSettings(
    { leadTimes: { [method.id]: minutes } },
    `${leadTimeLabel(method.fulfillment)} ${method.name}: ${minutes} Minuten.`,
  );
}

const newOrders = computed(() => (orders.value ?? []).filter((o) => o.status === "neu").length);
// chime, vibration and the count on the app icon when a new order comes in
const { soundOn, needsTap } = useNewOrderAlert(newOrders);
useHead({ title: () => (newOrders.value ? `(${newOrders.value}) Heute` : "Heute") });
// kitchen tablet: the screen stays on while "Heute" is open (per device, on by default on tablets)
const { supported: canKeepAwake, enabled: keepAwake } = useScreenAwake();

// "Jetzt drucken": the order printer polls every 10 s, so look again a few times after a request
const now = ref(Date.now());
let clock: ReturnType<typeof setInterval> | undefined;
onMounted(() => (clock = setInterval(() => (now.value = Date.now()), 10_000)));
onBeforeUnmount(() => clearInterval(clock));
const printing = ref(new Set<string>());

async function printNow(order: OrderSummary) {
  printing.value.add(order.id);
  // the print state next to the button ("Druck angefordert") is the confirmation, only errors show
  if (await saves.run(order.id, () => api(`/api/orders/${order.id}/print`, { method: "POST" }))) {
    saves.set(order.id, null);
    await refreshOrders();
    for (const delay of [6_000, 13_000, 25_000]) setTimeout(pollOrders, delay);
  }
  printing.value.delete(order.id);
}

type PrintState = { label: string; warn: boolean } | null;
function printState(order: OrderSummary): PrintState {
  const requested = order.printRequestedAt ? Date.parse(order.printRequestedAt) : null;
  const printed = order.printedAt ? Date.parse(order.printedAt) : null;
  if (requested && (!printed || printed < requested)) {
    return now.value - requested > 60_000
      ? { label: "Drucker antwortet nicht", warn: true }
      : { label: "Druck angefordert", warn: false };
  }
  return printed ? { label: `Gedruckt um ${time(order.printedAt!)}`, warn: false } : null;
}

async function setStatus(order: OrderSummary, status: "fertig" | "storniert") {
  await saves.run(
    order.id,
    () => api(`/api/orders/${order.id}/status`, { method: "POST", body: { status } }),
    status === "fertig" ? "Als fertig gemeldet" : "Bestellung storniert",
  );
  await refreshOrders();
}

// cancelling cannot be undone and the guest is waiting: always ask first
const cancelling = ref<OrderSummary | null>(null);
const askCancel = ref(false);
function askToCancel(order: OrderSummary) {
  cancelling.value = order;
  askCancel.value = true;
}
// the list went away, after a 403: so does what was asked about it
watch(orders, (list) => {
  if (list) return;
  askCancel.value = false;
  cancelling.value = null;
});
async function confirmCancel() {
  if (cancelling.value) await setStatus(cancelling.value, "storniert");
}

const GROUPS: { status: OrderStatus; title: string; hint: string }[] = [
  { status: "neu", title: "Neu", hint: "Noch nicht gedruckt" },
  { status: "in_arbeit", title: "In Arbeit", hint: "Bon ist in der Küche" },
  { status: "fertig", title: "Fertig", hint: "" },
  { status: "storniert", title: "Storniert", hint: "" },
];
const grouped = computed(() =>
  GROUPS.map((g) => ({
    ...g,
    orders: (orders.value ?? []).filter((o) => o.status === g.status),
  })).filter((g) => g.orders.length || g.status === "neu"),
);
// the two active groups side by side on a wide tablet (kitchen board), the rest below
const active = computed(() => grouped.value.filter((g) => g.status === "neu" || g.status === "in_arbeit"));
const done = computed(() => grouped.value.filter((g) => g.status === "fertig" || g.status === "storniert"));

const multiChannel = computed(() => session.value?.loggedIn && session.value.channels.length > 1);
const revenue = computed(() =>
  (orders.value ?? []).filter((o) => o.status !== "storniert").reduce((sum, o) => sum + o.total, 0),
);
// the dialer wants digits only (and a leading +)
const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, "")}`;
// opens the maps app on phones and tablets
const mapsUrl = (address: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
</script>

<template>
  <div class="space-y-6">
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <h1 class="text-2xl font-semibold">Heute</h1>
      <p v-if="orders" class="text-muted-foreground">
        {{ orders.length === 1 ? "1 Bestellung" : `${orders.length} Bestellungen` }} · {{ euro(revenue) }}
      </p>
    </div>

    <PasskeyHint />

    <section aria-labelledby="annahme">
      <Card
        :class="[
          !orderingOpen && !uncertain && 'border-warning-border bg-warning text-warning-foreground',
          orderingOpen && !uncertain && 'border-success/40',
        ]"
      >
        <CardContent class="space-y-5">
          <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <div class="min-w-0 flex-1 basis-56">
              <h2 id="annahme" class="text-xl font-semibold">
                {{
                  uncertain
                    ? uncertain.title
                    : orderingOpen
                      ? "Shop ist offen"
                      : settings?.pausedUntil
                        ? `Shop pausiert bis ${settings.pausedUntil}`
                        : "Shop pausiert"
                }}
              </h2>
              <p
                class="wrap-anywhere pointer-coarse:text-base"
                :class="orderingOpen || uncertain ? 'text-muted-foreground' : ''"
              >
                {{
                  uncertain
                    ? uncertain.hint
                    : orderingOpen
                      ? "Gäste können online bestellen."
                      : "Gäste sehen die Karte, können aber nicht bestellen."
                }}
                <template v-if="!uncertain && settings?.pausedUntil">Danach öffnet der Shop von selbst.</template>
              </p>
            </div>
            <div class="flex w-full flex-wrap gap-2 sm:w-auto">
              <Button
                ref="pauseButton"
                size="lg"
                class="w-full sm:w-auto"
                :variant="orderingOpen ? 'outline' : 'default'"
                :aria-disabled="blocked"
                @click="
                  saveSettings(
                    { orderingOpen: !orderingOpen },
                    orderingOpen ? 'Shop ist pausiert, Gäste können nicht bestellen.' : 'Shop ist wieder offen.',
                  )
                "
              >
                {{ !settings ? "Einen Moment" : orderingOpen ? "Bestellungen pausieren" : "Shop wieder öffnen" }}
              </Button>
              <Button
                v-if="orderingOpen && settings?.canPauseUntilTonight"
                size="lg"
                class="w-full sm:w-auto"
                variant="outline"
                :aria-disabled="blocked"
                @vue:before-unmount="handFocusOn"
                @click="
                  saveSettings({ pauseUntilTonight: true }, 'Shop ist pausiert und öffnet danach von selbst wieder.')
                "
              >
                Bis heute Abend pausieren
              </Button>
            </div>
          </div>

          <div
            v-for="method in shippingMethods"
            :key="method.id"
            role="group"
            :aria-labelledby="`zeit-${method.id}`"
            class="space-y-2"
          >
            <p :id="`zeit-${method.id}`" class="flex flex-wrap items-center gap-x-2 font-medium">
              <Clock class="size-4" aria-hidden="true" />{{ leadTimeLabel(method.fulfillment) }}
              <span class="font-normal text-muted-foreground">{{ method.name }}</span>
            </p>
            <template v-if="method.editable">
              <div class="flex flex-wrap gap-2">
                <Button
                  v-for="m in leadTimeOptions(method.fulfillment, method.leadTimeMinutes)"
                  :key="m"
                  size="lg"
                  :variant="isChosen(method, m) ? 'default' : 'outline'"
                  :aria-pressed="isChosen(method, m)"
                  :aria-disabled="blocked"
                  class="min-w-20 tabular-nums"
                  @click="saveLeadTime(method, m)"
                >
                  {{ m }} Min.
                </Button>
              </div>
              <p
                v-if="!method.leadTimeMinutesSet"
                class="text-sm text-muted-foreground tabular-nums pointer-coarse:text-base"
              >
                Noch nicht festgelegt, Gäste sehen den Standard ({{ method.leadTimeMinutes }} Min.).
              </p>
            </template>
            <template v-else>
              <p class="tabular-nums">
                {{ method.leadTimeMinutes }} Min.<span v-if="!method.leadTimeMinutesSet" class="text-muted-foreground">
                  (Standard)</span
                >
              </p>
              <p class="text-sm text-muted-foreground pointer-coarse:text-base">{{ SHARED_METHOD_HINT }}</p>
            </template>
          </div>
          <p v-if="anyEditable" class="text-sm text-muted-foreground pointer-coarse:text-base">
            Die Zeit gehört zur Versandart und gilt in jeder Filiale, die sie anbietet.
          </p>
          <SaveStatus :state="saveState" />
        </CardContent>
      </Card>
    </section>

    <div class="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm pointer-coarse:text-base">
      <div class="flex items-center gap-2">
        <Switch id="ton" v-model="soundOn" />
        <Label for="ton" class="font-normal">Ton bei neuer Bestellung</Label>
      </div>
      <p v-if="soundOn && needsTap" role="status" class="flex items-center gap-1.5 text-muted-foreground">
        <Volume2 class="size-4" aria-hidden="true" />Einmal auf die Seite tippen, dann ist der Ton an.
      </p>
      <div v-if="canKeepAwake" class="flex items-center gap-2">
        <Switch id="wach" v-model="keepAwake" />
        <Label for="wach" class="font-normal">Bildschirm bleibt an</Label>
      </div>
    </div>

    <ErrorAlert
      :message="
        ordersFailed
          ? `Die Bestellungen konnten gerade nicht geladen werden${orders ? ', neue fehlen hier vielleicht' : ''}. Es wird alle 20 Sekunden noch einmal versucht.`
          : null
      "
    />
    <div class="grid gap-6 lg:grid-cols-2">
      <section
        v-for="group in active"
        :key="group.status"
        :aria-labelledby="`g-${group.status}`"
        class="space-y-3"
        :class="{ 'lg:col-span-2': active.length === 1 }"
      >
        <h2 :id="`g-${group.status}`" class="flex items-center gap-2 text-lg font-semibold">
          <BellRing
            v-if="group.status === 'neu' && group.orders.length"
            class="size-5 text-primary"
            aria-hidden="true"
          />
          {{ group.title }}
          <span v-if="orders" class="font-normal text-muted-foreground">({{ group.orders.length }})</span>
          <span v-if="group.hint" class="text-sm font-normal text-muted-foreground">· {{ group.hint }}</span>
        </h2>
        <Card v-if="orders && !group.orders.length">
          <CardContent class="text-muted-foreground"
            >Keine neuen Bestellungen. Neue erscheinen hier von selbst.</CardContent
          >
        </Card>
        <ul class="space-y-3">
          <li v-for="order in group.orders" :key="order.id">
            <Card :class="{ 'border-primary/50': order.status === 'neu' }">
              <CardContent class="space-y-3">
                <div class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4">
                  <div class="min-w-0">
                    <p class="text-sm text-muted-foreground pointer-coarse:text-base">
                      {{ time(order.createdAt) }} · Nr. {{ order.number }}
                      <Badge v-if="multiChannel" variant="secondary" class="ml-1">{{ order.channel }}</Badge>
                    </p>
                    <p class="text-lg font-semibold">{{ order.customer }}</p>
                  </div>
                  <div class="text-right">
                    <p class="text-lg font-semibold tabular-nums">{{ euro(order.total) }}</p>
                    <p
                      v-if="order.payment"
                      class="text-sm pointer-coarse:text-base"
                      :class="order.payment.paid ? 'text-success' : ''"
                    >
                      {{
                        order.payment.paid ? `Bezahlt (${order.payment.method})` : `Kassieren: ${order.payment.method}`
                      }}
                    </p>
                  </div>
                </div>

                <p v-if="order.wishedTime" class="flex items-center gap-2 font-medium">
                  <Clock class="size-4 shrink-0" aria-hidden="true" />{{
                    order.mode === "abholung" ? "Abholung" : "Lieferung"
                  }}
                  um
                  {{ order.wishedTime }}
                </p>
                <p class="flex items-center gap-2 pointer-coarse:text-base">
                  <component
                    :is="order.mode === 'abholung' ? ShoppingBag : Bike"
                    class="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <template v-if="order.mode === 'abholung'">Abholung im Restaurant</template>
                  <a
                    v-else-if="order.address"
                    :href="mapsUrl(order.address)"
                    target="_blank"
                    rel="noopener"
                    class="inline-flex min-h-8 items-center gap-1 underline decoration-border underline-offset-4 hover:decoration-foreground pointer-coarse:min-h-11"
                    >{{ order.address }}<MapPin class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><span
                      class="sr-only"
                    >
                      (Karte öffnen)</span
                    ></a
                  >
                  <span v-else>Lieferung, keine Adresse</span>
                </p>
                <p v-if="order.phone" class="flex items-center gap-2 pointer-coarse:text-base">
                  <Phone class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <a
                    :href="telHref(order.phone)"
                    class="inline-flex min-h-8 items-center underline decoration-border underline-offset-4 hover:decoration-foreground pointer-coarse:min-h-11"
                    >{{ order.phone }}<span class="sr-only"> anrufen</span></a
                  >
                </p>

                <ul class="space-y-1 pointer-coarse:text-base">
                  <li v-for="(line, i) in order.lines" :key="i">
                    <span class="font-medium tabular-nums">{{ line.quantity }}×</span> {{ line.label }}
                    <span v-if="line.extras.length" class="text-sm text-muted-foreground"
                      >(+ {{ line.extras.join(", ") }})</span
                    >
                  </li>
                </ul>
                <p v-if="order.comment" class="rounded-lg bg-muted px-3 py-2 pointer-coarse:text-base">
                  <span class="font-medium">Hinweis des Gasts:</span> {{ order.comment }}
                </p>

                <div class="flex flex-wrap items-center gap-2 pt-1">
                  <Button v-if="order.status === 'in_arbeit'" size="lg" @click="setStatus(order, 'fertig')">
                    Fertig<span class="sr-only"> {{ order.number }}</span>
                  </Button>
                  <Button variant="outline" size="lg" :disabled="printing.has(order.id)" @click="printNow(order)">
                    <Printer aria-hidden="true" />Jetzt drucken<span class="sr-only"> {{ order.number }}</span>
                  </Button>
                  <span
                    v-if="printState(order)"
                    class="text-sm pointer-coarse:text-base"
                    :class="printState(order)!.warn ? 'font-medium text-destructive' : 'text-muted-foreground'"
                    >{{ printState(order)!.label }}</span
                  >
                  <!-- kept apart from "Jetzt drucken" so a slip does not cancel -->
                  <Button variant="destructive" class="ml-auto" @click="askToCancel(order)">
                    Stornieren<span class="sr-only"> {{ order.number }}</span>
                  </Button>
                </div>
                <SaveStatus :state="saves.state(order.id)" />
              </CardContent>
            </Card>
          </li>
        </ul>
      </section>
    </div>

    <section v-for="group in done" :key="group.status" :aria-labelledby="`g-${group.status}`" class="space-y-3">
      <h2 :id="`g-${group.status}`" class="text-lg font-semibold">
        {{ group.title }} <span class="font-normal text-muted-foreground">({{ group.orders.length }})</span>
      </h2>
      <ul class="grid gap-3 sm:grid-cols-2">
        <li v-for="order in group.orders" :key="order.id">
          <Card class="text-muted-foreground">
            <CardContent class="space-y-1">
              <div class="flex flex-wrap items-baseline justify-between gap-2">
                <p class="font-medium text-foreground">{{ order.customer }}</p>
                <p class="tabular-nums">{{ euro(order.total) }}</p>
              </div>
              <p class="text-sm">
                {{ time(order.createdAt) }} · Nr. {{ order.number }} · {{ order.lines.length }} Positionen
              </p>
              <div v-if="order.status !== 'storniert'" class="flex flex-wrap items-center gap-2 pt-1">
                <Button variant="outline" :disabled="printing.has(order.id)" @click="printNow(order)">
                  <Printer aria-hidden="true" />Nochmal drucken<span class="sr-only"> {{ order.number }}</span>
                </Button>
                <span v-if="printState(order)" class="text-sm">{{ printState(order)!.label }}</span>
              </div>
              <SaveStatus :state="saves.state(order.id)" />
            </CardContent>
          </Card>
        </li>
      </ul>
    </section>

    <AlertDialog v-model:open="askCancel">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Bestellung {{ cancelling?.number }} stornieren?</AlertDialogTitle>
          <AlertDialogDescription>
            {{ cancelling?.customer }} · {{ cancelling && euro(cancelling.total) }}. Das lässt sich nicht rückgängig
            machen.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Nicht stornieren</AlertDialogCancel>
          <AlertDialogAction variant="destructive" @click="confirmCancel">Ja, stornieren</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
