<script setup lang="ts">
import { BellRing, CalendarClock, CalendarDays, Clock, Volume2 } from "@lucide/vue";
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
  opening,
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
// the pause switch and the opening hours, in words; both can keep guests from ordering
const card = computed(() => uncertain.value ?? orderingCard(settings.value!, opening.value));
const blocked = computed(() => orderingState.value !== "known");

// The ordering buttons are aria-disabled while blocked, never disabled: so they keep the keyboard focus.
// Only "Bis heute Abend pausieren" goes away, once the shop is paused or today has no service left, and hands its focus
// to the button next to it.
const pauseButton = useTemplateRef("pauseButton");
function handFocusOn({ el }: VNode) {
  if (document.activeElement !== el) return;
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

// chime, vibration and the count on the app icon when a new order comes in, or one for another day is due
const bell = useBell();
const { newOrders, soundOn, needsTap } = useNewOrderAlert(orders, bell);
// and when a guest asks for a table; the number is at "Reservierungen" in the navigation
useNewRequestAlert(bell);
const { requests } = useReservationMode();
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
  const waiting = isWaiting(order) ? { body: { waiting: true } } : {};
  if (await saves.run(order.id, () => api(`/api/orders/${order.id}/print`, { method: "POST", ...waiting }))) {
    saves.set(order.id, null);
    await refreshOrders();
    for (const delay of [6_000, 13_000, 25_000]) setTimeout(pollOrders, delay);
  } else if (isWaiting(order)) {
    // refused, because its receipt does not wait any more: show what is so now
    await refreshOrders();
  }
  printing.value.delete(order.id);
}

/** The error when it was refused or failed, which also shows at the order. */
async function setStatus(order: OrderSummary, status: "fertig" | "storniert"): Promise<unknown> {
  let failure: unknown;
  // what the question said: the server compares it with what is so now (table: server/utils/preorders.ts)
  const body = { status, ...(isWaiting(order) && { waiting: true }) };
  await saves.run(
    order.id,
    () =>
      api(`/api/orders/${order.id}/status`, { method: "POST", body }).catch((error) => {
        failure = error;
        throw error;
      }),
    status === "fertig" ? "Als fertig gemeldet" : "Bestellung storniert",
  );
  await refreshOrders();
  return failure;
}

// cancelling cannot be undone and the guest is waiting: always ask first
const cancelling = ref<OrderSummary | null>(null);
const askCancel = ref(false);
/** why the question comes again */
const changed = ref<string | null>(null);
/** why an order was not cancelled that is no longer in the list, where it would say so itself */
const notCancelled = ref<string | null>(null);
function askToCancel(order: OrderSummary, why: string | null = null) {
  cancelling.value = order;
  changed.value = why;
  notCancelled.value = null;
  askCancel.value = true;
}
// the list went away, after a 403: so does what was asked about it
watch(orders, (list) => {
  if (list) return;
  askCancel.value = false;
  cancelling.value = null;
  notCancelled.value = null;
});
async function confirmCancel() {
  const order = cancelling.value;
  if (!order) return;
  const failure = await setStatus(order, "storniert");
  if (!asksAgain(failure)) return;
  const why = errorMessage(failure);
  saves.set(order.id, { kind: "error", message: `Nicht storniert. ${why}` });
  // only with the order as it is now, else the question would say again what the server has just refused
  if (ordersFailed.value) return;
  const fresh = orders.value?.find((o) => o.id === order.id);
  if (!fresh) notCancelled.value = `Bestellung ${order.number} nicht storniert. ${why}`;
  // done or cancelled by now: nothing left to ask, its card says why
  if (!fresh || isDone(fresh) || askCancel.value) return;
  // the printer or somebody else was faster: the question named a receipt that is not as it said
  saves.set(order.id, null);
  askToCancel(fresh, why);
}

// what is due today is counted above; which list an order is in: table in shared/utils/orderLists.ts
const today = computed(() => (orders.value ?? []).filter(countsToday));
// with what is left from yesterday
const current = computed(() => (orders.value ?? []).filter((o) => !o.preorder?.later));
const waiting = computed(() => current.value.filter(standsBy));
const laterDays = computed(() => {
  const days = new Map<string, { label: string; orders: OrderSummary[] }>();
  // the server has sorted them, the next day first
  for (const order of orders.value ?? []) {
    if (!isForLaterDay(order)) continue;
    const { day, dayLabel: label } = order.preorder!;
    if (!days.has(day)) days.set(day, { label, orders: [] });
    days.get(day)!.orders.push(order);
  }
  return [...days].map(([day, rest]) => ({
    day,
    ...rest,
    // what there is to make
    count: rest.orders.filter((o) => o.status !== "storniert").length,
  }));
});
const isDone = (order: OrderSummary) => order.status === "fertig" || order.status === "storniert";

