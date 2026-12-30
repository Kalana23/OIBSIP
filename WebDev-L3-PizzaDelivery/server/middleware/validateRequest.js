const AppError = require('../utils/appError');

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function containsUnsafeMongoKeys(value, depth = 0) {
  if (depth > 10 || value === null || typeof value !== 'object') {
    return false;
  }

  if (Array.isArray(value)) {
    return value.some((item) => containsUnsafeMongoKeys(item, depth + 1));
  }

  for (const key of Object.keys(value)) {
    if (key.startsWith('$') || key.includes('.') || /\[\$/.test(key) || FORBIDDEN_KEYS.has(key)) {
      return true;
    }
    if (containsUnsafeMongoKeys(value[key], depth + 1)) {
      return true;
    }
  }

  return false;
}

function rejectNoSqlInjection(req, _res, next) {
  if (
    containsUnsafeMongoKeys(req.body) ||
    containsUnsafeMongoKeys(req.query) ||
    containsUnsafeMongoKeys(req.params)
  ) {
    return next(
      new AppError(400, 'Request contains prohibited query operator or unsafe key.', {
        code: 'UNSAFE_PAYLOAD',
      })
    );
  }
  return next();
}

function formatZodIssues(issues, fallbackField = 'body') {
  return issues.map((issue) => ({
    field: issue.path && issue.path.length > 0 ? issue.path.join('.') : fallbackField,
    message:
      issue.code === 'unrecognized_keys'
        ? `Unexpected field(s): ${(issue.keys || []).join(', ')}.`
        : issue.message,
  }));
}

function validateBody(schema) {
  return (req, _res, next) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return next(
        new AppError(400, 'Request body must be a JSON object.', {
          code: 'INVALID_BODY',
        })
      );
    }

    const result = schema.safeParse(req.body);
    if (!result.success) {
      return next(
        new AppError(400, 'Validation failed.', {
          code: 'VALIDATION_ERROR',
          details: formatZodIssues(result.error.issues, 'body'),
        })
      );
    }

    req.validatedBody = result.data;
    return next();
  };
}

function validateQuery(schema) {
  return (req, _res, next) => {
    const queryObj = req.query && typeof req.query === 'object' ? req.query : {};
    const result = schema.safeParse(queryObj);
    if (!result.success) {
      return next(
        new AppError(400, 'Invalid query parameters.', {
          code: 'VALIDATION_ERROR',
          details: formatZodIssues(result.error.issues, 'query'),
        })
      );
    }

    req.validatedQuery = result.data;
    return next();
  };
}

function validateParams(schema) {
  return (req, _res, next) => {
    const paramsObj = req.params && typeof req.params === 'object' ? req.params : {};
    const result = schema.safeParse(paramsObj);
    if (!result.success) {
      return next(
        new AppError(400, 'Invalid route parameters.', {
          code: 'VALIDATION_ERROR',
          details: formatZodIssues(result.error.issues, 'params'),
        })
      );
    }

    req.validatedParams = result.data;
    return next();
  };
}

module.exports = {
  rejectNoSqlInjection,
  validateBody,
  validateQuery,
  validateParams,
  containsUnsafeMongoKeys,
};
