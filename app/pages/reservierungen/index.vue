<script setup lang="ts">
import { CalendarOff, DoorOpen, Plus, TriangleAlert } from "@lucide/vue";
import { useEventListener, useMediaQuery, useOnline, useResizeObserver } from "@vueuse/core";
import type { DayTable, FreeTables, Reservation, ReservationStep } from "#shared/types/backoffice";
import type { Notice } from "~/components/DayNotice.vue";
import type { StepResult } from "~/composables/useReservationDay";
import type { LateAnswer } from "~/composables/useReservationMode";
import type { WantedTime } from "~/composables/useVisitTime";
import type { PlanSlot, VisitPreview } from "~/utils/timePlan";

/**
 * One day of the reservation book, today first. States of the day and of a step: useReservationDay.
 *
 * From 768 px it is the plan of the tables over time with a column beside it, on phones the guests in the order of time
 * or the tables. Whatever is opened takes that column, on phones a sheet or the whole screen:
 *
 * | panel     | what                                              | closes                                          |
 * | --------- | ------------------------------------------------- | ----------------------------------------------- |
 * | detail    | a reservation, as it is now                       | after a step that was done                      |
 * | new       | a new entry; the plan shows its day and its place | when it is stored                               |
 * | change    | the same form with what is there                  | when it is stored, or somebody was faster       |
 * | table     | another table for a step whose own one is taken   | the same                                        |
 * | walkIn    | guests at the door                                | when they sit                                   |
 * | tableCard | phones: one table of the day                      | when something else is opened                   |
 *
 * What guests ask for in the shop has a list of its own beside "Gäste", with the number of those that wait: so nothing
 * moves when one comes, and who is due stays in view. Which list is shown:
 *
 * | event                                            | the list                                                     |
 * | ------------------------------------------------ | ------------------------------------------------------------ |
 * | the page is opened and a request waits           | requests, else guests                                        |
 * | a tap on a list                                  | that one                                                     |
 * | a request comes while the guests are shown       | stays; the number and the bell say it                        |
 * | none waits any more, nobody has touched the page | guests again                                                 |
 * | for 10 s                                         |                                                              |
 * | no requests by guests, and none left             | guests, without the choice                                   |
 *
 * All of them close with their button, with Escape and with "back" of the browser (`zeige` in the address, which names
 * the panel only). A form with something typed asks first, also before the page is left or the branch switched; nothing
 * else replaces it.
 *
 * An answer can come late, when something else is open by then:
 *
 * | the answer to                    | the same panel is open, or none            | something else is                      |
 * | -------------------------------- | ------------------------------------------ | -------------------------------------- |
 * | a step that was done             | the panel closes, the focus goes to the    | the message says it, nothing else      |
 * |                                  | message                                    | happens                                |
 * | a step, refused for the table    | "An welchen Tisch?"                        | the message says it                    |
 * | a form that was closed meanwhile | the message says it (`late`); an entry can be taken back                            |
 */
definePageMeta({ capability: "reservations", fills: true });
const route = useRoute();
const router = useRouter();
const session = useAuthState();
const maySetUp = computed(() => session.value?.loggedIn && session.value.capabilities.includes("reservationSetup"));
const isWide = useMediaQuery("(min-width: 48rem)");
const isOnline = useOnline();
useKeyboard();

type Table = Pick<DayTable, "id" | "name" | "maxPeople">;
type Panel =
  | { kind: "detail"; id: string }
  | { kind: "new"; time?: WantedTime; table?: Table; people?: number }
  | { kind: "change"; reservation: Reservation }
  | { kind: "table"; reservation: Reservation; step: ReservationStep; free: FreeTables }
  | { kind: "walkIn"; people?: number; table?: Table }
  | { kind: "tableCard"; id: string };
const panel = shallowRef<Panel | null>(null);
const preview = shallowRef<VisitPreview | null>(null);

const picked = computed(() => {
  const { tag } = route.query;
  return typeof tag === "string" && /^2\d{3}-\d{2}-\d{2}$/.test(tag) ? tag : undefined;
});
/** The day of the plan: that of the form while one is open, so that the person sees where the guests will sit. */
const day = computed(() => {
  const wanted = preview.value?.day;
  if (!wanted) return picked.value;
  // today by its date is today
  return !picked.value && data.value?.isToday && data.value.day === wanted ? undefined : wanted;
});
// `day` reads it only later

const book = useReservationDay(day, () => requestList.asked());
const { data, state, failure, off, read, readAgain, step, hasMoved, isBlocked, note, sending, failed } = book;
const { changed } = useSecondTap();
const { isOverdue, requests: requestMode } = useReservationMode();
const { count: waitingCount, tell } = useTableRequests();
const { current } = useBranch();
const branch = current.value;
useNewRequestAlert(useBell());
/** without a network the layout says so */
const isStale = computed(() => state.value === "stale" && isOnline.value);
/** the day could be read, what guests ask for could not */
const isWithoutRequests = computed(() => data.value?.requestsAre === "failed");
const go = (to: string | undefined) => {
  void decline.flush();
  notice.value = null;
  return navigateTo({ query: to ? { tag: to } : {} });
};
// today by its date would stay on that day after midnight
watch(
  data,
  (now) => now?.isToday && picked.value === now.day && router.replace({ query: { ...route.query, tag: undefined } }),
);

