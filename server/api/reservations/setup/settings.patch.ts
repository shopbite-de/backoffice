import { z } from "zod";
import type { ReservationSettings } from "#shared/types/backoffice";
import type { SettingsAnswer } from "../../../utils/reservations";

const Minutes = z.number().int().min(15).max(720);
const Body = z
  .strictObject({
    mode: z.enum(["off", "book"]).optional(),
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
  })
  .refine((b) => Object.keys(b).length > 0);

export default defineEventHandler(async (event): Promise<ReservationSettings> => {
  const { mode, ...rest } = await readValidBody(event, Body);
  const channel = await currentSalesChannel(event);
  const answer = await reservationApi<SettingsAnswer>(event, channel, "/settings", {
    method: "PATCH",
    body: { ...rest, ...(mode && { reservations: mode }) },
  });
  return toSettings(answer, channel.timeZone);
});
