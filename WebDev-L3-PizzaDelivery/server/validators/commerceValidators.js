const { z } = require('zod');
const Order = require('../models/Order');
const Payment = require('../models/Payment');
const Reservation = require('../models/Reservation');

const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;
const ORDER_NUMBER_REGEX = /^PR-\d{8}-[A-Z0-9]{6}$/;
const IDEMPOTENCY_KEY_REGEX = /^[a-zA-Z0-9:._-]+$/;
const GATEWAY_ID_REGEX = /^[a-zA-Z0-9_-]{3,128}$/;
const HEX_SIG_REGEX = /^[a-fA-F0-9]{16,256}$/;

const objectIdField = (label = 'id') =>
  z
    .string({
      required_error: `${label} is required.`,
      invalid_type_error: `${label} must be a 24-character hex ObjectId string.`,
    })
    .trim()
    .regex(OBJECT_ID_REGEX, `${label} must be a valid 24-character hex ObjectId.`)
    .transform((v) => v.toLowerCase());

const idParamSchema = z
  .object({
    id: objectIdField('id'),
  })
  .strict();

const orderNumberParamSchema = z
  .object({
    orderNumber: z
      .string({ required_error: 'orderNumber is required.' })
      .trim()
      .toUpperCase()
      .regex(ORDER_NUMBER_REGEX, 'orderNumber must match canonical format PR-YYYYMMDD-XXXXXX.'),
  })
  .strict();

const paginationPageField = z
  .preprocess(
    (v) => (v === undefined || v === '' ? 1 : Number(v)),
    z
      .number({ invalid_type_error: 'page must be a positive integer.' })
      .int('page must be an integer.')
      .min(1, 'page must be at least 1.')
      .max(1000, 'page cannot exceed 1000.')
  )
  .default(1);

const paginationLimitField = (defaultLimit = 10, maxLimit = 50) =>
  z
    .preprocess(
      (v) => (v === undefined || v === '' ? defaultLimit : Number(v)),
      z
        .number({ invalid_type_error: 'limit must be a positive integer.' })
        .int('limit must be an integer.')
        .min(1, 'limit must be at least 1.')
        .max(maxLimit, `limit cannot exceed ${maxLimit}.`)
    )
    .default(defaultLimit);

const optionalIsoDateField = (label) =>
  z
    .string({ invalid_type_error: `${label} must be a valid ISO date string.` })
    .trim()
    .min(8, `${label} must be a valid ISO date string.`)
    .max(40, `${label} is too long.`)
    .refine((val) => !Number.isNaN(Date.parse(val)), {
      message: `${label} must be a valid ISO date string.`,
    })
    .optional();

const verifyPaymentBodySchema = z
  .object({
    orderId: objectIdField('orderId'),
    gatewayOrderId: z
      .string({ required_error: 'gatewayOrderId is required.' })
      .trim()
      .regex(GATEWAY_ID_REGEX, 'gatewayOrderId format is invalid.'),
    gatewayPaymentId: z
      .string({ required_error: 'gatewayPaymentId is required.' })
      .trim()
      .regex(GATEWAY_ID_REGEX, 'gatewayPaymentId format is invalid.'),
    gatewaySignature: z
      .string({ required_error: 'gatewaySignature is required.' })
      .trim()
      .regex(HEX_SIG_REGEX, 'gatewaySignature must be a valid hexadecimal signature.'),
  })
  .strict();

const failPaymentBodySchema = z
  .object({
    orderId: objectIdField('orderId'),
    gatewayOrderId: z
      .string({ required_error: 'gatewayOrderId is required.' })
      .trim()
      .regex(GATEWAY_ID_REGEX, 'gatewayOrderId format is invalid.'),
    reason: z
      .string({ invalid_type_error: 'reason must be a string.' })
      .trim()
      .max(200, 'reason cannot exceed 200 characters.')
      .optional()
      .default(''),
  })
  .strict();

const listCustomerOrdersQuerySchema = z
  .object({
    scope: z.enum(['active', 'history', 'all']).optional().default('all'),
    page: paginationPageField,
    limit: paginationLimitField(10, 50),
  })
  .strict();

