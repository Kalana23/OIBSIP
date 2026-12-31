const express = require('express');
const { setNoStoreHeaders } = require('../middleware/csrfProtection');
const { validateBody, validateQuery, validateParams } = require('../middleware/validateRequest');
const { emptyQuerySchema } = require('../validators/catalogValidators');
const {
  idParamSchema,
  adminListOrdersQuerySchema,
  adminUpdateOrderStatusBodySchema,
  adminListPaymentsQuerySchema,
  adminRefundPaymentBodySchema,
  adminListReservationsQuerySchema,
  adminSweepReservationsBodySchema,
} = require('../validators/commerceValidators');

function createAdminCommerceRouter({
  adminCommerceController,
  authMiddleware,
  csrfProtection,
  commerceGuards,
  rateLimiters,
}) {
  const router = express.Router();

  router.use(setNoStoreHeaders);
  router.use(authMiddleware.authenticate);
  router.use(authMiddleware.authorizeRoles('admin'));

  const readLimiter =
    rateLimiters && rateLimiters.adminReadLimiter ? [rateLimiters.adminReadLimiter] : [];
  const writeLimiter =
    rateLimiters && rateLimiters.adminWriteLimiter ? [rateLimiters.adminWriteLimiter] : [];

  // 1. GET /api/admin/commerce/overview
  router.get(
    '/commerce/overview',
    ...readLimiter,
    validateQuery(emptyQuerySchema),
    adminCommerceController.getOverview
  );

  // 2. GET /api/admin/orders
  router.get(
    '/orders',
    ...readLimiter,
    validateQuery(adminListOrdersQuerySchema),
    adminCommerceController.listOrders
  );

  // 3. GET /api/admin/orders/:id
  router.get(
    '/orders/:id',
    ...readLimiter,
    validateParams(idParamSchema),
    validateQuery(emptyQuerySchema),
    adminCommerceController.getOrderDetail
  );

  // 4. PATCH /api/admin/orders/:id/status
  router.patch(
    '/orders/:id/status',
    ...writeLimiter,
    csrfProtection,
    commerceGuards.requireCommerceWritesEnabled,
    validateParams(idParamSchema),
    validateQuery(emptyQuerySchema),
    validateBody(adminUpdateOrderStatusBodySchema),
    adminCommerceController.updateOrderStatus
  );

  // 5. GET /api/admin/payments
  router.get(
    '/payments',
    ...readLimiter,
    validateQuery(adminListPaymentsQuerySchema),
    adminCommerceController.listPayments
  );

  // 6. POST /api/admin/payments/:id/refund
  router.post(
    '/payments/:id/refund',
    ...writeLimiter,
    csrfProtection,
    commerceGuards.requirePaymentsEnabled,
    commerceGuards.requireCommerceWritesEnabled,
    validateParams(idParamSchema),
    validateQuery(emptyQuerySchema),
    validateBody(adminRefundPaymentBodySchema),
    adminCommerceController.refundPayment
  );

  // 7. GET /api/admin/reservations
  router.get(
    '/reservations',
    ...readLimiter,
    validateQuery(adminListReservationsQuerySchema),
    adminCommerceController.listReservations
  );

  // 8. POST /api/admin/reservations/sweep-expired
  router.post(
    '/reservations/sweep-expired',
    ...writeLimiter,
    csrfProtection,
    commerceGuards.requireManualSweepEnabled,
    validateQuery(emptyQuerySchema),
    validateBody(adminSweepReservationsBodySchema),
    adminCommerceController.sweepExpiredReservations
  );

  return router;
}

module.exports = {
  createAdminCommerceRouter,
};
