<script setup lang="ts">
import { ArrowLeft, Plus, Settings2 } from "@lucide/vue";
import type { DiningRoom, DiningTable, RoomPlan } from "#shared/types/backoffice";

/**
 * Rooms and tables. Each is changed in a sheet and saved at once, as the whole plan with the `revision` read last.
 *
 * | answer                        | what happens                                                                           |
 * | ----------------------------- | -------------------------------------------------------------------------------------- |
 * | saved                         | the sheet closes, or stays for the next table ("Speichern und nächster Tisch")         |
 * | somebody else was faster      | the present plan is shown, the sheet keeps what was typed; saving again changes it there |
 * | the table has reservations    | the sheet says so and offers to switch it off instead                                  |
 * | "Fertig"                      | saves what was typed; after a failure it is "Nicht speichern" and closes               |
 * | no answer                     | the sheet stays; the same again changes nothing twice, because the page makes the ids  |
 */
definePageMeta({ capability: "reservationSetup" });
useHead({ title: "Räume und Tische" });
const api = useBranchApi();
const { data: plan, error, refresh } = await useBranchData<RoomPlan>("reservation-tables", "/api/reservations/tables");
const isOff = computed(() => {
  const cause = (error.value as { cause?: unknown } | null | undefined)?.cause ?? error.value;
  return ["off", "missing"].includes(refusalOf(cause)?.reason ?? "");
});
const count = computed(() => plan.value?.rooms.reduce((sum, r) => sum + r.tables.length, 0) ?? 0);
/** the book has just been switched on: the way on stands at the end of the page */
const isFirstSetup = ref(false);
watch(plan, (now) => now && !count.value && (isFirstSetup.value = true), { immediate: true });

type TableForm = DiningTable & { kind: "table"; roomId: string; position: number; isNew: boolean };
type RoomForm = Omit<DiningRoom, "tables"> & { kind: "room"; position: number; isNew: boolean };
const form = ref<TableForm | RoomForm | null>(null);
const saving = ref(false);
const problem = ref<string | null>(null);
const saved = ref<string | null>(null);
const upcoming = ref(0);
/** it cannot be deleted, so switching it off is what helps */
const inUse = ref(false);
/** also when it is the value that stood there */
let isTyped = false;

function openForm(next: TableForm | RoomForm, reservations = 0) {
  form.value = next;
  isTyped = false;
  upcoming.value = reservations;
  problem.value = null;
  saved.value = null;
  inUse.value = false;
}
const rooms = computed(() => plan.value?.rooms ?? []);
const roomName = computed(() => {
  const now = form.value;
  return now?.kind === "table" ? rooms.value.find((r) => r.id === now.roomId)?.name : "";
});
const tablesOf = (roomId: string) => rooms.value.find((r) => r.id === roomId)?.tables ?? [];

const newRoom = () =>
  openForm({
    kind: "room",
    id: randomId(),
    name: rooms.value.length ? "" : "Gastraum",
    active: true,
    position: rooms.value.length,
    isNew: true,
  });
const editRoom = (room: DiningRoom, position: number) =>
  openForm({ kind: "room", id: room.id, name: room.name, active: room.active, position, isNew: false });
function newTable(roomId: string) {
  // the next one is mostly like the last
  const last = tablesOf(roomId).at(-1);
  openForm({
    kind: "table",
    id: randomId(),
    name: nextName(rooms.value, last?.name ?? rooms.value.flatMap((r) => r.tables).at(-1)?.name),
    minPeople: last?.minPeople ?? 1,
    maxPeople: last?.maxPeople ?? 4,
    active: true,
    roomId,
    position: tablesOf(roomId).length,
    isNew: true,
  });
}
const editTable = (table: DiningTable & { upcoming: number }, roomId: string, position: number) => {
  const { id, name, minPeople, maxPeople, active } = table;
  openForm({ kind: "table", id, name, minPeople, maxPeople, active, roomId, position, isNew: false }, table.upcoming);
};
/** in the room it goes to; the table itself does not count */
const places = computed(() => {
  if (!form.value) return 0;
  const { kind, id } = form.value;
  const others = kind === "room" ? rooms.value : tablesOf(form.value.roomId);
  return others.filter((o) => o.id !== id).length + 1;
});
function moveToRoom(roomId: string) {
  if (form.value?.kind !== "table") return;
  form.value.roomId = roomId;
  form.value.position = places.value - 1;
}

