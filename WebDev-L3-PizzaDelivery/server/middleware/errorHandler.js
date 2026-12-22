const AppError = require('../utils/appError');
const { redactSensitiveText } = require('../utils/sanitize');

function notFoundHandler(req, res) {
  res.status(404).json({
    success: false,
    code: 'NOT_FOUND',
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

function errorHandler(err, _req, res, _next) {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_JSON',
      message: 'Invalid JSON payload.',
    });
  }

  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return res.status(413).json({
      success: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request payload exceeds the allowed size limit.',
    });
  }

  if (err instanceof AppError) {
    const payload = {
      success: false,
      code: err.code,
      message: err.message,
    };
    if (err.details) {
      payload.errors = err.details;
    }
    return res.status(err.statusCode).json(payload);
  }

  if (err && err.name === 'ValidationError' && err.errors) {
    const details = Object.entries(err.errors).map(([field, fieldErr]) => ({
      field,
      message: fieldErr.message,
    }));
    return res.status(400).json({
      success: false,
      code: 'VALIDATION_ERROR',
      message: 'Validation failed.',
      errors: details,
    });
  }

  console.error('[ERROR]', redactSensitiveText(err && err.message ? err.message : 'Unexpected error'));

  return res.status(500).json({
    success: false,
    code: 'INTERNAL_SERVER_ERROR',
    message: 'Internal server error.',
  });
}

module.exports = {
  notFoundHandler,
  errorHandler,
};
