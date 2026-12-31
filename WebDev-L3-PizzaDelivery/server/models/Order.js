const mongoose = require('mongoose');
const Ingredient = require('./Ingredient');
const Pizza = require('./Pizza');

const { Schema } = mongoose;

const CURRENCY_REGEX = /^[A-Z]{3}$/;
const PHONE_REGEX = /^[+\d\s-]{7,20}$/;
const IDEMPOTENCY_KEY_REGEX = /^[a-zA-Z0-9:._-]+$/;

const ORDER_ITEM_TYPES = Object.freeze(['catalog', 'custom']);
const PAYMENT_STATUSES = Object.freeze([
  'pending',
  'authorized',
  'paid',
  'failed',
  'refunded',
]);
const FULFILLMENT_STATUSES = Object.freeze([
  'awaiting_payment',
  'order_received',
  'in_kitchen',
  'sent_to_delivery',
  'delivered',
  'cancelled',
]);
const CONFIRMED_FULFILLMENT_STATUSES = Object.freeze([
  'order_received',
  'in_kitchen',
  'sent_to_delivery',
  'delivered',
]);
const RECONCILIATION_STATUSES = Object.freeze([
  'none',
  'late_payment_refund_required',
  'duplicate_payment_refund_required',
  'payment_state_uncertain',
  'resolved',
]);

function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

const ingredientSnapshotSchema = new Schema(
  {
    ingredient: {
      type: Schema.Types.ObjectId,
      ref: 'Ingredient',
      required: [true, 'Ingredient reference is required in selection snapshot.'],
    },
    nameSnapshot: {
      type: String,
      required: [true, 'Ingredient name snapshot is required.'],
      trim: true,
      maxlength: [100, 'Ingredient name snapshot cannot exceed 100 characters.'],
    },
    categorySnapshot: {
      type: String,
      required: [true, 'Ingredient category snapshot is required.'],
      enum: {
        values: Ingredient.CATEGORIES,
        message: 'Invalid ingredient category snapshot.',
      },
    },
    unitPriceSnapshot: {
      type: Number,
      required: [true, 'Ingredient price snapshot is required.'],
      min: [0, 'Ingredient price snapshot cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Ingredient price snapshot must be a non-negative integer in minor units.',
      },
    },
    quantity: {
      type: Number,
      required: [true, 'Ingredient selection quantity is required.'],
      min: [1, 'Ingredient selection quantity must be at least 1.'],
      validate: {
        validator: isPositiveInteger,
        message: 'Ingredient selection quantity must be a positive integer.',
      },
    },
  },
  { _id: false }
);

const orderItemSchema = new Schema(
  {
    itemType: {
      type: String,
      required: [true, 'Order item type is required.'],
      enum: {
        values: ORDER_ITEM_TYPES,
        message: 'Order item type must be catalog or custom.',
      },
      default: 'catalog',
    },
    itemKindSnapshot: {
      type: String,
      trim: true,
      lowercase: true,
      enum: {
        values: Pizza.ITEM_KINDS,
        message: 'Item kind snapshot must be pizza, side, drink, or dessert.',
      },
      default: undefined,
    },
    pizza: {
      type: Schema.Types.ObjectId,
      ref: 'Pizza',
      default: null,
      required: [
        function requirePizzaForCatalog() {
          return this.itemType === 'catalog';
        },
        'Catalog order items must reference a Pizza document.',
      ],
    },
    nameSnapshot: {
      type: String,
      required: [true, 'Item name snapshot is required.'],
      trim: true,
      maxlength: [120, 'Item name snapshot cannot exceed 120 characters.'],
    },
    sizeId: {
      type: String,
      trim: true,
      lowercase: true,
      default: null,
      validate: {
        validator: function validOptionalSizeId(value) {
          if (value === null || value === undefined) return true;
          return Pizza.SIZE_IDS.includes(value);
        },
        message: 'sizeId must be null or one of: regular, medium, large.',
      },
    },
    sizeLabel: {
      type: String,
      trim: true,
      maxlength: [40, 'Size label snapshot cannot exceed 40 characters.'],
      default: null,
    },
    sizePriceDeltaSnapshot: {
      type: Number,
      default: 0,
      min: [0, 'Size price delta snapshot cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Size price delta snapshot must be a non-negative integer in minor units.',
      },
    },
    recipeMultiplierSnapshot: {
      type: Number,
      default: 1,
      min: [1, 'Recipe multiplier snapshot must be at least 1.'],
      max: [5, 'Recipe multiplier snapshot cannot exceed 5.'],
      validate: {
        validator: (value) => typeof value === 'number' && Number.isFinite(value),
        message: 'Recipe multiplier snapshot must be a finite number.',
      },
    },
    basePriceSnapshot: {
      type: Number,
      required: [true, 'Base price snapshot is required.'],
      min: [0, 'Base price snapshot cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Base price snapshot must be a non-negative integer in minor units.',
      },
    },
    customSelections: {
      type: [ingredientSnapshotSchema],
      default: [],
      validate: {
        validator: function requireSelectionsForCustom(selections) {
          if (this.itemType === 'custom') {
            return Array.isArray(selections) && selections.length >= 1;
          }
          return Array.isArray(selections);
        },
        message: 'Custom pizza items must include at least one ingredient selection.',
      },
    },
    quantity: {
      type: Number,
      required: [true, 'Item quantity is required.'],
      min: [1, 'Item quantity must be at least 1.'],
      validate: {
        validator: isPositiveInteger,
        message: 'Item quantity must be a positive integer.',
      },
    },
    unitTotalSnapshot: {
      type: Number,
      required: [true, 'Unit total snapshot is required.'],
      min: [0, 'Unit total snapshot cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Unit total snapshot must be a non-negative integer in minor units.',
      },
    },
    lineTotalSnapshot: {
      type: Number,
      required: [true, 'Line total snapshot is required.'],
      min: [0, 'Line total snapshot cannot be negative.'],
      validate: [
        {
          validator: isNonNegativeInteger,
          message: 'Line total snapshot must be a non-negative integer in minor units.',
        },
        {
          validator: function matchesUnitTimesQuantity(value) {
            if (typeof this.unitTotalSnapshot !== 'number' || typeof this.quantity !== 'number') {
              return true;
            }
            return value === this.unitTotalSnapshot * this.quantity;
          },
          message: 'Line total snapshot must equal unitTotalSnapshot multiplied by quantity.',
        },
      ],
    },
  },
  { _id: false }
);

