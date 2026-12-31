const AppError = require('../utils/appError');
const { loadPaymentConfig } = require('../config/payment');

const SUPPORTED_WEBHOOK_EVENTS = Object.freeze([
  'payment.captured',
  'order.paid',
  'payment.failed',
  'refund.processed',
]);

function extractEntity(payload, key) {
  return (
    payload &&
    payload.payload &&
    payload.payload[key] &&
    payload.payload[key].entity &&
    typeof payload.payload[key].entity === 'object'
      ? payload.payload[key].entity
      : null
  );
}

function createWebhookService({
  paymentService,
  PaymentModel,
  paymentConfig = loadPaymentConfig(),
}) {
  /**
   * Processes raw-body Razorpay webhook notifications securely:
   * 1. Fails closed (503) when PAYMENTS_ENABLED=false or misconfigured.
   * 2. Verifies HMAC-SHA256 over exact raw Buffer bytes BEFORE parsing JSON.
   * 3. Parses JSON strictly after signature passes.
   * 4. Fetches authoritative payment/refund state from provider before committing mutations.
   * 5. Guarantees idempotent replay, out-of-order safety, secondary capture detection, and
   *    non-2xx propagation on transient failures (never falsely acking 200 before durability).
   */
  async function processRazorpayWebhook({
    rawBodyBuffer,
    signatureHeader,
    eventIdHeader = null,
    now = new Date(),
  }) {
    paymentService.assertPaymentsActive();

    if (paymentConfig.provider !== 'razorpay') {
      throw new AppError(503, 'Razorpay webhook endpoint is not active for the configured provider.', {
        code: 'PROVIDER_MISMATCH',
      });
    }

    if (!Buffer.isBuffer(rawBodyBuffer) || rawBodyBuffer.length === 0) {
      throw new AppError(400, 'Raw request body buffer is required for webhook verification.', {
        code: 'INVALID_WEBHOOK_PAYLOAD',
      });
    }

    const signature = typeof signatureHeader === 'string' ? signatureHeader.trim() : '';
    if (!signature) {
      throw new AppError(400, 'Missing X-Razorpay-Signature header.', {
        code: 'INVALID_WEBHOOK_SIGNATURE',
      });
    }

    const gatewayAdapter = paymentService.getGatewayAdapter();
    const signatureValid = gatewayAdapter.verifyWebhookSignature({
      rawBodyBuffer,
      signature,
    });
    if (!signatureValid) {
      throw new AppError(400, 'Invalid Razorpay webhook signature.', {
        code: 'INVALID_WEBHOOK_SIGNATURE',
      });
    }

    let parsed;
    try {
      parsed = JSON.parse(rawBodyBuffer.toString('utf8'));
    } catch {
      throw new AppError(400, 'Malformed JSON in verified webhook payload.', {
        code: 'INVALID_WEBHOOK_PAYLOAD',
      });
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AppError(400, 'Webhook payload must be a JSON object.', {
        code: 'INVALID_WEBHOOK_PAYLOAD',
      });
    }

    const eventType = typeof parsed.event === 'string' ? parsed.event.trim().toLowerCase() : '';
    const eventId =
      typeof eventIdHeader === 'string' && eventIdHeader.trim()
        ? eventIdHeader.trim().slice(0, 128)
        : null;

    if (!SUPPORTED_WEBHOOK_EVENTS.includes(eventType)) {
      return {
        acknowledged: true,
        status: 'IGNORED_UNSUPPORTED_EVENT',
        eventType: eventType || 'unknown',
      };
    }

    // 1. Captured payment / paid order events
    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      const paymentEntity = extractEntity(parsed, 'payment');
      const orderEntity = extractEntity(parsed, 'order');

      const gatewayOrderId =
        (paymentEntity && typeof paymentEntity.order_id === 'string' && paymentEntity.order_id.trim()) ||
        (orderEntity && typeof orderEntity.id === 'string' && orderEntity.id.trim()) ||
        '';
      let gatewayPaymentId =
        (paymentEntity && typeof paymentEntity.id === 'string' && paymentEntity.id.trim()) || '';

      if (!gatewayOrderId) {
        return { acknowledged: true, status: 'IGNORED_UNKNOWN_ORDER', eventType };
      }

      const localPayment = await PaymentModel.findOne({
        gateway: 'razorpay',
        gatewayOrderId,
      }).lean();
      if (!localPayment) {
        return { acknowledged: true, status: 'IGNORED_UNKNOWN_ORDER', eventType };
      }

      // Fetch authoritative state from provider rather than trusting webhook JSON blindly
      let providerPayment = null;
      if (gatewayPaymentId) {
        providerPayment = await gatewayAdapter.getPayment(gatewayPaymentId);
      } else {
        const authStatus = await gatewayAdapter.checkAuthoritativePaymentStatus({ gatewayOrderId });
        providerPayment = authStatus.payment;
        gatewayPaymentId = providerPayment ? providerPayment.gatewayPaymentId : '';
      }

      if (!providerPayment || !providerPayment.captured || providerPayment.status !== 'captured') {
        return {
          acknowledged: true,
          status: 'IGNORED_NOT_CAPTURED',
          eventType,
        };
      }

      const result = await paymentService.finalizeCapturedPaymentAtomic({
        orderId: localPayment.order,
        paymentId: localPayment._id,
        gatewayOrderId,
        providerPayment,
        signatureVerified: false, // Webhook signature verified separately; preserve checkout flag
        eventId,
        source: eventType,
        actorId: null,
        now,
      });

      return {
        acknowledged: true,
        status: result.status,
        eventType,
        idempotentReplay: Boolean(result.idempotentReplay),
        duplicateCapture: Boolean(result.duplicateCapture),
        latePaymentFlagged: Boolean(result.latePaymentFlagged),
      };
    }

    // 2. Definitive payment failure event
    if (eventType === 'payment.failed') {
      const paymentEntity = extractEntity(parsed, 'payment');
      const gatewayOrderId =
        (paymentEntity && typeof paymentEntity.order_id === 'string' && paymentEntity.order_id.trim()) ||
        '';
      const gatewayPaymentId =
        (paymentEntity && typeof paymentEntity.id === 'string' && paymentEntity.id.trim()) || '';

      if (!gatewayOrderId) {
        return { acknowledged: true, status: 'IGNORED_UNKNOWN_ORDER', eventType };
      }

      const localPayment = await PaymentModel.findOne({
        gateway: 'razorpay',
        gatewayOrderId,
      }).lean();
      if (!localPayment) {
        return { acknowledged: true, status: 'IGNORED_UNKNOWN_ORDER', eventType };
      }

      // Verify authoritative provider state before releasing inventory (guard against stale/forged failure)
      let failureCode = (paymentEntity && paymentEntity.error_code) || 'PAYMENT_FAILED';
      let failureReason =
        (paymentEntity && paymentEntity.error_description) || 'Payment failed at provider.';

      if (gatewayPaymentId) {
        const providerPayment = await gatewayAdapter.getPayment(gatewayPaymentId);
        if (providerPayment && (providerPayment.captured || providerPayment.status === 'captured')) {
          return {
            acknowledged: true,
            status: 'OUT_OF_ORDER_IGNORED',
            eventType,
            outOfOrderIgnored: true,
          };
        }
        if (providerPayment && providerPayment.status !== 'failed') {
          return {
            acknowledged: true,
            status: 'IGNORED_NON_DEFINITIVE_FAILURE',
            eventType,
          };
        }
        if (providerPayment) {
          failureCode = providerPayment.errorCode || failureCode;
          failureReason = providerPayment.errorDescription || failureReason;
        }
      }

      const result = await paymentService.recordDefinitivePaymentFailureAtomic({
        gatewayOrderId,
        gatewayPaymentId: gatewayPaymentId || null,
        failureCode,
        failureReason,
        eventId,
        now,
      });

      return {
        acknowledged: true,
        status: result.status,
        eventType,
        idempotentReplay: Boolean(result.idempotentReplay),
        outOfOrderIgnored: Boolean(result.outOfOrderIgnored),
      };
    }

    // 3. Processed refund event
    if (eventType === 'refund.processed') {
      const refundEntity = extractEntity(parsed, 'refund');
      const refundId =
        (refundEntity && typeof refundEntity.id === 'string' && refundEntity.id.trim()) || '';
      const gatewayPaymentId =
        (refundEntity &&
          typeof refundEntity.payment_id === 'string' &&
          refundEntity.payment_id.trim()) ||
        '';

      if (!refundId || !gatewayPaymentId) {
        return { acknowledged: true, status: 'IGNORED_UNKNOWN_ORDER', eventType };
      }

      const localPayment = await PaymentModel.findOne({
        gateway: 'razorpay',
        $or: [
          { gatewayPaymentId },
          { 'secondaryCapturedPaymentIds.paymentId': gatewayPaymentId },
        ],
      }).lean();
      if (!localPayment) {
        return { acknowledged: true, status: 'IGNORED_UNKNOWN_ORDER', eventType };
      }

      const providerRefund = await gatewayAdapter.getRefund(refundId);
      if (
        !providerRefund ||
        providerRefund.status !== 'processed' ||
        providerRefund.gatewayPaymentId !== gatewayPaymentId
      ) {
        return {
          acknowledged: true,
          status: 'IGNORED_REFUND_NOT_PROCESSED',
          eventType,
        };
      }

      const result = await paymentService.applyProcessedRefundAtomic({
        paymentId: localPayment._id,
        gatewayPaymentId,
        providerRefund,
        eventId,
        actorId: null,
        now,
      });

      return {
        acknowledged: true,
        status: result.status,
        eventType,
        idempotentReplay: Boolean(result.idempotentReplay),
      };
    }

    return {
      acknowledged: true,
      status: 'IGNORED_UNSUPPORTED_EVENT',
      eventType,
    };
  }

  return {
    processRazorpayWebhook,
  };
}

module.exports = {
  SUPPORTED_WEBHOOK_EVENTS,
  createWebhookService,
};
