import type { H3Event } from "h3";
import type { SalesChannel } from "./salesChannel";

interface Row {
  id: string;
  parentId: string | null;
  categoryIds: string[] | null;
}

/**
 * 404 unless the product belongs to the menu of the current branch. Runs before a single product is read or written:
 * in a Shopware with several restaurants every id is known to every login, and Shopware checks no branch.
 *
 * | Product                                                         | Answer                                     |
 * | --------------------------------------------------------------- | ------------------------------------------ |
 * | in a category below the menu category, at any depth, on or off  | own (this is what the menu page lists)     |
 * | in no category at all: an extra, or a dish just taken out of    | own: it belongs to no menu, the pages show |
 * | its section ("Kein Abschnitt") whose editor is still open       | it to every branch                         |
 * | a variant                                                       | as its dish                                |
 * | only in other categories, or unknown                            | 404                                        |
 *
 * A dish that a dynamic product group shows counts by its own categories: the menu page does not list it otherwise.
 */
export async function assertOwnProduct(event: H3Event, id: string): Promise<SalesChannel> {
  const channel = await currentSalesChannel(event);
  const product = await productRow(event, id);
  const dish = product?.parentId ? await productRow(event, product.parentId) : product;
  if (!dish || (dish.categoryIds?.length && !(await isOnMenu(event, channel, dish.categoryIds)))) {
    throw createError({ statusCode: 404, statusMessage: "Gericht nicht gefunden" });
  }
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
