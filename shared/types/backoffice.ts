/** Shapes the backoffice API returns: gastro words, not Shopware entities. */

export type OrderStatus = "neu" | "in_arbeit" | "fertig" | "storniert";

export interface OrderLine {
  quantity: number;
  label: string;
  extras: string[];
}

export interface OrderSummary {
  id: string;
  number: string;
  channel: string;
  createdAt: string;
  status: OrderStatus;
  total: number;
  mode: "lieferung" | "abholung";
  customer: string;
  address: string | null;
  /** the guest's number for a quick call, from the address */
  phone: string | null;
  /** chosen time from the checkout ("Wunschzeit: 19:30" in the comment), without the prefix */
  wishedTime: string | null;
  /** the guest's own note, without the wished time and day */
  comment: string | null;
  payment: { method: string; paid: boolean } | null;
  lines: OrderLine[];
  /** "Jetzt drucken": requested and last printed (custom fields of the ShopBite plugin, ISO times) */
  printRequestedAt: string | null;
  printedAt: string | null;
  /** null = an order for the day it was placed on */
  preorder: Preorder | null;
  /** due on an earlier day and not finished: that day, "Freitag, 1. Januar"; not counted in today */
  leftFrom: string | null;
  /** null = nothing to say but the two times above */
  receipt: OrderReceipt | null;
  /** in progress, and its receipt printed before anybody had to be there: no bell (server/utils/printerOff.ts) */
  quiet: boolean;
}

/** An order for a later day than the one it was placed on, ready to show in the time zone of its branch. */
export interface Preorder {
  /** due after today: in the list of later days, not in "Heute" */
  later: boolean;
  /** "2027-01-02", to group by */
  day: string;
  /** "Samstag, 2. Januar" */
  dayLabel: string;
  /** "18:30", null = the wished moment cannot be read, and the day is that of the receipt */
  time: string | null;
  /** when it was placed, "Donnerstag, 31. Dezember um 19:04 Uhr" */
  placed: string;
}

/** A receipt that prints at a set time (table: server/utils/preorders.ts). */
export interface OrderReceipt {
  state: "waiting" | "off" | "due" | "overdue" | "missing";
  text: string;
}

export interface MenuDish {
  id: string;
  number: string;
  name: string;
  onMenu: boolean;
  price: number | null;
  allergensChecked: boolean;
}

export interface MenuSection {
  id: string;
  name: string;
  /** dishes directly in the section */
  dishes: MenuDish[];
  /** sub-sections in menu order, each with its dishes */
  subsections: { id: string; name: string; dishes: MenuDish[] }[];
}

export interface OpeningInterval {
  dayOfWeek: number; // 1 = Montag … 7 = Sonntag (like the storefront)
  openingTime: string; // "HH:MM"
  closingTime: string;
}

/** A closed period of a branch (holiday, company vacation), whole days "YYYY-MM-DD" inclusive. */
export interface Holiday {
  id: string;
  start: string;
  end: string;
}

/** An order for a day on which the branch will be closed. */
export interface HolidayOrder {
  id: string;
  number: string;
  customer: string;
  phone: string | null;
  /** "Samstag, 2. Januar um 18:30 Uhr" */
  when: string;
}

/** A table reservation for such a day. */
export interface HolidayReservation {
  id: string;
  /** the page it is on; after midnight still the day before */
  day: string;
  /** "Samstag, 2. Januar um 19:00 Uhr" */
  when: string;
  people: number;
  name: string;
  phone: string | null;
}

/**
 * `orders`: those still to be made, none also when this person may not read orders; null = could not be checked.
 * `reservations`: those still to come, in the same way; none also where there is no reservation book.
 */
export interface HolidayWithOrders extends Holiday {
  orders: HolidayOrder[] | null;
  reservations: HolidayReservation[] | null;
}

/** Whether the branch keeps a reservation book: `missing` = the installed plugin does not know it. */
export type ReservationMode = "book" | "off" | "missing";

