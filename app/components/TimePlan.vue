<script setup lang="ts">
import {
  Check,
  CircleQuestionMark,
  Clock,
  MessageSquareText,
  Settings2,
  TriangleAlert,
  Users,
  UtensilsCrossed,
} from "@lucide/vue";
import { useResizeObserver } from "@vueuse/core";
import type { DayTable, PlanView, Reservation, ReservationDay } from "#shared/types/backoffice";
import type { Bar, Gap, PlanSlot, RowItem, VisitPreview } from "~/utils/timePlan";

/**
 * The plan of a day: a row per table, the time runs to the right. A tap on a bar opens it, a tap on a free place starts
 * a new entry there. For screen readers it is a list per table, whose entries say everything the bars show.
 *
 * Times in which the restaurant is closed are hatched in every row, below everything else, and named above the hours.
 * They change nothing that can be tapped. In words they stand before the tables, and at each bar and gap in one.
 *
 * | key                | what happens                                                                          |
 * | ------------------ | ------------------------------------------------------------------------------------- |
 * | Tab                | into the plan and out of it: one place of it is in the order                          |
 * | left, right        | the bar or gap before and after; within a gap from one half hour to the next          |
 * | up, down           | the table above or below, at about the same time                                      |
 * | Enter, Space       | opens the bar, or starts the entry at the time that is shown                          |
 */
const props = defineProps<{
  day: ReservationDay;
  view: PlanView;
  selected?: string | null;
  preview?: VisitPreview | null;
  /** beside a form there is no room for what the colours mean */
  legend?: boolean;
  /** this person may change the tables */
  mayEdit?: boolean;
}>();
const emit = defineEmits<{ open: [r: Reservation]; create: [table: DayTable, slot: PlanSlot] }>();

const span = computed(() => props.view.to - props.view.from);
const x = (at: number) => ((at - props.view.from) / span.value) * 100;
const box = (from: number, to: number) => ({ left: `${x(from)}%`, width: `${x(to) - x(from)}%` });
const now = computed(() => props.day.now?.at ?? null);
const showsNow = computed(() => now.value !== null && now.value >= props.view.from && now.value <= props.view.to);
const past = computed(() => (now.value === null ? 0 : Math.min(100, Math.max(0, x(now.value)))));

const rooms = computed(() =>
  props.day.rooms.map((room) => ({
    ...room,
    rows: room.tables.map((table) => ({
      table,
      items: rowOf(table, props.day.reservations, props.view, now.value),
    })),
  })),
);
const rows = computed(() => rooms.value.flatMap((r) => r.rows));

/** an hour is never narrower than this, then the plan scrolls to the side */
const MIN_HOUR = 48;
const lineWidth = computed(() => `${Math.round((span.value / 60) * MIN_HOUR)}px`);
const style = computed(() => {
  const first = props.view.ticks[0]?.at ?? props.view.from;
  return {
    "--hour": `calc(100% * ${60 / span.value})`,
    "--first-hour": `calc(100% * ${(first - props.view.from) / span.value})`,
  };
});

/** a label at the edge of what is scrolled is shown whole or not at all */
const scrolled = ref({ left: 0, seen: Infinity, line: 0 });
function readScroll() {
  const el = scroller.value;
  const row = el?.querySelector<HTMLElement>(".plan-hours");
  if (!el || !row) return;
  const names = row.offsetLeft - EDGE;
  scrolled.value = { left: el.scrollLeft, seen: el.clientWidth - names, line: row.offsetWidth };
}
const EDGE = 24;
const HALF_LABEL = 19;
const isCutOff = (at: number) => {
  const { left, seen, line } = scrolled.value;
  if (!line) return false;
  const place = EDGE + (x(at) / 100) * line - left;
  return place < HALF_LABEL || place > seen - HALF_LABEL;
};

/** pixels; half of the label of now, and some space */
const HALF_NOW = 28;
const why = computed(() => closedAllDay(props.day));
const signs = computed(() => {
  const room = scrolled.value.line ? (HALF_NOW / scrolled.value.line) * span.value : 0;
  return props.view.closed.flatMap((c) => signIn(c, showsNow.value ? now.value : null, room) ?? []);
});

