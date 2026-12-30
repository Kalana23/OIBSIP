const AppError = require('../utils/appError');
const Pizza = require('../models/Pizza');
const {
  computeUnreservedStock,
  computeRequiredIngredientQuantity,
  evaluateRecipeAvailability,
} = require('../utils/inventoryAvailability');

const BUILDER_INGREDIENT_PROJECTION =
  '_id slug name category priceAdjustment availableStock reservedStock lowStockThreshold isActive';

const SIZE_TIER_BY_ID = Object.freeze(
  Pizza.DEFAULT_SIZE_OPTIONS.reduce((acc, tier) => {
    acc[tier.id] = Object.freeze({ ...tier });
    return acc;
  }, {})
);

function formatQuoteIngredient(doc) {
  return {
    id: String(doc._id),
    slug: doc.slug || null,
    name: doc.name,
    category: doc.category,
    priceAdjustment: doc.priceAdjustment,
  };
}

function assertSafeNonNegativeInteger(value, label) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new AppError(500, `Invalid server pricing calculation for ${label}.`, {
      code: 'PRICING_CALCULATION_ERROR',
    });
  }
}

function createBuilderService({ IngredientModel }) {
  async function quoteCustomPizza(validatedInput) {
    const { sizeId, baseId, sauceId, cheeseId, vegetableIds, meatIds, quantity } = validatedInput;

    const sizeTier = SIZE_TIER_BY_ID[sizeId];
    if (!sizeTier) {
      throw new AppError(400, 'Invalid pizza size selection.', {
        code: 'VALIDATION_ERROR',
      });
    }

    const expectedSelections = [
      { id: baseId, field: 'baseId', expectedCategory: 'base' },
      { id: sauceId, field: 'sauceId', expectedCategory: 'sauce' },
      { id: cheeseId, field: 'cheeseId', expectedCategory: 'cheese' },
      ...vegetableIds.map((id) => ({ id, field: 'vegetableIds', expectedCategory: 'vegetable' })),
      ...meatIds.map((id) => ({ id, field: 'meatIds', expectedCategory: 'meat' })),
    ];

    const allIds = expectedSelections.map((s) => s.id);

    // Single bounded, batched read-only DB query with explicit field selection.
    const docs = await IngredientModel.find({ _id: { $in: allIds } })
      .select(BUILDER_INGREDIENT_PROJECTION)
      .lean();

    const docById = new Map();
    for (const doc of docs) {
      docById.set(String(doc._id).toLowerCase(), doc);
    }

    // 1. Validate existence, active status, category match, and authoritative integer price.
    const invalidIssues = [];
    for (const sel of expectedSelections) {
      const doc = docById.get(sel.id);
      if (!doc || doc.isActive !== true) {
        invalidIssues.push({
          field: sel.field,
          ingredientId: sel.id,
          message: 'Selected ingredient does not exist or is inactive.',
        });
        continue;
      }
      if (doc.category !== sel.expectedCategory) {
        invalidIssues.push({
          field: sel.field,
          ingredientId: sel.id,
          message: `Selected ingredient does not belong to the "${sel.expectedCategory}" category.`,
        });
        continue;
      }
      if (
        typeof doc.priceAdjustment !== 'number' ||
        !Number.isSafeInteger(doc.priceAdjustment) ||
        doc.priceAdjustment < 0
      ) {
        throw new AppError(500, 'Authoritative ingredient pricing configuration is invalid.', {
          code: 'PRICING_CALCULATION_ERROR',
        });
      }
    }

    if (invalidIssues.length > 0) {
      throw new AppError(400, 'One or more selected ingredients are invalid or unavailable.', {
        code: 'INVALID_INGREDIENT_SELECTION',
        details: invalidIssues,
      });
    }

    // 2. Real-time stock requirement check (reusing Step 17 availability helper; read-only).
    // Builder contract: 1 base recipe unit per selected ingredient, conservatively scaled by size multiplier.
    const requiredUnitsPerIngredient = computeRequiredIngredientQuantity(1, sizeTier.recipeMultiplier);
    const totalUnitsPerIngredientForQuote = requiredUnitsPerIngredient * quantity;
    assertSafeNonNegativeInteger(requiredUnitsPerIngredient, 'requiredUnitsPerIngredient');
    assertSafeNonNegativeInteger(totalUnitsPerIngredientForQuote, 'totalUnitsPerIngredientForQuote');

    const recipeItems = allIds.map((id) => ({ ingredient: id, quantity: 1 }));
    const availabilityEval = evaluateRecipeAvailability(
      recipeItems,
      docById,
      sizeTier.recipeMultiplier
    );

    const unavailableDocs = [];
    for (const sel of expectedSelections) {
      const doc = docById.get(sel.id);
      const unreserved = computeUnreservedStock(doc);
      if (unreserved < totalUnitsPerIngredientForQuote) {
        unavailableDocs.push(doc);
      }
    }

    if (unavailableDocs.length > 0 || availabilityEval.maxOrderableQuantity < quantity) {
      const unavailableIngredientIds = unavailableDocs.map((d) => String(d._id));
      throw new AppError(
        409,
        'One or more selected ingredients do not have sufficient stock for the requested size and quantity.',
        {
          code: 'OUT_OF_STOCK',
          details: {
            unavailableIngredientIds,
            unavailableIngredients: unavailableDocs.map((d) => ({
              id: String(d._id),
              slug: d.slug || null,
              name: d.name,
              category: d.category,
            })),
            maxOrderableQuantity: availabilityEval.maxOrderableQuantity,
            requestedQuantity: quantity,
          },
        }
      );
    }

    // 3. Authoritative server-side integer minor-unit (INR paise) pricing engine.
    // Formula: unitTotal = sizeDelta + basePrice + saucePrice + cheesePrice + toppingsPrice
    //          lineTotal = unitTotal * quantity
    const baseDoc = docById.get(baseId);
    const sauceDoc = docById.get(sauceId);
    const cheeseDoc = docById.get(cheeseId);
    const vegetableDocs = vegetableIds.map((id) => docById.get(id));
    const meatDocs = meatIds.map((id) => docById.get(id));

    const sizeDelta = sizeTier.priceDelta;
    const basePrice = baseDoc.priceAdjustment;
    const saucePrice = sauceDoc.priceAdjustment;
    const cheesePrice = cheeseDoc.priceAdjustment;
    const vegetableSubtotal = vegetableDocs.reduce((sum, d) => sum + d.priceAdjustment, 0);
    const meatSubtotal = meatDocs.reduce((sum, d) => sum + d.priceAdjustment, 0);
    const toppingsPrice = vegetableSubtotal + meatSubtotal;
    const unitTotal = sizeDelta + basePrice + saucePrice + cheesePrice + toppingsPrice;
    const lineTotal = unitTotal * quantity;

    assertSafeNonNegativeInteger(sizeDelta, 'sizeDelta');
    assertSafeNonNegativeInteger(basePrice, 'basePrice');
    assertSafeNonNegativeInteger(saucePrice, 'saucePrice');
    assertSafeNonNegativeInteger(cheesePrice, 'cheesePrice');
    assertSafeNonNegativeInteger(vegetableSubtotal, 'vegetableSubtotal');
    assertSafeNonNegativeInteger(meatSubtotal, 'meatSubtotal');
    assertSafeNonNegativeInteger(toppingsPrice, 'toppingsPrice');
    assertSafeNonNegativeInteger(unitTotal, 'unitTotal');
    assertSafeNonNegativeInteger(lineTotal, 'lineTotal');

    // Non-binding, ephemeral quotation response (zero DB writes, zero reservations).
    return {
      quoteStatus: 'ESTIMATE_NON_BINDING',
      binding: false,
      inventoryReserved: false,
      generatedAt: new Date().toISOString(),
      currency: 'INR',
      quantity,
      size: {
        id: sizeTier.id,
        label: sizeTier.label,
        shortLabel: sizeTier.shortLabel,
        priceDelta: sizeTier.priceDelta,
        recipeMultiplier: sizeTier.recipeMultiplier,
      },
      selections: {
        sizeId: sizeTier.id,
        baseId: String(baseDoc._id),
        sauceId: String(sauceDoc._id),
        cheeseId: String(cheeseDoc._id),
        vegetableIds: vegetableDocs.map((d) => String(d._id)),
        meatIds: meatDocs.map((d) => String(d._id)),
      },
      items: {
        base: formatQuoteIngredient(baseDoc),
        sauce: formatQuoteIngredient(sauceDoc),
        cheese: formatQuoteIngredient(cheeseDoc),
        vegetables: vegetableDocs.map(formatQuoteIngredient),
        meats: meatDocs.map(formatQuoteIngredient),
      },
      pricing: {
        currency: 'INR',
        sizeDelta,
        basePrice,
        saucePrice,
        cheesePrice,
        vegetableSubtotal,
        meatSubtotal,
        toppingsPrice,
        unitTotal,
        quantity,
        lineTotal,
      },
      availability: {
        isAvailable: true,
        maxOrderableQuantity: availabilityEval.maxOrderableQuantity,
        requiredUnitsPerIngredient,
        totalUnitsPerIngredientForQuote,
      },
    };
  }

  return {
    quoteCustomPizza,
  };
}

module.exports = {
  createBuilderService,
};