/** How long a visit takes: up to so many people, null = everybody else (always the last one). */
export interface VisitDuration {
  upToPeople: number | null;
  minutes: number;
}

/** What guests may ask for in the shop. */
export interface OnlineRequests {
  isOn: boolean;
  /** how long before the visit at the latest */
  minimumNoticeMinutes: number;
  daysAhead: number;
  /** how long before the closing guests arrive at the latest */
  lastArrivalMinutes: number;
  largestOnlineGroup: number;
  /** how long a request holds its table, counted in opening time */
  holdMinutes: number;
}

export interface ReservationSettings {
  mode: ReservationMode;
  /** null = the installed plugin does not know requests by guests, or the book is off */
  online: OnlineRequests | null;
  /** guests can have messages about their table on their device; null = the plugin has none, or the book is off */
  messages: boolean | null;
  /** with them on, the guest also gets one when the restaurant cancels their table (plugin newer than 1.22.0) */
  tellsCancelled: boolean;
  durations: VisitDuration[];
  deleteAfterDays: number;
  /** when old reservations were deleted last, "Dienstag, 29. Dezember um 03:00 Uhr"; null = never yet */
  lastDeletion: string | null;
  /** it should have run and did not: guest data stays longer than it should */
  deletionOverdue: boolean;
}

export interface DiningTable {
  id: string;
  name: string;
  minPeople: number;
  maxPeople: number;
  active: boolean;
}
export interface DiningRoom<T extends DiningTable = DiningTable> {
  id: string;
  name: string;
  active: boolean;
  tables: T[];
}
/** Rooms and tables in the restaurant's order. `revision` goes back with the next change. */
export interface RoomPlan {
  revision: number;
  /** `upcoming`: how many reservations are still to come */
  rooms: DiningRoom<DiningTable & { upcoming: number }>[];
}

/** What the staff does with a reservation; the plugin names the ones that are possible. */
export type ReservationStep =
  "confirm" | "decline" | "seat" | "free" | "change" | "no-show" | "cancel" | "restore" | "resume";

/** Where a reservation stands at this moment (table: server/utils/reservations.ts). */
export type ReservationPhase =
  | "asked"
  | "unanswered"
  | "declined"
  | "expected"
  | "due"
  | "late"
  | "missed"
  | "seated"
  | "over"
  | "gone"
  | "noShow"
  | "cancelled"
  | "other";

export interface Reservation {
  id: string;
  /** what the person saw, sent back with a step */
  revision: number;
  phase: ReservationPhase;
  /** its bar in the plan (`PlanMinute`): from when its guests have the table, or should, until they leave */
  from: PlanMinute;
  to: PlanMinute;
  /** they stay longer than planned: until now */
  stays: PlanMinute | null;
  /** "2027-01-02", the day whose service it belongs to */
  day: string;
  /** "Samstag, 2. Januar" */
  dayLabel: string;
  /** an instant, to be sent back; never to compute with */
  startsAt: string;
  /** "19:00" and "21:00" in the restaurant's time zone */
  time: string;
  until: string;
  /** what `time` alone does not say: "nach Mitternacht", "Sommerzeit" when the clock change brings it twice */
  timeNote: string | null;
  /** the time of day on any day, to find it on another one; only to compare */
  clock: string;
  people: number;
  name: string;
  phone: string | null;
  note: string | null;
  tables: { id: string; name: string; room: string }[];
  /** the most likely one first */
  steps: ReservationStep[];
  /** its state in words, "Seit 20 Min. überfällig"; empty when there is nothing to say yet */
  said: string;
  /** it began yesterday and still has its table */
  fromYesterday: boolean;
  /** guests who still sit at its table when it is due, only with the day of today */
  blockedBy: { id: string; said: string } | null;
  /** only when a guest has asked for it in the shop */
  request: RequestState | null;
}

