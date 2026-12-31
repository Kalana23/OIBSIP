const { z } = require('zod');
const Pizza = require('../models/Pizza');
const Ingredient = require('../models/Ingredient');
const StockMovement = require('../models/StockMovement');
const { VERIFIED_LOCAL_IMAGE_ASSETS } = require('../data/catalogSeedData');

const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;
const POSITIVE_INT_STRING_REGEX = /^[1-9]\d*$/;
const IDEMPOTENCY_KEY_REGEX = /^[a-zA-Z0-9:._-]+$/;

const VERIFIED_IMAGE_SET = new Set(VERIFIED_LOCAL_IMAGE_ASSETS);

const MAX_SAFE_PRICE_PAISE = 10_000_000; // ₹1,00,000 max minor-unit price
const MAX_SINGLE_STOCK_OP_QTY = 1_000_000;
const MAX_SAFE_STOCK_LEVEL = 100_000_000;

const ADMIN_PIZZA_SORT_OPTIONS = Object.freeze([
  'updated_desc',
  'created_desc',
  'name',
  'price_asc',
  'price_desc',
  'featured',
]);

const ADMIN_INGREDIENT_SORT_OPTIONS = Object.freeze([
  'name',
  'category',
  'stock_asc',
  'stock_desc',
  'alert',
  'updated_desc',
]);

const strictObjectId = (label) =>
  z
    .string({
      required_error: `${label} is required.`,
      invalid_type_error: `${label} must be a 24-character hex ObjectId string.`,
    })
    .regex(OBJECT_ID_REGEX, `${label} must be a valid 24-character hex ObjectId.`)
    .transform((v) => v.toLowerCase());

const strictBooleanQuery = z
  .string({ invalid_type_error: 'Boolean parameter must be "true" or "false".' })
  .refine((v) => v === 'true' || v === 'false', {
    message: 'Value must be strictly "true" or "false".',
  })
  .transform((v) => v === 'true');

const boundedPageInt = ({ min, max, label }) =>
  z
    .string({ invalid_type_error: `${label} must be a positive integer.` })
    .regex(POSITIVE_INT_STRING_REGEX, `${label} must be a positive integer.`)
    .transform((v) => Number(v))
    .refine((n) => Number.isInteger(n) && n >= min && n <= max, {
      message: `${label} must be an integer between ${min} and ${max}.`,
    });

const safeImageKeySchema = z
  .string({
    required_error: 'image asset key is required.',
    invalid_type_error: 'image must be a verified local asset filename.',
  })
  .trim()
  .refine(
    (val) =>
      !val.includes('/') &&
      !val.includes('\\') &&
      !val.includes('..') &&
      !/^https?:/i.test(val) &&
      VERIFIED_IMAGE_SET.has(val),
    {
      message: `image must be one of the verified local assets: ${VERIFIED_LOCAL_IMAGE_ASSETS.join(', ')}.`,
    }
  );

const recipeItemBodySchema = z
  .object({
    ingredient: strictObjectId('recipe.ingredient'),
    quantity: z
      .number({ invalid_type_error: 'recipe.quantity must be a positive integer.' })
      .int('recipe.quantity must be an integer.')
      .min(1, 'recipe.quantity must be at least 1.')
      .max(100, 'recipe.quantity cannot exceed 100.'),
  })
  .strict();

const sizeOptionBodySchema = z
  .object({
    id: z
      .string({ invalid_type_error: 'sizeOption.id must be a string.' })
      .trim()
      .toLowerCase()
      .refine((v) => Pizza.SIZE_IDS.includes(v), {
        message: `sizeOption.id must be one of: ${Pizza.SIZE_IDS.join(', ')}.`,
      }),
    label: z.string().trim().min(2).max(40),
    shortLabel: z.string().trim().min(1).max(20),
    priceDelta: z
      .number({ invalid_type_error: 'sizeOption.priceDelta must be a non-negative integer.' })
      .int('sizeOption.priceDelta must be an integer.')
      .min(0, 'sizeOption.priceDelta cannot be negative.')
      .max(MAX_SAFE_PRICE_PAISE, 'sizeOption.priceDelta exceeds safe limit.'),
    recipeMultiplier: z
      .number({ invalid_type_error: 'sizeOption.recipeMultiplier must be a number.' })
      .finite()
      .min(1, 'sizeOption.recipeMultiplier must be at least 1.')
      .max(5, 'sizeOption.recipeMultiplier cannot exceed 5.'),
  })
  .strict();