/** The change is made to the plan of now, whatever that is by then. */
async function put(change: (rooms: DiningRoom[]) => DiningRoom[], done: string): Promise<boolean> {
  if (saving.value || !plan.value) return false;
  saving.value = true;
  problem.value = null;
  saved.value = null;
  try {
    const body = { revision: plan.value.revision, rooms: change(plainRooms(plan.value)) };
    plan.value = await api<RoomPlan>("/api/reservations/setup/tables", { method: "PUT", body, timeout: 30_000 });
    saved.value = done;
    return true;
  } catch (e) {
    const refusal = refusalOf(e);
    if (refusal?.plan) plan.value = refusal.plan;
    inUse.value = refusal?.reason === "tableInUse";
    problem.value = errorMessage(e);
    return false;
  } finally {
    saving.value = false;
  }
}

async function save(next = false) {
  const now = form.value;
  if (!now) return;
  if (!now.name.trim()) {
    problem.value = "Bitte einen Namen eintragen.";
    return;
  }
  if (now.kind === "room") {
    const { id, name, active, position } = now;
    if (!(await put((all) => withRoom(all, { id, name: name.trim(), active }, position), `${name.trim()} gespeichert`)))
      return;
    form.value = null;
    // a room without a table is of no use yet
    if (now.isNew) newTable(id);
    return;
  }
  const { id, name, active, roomId, position } = now;
  const [minPeople, maxPeople] = [Number(now.minPeople), Number(now.maxPeople)];
  if (minPeople > maxPeople) {
    problem.value = "„Von“ darf nicht größer sein als „bis“.";
    return;
  }
  if (!rooms.value.some((r) => r.id === roomId)) {
    problem.value = "Diesen Raum gibt es nicht mehr. Bitte einen anderen wählen.";
    return;
  }
  const table = { id, name: name.trim(), minPeople, maxPeople, active };
  if (!(await put((all) => withTable(all, table, roomId, position), `${tablesLabel([table])} gespeichert`))) return;
  if (!next) {
    form.value = null;
    return;
  }
  const said = saved.value;
  newTable(roomId);
  saved.value = said;
  await nextTick();
  document.getElementById("tisch-name")?.focus();
}
/** "Fertig": a table that was typed is not lost */
function finish() {
  if (problem.value || !isTyped) form.value = null;
  else void save();
}
const switchOffInstead = () => {
  if (form.value) form.value.active = false;
  void save();
};

const label = (of: TableForm | RoomForm) => (of.kind === "table" ? tablesLabel([of]) : of.name);
const asked = ref(false);
async function remove() {
  const now = form.value;
  if (!now) return;
  const gone = await put(
    (all) => (now.kind === "room" ? withoutRoom(all, now.id) : withoutTable(all, now.id)),
    `${label(now)} gelöscht`,
  );
  if (gone) form.value = null;
}
</script>

