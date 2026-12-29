import type { Reservation, ReservationPhase, ReservationStep } from "../types/backoffice";

/** The words of a step, by where the reservation stands. */
export function stepLabel(step: ReservationStep, phase: ReservationPhase): string {
  const isHere = phase === "seated" || phase === "over";
  switch (step) {
    case "seat":
      return phase === "noShow" ? "Doch noch gekommen" : "Gäste sind da";
    case "free":
      return "Tisch ist frei";
    case "move":
      return isHere ? "Tisch wechseln" : "Verschieben";
    case "no-show":
      return isHere ? "Doch nicht da" : "Nicht gekommen";
    case "cancel":
      return "Stornieren";
  }
}

/** How many steps are visible at once; who is late may come or not, everybody else has one likely step. */
export const mainSteps = ({ phase, steps }: Reservation) =>
  steps.slice(0, phase === "late" || phase === "missed" ? 2 : 1);
export const moreSteps = (reservation: Reservation) => reservation.steps.slice(mainSteps(reservation).length);

/** Nothing is left to do with it. */
export const isFinished = ({ phase }: Reservation) => ["gone", "noShow", "cancelled"].includes(phase);

export const personsLabel = (people: number) => (people === 1 ? "1 Person" : `${people} Personen`);
export const tablesLabel = (tables: { name: string }[]) =>
  tables.length ? `${tables.length === 1 ? "Tisch" : "Tische"} ${tables.map((t) => t.name).join(" + ")}` : "Kein Tisch";
/** "19:00 Uhr", "02:15 Uhr (nach Mitternacht, Sommerzeit)" */
export const timeOf = ({ time, timeNote }: Pick<Reservation, "time" | "timeNote">) =>
  `${time} Uhr${timeNote ? ` (${timeNote})` : ""}`;
/** "1 Std. 30 Min." */
export function minutesLabel(minutes: number): string {
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  return [hours && `${hours} Std.`, rest && `${rest} Min.`].filter(Boolean).join(" ");
}
