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

/** `orders`: those still to be made, none also when this person may not read orders; null = could not be checked. */
export interface HolidayWithOrders extends Holiday {
  orders: HolidayOrder[] | null;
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
  shippingMethods: ShippingMethodLeadTime[];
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
 * One list of extras, kept once and used at many dishes (La Fattoria: "Pizza Extras" at every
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
export type Capability = "orders" | "settings" | "menu" | "hours";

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
