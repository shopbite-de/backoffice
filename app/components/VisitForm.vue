<script setup lang="ts">
import type { Reservation } from "#shared/types/backoffice";
import type { StepChange, StepResult } from "~/composables/useReservationDay";
import type { WantedTime } from "~/composables/useVisitTime";
import type { VisitPreview } from "~/utils/timePlan";
import type { LateAnswer } from "~/composables/useReservationMode";

/**
 * A new entry while the guest is on the phone, and the same form for a change (`before`).
 *
 * `attemptId` belongs to the entry, not to the tap, so whatever is sent again is stored once:
 *
 * | event                                   | the form of a new entry                                                   |
 * | --------------------------------------- | ------------------------------------------------------------------------- |
 * | tap on "Eintragen", tapped twice        | sends once, the button is deaf until the answer. Waits for the times and  |
 * |                                         | tables that are being read and sends only a time of the shown day         |
 * | stored as sent                          | closes, the page of that day says what was entered                        |
 * | refused: the table is taken             | keeps everything, says so and shows the free tables                       |
 * | refused: the time, a field              | keeps everything, says so                                                 |
 * | no answer, an outage                    | keeps everything, "vielleicht gespeichert": the same tap again is safe    |
 * | stored by an earlier try, but the form  | says what is stored, asks: leave it, or change it to what is in the form  |
 * | was changed since (`asSent: false`)     | now. That is not offered while no table is free for it                    |
 * | closed while it is being sent           | the page says how it ended (`late`), also with a change                   |
 * | closed while it waits for the tables    | nothing is sent                                                           |
 *
 * A change keeps the reservation it was opened with, so the page beside it goes on reading without changing anything
 * here; only what the person has changed is sent, with the revision of then:
 *
 * | answer                                  | the form of a change                                                      |
 * | --------------------------------------- | ------------------------------------------------------------------------- |
 * | done                                    | closes, the page says what is so now                                      |
 * | refused: a table                        | stays with everything that was entered and shows the free tables          |
 * | refused: the time, a field              | stays, says so                                                            |
 * | refused: changed, gone                  | closes, the page says why                                                 |
 * | no answer, an outage, any other         | stays with the message; the same tap again changes nothing twice          |
 *
 * Guests who are at the table have no other time: the table comes first, because that is what changes then.
 */
const props = defineProps<{
  before?: Reservation;
  /** what was known when it was opened: the day of the page, the place on the plan, the number of people */
  day?: string;
  time?: WantedTime;
  table?: { id: string; name: string; maxPeople: number };
  people?: number;
  /** noon or evening, as the plan shows it */
  view?: string;
  /** sends a change */
  send?: (change: StepChange) => Promise<StepResult>;
  /** the answer came after the form was closed */
  late: (answer: LateAnswer) => void;
}>();
const emit = defineEmits<{
  close: [result?: StepResult];
  entered: [reservation: Reservation];
  /** what the plan shows of the form */
  preview: [preview: VisitPreview];
  /** refused: the day of the page is no longer the right one */
  refused: [];
}>();
const api = useBranchApi();

const { before } = props;
const isHere = !!before && ["seated", "over"].includes(before.phase);
const people = ref<number | null>(before?.people ?? props.people ?? null);
const name = ref(before?.name ?? "");
const phone = ref(before?.phone ?? "");
const note = ref(before?.note ?? "");
const visit = isHere
  ? null
  : useVisitTime({
      day: props.day,
      people: () => people.value,
      wanted: props.time,
      ...(before && { present: before }),
    });
const startsAt = computed(() => (visit ? visit.startsAt.value : before!.startsAt));
let attemptId = randomId();

/** what an earlier try has stored, when the form says something else by now */
const stored = shallowRef<Reservation | null>(null);
/** what is changed: the reservation it was opened with, or the one of the earlier try */
const changing = computed(() => before ?? (stored.value?.steps.includes("change") ? stored.value : null));

const query = computed(() => {
  if (!people.value || !startsAt.value) return null;
  const own = changing.value;
  if (!own) return String(new URLSearchParams({ people: String(people.value), startsAt: startsAt.value }));
  // its own table is free for it
  const asked = new URLSearchParams({ reservation: own.id, change: "1" });
  if (people.value !== own.people) asked.set("people", String(people.value));
  if (startsAt.value !== own.startsAt) asked.set("startsAt", startsAt.value);
  return String(asked);
});
const choice = useTableChoice(
  query,
  () => people.value,
  () => {
    const own = changing.value;
    const number = people.value ?? own?.people;
    return own && number ? { tables: own.tables, people: number, needs: needsOf(own, number, startsAt.value) } : null;
  },
  props.table ?? null,
);
const missing = computed(() => {
  const what = [!people.value && "Personen", !startsAt.value && "Uhrzeit"].filter(Boolean).join(" und ");
  const known = [
    choice.wish.value && !changing.value && tableTitle(choice.wish.value),
    visit?.chosen.value && `${visit.chosen.value.label} Uhr`,
  ].filter(Boolean);
  if (known.length) return `${known.join(", ")}. Noch antippen: ${what}.`;
  return `Noch antippen: ${what}. Dann steht hier der passende Tisch.`;
});

