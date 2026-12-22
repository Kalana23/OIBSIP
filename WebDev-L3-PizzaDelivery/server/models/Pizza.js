const mongoose = require('mongoose');

const { Schema } = mongoose;

const CURRENCY_REGEX = /^[A-Z]{3}$/;

function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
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

const pizzaSchema = new Schema(
  {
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
    recipe: {
      type: [recipeItemSchema],
      required: [true, 'Pizza recipe is required.'],
      validate: [
        {
          validator(items) {
            return Array.isArray(items) && items.length >= 1;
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
    // Base price stored in integer minor currency units (e.g., paise).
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

pizzaSchema.index({ name: 1 }, { unique: true });
pizzaSchema.index({ isActive: 1, basePrice: 1 });

const Pizza = mongoose.models.Pizza || mongoose.model('Pizza', pizzaSchema);

module.exports = Pizza;
