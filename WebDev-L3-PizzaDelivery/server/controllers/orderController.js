const AppError = require('../utils/appError');
const { serializeOrder } = require('../utils/commerceSerializers');

function createOrderController({
  orderService,
  paymentService,
  customerOrderQueryService,
}) {
  async function checkout(req, res, next) {
    try {
      // Fail closed BEFORE any order creation or inventory reservation
      paymentService.assertPaymentsActive();

      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        throw new AppError(400, 'Request body must be a JSON object.', {
          code: 'INVALID_BODY',
        });
      }

      const headerIdempotencyKey = req.get('idempotency-key');
      const orderResult = await orderService.createPendingOrderWithReservation({
        customerId: req.user.id,
        input: req.body,
        headerIdempotencyKey,
      });

      const order = orderResult.order;
      const reservationSummary = {
        expiresAt: order.paymentExpiresAt || null,
        status: orderResult.reservation ? orderResult.reservation.status : null,
      };

      // If replaying an already paid or cancelled idempotent order, return safely without re-initiating payment
      if (orderResult.idempotentReplay && order.paymentStatus === 'paid') {
        return res.status(200).json({
          success: true,
          idempotentReplay: true,
          order: serializeOrder(order),
          paymentInit: null,
          reservation: reservationSummary,
        });
      }

      let gatewayResult;
      try {
        gatewayResult = await paymentService.createGatewayOrderForOrder({
          orderId: order._id,
          customerId: req.user.id,
        });
      } catch (gwErr) {
        const recoverableCodes = new Set([
          'PROVIDER_TIMEOUT',
          'PROVIDER_NETWORK_ERROR',
          'PAYMENT_PERSISTENCE_RECONCILIATION_REQUIRED',
          'PAYMENT_ATTEMPT_RECONCILIATION_REQUIRED',
          'PAYMENT_ATTEMPT_IN_PROGRESS',
        ]);
        if (gwErr && recoverableCodes.has(gwErr.code)) {
          const statusCode =
            gwErr.code === 'PAYMENT_ATTEMPT_IN_PROGRESS' ||
            gwErr.code === 'PAYMENT_ATTEMPT_RECONCILIATION_REQUIRED'
              ? 409
              : gwErr.statusCode || 503;
          return res.status(statusCode).json({
            success: false,
            code: gwErr.code,
            message: gwErr.message,
            recoverable: true,
            reconciliationRequired: true,
            idempotentReplay: Boolean(orderResult.idempotentReplay),
            order: serializeOrder(order),
            reservation: reservationSummary,
          });
        }
        throw gwErr;
      }

      const isReplay = Boolean(orderResult.idempotentReplay);
      const httpStatus = isReplay ? 200 : 201;

      return res.status(httpStatus).json({
        success: true,
        idempotentReplay: isReplay,
        order: serializeOrder(order),
        paymentInit: {
          gateway: gatewayResult.checkout.provider,
          provider: gatewayResult.checkout.provider,
          keyId: gatewayResult.checkout.keyId,
          gatewayOrderId: gatewayResult.checkout.gatewayOrderId,
          amount: gatewayResult.checkout.amount,
          currency: gatewayResult.checkout.currency,
        },
        reservation: reservationSummary,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function listOrders(req, res, next) {
    try {
      const { scope, page, limit } = req.validatedQuery;
      const result = await customerOrderQueryService.listCustomerOrders({
        customerId: req.user.id,
        scope,
        page,
        limit,
      });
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
      const result = await customerOrderQueryService.getCustomerOrderDetail({
        orderId: req.validatedParams.id,
        requesterId: req.user.id,
        requesterRole: req.user.role,
      });
      return res.status(200).json({
        success: true,
        order: result.order,
        paymentSummary: result.paymentSummary,
        reservationSummary: result.reservationSummary,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function trackOrder(req, res, next) {
    try {
      const tracking = await customerOrderQueryService.trackOrderByNumber({
        orderNumber: req.validatedParams.orderNumber,
        requesterId: req.user.id,
        requesterRole: req.user.role,
      });
      return res.status(200).json({
        success: true,
        ...tracking,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function cancelOrder(req, res, next) {
    try {
      const result = await paymentService.cancelUnpaidOrderSafely({
        orderId: req.validatedParams.id,
        customerId: req.user.id,
        reason: req.validatedBody.reason,
      });
      return res.status(200).json({
        success: true,
        idempotentReplay: Boolean(result.idempotentReplay),
        reservationReleased: Boolean(result.reservationReleased),
        order: serializeOrder(result.order),
      });
    } catch (err) {
      return next(err);
    }
  }

  return {
    checkout,
    listOrders,
    getOrderDetail,
    trackOrder,
    cancelOrder,
  };
}

module.exports = {
  createOrderController,
};
