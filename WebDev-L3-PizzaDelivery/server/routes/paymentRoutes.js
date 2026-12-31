const express = require('express');
const { setNoStoreHeaders } = require('../middleware/csrfProtection');
const { validateBody, validateQuery } = require('../middleware/validateRequest');
const { emptyQuerySchema } = require('../validators/catalogValidators');
const {
  verifyPaymentBodySchema,
  failPaymentBodySchema,
} = require('../validators/commerceValidators');

function createPaymentRouter({
  paymentController,
  authMiddleware,
  csrfProtection,
  commerceGuards,
  rateLimiters,
}) {
  const router = express.Router();

  router.use(setNoStoreHeaders);
  router.use(authMiddleware.authenticate);
  router.use(authMiddleware.authorizeRoles('customer', 'admin'));

  const verifyLimiter =
    rateLimiters && rateLimiters.paymentVerifyLimiter ? [rateLimiters.paymentVerifyLimiter] : [];

  // 1. POST /api/payments/verify
  router.post(
    '/verify',
    ...verifyLimiter,
    csrfProtection,
    commerceGuards.requirePaymentsEnabled,
    commerceGuards.requireCommerceWritesEnabled,
    validateQuery(emptyQuerySchema),
    validateBody(verifyPaymentBodySchema),
    paymentController.verifyPayment
  );

  // 2. POST /api/payments/fail
  router.post(
    '/fail',
    ...verifyLimiter,
    csrfProtection,
    commerceGuards.requirePaymentsEnabled,
    commerceGuards.requireCommerceWritesEnabled,
    validateQuery(emptyQuerySchema),
    validateBody(failPaymentBodySchema),
    paymentController.reportPaymentFailure
  );

  return router;
}

module.exports = {
  createPaymentRouter,
};
