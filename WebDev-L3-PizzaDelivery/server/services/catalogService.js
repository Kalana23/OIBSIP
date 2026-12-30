const AppError = require('../utils/appError');
const Pizza = require('../models/Pizza');
const Ingredient = require('../models/Ingredient');
const {
  CATALOG_SORT_OPTIONS,
  DEFAULT_PAGE,
  DEFAULT_LIMIT,
} = require('../validators/catalogValidators');
const {
  PUBLIC_MAX_DISPLAY_QUANTITY,
  ROUNDING_POLICY,
  evaluateIngredientAvailability,
  evaluateProductAvailability,
} = require('../utils/inventoryAvailability');

const CATEGORY_METADATA = Object.freeze([
  { id: 'classic', label: 'Classic Pizzas', itemKind: 'pizza' },
  { id: 'chicken', label: 'Chicken Pizzas', itemKind: 'pizza' },
  { id: 'meat-lovers', label: 'Meat Lovers', itemKind: 'pizza' },
  { id: 'vegetarian', label: 'Vegetarian', itemKind: 'pizza' },
  { id: 'spicy', label: 'Spicy', itemKind: 'pizza' },
  { id: 'sides', label: 'Sides', itemKind: 'side' },
  { id: 'drinks', label: 'Drinks', itemKind: 'drink' },
  { id: 'desserts', label: 'Desserts', itemKind: 'dessert' },
]);

const BUILDER_LIMITS = Object.freeze({
  base: Object.freeze({ min: 1, max: 1 }),
  sauce: Object.freeze({ min: 1, max: 1 }),
  cheese: Object.freeze({ min: 1, max: 1 }),
  vegetable: Object.freeze({ min: 0, max: 6 }),
  meat: Object.freeze({ min: 0, max: 4 }),
});

const QUOTE_LIMITS = Object.freeze({
  minQuantity: 1,
  maxQuantity: 20,
});

const PUBLIC_PIZZA_PROJECTION =
  '_id slug name description image itemKind category tags heatLevel featured recipe basePrice currency sizeOptions isActive';

const PUBLIC_INGREDIENT_QUERY_PROJECTION =
  '_id slug name category priceAdjustment availableStock reservedStock lowStockThreshold visualMeta isActive';