/* What the plan shows of the day */
const pickedView = ref<string | null>(null);
// the time in the form leads; until it is another one the person may look elsewhere
watch(
  () => [preview.value?.part, preview.value?.from],
  ([part]) => part && (pickedView.value = null),
);
// noon was picked: in the evening the plan goes on to the evening
watch(
  () => (data.value?.isToday ? data.value.view : null),
  () => (pickedView.value = null),
);
const view = computed(() => {
  const views = data.value?.views ?? [];
  const wanted = pickedView.value ?? preview.value?.part;
  return views.find((v) => v.label === wanted) ?? views[data.value?.view ?? 0] ?? null;
});
const viewOptions = computed(() =>
  (data.value?.views ?? []).map((v) => {
    const inIt = data.value!.reservations.filter((r) => isBooked(r) && r.from < v.to && r.to > v.from);
    return { value: v.label, label: v.label, count: inIt.length };
  }),
);
const hasTables = computed(() => !!data.value?.rooms.length);
/** phones: the guests, the tables or the requests; wider the tables are always there */
const tab = ref<"guests" | "tables" | "requests">("guests");
const requestList = useRequestList(
  () => tab.value === "requests",
  () => (panel.value?.kind === "detail" ? panel.value.id : null),
);
const { shown: requests } = requestList;
const hasRequests = computed(() => requestMode.value === "on" || requests.value.length > 0);
const shownTab = computed(() => {
  if (tab.value === "requests" && !hasRequests.value) return "guests";
  return tab.value === "tables" && isWide.value ? "guests" : tab.value;
});
let isFirst = true;
watch(data, (now) => {
  if (!now) return;
  requestList.put(now);
  if (now.requestsAre !== "failed") tell(branch, now.requests?.map((r) => r.id) ?? []);
  if (isFirst && requests.value.length) tab.value = "requests";
  isFirst = false;
  if (tab.value === "requests" && !requests.value.length && requestList.isCalm() && !panel.value) {
    tab.value = "guests";
    now.reservations.forEach((r) => book.hasMoved(r.id));
  }
});
function showTab(next: string | number) {
  tab.value = next as "guests" | "tables" | "requests";
  requestList.tidy(data.value);
}
useHead({ title: () => (waitingCount.value ? `(${waitingCount.value}) Reservierungen` : "Reservierungen") });
const tabs = computed(() => {
  const open = data.value?.reservations.filter((r) => !isFinished(r) && isBooked(r)).length ?? 0;
  const free = data.value?.rooms.flatMap((r) => r.tables).filter((t) => t.now?.use === "free").length ?? 0;
  // nobody knows of any, and nobody knows that there is none
  const isUnknown = isWithoutRequests.value && !waitingCount.value;
  return [
    { value: "guests", label: "Gäste", count: open },
    ...(isWide.value
      ? []
      : [
          {
            value: "tables",
            label: "Tische",
            ...(data.value?.isToday && { count: `${free} frei` }),
          },
        ]),
    ...(hasRequests.value
      ? [
          {
            value: "requests",
            label: "Anfragen",
            count: isUnknown ? undefined : waitingCount.value,
            isLoud: waitingCount.value > 0,
          },
        ]
      : []),
  ];
});

/* Panels. The address follows them, so "back" closes one; it never opens one but the empty form. */
const panelView = useTemplateRef<{
  focus: () => void;
  isTyped: () => boolean;
  /** it is on its way and stays so when the form closes */
  isSent?: () => boolean;
  take?: (table: Table, time: WantedTime) => void;
}>("panelView");
/** the address has an entry of its own for the panel */
let isPushed = false;
let closing: Promise<void> | null = null;
let pushing: Promise<unknown> | null = null;
/** where the focus goes back to: a bar or an entry of the list, a gap of the plan; else the button for a new one */
let opener: string | null = null;
async function show(next: Panel) {
  const wasOpen = !!panel.value;
  if (!wasOpen) {
    const { open, key } =
      document.activeElement?.closest<HTMLElement>("[data-open], [data-key]")?.dataset ?? ({} as DOMStringMap);
    opener = open ? `[data-open="${open}"]` : key ? `[data-key="${key}"]` : null;
  }
  notice.value = null;
  changed();
  if (next.kind !== "new" && next.kind !== "change") preview.value = null;
  panel.value = next;
  await nextTick();
  panelView.value?.focus();
  await closing;
  if (panel.value !== next) return;
  const query = { ...route.query, zeige: next.kind };
  if (wasOpen && isPushed) return void router.replace({ query });
  isPushed = true;
  await (pushing = router.push({ query }));
}
/** `to`: the day to show then, when it is not the one from before */
async function hide(to?: string | null) {
  if (!panel.value) return;
  panel.value = null;
  preview.value = null;
  askDiscard.value = false;
  changed();
  const query = { ...route.query, zeige: undefined, ...(to !== undefined && { tag: to ?? undefined }) };
  if (isPushed && to === undefined) {
    // closed before its entry in the history was there: one step back would leave the page
    closing = Promise.resolve(pushing).then(
      () =>
        new Promise((resolve) => {
          const stop = router.afterEach(() => (stop(), resolve()));
          router.back();
        }),
    );
  } else closing = router.replace({ query }).then(() => undefined);
  isPushed = false;
  await closing;
}
/** closed by the person: the focus goes back to what was opened */
async function dismiss() {
  void hide();
  await nextTick();
  const back = (opener && document.querySelector<HTMLElement>(opener)) || document.getElementById("neu");
  back?.focus({ preventScroll: true });
}
const askDiscard = ref(false);
/**
 * A device is turned while the question is open: the sheet comes to the page after it, takes the taps, the keys and the
 * focus, and the question must come once more.
 */
