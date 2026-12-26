export default defineEventHandler(async (event) => {
  const { refreshToken } = (await useShopwareSession(event)).data;
  endLogin(event);
  // not awaited: the logout must neither wait for a slow Shopware or a running renewal nor fail with it
  if (refreshToken) void revokeTokens(refreshToken);
  return { ok: true };
});
