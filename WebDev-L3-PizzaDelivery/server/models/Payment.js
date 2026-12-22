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

function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

// Security invariant: Never store raw card numbers, expiry dates, CVV, or bank secrets.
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

const Payment = mongoose.models.Payment || mongoose.model('Payment', paymentSchema);
Payment.GATEWAYS = PAYMENT_GATEWAYS;
Payment.VERIFICATION_STATUSES = PAYMENT_VERIFICATION_STATUSES;

module.exports = Payment;