const asked = ref(0);
const askAgain = () => askDiscard.value && asked.value++;
/** where the person was going when it was asked */
let leavesTo: (() => void) | null = null;
let isLeft = false;
const wouldLose = () => !!panelView.value?.isTyped();
const question = computed(() => {
  if (panelView.value?.isSent?.())
    return {
      title: "Wird gerade gespeichert",
      text: "Das ist schon abgeschickt. Ob es gespeichert wurde, sehen Sie danach bei den Reservierungen.",
      stay: "Warten",
      leave: "Schließen und nachsehen",
    };
  return panel.value?.kind === "change"
    ? { title: "Änderung verwerfen?", text: "Was Sie geändert haben, ist dann weg.", stay: "Weiter ändern" }
    : { title: "Eintrag verwerfen?", text: "Was Sie eingetippt haben, ist dann weg.", stay: "Weiter eintragen" };
});
function requestClose() {
  leavesTo = null;
  if (wouldLose()) askDiscard.value = true;
  else void dismiss();
}
function discard() {
  if (!leavesTo) return void dismiss();
  askDiscard.value = false;
  leavesTo();
}
const guard = useLeaveGuard();
guard.value = (goOn) => {
  if (!wouldLose()) return false;
  leavesTo = goOn;
  return (askDiscard.value = true);
};
onScopeDispose(() => (guard.value = null));
useEventListener(window, "beforeunload", (event) => wouldLose() && event.preventDefault());
onScopeDispose(
  router.beforeEach((to, from) => {
    const isLeaving = to.path !== from.path;
    if (isLeft || !wouldLose() || !(isLeaving || (isPushed && from.query.zeige && !to.query.zeige))) return;
    leavesTo = isLeaving
      ? () => {
          isLeft = true;
          void router.push(to.fullPath).finally(() => (isLeft = false));
        }
      : null;
    askDiscard.value = true;
    return false;
  }),
);
watch(
  () => route.query.zeige,
  (now) => {
    if (now || !isPushed) return;
    isPushed = false;
    panel.value = null;
    preview.value = null;
    changed();
  },
);
onMounted(() => {
  const { zeige } = route.query;
  if (zeige === "new") void show({ kind: "new" });
  else if (zeige) void router.replace({ query: { ...route.query, zeige: undefined } });
});

/** The one that is open, as it is now; gone from the day it closes. */
const opened = computed(() => {
  const now = panel.value;
  if (now?.kind !== "detail") return null;
  // a request is of any day
  return [...(data.value?.reservations ?? []), ...requests.value].find((r) => r.id === now.id) ?? null;
});
watch([opened, state], () => panel.value?.kind === "detail" && data.value && !opened.value && void hide());
const openedTable = computed(() => {
  const now = panel.value;
  if (now?.kind !== "tableCard") return null;
  return data.value?.rooms.flatMap((r) => r.tables).find((t) => t.id === now.id) ?? null;
});
const selected = computed(() => {
  const now = panel.value;
  if (now?.kind === "detail") return now.id;
  return now?.kind === "change" || now?.kind === "table" ? now.reservation.id : fresh.value;
});
/** the entry that was made last is marked on the plan */
const fresh = ref<string | null>(null);

function open(r: Reservation) {
  if (wouldLose())
    return void (notice.value = { kind: "error", message: `Belegt: ${guestName(r)}, ${r.time} bis ${r.until} Uhr` });
  fresh.value = null;
  // the declined one itself keeps waiting and says so
  if (!decline.isDeclining(r.id)) void decline.flush();
  void show({ kind: "detail", id: r.id });
}
function create(table: DayTable, slot: PlanSlot) {
  // a form is open: the tap moves it there
  if (panel.value?.kind === "new" || panel.value?.kind === "change") return panelView.value?.take?.(table, slot);
  void decline.flush();
  void show({ kind: "new", table, time: slot });
}
const openNew = () => {
  void decline.flush();
  return show({ kind: "new" });
};
const openWalkIn = async () => {
  void decline.flush();
  if (data.value && !data.value.isToday) await navigateTo({ query: {} });
  await show({ kind: "walkIn" });
};

/* Steps */
type Undo = { reservation: Reservation; steps: ReservationStep[]; isRest?: boolean };
/** `about`: gone as soon as the page knows how that one stands */
const notice = ref<(Notice & { undo?: Undo; about?: string }) | null>(null);
const noticeLine = useTemplateRef<{ focus: () => void }>("noticeLine");
const declineLine = useTemplateRef<{ focus: () => void }>("declineLine");
/** the messages, one above the other */
const lines = useTemplateRef<HTMLElement>("lines");
const isUndoing = ref(false);
/** Nothing of one day stays on the page of another one. */
watch(picked, () => {
  notice.value = notice.value?.kind === "done" && fresh.value ? notice.value : null;
});

/** Two lines on a phone, beside "Rückgängig" and the X: a long name is cut, the day is said when it is not today. */
const shortName = (r: Reservation, length = 22) => {
  const name = guestName(r);
  return name.length > length ? `${name.slice(0, length - 1).trimEnd()}…` : name;
};
const whenOf = (r: Reservation) =>
  `${dayQuery(r.day) === null ? "heute" : shortDay(r.day)} ${r.time}${r.timeNote ? ` (${r.timeNote})` : ""}`;