const GROUPS: { status: OrderStatus; hint: string }[] = [
  { status: "neu", hint: "Noch nicht gedruckt" },
  { status: "in_arbeit", hint: "Bon ist in der Küche" },
  { status: "fertig", hint: "" },
  { status: "storniert", hint: "" },
];
const grouped = computed(() =>
  GROUPS.map((g) => ({
    ...g,
    title: ORDER_STATUS[g.status],
    orders:
      g.status === "neu" ? (orders.value ?? []).filter(isNew) : current.value.filter((o) => o.status === g.status),
  })).filter((g) => g.orders.length || g.status === "neu"),
);
// the two active groups side by side on a wide tablet (kitchen board), the rest below
const active = computed(() => grouped.value.filter((g) => g.status === "neu" || g.status === "in_arbeit"));
const done = computed(() => grouped.value.filter((g) => g.status === "fertig" || g.status === "storniert"));

const maySetPreorders = computed(() => session.value?.loggedIn && session.value.capabilities.includes("hours"));
const multiChannel = computed(() => session.value?.loggedIn && session.value.channels.length > 1);
const revenue = computed(() =>
  today.value.filter((o) => o.status !== "storniert").reduce((sum, o) => sum + o.total, 0),
);
</script>

<template>
  <div class="space-y-6">
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <h1 class="text-2xl font-semibold">Heute</h1>
      <p v-if="orders" class="text-muted-foreground">
        {{ today.length === 1 ? "1 Bestellung" : `${today.length} Bestellungen` }} · {{ euro(revenue) }}
      </p>
    </div>

    <PasskeyHint />

    <section aria-labelledby="annahme">
      <Card
        :class="[
          !orderingOpen && !uncertain && 'border-warning-border bg-warning text-warning-foreground',
          orderingOpen && !uncertain && opening?.open && opening.takesOrders && 'border-success/40',
        ]"
      >
        <CardContent class="space-y-5">
          <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <div class="min-w-0 flex-1 basis-56">
              <h2 id="annahme" class="text-xl font-semibold">
                {{ card.title }}
              </h2>
              <p
                class="wrap-anywhere pointer-coarse:text-base"
                :class="orderingOpen || uncertain ? 'text-muted-foreground' : ''"
              >
                {{ card.hint }}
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
                    orderingOpen ? 'Shop ist pausiert, Gäste können nicht bestellen.' : pauseOverMessage,
                  )
                "
              >
                {{
                  !settings
                    ? "Einen Moment"
                    : orderingOpen
                      ? "Bestellungen pausieren"
                      : opening?.open
                        ? "Shop wieder öffnen"
                        : "Pause beenden"
                }}
              </Button>
              <Button
                v-if="orderingOpen && settings?.canPauseUntilTonight"
                size="lg"
                class="w-full sm:w-auto"
                variant="outline"
                :aria-disabled="blocked"
                @vue:before-unmount="handFocusOn"
                @click="saveSettings({ pauseUntilTonight: true }, 'Shop ist pausiert, die Pause endet von selbst.')"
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
          <!-- who sets it finds it under "Öffnungszeiten" -->
          <p v-if="settings?.preorders && !maySetPreorders" class="flex flex-wrap items-center gap-x-2 font-medium">
            <CalendarDays class="size-4" aria-hidden="true" />Vorbestellungen
            <span class="font-normal text-muted-foreground">{{ settings.preorders }}</span>
          </p>
          <SaveStatus :state="saveState" />
        </CardContent>
      </Card>
    </section>

    <div class="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm pointer-coarse:text-base">
      <div class="flex items-center gap-2">
        <Switch id="ton" v-model="soundOn" />
        <Label for="ton" class="font-normal"
          >Ton bei neuer Bestellung{{ requests === "on" ? " und Tischanfrage" : "" }}</Label
        >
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
    <ErrorAlert :message="notCancelled" />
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
            <OrderCard
              :order="order"
              :now="now"
              :multi-channel="!!multiChannel"
              :printing="printing.has(order.id)"
              :save-state="saves.state(order.id)"
              @print="printNow(order)"
              @finish="setStatus(order, 'fertig')"
              @cancel="askToCancel(order)"
            />
          </li>
        </ul>
      </section>
    </div>

    <section v-if="waiting.length" aria-labelledby="g-vorbestellt" class="space-y-3">
      <h2 id="g-vorbestellt" class="flex flex-wrap items-center gap-x-2 text-lg font-semibold">
        <CalendarClock class="size-5 text-muted-foreground" aria-hidden="true" />
        Vorbestellt für heute <span class="font-normal text-muted-foreground">({{ waiting.length }})</span>
        <span class="text-sm font-normal text-muted-foreground">Der Bon druckt von selbst</span>
      </h2>
      <ul class="grid items-start gap-3 lg:grid-cols-2">
        <li v-for="order in waiting" :key="order.id">
          <OrderCard
            :order="order"
            :now="now"
            :multi-channel="!!multiChannel"
            :printing="printing.has(order.id)"
            :save-state="saves.state(order.id)"
            @print="printNow(order)"
            @finish="setStatus(order, 'fertig')"
            @cancel="askToCancel(order)"
          />
        </li>
      </ul>
    </section>

    <section v-if="laterDays.length" aria-labelledby="g-spaeter" class="space-y-4">
      <h2 id="g-spaeter" class="flex flex-wrap items-center gap-x-2 text-lg font-semibold">
        <CalendarDays class="size-5 text-muted-foreground" aria-hidden="true" />
        Spätere Tage
        <span class="text-sm font-normal text-muted-foreground">Der Bon druckt von selbst, wenn es so weit ist</span>
      </h2>
      <section v-for="day in laterDays" :key="day.day" :aria-labelledby="`t-${day.day}`" class="space-y-3">
        <h3 :id="`t-${day.day}`" class="font-semibold">
          {{ day.label }} <span class="font-normal text-muted-foreground">({{ day.count }})</span>
        </h3>
        <ul class="grid items-start gap-3 lg:grid-cols-2">
          <li v-for="order in day.orders" :key="order.id">
            <OrderDoneCard
              v-if="isDone(order)"
              :order="order"
              :now="now"
              :printing="printing.has(order.id)"
              :save-state="saves.state(order.id)"
              @print="printNow(order)"
            />
            <OrderCard
              v-else
              :order="order"
              :now="now"
              :multi-channel="!!multiChannel"
              :printing="printing.has(order.id)"
              :save-state="saves.state(order.id)"
              @print="printNow(order)"
              @finish="setStatus(order, 'fertig')"
              @cancel="askToCancel(order)"
            />
          </li>
        </ul>
      </section>
    </section>

    <section v-for="group in done" :key="group.status" :aria-labelledby="`g-${group.status}`" class="space-y-3">
      <h2 :id="`g-${group.status}`" class="text-lg font-semibold">
        {{ group.title }} <span class="font-normal text-muted-foreground">({{ group.orders.length }})</span>
      </h2>
      <ul class="grid gap-3 sm:grid-cols-2">
        <li v-for="order in group.orders" :key="order.id">
          <OrderDoneCard
            :order="order"
            :now="now"
            :printing="printing.has(order.id)"
            :save-state="saves.state(order.id)"
            @print="printNow(order)"
          />
        </li>
      </ul>
    </section>

    <AlertDialog v-model:open="askCancel">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Bestellung {{ cancelling?.number }} stornieren?</AlertDialogTitle>
          <AlertDialogDescription>
            <span v-if="changed" class="mb-2 block font-medium text-foreground">{{ changed }}</span>
            {{ cancelling?.customer }} · {{ cancelling && euro(cancelling.total) }}. Das lässt sich nicht rückgängig
            machen.
            <template v-if="cancelling && isWaiting(cancelling)">
              <template v-if="cancelling.printedAt">
                Der Bon ist schon einmal gedruckt und druckt noch einmal ({{ cancelling.receipt!.text }}). Nach dem
                Stornieren druckt er nicht mehr.
              </template>
              <template v-else>
                Noch ist kein Bon gedruckt ({{ cancelling.receipt!.text }}). Nach dem Stornieren druckt auch keiner
                mehr.
              </template>
            </template>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter :class="{ 'sm:flex-col-reverse': cancelling && isWaiting(cancelling) }">
          <AlertDialogCancel>Nicht stornieren</AlertDialogCancel>
          <AlertDialogAction
            v-if="cancelling && isWaiting(cancelling)"
            variant="outline"
            @click="cancelling && printNow(cancelling)"
            >Nicht stornieren, jetzt drucken</AlertDialogAction
          >
          <AlertDialogAction variant="destructive" @click="confirmCancel">Ja, stornieren</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
