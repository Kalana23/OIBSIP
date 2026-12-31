const AppError = require('../utils/appError');
const { loadPaymentConfig } = require('../config/payment');
const { PENDING_ATTEMPT_PREFIX } = require('./paymentService');

function createPaymentReconciliationService({
  OrderModel,
  PaymentModel,
  paymentService,
  reservationService,
  paymentConfig = loadPaymentConfig(),
}) {
  /**
   * Reconciles an ambiguous gateway-order creation attempt (e.g., provider timeout or
   * local persistence failure after provider order creation) by querying provider orders by receipt.
   * Never creates a blind duplicate gateway order.
   */
  async function reconcileAmbiguousGatewayOrder({ orderId, now = new Date() }) {
    paymentService.assertPaymentsActive();

    const order = await OrderModel.findById(orderId).lean();
    if (!order) {
      throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
    }

    const attempt = await PaymentModel.findOne({ order: order._id }).sort({ createdAt: -1 });
    if (!attempt) {
      throw new AppError(404, 'No payment attempt found to reconcile for this order.', {
        code: 'PAYMENT_NOT_FOUND',
      });
    }

    const gatewayAdapter = paymentService.getGatewayAdapter();
    const receipt = order.orderNumber || String(order._id);

    if (String(attempt.gatewayOrderId).startsWith(PENDING_ATTEMPT_PREFIX)) {
      const providerOrders = await gatewayAdapter.findGatewayOrdersByReceipt(receipt);
      const matching = providerOrders.find(
        (po) => po.amount === order.totalAmount && po.currency === order.currency
      );

      if (!matching) {
        // Provider never created the order; safe to mark this stale attempt failed
        attempt.verificationStatus = 'failed';
        attempt.failedAt = now;
        attempt.reconciliationStatus = 'resolved';
        attempt.failureCode = attempt.failureCode || 'ATTEMPT_NOT_CREATED_AT_PROVIDER';
        attempt.failureReason = 'Reconciliation confirmed no gateway order was created for this receipt.';
        await attempt.save();

        if (order.reconciliationStatus === 'payment_state_uncertain') {
          await OrderModel.updateOne(
            { _id: order._id },
            { $set: { reconciliationStatus: 'resolved' } }
          );
        }

        return {
          status: 'NO_PROVIDER_ORDER_MARKED_FAILED',
          payment: attempt.toObject(),
        };
      }

      // Recover real gatewayOrderId onto local attempt
      attempt.gatewayOrderId = matching.gatewayOrderId;
      attempt.verificationStatus = 'created';
      await attempt.save();
    }

    return reconcilePaymentAttempt({ orderId: order._id, now });
  }

  /**
   * Authoritatively reconciles an order's latest payment attempt against the provider:
   * - captured -> finalizeCapturedPaymentAtomic (recovers missed callback/webhook or flags late payment)
   * - failed -> recordDefinitivePaymentFailureAtomic (releases reservation)
   * - authorized -> preserves payment_state_uncertain (does NOT consume or cancel!)
   * - unpaid -> releases if past paymentExpiresAt; otherwise keeps active
   */
  async function reconcilePaymentAttempt({ orderId, now = new Date() }) {
    paymentService.assertPaymentsActive();

    const order = await OrderModel.findById(orderId).lean();
    if (!order) {
      throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
    }

    const payment = await PaymentModel.findOne({ order: order._id }).sort({ createdAt: -1 }).lean();
    if (!payment) {
      throw new AppError(404, 'No payment record found for this order.', {
        code: 'PAYMENT_NOT_FOUND',
      });
    }

    if (String(payment.gatewayOrderId).startsWith(PENDING_ATTEMPT_PREFIX)) {
      return reconcileAmbiguousGatewayOrder({ orderId: order._id, now });
    }

    const gatewayAdapter = paymentService.getGatewayAdapter();
    const authoritative = await gatewayAdapter.checkAuthoritativePaymentStatus({
      gatewayOrderId: payment.gatewayOrderId,
    });

    if (authoritative.status === 'captured' && authoritative.payment) {
      const result = await paymentService.finalizeCapturedPaymentAtomic({
        orderId: order._id,
        paymentId: payment._id,
        gatewayOrderId: payment.gatewayOrderId,
        providerPayment: authoritative.payment,
        signatureVerified: false,
        eventId: null,
        source: 'reconciliation',
        actorId: null,
        now,
      });
      return {
        status: result.status,
        reconciled: true,
        result,
      };
    }

    if (authoritative.status === 'failed') {
      const result = await paymentService.recordDefinitivePaymentFailureAtomic({
        gatewayOrderId: payment.gatewayOrderId,
        gatewayPaymentId: (authoritative.payment && authoritative.payment.gatewayPaymentId) || null,
        failureCode: (authoritative.payment && authoritative.payment.errorCode) || 'PAYMENT_FAILED',
        failureReason:
          (authoritative.payment && authoritative.payment.errorDescription) ||
          'Reconciliation confirmed definitive provider failure.',
        eventId: null,
        now,
      });
      return {
        status: result.status,
        reconciled: true,
        result,
      };
    }

    if (authoritative.status === 'authorized') {
      await PaymentModel.updateOne(
        { _id: payment._id },
        { $set: { reconciliationStatus: 'payment_state_uncertain' } }
      );
      await OrderModel.updateOne(
        { _id: order._id },
        { $set: { reconciliationStatus: 'payment_state_uncertain' } }
      );
      return {
        status: 'AUTHORIZED_UNCERTAIN_DEFERRED',
        reconciled: false,
      };
    }

    // Unpaid at provider: if payment window has expired, safely release stock
    if (
      order.paymentStatus === 'pending' &&
      order.fulfillmentStatus === 'awaiting_payment' &&
      order.paymentExpiresAt &&
      now.getTime() >= new Date(order.paymentExpiresAt).getTime()
    ) {
      const rel = await reservationService.releaseReservationForOrder({
        orderId: order._id,
        reason: 'reconciled_expired_unpaid',
        markPaymentFailed: false,
        actorId: null,
        now,
      });
      await PaymentModel.updateOne(
        { _id: payment._id },
        {
          $set: {
            verificationStatus: 'failed',
            failedAt: now,
            reconciliationStatus: 'resolved',
            failureCode: 'EXPIRED_UNPAID',
            failureReason: 'Order expired without any captured payment at provider.',
          },
        }
      );
      return {
        status: 'EXPIRED_UNPAID_RELEASED',
        reconciled: true,
        result: rel,
      };
    }

    return {
      status: 'STILL_PENDING_UNPAID',
      reconciled: false,
    };
  }

  /**
   * Reconciles a pending refund against provider refund status (pending -> processed or failed).
   */
  async function reconcilePendingRefund({ paymentId, now = new Date() }) {
    paymentService.assertPaymentsActive();

    const payment = await PaymentModel.findById(paymentId).lean();
    if (!payment || !payment.refundId) {
      throw new AppError(404, 'No refund identifier found for this payment.', {
        code: 'REFUND_NOT_FOUND',
      });
    }

    const gatewayAdapter = paymentService.getGatewayAdapter();
    const providerRefund = await gatewayAdapter.getRefund(payment.refundId);

    if (providerRefund.status === 'processed') {
      return paymentService.applyProcessedRefundAtomic({
        paymentId: payment._id,
        gatewayPaymentId: payment.gatewayPaymentId,
        providerRefund,
        now,
      });
    }

    if (providerRefund.status === 'failed') {
      const updated = await PaymentModel.findByIdAndUpdate(
        payment._id,
        { $set: { refundStatus: 'failed' } },
        { returnDocument: 'after' }
      ).lean();
      return { status: 'REFUND_FAILED', payment: updated };
    }

    return { status: 'REFUND_STILL_PENDING', payment };
  }

  /**
   * Builds a safe paymentStateChecker callback for Step 23's reservationService.sweepExpiredUnpaidOrders.
   * Returns 'unpaid' | 'failed' | 'uncertain' so expired orders with authorized/captured/ambiguous
   * payments are deferred for reconciliation instead of blindly cancelled.
   */
  function buildSweeperPaymentStateChecker() {
    return async ({ payment }) => {
      if (!paymentConfig || !paymentConfig.enabled || !paymentConfig.valid) {
        return 'uncertain';
      }
      if (!payment || !payment.gatewayOrderId || String(payment.gatewayOrderId).startsWith(PENDING_ATTEMPT_PREFIX)) {
        return 'uncertain';
      }
      try {
        const gatewayAdapter = paymentService.getGatewayAdapter();
        const auth = await gatewayAdapter.checkAuthoritativePaymentStatus({
          gatewayOrderId: payment.gatewayOrderId,
        });
        if (auth.status === 'unpaid' || auth.status === 'failed') {
          return auth.status;
        }
        return 'uncertain';
      } catch {
        return 'uncertain';
      }
    };
  }

  return {
    reconcileAmbiguousGatewayOrder,
    reconcilePaymentAttempt,
    reconcilePendingRefund,
    buildSweeperPaymentStateChecker,
  };
}

module.exports = {
  createPaymentReconciliationService,
};
