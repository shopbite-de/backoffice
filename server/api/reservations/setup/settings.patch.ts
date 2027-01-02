import { z } from "zod";
import type { ReservationSettings } from "#shared/types/backoffice";
import type { SettingsAnswer } from "../../../utils/reservations";

const Minutes = z.number().int().min(15).max(720);
const between = (min: number, max: number, message: string) =>
  z.number(message).int(message).min(min, message).max(max, message).optional();
const Body = z
  .strictObject({
    /** `online`: the book, and guests can ask for a table in the shop */
    mode: z.enum(["off", "book", "online"]).optional(),
    /** messages to guests; the page sends it only when the settings have it, an older plugin refuses it */
    messages: z.boolean().optional(),
    durations: z
      .array(z.strictObject({ upToPeople: z.number().int().min(1).max(500).nullable(), minutes: Minutes }))
      .min(1)
      .max(10, "Höchstens 10 Stufen.")
      .refine(
        (steps) =>
          steps.every(({ upToPeople }, i) =>
            i === steps.length - 1
              ? upToPeople === null
              : upToPeople !== null && upToPeople > (steps[i - 1]?.upToPeople ?? 0),
          ),
        "Die Personenzahlen müssen von oben nach unten größer werden.",
      )
      .optional(),
    deleteAfterDays: z
      .number("Bitte 1 bis 365 Tage eintragen.")
      .int()
      .min(1, "Mindestens 1 Tag.")
      .max(365, "Höchstens 365 Tage.")
      .optional(),
    // the limits of the plugin (its README, "Settings")
    minimumNoticeMinutes: between(60, 10080, "Der Vorlauf ist 1 Stunde bis 7 Tage."),
    daysAhead: between(1, 365, "Bitte 1 bis 365 Tage im Voraus eintragen."),
    lastArrivalMinutes: between(0, 720, "Höchstens 12 Stunden vor Ladenschluss."),
    largestOnlineGroup: between(1, 500, "Bitte 1 bis 500 Personen eintragen."),
    holdMinutes: between(15, 1440, "Ein Tisch wird 15 Minuten bis 24 Stunden gehalten."),
  })
  .refine((b) => Object.keys(b).length > 0);

export default defineEventHandler(async (event): Promise<ReservationSettings> => {
  const { mode, messages, ...rest } = await readValidBody(event, Body);
  const channel = await currentSalesChannel(event);
  const answer = await reservationApi<SettingsAnswer>(event, channel, "/settings", {
    method: "PATCH",
    body: { ...rest, ...(mode && { reservations: mode }), ...(messages !== undefined && { push: messages }) },
  });
  // the shop shows whether, for how many people and how far ahead guests can ask, and whether it offers messages
  if (mode || messages !== undefined || "daysAhead" in rest || "largestOnlineGroup" in rest)
    await purgeStorefronts(event, { layout: true });
  return toSettings(answer, channel.timeZone);
});