const deliveryAddressSchema = new Schema(
  {
    recipientName: {
      type: String,
      required: [true, 'Recipient name is required.'],
      trim: true,
      maxlength: [100, 'Recipient name cannot exceed 100 characters.'],
    },
    phone: {
      type: String,
      required: [true, 'Delivery phone number is required.'],
      trim: true,
      match: [PHONE_REGEX, 'Please provide a valid delivery phone number.'],
    },
    line1: {
      type: String,
      required: [true, 'Address line 1 is required.'],
      trim: true,
      maxlength: [200, 'Address line 1 cannot exceed 200 characters.'],
    },
    line2: {
      type: String,
      trim: true,
      default: '',
      maxlength: [200, 'Address line 2 cannot exceed 200 characters.'],
    },
    city: {
      type: String,
      required: [true, 'City is required.'],
      trim: true,
      maxlength: [100, 'City cannot exceed 100 characters.'],
    },
    state: {
      type: String,
      required: [true, 'State is required.'],
      trim: true,
      maxlength: [100, 'State cannot exceed 100 characters.'],
    },
    postalCode: {
      type: String,
      required: [true, 'Postal code is required.'],
      trim: true,
      maxlength: [20, 'Postal code cannot exceed 20 characters.'],
    },
    country: {
      type: String,
      required: [true, 'Country is required.'],
      trim: true,
      default: 'India',
      maxlength: [80, 'Country cannot exceed 80 characters.'],
    },
  },
  { _id: false }
);

