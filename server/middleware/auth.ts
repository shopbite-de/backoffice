import type { Capability } from "#shared/types/backoffice";

/** Which role capability each API area needs (Shopware checks privileges on top). */
const AREAS: [prefix: string, capability: Capability][] = [
  ["/api/orders", "orders"],
  ["/api/settings", "settings"],
  ["/api/menu", "menu"],
  ["/api/products", "menu"],
  ["/api/dishes", "menu"],
  ["/api/sections", "menu"],
  ["/api/extra-groups", "menu"],
  ["/api/hours", "hours"],
  ["/api/holidays", "hours"],
  ["/api/preorder-days", "hours"],
  // the first match counts
  ["/api/reservations/setup", "reservationSetup"],
  ["/api/reservations", "reservations"],
];

/**
 * Every write to /api must come from this app (requestGuard.ts), login included. Every /api
 * route except login and session needs a logged-in user with the right role, and every
 * request that names a branch is answered for this branch only (`assertBranch`).
 */
export default defineEventHandler(async (event) => {
  const path = requestPath(event);
  if (!path.startsWith("/api/")) return;
  assertSameOriginWrite(event);
  if (path.startsWith("/api/auth/")) return;
  const session = await useShopwareSession(event);
  if (!session.data.refreshToken) {
    throw createError({ statusCode: 401, statusMessage: "Nicht angemeldet" });
  }
  const area = AREAS.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`));
  if (!area) return;
  await requireCapability(event, area[1]);
  // orders are checked against all branches of the person, everything else belongs to the active one
  if (area[1] !== "orders") await assertBranch(event);
});
