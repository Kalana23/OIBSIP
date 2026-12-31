const { z } = require('zod');
const Pizza = require('../models/Pizza');
const { DEFAULT_COMMERCE_POLICY } = require('../config/commerce');
const AppError = require('../utils/appError');

const MAX_VEGETABLES = 6;
const MAX_MEATS = 4;

const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;
const PHONE_REGEX = /^[+\d\s-]{7,20}$/;
const POSTAL_CODE_REGEX = /^[A-Za-z0-9\s-]{4,20}$/;
const IDEMPOTENCY_KEY_REGEX = /^[a-zA-Z0-9:._-]+$/;

const strictObjectId = (label) =>
  z
    .string({
      required_error: `${label} is required.`,
      invalid_type_error: `${label} must be a 24-character hex ObjectId string.`,
    })
    .trim()
    .regex(OBJECT_ID_REGEX, `${label} must be a valid 24-character hex ObjectId.`)
    .transform((v) => v.toLowerCase());

const idempotencyKeySchema = z
  .string({
    required_error: 'idempotencyKey is required.',
    invalid_type_error: 'idempotencyKey must be a string.',
  })
  .trim()
  .min(8, 'idempotencyKey must be at least 8 characters.')
  .max(128, 'idempotencyKey cannot exceed 128 characters.')
  .regex(
    IDEMPOTENCY_KEY_REGEX,
    'idempotencyKey may contain only alphanumeric characters, ":", ".", "_", and "-".'
  );

const uniqueObjectIdArray = (label, maxItems) =>
  z
    .array(strictObjectId(`${label} item`), {
      invalid_type_error: `${label} must be an array of valid ObjectIds.`,
    })
    .max(maxItems, `You can select at most ${maxItems} ${label}.`)
    .refine((arr) => new Set(arr).size === arr.length, {
      message: `Duplicate ingredient IDs are not allowed in ${label}.`,
    })
    .default([]);

const quantitySchema = z
  .number({
    required_error: 'quantity is required.',
    invalid_type_error: 'quantity must be an integer.',
  })
  .int('quantity must be an integer.')
  .min(1, 'quantity must be at least 1.')
  .max(
    DEFAULT_COMMERCE_POLICY.maxLineQuantity,
    `quantity cannot exceed ${DEFAULT_COMMERCE_POLICY.maxLineQuantity} per line.`
  );

const sizeIdSchema = z
  .string({
    required_error: 'sizeId is required.',
    invalid_type_error: 'sizeId must be a valid size identifier.',
  })
  .trim()
  .toLowerCase()
  .refine((val) => Pizza.SIZE_IDS.includes(val), {
    message: `sizeId must be one of: ${Pizza.SIZE_IDS.join(', ')}.`,
  });

const catalogCheckoutItemSchema = z
  .object({
    itemType: z.literal('catalog'),
    productId: strictObjectId('productId'),
    sizeId: sizeIdSchema.nullable().optional(),
    quantity: quantitySchema,
  })
  .strict();

const customCheckoutItemSchema = z
  .object({
    itemType: z.literal('custom'),
    sizeId: sizeIdSchema,
    baseId: strictObjectId('baseId'),
    sauceId: strictObjectId('sauceId'),
    cheeseId: strictObjectId('cheeseId'),
    vegetableIds: uniqueObjectIdArray('vegetables', MAX_VEGETABLES),
    meatIds: uniqueObjectIdArray('meats', MAX_MEATS),
    quantity: quantitySchema,
  })
  .strict();

const checkoutItemSchema = z.discriminatedUnion('itemType', [
  catalogCheckoutItemSchema,
  customCheckoutItemSchema,
]);

const deliveryAddressSchema = z
  .object({
    recipientName: z
      .string({ required_error: 'recipientName is required.' })
      .trim()
      .min(2, 'recipientName must be at least 2 characters.')
      .max(100, 'recipientName cannot exceed 100 characters.'),
    phone: z
      .string({ required_error: 'phone is required.' })
      .trim()
      .regex(PHONE_REGEX, 'phone must be a valid delivery phone number.'),
    line1: z
      .string({ required_error: 'line1 is required.' })
      .trim()
      .min(5, 'line1 must be at least 5 characters.')
      .max(200, 'line1 cannot exceed 200 characters.'),
    line2: z
      .string({ invalid_type_error: 'line2 must be a string.' })
      .trim()
      .max(200, 'line2 cannot exceed 200 characters.')
      .optional()
      .default(''),
    city: z
      .string({ required_error: 'city is required.' })
      .trim()
      .min(2, 'city must be at least 2 characters.')
      .max(100, 'city cannot exceed 100 characters.'),
    state: z
      .string({ required_error: 'state is required.' })
      .trim()
      .min(2, 'state must be at least 2 characters.')
      .max(100, 'state cannot exceed 100 characters.'),
    postalCode: z
      .string({ required_error: 'postalCode is required.' })
      .trim()
      .regex(POSTAL_CODE_REGEX, 'postalCode must be a valid postal code.'),
    country: z
      .string({ invalid_type_error: 'country must be a string.' })
      .trim()
      .refine((v) => v.toLowerCase() === 'india', {
        message: 'country must be "India" for the INR demo configuration.',
      })
      .transform(() => 'India')
      .optional()
      .default('India'),
  })
  .strict();

