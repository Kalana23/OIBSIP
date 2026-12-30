const Ingredient = require('../models/Ingredient');

// Bounded cap for customer-facing ingredient availability counts so public APIs
// communicate real availability without exposing raw warehouse stock totals.
const PUBLIC_MAX_DISPLAY_QUANTITY = 25;

const ROUNDING_POLICY = Object.freeze({
  strategy: 'ceil',
  description:
    'Conservative ceiling rounding (Math.ceil(quantity * recipeMultiplier)) ensures integer stock requirements never under-estimate consumption.',
});

/**
 * Computes live unreserved stock for an ingredient: max(0, availableStock - reservedStock).
 */
function computeUnreservedStock(ingredient) {
  if (!ingredient || typeof ingredient !== 'object') return 0;
  const available = Number(ingredient.availableStock);
  const reserved = Number(ingredient.reservedStock);
  if (!Number.isFinite(available) || available <= 0) return 0;
  const safeReserved = Number.isFinite(reserved) && reserved > 0 ? reserved : 0;
  return Math.max(0, Math.floor(available) - Math.floor(safeReserved));
}

/**
 * Conservative integer stock requirement calculation for recipe items at a size multiplier.
 */
function computeRequiredIngredientQuantity(baseQuantity, recipeMultiplier = 1) {
  const qty = Number(baseQuantity);
  const mult = Number(recipeMultiplier);
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  const safeMult = Number.isFinite(mult) && mult >= 1 ? mult : 1;
  return Math.ceil(qty * safeMult);
}

/**
 * Evaluates live customer-safe availability for a single ingredient.
 * Read-time estimate only — never reserves, deducts, or mutates stock.
 */
function evaluateIngredientAvailability(ingredient) {
  if (!ingredient || typeof ingredient !== 'object') {
    return {
      unreservedStock: 0,
      availableQuantity: 0,
      isAvailable: false,
      stockAlertState: 'out_of_stock',
    };
  }

  const unreservedStock = computeUnreservedStock(ingredient);
  const threshold = Number.isFinite(Number(ingredient.lowStockThreshold))
    ? Number(ingredient.lowStockThreshold)
    : 20;
  const stockAlertState = Ingredient.computeStockAlertState(
    ingredient.availableStock,
    ingredient.reservedStock,
    threshold
  );
  const isAvailable = ingredient.isActive === true && unreservedStock >= 1;

  return {
    unreservedStock,
    availableQuantity: isAvailable ? Math.min(unreservedStock, PUBLIC_MAX_DISPLAY_QUANTITY) : 0,
    isAvailable,
    stockAlertState,
  };
}

function resolveIngredientFromMap(ingredientRef, ingredientByIdMap) {
  if (!ingredientRef) return null;
  if (typeof ingredientRef === 'object' && ingredientRef._id && ingredientRef.name !== undefined) {
    return ingredientRef;
  }
  const key = String(ingredientRef);
  if (ingredientByIdMap instanceof Map) {
    return ingredientByIdMap.get(key) || null;
  }
  if (ingredientByIdMap && typeof ingredientByIdMap === 'object') {
    return ingredientByIdMap[key] || null;
  }
  return null;
}

/**
 * Evaluates inventory availability for an ingredient recipe at a given recipeMultiplier.
 * Reusable in Step 18 custom pizza quotation validation.
 */
function evaluateRecipeAvailability(recipeItems, ingredientByIdMap, recipeMultiplier = 1) {
  if (!Array.isArray(recipeItems) || recipeItems.length === 0) {
    return {
      inventoryTracked: false,
      isAvailable: true,
      maxOrderableQuantity: null,
      limitingIngredientId: null,
      unavailableIngredientIds: [],
      requirements: [],
    };
  }

  let minOrderable = Infinity;
  let limitingIngredientId = null;
  const unavailableIngredientIds = [];
  const requirements = [];

  for (const item of recipeItems) {
    const rawId =
      item && item.ingredient && typeof item.ingredient === 'object' && item.ingredient._id
        ? String(item.ingredient._id)
        : String((item && item.ingredient) || '');
    const requiredPerUnit = computeRequiredIngredientQuantity(item && item.quantity, recipeMultiplier);
    const ingredientDoc = resolveIngredientFromMap(item && item.ingredient, ingredientByIdMap);

    if (!ingredientDoc || ingredientDoc.isActive !== true || requiredPerUnit < 1) {
      unavailableIngredientIds.push(rawId);
      minOrderable = 0;
      limitingIngredientId = rawId;
      requirements.push({
        ingredientId: rawId,
        requiredPerUnit,
        unreservedStock: 0,
        maxUnits: 0,
        isAvailable: false,
        missingOrInactive: true,
      });
      continue;
    }

    const unreservedStock = computeUnreservedStock(ingredientDoc);
    const maxUnits = Math.floor(unreservedStock / requiredPerUnit);
    const sufficient = maxUnits >= 1;

    if (!sufficient) {
      unavailableIngredientIds.push(rawId);
    }

    if (maxUnits < minOrderable) {
      minOrderable = maxUnits;
      limitingIngredientId = rawId;
    }

    requirements.push({
      ingredientId: rawId,
      requiredPerUnit,
      unreservedStock,
      maxUnits,
      isAvailable: sufficient,
      missingOrInactive: false,
    });
  }

  const resolvedMax = Number.isFinite(minOrderable) ? Math.max(0, minOrderable) : 0;

  return {
    inventoryTracked: true,
    isAvailable: resolvedMax >= 1,
    maxOrderableQuantity: resolvedMax,
    limitingIngredientId,
    unavailableIngredientIds,
    requirements,
  };
}

