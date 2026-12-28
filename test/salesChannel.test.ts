import { expect, it, vi } from "vitest";

/* The menu category of a branch has its own tests (menuCategory.test.ts). */
const row = { currencyId: "c", languageId: "l" };
vi.stubGlobal("useRuntimeConfig", () => ({ salesChannels: "" }));
vi.stubGlobal("createError", (input: unknown) => input);
vi.stubGlobal("useShopwareSession", async () => ({ data: { channelIds: null } }));
vi.stubGlobal("shopTimeZone", (await import("../server/utils/orderingPause")).shopTimeZone);
vi.stubGlobal("adminSearch", async () => ({
  data: [
    // Shopware 6.7.13+; older ones do not send the field
    { ...row, id: "nord", translated: { name: "nord" }, businessTimeZone: "Europe/Lisbon" },
    { ...row, id: "sued", translated: { name: "sued" } },
  ],
}));

const { restaurantChannels } = await import("../server/utils/salesChannel");

it("the time zone is the branch's business time zone, Europe/Berlin without one", async () => {
  const channels = await restaurantChannels({ context: {} } as never);
  expect(channels.map((c) => [c.id, c.timeZone])).toEqual([
    ["nord", "Europe/Lisbon"],
    ["sued", "Europe/Berlin"],
  ]);
});
