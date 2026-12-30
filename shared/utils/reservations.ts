import type { Reservation, ReservationPhase, ReservationStep } from "../types/backoffice";

/** The words of a step, by where the reservation stands. */
export function stepLabel(step: ReservationStep, phase: ReservationPhase): string {
  switch (step) {
    case "seat":
      return phase === "noShow" ? "Doch noch gekommen" : "Gäste sind da";
    case "free":
      return "Gäste sind weg";
    case "change":
      return "Ändern";
    case "no-show":
      return phase === "seated" || phase === "over" ? "Doch nicht da" : "Nicht gekommen";
    case "cancel":
      return "Stornieren";
    case "restore":
      return "Stornierung zurücknehmen";
    case "resume":
      return "Gäste sind noch da";
  }
}
/** The step that takes this one back, when the plugin names it. */
export const UNDO: Partial<Record<ReservationStep, ReservationStep>> = {
  seat: "no-show",
  free: "resume",
  cancel: "restore",
};

/** Guests who came without a reservation gave no name. */
export const guestName = ({ name }: Pick<Reservation, "name">) => name || "Ohne Reservierung";

/** Nothing is left to do with it. */
export const isFinished = ({ phase }: Reservation) => ["gone", "noShow", "cancelled"].includes(phase);

export const personsLabel = (people: number) => (people === 1 ? "1 Person" : `${people} Personen`);
export function tablesLabel(tables: { name: string }[]): string {
  if (!tables.length) return "Kein Tisch";
  if (tables.length === 1) return tableTitle(tables[0]!);
  const names = tables.map((t) => t.name).join(" + ");
  return tables.some((t) => tableTitle(t) === t.name) ? names : `Tische ${names}`;
}
/** "Tisch 7", but "Stammtisch" and "Fensterplatz": a name that is a word needs no "Tisch" before it. */
export const tableTitle = ({ name }: { name: string }) => (/^\p{L}{4,}/u.test(name) ? name : `Tisch ${name}`);
export const seatsLabel = ({ minPeople, maxPeople }: { minPeople: number; maxPeople: number }) =>
  minPeople === maxPeople ? String(maxPeople) : `${minPeople}–${maxPeople}`;
/** "19:00 Uhr", "02:15 Uhr (nach Mitternacht, Sommerzeit)" */
export const timeOf = ({ time, timeNote }: Pick<Reservation, "time" | "timeNote">) =>
  `${time} Uhr${timeNote ? ` (${timeNote})` : ""}`;
/** "Do.", and from a week on "Do. 14.1." */
export function shortDay(day: string): string {
  const at = new Date(`${day}T12:00:00Z`);
  const name = `${at.toLocaleDateString("de-DE", { weekday: "short", timeZone: "UTC" }).replace(".", "")}.`;
  const isNear = Math.abs(at.getTime() - Date.now()) < 6 * 864e5;
  return isNear ? name : `${name} ${at.getUTCDate()}.${at.getUTCMonth() + 1}.`;
}
/** "1 Std. 30 Min." */
export function minutesLabel(minutes: number): string {
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  return [hours && `${hours} Std.`, rest && `${rest} Min.`].filter(Boolean).join(" ");
}

/** The details of a reservation as a form has them. */
export interface VisitForm {
  people: number | null;
  startsAt: string;
  name: string;
  phone: string;
  note: string;
}
/** What a form changes, for the step `change`; the tables have a rule of their own (`useTableChoice`). */
export function changeOf(before: Reservation, form: VisitForm) {
  const differs = (text: string, stored: string | null) => text.trim() !== (stored ?? "");
  return {
    ...(form.people && form.people !== before.people && { people: form.people }),
    ...(form.startsAt && form.startsAt !== before.startsAt && { startsAt: form.startsAt }),
    ...(form.name.trim() && differs(form.name, before.name) && { name: form.name.trim() }),
    ...(differs(form.phone, before.phone) && { phone: form.phone.trim() || null }),
    ...(differs(form.note, before.note) && { note: form.note.trim() || null }),
  };
}
/** What a changed visit asks of the tables it has: enough seats, to be free at another time, or nothing new. */
export const needsOf = (before: Reservation, people: number, startsAt: string) =>
  people > before.people ? "seats" : startsAt !== before.startsAt ? "time" : "nothing";