watchEffect(() => {
  const chosen = visit?.chosen.value;
  const tables = choice.selected.value.length
    ? choice.selected.value
    : choice.wish.value && !query.value
      ? [choice.wish.value.id]
      : [];
  emit("preview", {
    day: visit?.shownDay.value ?? before!.day,
    part: chosen ? visit?.times.value?.parts[chosen.part] : undefined,
    tableIds: isHere ? [] : tables,
    from: chosen?.at ?? null,
    to: chosen?.to ?? null,
    label: name.value.trim() || (people.value ? personsLabel(people.value) : ""),
  });
});
defineExpose({
  /** another free place on the plan was tapped */
  take(table: { id: string; name: string; maxPeople: number }, time: WantedTime) {
    visit?.choose(time);
    choice.wishFor(table);
  },
  /** something would be lost; two taps for people and time of a new entry are no loss */
  isTyped: () =>
    before
      ? [name.value, phone.value, note.value].join("|") !==
          [before.name, before.phone, before.note].map((t) => t ?? "").join("|") ||
        people.value !== before.people ||
        (!!visit && (visit.shownDay.value !== before.day || visit.wanted.value?.startsAt !== before.startsAt)) ||
        !!choice.toSend()
      : [name.value, phone.value, note.value].some((t) => t.trim()),
  isSent: () => isSent.value,
  focus: () => frame.value?.focus(),
});

/** Nothing is offered that would be refused at once: `noTable`. */
const replaces = computed(() => !!stored.value && (!!changing.value || stored.value.phase === "cancelled"));
const mayReplace = computed(() => replaces.value && !!choice.free.value?.tables.length);
const noTable = computed(() => replaces.value && choice.free.value?.tables.length === 0);

const changeNow = (of: Reservation): StepChange => {
  const tableIds = choice.toSend();
  const form = {
    people: people.value,
    startsAt: startsAt.value,
    name: name.value,
    phone: phone.value,
    note: note.value,
  };
  return { ...changeOf(of, form), ...(tableIds && { tableIds }) };
};
const isSame = computed(() => !!before && !!startsAt.value && !!people.value && !Object.keys(changeNow(before)).length);

const sending = ref(false);
/** it is on its way: closing the form does not take it back */
const isSent = ref(false);
let isClosed = false;
onScopeDispose(() => (isClosed = true));
const guest = computed(() => name.value.trim() || (before ? guestName(before) : ""));
const error = ref<string | null>(null);
/** what the message is about is chosen anew: it is no longer true */
let isAboutChoice = false;
watch([choice.selected, people, startsAt], () => isAboutChoice && (error.value = null), { flush: "sync" });
/** a try had no answer, so `before` may no longer be what is stored */
const isUnsure = ref(false);
const problem = reactive<{ people?: string; time?: string; name?: string }>({});
watch(people, () => (problem.people = undefined));
watch([startsAt, () => visit?.day.value], () => (problem.time = undefined));
watch(name, () => (problem.name = undefined));
const frame = useTemplateRef<{ focus: () => void }>("frame");
const box = useTemplateRef<HTMLElement>("box");
const peopleField = useTemplateRef<{ focus: () => void }>("peopleField");
const timeField = useTemplateRef<{ focus: () => void }>("timeField");
const nameField = useTemplateRef<HTMLInputElement>("nameField");
const phoneField = useTemplateRef<HTMLInputElement>("phoneField");
/** nobody asked guests at the door for their name */
const needsName = computed(() => !before || !!before.name);

async function say(message: string, ofChoice = true) {
  error.value = message;
  isAboutChoice = ofChoice;
  await nextTick();
  box.value?.focus();
}
/** what is missing, each at its field; the first one gets the focus */
async function isComplete() {
  const noName = needsName.value && !name.value.trim();
  if (!people.value) problem.people = "Bitte die Personenzahl wählen.";
  if (!startsAt.value && !visit?.error.value)
    problem.time = visit?.list.value.length ? "Bitte eine Uhrzeit wählen." : "Bitte einen anderen Tag wählen.";
  if (noName) problem.name = "Bitte einen Namen eintragen.";
  await nextTick();
  if (!people.value) peopleField.value?.focus();
  else if (!startsAt.value) timeField.value?.focus();
  else if (choice.impossible.value) await say(choice.error.value!);
  else if (choice.free.value && !choice.selected.value.length)
    await say(
      choice.free.value.tables.length
        ? "Bitte einen Tisch oder eine andere Zeit wählen."
        : "Zu dieser Zeit ist kein Tisch frei. Bitte eine andere Zeit wählen.",
    );
  else if (noName) nameField.value?.focus();
  else return true;
  return false;
}
/** tapped before the times or the tables were there, or the day was changed meanwhile */
const settled = () => visitSettled(visit, choice);