const checkoutBodySchema = z
  .object({
    items: z
      .array(checkoutItemSchema, {
        required_error: 'items are required.',
        invalid_type_error: 'items must be a non-empty array.',
      })
      .min(1, 'Cart must contain at least 1 item.')
      .max(
        DEFAULT_COMMERCE_POLICY.maxCartLines,
        `Cart cannot exceed ${DEFAULT_COMMERCE_POLICY.maxCartLines} lines.`
      ),
    deliveryAddress: deliveryAddressSchema,
    deliveryNotes: z
      .string({ invalid_type_error: 'deliveryNotes must be a string.' })
      .trim()
      .max(300, 'deliveryNotes cannot exceed 300 characters.')
      .optional()
      .default(''),
    expectedTotalAmount: z
      .number({ invalid_type_error: 'expectedTotalAmount must be a non-negative integer.' })
      .int('expectedTotalAmount must be an integer in INR paise.')
      .min(0, 'expectedTotalAmount cannot be negative.')
      .max(
        DEFAULT_COMMERCE_POLICY.maxSafeOrderTotalPaise,
        'expectedTotalAmount exceeds safe order ceiling.'
      )
      .optional(),
    idempotencyKey: idempotencyKeySchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    const totalQty = data.items.reduce((sum, item) => sum + item.quantity, 0);
    if (totalQty > DEFAULT_COMMERCE_POLICY.maxTotalItemsPerOrder) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['items'],
        message: `Total order quantity cannot exceed ${DEFAULT_COMMERCE_POLICY.maxTotalItemsPerOrder} items.`,
      });
    }
  });

/**
 * Canonical Checkout Idempotency-Key resolution contract:
 * - Preferred input: body `idempotencyKey` (or HTTP header `Idempotency-Key`).
 * - If BOTH header and body are provided, they MUST match identically; mismatches fail closed (400).
 * - Rejects missing or malformed keys.
 */
function resolveCheckoutIdempotencyKey({ headerKey = undefined, bodyKey = undefined } = {}) {
  const cleanHeader = typeof headerKey === 'string' && headerKey.trim() ? headerKey.trim() : null;
  const cleanBody = typeof bodyKey === 'string' && bodyKey.trim() ? bodyKey.trim() : null;

  if (cleanHeader && cleanBody && cleanHeader !== cleanBody) {
    throw new AppError(
      400,
      'Conflicting idempotency keys: Idempotency-Key header does not match body idempotencyKey.',
      { code: 'IDEMPOTENCY_KEY_MISMATCH' }
    );
  }

  const candidate = cleanBody || cleanHeader;
  const parsed = idempotencyKeySchema.safeParse(candidate);
  if (!parsed.success) {
    throw new AppError(400, 'A valid idempotencyKey (8–128 safe characters) is required.', {
      code: 'VALIDATION_ERROR',
      details: parsed.error.issues.map((i) => ({ field: 'idempotencyKey', message: i.message })),
    });
  }

  return parsed.data;
}

function hasForbiddenNoSqlKeys(value) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some(hasForbiddenNoSqlKeys);
  }
  for (const [k, v] of Object.entries(value)) {
    if (k.startsWith('$') || k.includes('.') || k === '__proto__' || k === 'constructor' || k === 'prototype') {
      return true;
    }
    if (hasForbiddenNoSqlKeys(v)) return true;
  }
  return false;
}

function validateCheckoutInput(rawInput, { headerIdempotencyKey = undefined } = {}) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new AppError(400, 'Checkout payload must be a JSON object.', {
      code: 'VALIDATION_ERROR',
    });
  }

  if (hasForbiddenNoSqlKeys(rawInput)) {
    throw new AppError(400, 'Invalid characters detected in checkout payload.', {
      code: 'INVALID_INPUT',
    });
  }

  const resolvedKey = resolveCheckoutIdempotencyKey({
    headerKey: headerIdempotencyKey,
    bodyKey: rawInput.idempotencyKey,
  });

  const candidate = { ...rawInput, idempotencyKey: resolvedKey };
  const parsed = checkoutBodySchema.safeParse(candidate);
  if (!parsed.success) {
    throw new AppError(400, 'Checkout validation failed.', {
      code: 'VALIDATION_ERROR',
      details: parsed.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        message: issue.message,
      })),
    });
  }

  return parsed.data;
}

module.exports = {
  idempotencyKeySchema,
  deliveryAddressSchema,
  checkoutItemSchema,
  checkoutBodySchema,
  resolveCheckoutIdempotencyKey,
  validateCheckoutInput,
};
