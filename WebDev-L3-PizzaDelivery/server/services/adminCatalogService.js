const AppError = require('../utils/appError');
const Pizza = require('../models/Pizza');
const {
  computeUnreservedStock,
  evaluateIngredientAvailability,
  evaluateProductAvailability,
} = require('../utils/inventoryAvailability');

const ADMIN_PIZZA_PROJECTION =
  '_id slug name description image itemKind category tags heatLevel featured recipe basePrice currency sizeOptions isActive createdAt updatedAt';

const ADMIN_INGREDIENT_PROJECTION =
  '_id slug name category priceAdjustment availableStock reservedStock lowStockThreshold stockAlertState visualMeta isActive createdAt updatedAt';

function escapeRegexLiteral(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function generateSlugFromName(name) {
  const slug = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
  if (slug.length < 2) {
    throw new AppError(400, 'Unable to derive a valid slug from name; provide an explicit kebab-case slug.', {
      code: 'VALIDATION_ERROR',
    });
  }
  return slug;
}

function buildAdminPizzaSort(sortKey) {
  switch (sortKey) {
    case 'created_desc':
      return { createdAt: -1, _id: -1 };
    case 'name':
      return { name: 1, _id: 1 };
    case 'price_asc':
      return { basePrice: 1, name: 1, _id: 1 };
    case 'price_desc':
      return { basePrice: -1, name: 1, _id: 1 };
    case 'featured':
      return { featured: -1, name: 1, _id: 1 };
    case 'updated_desc':
    default:
      return { updatedAt: -1, _id: -1 };
  }
}

function isDuplicateKeyError(err) {
  return Boolean(err && (err.code === 11000 || err.code === 11001));
}

function mapDuplicateKeyError(err, entityLabel) {
  const fields = err && err.keyPattern ? Object.keys(err.keyPattern) : [];
  const fieldMsg = fields.length > 0 ? ` (${fields.join(', ')})` : '';
  return new AppError(409, `${entityLabel} already exists with the same unique identifier${fieldMsg}.`, {
    code: 'DUPLICATE_RESOURCE',
  });
}

function formatAdminRecipe(recipeItems, ingredientMap) {
  if (!Array.isArray(recipeItems) || recipeItems.length === 0) return [];
  return recipeItems.map((entry) => {
    const idStr = String(entry.ingredient);
    const ing = ingredientMap.get(idStr);
    if (!ing) {
      return {
        ingredientId: idStr,
        slug: null,
        name: null,
        category: null,
        quantity: entry.quantity,
        isActive: false,
        isAvailable: false,
        unreservedStock: 0,
        stockAlertState: 'out_of_stock',
      };
    }
    const avail = evaluateIngredientAvailability(ing);
    return {
      ingredientId: String(ing._id),
      slug: ing.slug || null,
      name: ing.name,
      category: ing.category,
      quantity: entry.quantity,
      isActive: Boolean(ing.isActive),
      isAvailable: avail.isAvailable,
      unreservedStock: computeUnreservedStock(ing),
      stockAlertState: avail.stockAlertState,
    };
  });
}

function formatAdminPizza(product, ingredientMap) {
  const availability = evaluateProductAvailability(product, ingredientMap);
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
    recipe: formatAdminRecipe(product.recipe, ingredientMap),
    isActive: Boolean(product.isActive),
    diagnostics: {
      inventoryTracked: availability.inventoryTracked,
      isAvailable: availability.isAvailable,
      maxOrderableQuantity: availability.maxOrderableQuantity,
    },
    createdAt: product.createdAt || null,
    updatedAt: product.updatedAt || null,
  };
}

