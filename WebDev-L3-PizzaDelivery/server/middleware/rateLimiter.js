const { rateLimit } = require('express-rate-limit');

function createJsonRateLimiter({ windowMs, max, message }) {
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler(_req, res) {
      res.status(429).json({
        success: false,
        code: 'RATE_LIMITED',
        message,
      });
    },
  });
}

function createAuthRateLimiters(overrides = {}) {
  const registerWindowMs = overrides.registerWindowMs || 15 * 60 * 1000;
  const registerMax = overrides.registerMax || 5;
  const loginWindowMs = overrides.loginWindowMs || 15 * 60 * 1000;
  const loginMax = overrides.loginMax || 10;
  const verifyWindowMs = overrides.verifyWindowMs || 15 * 60 * 1000;
  const verifyMax = overrides.verifyMax || 10;
  const resendWindowMs = overrides.resendWindowMs || 15 * 60 * 1000;
  const resendMax = overrides.resendMax || 5;
  const forgotPasswordWindowMs = overrides.forgotPasswordWindowMs || 15 * 60 * 1000;
  const forgotPasswordMax = overrides.forgotPasswordMax || 5;
  const resetPasswordWindowMs = overrides.resetPasswordWindowMs || 15 * 60 * 1000;
  const resetPasswordMax = overrides.resetPasswordMax || 10;
  const refreshWindowMs = overrides.refreshWindowMs || 15 * 60 * 1000;
  const refreshMax = overrides.refreshMax || 30;
  const logoutWindowMs = overrides.logoutWindowMs || 15 * 60 * 1000;
  const logoutMax = overrides.logoutMax || 30;
  const catalogReadWindowMs = overrides.catalogReadWindowMs || 15 * 60 * 1000;
  const catalogReadMax = overrides.catalogReadMax || 180;
  const builderQuoteWindowMs = overrides.builderQuoteWindowMs || 60 * 1000;
  const builderQuoteMax = overrides.builderQuoteMax || 60;
  const adminReadWindowMs = overrides.adminReadWindowMs || 15 * 60 * 1000;
  const adminReadMax = overrides.adminReadMax || 180;
  const adminWriteWindowMs = overrides.adminWriteWindowMs || 15 * 60 * 1000;
  const adminWriteMax = overrides.adminWriteMax || 60;
  const paymentWebhookWindowMs = overrides.paymentWebhookWindowMs || 5 * 60 * 1000;
  const paymentWebhookMax = overrides.paymentWebhookMax || 200;
  const checkoutWriteWindowMs = overrides.checkoutWriteWindowMs || 15 * 60 * 1000;
  const checkoutWriteMax = overrides.checkoutWriteMax || 15;
  const paymentVerifyWindowMs = overrides.paymentVerifyWindowMs || 15 * 60 * 1000;
  const paymentVerifyMax = overrides.paymentVerifyMax || 20;
  const orderReadWindowMs = overrides.orderReadWindowMs || 15 * 60 * 1000;
  const orderReadMax = overrides.orderReadMax || 120;

  return {
    registerLimiter: createJsonRateLimiter({
      windowMs: registerWindowMs,
      max: registerMax,
      message: 'Too many registration attempts. Please try again later.',
    }),
    loginLimiter: createJsonRateLimiter({
      windowMs: loginWindowMs,
      max: loginMax,
      message: 'Too many login attempts. Please try again later.',
    }),
    verifyLimiter: createJsonRateLimiter({
      windowMs: verifyWindowMs,
      max: verifyMax,
      message: 'Too many email verification attempts. Please try again later.',
    }),
    resendLimiter: createJsonRateLimiter({
      windowMs: resendWindowMs,
      max: resendMax,
      message: 'Too many verification resend requests. Please try again later.',
    }),
    forgotPasswordLimiter: createJsonRateLimiter({
      windowMs: forgotPasswordWindowMs,
      max: forgotPasswordMax,
      message: 'Too many password reset requests. Please try again later.',
    }),
    resetPasswordLimiter: createJsonRateLimiter({
      windowMs: resetPasswordWindowMs,
      max: resetPasswordMax,
      message: 'Too many password reset attempts. Please try again later.',
    }),
    refreshLimiter: createJsonRateLimiter({
      windowMs: refreshWindowMs,
      max: refreshMax,
      message: 'Too many session refresh requests. Please try again later.',
    }),
    logoutLimiter: createJsonRateLimiter({
      windowMs: logoutWindowMs,
      max: logoutMax,
      message: 'Too many logout requests. Please try again later.',
    }),
    catalogReadLimiter: createJsonRateLimiter({
      windowMs: catalogReadWindowMs,
      max: catalogReadMax,
      message: 'Too many catalog requests. Please try again shortly.',
    }),
    builderQuoteLimiter: createJsonRateLimiter({
      windowMs: builderQuoteWindowMs,
      max: builderQuoteMax,
      message: 'Too many custom pizza quote requests. Please pause briefly and try again.',
    }),
    adminReadLimiter: createJsonRateLimiter({
      windowMs: adminReadWindowMs,
      max: adminReadMax,
      message: 'Too many admin read requests. Please try again shortly.',
    }),
    adminWriteLimiter: createJsonRateLimiter({
      windowMs: adminWriteWindowMs,
      max: adminWriteMax,
      message: 'Too many admin modification requests. Please try again shortly.',
    }),
    paymentWebhookLimiter: createJsonRateLimiter({
      windowMs: paymentWebhookWindowMs,
      max: paymentWebhookMax,
      message: 'Too many payment webhook requests. Please retry shortly.',
    }),
    checkoutWriteLimiter: createJsonRateLimiter({
      windowMs: checkoutWriteWindowMs,
      max: checkoutWriteMax,
      message: 'Too many checkout or order cancellation requests. Please try again later.',
    }),
    paymentVerifyLimiter: createJsonRateLimiter({
      windowMs: paymentVerifyWindowMs,
      max: paymentVerifyMax,
      message: 'Too many payment verification requests. Please pause briefly and try again.',
    }),
    orderReadLimiter: createJsonRateLimiter({
      windowMs: orderReadWindowMs,
      max: orderReadMax,
      message: 'Too many order lookup requests. Please try again shortly.',
    }),
  };
}

module.exports = {
  createAuthRateLimiters,
};