/** A request of a guest, in words (table: server/utils/reservations.ts). */
export interface RequestState {
  /** "Heute", "Morgen", "Sa. 9.1." */
  day: string;
  /** "Antwort bis 18:50", "Zeit vorbei"; null once it was answered */
  hold: string | null;
  /** its table is held for less than half an hour more, or no longer */
  isUrgent: boolean;
  /** how many other requests with the same telephone number wait as well */
  sameNumber: number;
  /** what became of it: "Zugesagt", "Vom Gast storniert"; null while nobody has answered */
  answer: string | null;
  /** who and when, "theke, 18:31"; null when nothing is known of it */
  by: string | null;
  /** the guest has cancelled, and the visit has not begun: the staff should notice */
  isNews: boolean;
}

/** Which requests of guests still wait for an answer; null = the plugin does not know them. No guest data. */
export interface WaitingRequests {
  ids: string[] | null;
}

/** A place on the time axis of the plan, in minutes. Only to compare and to draw with; never a time to show or send. */
export type PlanMinute = number;

/** Whether a table is taken at this moment. */
export interface TableNow {
  id: string;
  /** `over`: the guests stay longer than planned; `reserved`: they should be there by now */
  use: "free" | "seated" | "over" | "reserved";
  guest: string | null;
  /** "frei bis 19:30", "besetzt bis 21:00" */
  said: string;
}

export interface DayTable extends DiningTable {
  /** at this moment, only today */
  now: Omit<TableNow, "id"> | null;
}

/** A part of the day that is shown at once: noon or evening. */
export interface PlanView {
  /** "Mittag", "Abend" */
  label: string;
  from: PlanMinute;
  to: PlanMinute;
  /** the full hours */
  ticks: { at: PlanMinute; label: string }[];
  /** when a new visit can begin: every quarter of an hour that is ahead and within the opening hours */
  slots: { at: PlanMinute; startsAt: string; label: string; clock: string }[];
  /** when the restaurant is closed, in order: "ab 23:00", "von 14:30 bis 17:00"; none also when nobody knows */
  closed: ClosedTime[];
}
export interface ClosedTime {
  from: PlanMinute;
  to: PlanMinute;
  label: string;
}

/** The book of one day. All times are ready to show, in the restaurant's time zone. */
export interface ReservationDay {
  /** what guests wait for, whatever the day, the most urgent first; null = the plugin does not know it */
  requests: Reservation[] | null;
  /** `failed`: they could not be read, the day could; `cut`: there are more whose time has run out than `requests` has */
  requestsAre: "known" | "failed" | "cut";
  /** those the page has asked about (`asked`) that wait no longer: what became of them */
  answered: Reservation[];
  day: string;
  /** "Samstag, 2. Januar" */
  label: string;
  isToday: boolean;
  isPast: boolean;
  previous: string;
  next: string;
  holiday: boolean;
  /** "17:00 bis 22:00", empty = closed all day, null = the plugin does not say */
  hours: string | null;
  reservations: Reservation[];
  /** the tables of the plan in the restaurant's order; one that is switched off only while it has reservations */
  rooms: { id: string; name: string; tables: DayTable[] }[];
  /** none = no opening hours and nothing entered */
  views: PlanView[];
  /** which one matters at this moment, on another day the last */
  view: number;
  /** only today */
  now: { at: PlanMinute; label: string } | null;
}

export interface TimeOption {
  /** an instant, to be sent back */
  startsAt: string;
  label: string;
  /** what `label` alone does not say, as in `Reservation` */
  note: string | null;
  clock: string;
  /** its bar in the plan; the planned end is known only with a number of people */
  at: PlanMinute;
  to: PlanMinute | null;
  /** the part of the day it is in, an index of `parts` */
  part: number;
  /** whether so many people find a table; null = nobody has said how many yet */
  free: boolean | null;
}

/** When guests can come on a day. */
export interface ReservationTimes {
  day: string;
  label: string;
  isToday: boolean;
  today: string;
  /** the next days to choose from with one tap */
  days: { day: string; name: string; date: string; label: string; closed: boolean }[];
  /** "Mittag", "Abend"; none when there is nothing to choose */
  parts: string[];
  /** why there are no times; null = there are some */
  closed: "past" | "holiday" | "closed" | "over" | null;
  times: TimeOption[];
}