const inShort = (r: Reservation) => `${shortName(r)}, ${r.people} Pers., ${whenOf(r)}, ${tablesLabel(r.tables)}`;
const atTables = ({ tables }: Reservation) =>
  tables.length > 1 ? `an ${tablesLabel(tables).replace(/^Tische /, "Tischen ")}` : `am ${tablesLabel(tables)}`;
const areFree = (r: Reservation) => `${tablesLabel(r.tables)} ${r.tables.length > 1 ? "sind" : "ist"} wieder frei`;
const DONE: Record<ReservationStep, (r: Reservation) => string> = {
  confirm: (r) => `Zugesagt: ${inShort(r)}`,
  decline: (r) => `Abgelehnt: ${shortName(r)}, ${whenOf(r)}`,
  seat: (r) => `${shortName(r)}: ${atTables(r)}`,
  free: (r) => `${areFree(r)} (${shortName(r)})`,
  change: (r) => `Geändert: ${inShort(r)}`,
  "no-show": (r) =>
    r.phase === "noShow"
      ? `${shortName(r)}: nicht gekommen, ${tablesLabel(r.tables)} frei`
      : `${shortName(r)} wird wieder erwartet`,
  cancel: (r) => `Storniert: ${shortName(r)}, ${timeOf(r)}`,
  restore: (r) => `Wieder eingetragen: ${shortName(r)}, ${timeOf(r)}, ${tablesLabel(r.tables)}`,
  resume: (r) => `${shortName(r)}: wieder ${atTables(r)}`,
};

/**
 * After a step the focus goes where the person can read what has become of it, never to another button. `from` is where
 * it was when the step was sent: somewhere else by now, or in a panel, it stays.
 */
async function say(
  message: string,
  { of, ...more }: Partial<Notice & { undo: Undo; about: string; of: Reservation }> = {},
  from?: Element | null,
) {
  isAtTop.value = false;
  told = of?.tables.map((t) => t.id) ?? [];
  notice.value = { kind: "done", message, canUndo: !!more.undo, ...more };
  changed();
  await focusLine(noticeLine, from);
}
async function focusLine(line: typeof noticeLine, from?: Element | null) {
  await nextTick();
  void place();
  const at = document.activeElement;
  // a sheet that closes still has it for a moment
  const isFree = !at || at === document.body || at === from || !!at.closest("[role=dialog]");
  if (!panel.value && isFree) line.value?.focus();
}
/** Tablets: the message lies over the last tables of the plan, but over the first ones when it is about the last ones. */
const isAtTop = ref(false);
let told: string[] = [];
const AXIS = 48;
async function place() {
  // the plan brings the reservation into view first
  await nextTick();
  await nextTick();
  const line = lines.value;
  const rows = told.map((id) => document.getElementById(`tisch-${id}`)?.getBoundingClientRect()).filter((r) => !!r);
  const plan = document.querySelector(".plan-hours")?.closest("section")?.getBoundingClientRect();
  if (!isWide.value || !line || !plan || !(notice.value || decline.waiting.value)) return;
  const height = line.getBoundingClientRect().height + 16;
  const isUnder = (top: number) => rows.some((r) => r.top < top + height && r.bottom > top);
  isAtTop.value = isUnder(plan.bottom - height) && !isUnder(plan.top + AXIS);
}
watch(data, () => told.length && (notice.value || decline.waiting.value) && void place());
watch(
  () => (notice.value?.about ? note(notice.value.about)?.message : undefined),
  (now, before) => {
    const told = notice.value;
    if (!told?.about || !before) return;
    notice.value = now ? { ...told, message: told.message.replace(before, now) } : null;
  },
);
function undoOf(before: ReservationStep, now: Reservation): Undo | undefined {
  const back = UNDO[before];
  // from here a `no-show` would be what it says
  if (!back || !now.steps.includes(back)) return undefined;
  return { reservation: now, steps: [back] };
}

/* "Ablehnen" waits for a moment, because it cannot be taken back: useDecline */
const decline = useDecline((reservation) => step(reservation, "decline", {}, "undo"));
/* What did not work the layout says, and this page adds who it was. */
const { describe } = useDeclineReport();
const describeRequest = (id: string) => {
  const { answered = [], reservations = [] } = data.value ?? {};
  const now = [...requests.value, ...answered, ...reservations].find((r) => r.id === id);
  if (!now) return null;
  return [`${shortName(now)}, ${whenOf(now)}`, answerOf(now.request)].filter(Boolean).join(": ");
};
describe.value = describeRequest;
onScopeDispose(() => describe.value === describeRequest && (describe.value = null));
const declineNotice = computed<Notice | null>(() => {
  const now = decline.waiting.value;
  return now && { kind: "done", message: `${shortName(now)} wird abgelehnt`, canUndo: true };
});
const isDecliningOpen = computed(() => panel.value?.kind === "detail" && decline.isDeclining(panel.value.id));
function undoDecline() {
  const kept = decline.drop();
  if (!kept) return;
  // where "Rückgängig" was in the opened one stands "Zusagen" now
  hasMoved(kept.id);
  void say(`${shortName(kept)}: nicht abgelehnt`, { of: kept });
}
watch(state, (now) => now === "off" && void decline.flush());
// somebody else has answered or changed it, or the guest has cancelled: what was tapped was about something else
watch(data, () => {
  const asked = decline.waiting.value;
  const now = asked && requests.value.find((r) => r.id === asked.id);
  if (!now || now.revision === asked.revision) return;
  decline.fail();
});
function declineSoon(reservation: Reservation) {
  if (isBlocked(reservation.id)) return;
  if (panel.value?.kind === "detail") void hide();
  const focused = document.activeElement;
  notice.value = null;
  isAtTop.value = false;
  told = reservation.tables.map((t) => t.id);
  decline.start(reservation);
  changed();
  void focusLine(declineLine, focused);
}

