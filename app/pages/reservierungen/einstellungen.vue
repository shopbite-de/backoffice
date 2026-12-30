<script setup lang="ts">
import { ArrowLeft, Plus, TriangleAlert, X } from "@lucide/vue";
import type { ReservationSettings, RoomPlan, VisitDuration } from "#shared/types/backoffice";

/** How the branch keeps its reservation book: on or off, the length of a visit, when guest data goes. */
definePageMeta({ capability: "reservationSetup" });
useHead({ title: "Reservierungen einrichten" });
const api = useBranchApi();
const saves = useSaveState();
const { current } = useBranch();
const branch = current.value;
const { put } = useReservationMode();

const { data, error, refresh } = await useBranchData<ReservationSettings>(
  "reservation-settings",
  "/api/reservations/settings",
);
watch(data, (now) => now && put(branch, now.mode, now.deletionOverdue), { immediate: true });

// what is typed stays as it is until it is saved or the page is opened again
const steps = ref<{ upToPeople: number | null; minutes: number }[]>([]);
const days = ref<number | string>(30);
const fill = (settings: ReservationSettings) => {
  steps.value = settings.durations.map((d) => ({ ...d }));
  days.value = settings.deleteAfterDays;
};
const stop = watch(
  data,
  (now) => {
    if (!now) return;
    fill(now);
    void nextTick(() => stop());
  },
  { immediate: true },
);

const save = (key: string, body: object, done: string) =>
  saves.run(
    key,
    async () => {
      data.value = await api<ReservationSettings>("/api/reservations/setup/settings", {
        method: "PATCH",
        body,
        timeout: 30_000,
      });
    },
    done,
  );

const busy = ref(false);
async function switchOn() {
  if (busy.value) return;
  busy.value = true;
  const ok = await save("mode", { mode: "book" }, "Reservierungen sind an");
  if (ok) {
    // the first time there is nothing to reserve yet
    const plan = await api<RoomPlan>("/api/reservations/tables").catch(() => null);
    if (plan && !plan.rooms.some((r) => r.tables.length)) await navigateTo("/reservierungen/tische");
  }
  busy.value = false;
}
const askOff = ref(false);
const switchOff = () => save("mode", { mode: "off" }, "Reservierungen sind aus");

const MINUTES = Array.from({ length: 48 }, (_, i) => (i + 1) * 15);
const minutesFor = (step: VisitDuration) =>
  MINUTES.includes(step.minutes) ? MINUTES : [...MINUTES, step.minutes].sort((a, b) => a - b);
function addStep() {
  const [before, last] = steps.value.slice(-2);
  const from = steps.value.length > 1 ? before!.upToPeople! : 0;
  const minutes = (last ?? before)!.minutes;
  steps.value.splice(steps.value.length - 1, 0, { upToPeople: Number(from) + 2, minutes });
}
const saveDurations = () =>
  save(
    "durations",
    {
      durations: steps.value.map((s) => ({
        upToPeople: s.upToPeople === null ? null : Number(s.upToPeople),
        minutes: Number(s.minutes),
      })),
    },
    "Gespeichert, gilt für neue Reservierungen",
  );
</script>