async function save() {
  if (sending.value || stored.value) return;
  sending.value = true;
  error.value = null;
  try {
    await settled();
    if (isClosed || !(await isComplete())) return;
    isSent.value = true;
    await (before ? sendChange() : enter());
  } catch (e) {
    if (isClosed) return props.late({ what: "enter", guest: guest.value, error: e });
    await showFailure(e, "Eintragen");
  } finally {
    sending.value = isSent.value = false;
  }
}

async function enter() {
  const { reservation, asSent } = await api<{ reservation: Reservation; asSent: boolean }>("/api/reservations", {
    method: "POST",
    timeout: 30_000,
    body: {
      attemptId,
      people: people.value,
      startsAt: startsAt.value,
      name: name.value,
      phone: phone.value,
      note: note.value,
      // none could be read: the plugin takes the best one or says what is free
      ...(choice.selected.value.length && { tableIds: choice.selected.value }),
    },
  });
  if (isClosed) return props.late({ what: "enter", guest: guest.value, reservation });
  if (asSent) return emit("entered", reservation);
  stored.value = reservation;
  await nextTick();
  box.value?.focus();
}

async function sendChange() {
  if (isSame.value) {
    if (isUnsure.value)
      await say(
        "Der erste Versuch ist vielleicht gespeichert. Bitte schließen und auf dem Plan nachsehen, was dort steht.",
        false,
      );
    return;
  }
  const result = await props.send!(changeNow(before!));
  if (isClosed)
    return props.late({
      what: "change",
      guest: guest.value,
      ...(result as { reservation?: Reservation; error?: unknown }),
    });
  if (result.kind === "done") return emit("close", result);
  if (result.kind === "blocked") return;
  const refusal = refusalOf(result.error);
  if (["changed", "gone", "off", "missing"].includes(refusal?.reason ?? "")) return emit("close", result);
  if (result.kind === "unknown") isUnsure.value = true;
  await showFailure(result.error, "Änderung speichern");
}

async function showFailure(e: unknown, button: string) {
  const refusal = refusalOf(e);
  if (refusal) emit("refused");
  if (refusal?.free) choice.put(refusal.free);
  if (refusal?.reason === "time") problem.time = errorMessage(e);
  // somebody was faster: the crossed out times are no longer the right ones
  if (refusal?.reason === "taken") void visit?.read();
  const isUnknown = hasNoAnswer(e);
  await say(
    isUnknown
      ? `Keine Antwort. Vielleicht ist es trotzdem gespeichert. Bitte noch einmal auf „${button}“ tippen, es wird nichts doppelt ${before || stored.value ? "geändert" : "eingetragen"}.`
      : takenMessage(e),
    !isUnknown,
  );
}

/**
 * The stored one is not what the guest wants. It is changed in one step, so it is never lost for one that is refused;
 * when somebody has cancelled it meanwhile, this is a new entry.
 */
async function replaceStored() {
  const old = stored.value;
  if (!old || sending.value) return;
  if (old.phase === "cancelled") {
    attemptId = randomId();
    stored.value = null;
    return save();
  }
  sending.value = true;
  error.value = null;
  try {
    await settled();
    if (isClosed || !(await isComplete())) return;
    const change = changeNow(old);
    if (!Object.keys(change).length) return emit("entered", old);
    const body = { revision: old.revision, ...change };
    isSent.value = true;
    const path = `/api/reservations/${old.id}/change`;
    const reservation = await api<Reservation>(path, { method: "POST", body, timeout: 30_000 });
    if (isClosed) return props.late({ what: "enter", guest: guest.value, reservation });
    emit("entered", reservation);
  } catch (e) {
    if (isClosed) return props.late({ what: "change", guest: guest.value, error: e });
    const refusal = refusalOf(e);
    if (refusal?.reservation) stored.value = refusal.reservation;
    await showFailure(e, "Auf diese Angaben ändern");
  } finally {
    sending.value = isSent.value = false;
  }
}
const inputs =
  "h-12 short:h-11 w-full min-w-0 rounded-lg border border-input bg-card px-3 text-base placeholder:text-muted-foreground aria-invalid:border-2 aria-invalid:border-destructive";
