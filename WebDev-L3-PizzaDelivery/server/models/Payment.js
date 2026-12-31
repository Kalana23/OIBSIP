const mongoose = require('mongoose');

const { Schema } = mongoose;

const CURRENCY_REGEX = /^[A-Z]{3}$/;
const PAYMENT_GATEWAYS = Object.freeze(['razorpay', 'stripe']);
const PAYMENT_VERIFICATION_STATUSES = Object.freeze([
  'created',
  'pending',
  'verified',
  'failed',
  'refunded',
]);
const RECONCILIATION_STATUSES = Object.freeze([
  'none',
  'late_payment_refund_required',
  'duplicate_payment_refund_required',
  'payment_state_uncertain',
  'resolved',
]);
const REFUND_STATUSES = Object.freeze(['none', 'pending', 'processed', 'failed']);
const MAX_PROCESSED_WEBHOOK_EVENTS = 50;
const MAX_SECONDARY_CAPTURED_PAYMENTS = 10;

const secondaryCaptureSchema = new Schema(
  {
    paymentId: {
      type: String,
      required: true,
      trim: true,
      maxlength: [128, 'Secondary capture paymentId cannot exceed 128 characters.'],
    },
    amount: {
      type: Number,
      required: true,
      min: [0, 'Secondary capture amount cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Secondary capture amount must be a non-negative integer in minor units.',
      },
    },
    currency: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      match: [CURRENCY_REGEX, 'Currency must be a valid 3-letter ISO 4217 code.'],
    },
    detectedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    source: {
      type: String,
      trim: true,
      default: 'webhook',
      maxlength: [40, 'Source label cannot exceed 40 characters.'],
    },
    refundStatus: {
      type: String,
      required: true,
      enum: {
        values: REFUND_STATUSES,
        message: 'Invalid secondary capture refund status.',
      },
      default: 'none',
    },
    refundId: {
      type: String,
      trim: true,
      default: null,
      maxlength: [128, 'Secondary refund identifier cannot exceed 128 characters.'],
    },
    refundAmount: {
      type: Number,
      default: 0,
      min: [0, 'Secondary refund amount cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Secondary refund amount must be a non-negative integer in minor units.',
      },
    },
    refundedAt: {
      type: Date,
      default: null,
    },
  },
  { _id: false }
);

function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

