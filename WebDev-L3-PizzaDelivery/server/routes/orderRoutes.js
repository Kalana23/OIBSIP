const express = require('express');
const { setNoStoreHeaders } = require('../middleware/csrfProtection');
const { validateBody, validateQuery, validateParams } = require('../middleware/validateRequest');
const { emptyQuerySchema } = require('../validators/catalogValidators');
const {
  idParamSchema,
  orderNumberParamSchema,
  listCustomerOrdersQuerySchema,
  cancelOrderBodySchema,
} = require('../validators/commerceValidators');

function createOrderRouter({
  orderController,
  authMiddleware,
  csrfProtection,
  commerceGuards,
  rateLimiters,
}) {
  const router = express.Router();

  router.use(setNoStoreHeaders);
  router.use(authMiddleware.authenticate);
  router.use(authMiddleware.authorizeRoles('customer', 'admin'));

  const readLimiter = rateLimiters && rateLimiters.orderReadLimiter ? [rateLimiters.orderReadLimiter] : [];
  const writeLimiter =
    rateLimiters && rateLimiters.checkoutWriteLimiter ? [rateLimiters.checkoutWriteLimiter] : [];

  // 1. POST /api/orders/checkout
  router.post(
    '/checkout',
    ...writeLimiter,
    csrfProtection,
    commerceGuards.requirePaymentsEnabled,
    commerceGuards.requireCommerceWritesEnabled,
    validateQuery(emptyQuerySchema),
    orderController.checkout
  );

  // 2. GET /api/orders
  router.get(
    '/',
    ...readLimiter,
    validateQuery(listCustomerOrdersQuerySchema),
    orderController.listOrders
  );

  // 3. GET /api/orders/track/:orderNumber (MUST be mounted BEFORE /:id!)
  router.get(
    '/track/:orderNumber',
    ...readLimiter,
    validateParams(orderNumberParamSchema),
    validateQuery(emptyQuerySchema),
    orderController.trackOrder
  );

  // 4. GET /api/orders/:id
  router.get(
    '/:id',
    ...readLimiter,
    validateParams(idParamSchema),
    validateQuery(emptyQuerySchema),
    orderController.getOrderDetail
  );

  // 5. POST /api/orders/:id/cancel
  router.post(
    '/:id/cancel',
    ...writeLimiter,
    csrfProtection,
    commerceGuards.requireCommerceWritesEnabled,
    validateParams(idParamSchema),
    validateQuery(emptyQuerySchema),
    validateBody(cancelOrderBodySchema),
    orderController.cancelOrder
  );

  return router;
}

module.exports = {
  createOrderRouter,
};
