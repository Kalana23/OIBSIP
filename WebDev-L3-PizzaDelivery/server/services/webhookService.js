const AppError = require('../utils/appError');
const { loadPaymentConfig } = require('../config/payment');
const { PENDING_ATTEMPT_PREFIX } = require('./paymentService');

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
  OrderModel = null,
  paymentConfig = loadPaymentConfig(),
}) {
  /**
   * Resolves a local Payment by gatewayOrderId with persistence-race protection (Step 24 Audit D):
   * - If found immediately, returns it.
   * - If not found AND a pending_attempt:* record exists locally, queries the provider order:
   *   - 404 from provider or non-matching foreign receipt -> genuinely unknown foreign order (returns null).
   *   - Matching local Order receipt/amount/currency -> self-heals gatewayOrderId onto pending_attempt:* atomically!
   *   - Transient provider error while pending_attempt:* exists -> throws 503 so Razorpay retries safely.
   */
  async function resolveLocalPaymentWithRaceGuard(gatewayOrderId, gatewayAdapter) {
    let localPayment = await PaymentModel.findOne({
      gateway: 'razorpay',
      gatewayOrderId,
    }).lean();
    if (localPayment) return localPayment;

    const pendingAttemptExists = await PaymentModel.exists({
      gateway: 'razorpay',
      verificationStatus: 'pending',
      gatewayOrderId: { $regex: `^${PENDING_ATTEMPT_PREFIX}` },
    });
    if (!pendingAttemptExists) return null;

    let providerOrder = null;
    try {
      providerOrder = await gatewayAdapter.getGatewayOrder(gatewayOrderId);
    } catch (err) {
      if (err && (err.statusCode === 404 || err.code === 'PROVIDER_ENTITY_NOT_FOUND')) {
        return null;
      }
      throw new AppError(
        503,
        'Pending gateway order persistence in progress; retry webhook shortly.',
        { code: 'WEBHOOK_RETRY_PENDING_ORDER_PERSISTENCE' }
      );
    }

    if (providerOrder && providerOrder.receipt && OrderModel) {
      const matchedOrder = await OrderModel.findOne({
        orderNumber: providerOrder.receipt,
      }).lean();

      if (
        matchedOrder &&
        providerOrder.amount === matchedOrder.totalAmount &&
        providerOrder.currency === matchedOrder.currency
      ) {
        const healed = await PaymentModel.findOneAndUpdate(
          {
            order: matchedOrder._id,
            gateway: 'razorpay',
            verificationStatus: 'pending',
            gatewayOrderId: { $regex: `^${PENDING_ATTEMPT_PREFIX}` },
          },
          {
            $set: {
              gatewayOrderId,
              verificationStatus: 'created',
            },
          },
          { returnDocument: 'after' }
        ).lean();
        if (healed) return healed;

        // Re-check once in case Phase 3 finished concurrently
        localPayment = await PaymentModel.findOne({
          gateway: 'razorpay',
          gatewayOrderId,
        }).lean();
        if (localPayment) return localPayment;

        throw new AppError(
          503,
          'Matching order persistence is still in progress; retry webhook shortly.',
          { code: 'WEBHOOK_RETRY_PENDING_ORDER_PERSISTENCE' }
        );
      }
    }

    // Re-check once in case Phase 3 completed concurrently during provider lookup
    return PaymentModel.findOne({
      gateway: 'razorpay',
      gatewayOrderId,
    }).lean();
  }

  /**
   * Processes raw-body Razorpay webhook notifications securely:
   * 1. Fails closed (503) when PAYMENTS_ENABLED=false or misconfigured.
   * 2. Verifies HMAC-SHA256 over exact raw Buffer bytes BEFORE parsing JSON.
   * 3. Parses JSON strictly after signature passes.
   * 4. Fetches authoritative payment/refund state from provider before committing mutations.
   * 5. Guarantees idempotent replay, out-of-order safety, secondary capture detection,
   *    gateway-order-level failure safety, persistence-race self-healing, and non-2xx propagation on transient errors.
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

      const localPayment = await resolveLocalPaymentWithRaceGuard(gatewayOrderId, gatewayAdapter);
      if (!localPayment) {
        return { acknowledged: true, status: 'IGNORED_UNKNOWN_ORDER', eventType };
      }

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
        signatureVerified: false,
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

    // 2. Definitive payment failure event (gateway-order-level authoritative verification!)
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

      const localPayment = await resolveLocalPaymentWithRaceGuard(gatewayOrderId, gatewayAdapter);
      if (!localPayment) {
        return { acknowledged: true, status: 'IGNORED_UNKNOWN_ORDER', eventType };
      }

      let failureCode = (paymentEntity && paymentEntity.error_code) || 'PAYMENT_FAILED';
      let failureReason =
        (paymentEntity && paymentEntity.error_description) || 'Payment failed at provider.';

      const authOrderStatus = await gatewayAdapter.checkAuthoritativePaymentStatus({
        gatewayOrderId,
      });

      if (authOrderStatus.status === 'captured') {
        return {
          acknowledged: true,
          status: 'OUT_OF_ORDER_IGNORED',
          eventType,
          outOfOrderIgnored: true,
        };
      }

      if (authOrderStatus.status === 'authorized' || authOrderStatus.status === 'created') {
        return {
          acknowledged: true,
          status: 'IGNORED_ACTIVE_PAYMENT_IN_FLIGHT',
          eventType,
        };
      }

      if (authOrderStatus.status !== 'failed') {
        return {
          acknowledged: true,
          status: 'IGNORED_NON_DEFINITIVE_FAILURE',
          eventType,
        };
      }

      if (authOrderStatus.payment) {
        failureCode = authOrderStatus.payment.errorCode || failureCode;
        failureReason = authOrderStatus.payment.errorDescription || failureReason;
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
