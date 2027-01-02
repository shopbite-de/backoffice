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
watch(data, (now) => now && put(branch, now.mode, now), { immediate: true });

// what is typed stays as it is until it is saved or the page is opened again
const steps = ref<{ upToPeople: number | null; minutes: number }[]>([]);
const days = ref<number | string>(30);
/** what guests can ask for in the shop */
const online = ref({
  minimumNoticeMinutes: 120,
  daysAhead: 60 as number | string,
  lastArrivalMinutes: 60,
  largestOnlineGroup: 9 as number | string,
  holdMinutes: 120,
});
const fill = (settings: ReservationSettings) => {
  steps.value = settings.durations.map((d) => ({ ...d }));
  days.value = settings.deleteAfterDays;
  if (settings.online) {
    const { isOn: _isOn, ...values } = settings.online;
    online.value = values;
  }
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

/**
 * Every answer has all settings, as they were when the plugin wrote it. Two requests can overlap, and nobody knows
 * which one the plugin took first:
 *
 * | the answer                                  | the page                                                    |
 * | ------------------------------------------- | ----------------------------------------------------------- |
 * | to a request newer than the last one shown  | shows it                                                    |
 * | to an older one                             | does not, it would turn a newer change back                 |
 * | none, or refused                            | stays; an older one that comes later is shown               |
 * | the last one of requests that overlapped    | reads once more: the older one may have been written last,  |
 * |                                             | or a lost one all the same. The read counts as a request    |
 * | that read fails                             | stays                                                       |
 */
let asked = 0;
let shown = 0;
let running = 0;
let isUnsure = false;
async function inOrder(request: () => Promise<ReservationSettings>) {
  const number = ++asked;
  if (running++) isUnsure = true;
  try {
    const answer = await request();
    if (number > shown) {
      shown = number;
      data.value = answer;
    }
  } finally {
    running--;
    if (!running && isUnsure) {
      isUnsure = false;
      void inOrder(() => api<ReservationSettings>("/api/reservations/settings", { timeout: 30_000 })).catch(() => {});
    }
  }
}
const save = (key: string, body: object, done: string) =>
  saves.run(
    key,
    () =>
      inOrder(() =>
        api<ReservationSettings>("/api/reservations/setup/settings", { method: "PATCH", body, timeout: 30_000 }),
      ),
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
const HOURS = [1, 2, 3, 4, 6, 8, 12, 24, 48, 72].map((h) => h * 60);
const LAST = [0, 15, 30, 45, 60, 90, 120, 180];
const HOLD = [15, 30, 45, 60, 90, 120, 180, 240, 360, 720, 1440];
/** with the value that is stored, whoever has set it */
const withOwn = (list: number[], own: number) => (list.includes(own) ? list : [...list, own].sort((a, b) => a - b));
const saveOnline = () =>
  save(
    "online",
    {
      ...online.value,
      daysAhead: Number(online.value.daysAhead),
      largestOnlineGroup: Number(online.value.largestOnlineGroup),
    },
    "Gespeichert, gilt für neue Anfragen",
  );
const switchRequests = (isOn: boolean) =>
  save(
    "requests",
    { mode: isOn ? "online" : "book" },
    isOn ? "Gäste können jetzt im Shop anfragen" : "Gäste können nicht mehr anfragen, offene Anfragen bleiben stehen",
  );
/**
 * Messages to the guests' devices. The switch stands where the plugin has it, also while requests are off: those who
 * asked before can still have them. Switched off, here or with the book, the plugin forgets every device, and only the
 * guests themselves can switch theirs on again. So that is asked first.
 */
const askMessagesOff = ref(false);
const messagesHint = useId();
const isSavingMessages = computed(() => saves.state("messages")?.kind === "saving");
function switchMessages(isOn: boolean) {
  if (isSavingMessages.value) return;
  if (isOn) void saveMessages(true);
  else askMessagesOff.value = true;
}
const saveMessages = (isOn: boolean) =>
  save("messages", { messages: isOn }, isOn ? "Nachrichten sind an" : "Nachrichten sind aus");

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
        v-if="data.online"
        title="Tischanfragen aus dem Shop"
        hint="Gäste fragen im Shop nach einem Tisch. Ihr Personal sagt hier zu oder lehnt ab, von selbst wird nichts zugesagt."
      >
        <div v-if="!data.online.isOn" class="space-y-4 text-base">
          <p class="font-medium">Bevor Sie einschalten:</p>
          <ul class="list-disc space-y-1 pl-5">
            <li>
              Jede Reservierung muss in diesem Buch stehen, auch jede vom Telefon. Sonst bekommt ein Gast einen Tisch
              angeboten, der schon vergeben ist.
            </li>
            <li>Während Sie geöffnet haben, muss jemand auf neue Anfragen achten. Sie klingeln wie eine Bestellung.</li>
            <li>
              Gäste sehen Ihre Antwort {{ data.messages ? "" : "nur " }}auf ihrer Seite im Shop, sie bekommen keine
              Mail. Wenn es eilt, rufen Sie an.
            </li>
          </ul>
          <Button size="touch" class="w-full sm:w-auto" @click="switchRequests(true)">Anfragen einschalten</Button>
        </div>
        <form v-else class="space-y-4" @submit.prevent="saveOnline">
          <div class="space-y-3 text-base">
            <div class="flex items-center justify-between gap-3">
              <Label for="vorlauf" class="text-base font-normal">Mindestens so lange vor dem Besuch</Label>
              <NativeSelect
                id="vorlauf"
                v-model="online.minimumNoticeMinutes"
                class="w-36 shrink-0 sm:w-44 [&_select]:h-11 [&_select]:bg-card [&_select]:text-base"
              >
                <option v-for="m in withOwn(HOURS, online.minimumNoticeMinutes)" :key="m" :value="m">
                  {{ minutesLabel(m) }}
                </option>
              </NativeSelect>
            </div>
            <div class="flex items-center justify-between gap-3">
              <Label for="voraus" class="text-base font-normal">Höchstens so viele Tage im Voraus</Label>
              <Input
                id="voraus"
                v-model="online.daysAhead"
                type="number"
                inputmode="numeric"
                min="1"
                max="365"
                required
                class="h-11 w-36 shrink-0 bg-card text-base sm:w-44 md:text-base"
              />
            </div>
            <div class="flex items-center justify-between gap-3">
              <Label for="ankunft" class="text-base font-normal">Letzte Ankunft vor Ladenschluss</Label>
              <NativeSelect
                id="ankunft"
                v-model="online.lastArrivalMinutes"
                class="w-36 shrink-0 sm:w-44 [&_select]:h-11 [&_select]:bg-card [&_select]:text-base"
              >
                <option v-for="m in withOwn(LAST, online.lastArrivalMinutes)" :key="m" :value="m">
                  {{ m ? minutesLabel(m) : "bis zum Schluss" }}
                </option>
              </NativeSelect>
            </div>
            <div class="flex items-center justify-between gap-3">
              <Label for="gruppe" class="text-base font-normal">Größte Gruppe, darüber bitte anrufen</Label>
              <Input
                id="gruppe"
                v-model="online.largestOnlineGroup"
                type="number"
                inputmode="numeric"
                min="1"
                max="500"
                required
                class="h-11 w-36 shrink-0 bg-card text-base sm:w-44 md:text-base"
              />
            </div>
            <div class="flex items-center justify-between gap-3">
              <Label for="halten" class="text-base font-normal">So lange wird der Tisch gehalten</Label>
              <NativeSelect
                id="halten"
                v-model="online.holdMinutes"
                class="w-36 shrink-0 sm:w-44 [&_select]:h-11 [&_select]:bg-card [&_select]:text-base"
              >
                <option v-for="m in withOwn(HOLD, online.holdMinutes)" :key="m" :value="m">
                  {{ minutesLabel(m) }}
                </option>
              </NativeSelect>
            </div>
          </div>
          <p class="text-sm text-muted-foreground">
            Die Zeit zum Antworten zählt nur, während Sie geöffnet haben, und endet 30 Minuten vor dem Besuch. Nur wer
            vor der Öffnung für kurz danach fragt, hat den Tisch bis zum Besuch. Danach ist der Tisch wieder frei, Sie
            können aber noch zusagen, wenn er frei geblieben ist.
          </p>
          <div class="flex flex-wrap items-center gap-3">
            <Button type="submit" size="touch">Regeln speichern</Button>
            <Button variant="outline" size="touch" @click="switchRequests(false)">Anfragen ausschalten</Button>
            <SaveStatus :state="saves.state('online')" />
          </div>
        </form>
        <SaveStatus class="mt-3" :state="saves.state('requests')" />
      </FormSection>

      <FormSection
        v-if="data.messages !== null"
        title="Nachrichten aufs Handy"
        :hint="`Wer nach einem Tisch gefragt hat, kann Ihre Antwort aufs Handy bekommen: ${data.tellsCancelled ? 'zugesagt, abgelehnt, verschoben oder storniert' : 'zugesagt, abgelehnt oder verschoben'}. Dazu Erinnerungen 24 und 2 Stunden vor dem Besuch.`"
      >
        <div class="space-y-4 text-base">
          <ul :id="messagesHint" class="list-disc space-y-1 pl-5">
            <li v-if="data.online && !data.online.isOn">
              Anfragen aus dem Shop sind gerade aus. Nachrichten können nur Gäste bekommen, die vorher gefragt haben.
            </li>
            <li>
              Nachrichten bekommt nur, wer sie auf seinem Gerät erlaubt hat. Sie ersetzen keinen Anruf: Wenn es eilt,
              rufen Sie an.
            </li>
            <li v-if="!data.tellsCancelled">
              Stornieren Sie einen Tisch, bekommt der Gast keine Nachricht: Rufen Sie an.
            </li>
            <li>Ihre Datenschutzerklärung muss die Nachrichten nennen. Ergänzen Sie das, bevor Sie einschalten.</li>
            <li>
              Auch Ihr Shop muss die Nachrichten anbieten, sonst bekommt niemand welche. Fragen Sie im Zweifel die
              Person, die Ihren Shop technisch betreut.
            </li>
          </ul>
          <div class="flex min-h-11 flex-wrap items-center gap-3">
            <Switch
              id="nachrichten"
              class="aria-disabled:cursor-default aria-disabled:opacity-50"
              :model-value="data.messages"
              :aria-disabled="isSavingMessages"
              :aria-describedby="messagesHint"
              @update:model-value="switchMessages"
            />
            <Label for="nachrichten" class="text-base">Nachrichten an Gäste</Label>
            <SaveStatus :state="saves.state('messages')" />
          </div>
        </div>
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

    <AlertDialog v-model:open="askMessagesOff">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Nachrichten ausschalten?</AlertDialogTitle>
          <AlertDialogDescription>
            Dann bekommt kein Gast mehr eine Nachricht, auch keine Erinnerung an einen zugesagten Tisch. Schalten Sie
            später wieder ein, müssen die Gäste die Nachrichten selbst neu einschalten.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Eingeschaltet lassen</AlertDialogCancel>
          <AlertDialogAction variant="destructive" @click="saveMessages(false)">Ja, ausschalten</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <AlertDialog v-model:open="askOff">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Reservierungen ausschalten?</AlertDialogTitle>
          <AlertDialogDescription>
            Das Personal sieht dann keine Reservierungen mehr, auch nicht die von heute. Es geht nichts verloren, Sie
            können sie jederzeit wieder einschalten.
            <template v-if="data?.messages">
              Nur die Nachrichten aufs Handy enden für alle Gäste, sie müssen sie danach selbst neu einschalten.
            </template>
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
