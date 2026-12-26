import type { H3Event } from "h3";

/** How long a confirmed password counts for adding a device (Shopware's token lives 10 minutes). */
export const VERIFIED_FOR_MS = 5 * 60 * 1000;

/**
 * Step 1 of adding a passkey: the plugin wants a token with the scope "user-verified", so the
 * person confirms the password (behind the login limiter). That token asks for the WebAuthn
 * options and waits in the sealed session for step 2; its refresh token is thrown away.
 */
export async function startPasskeyRegistration(event: H3Event, password: string) {
  const session = await useShopwareSession(event);
  const username = session.data.username;
  if (!username) throw createError({ statusCode: 401, statusMessage: "Nicht angemeldet" });

  const sentAt = Date.now();
  let token: Awaited<ReturnType<typeof requestVerifiedToken>>;
  try {
    token = await requestVerifiedToken(event, username, password);
  } catch (error) {
    // not 401, the browser would take that for a lost session
    throw loginProblem(event, error, { statusCode: 400, statusMessage: "Falsches Passwort" });
  }

  await session.update({
    verifiedToken: token.accessToken,
    verifiedUntil: Math.min(Date.now() + VERIFIED_FOR_MS, token.expiresAt),
  });
  try {
    // together with the password not longer than a login
    return await inTime(Math.max(0, sentAt + LOGIN_WAIT_MS - Date.now()), (signal) =>
      requestPasskeyOptions("register-options", signal, token.accessToken),
    );
  } catch (error) {
    await session.update({ verifiedToken: undefined, verifiedUntil: undefined });
    throw loginProblem(event, error);
  }
}

/** Step 2: registers the device with the verified token from step 1, which is used only once. */
export async function finishPasskeyRegistration(event: H3Event, body: { name: string; credential: unknown }) {
  const session = await useShopwareSession(event);
  const { verifiedToken, verifiedUntil } = session.data;
  await session.update({ verifiedToken: undefined, verifiedUntil: undefined });
  if (!verifiedToken || !verifiedUntil || verifiedUntil <= Date.now()) throw passwordRequired();
  return adminApiWithToken<{ id: string }>(verifiedToken, "/_action/shopbite/passkey/register", {
    method: "POST",
    body,
  });
}
