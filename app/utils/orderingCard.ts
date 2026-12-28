import type { OpeningStatus, ShopSettings } from "#shared/types/backoffice";

const NO_ORDERS = "Gäste sehen die Karte, können aber nicht bestellen.";
const REASONS = { holiday: "Feiertag oder Urlaub", closingDay: "Ruhetag" };

/** "Heute geschlossen (Ruhetag), öffnet morgen um 17:30 Uhr"; the opening hours need no reason. */
const closed = ({ reason, next }: OpeningStatus) =>
  (reason === "holiday" || reason === "closingDay" ? `Heute geschlossen (${REASONS[reason]})` : "Geschlossen") +
  (next ? `, öffnet ${next}` : "");

/**
 * What the ordering card of "Heute" says once the settings are known: what a guest can do right now, in the
 * storefront's words ("Geschlossen, öffnet morgen um 17:30 Uhr").
 *
 * | switch           | `opening`                 | title                    | hint                                         |
 * | ---------------- | ------------------------- | ------------------------ | -------------------------------------------- |
 * | not paused       | open                      | Shop ist offen           | guests can order, or no longer for today     |
 * |                  | closed                    | closed, why, next opening | orders for later today, or none             |
 * |                  | unknown                   | not known                | only that it is not paused                   |
 * | paused, no end   | open or unknown           | Shop pausiert            | no orders                                    |
 * |                  | closed                    | Shop pausiert            | and closed anyway, next opening              |
 * | paused, with end | what is so after that end | Shop pausiert bis 22:00  | opens by itself only if it does, else when   |
 */
export function orderingCard(settings: ShopSettings, opening: OpeningStatus | null): { title: string; hint: string } {
  if (settings.pausedUntil) {
    const after = opening && settings.afterPause;
    const next = after?.next ? ` Nächste Öffnung: ${after.next}.` : "";
    return {
      title: `Shop pausiert bis ${settings.pausedUntil}`,
      hint: `${NO_ORDERS} ${after?.open ? "Danach öffnet der Shop von selbst." : `Danach gelten wieder die Öffnungszeiten.${next}`}`,
    };
  }
  if (!settings.orderingOpen) {
    const anyway = opening && !opening.open ? ` Auch ohne Pause: ${closed(opening)}.` : "";
    return { title: "Shop pausiert", hint: NO_ORDERS + anyway };
  }
  if (!opening) {
    return {
      title: "Öffnungszeiten nicht bekannt",
      hint: "Die Bestellungen sind nicht pausiert. Ob der Shop gerade offen ist, lässt sich nicht sagen. Gleich wird noch einmal gefragt.",
    };
  }
  if (opening.open) {
    return {
      title: "Shop ist offen",
      hint: opening.takesOrders
        ? "Gäste können online bestellen."
        : "Kurz vor Schluss: Gäste können für heute nicht mehr bestellen.",
    };
  }
  return {
    title: closed(opening),
    hint: opening.takesOrders ? "Gäste können schon für später bestellen." : NO_ORDERS,
  };
}

/** After a pause, by hand or by itself: the shop is not always open then. */
export const pauseOverMessage = ({ opening }: { opening: OpeningStatus | null }) =>
  opening?.open ? "Shop ist wieder offen." : "Die Pause ist beendet.";
