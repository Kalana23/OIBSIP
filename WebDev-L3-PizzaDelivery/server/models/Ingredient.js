const mongoose = require('mongoose');

const { Schema } = mongoose;

const INGREDIENT_CATEGORIES = Object.freeze([
  'base',
  'sauce',
  'cheese',
  'vegetable',
  'meat',
]);

const STOCK_ALERT_STATES = Object.freeze(['normal', 'low_stock', 'out_of_stock']);

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function computeStockAlertState(availableStock, reservedStock = 0, lowStockThreshold = 20) {
  const unreserved = Math.max(0, Number(availableStock) - Number(reservedStock));
  if (unreserved === 0) return 'out_of_stock';
  if (unreserved <= Number(lowStockThreshold)) return 'low_stock';
  return 'normal';
}

const visualMetaSchema = new Schema(
  {
    sprite: {
      type: String,
      trim: true,
      maxlength: [40, 'Visual sprite key cannot exceed 40 characters.'],
    },
    crustTone: {
      type: String,
      trim: true,
      match: [HEX_COLOR_REGEX, 'crustTone must be a valid 6-digit hex color (e.g. #c9853b).'],
    },
    rimShade: {
      type: String,
      trim: true,
      match: [HEX_COLOR_REGEX, 'rimShade must be a valid 6-digit hex color (e.g. #8c4c1b).'],
    },
    sauceTint: {
      type: String,
      trim: true,
      match: [HEX_COLOR_REGEX, 'sauceTint must be a valid 6-digit hex color (e.g. #b91c1c).'],
    },
    sauceDeep: {
      type: String,
      trim: true,
      match: [HEX_COLOR_REGEX, 'sauceDeep must be a valid 6-digit hex color (e.g. #7f1111).'],
    },
    cheeseTint: {
      type: String,
      trim: true,
      match: [HEX_COLOR_REGEX, 'cheeseTint must be a valid 6-digit hex color (e.g. #fff2d6).'],
    },
    cheeseBlister: {
      type: String,
      trim: true,
      match: [HEX_COLOR_REGEX, 'cheeseBlister must be a valid 6-digit hex color (e.g. #d48d36).'],
    },
    note: {
      type: String,
      trim: true,
      maxlength: [120, 'Visual note cannot exceed 120 characters.'],
    },
  },
  { _id: false }
);

const ingredientSchema = new Schema(
  {
    // Stable kebab-case identifier for deterministic seeding & builder lookups (optional for legacy docs).
    slug: {
      type: String,
      trim: true,
      lowercase: true,
      minlength: [2, 'Ingredient slug must be at least 2 characters.'],
      maxlength: [100, 'Ingredient slug cannot exceed 100 characters.'],
      match: [SLUG_REGEX, 'Ingredient slug must be lowercase kebab-case (e.g. base-sourdough).'],
    },
    name: {
      type: String,
      required: [true, 'Ingredient name is required.'],
      trim: true,
      minlength: [2, 'Ingredient name must be at least 2 characters.'],
      maxlength: [100, 'Ingredient name cannot exceed 100 characters.'],
    },
    category: {
      type: String,
      required: [true, 'Ingredient category is required.'],
      enum: {
        values: INGREDIENT_CATEGORIES,
        message: 'Category must be one of: base, sauce, cheese, vegetable, meat.',
      },
    },
    // Price adjustment stored in integer minor currency units (e.g., paise).
    priceAdjustment: {
      type: Number,
      required: [true, 'Price adjustment is required.'],
      default: 0,
      min: [0, 'Price adjustment cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Price adjustment must be a non-negative integer in minor currency units.',
      },
    },
    // Total on-hand stock quantity in inventory.
    availableStock: {
      type: Number,
      required: [true, 'Available stock quantity is required.'],
      default: 0,
      min: [0, 'Available stock cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Available stock must be a non-negative integer.',
      },
    },
    // Subset of availableStock currently reserved for active pending orders.
    reservedStock: {
      type: Number,
      required: [true, 'Reserved stock quantity is required.'],
      default: 0,
      min: [0, 'Reserved stock cannot be negative.'],
      validate: [
        {
          validator: isNonNegativeInteger,
          message: 'Reserved stock must be a non-negative integer.',
        },
        {
          validator: function reservedDoesNotExceedTotal(value) {
            if (typeof this.availableStock !== 'number') {
              return true;
            }
            return value <= this.availableStock;
          },
          message: 'Reserved stock cannot exceed total available stock.',
        },
      ],
    },
    lowStockThreshold: {
      type: Number,
      required: [true, 'Low-stock threshold is required.'],
      default: 20,
      min: [0, 'Low-stock threshold cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Low-stock threshold must be a non-negative integer.',
      },
    },
    stockAlertState: {
      type: String,
      required: [true, 'Stock alert state is required.'],
      enum: {
        values: STOCK_ALERT_STATES,
        message: 'Invalid stock alert state.',
      },
      default: 'normal',
    },
    lastLowStockAlertAt: {
      type: Date,
      default: null,
    },
    visualMeta: {
      type: visualMetaSchema,
      default: undefined,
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

ingredientSchema.virtual('unreservedStock').get(function getUnreservedStock() {
  return Math.max(0, this.availableStock - this.reservedStock);
});

// Existing Phase 02 indexes (preserved identically)
ingredientSchema.index({ name: 1, category: 1 }, { unique: true });
ingredientSchema.index({ category: 1, isActive: 1 });
ingredientSchema.index({ stockAlertState: 1, isActive: 1 });

// Phase 04 Step 16 additive stable-identifier index
ingredientSchema.index(
  { slug: 1 },
  {
    unique: true,
    partialFilterExpression: { slug: { $type: 'string' } },
  }
);

const Ingredient = mongoose.models.Ingredient || mongoose.model('Ingredient', ingredientSchema);
Ingredient.CATEGORIES = INGREDIENT_CATEGORIES;
Ingredient.STOCK_ALERT_STATES = STOCK_ALERT_STATES;
Ingredient.computeStockAlertState = computeStockAlertState;

module.exports = Ingredient;