async function run(reservation: Reservation, name: ReservationStep, change = {}, from?: "form"): Promise<StepResult> {
  void decline.flush();
  notice.value = null;
  fresh.value = null;
  const was = panel.value;
  const focused = document.activeElement;
  const result = await step(reservation, name, change, from);
  changed();
  if (from === "form" || result.kind === "done" || result.kind === "blocked") return result;
  const refusal = refusalOf(result.error);
  const isTaken = refusal?.reason === "taken";
  // their table is not free yet, or no longer
  if (isTaken && panel.value === was && !wouldLose())
    void show({ kind: "table", reservation, step: name, free: refusal!.free! });
  // the opened one has room for it where it was tapped
  else if (isTaken || panel.value !== was || was?.kind !== "detail")
    void say(
      `${guestName(reservation)}: ${note(reservation.id)?.message ?? errorMessage(result.error)}`,
      { kind: "error", ...(!isTaken && { about: reservation.id }) },
      focused,
    );
  return result;
}
async function tap(reservation: Reservation, name: ReservationStep, stays = false) {
  if (name === "change") return void show({ kind: "change", reservation });
  if (name === "decline") return declineSoon(reservation);
  const was = panel.value;
  const focused = document.activeElement;
  const result = await run(reservation, name);
  if (result.kind !== "done") return;
  if (was?.kind === "detail" && panel.value === was && !stays) void hide();
  const undo = undoOf(name, result.reservation);
  await say(DONE[name](result.reservation), { undo, of: result.reservation }, focused);
}
async function closeForm(result?: StepResult) {
  if (!result) return requestClose();
  const was = panel.value;
  if (was?.kind !== "change" && was?.kind !== "table") return;
  const name = was.kind === "change" ? "change" : was.step;
  if (result.kind === "done") {
    const { reservation } = result;
    // a request was only put right: now it can be answered
    if (reservation.phase === "asked" || reservation.phase === "unanswered") {
      await show({ kind: "detail", id: reservation.id });
      const isLate = reservation.phase === "unanswered";
      return say(
        isLate ? `Geändert, die Zeit zum Antworten ist aber vorbei: ${inShort(reservation)}` : DONE[name](reservation),
        { of: reservation },
      );
    }
    keepView();
    void hide(name === "change" ? dayQuery(reservation.day) : undefined);
    fresh.value = reservation.id;
    const undo = undoOf(name, reservation);
    await say(DONE[name](reservation), { undo, of: reservation });
  } else {
    void hide();
    await say(errorMessage((result as { error?: unknown }).error), { kind: "error" });
  }
}
/** what `tag` is for a day; none for today */
const dayQuery = (of: string) => (data.value?.isToday && data.value.day === of ? null : of);
/** the plan goes on showing the part of the day it showed beside the form */
const keepView = () => (pickedView.value = view.value?.label ?? null);
const enteredAs = (r: Reservation) => `Eingetragen: ${inShort(r)}`;
async function entered(r: Reservation) {
  keepView();
  void hide(dayQuery(r.day));
  readAgain();
  if (r.phase === "cancelled") return;
  fresh.value = r.id;
  await say(enteredAs(r), { of: r });
}
const seatedAs = (r: Reservation) => `${personsLabel(r.people)} ${atTables(r)}, bis etwa ${r.until}`;
/** beside "Rückgängig" there is half the room: without the number of people */
const enteredLate = (r: Reservation) => `Eingetragen: ${shortName(r, 12)}, ${whenOf(r)}, ${tablesLabel(r.tables)}`;
/** nobody expects them: taken back, they are gone from the book */
const undoSeated = (r: Reservation): Undo => ({ reservation: r, steps: ["no-show", "cancel"] });
async function seated(r: Reservation) {
  void hide();
  readAgain();
  fresh.value = r.id;
  await say(seatedAs(r), { undo: undoSeated(r), of: r });
}
/** a form was closed before its answer came */
async function late({ what, guest, reservation, error }: LateAnswer) {
  readAgain();
  if (!reservation) {
    const said = hasNoAnswer(error)
      ? `Vielleicht gespeichert (${guest}): Keine Antwort, bitte bei den Reservierungen nachsehen.`
      : `Nicht gespeichert (${guest}): ${errorMessage(error)}`;
    return say(said, { kind: "error" });
  }
  if (what === "walk-in") return say(seatedAs(reservation), { undo: undoSeated(reservation), of: reservation });
  // the person had closed it, so it is easy to take back
  if (what === "enter")
    return say(enteredLate(reservation), {
      of: reservation,
      ...(reservation.steps.includes("cancel") && { undo: { reservation, steps: ["cancel"] } }),
    });
  const undo = undoOf(what, reservation);
  await say(DONE[what](reservation), { undo, of: reservation });
}
/** What is left of it stays in the message when it stops half way: the next tap goes on from there. */
async function undo() {
  const back = notice.value?.undo;
  if (!back || isUndoing.value) return;
  isUndoing.value = true;
  const was = panel.value;
  const focused = document.activeElement;
  let now = back.reservation;
  try {
    for (const [i, name] of back.steps.entries()) {
      const result = await step(now, name, {}, "undo");
      if (result.kind === "blocked") return;
      if (result.kind !== "done") {
        const refusal = refusalOf(result.error);
        if (refusal?.free && panel.value === was && !wouldLose())
          return void show({ kind: "table", reservation: now, step: name, free: refusal.free });
        const isOver = !!refusal && ["changed", "gone", "off", "missing"].includes(refusal.reason);
        const why =
          result.kind === "unknown"
            ? "Keine Antwort. Vielleicht ist es trotzdem gespeichert, bitte noch einmal „Rückgängig“ tippen."
            : errorMessage(result.error);
        const undo = isOver
          ? undefined
          : { reservation: now, steps: back.steps.slice(i), isRest: back.isRest || i > 0 };
        return void (await say(i ? `Erst zum Teil zurückgenommen. ${why}` : why, { kind: "error", undo }, focused));
      }
      now = result.reservation;
    }
    fresh.value = null;
    await say(
      back.isRest || back.steps.length > 1 ? "Zurückgenommen" : DONE[back.steps[0]!](now),
      { of: now },
      focused,
    );
  } finally {
    isUndoing.value = false;
  }
}

