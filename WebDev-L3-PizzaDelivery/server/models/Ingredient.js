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

function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

const ingredientSchema = new Schema(
  {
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

ingredientSchema.index({ name: 1, category: 1 }, { unique: true });
ingredientSchema.index({ category: 1, isActive: 1 });
ingredientSchema.index({ stockAlertState: 1, isActive: 1 });

const Ingredient = mongoose.models.Ingredient || mongoose.model('Ingredient', ingredientSchema);
Ingredient.CATEGORIES = INGREDIENT_CATEGORIES;
Ingredient.STOCK_ALERT_STATES = STOCK_ALERT_STATES;

module.exports = Ingredient;
