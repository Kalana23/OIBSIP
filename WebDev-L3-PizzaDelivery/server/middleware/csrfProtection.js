const AppError = require('../utils/appError');

const CSRF_HEADER_NAME = 'x-csrf-protection';
const CSRF_HEADER_VALUE = '1';

function setNoStoreHeaders(_req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
}

function extractRefererOrigin(refererHeader) {
  if (typeof refererHeader !== 'string' || !refererHeader.trim()) {
    return null;
  }
  try {
    return new URL(refererHeader.trim()).origin;
  } catch {
    return 'INVALID';
  }
}

function createCsrfProtection(allowedOrigins) {
  const originSet = new Set(Array.isArray(allowedOrigins) ? allowedOrigins : []);

  return function protectCookieEndpoint(req, _res, next) {
    const rawOrigin = req.headers.origin;
    if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) {
      return next(
        new AppError(403, 'Trusted Origin header is required.', {
          code: 'CSRF_ORIGIN_REQUIRED',
        })
      );
    }

    const normalizedOrigin = rawOrigin.trim();
    if (normalizedOrigin.toLowerCase() === 'null' || !originSet.has(normalizedOrigin)) {
      return next(
        new AppError(403, 'Request origin is not permitted.', {
          code: 'CSRF_ORIGIN_REJECTED',
        })
      );
    }

    const refererOrigin = extractRefererOrigin(req.headers.referer);
    if (refererOrigin !== null && !originSet.has(refererOrigin)) {
      return next(
        new AppError(403, 'Request referer origin is not permitted.', {
          code: 'CSRF_ORIGIN_REJECTED',
        })
      );
    }

    const csrfHeader = req.headers[CSRF_HEADER_NAME];
    if (typeof csrfHeader !== 'string' || csrfHeader.trim() !== CSRF_HEADER_VALUE) {
      return next(
        new AppError(403, 'Missing or invalid CSRF protection header.', {
          code: 'CSRF_HEADER_REQUIRED',
        })
      );
    }

    return next();
  };
}

module.exports = {
  createCsrfProtection,
  setNoStoreHeaders,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
};