// the place that the keyboard is on
const active = ref<string | null>(null);
const cursor = ref<{ key: string; slot: PlanSlot } | null>(null);
const all = computed(() => rows.value.flatMap((r) => r.items));
const activeKey = computed(() =>
  all.value.some((i) => i.key === active.value) ? active.value : (all.value[0]?.key ?? null),
);
/** The time that a tap would take: under the pointer, or where the keyboard is. */
const slotOf = (gap: Gap): PlanSlot => {
  const at = cursor.value?.key === gap.key ? gap.slots.find((s) => s.at === cursor.value!.slot.at) : undefined;
  return at ?? stopsOf(gap)[0]!;
};
const plan = useTemplateRef<HTMLElement>("plan");
/** The gap in which the arrow keys go on from time to time: its closed times were said when it was entered. */
const stepped = ref<string | null>(null);
async function go(item: RowItem | undefined, slot?: PlanSlot) {
  if (!item) return;
  active.value = item.key;
  if (item.kind === "gap") cursor.value = { key: item.key, slot: slot ?? slotOf(item) };
  await nextTick();
  plan.value?.querySelector<HTMLElement>(`[data-key="${item.key}"]`)?.focus();
}
function onKey(event: KeyboardEvent, table: DayTable, item: RowItem) {
  const r = rows.value.findIndex((row) => row.table.id === table.id);
  const { items } = rows.value[r]!;
  const i = items.indexOf(item);
  const at = item.kind === "gap" ? slotOf(item).at : item.from;
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[event.key];
  if (!step) return;
  event.preventDefault();
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    if (item.kind === "gap") {
      const stops = stopsOf(item);
      const next = stops[stops.findIndex((s) => s.at >= at) + step];
      if (next) {
        stepped.value = item.key;
        return void go(item, next);
      }
    }
    const next = items[i + step];
    const stops = next?.kind === "gap" ? stopsOf(next) : [];
    return void go(next, step > 0 ? stops[0] : stops.at(-1));
  }
  for (let n = r + step; rows.value[n]; n += step) {
    const others = rows.value[n]!.items;
    if (!others.length) continue;
    const near = others.findLast((o) => o.from <= at) ?? others[0]!;
    return void go(near, near.kind === "gap" ? slotAt({ slots: stopsOf(near) }, at) : undefined);
  }
}

/** where the pointer is on the gap; -1 = the keyboard has pressed it */
function pointed(event: MouseEvent, gap: Gap) {
  const { left, width } = (event.currentTarget as HTMLElement).getBoundingClientRect();
  return slotAt(gap, gap.from + ((event.clientX - left) / width) * (gap.to - gap.from));
}
function hover(event: PointerEvent, gap: Gap) {
  if (event.pointerType === "mouse") cursor.value = { key: gap.key, slot: pointed(event, gap) };
}
const create = (event: MouseEvent, table: DayTable, gap: Gap) =>
  emit("create", table, event.detail ? pointed(event, gap) : slotOf(gap));
/** as far as an entry there would reach at least, so that it can be seen where it goes */
const ghostOf = (gap: Gap) => {
  const { at } = slotOf(gap);
  const width = gap.to - gap.from;
  const to = Math.min(gap.to, at + 90);
  return { left: `${((at - gap.from) / width) * 100}%`, width: `${((to - at) / width) * 100}%` };
};
const previewOn = (table: DayTable) => {
  const p = props.preview;
  if (!p?.from || !p.tableIds.includes(table.id)) return null;
  const to = Math.min(p.to ?? p.from + 120, props.view.to);
  return p.from < props.view.to && to > props.view.from ? box(Math.max(p.from, props.view.from), to) : null;
};