export interface FreeTable {
  id: string;
  name: string;
  room: string;
  minPeople: number;
  maxPeople: number;
  /** alone large enough, and not too large */
  fits: boolean;
  /** guests from before are past their time and nobody has said that they left */
  stillSeated: boolean;
}

/** The free tables for a visit, the best one first. `suggested` can be several of one room for a group. */
export interface FreeTables {
  suggested: string[];
  tables: FreeTable[];
  /** the planned end, "21:00"; not known in a refusal */
  until: string | null;
}

/** A table for guests who have come without a reservation. */
export interface WalkInTable extends FreeTable {
  /** "frei bis Ladenschluss", "frei bis 21:30", "nur 50 Min., dann reserviert" */
  said: string;
  /** the planned end to send when the next guests come before the usual one */
  until: string | null;
}
export interface WalkInTables {
  /** one or several, for the usual length of a visit */
  suggested: string[];
  tables: WalkInTable[];
}

/** Why the reservation book did not do what was asked, in `data` of the error (table: server/utils/reservations.ts). */
export interface ReservationRefusal {
  reason:
    "invalid" | "time" | "gone" | "off" | "missing" | "taken" | "changed" | "tableInUse" | "tablesChanged" | "busy";
  /** `invalid`: which field */
  field?: string;
  /** `taken`: the ones that are not free, and those that are */
  tableIds?: string[];
  free?: FreeTables;
  /** `changed`: the present one */
  reservation?: Reservation;
  /** `tablesChanged`: the present plan */
  plan?: RoomPlan;
}

export type Fulfillment = "delivery" | "pickup";

/** A shipping method of the branch with the time guests see for it (custom fields of the ShopBite plugin). */
export interface ShippingMethodLeadTime {
  id: string;
  name: string;
  fulfillment: Fulfillment; // shopbite_fulfillment
  leadTimeMinutes: number; // max of the shipping method's delivery time in minutes, or the default when unset
  leadTimeMinutesSet: boolean; // false: the storefront shows the default `leadTimeMinutes`
  editable: boolean; // false when the method is also used by branches this person is not bound to
}

/** Whether the shop is open by its hours and holidays, apart from any pause (table: server/utils/openingStatus.ts). */
export interface OpeningStatus {
  open: boolean;
  /** why it is closed, null while open */
  reason: "holiday" | "closingDay" | "hours" | null;
  /** the next opening, ready to show ("17:30 Uhr", "morgen um 17:30 Uhr"), null = open, or none is entered */
  next: string | null;
  /** guests can order for a service of today: before opening too, but not shortly before the last closing */
  takesOrders: boolean;
  /** how long this counts at most, from the moment it was asked for */
  validForSeconds: number;
}

/** What is so once a timed pause has ended. */
export type AfterPause = Pick<OpeningStatus, "open" | "next">;

export interface ShopSettings {
  /** the branch these settings belong to: a late answer must not show on another branch's card */
  channelId: string;
  /** the pause switch alone: false while a pause with or without an end runs */
  orderingOpen: boolean;
  /** when a timed pause ends, ready to show ("22:00", "morgen 02:00", shop time zone); null = no timed pause */
  pausedUntil: string | null;
  /** null = hours or holidays could not be read, so nobody knows whether the shop is open */
  opening: OpeningStatus | null;
  /** null = no timed pause, or as above */
  afterPause: AfterPause | null;
  /** "Bis heute Abend" can be offered: the plugin knows timed pauses, and today has a service left or nobody knows */
  canPauseUntilTonight: boolean;
  /** how far ahead guests can order, "bis Mittwoch, 6. Januar" or "aus"; missing = the plugin does not know it */
  preorders?: string;
  shippingMethods: ShippingMethodLeadTime[];
}

