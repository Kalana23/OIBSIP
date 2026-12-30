const { z } = require('zod');
const Pizza = require('../models/Pizza');

const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;
const POSITIVE_INT_STRING_REGEX = /^[1-9]\d*$/;

const CATALOG_SORT_OPTIONS = Object.freeze(['featured', 'price_asc', 'price_desc', 'name']);

const MAX_SEARCH_LENGTH = 80;
const DEFAULT_PAGE = 1;
const MAX_PAGE = 100;
const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 50;

const strictBooleanQuery = z
  .string({ invalid_type_error: 'Boolean query parameter must be "true" or "false".' })
  .refine((val) => val === 'true' || val === 'false', {
    message: 'Value must be strictly "true" or "false".',
  })
  .transform((val) => val === 'true');

const positiveBoundedInt = ({ min, max, label }) =>
  z
    .string({ invalid_type_error: `${label} must be a positive integer.` })
    .regex(POSITIVE_INT_STRING_REGEX, `${label} must be a positive integer.`)
    .transform((val) => Number(val))
    .refine((num) => Number.isInteger(num) && num >= min && num <= max, {
      message: `${label} must be an integer between ${min} and ${max}.`,
    });

const listPizzasQuerySchema = z
  .object({
    category: z
      .string({ invalid_type_error: 'Category must be a single string value.' })
      .trim()
      .toLowerCase()
      .refine((val) => Pizza.CATEGORIES.includes(val), {
        message: `Category must be one of: ${Pizza.CATEGORIES.join(', ')}.`,
      })
      .optional(),
    search: z
      .string({ invalid_type_error: 'Search must be a single string value.' })
      .trim()
      .max(MAX_SEARCH_LENGTH, `Search query cannot exceed ${MAX_SEARCH_LENGTH} characters.`)
      .transform((val) => (val.length === 0 ? undefined : val))
      .optional(),
    featured: strictBooleanQuery.optional(),
    heatLevel: z
      .string({ invalid_type_error: 'Heat level must be a single string value.' })
      .trim()
      .refine((val) => Pizza.HEAT_LEVELS.includes(val), {
        message: `Heat level must be one of: ${Pizza.HEAT_LEVELS.join(', ')}.`,
      })
      .optional(),
    sort: z
      .string({ invalid_type_error: 'Sort must be a single string value.' })
      .trim()
      .refine((val) => CATALOG_SORT_OPTIONS.includes(val), {
        message: `Sort must be one of: ${CATALOG_SORT_OPTIONS.join(', ')}.`,
      })
      .optional(),
    includeUnavailable: strictBooleanQuery.optional(),
    page: positiveBoundedInt({ min: 1, max: MAX_PAGE, label: 'page' }).optional(),
    limit: positiveBoundedInt({ min: 1, max: MAX_LIMIT, label: 'limit' }).optional(),
  })
  .strict();

const pizzaIdParamsSchema = z
  .object({
    id: z
      .string({ invalid_type_error: 'Product id must be a string.' })
      .regex(OBJECT_ID_REGEX, 'Product id must be a valid 24-character hex identifier.'),
  })
  .strict();

const emptyQuerySchema = z.object({}).strict();

module.exports = {
  CATALOG_SORT_OPTIONS,
  MAX_SEARCH_LENGTH,
  DEFAULT_PAGE,
  MAX_PAGE,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  listPizzasQuerySchema,
  pizzaIdParamsSchema,
  emptyQuerySchema,
};
