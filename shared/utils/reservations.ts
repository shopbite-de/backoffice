import type { RequestState, Reservation, ReservationDay, ReservationPhase, ReservationStep } from "../types/backoffice";

/** The words of a step, by where the reservation stands. */
export function stepLabel(step: ReservationStep, phase: ReservationPhase): string {
  switch (step) {
    case "confirm":
      return "Zusagen";
    case "decline":
      return "Ablehnen";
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
/**
 * The step that takes this one back, when the plugin names it. None does for the answer to a request: a "no" is sent
 * only after a moment instead (`useDecline`), and what was confirmed can be cancelled like any other reservation.
 */
export const UNDO: Partial<Record<ReservationStep, ReservationStep>> = {
  seat: "no-show",
  free: "resume",
  cancel: "restore",
};

/** Why nobody can come on this day at all; null = they can, or nobody knows. */
export const closedAllDay = ({ holiday, hours }: Pick<ReservationDay, "holiday" | "hours">) =>
  holiday ? "Feiertag oder Urlaub" : hours === "" ? "Ruhetag" : null;

/** Guests who came without a reservation gave no name. */
export const guestName = ({ name }: Pick<Reservation, "name">) => name || "Ohne Reservierung";

/** A request of a guest that the staff can still answer, also late. */
export const awaitsAnswer = ({ phase, steps }: Pick<Reservation, "phase" | "steps">) =>
  phase === "asked" || (phase === "unanswered" && steps.includes("confirm"));
/** "Zugesagt (theke, 18:31)"; empty while nobody has answered */
export const answerOf = (request: RequestState | null | undefined) =>
  request?.answer ? `${request.answer}${request.by ? ` (${request.by})` : ""}` : "";
/** "2 weitere Anfragen mit dieser Nummer"; empty when there is no other */
export const sameNumberLabel = ({ request }: Reservation) =>
  request?.sameNumber
    ? `${request.sameNumber} weitere ${request.sameNumber === 1 ? "Anfrage" : "Anfragen"} mit dieser Nummer`
    : "";
/** Nothing is left to do with it. */
export const isFinished = (r: Pick<Reservation, "phase" | "steps">) =>
  ["gone", "noShow", "cancelled", "declined"].includes(r.phase) || (r.phase === "unanswered" && !awaitsAnswer(r));
/** It takes its table from others, or did: it is on the plan. */
export const takesTable = ({ phase }: Pick<Reservation, "phase">) =>
  !["noShow", "cancelled", "declined", "unanswered"].includes(phase);
/** It counts as a reservation of the day; a request does so once the staff has said yes. */
export const isBooked = (r: Pick<Reservation, "phase">) => takesTable(r) && r.phase !== "asked";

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
export function shortDay(day: string, now = Date.now()): string {
  const at = new Date(`${day}T12:00:00Z`);
  const name = `${at.toLocaleDateString("de-DE", { weekday: "short", timeZone: "UTC" }).replace(".", "")}.`;
  const isNear = Math.abs(at.getTime() - now) < 6 * 864e5;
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