function escapeRegexLiteral(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildSortSpec(sortKey) {
  switch (sortKey) {
    case 'price_asc':
      return { basePrice: 1, name: 1, _id: 1 };
    case 'price_desc':
      return { basePrice: -1, name: 1, _id: 1 };
    case 'name':
      return { name: 1, _id: 1 };
    case 'featured':
    default:
      return { featured: -1, name: 1, _id: 1 };
  }
}

function sanitizeVisualMeta(visualMeta) {
  if (!visualMeta || typeof visualMeta !== 'object') return null;
  const clean = {};
  const allowedKeys = [
    'sprite',
    'crustTone',
    'rimShade',
    'sauceTint',
    'sauceDeep',
    'cheeseTint',
    'cheeseBlister',
    'note',
  ];
  for (const key of allowedKeys) {
    if (typeof visualMeta[key] === 'string' && visualMeta[key].length > 0) {
      clean[key] = visualMeta[key];
    }
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

function formatPublicIngredient(doc) {
  const availability = evaluateIngredientAvailability(doc);
  return {
    id: String(doc._id),
    slug: doc.slug || null,
    name: doc.name,
    category: doc.category,
    priceAdjustment: doc.priceAdjustment,
    currency: 'INR',
    isAvailable: availability.isAvailable,
    stockAlertState: availability.stockAlertState,
    availableQuantity: availability.availableQuantity,
    visualMeta: sanitizeVisualMeta(doc.visualMeta),
  };
}

function formatPublicProductSummary(product, availability) {
  return {
    id: String(product._id),
    slug: product.slug || null,
    name: product.name,
    description: product.description,
    image: product.image,
    itemKind: product.itemKind,
    isPizza: availability.isPizza,
    category: product.category,
    tags: Array.isArray(product.tags) ? product.tags : [],
    heatLevel: product.heatLevel,
    featured: Boolean(product.featured),
    basePrice: product.basePrice,
    currency: product.currency || 'INR',
    sizeOptions: availability.sizeOptions,
    inventoryTracked: availability.inventoryTracked,
    isAvailable: availability.isAvailable,
    maxOrderableQuantity: availability.maxOrderableQuantity,
  };
}

function formatPublicRecipeDetails(recipeItems, ingredientByIdMap) {
  if (!Array.isArray(recipeItems) || recipeItems.length === 0) return [];
  return recipeItems.map((entry) => {
    const idStr = String(entry.ingredient);
    const ingDoc = ingredientByIdMap.get(idStr);
    if (!ingDoc || ingDoc.isActive !== true) {
      return {
        ingredientId: idStr,
        slug: ingDoc && ingDoc.slug ? ingDoc.slug : null,
        name: ingDoc && ingDoc.name ? ingDoc.name : null,
        category: ingDoc && ingDoc.category ? ingDoc.category : null,
        quantity: entry.quantity,
        isAvailable: false,
        stockAlertState: 'out_of_stock',
      };
    }

    const avail = evaluateIngredientAvailability(ingDoc);
    return {
      ingredientId: String(ingDoc._id),
      slug: ingDoc.slug || null,
      name: ingDoc.name,
      category: ingDoc.category,
      quantity: entry.quantity,
      isAvailable: avail.isAvailable,
      stockAlertState: avail.stockAlertState,
    };
  });
}

function createCatalogService({ PizzaModel, IngredientModel }) {
  async function loadIngredientsMapForProducts(products) {
    const idSet = new Set();
    for (const product of products) {
      if (!Array.isArray(product.recipe)) continue;
      for (const entry of product.recipe) {
        if (entry && entry.ingredient) {
          idSet.add(String(entry.ingredient));
        }
      }
    }

    const map = new Map();
    if (idSet.size === 0) return map;

    const ingredients = await IngredientModel.find({
      _id: { $in: Array.from(idSet) },
    })
      .select(PUBLIC_INGREDIENT_QUERY_PROJECTION)
      .lean();

    for (const ing of ingredients) {
      map.set(String(ing._id), ing);
    }
    return map;
  }

  async function listPublicPizzas(query = {}) {
    const category = query.category || null;
    const search = query.search || null;
    const featured = typeof query.featured === 'boolean' ? query.featured : null;
    const heatLevel = query.heatLevel || null;
    const sort = query.sort || 'featured';
    const includeUnavailable =
      typeof query.includeUnavailable === 'boolean' ? query.includeUnavailable : true;
    const page = query.page || DEFAULT_PAGE;
    const limit = query.limit || DEFAULT_LIMIT;

    // Public catalog strictly returns active products only.
    const filter = { isActive: true };
    if (category) {
      filter.category = category;
    }
    if (featured !== null) {
      filter.featured = featured;
    }
    if (heatLevel) {
      filter.heatLevel = heatLevel;
    }
    if (search) {
      const safePattern = new RegExp(escapeRegexLiteral(search), 'i');
      filter.$or = [
        { name: safePattern },
        { description: safePattern },
        { tags: safePattern },
      ];
    }

    const products = await PizzaModel.find(filter)
      .select(PUBLIC_PIZZA_PROJECTION)
      .sort(buildSortSpec(sort))
      .lean();

    const ingredientMap = await loadIngredientsMapForProducts(products);

    let evaluated = products.map((product) => {
      const availability = evaluateProductAvailability(product, ingredientMap);
      return formatPublicProductSummary(product, availability);
    });

    if (!includeUnavailable) {
      evaluated = evaluated.filter((item) => item.isAvailable === true);
    }

    const totalItems = evaluated.length;
    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);
    const offset = (page - 1) * limit;
    const pagedItems = evaluated.slice(offset, offset + limit);

    return {
      items: pagedItems,
      pagination: {
        page,
        limit,
        totalItems,
        totalPages,
        hasNextPage: totalPages > 0 && page < totalPages,
        hasPrevPage: page > 1 && totalItems > 0,
      },
      filters: {
        category,
        search,
        featured,
        heatLevel,
        sort,
        includeUnavailable,
      },
    };
  }

  async function getPublicPizzaById(id) {
    const product = await PizzaModel.findOne({ _id: id, isActive: true })
      .select(PUBLIC_PIZZA_PROJECTION)
      .lean();

    if (!product) {
      throw new AppError(404, 'Catalog product not found.', {
        code: 'PRODUCT_NOT_FOUND',
      });
    }

    const ingredientMap = await loadIngredientsMapForProducts([product]);
    const availability = evaluateProductAvailability(product, ingredientMap);
    const summary = formatPublicProductSummary(product, availability);

    return {
      ...summary,
      recipe: formatPublicRecipeDetails(product.recipe, ingredientMap),
    };
  }

  async function listPublicIngredients() {
    const docs = await IngredientModel.find({ isActive: true })
      .select(PUBLIC_INGREDIENT_QUERY_PROJECTION)
      .sort({ category: 1, name: 1, _id: 1 })
      .lean();

    const grouped = {
      base: [],
      sauce: [],
      cheese: [],
      vegetable: [],
      meat: [],
    };

    for (const doc of docs) {
      if (Object.prototype.hasOwnProperty.call(grouped, doc.category)) {
        grouped[doc.category].push(formatPublicIngredient(doc));
      }
    }

    const countsByCategory = {
      base: grouped.base.length,
      sauce: grouped.sauce.length,
      cheese: grouped.cheese.length,
      vegetable: grouped.vegetable.length,
      meat: grouped.meat.length,
    };

    return {
      currency: 'INR',
      categories: Ingredient.CATEGORIES,
      totalActiveIngredients: docs.length,
      countsByCategory,
      ingredientsByCategory: grouped,
    };
  }

  function getCatalogMeta() {
    return {
      currency: 'INR',
      categories: CATEGORY_METADATA,
      itemKinds: Pizza.ITEM_KINDS,
      ingredientCategories: Ingredient.CATEGORIES,
      heatLevels: Pizza.HEAT_LEVELS,
      sizeTiers: Pizza.DEFAULT_SIZE_OPTIONS.map((opt) => ({
        id: opt.id,
        label: opt.label,
        shortLabel: opt.shortLabel,
        priceDelta: opt.priceDelta,
        recipeMultiplier: opt.recipeMultiplier,
      })),
      sortOptions: CATALOG_SORT_OPTIONS,
      builderLimits: BUILDER_LIMITS,
      quoteLimits: QUOTE_LIMITS,
      availabilityPolicy: {
        estimateOnly: true,
        rounding: ROUNDING_POLICY,
        ingredientDisplayQuantityCap: PUBLIC_MAX_DISPLAY_QUANTITY,
        untrackedNonPizzaMaxQuantity: null,
        nonPizzaPolicy:
          'Non-pizza items never use pizza size tiers; items with recipes use 1x ingredient stock and recipe-less items report inventoryTracked=false with maxOrderableQuantity=null.',
      },
    };
  }

  return {
    listPublicPizzas,
    getPublicPizzaById,
    listPublicIngredients,
    getCatalogMeta,
  };
}

module.exports = {
  CATEGORY_METADATA,
  BUILDER_LIMITS,
  QUOTE_LIMITS,
  createCatalogService,
};
