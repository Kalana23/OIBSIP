const mongoose = require('mongoose');

const { Schema } = mongoose;

const CURRENCY_REGEX = /^[A-Z]{3}$/;
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Canonical product-kind contract (replaces any ad-hoc `isPizza` stored boolean;
// `isPizza` is exposed strictly as a derived virtual getter to prevent drift).
const ITEM_KINDS = Object.freeze(['pizza', 'side', 'drink', 'dessert']);

const PIZZA_CATEGORIES = Object.freeze([
  'classic',
  'chicken',
  'meat-lovers',
  'vegetarian',
  'spicy',
]);

const CATALOG_CATEGORIES = Object.freeze([
  ...PIZZA_CATEGORIES,
  'sides',
  'drinks',
  'desserts',
]);

const NON_PIZZA_CATEGORY_BY_KIND = Object.freeze({
  side: 'sides',
  drink: 'drinks',
  dessert: 'desserts',
});

const HEAT_LEVELS = Object.freeze(['None', 'Mild', 'Medium', 'Hot', 'Extra Hot']);

const SIZE_IDS = Object.freeze(['regular', 'medium', 'large']);

const DEFAULT_SIZE_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'regular',
    label: 'Regular (9")',
    shortLabel: 'Regular',
    priceDelta: 0,
    recipeMultiplier: 1,
  }),
  Object.freeze({
    id: 'medium',
    label: 'Medium (12")',
    shortLabel: 'Medium',
    priceDelta: 14000,
    recipeMultiplier: 1.5,
  }),
  Object.freeze({
    id: 'large',
    label: 'Large (15")',
    shortLabel: 'Large',
    priceDelta: 26000,
    recipeMultiplier: 2,
  }),
]);

function cloneDefaultSizeOptions() {
  return DEFAULT_SIZE_OPTIONS.map((opt) => ({ ...opt }));
}

function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isValidMultiplier(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 5;
}

const recipeItemSchema = new Schema(
  {
    ingredient: {
      type: Schema.Types.ObjectId,
      ref: 'Ingredient',
      required: [true, 'Ingredient reference is required in recipe.'],
    },
    quantity: {
      type: Number,
      required: [true, 'Ingredient quantity is required in recipe.'],
      min: [1, 'Recipe ingredient quantity must be at least 1.'],
      validate: {
        validator: isPositiveInteger,
        message: 'Recipe ingredient quantity must be a positive integer.',
      },
    },
  },
  { _id: false }
);

const sizeOptionSchema = new Schema(
  {
    id: {
      type: String,
      required: [true, 'Size option id is required.'],
      trim: true,
      lowercase: true,
      enum: {
        values: SIZE_IDS,
        message: 'Size option id must be one of: regular, medium, large.',
      },
    },
    label: {
      type: String,
      required: [true, 'Size option label is required.'],
      trim: true,
      minlength: [2, 'Size option label must be at least 2 characters.'],
      maxlength: [40, 'Size option label cannot exceed 40 characters.'],
    },
    shortLabel: {
      type: String,
      required: [true, 'Size option shortLabel is required.'],
      trim: true,
      minlength: [1, 'Size option shortLabel must be at least 1 character.'],
      maxlength: [20, 'Size option shortLabel cannot exceed 20 characters.'],
    },
    // Server-controlled size price adjustment in integer minor currency units (paise).
    priceDelta: {
      type: Number,
      required: [true, 'Size option priceDelta is required.'],
      min: [0, 'Size option priceDelta cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Size option priceDelta must be a non-negative integer in minor currency units.',
      },
    },
    // Recipe stock consumption multiplier for this size tier (>= 1, <= 5).
    recipeMultiplier: {
      type: Number,
      required: [true, 'Size option recipeMultiplier is required.'],
      default: 1,
      min: [1, 'Size option recipeMultiplier must be at least 1.'],
      max: [5, 'Size option recipeMultiplier cannot exceed 5.'],
      validate: {
        validator: isValidMultiplier,
        message: 'Size option recipeMultiplier must be a finite number between 1 and 5.',
      },
    },
  },
  { _id: false }
);