/**
 * Evaluates full product & size-tier availability from live ingredient unreserved stock.
 *
 * Non-pizza availability policy:
 * - Never applies pizza size tiers.
 * - Evaluates ingredient recipes at 1x when present.
 * - Treats recipe-less non-pizza items explicitly as untracked inventory
 *   (`inventoryTracked: false`, `maxOrderableQuantity: null`) rather than inventing stock.
 */
function evaluateProductAvailability(product, ingredientByIdMap) {
  const itemKind = (product && product.itemKind) || 'pizza';
  const isPizza = itemKind === 'pizza';
  const basePrice = Number(product && product.basePrice) || 0;
  const recipe = Array.isArray(product && product.recipe) ? product.recipe : [];
  const rawSizes = Array.isArray(product && product.sizeOptions) ? product.sizeOptions : [];

  if (!product || product.isActive !== true) {
    return {
      isPizza,
      inventoryTracked: isPizza || recipe.length > 0,
      isAvailable: false,
      maxOrderableQuantity: 0,
      sizeOptions: isPizza
        ? rawSizes.map((opt) => ({
            id: opt.id,
            label: opt.label,
            shortLabel: opt.shortLabel,
            priceDelta: opt.priceDelta,
            price: basePrice + opt.priceDelta,
            recipeMultiplier: opt.recipeMultiplier,
            isAvailable: false,
            maxOrderableQuantity: 0,
          }))
        : [],
    };
  }

  if (isPizza) {
    // Pizzas MUST have a recipe; missing recipe fails closed as unavailable.
    if (recipe.length === 0) {
      return {
        isPizza: true,
        inventoryTracked: true,
        isAvailable: false,
        maxOrderableQuantity: 0,
        sizeOptions: rawSizes.map((opt) => ({
          id: opt.id,
          label: opt.label,
          shortLabel: opt.shortLabel,
          priceDelta: opt.priceDelta,
          price: basePrice + opt.priceDelta,
          recipeMultiplier: opt.recipeMultiplier,
          isAvailable: false,
          maxOrderableQuantity: 0,
        })),
      };
    }

    const evaluatedSizes = rawSizes.map((opt) => {
      const evalResult = evaluateRecipeAvailability(recipe, ingredientByIdMap, opt.recipeMultiplier);
      return {
        id: opt.id,
        label: opt.label,
        shortLabel: opt.shortLabel,
        priceDelta: opt.priceDelta,
        price: basePrice + opt.priceDelta,
        recipeMultiplier: opt.recipeMultiplier,
        isAvailable: evalResult.isAvailable,
        maxOrderableQuantity: evalResult.maxOrderableQuantity,
      };
    });

    const maxAcrossSizes =
      evaluatedSizes.length > 0
        ? Math.max(...evaluatedSizes.map((s) => s.maxOrderableQuantity))
        : evaluateRecipeAvailability(recipe, ingredientByIdMap, 1).maxOrderableQuantity;

    return {
      isPizza: true,
      inventoryTracked: true,
      isAvailable: maxAcrossSizes >= 1,
      maxOrderableQuantity: maxAcrossSizes,
      sizeOptions: evaluatedSizes,
    };
  }

  // Non-pizza items (`side`, `drink`, `dessert`): never apply pizza size tiers.
  if (recipe.length > 0) {
    const evalResult = evaluateRecipeAvailability(recipe, ingredientByIdMap, 1);
    return {
      isPizza: false,
      inventoryTracked: true,
      isAvailable: evalResult.isAvailable,
      maxOrderableQuantity: evalResult.maxOrderableQuantity,
      sizeOptions: [],
    };
  }

  // Explicit untracked inventory policy for recipe-less non-pizza items.
  return {
    isPizza: false,
    inventoryTracked: false,
    isAvailable: true,
    maxOrderableQuantity: null,
    sizeOptions: [],
  };
}

module.exports = {
  PUBLIC_MAX_DISPLAY_QUANTITY,
  ROUNDING_POLICY,
  computeUnreservedStock,
  computeRequiredIngredientQuantity,
  evaluateIngredientAvailability,
  evaluateRecipeAvailability,
  evaluateProductAvailability,
};