const statusHistoryEntrySchema = new Schema(
  {
    fulfillmentStatus: {
      type: String,
      required: [true, 'History fulfillment status is required.'],
      enum: {
        values: FULFILLMENT_STATUSES,
        message: 'Invalid fulfillment status in history.',
      },
    },
    paymentStatus: {
      type: String,
      required: [true, 'History payment status is required.'],
      enum: {
        values: PAYMENT_STATUSES,
        message: 'Invalid payment status in history.',
      },
    },
    changedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    note: {
      type: String,
      trim: true,
      default: '',
      maxlength: [300, 'Status history note cannot exceed 300 characters.'],
    },
    changedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  { _id: false }
);

const orderSchema = new Schema(
  {
    orderNumber: {
      type: String,
      trim: true,
      maxlength: [40, 'Order number cannot exceed 40 characters.'],
    },
    customer: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Customer reference is required.'],
    },
    checkoutIdempotencyKey: {
      type: String,
      trim: true,
      minlength: [8, 'Checkout idempotency key must be at least 8 characters.'],
      maxlength: [128, 'Checkout idempotency key cannot exceed 128 characters.'],
      match: [
        IDEMPOTENCY_KEY_REGEX,
        'Checkout idempotency key may contain only alphanumeric characters, ":", ".", "_", and "-".',
      ],
      default: undefined,
    },
    checkoutFingerprint: {
      type: String,
      trim: true,
      maxlength: [128, 'Checkout fingerprint cannot exceed 128 characters.'],
      default: undefined,
    },
    items: {
      type: [orderItemSchema],
      required: [true, 'Order must contain at least one item.'],
      validate: {
        validator(items) {
          return Array.isArray(items) && items.length >= 1;
        },
        message: 'Order must contain at least one item.',
      },
    },
    deliveryAddress: {
      type: deliveryAddressSchema,
      required: [true, 'Delivery address snapshot is required.'],
    },
    deliveryNotes: {
      type: String,
      trim: true,
      default: '',
      maxlength: [300, 'Delivery notes cannot exceed 300 characters.'],
    },
    // All order monetary values are stored in integer minor currency units.
    subtotalAmount: {
      type: Number,
      required: [true, 'Order subtotal amount is required.'],
      min: [0, 'Subtotal amount cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Subtotal amount must be a non-negative integer in minor currency units.',
      },
    },
    taxAmount: {
      type: Number,
      required: [true, 'Tax amount is required.'],
      default: 0,
      min: [0, 'Tax amount cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Tax amount must be a non-negative integer in minor currency units.',
      },
    },
    deliveryFeeAmount: {
      type: Number,
      required: [true, 'Delivery fee amount is required.'],
      default: 0,
      min: [0, 'Delivery fee amount cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Delivery fee amount must be a non-negative integer in minor currency units.',
      },
    },
    totalAmount: {
      type: Number,
      required: [true, 'Order total amount is required.'],
      min: [0, 'Total amount cannot be negative.'],
      validate: [
        {
          validator: isNonNegativeInteger,
          message: 'Total amount must be a non-negative integer in minor currency units.',
        },
        {
          validator: function matchesSumOfComponents(value) {
            if (
              typeof this.subtotalAmount !== 'number' ||
              typeof this.taxAmount !== 'number' ||
              typeof this.deliveryFeeAmount !== 'number'
            ) {
              return true;
            }
            return value === this.subtotalAmount + this.taxAmount + this.deliveryFeeAmount;
          },
          message: 'Total amount must equal subtotalAmount + taxAmount + deliveryFeeAmount.',
        },
      ],
    },
    currency: {
      type: String,
      required: [true, 'Currency code is required.'],
      trim: true,
      uppercase: true,
      default: 'INR',
      match: [CURRENCY_REGEX, 'Currency must be a valid 3-letter ISO 4217 code.'],
    },
    paymentStatus: {
      type: String,
      required: [true, 'Payment status is required.'],
      enum: {
        values: PAYMENT_STATUSES,
        message: 'Invalid payment status.',
      },
      default: 'pending',
    },
    fulfillmentStatus: {
      type: String,
      required: [true, 'Fulfillment status is required.'],
      enum: {
        values: FULFILLMENT_STATUSES,
        message: 'Invalid fulfillment status.',
      },
      default: 'awaiting_payment',
      validate: {
        validator: function preventUnpaidConfirmedOrder(status) {
          if (!CONFIRMED_FULFILLMENT_STATUSES.includes(status)) {
            return true;
          }
          if (status === 'delivered') {
            return this.paymentStatus === 'paid' || this.paymentStatus === 'refunded';
          }
          return this.paymentStatus === 'paid';
        },
        message:
          'Unpaid orders cannot be moved to a confirmed fulfillment status (order_received, in_kitchen, sent_to_delivery, delivered).',
      },
    },
    paymentExpiresAt: {
      type: Date,
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancellationReason: {
      type: String,
      trim: true,
      default: '',
      maxlength: [300, 'Cancellation reason cannot exceed 300 characters.'],
    },
    reconciliationStatus: {
      type: String,
      required: true,
      enum: {
        values: RECONCILIATION_STATUSES,
        message: 'Invalid reconciliation status.',
      },
      default: 'none',
    },
    statusHistory: {
      type: [statusHistoryEntrySchema],
      default: [],
    },
  },
  {
    timestamps: true,
    strict: true,
  }
);

orderSchema.index({ orderNumber: 1 }, { unique: true, sparse: true });
orderSchema.index({ customer: 1, createdAt: -1 });
orderSchema.index({ fulfillmentStatus: 1, paymentStatus: 1, createdAt: -1 });
// Additive Phase 05 index #1: per-customer checkout idempotency guard (partial string filter preserves legacy docs).
orderSchema.index(
  { customer: 1, checkoutIdempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { checkoutIdempotencyKey: { $type: 'string' } },
  }
);

const Order = mongoose.models.Order || mongoose.model('Order', orderSchema);
Order.ITEM_TYPES = ORDER_ITEM_TYPES;
Order.PAYMENT_STATUSES = PAYMENT_STATUSES;
Order.FULFILLMENT_STATUSES = FULFILLMENT_STATUSES;
Order.CONFIRMED_FULFILLMENT_STATUSES = CONFIRMED_FULFILLMENT_STATUSES;
Order.RECONCILIATION_STATUSES = RECONCILIATION_STATUSES;

module.exports = Order;
