<script setup lang="ts">
import {
  CalendarCheck,
  ChevronDown,
  CircleUser,
  Clock,
  ClipboardList,
  LogOut,
  Menu,
  TriangleAlert,
  UtensilsCrossed,
} from "@lucide/vue";
import type { Capability } from "#shared/types/backoffice";

const route = useRoute();
const session = useAuthState();
const stale = useStorefrontStale();
const { picked, elsewhere, error: switchError } = useBranch();
const switchTo = useBranchSwitch();
const guard = useLeaveGuard();
/** counts the questions: the select shows the present branch again meanwhile */
const asked = ref(0);
function pickBranch(id: string) {
  void unsent.value?.();
  if (guard.value?.(() => void switchTo(id))) asked.value++;
  else void switchTo(id);
}
const auth = computed(() => (session.value?.loggedIn ? session.value : null));

// `short` is the label in the bottom bar of phones, where five words must fit in 360 px
const LINKS: { to: string; label: string; short: string; icon: typeof Clock; capability?: Capability }[] = [
  { to: "/", label: "Heute", short: "Heute", icon: ClipboardList, capability: "orders" },
  // only with a reservation book (useReservationMode)
  { to: "/reservierungen", label: "Reservierungen", short: "Tische", icon: CalendarCheck, capability: "reservations" },
  { to: "/speisekarte", label: "Speisekarte", short: "Karte", icon: UtensilsCrossed, capability: "menu" },
  { to: "/oeffnungszeiten", label: "Öffnungszeiten", short: "Zeiten", icon: Clock, capability: "hours" },
  // everyone: own passkeys
  { to: "/zugang", label: "Mein Zugang", short: "Zugang", icon: CircleUser },
];
// the role decides which areas a person sees (Shopware enforces it on top)
const { mode: reservationMode } = useReservationMode();
useReservationModeReads();
useTableRequestReads();
const { count: waiting } = useTableRequests();
const unsent = useUnsent();
const { failure: declineFailure } = useDeclineReport();
// the next person has nothing to do with it
watch(auth, (now, before) => now && !before && (declineFailure.value = null));
const declineFailedIn = computed(() => {
  const channels = auth.value?.channels ?? [];
  const { branch } = declineFailure.value ?? {};
  return branch === auth.value?.channelId ? undefined : channels.find((c) => c.id === branch)?.name;
});
/** requests of guests that nobody has answered yet */
const countOf = (to: string) => (to === "/reservierungen" ? waiting.value : 0);
const links = computed(() =>
  LINKS.filter(
    (l) =>
      (!l.capability || auth.value?.capabilities.includes(l.capability)) &&
      (l.capability !== "reservations" || reservationMode.value === "book"),
  ),
);
// switched off it is no area, but the management must find the switch
const mayStartBook = computed(
  () => reservationMode.value === "off" && auth.value?.capabilities.includes("reservationSetup"),
);
const START_BOOK = "/reservierungen/einstellungen";
// a section stays marked on its sub pages (dish editor, sections)
const isActive = (to: string) => (to === "/" ? route.path === "/" : route.path.startsWith(to));
// two columns only with the sidebar (see template root); the login page is centred
const roleLabel = computed(() => (auth.value?.role === "management" ? "Management" : "Personal"));

// phones: account, branch and appearance sit in a drawer behind "Menü"
const drawer = ref(false);
watch(
  () => route.path,
  () => (drawer.value = false),
);

const thisLogin = useThisLogin();
async function logout() {
  const sameLogin = thisLogin();
  await sendUnsent(unsent.value);
  await $fetch("/api/auth/logout", { method: "POST" });
  // tapped twice: the second answer may come when somebody else is logged in
  if (sameLogin()) await endSession();
}

const branchName = computed(() => auth.value?.channels.find((c) => c.id === auth.value?.channelId)?.name);
/** the picked one at once, as the select says it */
const shownBranch = computed(
  () => auth.value?.channels.find((c) => c.id === (picked.value ?? auth.value?.channelId))?.name,
);
// branch names can be long: the buttons of the notice wrap instead of widening a phone's page
const CHOICE =
  "h-auto min-h-8 w-full max-w-full shrink py-1.5 whitespace-normal wrap-anywhere sm:w-auto pointer-coarse:h-auto pointer-coarse:min-h-12";