// Security invariant: Never store raw card numbers, expiry dates, CVV, or bank secrets.
// Replay-protection note: True replay protection relies on transactional conditional updates
// plus unique { gateway, gatewayPaymentId }, NOT on a non-unique lookup index.
const paymentSchema = new Schema(
  {
    order: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      required: [true, 'Order reference is required.'],
    },
    gateway: {
      type: String,
      required: [true, 'Payment gateway is required.'],
      enum: {
        values: PAYMENT_GATEWAYS,
        message: 'Unsupported payment gateway.',
      },
      default: 'razorpay',
    },
    gatewayOrderId: {
      type: String,
      required: [true, 'Gateway order identifier is required.'],
      trim: true,
      maxlength: [128, 'Gateway order identifier cannot exceed 128 characters.'],
    },
    gatewayPaymentId: {
      type: String,
      trim: true,
      maxlength: [128, 'Gateway payment identifier cannot exceed 128 characters.'],
    },
    gatewaySignatureVerified: {
      type: Boolean,
      required: true,
      default: false,
    },
    // Amount stored in integer minor currency units (e.g., paise).
    amount: {
      type: Number,
      required: [true, 'Payment amount is required.'],
      min: [0, 'Payment amount cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Payment amount must be a non-negative integer in minor currency units.',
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
    verificationStatus: {
      type: String,
      required: [true, 'Payment verification status is required.'],
      enum: {
        values: PAYMENT_VERIFICATION_STATUSES,
        message: 'Invalid payment verification status.',
      },
      default: 'created',
      validate: {
        validator: function requireGatewayPaymentIdWhenVerified(status) {
          if (status === 'verified') {
            return typeof this.gatewayPaymentId === 'string' && this.gatewayPaymentId.trim().length > 0;
          }
          return true;
        },
        message: 'A verified payment must include a gatewayPaymentId.',
      },
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    failedAt: {
      type: Date,
      default: null,
    },
    refundedAt: {
      type: Date,
      default: null,
    },
    // Additive Phase 05 reconciliation & bounded webhook audit fields
    processedWebhookEventIds: {
      type: [
        {
          type: String,
          trim: true,
          maxlength: [128, 'Webhook event identifier cannot exceed 128 characters.'],
        },
      ],
      default: [],
      validate: {
        validator(ids) {
          if (!Array.isArray(ids)) return false;
          if (ids.length > MAX_PROCESSED_WEBHOOK_EVENTS) return false;
          return new Set(ids).size === ids.length;
        },
        message: `processedWebhookEventIds must contain at most ${MAX_PROCESSED_WEBHOOK_EVENTS} unique identifiers.`,
      },
    },
    failureCode: {
      type: String,
      trim: true,
      default: '',
      maxlength: [80, 'Failure code cannot exceed 80 characters.'],
    },
    failureReason: {
      type: String,
      trim: true,
      default: '',
      maxlength: [300, 'Failure reason cannot exceed 300 characters.'],
    },
    refundId: {
      type: String,
      trim: true,
      default: null,
      maxlength: [128, 'Refund identifier cannot exceed 128 characters.'],
    },
    refundIdempotencyKey: {
      type: String,
      trim: true,
      default: null,
      maxlength: [128, 'Refund idempotency key cannot exceed 128 characters.'],
    },
    refundStatus: {
      type: String,
      required: true,
      enum: {
        values: REFUND_STATUSES,
        message: 'Invalid refund status.',
      },
      default: 'none',
    },
    refundAmount: {
      type: Number,
      default: 0,
      min: [0, 'Refund amount cannot be negative.'],
      validate: [
        {
          validator: isNonNegativeInteger,
          message: 'Refund amount must be a non-negative integer in minor currency units.',
        },
        {
          validator: function refundDoesNotExceedAmount(value) {
            if (typeof this.amount !== 'number') return true;
            return value <= this.amount;
          },
          message: 'Refund amount cannot exceed the original payment amount.',
        },
      ],
    },
    secondaryCapturedPaymentIds: {
      type: [secondaryCaptureSchema],
      default: [],
      validate: {
        validator(entries) {
          if (!Array.isArray(entries)) return false;
          if (entries.length > MAX_SECONDARY_CAPTURED_PAYMENTS) return false;
          const ids = entries.map((e) => e && e.paymentId).filter(Boolean);
          return new Set(ids).size === ids.length;
        },
        message: `secondaryCapturedPaymentIds must contain at most ${MAX_SECONDARY_CAPTURED_PAYMENTS} unique payment entries.`,
      },
    },
    secondaryCaptureOverflowCount: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'secondaryCaptureOverflowCount cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'secondaryCaptureOverflowCount must be a non-negative integer.',
      },
    },
    reconciliationStatus: {
      type: String,
      required: true,
      enum: {
        values: RECONCILIATION_STATUSES,
        message: 'Invalid payment reconciliation status.',
      },
      default: 'none',
    },
  },
  {
    timestamps: true,
    strict: true,
  }
);

paymentSchema.index({ gateway: 1, gatewayOrderId: 1 }, { unique: true });
paymentSchema.index(
  { gateway: 1, gatewayPaymentId: 1 },
  {
    unique: true,
    partialFilterExpression: { gatewayPaymentId: { $type: 'string' } },
  }
);
paymentSchema.index({ order: 1, createdAt: -1 });
// Additive Phase 05 index #2: Admin payment queue & reconciliation alert filtering.
paymentSchema.index({ verificationStatus: 1, reconciliationStatus: 1, createdAt: -1 });

const Payment = mongoose.models.Payment || mongoose.model('Payment', paymentSchema);
Payment.GATEWAYS = PAYMENT_GATEWAYS;
Payment.VERIFICATION_STATUSES = PAYMENT_VERIFICATION_STATUSES;
Payment.RECONCILIATION_STATUSES = RECONCILIATION_STATUSES;
Payment.REFUND_STATUSES = REFUND_STATUSES;
Payment.MAX_PROCESSED_WEBHOOK_EVENTS = MAX_PROCESSED_WEBHOOK_EVENTS;
Payment.MAX_SECONDARY_CAPTURED_PAYMENTS = MAX_SECONDARY_CAPTURED_PAYMENTS;

module.exports = Payment;