/** How many days ahead guests can order, as the management sets it (tables: server/utils/preorderDays.ts). */
export interface PreorderSettings {
  /** 0 = only for today; null = the installed plugin does not know it */
  days: number | null;
  /** what each choice from 0 to 14 days means, "Gäste können bis Mittwoch, 6. Januar bestellen." */
  choices: string[];
  /** still to be made after today: how many days ahead, "Sa., 2. Januar", how many; null = could not be checked */
  orders: { ahead: number; day: string; count: number }[] | null;
}

/** A dish with everything the restaurant edits; mapped onto Shopware in server/utils/dishes.ts. */
export interface DishDetail {
  id: string;
  number: string;
  name: string;
  description: string;
  onMenu: boolean;
  price: number;
  taxRate: number;
  sectionIds: string[];
  ingredients: string[]; // property group "Hauptzutaten"
  diet: "vegan" | "vegetarisch" | null; // groups "Vegan" / "Vegetarisch" with option "Ja"
  properties: { group: string; options: string[] }[]; // every other property group
  allergens: string[]; // keys of ALLERGENS, group "Allergene"
  additives: string[]; // keys of ADDITIVES, group "Zusatzstoffe"
  allergensChecked: boolean; // custom field shopbite_allergens_checked: the lists above are complete
  tags: string[];
  searchKeywords: string[];
  dimensions: { width: number | null; height: number | null; length: number | null; weight: number | null };
  upsell: boolean; // custom field shopbite_cart_upsell
  printType: "number" | "label"; // custom field shopbite_receipt_print_type
  deliveryTimeFactor: number; // custom field shopbite_delivery_time_factor
  seo: { title: string; description: string; keywords: string };
  extras: { id: string | null; name: string; productIds: string[] }[]; // cross-sellings "productList"
  /** extras groups (product streams) the dish uses, see ExtraGroup */
  extraGroupIds: string[];
  variants: { group: string; options: { name: string; surcharge: number }[] }[];
}

export type DishInput = Omit<DishDetail, "id" | "number" | "taxRate">;

export interface DishFormOptions {
  /** sections with their sub-sections, in menu order */
  sections: { id: string; name: string; children: { id: string; name: string }[] }[];
  ingredients: string[];
  propertyGroups: { name: string; options: string[] }[];
  extraCandidates: ExtraProduct[];
  extraGroups: ExtraGroup[];
  tags: string[];
}

export interface ExtraProduct {
  id: string;
  number: string;
  name: string;
}

/**
 * One list of extras, kept once and used at many dishes (e.g. "Pizza Extras" at every
 * pizza). In Shopware a product stream, linked to each dish by a "productStream" cross-selling.
 */
export interface ExtraGroup {
  id: string;
  name: string;
  /** false: the stream has other conditions than "Produkt ist eins von", change it in the Shopware Administration */
  editable: boolean;
  /** the products of the condition, in stored order (editable groups only) */
  productIds: string[];
  /** what the group shows at the dishes right now */
  products: ExtraProduct[];
  dishCount: number;
}

export interface ExtraGroupList {
  groups: ExtraGroup[];
  candidates: ExtraProduct[];
}

/** A menu section (Shopware category under the channel's menu category). */
export interface MenuSectionDetail {
  id: string;
  name: string;
  /** null = a section of the menu, otherwise its sub-section (two levels, like the storefront) */
  parentId: string | null;
  visible: boolean;
  /** dishes of the section including its sub-sections */
  dishCount: number;
  children: MenuSectionDetail[];
  seo: { title: string; description: string; path: string; pathIsCustom: boolean };
}

/**
 * What a person may do in the backoffice, derived from their Shopware ACL
 * role (Shopware still checks every call). Two roles for now:
 * Management (everything) and Personal (orders and ordering settings).
 */
export type Capability = "orders" | "settings" | "menu" | "hours" | "reservations" | "reservationSetup";

export type StaffRole = "management" | "personal";

/** A device the person can log in with by fingerprint or face (WebAuthn passkey). */
export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface PasskeyList {
  enabled: boolean;
  passkeys: Passkey[];
}
