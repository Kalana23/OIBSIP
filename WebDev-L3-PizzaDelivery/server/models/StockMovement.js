const mongoose = require('mongoose');

const { Schema } = mongoose;

const MOVEMENT_TYPES = Object.freeze([
  'restock',
  'reserve',
  'release',
  'consume',
  'adjustment',
]);
const ADJUSTMENT_DIRECTIONS = Object.freeze(['increase', 'decrease']);

function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

const stockMovementSchema = new Schema(
  {
    ingredient: {
      type: Schema.Types.ObjectId,
      ref: 'Ingredient',
      required: [true, 'Ingredient reference is required.'],
    },
    order: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      default: null,
    },
    movementType: {
      type: String,
      required: [true, 'Movement type is required.'],
      enum: {
        values: MOVEMENT_TYPES,
        message: 'Movement type must be one of: restock, reserve, release, consume, adjustment.',
      },
    },
    adjustmentDirection: {
      type: String,
      required: [
        function requireDirectionForAdjustment() {
          return this.movementType === 'adjustment';
        },
        'Adjustment movements must specify adjustmentDirection (increase or decrease).',
      ],
      enum: {
        values: ADJUSTMENT_DIRECTIONS,
        message: 'Adjustment direction must be increase or decrease.',
      },
    },
    quantity: {
      type: Number,
      required: [true, 'Movement quantity is required.'],
      min: [1, 'Movement quantity must be at least 1.'],
      validate: {
        validator: isPositiveInteger,
        message: 'Movement quantity must be a positive integer.',
      },
    },
    actor: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    reason: {
      type: String,
      required: [true, 'Movement reason or note is required.'],
      trim: true,
      minlength: [3, 'Reason must be at least 3 characters.'],
      maxlength: [300, 'Reason cannot exceed 300 characters.'],
    },
    idempotencyKey: {
      type: String,
      required: [true, 'Idempotency key is required.'],
      trim: true,
      minlength: [8, 'Idempotency key must be at least 8 characters.'],
      maxlength: [128, 'Idempotency key cannot exceed 128 characters.'],
    },
  },
  {
    timestamps: true,
    strict: true,
  }
);

stockMovementSchema.index({ idempotencyKey: 1 }, { unique: true });
stockMovementSchema.index({ ingredient: 1, createdAt: -1 });
stockMovementSchema.index({ order: 1, movementType: 1 });

const StockMovement =
  mongoose.models.StockMovement || mongoose.model('StockMovement', stockMovementSchema);
StockMovement.MOVEMENT_TYPES = MOVEMENT_TYPES;
StockMovement.ADJUSTMENT_DIRECTIONS = ADJUSTMENT_DIRECTIONS;

module.exports = StockMovement;
