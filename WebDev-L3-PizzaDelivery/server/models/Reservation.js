const mongoose = require('mongoose');

const { Schema } = mongoose;

const RESERVATION_STATUSES = Object.freeze(['active', 'consumed', 'released']);

function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

const reservationItemSchema = new Schema(
  {
    ingredient: {
      type: Schema.Types.ObjectId,
      ref: 'Ingredient',
      required: [true, 'Ingredient reference is required in reservation item.'],
    },
    quantity: {
      type: Number,
      required: [true, 'Reserved quantity is required.'],
      min: [1, 'Reserved quantity must be at least 1.'],
      validate: {
        validator: isPositiveInteger,
        message: 'Reserved quantity must be a positive integer.',
      },
    },
  },
  { _id: false }
);

// Architectural invariant: Never add a TTL index to Reservation.
// Expired active reservations must be explicitly swept in a transaction
// that decrements Ingredient.reservedStock and logs a StockMovement('release').
const reservationSchema = new Schema(
  {
    order: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      required: [true, 'Order reference is required.'],
    },
    items: {
      type: [reservationItemSchema],
      required: [true, 'Reservation must include at least one ingredient item.'],
      validate: [
        {
          validator(items) {
            return Array.isArray(items) && items.length >= 1;
          },
          message: 'Reservation must include at least one ingredient item.',
        },
        {
          validator(items) {
            if (!Array.isArray(items)) return false;
            const ids = items
              .map((item) => (item && item.ingredient ? String(item.ingredient) : ''))
              .filter(Boolean);
            return new Set(ids).size === ids.length;
          },
          message: 'Reservation cannot contain duplicate ingredient references.',
        },
      ],
    },
    expiresAt: {
      type: Date,
      required: [true, 'Reservation expiration date is required.'],
    },
    status: {
      type: String,
      required: [true, 'Reservation status is required.'],
      enum: {
        values: RESERVATION_STATUSES,
        message: 'Reservation status must be active, consumed, or released.',
      },
      default: 'active',
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    releasedAt: {
      type: Date,
      default: null,
    },
    releaseReason: {
      type: String,
      trim: true,
      default: '',
      maxlength: [200, 'Release reason cannot exceed 200 characters.'],
    },
  },
  {
    timestamps: true,
    strict: true,
  }
);

// Prevents duplicate reservations for the same order.
reservationSchema.index({ order: 1 }, { unique: true });
// Supports efficient sweeping of expired active reservations (explicitly NOT a TTL index).
reservationSchema.index({ status: 1, expiresAt: 1 });

const Reservation =
  mongoose.models.Reservation || mongoose.model('Reservation', reservationSchema);
Reservation.STATUSES = RESERVATION_STATUSES;

module.exports = Reservation;