function createAdminCatalogService({ PizzaModel, IngredientModel }) {
  async function loadIngredientMap(products) {
    const idSet = new Set();
    for (const p of products) {
      if (!Array.isArray(p.recipe)) continue;
      for (const item of p.recipe) {
        if (item && item.ingredient) idSet.add(String(item.ingredient));
      }
    }
    const map = new Map();
    if (idSet.size === 0) return map;

    const docs = await IngredientModel.find({ _id: { $in: Array.from(idSet) } })
      .select(ADMIN_INGREDIENT_PROJECTION)
      .lean();
    for (const d of docs) {
      map.set(String(d._id), d);
    }
    return map;
  }

  async function validateRecipeIngredientsExistAndActive(recipe) {
    if (!Array.isArray(recipe) || recipe.length === 0) return new Map();

    const seen = new Set();
    for (const item of recipe) {
      const idStr = String(item.ingredient).toLowerCase();
      if (seen.has(idStr)) {
        throw new AppError(400, 'Product recipe cannot contain duplicate ingredient references.', {
          code: 'VALIDATION_ERROR',
        });
      }
      seen.add(idStr);
    }

    const ids = Array.from(seen);
    const found = await IngredientModel.find({ _id: { $in: ids } })
      .select(ADMIN_INGREDIENT_PROJECTION)
      .lean();

    const map = new Map();
    for (const doc of found) {
      map.set(String(doc._id).toLowerCase(), doc);
    }

    const invalid = [];
    for (const id of ids) {
      const doc = map.get(id);
      if (!doc || doc.isActive !== true) {
        invalid.push({
          field: 'recipe',
          ingredientId: id,
          message: 'Recipe ingredient does not exist or is inactive.',
        });
      }
    }

    if (invalid.length > 0) {
      throw new AppError(400, 'One or more recipe ingredients do not exist or are inactive.', {
        code: 'INVALID_RECIPE_INGREDIENT',
        details: invalid,
      });
    }

    return map;
  }

  async function listAdminPizzas(query = {}) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const sort = query.sort || 'updated_desc';

    const filter = {};
    if (query.category) filter.category = query.category;
    if (query.itemKind) filter.itemKind = query.itemKind;
    if (typeof query.isActive === 'boolean') filter.isActive = query.isActive;
    if (typeof query.featured === 'boolean') filter.featured = query.featured;
    if (query.heatLevel) filter.heatLevel = query.heatLevel;
    if (query.search) {
      const pattern = new RegExp(escapeRegexLiteral(query.search), 'i');
      filter.$or = [{ name: pattern }, { description: pattern }, { slug: pattern }, { tags: pattern }];
    }

    const [totalItems, docs] = await Promise.all([
      PizzaModel.countDocuments(filter),
      PizzaModel.find(filter)
        .select(ADMIN_PIZZA_PROJECTION)
        .sort(buildAdminPizzaSort(sort))
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);

    const ingredientMap = await loadIngredientMap(docs);
    const items = docs.map((doc) => formatAdminPizza(doc, ingredientMap));
    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);

    return {
      items,
      pagination: {
        page,
        limit,
        totalItems,
        totalPages,
        hasNextPage: totalPages > 0 && page < totalPages,
        hasPrevPage: page > 1 && totalItems > 0,
      },
    };
  }

  async function createAdminPizza(input) {
    const itemKind = input.itemKind || 'pizza';
    const slug = input.slug || generateSlugFromName(input.name);
    const recipe = Array.isArray(input.recipe) ? input.recipe : [];
    const sizeOptions =
      input.sizeOptions !== undefined
        ? input.sizeOptions.map((opt) => ({ ...opt }))
        : itemKind === 'pizza'
          ? Pizza.DEFAULT_SIZE_OPTIONS.map((opt) => ({ ...opt }))
          : [];

    const ingredientMap = await validateRecipeIngredientsExistAndActive(recipe);

    const doc = new PizzaModel({
      slug,
      name: input.name,
      description: input.description,
      image: input.image,
      itemKind,
      category: input.category,
      tags: input.tags || [],
      heatLevel: input.heatLevel || 'None',
      featured: Boolean(input.featured),
      basePrice: input.basePrice,
      currency: 'INR',
      recipe,
      sizeOptions,
      isActive: input.isActive !== undefined ? Boolean(input.isActive) : true,
    });

    try {
      await doc.save();
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw mapDuplicateKeyError(err, 'Catalog product');
      }
      throw err;
    }

    const normalizedMap = new Map();
    for (const [, val] of ingredientMap.entries()) {
      normalizedMap.set(String(val._id), val);
    }
    return formatAdminPizza(doc.toObject(), normalizedMap);
  }

  async function updateAdminPizza(id, updates) {
    const existing = await PizzaModel.findById(id);
    if (!existing) {
      throw new AppError(404, 'Catalog product not found.', {
        code: 'PRODUCT_NOT_FOUND',
      });
    }

    const prevItemKind = existing.itemKind;
    const nextItemKind = updates.itemKind !== undefined ? updates.itemKind : prevItemKind;
    const nextRecipe =
      updates.recipe !== undefined
        ? updates.recipe
        : existing.recipe.map((r) => ({ ingredient: String(r.ingredient), quantity: r.quantity }));

    // Validate recipe ingredients whenever recipe changes or itemKind changes to pizza.
    if (updates.recipe !== undefined || (updates.itemKind === 'pizza' && prevItemKind !== 'pizza')) {
      await validateRecipeIngredientsExistAndActive(nextRecipe);
    }

    // Apply only explicit allowed fields (never arbitrary update operators).
    if (updates.name !== undefined) existing.name = updates.name;
    if (updates.description !== undefined) existing.description = updates.description;
    if (updates.image !== undefined) existing.image = updates.image;
    if (updates.itemKind !== undefined) existing.itemKind = updates.itemKind;
    if (updates.category !== undefined) existing.category = updates.category;
    if (updates.tags !== undefined) existing.tags = updates.tags;
    if (updates.heatLevel !== undefined) existing.heatLevel = updates.heatLevel;
    if (updates.featured !== undefined) existing.featured = updates.featured;
    if (updates.basePrice !== undefined) existing.basePrice = updates.basePrice;
    if (updates.recipe !== undefined) existing.recipe = updates.recipe;
    if (updates.isActive !== undefined) existing.isActive = updates.isActive;

    if (updates.sizeOptions !== undefined) {
      existing.sizeOptions = updates.sizeOptions.map((opt) => ({ ...opt }));
    } else if (updates.itemKind !== undefined && updates.itemKind !== prevItemKind) {
      // Prevent leftover incompatible sizeOptions when switching itemKind unless explicitly supplied
      existing.sizeOptions =
        nextItemKind === 'pizza' ? Pizza.DEFAULT_SIZE_OPTIONS.map((opt) => ({ ...opt })) : [];
    }

    try {
      await existing.save();
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw mapDuplicateKeyError(err, 'Catalog product');
      }
      throw err;
    }

    const plain = existing.toObject();
    const ingredientMap = await loadIngredientMap([plain]);
    return formatAdminPizza(plain, ingredientMap);
  }

  async function softDeactivateAdminPizza(id) {
    const existing = await PizzaModel.findById(id);
    if (!existing) {
      throw new AppError(404, 'Catalog product not found.', {
        code: 'PRODUCT_NOT_FOUND',
      });
    }

    const alreadyInactive = existing.isActive === false;
    if (!alreadyInactive) {
      existing.isActive = false;
      await existing.save();
    }

    const plain = existing.toObject();
    const ingredientMap = await loadIngredientMap([plain]);
    return {
      alreadyInactive,
      product: formatAdminPizza(plain, ingredientMap),
    };
  }

  return {
    listAdminPizzas,
    createAdminPizza,
    updateAdminPizza,
    softDeactivateAdminPizza,
  };
}

module.exports = {
  createAdminCatalogService,
  generateSlugFromName,
};