const cancelOrderBodySchema = z
  .object({
    reason: z
      .string({ invalid_type_error: 'reason must be a string.' })
      .trim()
      .max(200, 'reason cannot exceed 200 characters.')
      .optional()
      .default('customer_cancelled'),
  })
  .strict();

const adminListOrdersQuerySchema = z
  .object({
    paymentStatus: z.enum(Order.PAYMENT_STATUSES).optional(),
    fulfillmentStatus: z.enum(Order.FULFILLMENT_STATUSES).optional(),
    search: z
      .string({ invalid_type_error: 'search must be a string.' })
      .trim()
      .max(80, 'search cannot exceed 80 characters.')
      .optional(),
    startDate: optionalIsoDateField('startDate'),
    endDate: optionalIsoDateField('endDate'),
    page: paginationPageField,
    limit: paginationLimitField(15, 50),
  })
  .strict()
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return Date.parse(data.startDate) <= Date.parse(data.endDate);
      }
      return true;
    },
    {
      message: 'startDate must be earlier than or equal to endDate.',
      path: ['startDate'],
    }
  );

const ADMIN_NEXT_FULFILLMENT_STATUSES = Object.freeze([
  'in_kitchen',
  'sent_to_delivery',
  'delivered',
]);

const adminUpdateOrderStatusBodySchema = z
  .object({
    fulfillmentStatus: z.enum(ADMIN_NEXT_FULFILLMENT_STATUSES, {
      errorMap: () => ({
        message: `fulfillmentStatus must be one of: ${ADMIN_NEXT_FULFILLMENT_STATUSES.join(', ')}.`,
      }),
    }),
    note: z
      .string({ invalid_type_error: 'note must be a string.' })
      .trim()
      .max(300, 'note cannot exceed 300 characters.')
      .optional()
      .default(''),
  })
  .strict();

const adminListPaymentsQuerySchema = z
  .object({
    verificationStatus: z.enum(Payment.VERIFICATION_STATUSES).optional(),
    reconciliationStatus: z.enum(Payment.RECONCILIATION_STATUSES).optional(),
    gateway: z.enum(Payment.GATEWAYS).optional(),
    page: paginationPageField,
    limit: paginationLimitField(15, 50),
  })
  .strict();

const adminRefundPaymentBodySchema = z
  .object({
    reason: z
      .string({ required_error: 'reason is required.' })
      .trim()
      .min(3, 'reason must be at least 3 characters.')
      .max(200, 'reason cannot exceed 200 characters.'),
    idempotencyKey: z
      .string({ invalid_type_error: 'idempotencyKey must be a string.' })
      .trim()
      .min(8, 'idempotencyKey must be at least 8 characters.')
      .max(128, 'idempotencyKey cannot exceed 128 characters.')
      .regex(
        IDEMPOTENCY_KEY_REGEX,
        'idempotencyKey may contain only alphanumeric characters, ":", ".", "_", and "-".'
      )
      .optional(),
  })
  .strict();

const adminListReservationsQuerySchema = z
  .object({
    status: z.enum(Reservation.STATUSES).optional(),
    expiredOnly: z
      .enum(['true', 'false'])
      .optional()
      .transform((val) => val === 'true'),
    page: paginationPageField,
    limit: paginationLimitField(15, 50),
  })
  .strict();

const adminSweepReservationsBodySchema = z
  .object({
    batchSize: z
      .number({ invalid_type_error: 'batchSize must be an integer.' })
      .int('batchSize must be an integer.')
      .min(1, 'batchSize must be at least 1.')
      .max(50, 'batchSize cannot exceed 50.')
      .optional()
      .default(25),
  })
  .strict();

module.exports = {
  ORDER_NUMBER_REGEX,
  IDEMPOTENCY_KEY_REGEX,
  ADMIN_NEXT_FULFILLMENT_STATUSES,
  idParamSchema,
  orderNumberParamSchema,
  verifyPaymentBodySchema,
  failPaymentBodySchema,
  listCustomerOrdersQuerySchema,
  cancelOrderBodySchema,
  adminListOrdersQuerySchema,
  adminUpdateOrderStatusBodySchema,
  adminListPaymentsQuerySchema,
  adminRefundPaymentBodySchema,
  adminListReservationsQuerySchema,
  adminSweepReservationsBodySchema,
};