const visualMetaBodySchema = z
  .object({
    sprite: z.string().trim().min(1).max(40).optional(),
    crustTone: z.string().trim().regex(HEX_COLOR_REGEX, 'crustTone must be a 6-digit hex color.').optional(),
    rimShade: z.string().trim().regex(HEX_COLOR_REGEX, 'rimShade must be a 6-digit hex color.').optional(),
    sauceTint: z.string().trim().regex(HEX_COLOR_REGEX, 'sauceTint must be a 6-digit hex color.').optional(),
    sauceDeep: z.string().trim().regex(HEX_COLOR_REGEX, 'sauceDeep must be a 6-digit hex color.').optional(),
    cheeseTint: z.string().trim().regex(HEX_COLOR_REGEX, 'cheeseTint must be a 6-digit hex color.').optional(),
    cheeseBlister: z.string().trim().regex(HEX_COLOR_REGEX, 'cheeseBlister must be a 6-digit hex color.').optional(),
    note: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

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

const idParamSchema = z
  .object({
    id: strictObjectId('id'),
  })
  .strict();

// --- Admin Pizza Schemas ---

const adminListPizzasQuerySchema = z
  .object({
    category: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => Pizza.CATEGORIES.includes(v), {
        message: `category must be one of: ${Pizza.CATEGORIES.join(', ')}.`,
      })
      .optional(),
    itemKind: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => Pizza.ITEM_KINDS.includes(v), {
        message: `itemKind must be one of: ${Pizza.ITEM_KINDS.join(', ')}.`,
      })
      .optional(),
    isActive: strictBooleanQuery.optional(),
    featured: strictBooleanQuery.optional(),
    heatLevel: z
      .string()
      .trim()
      .refine((v) => Pizza.HEAT_LEVELS.includes(v), {
        message: `heatLevel must be one of: ${Pizza.HEAT_LEVELS.join(', ')}.`,
      })
      .optional(),
    search: z
      .string()
      .trim()
      .max(80, 'search cannot exceed 80 characters.')
      .transform((v) => (v.length === 0 ? undefined : v))
      .optional(),
    sort: z
      .string()
      .trim()
      .refine((v) => ADMIN_PIZZA_SORT_OPTIONS.includes(v), {
        message: `sort must be one of: ${ADMIN_PIZZA_SORT_OPTIONS.join(', ')}.`,
      })
      .optional(),
    page: boundedPageInt({ min: 1, max: 500, label: 'page' }).optional(),
    limit: boundedPageInt({ min: 1, max: 100, label: 'limit' }).optional(),
  })
  .strict();

const createAdminPizzaBodySchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .min(2)
      .max(120)
      .regex(SLUG_REGEX, 'slug must be lowercase kebab-case.')
      .optional(),
    description: z.string().trim().min(5).max(500),
    image: safeImageKeySchema,
    itemKind: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => Pizza.ITEM_KINDS.includes(v), {
        message: `itemKind must be one of: ${Pizza.ITEM_KINDS.join(', ')}.`,
      })
      .default('pizza'),
    category: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => Pizza.CATEGORIES.includes(v), {
        message: `category must be one of: ${Pizza.CATEGORIES.join(', ')}.`,
      }),
    tags: z
      .array(z.string().trim().toLowerCase().min(2).max(32))
      .max(10, 'Cannot specify more than 10 tags.')
      .default([]),
    heatLevel: z
      .string()
      .trim()
      .refine((v) => Pizza.HEAT_LEVELS.includes(v), {
        message: `heatLevel must be one of: ${Pizza.HEAT_LEVELS.join(', ')}.`,
      })
      .default('None'),
    featured: z.boolean().default(false),
    basePrice: z
      .number({ invalid_type_error: 'basePrice must be a non-negative integer in INR paise.' })
      .int('basePrice must be an integer.')
      .min(0, 'basePrice cannot be negative.')
      .max(MAX_SAFE_PRICE_PAISE, 'basePrice exceeds safe limit.'),
    recipe: z.array(recipeItemBodySchema).max(30).default([]),
    sizeOptions: z.array(sizeOptionBodySchema).max(3).optional(),
    isActive: z.boolean().default(true),
  })
  .strict();

const updateAdminPizzaBodySchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().min(5).max(500).optional(),
    image: safeImageKeySchema.optional(),
    itemKind: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => Pizza.ITEM_KINDS.includes(v), {
        message: `itemKind must be one of: ${Pizza.ITEM_KINDS.join(', ')}.`,
      })
      .optional(),
    category: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => Pizza.CATEGORIES.includes(v), {
        message: `category must be one of: ${Pizza.CATEGORIES.join(', ')}.`,
      })
      .optional(),
    tags: z
      .array(z.string().trim().toLowerCase().min(2).max(32))
      .max(10, 'Cannot specify more than 10 tags.')
      .optional(),
    heatLevel: z
      .string()
      .trim()
      .refine((v) => Pizza.HEAT_LEVELS.includes(v), {
        message: `heatLevel must be one of: ${Pizza.HEAT_LEVELS.join(', ')}.`,
      })
      .optional(),
    featured: z.boolean().optional(),
    basePrice: z
      .number({ invalid_type_error: 'basePrice must be a non-negative integer in INR paise.' })
      .int('basePrice must be an integer.')
      .min(0, 'basePrice cannot be negative.')
      .max(MAX_SAFE_PRICE_PAISE, 'basePrice exceeds safe limit.')
      .optional(),
    recipe: z.array(recipeItemBodySchema).max(30).optional(),
    sizeOptions: z.array(sizeOptionBodySchema).max(3).optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one editable field must be provided for update.',
  });

// --- Admin Ingredient Schemas ---

const adminListIngredientsQuerySchema = z
  .object({
    category: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => Ingredient.CATEGORIES.includes(v), {
        message: `category must be one of: ${Ingredient.CATEGORIES.join(', ')}.`,
      })
      .optional(),
    isActive: strictBooleanQuery.optional(),
    stockAlertState: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => Ingredient.STOCK_ALERT_STATES.includes(v), {
        message: `stockAlertState must be one of: ${Ingredient.STOCK_ALERT_STATES.join(', ')}.`,
      })
      .optional(),
    search: z
      .string()
      .trim()
      .max(80, 'search cannot exceed 80 characters.')
      .transform((v) => (v.length === 0 ? undefined : v))
      .optional(),
    sort: z
      .string()
      .trim()
      .refine((v) => ADMIN_INGREDIENT_SORT_OPTIONS.includes(v), {
        message: `sort must be one of: ${ADMIN_INGREDIENT_SORT_OPTIONS.join(', ')}.`,
      })
      .optional(),
    page: boundedPageInt({ min: 1, max: 500, label: 'page' }).optional(),
    limit: boundedPageInt({ min: 1, max: 100, label: 'limit' }).optional(),
  })
  .strict();

const createAdminIngredientBodySchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .min(2)
      .max(100)
      .regex(SLUG_REGEX, 'slug must be lowercase kebab-case.')
      .optional(),
    category: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => Ingredient.CATEGORIES.includes(v), {
        message: `category must be one of: ${Ingredient.CATEGORIES.join(', ')}.`,
      }),
    priceAdjustment: z
      .number({ invalid_type_error: 'priceAdjustment must be a non-negative integer.' })
      .int('priceAdjustment must be an integer.')
      .min(0, 'priceAdjustment cannot be negative.')
      .max(MAX_SAFE_PRICE_PAISE, 'priceAdjustment exceeds safe limit.')
      .default(0),
    lowStockThreshold: z
      .number({ invalid_type_error: 'lowStockThreshold must be a non-negative integer.' })
      .int('lowStockThreshold must be an integer.')
      .min(0, 'lowStockThreshold cannot be negative.')
      .max(MAX_SINGLE_STOCK_OP_QTY, 'lowStockThreshold exceeds safe limit.')
      .default(20),
    visualMeta: visualMetaBodySchema.optional(),
    isActive: z.boolean().default(true),
    initialStock: z
      .number({ invalid_type_error: 'initialStock must be a non-negative integer.' })
      .int('initialStock must be an integer.')
      .min(0, 'initialStock cannot be negative.')
      .max(MAX_SINGLE_STOCK_OP_QTY, `initialStock cannot exceed ${MAX_SINGLE_STOCK_OP_QTY}.`)
      .default(0),
    idempotencyKey: idempotencyKeySchema.optional(),
    reason: z.string().trim().min(3).max(300).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.initialStock > 0 && !data.idempotencyKey) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['idempotencyKey'],
        message: 'idempotencyKey is required when creating an ingredient with initialStock > 0.',
      });
    }
  });

const updateAdminIngredientBodySchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    priceAdjustment: z
      .number({ invalid_type_error: 'priceAdjustment must be a non-negative integer.' })
      .int('priceAdjustment must be an integer.')
      .min(0, 'priceAdjustment cannot be negative.')
      .max(MAX_SAFE_PRICE_PAISE, 'priceAdjustment exceeds safe limit.')
      .optional(),
    lowStockThreshold: z
      .number({ invalid_type_error: 'lowStockThreshold must be a non-negative integer.' })
      .int('lowStockThreshold must be an integer.')
      .min(0, 'lowStockThreshold cannot be negative.')
      .max(MAX_SINGLE_STOCK_OP_QTY, 'lowStockThreshold exceeds safe limit.')
      .optional(),
    visualMeta: visualMetaBodySchema.nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one editable ingredient field must be provided.',
  });

// --- Inventory Restock, Adjust & Ledger Schemas ---

const restockInventoryBodySchema = z
  .object({
    quantity: z
      .number({ invalid_type_error: 'quantity must be a positive integer.' })
      .int('quantity must be an integer.')
      .min(1, 'quantity must be at least 1.')
      .max(MAX_SINGLE_STOCK_OP_QTY, `quantity cannot exceed ${MAX_SINGLE_STOCK_OP_QTY}.`),
    reason: z.string().trim().min(3, 'reason must be at least 3 characters.').max(300),
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();

const adjustInventoryBodySchema = z
  .object({
    direction: z
      .string({ required_error: 'direction is required.' })
      .trim()
      .toLowerCase()
      .refine((v) => StockMovement.ADJUSTMENT_DIRECTIONS.includes(v), {
        message: 'direction must be either "increase" or "decrease".',
      }),
    quantity: z
      .number({ invalid_type_error: 'quantity must be a positive integer.' })
      .int('quantity must be an integer.')
      .min(1, 'quantity must be at least 1.')
      .max(MAX_SINGLE_STOCK_OP_QTY, `quantity cannot exceed ${MAX_SINGLE_STOCK_OP_QTY}.`),
    reason: z.string().trim().min(3, 'reason must be at least 3 characters.').max(300),
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();

const isoDateQuerySchema = z
  .string({ invalid_type_error: 'Date filter must be a valid ISO-8601 date string.' })
  .trim()
  .refine((val) => !Number.isNaN(Date.parse(val)), {
    message: 'Invalid ISO-8601 date string.',
  })
  .transform((val) => new Date(val));

const listStockMovementsQuerySchema = z
  .object({
    ingredientId: strictObjectId('ingredientId').optional(),
    movementType: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => StockMovement.MOVEMENT_TYPES.includes(v), {
        message: `movementType must be one of: ${StockMovement.MOVEMENT_TYPES.join(', ')}.`,
      })
      .optional(),
    adjustmentDirection: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => StockMovement.ADJUSTMENT_DIRECTIONS.includes(v), {
        message: `adjustmentDirection must be one of: ${StockMovement.ADJUSTMENT_DIRECTIONS.join(', ')}.`,
      })
      .optional(),
    startDate: isoDateQuerySchema.optional(),
    endDate: isoDateQuerySchema.optional(),
    page: boundedPageInt({ min: 1, max: 500, label: 'page' }).optional(),
    limit: boundedPageInt({ min: 1, max: 100, label: 'limit' }).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.startDate && data.endDate && data.startDate > data.endDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endDate'],
        message: 'endDate must be greater than or equal to startDate.',
      });
    }
    if (
      data.adjustmentDirection &&
      data.movementType &&
      data.movementType !== 'adjustment'
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['adjustmentDirection'],
        message: 'adjustmentDirection filter is only valid when movementType is "adjustment".',
      });
    }
  });

module.exports = {
  MAX_SAFE_PRICE_PAISE,
  MAX_SINGLE_STOCK_OP_QTY,
  MAX_SAFE_STOCK_LEVEL,
  ADMIN_PIZZA_SORT_OPTIONS,
  ADMIN_INGREDIENT_SORT_OPTIONS,
  idParamSchema,
  adminListPizzasQuerySchema,
  createAdminPizzaBodySchema,
  updateAdminPizzaBodySchema,
  adminListIngredientsQuerySchema,
  createAdminIngredientBodySchema,
  updateAdminIngredientBodySchema,
  restockInventoryBodySchema,
  adjustInventoryBodySchema,
  listStockMovementsQuerySchema,
};