/** The choice after another tab has switched the branch; its buttons go away, so the focus moves on. */
function decide(id: string) {
  document.getElementById("inhalt")?.focus({ preventScroll: true });
  void switchTo(id);
}
</script>

<template>
  <div
    class="min-h-dvh"
    :class="{ 'md:grid md:grid-cols-[5.5rem_minmax(0,1fr)] xl:grid-cols-[16rem_minmax(0,1fr)]': auth }"
  >
    <a
      href="#inhalt"
      class="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-card focus:px-4 focus:py-2"
      >Zum Inhalt</a
    >

    <!-- phones: a slim bar with the restaurant and "Menü"; the areas sit in the bottom bar -->
    <header v-if="auth" class="flex items-center justify-between gap-3 border-b bg-card px-4 py-2 md:hidden">
      <p class="truncate text-lg font-semibold">{{ auth.restaurant }}</p>
      <Sheet v-model:open="drawer">
        <SheetTrigger as-child>
          <Button variant="outline"><Menu aria-hidden="true" />Menü</Button>
        </SheetTrigger>
        <SheetContent side="right" class="w-80 max-w-[85vw]">
          <SheetHeader class="pb-2">
            <SheetTitle class="text-lg">{{ auth.name }}</SheetTitle>
            <SheetDescription>{{ auth.restaurant }} · {{ roleLabel }} · {{ auth.username }}</SheetDescription>
          </SheetHeader>
          <div class="space-y-6 px-6">
            <div v-if="auth.channels.length > 1" class="grid gap-2">
              <Label for="filiale">Filiale</Label>
              <NativeSelect
                id="filiale"
                :key="asked"
                class="w-full"
                :model-value="picked ?? auth.channelId"
                @update:model-value="pickBranch(String($event))"
              >
                <option v-for="c in auth.channels" :key="c.id" :value="c.id">{{ c.name }}</option>
              </NativeSelect>
              <ErrorAlert :message="switchError" />
            </div>
            <div class="flex items-center justify-between gap-3">
              <span>Darstellung</span>
              <ColorModeButton />
            </div>
            <Button v-if="mayStartBook" variant="outline" class="w-full" as-child>
              <NuxtLink :to="START_BOOK"><CalendarCheck aria-hidden="true" />Reservierungen einrichten</NuxtLink>
            </Button>
            <InstallAppButton class="w-full" />
            <Button variant="outline" class="w-full" @click="logout"><LogOut aria-hidden="true" />Abmelden</Button>
          </div>
        </SheetContent>
      </Sheet>
    </header>

    <!-- tablets: a rail, so that a page keeps its width; the rest is behind "Menü" as on phones -->
    <header
      v-if="auth"
      data-rail
      class="sticky top-0 hidden h-dvh flex-col gap-4 overflow-y-auto border-r bg-card px-2 py-4 md:flex xl:hidden"
    >
      <img src="/favicon.ico" alt="ShopBite" width="32" height="32" class="mx-auto size-8" />
      <!-- as narrow as the rail is: the name in full lines, and the whole of it is the choice -->
      <div
        v-if="auth.channels.length > 1"
        data-branch
        class="relative flex min-h-14 flex-col items-center justify-center rounded-xl border px-1 py-1.5 text-center text-sm leading-tight font-semibold has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
        :title="shownBranch"
      >
        <span aria-hidden="true" class="line-clamp-3 max-w-full wrap-anywhere hyphens-auto">{{ shownBranch }}</span>
        <ChevronDown class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <select
          :key="asked"
          aria-label="Filiale"
          class="absolute inset-0 size-full cursor-pointer opacity-0"
          :value="picked ?? auth.channelId"
          @change="pickBranch(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="c in auth.channels" :key="c.id" :value="c.id">{{ c.name }}</option>
        </select>
      </div>
      <p
        v-else
        class="line-clamp-3 text-center text-sm leading-tight font-semibold wrap-anywhere hyphens-auto"
        :title="auth.restaurant"
      >
        {{ auth.restaurant }}
      </p>
      <nav aria-label="Bereiche" class="flex-1">
        <ul class="flex flex-col gap-2">
          <li v-for="link in links" :key="link.to">
            <NuxtLink
              :to="link.to"
              class="flex min-h-16 flex-col items-center justify-center gap-1 rounded-xl px-1 text-center text-xs font-medium text-muted-foreground transition-colors hover:bg-muted"
              :class="{ 'bg-accent font-semibold text-accent-foreground': isActive(link.to) }"
              :aria-current="isActive(link.to) ? 'page' : undefined"
            >
              <span class="relative"
                ><component :is="link.icon" class="size-6" aria-hidden="true" /><NavCount
                  :count="countOf(link.to)"
                  class="absolute -top-2 left-3.5" /></span
              >{{ link.short }}<span class="sr-only">{{ link.short === link.label ? "" : ` (${link.label})` }}</span>
            </NuxtLink>
          </li>
        </ul>
      </nav>
      <Button
        variant="ghost"
        class="h-16 flex-col gap-1 rounded-xl px-1 text-xs text-muted-foreground pointer-coarse:h-16 pointer-coarse:gap-1 pointer-coarse:px-1 pointer-coarse:text-xs [&_svg:not([class*=size-])]:size-6"
        aria-haspopup="dialog"
        :aria-expanded="drawer"
        @click="drawer = true"
      >
        <Menu aria-hidden="true" />Menü
      </Button>
    </header>

    <!-- from xl: the sidebar with everything -->
    <header v-if="auth" class="sticky top-0 hidden h-dvh border-r bg-card xl:block">
      <div class="flex h-full flex-col">
        <div class="space-y-3 px-5 py-6">
          <img
            src="/brand/shopbite-logo.svg"
            alt="ShopBite"
            width="324"
            height="103"
            class="mb-5 h-6 w-auto dark:hidden"
          />
          <img
            src="/brand/shopbite-logo-white.svg"
            alt="ShopBite"
            width="324"
            height="103"
            class="mb-5 hidden h-6 w-auto dark:block"
          />
          <div>
            <p class="text-lg font-semibold">{{ auth.restaurant }}</p>
            <p class="text-sm text-muted-foreground">{{ auth.name }} · {{ roleLabel }}</p>
          </div>
          <div v-if="auth.channels.length > 1" class="grid gap-1.5">
            <Label for="filiale-sidebar" class="text-muted-foreground">Filiale</Label>
            <NativeSelect
              id="filiale-sidebar"
              :key="asked"
              class="w-full"
              :model-value="picked ?? auth.channelId"
              @update:model-value="pickBranch(String($event))"
            >
              <option v-for="c in auth.channels" :key="c.id" :value="c.id">{{ c.name }}</option>
            </NativeSelect>
          </div>
        </div>
        <nav aria-label="Bereiche" class="flex-1">
          <ul class="flex flex-col px-3">
            <li v-for="link in links" :key="link.to">
              <NuxtLink
                :to="link.to"
                class="flex min-h-8 items-center gap-3 rounded-lg px-3 text-base font-medium whitespace-nowrap transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none pointer-coarse:min-h-11"
                :class="{ 'bg-accent text-accent-foreground': isActive(link.to) }"
                :aria-current="isActive(link.to) ? 'page' : undefined"
              >
                <component :is="link.icon" class="size-5" aria-hidden="true" />{{ link.label
                }}<NavCount :count="countOf(link.to)" class="ml-auto" />
              </NuxtLink>
            </li>
          </ul>
        </nav>
        <div class="space-y-2 px-3">
          <Button v-if="mayStartBook" variant="ghost" class="w-full justify-start" as-child>
            <NuxtLink :to="START_BOOK"><CalendarCheck aria-hidden="true" />Reservierungen einrichten</NuxtLink>
          </Button>
          <InstallAppButton class="w-full" />
        </div>
        <div class="flex items-center gap-1 p-3">
          <ColorModeButton />
          <Button variant="ghost" class="flex-1 justify-start" @click="logout">
            <LogOut aria-hidden="true" />Abmelden<span class="sr-only"> ({{ auth.username }})</span>
          </Button>
        </div>
      </div>
    </header>

    <main
      id="inhalt"
      tabindex="-1"
      :class="
        route.meta.fills
          ? 'flex w-full flex-col px-3 pt-2 pb-[calc(var(--nav-bottom)+1.5rem)] md:h-dvh md:min-h-[38rem] md:px-4 md:py-4 xl:px-6'
          : 'mx-auto w-full max-w-4xl px-4 pt-6 pb-[calc(var(--nav-bottom)+1.5rem)] md:px-8 md:py-8'
      "
    >
      <OfflineNotice class="mb-4 rounded-lg" />
      <ErrorAlert class="mb-4" :message="switchError" />
      <Alert
        v-if="auth && elsewhere && !picked"
        role="alert"
        class="mb-4 border-warning-border bg-warning text-warning-foreground"
      >
        <TriangleAlert aria-hidden="true" />
        <AlertTitle class="wrap-anywhere">Diese Anmeldung ist jetzt auf „{{ elsewhere.name }}“</AlertTitle>
        <AlertDescription class="text-warning-foreground">
          <p class="wrap-anywhere">
            Die Filiale wurde in einem anderen Fenster gewechselt. Hier steht noch „{{ branchName }}“, darum wird nichts
            gespeichert. Welche Filiale möchten Sie hier bedienen?
          </p>
          <div class="mt-3 flex flex-wrap gap-2">
            <Button size="lg" :class="CHOICE" @click="decide(elsewhere.id)">Zu {{ elsewhere.name }} wechseln</Button>
            <Button size="lg" variant="outline" :class="[CHOICE, 'text-foreground']" @click="decide(auth.channelId)">
              Bei {{ branchName }} bleiben
            </Button>
          </div>
        </AlertDescription>
      </Alert>
      <Alert v-if="declineFailure" role="alert" class="mb-4 border-warning-border bg-warning text-warning-foreground">
        <TriangleAlert aria-hidden="true" />
        <AlertTitle class="wrap-anywhere"
          >{{
            declineFailure.kind === "refused"
              ? "Eine Tischanfrage wurde nicht abgelehnt"
              : "Eine Tischanfrage wurde vielleicht nicht abgelehnt"
          }}<template v-if="declineFailedIn"> („{{ declineFailedIn }}“)</template></AlertTitle
        >
        <AlertDescription class="text-warning-foreground">
          <p>Bitte bei den Anfragen nachsehen, wie sie jetzt steht.</p>
          <div class="mt-3 flex flex-wrap gap-2">
            <Button
              v-if="auth && !declineFailedIn && route.path !== '/reservierungen'"
              size="lg"
              :class="CHOICE"
              as-child
              ><NuxtLink to="/reservierungen" class="no-underline!" @click="declineFailure = null"
                >Zu den Reservierungen</NuxtLink
              ></Button
            >
            <Button size="lg" variant="outline" :class="[CHOICE, 'text-foreground']" @click="declineFailure = null"
              >Verstanden</Button
            >
          </div>
        </AlertDescription>
      </Alert>
      <Alert v-if="stale" role="status" class="mb-4 border-warning-border bg-warning text-warning-foreground">
        <TriangleAlert aria-hidden="true" />
        <AlertTitle>Gespeichert, im Shop eventuell erst später sichtbar</AlertTitle>
        <AlertDescription class="text-warning-foreground">
          Der Shop war gerade nicht erreichbar. Die Änderung ist sicher gespeichert, Gäste sehen sie spätestens morgen.
          Beim nächsten Speichern wird es erneut versucht.
        </AlertDescription>
      </Alert>
      <slot />
    </main>

    <!-- phones: the areas within reach of the thumb -->
    <nav
      v-if="auth"
      aria-label="Bereiche"
      class="fixed inset-x-0 bottom-0 z-40 border-t bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
    >
      <ul class="grid auto-cols-fr grid-flow-col">
        <li v-for="link in links" :key="link.to">
          <NuxtLink
            :to="link.to"
            class="flex h-16 flex-col items-center justify-center gap-1 px-1 text-center text-xs font-medium text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset"
            :class="{ 'text-primary': isActive(link.to) }"
            :aria-current="isActive(link.to) ? 'page' : undefined"
          >
            <span class="relative"
              ><component :is="link.icon" class="size-6" aria-hidden="true" /><NavCount
                :count="countOf(link.to)"
                class="absolute -top-2 left-3.5" /></span
            >{{ link.short }}<span class="sr-only">{{ link.short === link.label ? "" : ` (${link.label})` }}</span>
          </NuxtLink>
        </li>
      </ul>
    </nav>
  </div>
</template>
