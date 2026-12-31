const AppError = require('../utils/appError');
const { IDEMPOTENCY_KEY_REGEX } = require('../validators/commerceValidators');
const {
  serializeOrder,
  serializeAdminPayment,
} = require('../utils/commerceSerializers');

function createAdminCommerceController({
  adminCommerceService,
  orderService,
  paymentService,
  reservationService,
  reconciliationService,
}) {
  async function getOverview(_req, res, next) {
    try {
      const overview = await adminCommerceService.getCommerceOverview();
      return res.status(200).json({
        success: true,
        overview,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function listOrders(req, res, next) {
    try {
      const result = await adminCommerceService.listAdminOrders(req.validatedQuery);
      return res.status(200).json({
        success: true,
        items: result.items,
        pagination: result.pagination,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function getOrderDetail(req, res, next) {
    try {
      const detail = await adminCommerceService.getAdminOrderDetail(req.validatedParams.id);
      return res.status(200).json({
        success: true,
        order: detail.order,
        payments: detail.payments,
        reservation: detail.reservation,
        stockMovements: detail.stockMovements,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function updateOrderStatus(req, res, next) {
    try {
      const { fulfillmentStatus, note } = req.validatedBody;
      const updatedOrder = await orderService.transitionOrderFulfillmentStatus({
        orderId: req.validatedParams.id,
        nextFulfillmentStatus: fulfillmentStatus,
        actorId: req.user.id,
        note,
      });
      return res.status(200).json({
        success: true,
        order: serializeOrder(updatedOrder),
      });
    } catch (err) {
      return next(err);
    }
  }

  async function listPayments(req, res, next) {
    try {
      const result = await adminCommerceService.listAdminPayments(req.validatedQuery);
      return res.status(200).json({
        success: true,
        items: result.items,
        pagination: result.pagination,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function refundPayment(req, res, next) {
    try {
      const bodyKey = req.validatedBody.idempotencyKey;
      const headerKeyRaw = req.get('idempotency-key');
      const headerKey =
        typeof headerKeyRaw === 'string' && headerKeyRaw.trim() ? headerKeyRaw.trim() : null;

      if (bodyKey && headerKey && bodyKey !== headerKey) {
        throw new AppError(
          400,
          'Idempotency-Key header and body idempotencyKey must match when both are supplied.',
          { code: 'VALIDATION_ERROR' }
        );
      }

      const resolvedKey = bodyKey || headerKey;
      if (
        !resolvedKey ||
        resolvedKey.length < 8 ||
        resolvedKey.length > 128 ||
        !IDEMPOTENCY_KEY_REGEX.test(resolvedKey)
      ) {
        throw new AppError(
          400,
          'A valid idempotencyKey (8-128 chars, body or Idempotency-Key header) is required for refunds.',
          { code: 'VALIDATION_ERROR' }
        );
      }

      const result = await paymentService.createControlledRefund({
        paymentId: req.validatedParams.id,
        reason: req.validatedBody.reason,
        idempotencyKey: resolvedKey,
        actorId: req.user.id,
      });

      const orderNumberById = new Map(
        result.order ? [[String(result.order._id), result.order.orderNumber || null]] : []
      );

      return res.status(200).json({
        success: true,
        status: result.status,
        idempotentReplay: Boolean(result.idempotentReplay),
        payment: serializeAdminPayment(result.payment, orderNumberById),
        order: serializeOrder(result.order),
      });
    } catch (err) {
      return next(err);
    }
  }

  async function listReservations(req, res, next) {
    try {
      const result = await adminCommerceService.listAdminReservations(req.validatedQuery);
      return res.status(200).json({
        success: true,
        items: result.items,
        pagination: result.pagination,
        summary: result.summary,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function sweepExpiredReservations(req, res, next) {
    try {
      const { batchSize } = req.validatedBody;
      const summary = await reservationService.sweepExpiredUnpaidOrders({
        batchSize,
        paymentStateChecker: reconciliationService.buildSweeperPaymentStateChecker(),
      });
      return res.status(200).json({
        success: true,
        sweptCount: summary.sweptTrackedCount + summary.sweptUntrackedCount,
        sweptTrackedCount: summary.sweptTrackedCount,
        sweptUntrackedCount: summary.sweptUntrackedCount,
        deferredForReconciliationCount: summary.deferredForReconciliationCount,
        skippedCount: summary.skippedAlreadyHandledCount,
        failedCount: summary.failedCount,
        releasedOrderIds: summary.releasedOrderIds,
        deferredOrderIds: summary.deferredOrderIds,
        checkedAt: summary.checkedAt,
      });
    } catch (err) {
      return next(err);
    }
  }

  return {
    getOverview,
    listOrders,
    getOrderDetail,
    updateOrderStatus,
    listPayments,
    refundPayment,
    listReservations,
    sweepExpiredReservations,
  };
}

module.exports = {
  createAdminCommerceController,
};