const WORDS = { asked: "Anfrage", booked: "reserviert", seated: "Gäste sind da", late: "überfällig", past: "" };
const partners = (r: Reservation, table: DayTable) => r.tables.filter((t) => t.id !== table.id).map((t) => t.name);
const ICONS = { asked: CircleQuestionMark, booked: null, seated: UtensilsCrossed, late: Clock, past: Check };
/** the second line of a bar after how many they are: what matters first, `short` where there is little room */
function facts(r: Reservation, table: DayTable): { long: string; short?: string; isExtra?: boolean }[] {
  const more = partners(r, table);
  return [
    !r.name && { long: "ohne Reservierung" },
    r.phase === "asked" && { long: "Anfrage" },
    r.phase === "late" && { long: r.said, short: r.said.replace(" zu spät", "") },
    r.phase === "missed" && { long: "nicht abgehakt" },
    r.blockedBy && { long: "Tisch noch besetzt" },
    r.phase === "over" && { long: `geplant bis ${r.until}`, short: `bis ${r.until}` },
    // the grey bar says it too
    r.phase === "gone" && { long: "gegangen", isExtra: true },
    more.length && { long: `mit ${more.join(", ")}` },
  ].filter((fact) => !!fact);
}
/** the reason is worth more than the word "Pers." */
const needsRoom = ({ phase }: Reservation) => phase === "late" || phase === "over";
/** what the colours mean; the hatching only while somebody stays longer */
const meanings = computed(() => {
  const asked = all.value.some((i) => i.kind === "bar" && i.reservation.phase === "asked");
  const longer = all.value.some((i) => i.kind === "bar" && i.reservation.stays);
  const isClosed = props.view.closed.length > 0;
  // more than four have room beside the name of the room only in short words
  const count = 3 + [asked, longer, isClosed].filter(Boolean).length;
  return [
    ["reserviert", LOOKS.booked],
    ...(asked ? [["Anfrage", LOOKS.asked]] : []),
    [count > 4 ? "sind da" : "Gäste sind da", LOOKS.seated],
    ...(longer ? [[isClosed ? "länger" : "bleiben länger", "plan-longer border-seated-line"]] : []),
    ["überfällig", LOOKS.late],
    ...(isClosed ? [[count > 5 ? "zu" : "geschlossen", "plan-closed border-input"]] : []),
  ];
});
const spoken = (bar: Bar, table: DayTable) => {
  const r = bar.reservation;
  return [
    `${guestName(r)}, ${r.people} Pers., ${r.time} bis ${r.until}`,
    r.timeNote,
    closedWords(bar, props.view.closed),
    partners(r, table).length && `zusammen mit ${partners(r, table).join(", ")}`,
    r.said || WORDS[lookOf(r)],
    r.blockedBy?.said,
    r.note,
  ]
    .filter(Boolean)
    .join(", ");
};
const spokenGap = (gap: Gap) =>
  [
    `Frei ab ${gap.slots[0]!.label}`,
    stepped.value !== gap.key && closedWords(gap, props.view.closed),
    `neue Reservierung um ${slotOf(gap).label} Uhr`,
  ]
    .filter(Boolean)
    .join(", ");
const isSelected = (bar: Bar) => bar.reservation.id === props.selected;

// the view that has begun opens at now, not at its beginning
const scroller = useTemplateRef<HTMLElement>("scroller");
useResizeObserver(scroller, readScroll);
async function showNow() {
  await nextTick();
  const el = scroller.value;
  if (!el || el.scrollWidth <= el.clientWidth) return;
  const line = el.querySelector<HTMLElement>("ul");
  const place = props.preview?.from ?? (showsNow.value ? now.value! : null);
  if (!line || place === null) return void (el.scrollLeft = 0);
  const names = line.offsetLeft - 24;
  // a new entry shows as much of itself as it can, now has some of what was before it
  const before = (el.clientWidth - names) * (props.preview?.from ? 0.06 : 0.35);
  // from a full hour on, so that its label is not cut
  const from = props.view.from + (((x(place) / 100) * line.offsetWidth - before) / line.offsetWidth) * span.value;
  const hour = props.view.ticks.findLast((t) => t.at <= from);
  el.scrollLeft = hour ? (x(hour.at) / 100) * line.offsetWidth : 0;
}
watch([() => props.view.label, () => props.day.day, () => props.preview?.from], showNow, { immediate: true });
/** a list of many tables: the place that is meant comes into view, wherever it was chosen */
async function showPlace() {
  await nextTick();
  const at = props.preview ? "[data-ghost]" : `[data-open="${props.selected}"]`;
  scroller.value?.querySelector(at)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}