const pizzaSchema = new Schema(
  {
    // Stable kebab-case identifier for catalog seeding & canonical references (optional for legacy docs).
    slug: {
      type: String,
      trim: true,
      lowercase: true,
      minlength: [2, 'Product slug must be at least 2 characters.'],
      maxlength: [120, 'Product slug cannot exceed 120 characters.'],
      match: [SLUG_REGEX, 'Product slug must be lowercase kebab-case (e.g. inferno-pepperoni).'],
    },
    name: {
      type: String,
      required: [true, 'Pizza name is required.'],
      trim: true,
      minlength: [2, 'Pizza name must be at least 2 characters.'],
      maxlength: [120, 'Pizza name cannot exceed 120 characters.'],
    },
    description: {
      type: String,
      required: [true, 'Pizza description is required.'],
      trim: true,
      minlength: [5, 'Pizza description must be at least 5 characters.'],
      maxlength: [500, 'Pizza description cannot exceed 500 characters.'],
    },
    image: {
      type: String,
      required: [true, 'Pizza image URL or path is required.'],
      trim: true,
      maxlength: [500, 'Image URL or path cannot exceed 500 characters.'],
    },
    itemKind: {
      type: String,
      required: [true, 'Product itemKind is required.'],
      enum: {
        values: ITEM_KINDS,
        message: 'Product itemKind must be one of: pizza, side, drink, dessert.',
      },
      default: 'pizza',
    },
    category: {
      type: String,
      required: [true, 'Product category is required.'],
      trim: true,
      lowercase: true,
      enum: {
        values: CATALOG_CATEGORIES,
        message:
          'Category must be one of: classic, chicken, meat-lovers, vegetarian, spicy, sides, drinks, desserts.',
      },
      default: 'classic',
      validate: {
        validator: function categoryMatchesItemKind(value) {
          const kind = this.itemKind || 'pizza';
          if (kind === 'pizza') {
            return PIZZA_CATEGORIES.includes(value);
          }
          return NON_PIZZA_CATEGORY_BY_KIND[kind] === value;
        },
        message: 'Product category must be consistent with itemKind.',
      },
    },
    tags: {
      type: [
        {
          type: String,
          trim: true,
          lowercase: true,
          minlength: [2, 'Tag must be at least 2 characters.'],
          maxlength: [32, 'Tag cannot exceed 32 characters.'],
        },
      ],
      default: () => [],
      validate: [
        {
          validator(tags) {
            return Array.isArray(tags) && tags.length <= 10;
          },
          message: 'Product cannot have more than 10 tags.',
        },
        {
          validator(tags) {
            if (!Array.isArray(tags)) return false;
            return new Set(tags).size === tags.length;
          },
          message: 'Product tags must not contain duplicates.',
        },
      ],
    },
    heatLevel: {
      type: String,
      required: [true, 'Heat level is required.'],
      enum: {
        values: HEAT_LEVELS,
        message: 'Heat level must be one of: None, Mild, Medium, Hot, Extra Hot.',
      },
      default: 'None',
    },
    featured: {
      type: Boolean,
      required: true,
      default: false,
    },
    recipe: {
      type: [recipeItemSchema],
      default: () => [],
      validate: [
        {
          validator: function requireRecipeForPizza(items) {
            if (!Array.isArray(items)) return false;
            const kind = this.itemKind || 'pizza';
            if (kind === 'pizza') {
              return items.length >= 1;
            }
            return true;
          },
          message: 'Pizza recipe must contain at least one ingredient.',
        },
        {
          validator(items) {
            if (!Array.isArray(items)) return false;
            const ids = items
              .map((item) => (item && item.ingredient ? String(item.ingredient) : ''))
              .filter(Boolean);
            return new Set(ids).size === ids.length;
          },
          message: 'Pizza recipe cannot contain duplicate ingredient references.',
        },
      ],
    },
    // Base price stored in integer minor currency units (e.g., INR paise).
    basePrice: {
      type: Number,
      required: [true, 'Base price is required.'],
      min: [0, 'Base price cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Base price must be a non-negative integer in minor currency units.',
      },
    },
    currency: {
      type: String,
      required: [true, 'Currency code is required.'],
      trim: true,
      uppercase: true,
      default: 'INR',
      match: [CURRENCY_REGEX, 'Currency must be a valid 3-letter ISO 4217 code.'],
    },
    sizeOptions: {
      type: [sizeOptionSchema],
      default: function defaultSizeOptionsForKind() {
        return (this.itemKind || 'pizza') === 'pizza' ? cloneDefaultSizeOptions() : [];
      },
      validate: [
        {
          validator: function sizeOptionsMatchItemKind(options) {
            if (!Array.isArray(options)) return false;
            const kind = this.itemKind || 'pizza';
            if (kind === 'pizza') {
              return options.length >= 1;
            }
            return options.length === 0;
          },
          message:
            'Pizzas must define at least one size option; non-pizza catalog items must not define pizza size options.',
        },
        {
          validator(options) {
            if (!Array.isArray(options)) return false;
            const ids = options.map((opt) => (opt && opt.id ? String(opt.id) : '')).filter(Boolean);
            return new Set(ids).size === ids.length;
          },
          message: 'Size options cannot contain duplicate size ids.',
        },
      ],
    },
    isActive: {
      type: Boolean,
      required: true,
      default: true,
    },
  },
  {
    timestamps: true,
    strict: true,
  }
);

// Derived virtual so consumers expecting `isPizza` always stay consistent with canonical `itemKind`.
pizzaSchema.virtual('isPizza').get(function getIsPizza() {
  return this.itemKind === 'pizza';
});

// Existing Phase 02 indexes (preserved identically)
pizzaSchema.index({ name: 1 }, { unique: true });
pizzaSchema.index({ isActive: 1, basePrice: 1 });

// Phase 04 Step 16 additive catalog indexes
pizzaSchema.index({ category: 1, isActive: 1 });
pizzaSchema.index({ featured: 1, isActive: 1 });
pizzaSchema.index(
  { slug: 1 },
  {
    unique: true,
    partialFilterExpression: { slug: { $type: 'string' } },
  }
);

const Pizza = mongoose.models.Pizza || mongoose.model('Pizza', pizzaSchema);
Pizza.ITEM_KINDS = ITEM_KINDS;
Pizza.PIZZA_CATEGORIES = PIZZA_CATEGORIES;
Pizza.CATEGORIES = CATALOG_CATEGORIES;
Pizza.HEAT_LEVELS = HEAT_LEVELS;
Pizza.SIZE_IDS = SIZE_IDS;
Pizza.DEFAULT_SIZE_OPTIONS = DEFAULT_SIZE_OPTIONS;

module.exports = Pizza;
