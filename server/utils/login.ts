import type { H3Event } from "h3";
import { FetchError } from "ofetch";

/**
 * What an attempt with a password or a passkey gets. "Counts" is the login limiter (loginLimit.ts), which only passwords
 * have. What is a refusal and what a failure that passes is the rule of the renewal, see `Login` in adminApi.ts.
 *
 * | Shopware                          | Password login       | Passkey login     | Confirmation (passkey) | Counts |
 * | --------------------------------- | -------------------- | ----------------- | ---------------------- | ------ |
 * | no connection, 5xx, 404, a page,  | 5xx, "nicht          | the same          | the same               | no     |
 * | half an answer                    | erreichbar"          |                   |                        |        |
 * | no answer in 20 s                 | 504, the same        | the same          | the same               | no     |
 * | 429, its own limit                | 429, "in ... Minuten"| the same          | the same               | no     |
 * | not asked: too many have failed   | 429, the rest of     | no limiter        | as password            | no     |
 * |                                   | the 15 minutes       |                   |                        |        |
 * | not asked: too many still running | 429, 5 seconds       | no limiter        | as password            | no     |
 * | refuses this app, not the person  | 502, "nicht richtig  | the same; without | as password            | no     |
 * |                                   | eingerichtet"        | the grant 404     |                        |        |
 * | refuses the password, the passkey | 401                  | 401               | 400, never 401 (the    | yes    |
 * | or a deactivated person           |                      |                   | app logs out on it)    |        |
 * | takes it, the profile fails       | 502, "noch nicht     | the same          | no profile is read     | no     |
 * |                                   | angemeldet"          |                   |                        |        |
 * | takes it, no role or no branch    | 403                  | 403               | no profile is read     | resets |
 * | takes it                          | logged in            | logged in         | the options            | resets |
 *
 * - Not one of the failures writes a cookie, except 403, which ends the login it has just written.
 * - Profile fails: the token is taken back, as far as Shopware answers; it was never given to anybody.
 * - An attempt that does not count gives no guess away: whoever asked learns nothing about the password. Only the answer
 *   "takes it, the profile fails" does, and a wrong password in the same moment is refused, so it counts.
 */
export function loginProblem(event: H3Event, error: unknown, refused?: { statusCode: number; statusMessage: string }) {
  if (error instanceof Refused && refused) return createError(refused);
  // it has its message already
  if (isError(error)) return error;
  logShopwareError(error);
  const status = error instanceof FetchError ? error.statusCode : undefined;
  if (status === 429) {
    const seconds = Number(shopwareError(error)?.meta?.parameters?.seconds);
    return tooManyAttempts(event, "Shopware nimmt gerade keine Anmeldung an.", seconds > 0 ? Math.ceil(seconds) : 60);
  }
  return createError({
    statusCode: status && status >= 500 ? status : 502,
    statusMessage: "Shopware ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen.",
  });
}

/** Shopware has taken the password or the passkey, but does not say who that is and what the person may do. */
export function profileUnread(error: unknown) {
  logShopwareError(error);
  return createError({
    statusCode: 502,
    statusMessage:
      "Shopware hat die Anmeldung angenommen, antwortet jetzt aber nicht mehr. Sie sind noch nicht angemeldet, bitte gleich noch einmal versuchen.",
  });
}

export const passkeysMissing = () =>
  createError({ statusCode: 404, statusMessage: "Anmeldung mit Fingerabdruck ist hier nicht eingerichtet" });

/** Trying again does not help, and neither does another password. */
export function appRefused(error: unknown, noPasskeys: boolean) {
  logShopwareError(error);
  if (noPasskeys) return passkeysMissing();
  return createError({
    statusCode: 502,
    statusMessage: "Das Backoffice ist bei Shopware nicht richtig eingerichtet. Bitte bei ShopBite melden.",
  });
}

/**
 * After a password or passkey login: a person needs a backoffice role and, as staff,
 * a branch. Otherwise the session is dropped again.
 */
export async function assertCanWork(event: Parameters<typeof useShopwareSession>[0]) {
  const session = await useShopwareSession(event);
  const { capabilities, channelIds } = session.data;
  const problem = !capabilities?.length
    ? "Dieser Zugang hat keine Rolle für das Backoffice."
    : channelIds?.length === 0
      ? "Dieser Zugang ist noch keiner Filiale zugeordnet."
      : null;
  if (problem) {
    await session.clear();
    throw createError({ statusCode: 403, statusMessage: `${problem} Bitte beim Management melden.` });
  }
}
