export const MAX_CART_ITEM_QUANTITY = 20;

export function buildCatalogCartKey(productId, sizeId = null) {
  return `catalog:${String(productId || '').toLowerCase()}:${sizeId ? String(sizeId).toLowerCase() : 'std'}`;
}

export function buildCustomCartKey(selections) {
  if (!selections) return `custom:unknown`;
  const vegs = Array.isArray(selections.vegetableIds)
    ? [...selections.vegetableIds].map((id) => String(id).toLowerCase()).sort().join(',')
    : '';
  const meats = Array.isArray(selections.meatIds)
    ? [...selections.meatIds].map((id) => String(id).toLowerCase()).sort().join(',')
    : '';
  return [
    'custom',
    String(selections.sizeId || 'regular').toLowerCase(),
    String(selections.baseId || '').toLowerCase(),
    String(selections.sauceId || '').toLowerCase(),
    String(selections.cheeseId || '').toLowerCase(),
    vegs,
    meats,
  ].join('|');
}
