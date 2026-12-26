export default defineEventHandler(async (event) => {
  const session = await useShopwareSession(event);
  const { refreshToken } = session.data;
  await session.clear();
  // also without a session, which may be on its way to the browser
  if (!refreshToken) endLogin(event);
  // not awaited: the logout must neither wait for a slow Shopware or a running renewal nor fail with it
  else void revokeTokens(refreshToken);
  return { ok: true };
});