/** a new entry is chosen before the day that has it was read */
const isThere = computed(() => all.value.some((i) => i.kind === "bar" && i.reservation.id === props.selected));
watch([() => props.preview?.tableIds.join(), () => props.preview?.from, () => props.selected, isThere], showPlace, {
  // the plan of another day comes anew, with the entry that was just made on it
  immediate: true,
});
</script>

<template>
  <section
    ref="plan"
    aria-label="Zeitplan der Tische"
    class="flex min-h-0 flex-col overflow-hidden rounded-2xl border bg-card"
    :style="{ maxHeight: `${rows.length * 72 + rooms.length * 28 + 47}px` }"
  >
    <p v-if="view.closed.length" class="sr-only">
      {{ why ? `Geschlossen: ${why}` : closedLabel(view.closed).replace("g", "G") }}
    </p>
    <div
      ref="scroller"
      class="@container flex min-h-0 flex-1 scroll-pt-10 scroll-pl-24 overflow-auto overscroll-contain lg:scroll-pl-28"
      :style="style"
      @scroll.passive="readScroll"
    >
      <div class="flex w-max min-w-full flex-none flex-col min-h-full">
        <!-- the time axis, read by nobody: every entry says its time. Now has a line of its own above the hours -->
        <div class="sticky top-0 z-30 flex h-[2.8125rem] shrink-0 border-b bg-card">
          <div class="sticky left-0 z-10 w-24 shrink-0 border-r bg-card lg:w-28">
            <NuxtLink
              v-if="mayEdit"
              to="/reservierungen/tische"
              class="flex size-full items-center gap-1.5 px-3 text-sm font-medium text-muted-foreground hover:bg-muted focus-visible:-outline-offset-2"
              ><Settings2 class="size-4 shrink-0" aria-hidden="true" />Tische<span class="sr-only">
                einrichten</span
              ></NuxtLink
            >
          </div>
          <div
            aria-hidden="true"
            class="relative mx-6 flex-1 text-sm text-muted-foreground"
            :style="{ minWidth: lineWidth }"
          >
            <span
              v-for="t in view.ticks"
              :key="t.at"
              :class="isCutOff(t.at) && 'invisible'"
              class="absolute bottom-0.5 -translate-x-1/2 text-[0.875rem] leading-5"
              :style="{ left: `${x(t.at)}%` }"
              >{{ t.label }}</span
            >
            <span
              v-for="c in view.closed"
              :key="c.from"
              class="absolute top-0.5 h-5 rounded-md bg-muted"
              :style="box(c.from, c.to)"
            />
            <span
              v-for="s in signs"
              :key="s.from"
              class="@container absolute top-0.5 h-5 text-center text-[0.8125rem] leading-5 whitespace-nowrap"
              :style="box(s.from, s.to)"
            >
              <!-- as many words as there is room for -->
              <span class="sticky right-1 left-25 hidden px-1 @min-[1.5rem]:inline-block lg:left-29">
                <template v-if="why"
                  ><span class="hidden @min-[14.5rem]:inline">Geschlossen: </span
                  ><span class="hidden @min-[9.5rem]:inline">{{ why }}</span></template
                >
                <span class="hidden @min-[5.25rem]:inline" :class="why && '@min-[9.5rem]:hidden'">geschlossen</span>
                <span class="@min-[5.25rem]:hidden">zu</span>
              </span>
            </span>
            <span
              v-if="showsNow"
              class="absolute top-0.5 -translate-x-1/2 rounded-md bg-late-line px-1.5 text-[0.8125rem] leading-5 font-semibold text-card"
              :style="{ left: `${past}%` }"
              >{{ day.now!.label }}</span
            >
          </div>
        </div>

        <template v-for="(room, r) in rooms" :key="room.id">
          <div class="h-7 shrink-0 border-b bg-muted text-muted-foreground">
            <!-- as wide as what is seen of the plan: a long name is cut, it never makes the plan wider -->
            <div class="sticky left-0 flex h-full w-[100cqw] items-center gap-4 px-3">
              <h3 class="min-w-0 truncate text-sm font-semibold" :title="room.name">
                {{ room.name }}
              </h3>
              <ul
                v-if="legend && r === 0"
                aria-label="Farben"
                class="ml-auto flex shrink-0 text-[0.8125rem]"
                :class="meanings.length > 4 ? 'gap-2.5' : 'gap-3.5'"
              >
                <li v-for="[name, look] in meanings" :key="name" class="flex items-center gap-1.5 whitespace-nowrap">
                  <span class="size-3.5 rounded-[3px] border" :class="look" />{{ name }}
                </li>
              </ul>
            </div>
          </div>
          <div
            v-for="{ table, items } in room.rows"
            :key="table.id"
            class="flex min-h-12 flex-1 shrink-0 basis-12 border-b last:border-b-0"
          >
            <div
              :id="`tisch-${table.id}`"
              class="sticky left-0 z-20 flex w-24 shrink-0 flex-col justify-center border-r bg-card px-3 lg:w-28"
            >
              <span
                class="line-clamp-2 leading-tight font-semibold wrap-anywhere"
                :class="tableTitle(table).length > 9 ? 'text-sm' : 'text-base'"
                :title="table.name"
                >{{ tableTitle(table) }}</span
              >
              <span
                v-if="tableTitle(table).length <= 18"
                class="truncate text-[0.8125rem] leading-tight text-muted-foreground"
                >{{ table.active ? `${seatsLabel(table)} Pers.` : "ausgeschaltet" }}</span
              >
            </div>
            <ul
              :aria-labelledby="`tisch-${table.id}`"
              class="plan-hours relative mx-6 flex-1"
              :style="{ minWidth: lineWidth }"
            >
              <li
                v-if="past > 0"
                aria-hidden="true"
                class="absolute inset-y-0 left-0 bg-foreground/4"
                :style="{ width: `${past}%` }"
              />
              <li
                v-for="c in view.closed"
                :key="c.from"
                data-closed
                aria-hidden="true"
                class="plan-closed absolute inset-y-0"
                :style="box(c.from, c.to)"
              />
              <li
                v-if="showsNow"
                aria-hidden="true"
                class="pointer-events-none absolute inset-y-0 -ml-px w-0.5 bg-late-line"
                :style="{ left: `${past}%` }"
              />
              <template v-for="item in items" :key="item.key">
                <li
                  v-if="item.kind === 'gap'"
                  class="absolute inset-y-0 focus-within:z-10"
                  :style="box(item.from, item.to)"
                >
                  <button
                    type="button"
                    class="group relative block size-full cursor-pointer outline-none"
                    :data-key="item.key"
                    :tabindex="item.key === activeKey ? 0 : -1"
                    @focus="active = item.key"
                    @blur="stepped = null"
                    @keydown="onKey($event, table, item)"
                    @pointermove="hover($event, item)"
                    @click="create($event, table, item)"
                  >
                    <span class="sr-only">{{ spokenGap(item) }}</span>
                    <span
                      aria-hidden="true"
                      class="absolute inset-y-0.5 hidden min-w-fit items-center justify-center rounded-lg border-2 border-dashed border-primary bg-accent px-1.5 text-sm font-semibold whitespace-nowrap text-accent-foreground group-focus-visible:flex group-focus-visible:border-solid [@media(hover:hover)]:group-hover:flex"
                      :style="ghostOf(item)"
                      >+ {{ slotOf(item).label }}</span
                    >
                  </button>
                </li>
                <template v-else>
                  <li
                    v-if="item.reservation.stays"
                    aria-hidden="true"
                    class="plan-longer absolute inset-y-0.5 rounded-r-lg border border-l-0 border-seated-line"
                    :style="box(Math.max(item.to, view.from), Math.min(item.reservation.stays, view.to))"
                  />
                  <li class="absolute inset-y-0.5" :style="box(item.from, item.to)" :title="spoken(item, table)">
                    <button
                      type="button"
                      class="relative block size-full min-w-6 cursor-pointer rounded-lg border text-left focus-visible:z-10"
                      :class="[
                        LOOKS[lookOf(item.reservation)],
                        item.isCut.start && 'rounded-l-none border-l-0',
                        item.isCut.end && 'rounded-r-none border-r-0',
                        isSelected(item) && 'ring-2 ring-foreground',
                      ]"
                      :data-key="item.key"
                      :data-open="item.reservation.id"
                      :tabindex="item.key === activeKey ? 0 : -1"
                      :aria-current="isSelected(item) || undefined"
                      @focus="active = item.key"
                      @keydown="onKey($event, table, item)"
                      @click="emit('open', item.reservation)"
                    >
                      <span class="sr-only">{{ spoken(item, table) }}</span>
                      <!-- the text of a short visit goes on beside its bar, as far as the table is free -->
                      <span
                        aria-hidden="true"
                        class="@container pointer-events-none absolute inset-y-0 left-0 flex flex-col justify-center"
                        :class="item.isShort ? 'pl-1' : 'px-1.5'"
                        :style="{ width: `${((item.textTo - item.from) / (item.to - item.from)) * 100}%` }"
                      >
                        <span class="flex min-w-0 items-center gap-1 leading-tight font-semibold">
                          <component
                            :is="ICONS[lookOf(item.reservation)]"
                            v-if="ICONS[lookOf(item.reservation)] && !item.isShort"
                            class="size-3.5 shrink-0"
                            :class="
                              {
                                asked: 'text-booked-line',
                                seated: 'text-success',
                                late: 'text-late-foreground',
                                past: '',
                                booked: '',
                              }[lookOf(item.reservation)]
                            "
                          />
                          <TriangleAlert v-if="item.reservation.blockedBy" class="size-3.5 shrink-0" />
                          <span
                            class="text-[0.9375rem]"
                            :class="
                              item.isShort
                                ? ['overflow-hidden whitespace-nowrap', item.reservation.name && 'plan-fade']
                                : 'truncate'
                            "
                            ><template v-if="item.reservation.name"
                              ><bdi>{{ item.reservation.name }}</bdi></template
                            ><template v-else-if="item.isShort"
                              ><Users class="mr-0.5 inline size-3.5 align-[-0.125rem]" />{{
                                item.reservation.people
                              }}</template
                            ><template v-else>{{ item.reservation.people }} Pers.</template></span
                          >
                        </span>
                        <!-- what does not fit goes to a line that is not seen: whole words or nothing -->
                        <span
                          v-if="item.reservation.name || !item.isShort"
                          class="plan-facts flex h-4 flex-wrap overflow-hidden text-[0.8125rem] leading-4"
                        >
                          <span v-if="item.reservation.name"
                            ><Users
                              class="mt-0.5 mr-0.5 size-3 align-top"
                              :class="
                                needsRoom(item.reservation)
                                  ? 'inline @min-[7.5rem]:hidden'
                                  : 'inline @min-[3.25rem]:hidden'
                              "
                            />{{ item.reservation.people
                            }}<span
                              :class="needsRoom(item.reservation) ? '@max-[7.5rem]:hidden' : '@max-[3.25rem]:hidden'"
                            >
                              Pers.</span
                            ></span
                          >
                          <span
                            v-for="fact in facts(item.reservation, table)"
                            :key="fact.long"
                            :class="fact.isExtra && '@max-[7.5rem]:hidden'"
                          >
                            <template v-if="fact.short"
                              ><span class="@max-[10.5rem]:hidden">{{ fact.long }}</span
                              ><span class="@min-[10.5rem]:hidden">{{ fact.short }}</span></template
                            >
                            <template v-else>{{ fact.long }}</template>
                          </span>
                          <span v-if="item.reservation.note"
                            ><MessageSquareText class="mt-0.5 inline size-3.5 align-top"
                          /></span>
                          <span v-if="item.reservation.note" class="plan-note">{{ item.reservation.note }}</span>
                        </span>
                      </span>
                    </button>
                  </li>
                </template>
              </template>
              <li
                v-if="previewOn(table)"
                data-ghost
                aria-hidden="true"
                class="pointer-events-none absolute inset-y-0.5 z-10 flex items-center justify-center overflow-hidden rounded-lg border-2 border-dashed border-primary bg-accent px-1.5 text-sm font-semibold text-accent-foreground"
                :style="previewOn(table)!"
              >
                <span class="truncate">{{ preview!.label || "Neu" }}</span>
              </li>
            </ul>
          </div>
        </template>
      </div>
    </div>
  </section>
</template>