/* Items of the list come and go above others: what has moved must not be tapped by a finger on its way. */
const list = useTemplateRef<HTMLElement>("list");
const page = useTemplateRef<HTMLElement>("page");
let places = new Map<string, number>();
function measure() {
  const before = places;
  places = new Map();
  if (!list.value) return;
  // on the page, not on the screen: scrolling is no reason
  const scrolled = list.value.scrollTop + window.scrollY;
  for (const row of list.value.querySelectorAll<HTMLElement>("[data-reservation]")) {
    const id = row.dataset.reservation!;
    const top = Math.round(row.getBoundingClientRect().top + scrolled);
    places.set(id, top);
    if (before.has(id) && before.get(id) !== top) hasMoved(id);
  }
}
onUpdated(measure);
// something above the page came or went, like the word about a lost connection
useResizeObserver([page, () => document.body], measure);
/** the guests who still sit at the table of the opened one */
const blocker = computed(() => {
  const id = opened.value?.blockedBy?.id ?? "";
  return {
    blocked: !data.value?.reservations.some((r) => r.id === id) || isBlocked(id),
    note: note(id),
    sending: sending(id),
  };
});
function freeBlocker(id: string) {
  const guests = data.value?.reservations.find((r) => r.id === id);
  if (guests) void tap(guests, "free", true);
}

const TITLES: Record<Panel["kind"], string> = {
  detail: "Reservierung",
  new: "Neue Reservierung",
  change: "Reservierung ändern",
  table: "An welchen Tisch?",
  walkIn: "Gäste jetzt setzen",
  tableCard: "Tisch",
};
/** all that can stand there is in the same cell, and the message lies over its end */
const PLAN = "md:col-start-1 md:row-start-1";
const isForm = computed(() => !!panel.value && !["detail", "tableCard"].includes(panel.value.kind));
</script>