</script>

<template>
  <!-- keeps the browser from remembering guests for the next one -->
  <form class="flex min-h-0 flex-1 flex-col" autocomplete="off" novalidate @submit.prevent="save">
    <PanelFrame
      ref="frame"
      :title="before ? `${guestName(before)} ändern` : 'Neue Reservierung'"
      @close="emit('close')"
    >
      <div class="space-y-3.5 short:space-y-2.5">
        <VisitTable
          v-if="isHere"
          :choice="choice"
          :people="people"
          :time="null"
          :times="[]"
          :is-asked="!!query"
          :missing="missing"
          is-picking
        />
        <PeopleField ref="peopleField" v-model="people" :problem="problem.people" />
        <VisitTimeField
          v-if="visit"
          ref="timeField"
          :visit="visit"
          :view="view"
          :problem="problem.time ?? (choice.impossible.value ? choice.error.value : null)"
        />
        <VisitTable
          v-if="visit && !choice.impossible.value && !(visit.times.value && !visit.list.value.length)"
          :choice="choice"
          :people="people"
          :time="visit.chosen.value"
          :times="visit.list.value"
          :is-asked="!!query"
          :missing="missing"
          :is-searching="visit.reading.value"
          @time="visit.choose($event)"
        />
        <div class="grid grid-cols-2 gap-2">
          <div class="space-y-1">
            <label for="gast-name" class="text-sm font-semibold">Name</label>
            <input
              id="gast-name"
              ref="nameField"
              v-model="name"
              :class="inputs"
              maxlength="100"
              autocomplete="off"
              autocapitalize="words"
              enterkeyhint="next"
              :aria-required="needsName"
              :aria-invalid="!!problem.name || undefined"
              aria-describedby="gast-name-grund"
              @keydown.enter.prevent="phoneField?.focus()"
            />
          </div>
          <div class="space-y-1">
            <label for="gast-telefon" class="text-sm font-semibold">Telefon</label>
            <input
              id="gast-telefon"
              ref="phoneField"
              v-model="phone"
              type="tel"
              :class="inputs"
              maxlength="40"
              autocomplete="off"
              enterkeyhint="done"
            />
          </div>
          <p id="gast-name-grund" role="status" class="col-span-2 text-sm font-semibold text-destructive empty:hidden">
            {{ problem.name }}
          </p>
        </div>
        <div class="flex items-center gap-3">
          <label for="gast-notiz" class="text-sm font-semibold">Notiz</label>
          <input
            id="gast-notiz"
            v-model="note"
            :class="inputs"
            maxlength="200"
            autocomplete="off"
            enterkeyhint="done"
            placeholder="z. B. Kinderstuhl"
            aria-describedby="gast-notiz-hinweis"
          />
          <span id="gast-notiz-hinweis" class="sr-only">Bitte nichts zur Gesundheit, auch keine Allergien.</span>
        </div>
      </div>

      <template #foot>
        <div ref="box" tabindex="-1" class="space-y-2 outline-none empty:hidden">
          <ErrorAlert :message="error" />
          <div
            v-if="stored"
            role="alert"
            class="space-y-2 rounded-lg border border-warning-border bg-warning px-3 py-2.5 text-base text-warning-foreground"
          >
            <p class="font-semibold">Der erste Versuch war schon gespeichert, mit anderen Angaben:</p>
            <p>
              {{ guestName(stored) }}, {{ personsLabel(stored.people) }}, {{ stored.dayLabel }}, {{ timeOf(stored) }},
              {{ tablesLabel(stored.tables) }}{{ stored.phase === "cancelled" ? " (storniert)" : "" }}.
            </p>
            <p v-if="noTable">Für das, was jetzt hier steht, ist kein Tisch frei.</p>
            <div class="flex flex-wrap gap-2">
              <Button v-if="mayReplace" size="touch-sm" :aria-disabled="sending" @click="replaceStored">{{
                stored.phase === "cancelled" ? "Neu eintragen" : "Auf diese Angaben ändern"
              }}</Button>
              <Button size="touch-sm" variant="outline" class="text-foreground" @click="emit('entered', stored)"
                >So lassen</Button
              >
            </div>
          </div>
        </div>
        <Button
          v-if="!stored"
          type="submit"
          size="touch"
          class="h-13 short:h-12 w-full text-lg"
          :aria-disabled="sending || (isSame && !isUnsure)"
          >{{ sending ? "Speichert…" : before ? "Änderung speichern" : "Eintragen" }}</Button
        >
      </template>
    </PanelFrame>
  </form>
</template>
