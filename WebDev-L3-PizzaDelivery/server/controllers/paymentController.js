const {
  serializeOrder,
  serializeCustomerPaymentSummary,
} = require('../utils/commerceSerializers');

function createPaymentController({ paymentService }) {
  async function verifyPayment(req, res, next) {
    try {
      const { orderId, gatewayOrderId, gatewayPaymentId, gatewaySignature } = req.validatedBody;
      const result = await paymentService.verifyCheckoutPayment({
        orderId,
        customerId: req.user.id,
        gatewayOrderId,
        gatewayPaymentId,
        gatewaySignature,
      });

      if (result.latePaymentFlagged) {
        return res.status(409).json({
          success: false,
          code: 'RESERVATION_EXPIRED_LATE_PAYMENT',
          message:
            'Payment was captured after reservation expiration and has been flagged for refund reconciliation.',
          verified: false,
          idempotentReplay: Boolean(result.idempotentReplay),
          latePaymentFlagged: true,
          reconciliationRequired: true,
          order: serializeOrder(result.order),
          payment: serializeCustomerPaymentSummary(result.payment),
        });
      }

      return res.status(200).json({
        success: true,
        verified: true,
        idempotentReplay: Boolean(result.idempotentReplay),
        order: serializeOrder(result.order),
        payment: serializeCustomerPaymentSummary(result.payment),
      });
    } catch (err) {
      return next(err);
    }
  }

  async function reportPaymentFailure(req, res, next) {
    try {
      const { orderId, gatewayOrderId, reason } = req.validatedBody;
      const result = await paymentService.handleClientPaymentFailure({
        orderId,
        customerId: req.user.id,
        gatewayOrderId,
        reason,
      });

      return res.status(200).json({
        success: true,
        outcome: result.outcome,
        reservationReleased: Boolean(result.reservationReleased),
        reconciliationRequired: Boolean(result.reconciliationRequired),
        idempotentReplay: Boolean(result.idempotentReplay),
        order: serializeOrder(result.order),
        payment: serializeCustomerPaymentSummary(result.payment),
      });
    } catch (err) {
      return next(err);
    }
  }

  return {
    verifyPayment,
    reportPaymentFailure,
  };
}

module.exports = {
  createPaymentController,
};