<template>
  <div ref="page" class="relative flex flex-col gap-3 md:min-h-0 md:flex-1" :class="isForm && 'md:pr-[24.75rem]'">
    <template v-if="state === 'off'">
      <h1 class="text-2xl font-semibold">Reservierungen</h1>
      <Card class="max-w-2xl">
        <CardContent class="space-y-3 text-base">
          <p class="font-medium">
            {{
              off === "missing"
                ? "Für Reservierungen ist eine neuere Version des ShopBite-Plugins nötig."
                : "Reservierungen sind ausgeschaltet."
            }}
          </p>
          <Button v-if="maySetUp && off === 'off'" size="touch" as-child>
            <NuxtLink to="/reservierungen/einstellungen">Reservierungen einrichten</NuxtLink>
          </Button>
        </CardContent>
      </Card>
    </template>

    <template v-else>
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2.5">
        <DayHeading :day="data" :picked="day" :fixed="isWide && !!preview" class="w-full lg:w-auto" @pick="go" />
        <SegmentedChoice
          v-if="isWide && viewOptions.length > 1 && view"
          label="Teil des Tages"
          :options="viewOptions"
          :model-value="view.label"
          @update:model-value="pickedView = String($event)"
        />
        <div v-if="isWide && !isForm" class="ml-auto flex gap-2">
          <Button v-if="data && !data.isToday" variant="outline" size="touch" class="bg-card" @click="go(undefined)"
            >Heute</Button
          >
          <Button
            v-else-if="hasTables"
            variant="outline"
            size="touch"
            class="bg-card lg:max-xl:px-3"
            @click="openWalkIn"
            ><DoorOpen class="lg:max-xl:hidden" aria-hidden="true" />Gäste jetzt setzen</Button
          >
          <Button id="neu" size="touch" class="lg:max-xl:px-3" @click="openNew"
            ><Plus aria-hidden="true" />Reservierung</Button
          >
        </div>
      </div>

      <p
        v-if="data && closedAllDay(data) && !data.isPast && data.reservations.some((r) => !isFinished(r))"
        class="flex items-start gap-2 rounded-xl border border-warning-border bg-warning px-3.5 py-2.5 text-base font-medium text-warning-foreground"
      >
        <CalendarOff class="mt-0.5 size-5 shrink-0" aria-hidden="true" />An diesem Tag ist geschlossen, es gibt aber
        Reservierungen. Bitte rufen Sie die Gäste an.
      </p>
      <p
        v-if="isOverdue"
        class="flex items-start gap-2 rounded-xl border border-warning-border bg-warning px-3.5 py-2 text-base text-warning-foreground"
      >
        <TriangleAlert class="mt-0.5 size-5 shrink-0" aria-hidden="true" />Alte Reservierungen werden gerade nicht
        gelöscht. {{ maySetUp ? "Mehr dazu in den Einstellungen." : "Bitte geben Sie der Leitung Bescheid." }}
      </p>
      <!-- tablets and wider: the plan, and beside it who comes next or what is open -->
      <div
        class="gap-3 md:grid md:min-h-0 md:flex-1"
        :class="
          isForm
            ? 'md:grid-rows-1'
            : (panel || shownTab === 'requests'
                ? 'md:max-lg:grid-rows-[minmax(0,max-content)_minmax(19rem,1fr)]'
                : 'md:max-lg:grid-rows-[minmax(0,max-content)_minmax(12rem,1fr)]') +
              ' lg:grid-cols-[minmax(0,1fr)_19.5rem] 2xl:grid-cols-[minmax(0,1fr)_23rem]'
        "
      >
        <LoadError v-if="state === 'failed'" :class="PLAN" :error="failure as Error" :retry="read" />
        <!-- phones: who comes next, or the tables -->
        <template v-else-if="!isWide">
          <SegmentedChoice
            class="mb-3"
            label="Ansicht"
            :options="tabs"
            :model-value="shownTab"
            @update:model-value="showTab"
          />
          <p v-if="!data" class="py-10 text-center text-base text-muted-foreground">Reservierungen werden geladen…</p>
          <div v-else ref="list" class="relative pb-32">
            <div v-if="!hasTables" class="space-y-3 rounded-xl border border-dashed px-4 py-6 text-center">
              <p class="text-lg font-semibold">Es sind noch keine Tische eingerichtet</p>
              <Button v-if="maySetUp" size="touch" as-child
                ><NuxtLink to="/reservierungen/tische">Tische einrichten</NuxtLink></Button
              >
            </div>
            <TableTiles
              v-else-if="shownTab === 'tables'"
              :day="data"
              @open="(table) => show({ kind: 'tableCard', id: table.id })"
            />
            <RequestList
              v-else-if="shownTab === 'requests'"
              :requests="requests"
              :is-blocked="isBlocked"
              :sending="sending"
              :failed="failed"
              :is-declining="decline.isDeclining"
              :is-cut="data?.requestsAre === 'cut'"
              @open="open"
              @step="tap"
              @rendered="measure"
            />
            <VisitList
              v-else
              :day="data"
              :is-blocked="isBlocked"
              :sending="sending"
              :failed="failed"
              quick
              @open="open"
              @step="tap"
              @rendered="measure"
            />
            <SetupLinks v-if="maySetUp" />
          </div>
        </template>
        <div
          v-else-if="!data"
          class="grid place-items-center rounded-2xl border bg-card text-base text-muted-foreground"
          :class="PLAN"
        >
          Reservierungen werden geladen…
        </div>
        <div v-else-if="!hasTables" class="grid place-items-center rounded-2xl border bg-card p-6" :class="PLAN">
          <div class="space-y-3 text-center">
            <p class="text-lg font-semibold">Es sind noch keine Tische eingerichtet</p>
            <Button v-if="maySetUp" size="touch" as-child
              ><NuxtLink to="/reservierungen/tische">Tische einrichten</NuxtLink></Button
            >
          </div>
        </div>
        <div v-else-if="!view" class="grid place-items-center rounded-2xl border bg-card p-6 text-center" :class="PLAN">
          <div class="space-y-1">
            <CalendarOff class="mx-auto mb-2 size-8 text-muted-foreground" aria-hidden="true" />
            <p class="text-lg font-semibold">
              {{
                closedAllDay(data)
                  ? `${closedAllDay(data)}, geschlossen`
                  : "Die Öffnungszeiten dieses Tages sind gerade nicht bekannt"
              }}
            </p>
          </div>
        </div>
        <TimePlan
          v-else
          :class="PLAN"
          :day="data"
          :view="view"
          :selected="selected"
          :preview="preview"
          :legend="!isForm"
          :may-edit="maySetUp && !isForm"
          @open="open"
          @create="create"
        />
        <!-- the steps are tapped in the list and in the column: a second tap there finds nothing new -->
        <div
          v-if="isWide"
          ref="lines"
          class="pointer-events-none z-30 space-y-2 justify-self-center p-2 *:pointer-events-auto"
          :class="[PLAN, isAtTop ? 'mt-11 self-start' : 'self-end']"
        >
          <StaleNotice v-if="isStale" class="rounded-xl border border-warning-border bg-warning p-3 shadow-lg" />
          <StaleNotice
            v-else-if="isWithoutRequests"
            of-requests
            class="rounded-xl border border-warning-border bg-warning p-3 shadow-lg"
          />
          <DayNotice
            ref="declineLine"
            :notice="declineNotice"
            :busy="false"
            :held="isDecliningOpen"
            sends
            @undo="undoDecline"
            @close="decline.flush"
          />
          <DayNotice ref="noticeLine" :notice="notice" :busy="isUndoing" @undo="undo" @close="notice = null" />
        </div>

        <SidePanel
          :open="!!panel"
          :title="panel ? TITLES[panel.kind] : ''"
          :is-form="isForm"
          :is-full="panel?.kind === 'new' || panel?.kind === 'change'"
          :is-wide="isWide"
          :focus="() => panelView?.focus()"
          @close="requestClose"
          @sheet="askAgain"
        >
          <template v-if="panel">
            <VisitDetail
              v-if="panel.kind === 'detail' && opened"
              ref="panelView"
              :key="panel.id"
              :reservation="opened"
              :blocked="isBlocked(opened.id)"
              :note="note(opened.id)"
              :sending="sending(opened.id)"
              :failed="failed(opened.id)"
              :declining="isDecliningOpen"
              :blocker="blocker"
              @close="dismiss"
              @step="tap(opened, $event)"
              @undo="undoDecline"
              @free="freeBlocker"
            />
            <VisitForm
              v-else-if="panel.kind === 'new' || panel.kind === 'change'"
              ref="panelView"
              :key="panel.kind"
              :day="data?.isPast ? undefined : picked"
              :view="view?.label"
              v-bind="
                panel.kind === 'new'
                  ? { time: panel.time, table: panel.table, people: panel.people }
                  : {
                      before: panel.reservation,
                      send: (c) => run((panel as { reservation: Reservation }).reservation, 'change', c, 'form'),
                    }
              "
              :late="late"
              @preview="preview = $event"
              @refused="readAgain"
              @entered="entered"
              @close="closeForm"
            />
            <TableForm
              v-else-if="panel.kind === 'table'"
              ref="panelView"
              :key="`${panel.reservation.id}-${panel.step}`"
              :reservation="panel.reservation"
              :step="panel.step"
              :free="panel.free"
              :send="
                (c) =>
                  run(
                    (panel as { reservation: Reservation }).reservation,
                    (panel as { step: ReservationStep }).step,
                    c,
                    'form',
                  )
              "
              :late="late"
              @close="closeForm"
            />
            <WalkIn
              v-else-if="panel.kind === 'walkIn'"
              ref="panelView"
              :people="panel.people"
              :table="panel.table"
              :late="late"
              @refused="readAgain"
              @close="dismiss"
              @seated="seated"
              @later="(people) => show({ kind: 'new', people })"
            />
            <TablePanel
              v-else-if="panel.kind === 'tableCard' && openedTable"
              ref="panelView"
              :day="data!"
              :table="openedTable"
              @close="dismiss"
              @open="open"
              @reserve="show({ kind: 'new', table: openedTable })"
              @seat="show({ kind: 'walkIn', table: openedTable })"
            />
          </template>
          <template #rest>
            <SegmentedChoice
              v-if="hasRequests"
              class="mx-2 mt-2 shrink-0"
              label="Liste"
              :options="tabs"
              :model-value="shownTab"
              @update:model-value="showTab"
            />
            <div
              ref="list"
              class="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3 [scrollbar-width:thin]"
              :class="hasRequests ? 'pt-1.5' : 'pt-2.5'"
            >
              <RequestList
                v-if="data && shownTab === 'requests'"
                :requests="requests"
                :is-blocked="isBlocked"
                :sending="sending"
                :failed="failed"
                :is-declining="decline.isDeclining"
                :is-cut="data?.requestsAre === 'cut'"
                @open="open"
                @step="tap"
                @rendered="measure"
              />
              <VisitList
                v-else-if="data"
                :day="data"
                :is-blocked="isBlocked"
                :sending="sending"
                :failed="failed"
                @open="open"
                @step="tap"
                @rendered="measure"
              />
            </div>
          </template>
        </SidePanel>
      </div>

      <!-- phones: over the name of the restaurant, where no step is tapped. The buttons below keep their place -->
      <div
        v-if="!isWide"
        class="pointer-events-none fixed inset-x-0 top-[max(env(safe-area-inset-top),var(--report,0px))] z-40 space-y-1 p-1 *:pointer-events-auto"
      >
        <DayNotice
          ref="declineLine"
          :notice="declineNotice"
          :busy="false"
          :held="isDecliningOpen"
          sends
          @undo="undoDecline"
          @close="decline.flush"
        />
        <DayNotice ref="noticeLine" :notice="notice" :busy="isUndoing" @undo="undo" @close="notice = null" />
      </div>
      <!-- phones: the two buttons are always within reach of the thumb -->
      <div v-if="!isWide" class="fixed inset-x-0 bottom-[var(--nav-bottom)] z-30 space-y-2 border-t bg-card px-3 py-2">
        <StaleNotice v-if="isStale" />
        <StaleNotice v-else-if="isWithoutRequests" of-requests />
        <div class="grid grid-cols-2 gap-2">
          <Button v-if="data && !data.isToday" variant="outline" size="touch" class="px-2" @click="go(undefined)"
            >Zurück zu heute</Button
          >
          <Button v-else variant="outline" size="touch" class="px-2" :aria-disabled="!hasTables" @click="openWalkIn"
            >Gäste jetzt setzen</Button
          >
          <Button id="neu" size="touch" class="px-2" @click="openNew"><Plus aria-hidden="true" />Reservierung</Button>
        </div>
      </div>
    </template>
    <AlertDialog v-model:open="askDiscard">
      <AlertDialogContent :key="asked">
        <AlertDialogHeader>
          <AlertDialogTitle>{{ question.title }}</AlertDialogTitle>
          <AlertDialogDescription>{{ question.text }}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{{ question.stay }}</AlertDialogCancel>
          <AlertDialogAction :variant="question.leave ? 'default' : 'destructive'" @click="discard">{{
            question.leave ?? "Verwerfen"
          }}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