<template>
  <div class="max-w-3xl space-y-6 [&_:is(a,button)]:scroll-mt-28">
    <div class="space-y-1">
      <Button variant="ghost" size="touch-sm" class="-ml-3" as-child>
        <NuxtLink to="/reservierungen"><ArrowLeft aria-hidden="true" />Reservierungen</NuxtLink>
      </Button>
      <div class="flex flex-wrap items-center justify-between gap-x-3">
        <h1 class="text-2xl font-semibold">Räume und Tische</h1>
        <Button variant="ghost" size="touch-sm" class="-mx-3 text-muted-foreground" as-child>
          <NuxtLink to="/reservierungen/einstellungen"><Settings2 aria-hidden="true" />Einstellungen</NuxtLink>
        </Button>
      </div>
      <p v-if="count" class="text-base text-muted-foreground">
        Bei gleich gut passenden Tischen schlägt die Reservierung den vor, der hier weiter vorne steht.
      </p>
    </div>

    <Card v-if="isOff">
      <CardContent class="space-y-3 text-base">
        <p>Tische lassen sich eintragen, sobald die Reservierungen eingeschaltet sind.</p>
        <Button size="lg" as-child
          ><NuxtLink to="/reservierungen/einstellungen">Reservierungen einschalten</NuxtLink></Button
        >
      </CardContent>
    </Card>
    <LoadError v-else-if="!plan" :error="error" :retry="refresh" />

    <template v-else>
      <p
        role="status"
        :class="
          saved &&
          'sticky top-2 z-20 rounded-lg border border-success/50 bg-card px-4 py-2 text-base font-medium text-success'
        "
      >
        {{ saved }}
      </p>
      <Card v-if="!rooms.length">
        <CardContent class="space-y-4 text-base">
          <h2 class="text-xl font-semibold">Noch kein Tisch</h2>
          <p>Beginnen Sie mit dem Raum, in dem die meisten Gäste sitzen. Danach kommen seine Tische.</p>
          <Button size="lg" class="w-full sm:w-auto" @click="newRoom"
            ><Plus aria-hidden="true" />Ersten Raum anlegen</Button
          >
        </CardContent>
      </Card>

      <section v-for="(room, r) in rooms" :key="room.id" :aria-labelledby="`raum-${room.id}`" class="space-y-2">
        <div class="flex items-center justify-between gap-3">
          <h2 :id="`raum-${room.id}`" class="text-lg font-semibold wrap-anywhere">
            {{ room.name }}
            <span v-if="!room.active" class="font-normal text-muted-foreground">(ausgeschaltet)</span>
          </h2>
          <Button variant="outline" size="touch-sm" class="bg-card" @click="editRoom(room, r)"
            >Raum ändern<span class="sr-only">, {{ room.name }}</span></Button
          >
        </div>
        <ul class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          <li v-for="(table, t) in room.tables" :key="table.id" class="flex">
            <button
              type="button"
              class="flex min-h-16 w-full cursor-pointer flex-col justify-center rounded-xl border bg-card px-3.5 py-2 text-left transition-colors hover:bg-muted"
              :class="{ 'border-dashed bg-transparent text-muted-foreground': !table.active }"
              @click="editTable(table, room.id, t)"
            >
              <span class="text-lg leading-tight font-semibold wrap-anywhere">{{ tableTitle(table) }}</span>
              <span class="text-sm text-muted-foreground"
                >{{ seatsLabel(table) }} Pers.{{ table.active ? "" : ", ausgeschaltet" }}</span
              >
              <span class="sr-only">ändern</span>
            </button>
          </li>
          <li class="flex">
            <button
              type="button"
              class="flex min-h-16 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-input px-2 text-[0.9375rem] font-medium transition-colors hover:bg-muted"
              @click="newTable(room.id)"
            >
              <Plus class="size-5" aria-hidden="true" />Tisch hinzufügen<span class="sr-only"> in {{ room.name }}</span>
            </button>
          </li>
        </ul>
      </section>
      <div v-if="rooms.length" class="flex flex-wrap gap-2">
        <Button variant="outline" size="touch" class="bg-card" @click="newRoom"
          ><Plus aria-hidden="true" />Raum hinzufügen</Button
        >
        <Button v-if="isFirstSetup && count" size="touch" as-child>
          <NuxtLink to="/reservierungen">Zu den Reservierungen</NuxtLink>
        </Button>
      </div>
    </template>

    <Sheet :open="!!form" @update:open="$event || (form = null)">
      <SheetContent :show-close-button="false" class="w-full overflow-y-auto data-[side=right]:w-full sm:max-w-md">
        <template v-if="form">
          <SheetHeader>
            <SheetTitle class="text-xl font-semibold"
              >{{ form.kind === "table" ? "Tisch" : "Raum" }} {{ form.isNew ? "hinzufügen" : "ändern" }}</SheetTitle
            >
            <SheetDescription class="text-base">{{
              form.kind === "table"
                ? `${roomName ? `Im Raum „${roomName}“. ` : ""}${upcoming ? `${upcoming === 1 ? "1 Reservierung kommt" : `${upcoming} Reservierungen kommen`} noch an diesen Tisch.` : ""}`
                : "Zum Beispiel Gastraum oder Nebenzimmer."
            }}</SheetDescription>
          </SheetHeader>
          <form class="space-y-5 px-6 pb-6 pointer-coarse:text-base" @input="isTyped = true" @submit.prevent="save()">
            <p role="status" :class="saved && 'rounded-lg bg-success/5 px-4 py-2 text-base font-medium text-success'">
              {{ saved }}
            </p>
            <div class="space-y-2">
              <Label for="tisch-name" class="text-base">Name</Label>
              <Input id="tisch-name" v-model="form.name" required maxlength="64" autocomplete="off" />
              <p v-if="form.kind === 'table'" class="text-sm text-muted-foreground">
                Nur Nummer oder Kürzel, zum Beispiel 7 oder K2. „Tisch“ steht in der Reservierung schon davor.
              </p>
            </div>
            <fieldset v-if="form.kind === 'table'" class="space-y-2">
              <legend class="text-base font-medium">Für wie viele Personen?</legend>
              <div class="flex items-center gap-2 text-base">
                <Label for="tisch-von" class="font-normal">Von</Label>
                <Input
                  id="tisch-von"
                  v-model="form.minPeople"
                  type="number"
                  inputmode="numeric"
                  min="1"
                  max="500"
                  required
                  class="w-20"
                />
                <Label for="tisch-bis" class="font-normal">bis</Label>
                <Input
                  id="tisch-bis"
                  v-model="form.maxPeople"
                  type="number"
                  inputmode="numeric"
                  min="1"
                  max="500"
                  required
                  class="w-20"
                />
              </div>
              <p class="text-sm text-muted-foreground">
                Weniger Personen bekommen ihn nicht vorgeschlagen. Mit „Von 1“ ist er für alle da.
              </p>
            </fieldset>
            <div v-if="form.kind === 'table' && rooms.length > 1" class="space-y-2">
              <Label for="tisch-raum" class="text-base">Raum</Label>
              <NativeSelect
                id="tisch-raum"
                class="w-full"
                :model-value="form.roomId"
                @update:model-value="moveToRoom(String($event))"
              >
                <option v-for="room in rooms" :key="room.id" :value="room.id">{{ room.name }}</option>
              </NativeSelect>
            </div>
            <div v-if="places > 1" class="space-y-2">
              <Label for="tisch-platz" class="text-base">Reihenfolge</Label>
              <NativeSelect id="tisch-platz" v-model="form.position" class="w-full">
                <option v-for="n in places" :key="n" :value="n - 1">
                  {{ n }}{{ n === 1 ? " (ganz vorne)" : n === places ? " (ganz hinten)" : "" }}
                </option>
              </NativeSelect>
            </div>
            <div class="flex items-center justify-between gap-3">
              <Label for="tisch-aktiv" class="text-base font-normal"
                >Nimmt neue Reservierungen an{{ form.kind === "room" ? ", mit allen Tischen" : "" }}</Label
              >
              <Switch id="tisch-aktiv" v-model="form.active" @update:model-value="isTyped = true" />
            </div>
            <ErrorAlert :message="problem" />
            <Button v-if="inUse" size="lg" class="w-full" @click="switchOffInstead">Stattdessen ausschalten</Button>
            <div class="flex flex-col gap-2">
              <Button
                v-if="form.kind === 'table' && form.isNew"
                type="submit"
                size="lg"
                :aria-disabled="saving"
                @click.prevent="save(true)"
                >Speichern und nächster Tisch</Button
              >
              <Button
                :type="form.kind === 'table' && form.isNew ? 'button' : 'submit'"
                size="lg"
                :variant="form.kind === 'table' && form.isNew ? 'outline' : 'default'"
                :aria-disabled="saving"
                @click="form.kind === 'table' && form.isNew && save()"
                >Speichern</Button
              >
              <Button
                v-if="form.isNew && form.kind === 'table'"
                size="lg"
                variant="outline"
                :aria-disabled="saving"
                @click="saving || finish()"
                >{{ problem ? "Nicht speichern" : "Fertig" }}</Button
              >
              <Button v-else size="lg" variant="outline" @click="form = null">Abbrechen</Button>
              <Button v-if="!form.isNew" size="lg" variant="destructive" class="mt-4" @click="asked = true">
                {{ form.kind === "table" ? "Tisch löschen" : "Raum mit seinen Tischen löschen" }}
              </Button>
            </div>
          </form>
        </template>
      </SheetContent>
    </Sheet>

    <AlertDialog v-model:open="asked">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{{ form && label(form) }} löschen?</AlertDialogTitle>
          <AlertDialogDescription>
            {{ form?.kind === "room" ? "Auch alle Tische in diesem Raum. " : "" }}Das lässt sich nicht rückgängig
            machen. Soll er nur eine Zeit lang nichts annehmen, schalten Sie ihn aus.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Behalten</AlertDialogCancel>
          <AlertDialogAction variant="destructive" @click="remove">Ja, löschen</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
