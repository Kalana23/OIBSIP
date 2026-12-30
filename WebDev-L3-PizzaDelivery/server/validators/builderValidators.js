const { z } = require('zod');
const Pizza = require('../models/Pizza');
const { BUILDER_LIMITS, QUOTE_LIMITS } = require('../services/catalogService');

const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;

// Reuses the canonical server-owned quote limits (preserving stricter CartContext cap of 20).
const MIN_QUOTE_QUANTITY = QUOTE_LIMITS.minQuantity;
const MAX_QUOTE_QUANTITY = QUOTE_LIMITS.maxQuantity;

const strictObjectIdSchema = (label) =>
  z
    .string({
      required_error: `${label} is required.`,
      invalid_type_error: `${label} must be a 24-character hex ObjectId string.`,
    })
    .regex(OBJECT_ID_REGEX, `${label} must be a valid 24-character hex ObjectId.`)
    .transform((val) => val.toLowerCase());

const builderQuoteBodySchema = z
  .object({
    sizeId: z
      .string({
        required_error: 'sizeId is required.',
        invalid_type_error: 'sizeId must be a string.',
      })
      .trim()
      .toLowerCase()
      .refine((val) => Pizza.SIZE_IDS.includes(val), {
        message: `sizeId must be one of: ${Pizza.SIZE_IDS.join(', ')}.`,
      }),
    baseId: strictObjectIdSchema('baseId'),
    sauceId: strictObjectIdSchema('sauceId'),
    cheeseId: strictObjectIdSchema('cheeseId'),
    vegetableIds: z
      .array(strictObjectIdSchema('vegetableIds item'), {
        invalid_type_error: 'vegetableIds must be an array of valid ObjectId strings.',
      })
      .max(
        BUILDER_LIMITS.vegetable.max,
        `You may select at most ${BUILDER_LIMITS.vegetable.max} vegetables.`
      )
      .default([]),
    meatIds: z
      .array(strictObjectIdSchema('meatIds item'), {
        invalid_type_error: 'meatIds must be an array of valid ObjectId strings.',
      })
      .max(
        BUILDER_LIMITS.meat.max,
        `You may select at most ${BUILDER_LIMITS.meat.max} meat toppings.`
      )
      .default([]),
    quantity: z
      .number({
        invalid_type_error: 'quantity must be an integer number (strings are not coerced).',
      })
      .int('quantity must be an integer.')
      .min(MIN_QUOTE_QUANTITY, `quantity must be at least ${MIN_QUOTE_QUANTITY}.`)
      .max(MAX_QUOTE_QUANTITY, `quantity cannot exceed ${MAX_QUOTE_QUANTITY} per quote.`)
      .default(1),
  })
  .strict()
  .superRefine((data, ctx) => {
    const seenVeg = new Set();
    for (let i = 0; i < data.vegetableIds.length; i += 1) {
      const id = data.vegetableIds[i];
      if (seenVeg.has(id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['vegetableIds', i],
          message: 'Duplicate ingredient ID detected in vegetableIds.',
        });
      }
      seenVeg.add(id);
    }

    const seenMeat = new Set();
    for (let i = 0; i < data.meatIds.length; i += 1) {
      const id = data.meatIds[i];
      if (seenMeat.has(id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['meatIds', i],
          message: 'Duplicate ingredient ID detected in meatIds.',
        });
      }
      seenMeat.add(id);
    }

    // Cross-category duplicate guard (all IDs are already normalized to lowercase).
    const allSlots = [
      { path: ['baseId'], id: data.baseId },
      { path: ['sauceId'], id: data.sauceId },
      { path: ['cheeseId'], id: data.cheeseId },
      ...data.vegetableIds.map((id, i) => ({ path: ['vegetableIds', i], id })),
      ...data.meatIds.map((id, i) => ({ path: ['meatIds', i], id })),
    ];

    const seenGlobal = new Set();
    for (const slot of allSlots) {
      if (seenGlobal.has(slot.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: slot.path,
          message: 'Duplicate ingredient ID cannot be selected across categories.',
        });
      }
      seenGlobal.add(slot.id);
    }
  });

module.exports = {
  MIN_QUOTE_QUANTITY,
  MAX_QUOTE_QUANTITY,
  builderQuoteBodySchema,
};