<template>
  <div class="max-w-2xl space-y-6">
    <div class="space-y-1">
      <Button v-if="data?.mode === 'book'" variant="ghost" size="touch-sm" class="-ml-3" as-child>
        <NuxtLink to="/reservierungen"><ArrowLeft aria-hidden="true" />Reservierungen</NuxtLink>
      </Button>
      <h1 class="text-2xl font-semibold">Reservierungen einrichten</h1>
    </div>

    <LoadError v-if="!data" :error="error" :retry="refresh" />
    <Card v-else-if="data.mode === 'missing'">
      <CardContent class="text-base"
        >Für Reservierungen ist eine neuere Version des ShopBite-Plugins nötig.</CardContent
      >
    </Card>

    <Card v-else-if="data.mode === 'off'">
      <CardContent class="space-y-5 text-base">
        <div class="space-y-1">
          <h2 class="text-xl font-semibold">Das Reservierungsbuch ist aus</h2>
          <p>
            Ihr Personal trägt Reservierungen vom Telefon hier ein, statt ins Buch neben der Kasse. Gäste sehen davon
            nichts.
          </p>
        </div>
        <ol class="list-decimal space-y-1 pl-5">
          <li>Einschalten</li>
          <li>Räume und Tische eintragen</li>
          <li>Erste Reservierung eintragen</li>
        </ol>
        <Button size="touch" class="w-full sm:w-auto" :aria-disabled="busy" @click="switchOn"
          >Reservierungen einschalten</Button
        >
        <SaveStatus :state="saves.state('mode')" />
      </CardContent>
    </Card>

    <template v-else>
      <div
        v-if="data.deletionOverdue"
        role="alert"
        class="flex items-start gap-2 rounded-lg border border-warning-border bg-warning px-4 py-3 text-base text-warning-foreground"
      >
        <TriangleAlert class="mt-1 size-4 shrink-0" aria-hidden="true" />
        <p>
          <strong class="font-semibold">Alte Reservierungen werden gerade nicht gelöscht.</strong>
          {{ data.lastDeletion ? `Zuletzt lief das Löschen am ${data.lastDeletion}.` : "Es ist noch nie gelaufen." }}
          Bitte geben Sie der Person Bescheid, die Ihren Shop technisch betreut: Die geplanten Aufgaben von Shopware
          laufen nicht.
        </p>
      </div>

      <FormSection
        title="Wie lange bleiben Ihre Gäste?"
        hint="So lange ist ein Tisch vergeben. Eine Änderung gilt für neue Reservierungen, und wenn sich die Personenzahl ändert."
      >
        <form class="space-y-4" @submit.prevent="saveDurations">
          <ul class="space-y-3">
            <li v-for="(s, i) in steps" :key="i" class="flex items-center gap-2 text-base">
              <template v-if="s.upToPeople !== null">
                <Label :for="`bis-${i}`" class="w-7 text-base font-normal">Bis</Label>
                <Input
                  :id="`bis-${i}`"
                  v-model="s.upToPeople"
                  type="number"
                  inputmode="numeric"
                  min="1"
                  max="500"
                  required
                  class="h-11 w-12 bg-card text-base sm:w-20 md:text-base"
                />
                <span>Pers<span class="sm:hidden">.</span><span class="max-sm:sr-only">onen</span></span>
              </template>
              <span v-else>{{ steps.length > 1 ? "Größere Gruppen" : "Alle" }}</span>
              <span class="flex-1" />
              <Label :for="`dauer-${i}`" class="sr-only"
                >Dauer {{ s.upToPeople === null ? "für größere Gruppen" : `bis ${s.upToPeople} Personen` }}</Label
              >
              <NativeSelect
                :id="`dauer-${i}`"
                v-model="s.minutes"
                class="w-[9.25rem] sm:w-44 max-sm:[&_select]:pr-6 [&_select]:h-11 [&_select]:bg-card [&_select]:text-base"
              >
                <option v-for="m in minutesFor(s)" :key="m" :value="m">{{ minutesLabel(m) }}</option>
              </NativeSelect>
              <Button
                v-if="s.upToPeople !== null"
                variant="ghost"
                size="touch-icon"
                class="max-sm:-mr-3"
                @click="steps.splice(i, 1)"
              >
                <X aria-hidden="true" /><span class="sr-only">Stufe bis {{ s.upToPeople }} Personen entfernen</span>
              </Button>
              <span v-else class="w-11 max-sm:-mr-3" />
            </li>
          </ul>
          <Button v-if="steps.length < 10" variant="outline" size="touch-sm" @click="addStep">
            <Plus aria-hidden="true" />Stufe hinzufügen
          </Button>
          <div class="flex flex-wrap items-center gap-3">
            <Button type="submit" size="touch">Dauer speichern</Button>
            <SaveStatus :state="saves.state('durations')" />
          </div>
        </form>
      </FormSection>

      <FormSection
        title="Wann werden Gästedaten gelöscht?"
        hint="Name, Telefonnummer und Notiz verschwinden so viele Tage nach dem Besuch von selbst."
      >
        <form class="space-y-4" @submit.prevent="save('days', { deleteAfterDays: Number(days) }, 'Gespeichert')">
          <div class="flex items-center gap-2 text-base">
            <Label for="tage" class="text-base font-normal">Nach</Label>
            <Input
              id="tage"
              v-model="days"
              type="number"
              inputmode="numeric"
              min="1"
              max="365"
              required
              class="h-11 w-20 bg-card text-base md:text-base"
            />
            <span>Tagen</span>
          </div>
          <p class="text-sm text-muted-foreground">
            Nennen Sie diese Frist auch in Ihrer Datenschutzerklärung.
            <template v-if="!data.deletionOverdue">
              {{ data.lastDeletion ? `Zuletzt gelöscht: ${data.lastDeletion}.` : "Das Löschen läuft einmal am Tag." }}
            </template>
          </p>
          <div class="flex flex-wrap items-center gap-3">
            <Button type="submit" size="touch">Frist speichern</Button>
            <SaveStatus :state="saves.state('days')" />
          </div>
        </form>
      </FormSection>

      <FormSection
        title="Reservierungsbuch ausschalten"
        hint="Tische und Reservierungen bleiben gespeichert, das Personal sieht sie nicht mehr."
      >
        <div class="flex flex-wrap items-center gap-3">
          <Button size="touch" variant="outline" @click="askOff = true">Reservierungen ausschalten</Button>
          <SaveStatus :state="saves.state('mode')" />
        </div>
      </FormSection>
    </template>

    <AlertDialog v-model:open="askOff">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Reservierungen ausschalten?</AlertDialogTitle>
          <AlertDialogDescription>
            Das Personal sieht dann keine Reservierungen mehr, auch nicht die von heute. Es geht nichts verloren, Sie
            können sie jederzeit wieder einschalten.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Eingeschaltet lassen</AlertDialogCancel>
          <AlertDialogAction variant="destructive" @click="switchOff">Ja, ausschalten</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
