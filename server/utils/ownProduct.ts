import type { H3Event } from "h3";
import type { SalesChannel } from "./salesChannel";

interface Row {
  id: string;
  parentId: string | null;
  categoryIds: string[] | null;
}

/**
 * 404 unless the product belongs to the current branch. Runs before a single product is read or written: in a Shopware
 * with several restaurants every id is known to every login, and Shopware checks no branch.
 *
 * | Product                                                         | Answer                                     |
 * | --------------------------------------------------------------- | ------------------------------------------ |
 * | in a category below the menu category, at any depth, on or off  | own (this is what the menu page lists)     |
 * | in no category at all: an extra, a dish without a section       | own: it belongs to no menu, the pages show |
 * |                                                                 | it to every branch                         |
 * | only in other categories, visible in the branch's sales channel | own: "Kein Abschnitt" can leave a dish     |
 * |                                                                 | like this, and its editor is still open    |
 * | a variant                                                       | as its dish                                |
 * | only in other categories and not visible here, or unknown       | 404                                        |
 *
 * A dynamic product group does not count, the menu page does not list by it either.
 */
export async function assertOwnProduct(event: H3Event, id: string): Promise<SalesChannel> {
  const channel = await currentSalesChannel(event);
  const product = await productRow(event, id);
  const dish = product?.parentId ? await productRow(event, product.parentId) : product;
  const own =
    dish &&
    (!dish.categoryIds?.length ||
      (await isOnMenu(event, channel, dish.categoryIds)) ||
      (await isVisible(event, channel, dish.id)));
  if (!own) throw createError({ statusCode: 404, statusMessage: "Gericht nicht gefunden" });
  return channel;
}

async function productRow(event: H3Event, id: string) {
  const { data } = await adminSearch<Row>(event, "product", {
    ids: [id],
    includes: { product: ["id", "parentId", "categoryIds"] },
  });
  return data[0];
}

async function isOnMenu(event: H3Event, channel: SalesChannel, categoryIds: string[]) {
  const menuId = await menuCategoryOf(event, channel);
  const { data } = await adminSearch<{ id: string }>(event, "category", {
    filter: [
      { type: "equalsAny", field: "id", value: categoryIds },
      { type: "contains", field: "path", value: `|${menuId}|` },
    ],
    includes: { category: ["id"] },
    limit: 1,
  });
  return data.length > 0;
}

/** Only asked for a dish that is not on the menu, so nothing else needs the right to read visibilities. */
async function isVisible(event: H3Event, channel: SalesChannel, id: string) {
  const { data } = await adminSearch<{ id: string }>(event, "product", {
    filter: [
      { type: "equals", field: "id", value: id },
      { type: "equals", field: "visibilities.salesChannelId", value: channel.id },
    ],
    includes: { product: ["id"] },
    limit: 1,
  });
  return data.length > 0;
}
