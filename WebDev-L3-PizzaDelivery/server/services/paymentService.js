const mongoose = require('mongoose');
const AppError = require('../utils/appError');
const PaymentBase = require('../models/Payment');
const { loadPaymentConfig } = require('../config/payment');
const { createPaymentGatewayAdapter } = require('./payments/paymentGatewayFactory');
const {
  TRUSTED_PAYMENT_SOURCE,
  runWithTransactionRetry,
  createReservationService,
} = require('./reservationService');

const PENDING_ATTEMPT_PREFIX = 'pending_attempt:';

function appendBoundedEventId(existingIds = [], eventId) {
  if (!eventId || typeof eventId !== 'string') {
    return { ids: Array.isArray(existingIds) ? [...existingIds] : [], added: false };
  }
  const clean = eventId.trim().slice(0, 128);
  if (!clean) {
    return { ids: Array.isArray(existingIds) ? [...existingIds] : [], added: false };
  }
  const next = Array.isArray(existingIds) ? [...existingIds] : [];
  if (next.includes(clean)) {
    return { ids: next, added: false };
  }
  next.push(clean);
  while (next.length > PaymentBase.MAX_PROCESSED_WEBHOOK_EVENTS) {
    next.shift();
  }
  return { ids: next, added: true };
}

function isPendingAttemptId(gatewayOrderId) {
  return typeof gatewayOrderId === 'string' && gatewayOrderId.startsWith(PENDING_ATTEMPT_PREFIX);
}

function createPaymentService({
  OrderModel,
  PaymentModel,
  ReservationModel,
  IngredientModel,
  StockMovementModel,
  reservationService = null,
  paymentConfig = loadPaymentConfig(),
  gatewayAdapter = null,
  httpClient = null,
  commerceNotificationService = null,
  testHooks = null,
}) {
  const conn = OrderModel.db || mongoose.connection;
  const resvService =
    reservationService ||
    createReservationService({
      OrderModel,
      IngredientModel,
      ReservationModel,
      StockMovementModel,
      PaymentModel,
      testHooks,
    });

  let resolvedAdapter = gatewayAdapter;
  if (!resolvedAdapter) {
    try {
      resolvedAdapter = createPaymentGatewayAdapter({ paymentConfig, httpClient });
    } catch {
      resolvedAdapter = null;
    }
  }

  function assertPaymentsActive() {
    if (!paymentConfig || !paymentConfig.enabled) {
      throw new AppError(503, 'Payment processing is currently disabled.', {
        code: 'PAYMENTS_DISABLED',
      });
    }
    if (!paymentConfig.valid) {
      throw new AppError(
        503,
        paymentConfig.validationError || 'Payment configuration is invalid.',
        { code: 'PAYMENTS_MISCONFIGURED' }
      );
    }
    if (!resolvedAdapter) {
      throw new AppError(503, 'Configured payment gateway adapter is unavailable.', {
        code: 'PAYMENT_PROVIDER_UNAVAILABLE',
      });
    }
  }

  function buildCheckoutPayload(order, payment) {
    return {
      provider: paymentConfig.provider,
      keyId: resolvedAdapter.getPublicCheckoutKey(),
      gatewayOrderId: payment.gatewayOrderId,
      amount: payment.amount,
      currency: payment.currency,
      orderId: String(order._id),
      orderNumber: order.orderNumber || null,
    };
  }

  /**
   * Creates (or idempotently reuses) a provider gateway order for an unpaid PIZZA RUSH order.
   * - Never performs outbound HTTP inside a MongoDB transaction.
   * - Persists a durable pre-call Payment attempt BEFORE contacting the provider.
   * - Prevents concurrent duplicate unresolved gateway orders via deterministic unique sentinel.
   * - Marks ambiguous timeouts/network failures as payment_state_uncertain without deleting records.
   */
  async function createGatewayOrderForOrder({ orderId, customerId = null, now = new Date() }) {
    assertPaymentsActive();

    if (!orderId || !mongoose.isValidObjectId(orderId)) {
      throw new AppError(400, 'Valid orderId is required.', { code: 'VALIDATION_ERROR' });
    }

    // Phase 1: Short transactional pre-check + durable pre-call attempt reservation
    let preCallResult;
    try {
      preCallResult = await runWithTransactionRetry(conn, async (session) => {
        const order = await OrderModel.findById(orderId).session(session);
        if (!order) {
          throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
        }

        if (customerId && String(order.customer) !== String(customerId)) {
          throw new AppError(403, 'You do not have permission to initiate payment for this order.', {
            code: 'FORBIDDEN',
          });
        }

        if (order.paymentStatus === 'paid' || order.paymentStatus === 'refunded') {
          throw new AppError(409, 'Order has already been paid.', { code: 'ORDER_ALREADY_PAID' });
        }

        if (order.fulfillmentStatus !== 'awaiting_payment' || order.paymentStatus !== 'pending') {
          throw new AppError(
            409,
            `Order in status "${order.fulfillmentStatus}" cannot initiate payment.`,
            { code: 'ORDER_NOT_PAYABLE' }
          );
        }

        if (order.paymentExpiresAt && now.getTime() >= new Date(order.paymentExpiresAt).getTime()) {
          throw new AppError(409, 'Order payment window has expired.', { code: 'ORDER_EXPIRED' });
        }

        if (order.reconciliationStatus === 'payment_state_uncertain') {
          throw new AppError(
            409,
            'Previous payment attempt has an uncertain state and requires reconciliation before retrying.',
            { code: 'PAYMENT_ATTEMPT_RECONCILIATION_REQUIRED' }
          );
        }

        if (!Number.isInteger(order.totalAmount) || order.totalAmount < 100) {
          throw new AppError(400, 'Order total must be at least 100 INR paise.', {
            code: 'INVALID_AMOUNT',
          });
        }

        if (order.currency !== 'INR') {
          throw new AppError(400, 'Only INR orders are supported for Razorpay checkout.', {
            code: 'UNSUPPORTED_CURRENCY',
          });
        }

        // Touch order inside transaction so concurrent createGatewayOrder calls serialize cleanly
        await OrderModel.updateOne(
          { _id: order._id, paymentStatus: 'pending', fulfillmentStatus: 'awaiting_payment' },
          { $set: { updatedAt: now } },
          { session }
        );

        const existingPayments = await PaymentModel.find({ order: order._id })
          .sort({ createdAt: -1 })
          .session(session);

        const verified = existingPayments.find(
          (p) => p.verificationStatus === 'verified' || p.verificationStatus === 'refunded'
        );
        if (verified) {
          throw new AppError(409, 'Order already has a verified payment.', {
            code: 'ORDER_ALREADY_PAID',
          });
        }

        const activeCreated = existingPayments.find(
          (p) => p.verificationStatus === 'created' && !isPendingAttemptId(p.gatewayOrderId)
        );
        if (activeCreated) {
          return {
            action: 'REUSE',
            order: order.toObject(),
            payment: activeCreated.toObject(),
          };
        }

        const inflightOrUncertain = existingPayments.find(
          (p) =>
            p.verificationStatus === 'pending' ||
            p.reconciliationStatus === 'payment_state_uncertain' ||
            isPendingAttemptId(p.gatewayOrderId)
        );
        if (inflightOrUncertain) {
          throw new AppError(
            409,
            'A payment attempt is already in progress or requires reconciliation for this order.',
            { code: 'PAYMENT_ATTEMPT_RECONCILIATION_REQUIRED' }
          );
        }

        const attemptSeq = existingPayments.length + 1;
        const sentinelGatewayOrderId = `${PENDING_ATTEMPT_PREFIX}${String(order._id)}:${attemptSeq}`;

        const [createdAttempt] = await PaymentModel.create(
          [
            {
              order: order._id,
              gateway: paymentConfig.provider,
              gatewayOrderId: sentinelGatewayOrderId,
              amount: order.totalAmount,
              currency: order.currency,
              verificationStatus: 'pending',
              reconciliationStatus: 'none',
            },
          ],
          { session }
        );

        return {
          action: 'CREATE',
          order: order.toObject(),
          paymentAttempt: createdAttempt.toObject(),
        };
      });
    } catch (err) {
      if (err && err.code === 11000) {
        const latest = await PaymentModel.findOne({ order: orderId }).sort({ createdAt: -1 }).lean();
        if (latest && latest.verificationStatus === 'created' && !isPendingAttemptId(latest.gatewayOrderId)) {
          const orderDoc = await OrderModel.findById(orderId).lean();
          return {
            idempotentReplay: true,
            payment: latest,
            checkout: buildCheckoutPayload(orderDoc, latest),
          };
        }
        throw new AppError(
          409,
          'Concurrent payment order creation detected; please wait or reconcile the active attempt.',
          { code: 'PAYMENT_ATTEMPT_IN_PROGRESS' }
        );
      }
      throw err;
    }

    if (preCallResult.action === 'REUSE') {
      return {
        idempotentReplay: true,
        payment: preCallResult.payment,
        checkout: buildCheckoutPayload(preCallResult.order, preCallResult.payment),
      };
    }

    const { order, paymentAttempt } = preCallResult;

    // Phase 2: Outbound provider call strictly OUTSIDE any MongoDB transaction
    let gatewayOrder;
    try {
      gatewayOrder = await resolvedAdapter.createGatewayOrder({
        amount: order.totalAmount,
        currency: order.currency,
        receipt: order.orderNumber || String(order._id),
        notes: {
          orderId: String(order._id),
          orderNumber: order.orderNumber || '',
        },
      });
    } catch (providerErr) {
      const isAmbiguous =
        providerErr &&
        (providerErr.code === 'PROVIDER_TIMEOUT' ||
          providerErr.code === 'PROVIDER_NETWORK_ERROR' ||
          (providerErr.details && providerErr.details.ambiguousOutcome === true));

      if (isAmbiguous) {
        await runWithTransactionRetry(conn, async (session) => {
          await PaymentModel.updateOne(
            { _id: paymentAttempt._id },
            {
              $set: {
                verificationStatus: 'pending',
                reconciliationStatus: 'payment_state_uncertain',
                failureCode: String(providerErr.code || 'PROVIDER_AMBIGUOUS_ERROR').slice(0, 80),
                failureReason: String(providerErr.message || 'Ambiguous provider response').slice(0, 300),
              },
            },
            { session }
          );
          await OrderModel.updateOne(
            { _id: order._id },
            {
              $set: { reconciliationStatus: 'payment_state_uncertain' },
              $push: {
                statusHistory: {
                  fulfillmentStatus: order.fulfillmentStatus,
                  paymentStatus: order.paymentStatus,
                  changedBy: customerId || null,
                  note: 'Gateway order creation timed out or errored ambiguously; reconciliation required.',
                  changedAt: now,
                },
              },
            },
            { session }
          );
        });
      } else {
        await PaymentModel.updateOne(
          { _id: paymentAttempt._id },
          {
            $set: {
              verificationStatus: 'failed',
              failedAt: now,
              failureCode: String((providerErr && providerErr.code) || 'PROVIDER_REJECTED').slice(0, 80),
              failureReason: String((providerErr && providerErr.message) || 'Gateway rejected order').slice(
                0,
                300
              ),
            },
          }
        );
      }
      throw providerErr;
    }

    if (
      !gatewayOrder ||
      !gatewayOrder.gatewayOrderId ||
      gatewayOrder.amount !== order.totalAmount ||
      gatewayOrder.currency !== order.currency
    ) {
      await PaymentModel.updateOne(
        { _id: paymentAttempt._id },
        {
          $set: {
            verificationStatus: 'pending',
            reconciliationStatus: 'payment_state_uncertain',
            failureCode: 'PROVIDER_RESPONSE_MISMATCH',
            failureReason: 'Provider returned gateway order with mismatched amount, currency, or missing ID.',
          },
        }
      );
      await OrderModel.updateOne(
        { _id: order._id },
        { $set: { reconciliationStatus: 'payment_state_uncertain' } }
      );
      throw new AppError(502, 'Provider returned an inconsistent gateway order response.', {
        code: 'PROVIDER_RESPONSE_MISMATCH',
      });
    }

    // Phase 3: Persist real gatewayOrderId onto durable attempt
    try {
      if (testHooks && typeof testHooks.afterProviderOrderCreatedBeforePersist === 'function') {
        await testHooks.afterProviderOrderCreatedBeforePersist({
          order,
          paymentAttempt,
          gatewayOrder,
        });
      }

      const updatedPayment = await PaymentModel.findOneAndUpdate(
        { _id: paymentAttempt._id, verificationStatus: 'pending' },
        {
          $set: {
            gatewayOrderId: gatewayOrder.gatewayOrderId,
            verificationStatus: 'created',
            reconciliationStatus: 'none',
            failureCode: '',
            failureReason: '',
          },
        },
        { returnDocument: 'after' }
      ).lean();

      if (!updatedPayment) {
        throw new Error('Failed to transition pre-call payment attempt to created.');
      }

      return {
        idempotentReplay: false,
        payment: updatedPayment,
        checkout: buildCheckoutPayload(order, updatedPayment),
      };
    } catch {
      // Never delete the durable pre-call attempt! Mark uncertain for receipt reconciliation.
      try {
        await PaymentModel.updateOne(
          { _id: paymentAttempt._id },
          {
            $set: {
              reconciliationStatus: 'payment_state_uncertain',
              failureCode: 'LOCAL_PERSISTENCE_FAILED',
              failureReason: 'Provider gateway order created, but local persistence failed; reconcile by receipt.',
            },
          }
        );
        await OrderModel.updateOne(
          { _id: order._id },
          { $set: { reconciliationStatus: 'payment_state_uncertain' } }
        );
      } catch {
        // Best-effort flagging if DB is still transiently down
      }

      throw new AppError(
        500,
        'Gateway order was created at the provider, but local persistence failed. Reconciliation is required.',
        {
          code: 'PAYMENT_PERSISTENCE_RECONCILIATION_REQUIRED',
          details: {
            orderId: String(order._id),
            paymentAttemptId: String(paymentAttempt._id),
            gatewayOrderId: gatewayOrder.gatewayOrderId,
          },
        }
      );
    }
  }

  /**
   * Single-transaction atomic payment finalization shared by checkout callback, webhooks, and reconciliation.
   * Atomically updates Payment + Order + Reservation + Ingredient + StockMovement in ONE MongoDB session.
   */
  async function finalizeCapturedPaymentAtomic({
    orderId = null,
    paymentId = null,
    gatewayOrderId = null,
    providerPayment,
    signatureVerified = false,
    eventId = null,
    source = 'checkout_callback',
    actorId = null,
    now = new Date(),
  }) {
    if (!providerPayment || typeof providerPayment !== 'object') {
      throw new AppError(400, 'Authoritative provider payment record is required.', {
        code: 'VALIDATION_ERROR',
      });
    }

    if (providerPayment.status === 'authorized' && !providerPayment.captured) {
      throw new AppError(
        409,
        'Payment is only authorized and not yet captured; fulfillment cannot proceed.',
        { code: 'PAYMENT_NOT_CAPTURED' }
      );
    }

    if (providerPayment.status === 'failed') {
      throw new AppError(409, 'Provider reports payment as failed.', {
        code: 'PAYMENT_FAILED',
      });
    }

    if (!providerPayment.captured || providerPayment.status !== 'captured') {
      throw new AppError(409, `Payment status "${providerPayment.status}" is not captured.`, {
        code: 'PAYMENT_NOT_CAPTURED',
      });
    }

    if (!providerPayment.gatewayPaymentId || !providerPayment.gatewayOrderId) {
      throw new AppError(400, 'Provider payment is missing gateway identifiers.', {
        code: 'INVALID_PROVIDER_PAYMENT',
      });
    }

    const txResult = await runWithTransactionRetry(conn, async (session) => {
      let payment = null;
      if (paymentId) {
        payment = await PaymentModel.findById(paymentId).session(session);
      } else if (gatewayOrderId || providerPayment.gatewayOrderId) {
        payment = await PaymentModel.findOne({
          gateway: paymentConfig.provider,
          gatewayOrderId: gatewayOrderId || providerPayment.gatewayOrderId,
        }).session(session);
      }

      if (!payment) {
        throw new AppError(404, 'Matching local payment attempt not found.', {
          code: 'PAYMENT_NOT_FOUND',
        });
      }

      const targetOrderId = orderId || payment.order;
      const order = await OrderModel.findById(targetOrderId).session(session);
      if (!order) {
        throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
      }

      if (String(payment.order) !== String(order._id)) {
        throw new AppError(400, 'Payment record does not belong to the specified order.', {
          code: 'GATEWAY_ORDER_MISMATCH',
        });
      }

      if (providerPayment.gatewayOrderId !== payment.gatewayOrderId) {
        throw new AppError(400, 'Provider payment gatewayOrderId does not match stored payment attempt.', {
          code: 'GATEWAY_ORDER_MISMATCH',
        });
      }

      if (
        !Number.isInteger(providerPayment.amount) ||
        providerPayment.amount !== order.totalAmount ||
        providerPayment.amount !== payment.amount
      ) {
        throw new AppError(409, 'Provider captured amount does not match authoritative order total.', {
          code: 'AMOUNT_MISMATCH',
        });
      }

      if (
        String(providerPayment.currency || '').toUpperCase() !== order.currency ||
        String(providerPayment.currency || '').toUpperCase() !== payment.currency
      ) {
        throw new AppError(409, 'Provider payment currency does not match order currency.', {
          code: 'CURRENCY_MISMATCH',
        });
      }

      // Already verified/refunded handling: idempotent replay OR secondary duplicate capture
      if (payment.verificationStatus === 'verified' || payment.verificationStatus === 'refunded') {
        const { ids: nextEventIds, added: eventAdded } = appendBoundedEventId(
          payment.processedWebhookEventIds,
          eventId
        );

        // Same gatewayPaymentId -> idempotent replay (safe even after 50-event FIFO eviction!)
        if (payment.gatewayPaymentId === providerPayment.gatewayPaymentId) {
          let dirty = false;
          if (eventAdded) {
            payment.processedWebhookEventIds = nextEventIds;
            dirty = true;
          }
          if (signatureVerified && !payment.gatewaySignatureVerified) {
            payment.gatewaySignatureVerified = true;
            dirty = true;
          }
          if (dirty) {
            await payment.save({ session });
          }
          const existingRes = await ReservationModel.findOne({ order: order._id }).session(session);
          return {
            status: 'ALREADY_VERIFIED',
            idempotentReplay: true,
            duplicateCapture: false,
            latePaymentFlagged: payment.reconciliationStatus === 'late_payment_refund_required',
            order: order.toObject(),
            payment: payment.toObject(),
            reservation: existingRes ? existingRes.toObject() : null,
          };
        }

        // Different gatewayPaymentId on same gatewayOrderId -> SECONDARY DUPLICATE CAPTURE!
        // Never overwrite original verified gatewayPaymentId; never consume inventory a second time!
        const alreadyRecordedSecondary = (payment.secondaryCapturedPaymentIds || []).some(
          (entry) => entry.paymentId === providerPayment.gatewayPaymentId
        );

        if (eventAdded) {
          payment.processedWebhookEventIds = nextEventIds;
        }
        if (!alreadyRecordedSecondary) {
          if (
            (payment.secondaryCapturedPaymentIds || []).length <
            PaymentBase.MAX_SECONDARY_CAPTURED_PAYMENTS
          ) {
            payment.secondaryCapturedPaymentIds.push({
              paymentId: providerPayment.gatewayPaymentId,
              amount: providerPayment.amount,
              currency: providerPayment.currency,
              detectedAt: now,
              source: String(source || 'webhook').slice(0, 40),
              refundStatus: 'none',
              refundId: null,
              refundAmount: 0,
              refundedAt: null,
            });
          } else {
            // Never silently discard overflow captures; persist durable overflow count + order audit note.
            payment.secondaryCaptureOverflowCount =
              (payment.secondaryCaptureOverflowCount || 0) + 1;
          }
        }
        payment.reconciliationStatus = 'duplicate_payment_refund_required';
        await payment.save({ session });

        if (
          !alreadyRecordedSecondary ||
          order.reconciliationStatus !== 'duplicate_payment_refund_required'
        ) {
          const overflowNote =
            (payment.secondaryCaptureOverflowCount || 0) > 0
              ? ` [OVERFLOW #${payment.secondaryCaptureOverflowCount}]`
              : '';
          order.reconciliationStatus = 'duplicate_payment_refund_required';
          order.statusHistory.push({
            fulfillmentStatus: order.fulfillmentStatus,
            paymentStatus: order.paymentStatus,
            changedBy: actorId || null,
            note: `Duplicate captured payment detected (${providerPayment.gatewayPaymentId}, ${providerPayment.amount} ${providerPayment.currency})${overflowNote}; flagged for refund reconciliation.`,
            changedAt: now,
          });
          await order.save({ session });
        }

        const existingRes = await ReservationModel.findOne({ order: order._id }).session(session);
        return {
          status: 'DUPLICATE_CAPTURE_FLAGGED',
          idempotentReplay: alreadyRecordedSecondary,
          duplicateCapture: true,
          latePaymentFlagged: false,
          secondaryGatewayPaymentId: providerPayment.gatewayPaymentId,
          order: order.toObject(),
          payment: payment.toObject(),
          reservation: existingRes ? existingRes.toObject() : null,
        };
      }

      // First-time verification: consume reservation & update order inside THIS SAME transaction
      const consumeResult = await resvService.consumeReservationInSession({
        session,
        orderId: order._id,
        paymentVerificationContext: {
          verified: true,
          trustedSource: TRUSTED_PAYMENT_SOURCE,
          gatewayPaymentId: providerPayment.gatewayPaymentId,
          verifiedAmount: providerPayment.amount,
        },
        actorId,
        now,
      });

      const { ids: nextEventIds } = appendBoundedEventId(payment.processedWebhookEventIds, eventId);
      payment.gatewayPaymentId = providerPayment.gatewayPaymentId;
      payment.gatewaySignatureVerified = Boolean(payment.gatewaySignatureVerified || signatureVerified);
      payment.verificationStatus = 'verified';
      payment.verifiedAt = payment.verifiedAt || now;
      payment.failureCode = '';
      payment.failureReason = '';
      payment.processedWebhookEventIds = nextEventIds;

      if (consumeResult.latePaymentFlagged) {
        payment.reconciliationStatus = 'late_payment_refund_required';
      } else if (payment.reconciliationStatus === 'payment_state_uncertain') {
        payment.reconciliationStatus = 'resolved';
      }

      await payment.save({ session });

      let finalOrderObj = consumeResult.order;
      if (!consumeResult.latePaymentFlagged && finalOrderObj.reconciliationStatus === 'payment_state_uncertain') {
        const updatedOrd = await OrderModel.findByIdAndUpdate(
          order._id,
          { $set: { reconciliationStatus: 'resolved' } },
          { returnDocument: 'after', session }
        );
        if (updatedOrd) finalOrderObj = updatedOrd.toObject();
      }

      if (testHooks && typeof testHooks.afterPaymentFinalizeBeforeCommit === 'function') {
        await testHooks.afterPaymentFinalizeBeforeCommit({
          order: finalOrderObj,
          payment: payment.toObject(),
          reservation: consumeResult.reservation,
          session,
        });
      }

      return {
        status: consumeResult.latePaymentFlagged ? 'LATE_PAYMENT_REFUND_REQUIRED' : 'VERIFIED',
        idempotentReplay: false,
        duplicateCapture: false,
        latePaymentFlagged: consumeResult.latePaymentFlagged,
        order: finalOrderObj,
        payment: payment.toObject(),
        reservation: consumeResult.reservation,
      };
    });

    // Strictly post-commit notification dispatch (never inside transaction callback)
    if (
      txResult &&
      txResult.status === 'VERIFIED' &&
      txResult.idempotentReplay === false &&
      txResult.latePaymentFlagged === false &&
      txResult.duplicateCapture === false &&
      commerceNotificationService
    ) {
      if (typeof commerceNotificationService.notifyOrderConfirmed === 'function') {
        try {
          commerceNotificationService.notifyOrderConfirmed({
            order: txResult.order,
            confirmedAt: now,
          });
        } catch {
          // Never fail committed payment verification due to email dispatch error
        }
      }

      if (
        txResult.reservation &&
        Array.isArray(txResult.reservation.items) &&
        txResult.reservation.items.length > 0 &&
        typeof commerceNotificationService.evaluateAndNotifyLowStockAlerts === 'function'
      ) {
        try {
          await commerceNotificationService.evaluateAndNotifyLowStockAlerts({
            ingredientIds: txResult.reservation.items.map((item) => String(item.ingredient)),
            triggerSource: 'consume',
            now,
          });
        } catch {
          // Never fail committed payment verification due to low-stock alert evaluation
        }
      }
    }

    return txResult;
  }

  /**
   * Server-side checkout callback verification:
   * 1. Verifies customer ownership & matches stored trusted gatewayOrderId.
   * 2. Verifies HMAC-SHA256 checkout signature using stored gatewayOrderId + gatewayPaymentId.
   * 3. Fetches authoritative payment state from provider (never trusts callback alone).
   * 4. Rejects uncaptured ('authorized'), failed, mismatched amount/currency/order.
   * 5. Atomically finalizes Payment, Order, Reservation, Ingredient, and StockMovement.
   */
  async function verifyCheckoutPayment({
    orderId,
    customerId = null,
    gatewayOrderId,
    gatewayPaymentId,
    gatewaySignature,
    now = new Date(),
  }) {
    assertPaymentsActive();

    if (!orderId || !mongoose.isValidObjectId(orderId)) {
      throw new AppError(400, 'Valid orderId is required.', { code: 'VALIDATION_ERROR' });
    }
    const cleanOrderId = typeof gatewayOrderId === 'string' ? gatewayOrderId.trim() : '';
    const cleanPaymentId = typeof gatewayPaymentId === 'string' ? gatewayPaymentId.trim() : '';
    const cleanSignature = typeof gatewaySignature === 'string' ? gatewaySignature.trim() : '';

    if (!cleanOrderId || !cleanPaymentId || !cleanSignature) {
      throw new AppError(
        400,
        'gatewayOrderId, gatewayPaymentId, and gatewaySignature are required for verification.',
        { code: 'VALIDATION_ERROR' }
      );
    }

    const order = await OrderModel.findById(orderId).lean();
    if (!order) {
      throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
    }
    if (customerId && String(order.customer) !== String(customerId)) {
      throw new AppError(403, 'You do not have permission to verify payment for this order.', {
        code: 'FORBIDDEN',
      });
    }

    const storedPayment = await PaymentModel.findOne({
      order: order._id,
      gateway: paymentConfig.provider,
      gatewayOrderId: cleanOrderId,
    }).lean();

    if (!storedPayment || isPendingAttemptId(storedPayment.gatewayOrderId)) {
      throw new AppError(400, 'Gateway order ID does not match a stored payment attempt for this order.', {
        code: 'GATEWAY_ORDER_MISMATCH',
      });
    }

    const signatureOk = resolvedAdapter.verifyCheckoutSignature({
      gatewayOrderId: storedPayment.gatewayOrderId,
      gatewayPaymentId: cleanPaymentId,
      signature: cleanSignature,
    });
    if (!signatureOk) {
      throw new AppError(400, 'Invalid payment verification signature.', {
        code: 'INVALID_PAYMENT_SIGNATURE',
      });
    }

    // Fetch authoritative payment state directly from provider (never trust callback alone!)
    const providerPayment = await resolvedAdapter.getPayment(cleanPaymentId);
    if (!providerPayment) {
      throw new AppError(502, 'Unable to verify payment status with provider.', {
        code: 'PROVIDER_REQUEST_FAILED',
      });
    }

    if (providerPayment.gatewayPaymentId !== cleanPaymentId) {
      throw new AppError(400, 'Provider payment identifier mismatch.', {
        code: 'GATEWAY_PAYMENT_MISMATCH',
      });
    }

    if (providerPayment.gatewayOrderId !== storedPayment.gatewayOrderId) {
      throw new AppError(400, 'Provider payment does not belong to the stored gateway order.', {
        code: 'GATEWAY_ORDER_MISMATCH',
      });
    }

    if (providerPayment.amount !== order.totalAmount) {
      throw new AppError(409, 'Provider payment amount does not match authoritative order total.', {
        code: 'AMOUNT_MISMATCH',
      });
    }

    if (providerPayment.currency !== order.currency) {
      throw new AppError(409, 'Provider payment currency does not match order currency.', {
        code: 'CURRENCY_MISMATCH',
      });
    }

    return finalizeCapturedPaymentAtomic({
      orderId: order._id,
      paymentId: storedPayment._id,
      gatewayOrderId: storedPayment.gatewayOrderId,
      providerPayment,
      signatureVerified: true,
      eventId: null,
      source: 'checkout_callback',
      actorId: customerId,
      now,
    });
  }

  /**
   * Atomically records a DEFINITIVE provider-confirmed payment failure and releases reserved stock.
   * Never invoked on client modal dismissal; ignores out-of-order failures after verification.
   */
  async function recordDefinitivePaymentFailureAtomic({
    gatewayOrderId,
    gatewayPaymentId = null,
    failureCode = 'PAYMENT_FAILED',
    failureReason = 'Provider confirmed payment failure.',
    eventId = null,
    now = new Date(),
  }) {
    const txResult = await runWithTransactionRetry(conn, async (session) => {
      const payment = await PaymentModel.findOne({
        gateway: paymentConfig.provider,
        gatewayOrderId,
      }).session(session);

      if (!payment) {
        return {
          status: 'IGNORED_UNKNOWN_ORDER',
          idempotentReplay: false,
          outOfOrderIgnored: false,
        };
      }

      const order = await OrderModel.findById(payment.order).session(session);
      if (!order) {
        return {
          status: 'IGNORED_UNKNOWN_ORDER',
          idempotentReplay: false,
          outOfOrderIgnored: false,
        };
      }

      const { ids: nextEventIds, added: eventAdded } = appendBoundedEventId(
        payment.processedWebhookEventIds,
        eventId
      );

      // Out-of-order protection: NEVER overwrite verified/refunded/paid state!
      if (
        payment.verificationStatus === 'verified' ||
        payment.verificationStatus === 'refunded' ||
        order.paymentStatus === 'paid' ||
        order.paymentStatus === 'refunded'
      ) {
        if (eventAdded) {
          payment.processedWebhookEventIds = nextEventIds;
          await payment.save({ session });
        }
        return {
          status: 'OUT_OF_ORDER_IGNORED',
          idempotentReplay: false,
          outOfOrderIgnored: true,
          order: order.toObject(),
          payment: payment.toObject(),
        };
      }

      // Already failed & cancelled -> idempotent replay
      if (payment.verificationStatus === 'failed' && order.fulfillmentStatus === 'cancelled') {
        if (eventAdded) {
          payment.processedWebhookEventIds = nextEventIds;
          await payment.save({ session });
        }
        return {
          status: 'ALREADY_FAILED',
          idempotentReplay: true,
          outOfOrderIgnored: false,
          order: order.toObject(),
          payment: payment.toObject(),
        };
      }

      payment.verificationStatus = 'failed';
      payment.failedAt = payment.failedAt || now;
      if (gatewayPaymentId && !payment.gatewayPaymentId) {
        payment.gatewayPaymentId = gatewayPaymentId;
      }
      payment.failureCode = String(failureCode || 'PAYMENT_FAILED').slice(0, 80);
      payment.failureReason = String(failureReason || 'Provider confirmed payment failure.').slice(
        0,
        300
      );
      if (payment.reconciliationStatus === 'payment_state_uncertain') {
        payment.reconciliationStatus = 'resolved';
      }
      payment.processedWebhookEventIds = nextEventIds;
      await payment.save({ session });

      const rel = await resvService.releaseReservationInSession({
        session,
        orderId: order._id,
        reason: 'payment_failed_confirmed',
        markPaymentFailed: true,
        actorId: null,
        now,
      });

      let finalOrderObj = rel.order;
      if (finalOrderObj.reconciliationStatus === 'payment_state_uncertain') {
        const updatedOrd = await OrderModel.findByIdAndUpdate(
          order._id,
          { $set: { reconciliationStatus: 'resolved' } },
          { returnDocument: 'after', session }
        );
        if (updatedOrd) finalOrderObj = updatedOrd.toObject();
      }

      return {
        status: 'FAILED_AND_RELEASED',
        idempotentReplay: false,
        outOfOrderIgnored: false,
        order: finalOrderObj,
        payment: payment.toObject(),
        reservation: rel.reservation,
      };
    });

    if (
      txResult &&
      txResult.status === 'FAILED_AND_RELEASED' &&
      txResult.idempotentReplay === false &&
      txResult.order &&
      commerceNotificationService &&
      typeof commerceNotificationService.notifyOrderCancelled === 'function'
    ) {
      try {
        commerceNotificationService.notifyOrderCancelled({
          order: txResult.order,
          cancellationCode: 'payment_failed_confirmed',
          cancelledAt: now,
        });
      } catch {
        // Post-commit email failure must never affect committed failure release.
      }
    }

    return txResult;
  }

  /**
   * Atomically applies a provider-confirmed 'processed' full refund.
   * Never auto-restocks consumed ingredients and preserves delivered fulfillment history.
   */
  async function applyProcessedRefundAtomic({
    paymentId = null,
    gatewayPaymentId = null,
    providerRefund,
    eventId = null,
    actorId = null,
    now = new Date(),
  }) {
    if (!providerRefund || providerRefund.status !== 'processed' || !providerRefund.refundId) {
      throw new AppError(400, 'Processed provider refund details are required.', {
        code: 'INVALID_REFUND_STATE',
      });
    }

    const txResult = await runWithTransactionRetry(conn, async (session) => {
      let payment = null;
      let isSecondaryCaptureRefund = false;

      if (paymentId) {
        payment = await PaymentModel.findById(paymentId).session(session);
        if (
          payment &&
          gatewayPaymentId &&
          payment.gatewayPaymentId !== gatewayPaymentId &&
          Array.isArray(payment.secondaryCapturedPaymentIds) &&
          payment.secondaryCapturedPaymentIds.some((e) => e.paymentId === gatewayPaymentId)
        ) {
          isSecondaryCaptureRefund = true;
        }
      } else if (gatewayPaymentId) {
        payment = await PaymentModel.findOne({
          gateway: paymentConfig.provider,
          gatewayPaymentId,
        }).session(session);

        if (!payment) {
          payment = await PaymentModel.findOne({
            gateway: paymentConfig.provider,
            'secondaryCapturedPaymentIds.paymentId': gatewayPaymentId,
          }).session(session);
          if (payment) isSecondaryCaptureRefund = true;
        }
      }

      if (!payment) {
        return { status: 'IGNORED_UNKNOWN_PAYMENT', idempotentReplay: false };
      }

      const order = await OrderModel.findById(payment.order).session(session);
      if (!order) {
        return { status: 'IGNORED_UNKNOWN_ORDER', idempotentReplay: false };
      }

      const { ids: nextEventIds, added: eventAdded } = appendBoundedEventId(
        payment.processedWebhookEventIds,
        eventId
      );

      // Refunding a duplicate secondary capture resolves ONLY the matching secondary entry;
      // never marks the overall reconciliation resolved while other secondary captures or overflow remain.
      if (isSecondaryCaptureRefund) {
        if (eventAdded) {
          payment.processedWebhookEventIds = nextEventIds;
        }

        const matchedEntry = (payment.secondaryCapturedPaymentIds || []).find(
          (entry) => entry.paymentId === gatewayPaymentId
        );
        if (!matchedEntry) {
          return { status: 'IGNORED_UNKNOWN_PAYMENT', idempotentReplay: false };
        }

        // Partial external refund on secondary capture must NEVER be mistaken for a full refund.
        if (providerRefund.amount !== matchedEntry.amount) {
          payment.reconciliationStatus = 'duplicate_payment_refund_required';
          await payment.save({ session });
          order.reconciliationStatus = 'duplicate_payment_refund_required';
          order.statusHistory.push({
            fulfillmentStatus: order.fulfillmentStatus,
            paymentStatus: order.paymentStatus,
            changedBy: actorId || null,
            note: `Partial external refund (${providerRefund.refundId}, ${providerRefund.amount}/${matchedEntry.amount} paise) detected for secondary capture ${gatewayPaymentId}; manual reconciliation required.`,
            changedAt: now,
          });
          await order.save({ session });
          return {
            status: 'PARTIAL_REFUND_MANUAL_RECONCILIATION_REQUIRED',
            idempotentReplay: false,
            order: order.toObject(),
            payment: payment.toObject(),
          };
        }

        if (matchedEntry.refundStatus === 'processed') {
          if (eventAdded) {
            await payment.save({ session });
          }
          return {
            status: 'SECONDARY_REFUND_ALREADY_PROCESSED',
            idempotentReplay: true,
            order: order.toObject(),
            payment: payment.toObject(),
          };
        }

        matchedEntry.refundStatus = 'processed';
        matchedEntry.refundId = providerRefund.refundId;
        matchedEntry.refundAmount = providerRefund.amount;
        matchedEntry.refundedAt = now;

        const allSecondaryResolved =
          (payment.secondaryCapturedPaymentIds || []).every(
            (entry) => entry.refundStatus === 'processed'
          ) && (payment.secondaryCaptureOverflowCount || 0) === 0;

        if (allSecondaryResolved && payment.reconciliationStatus === 'duplicate_payment_refund_required') {
          payment.reconciliationStatus = 'resolved';
        }
        await payment.save({ session });

        if (allSecondaryResolved && order.reconciliationStatus === 'duplicate_payment_refund_required') {
          order.reconciliationStatus = 'resolved';
        }
        order.statusHistory.push({
          fulfillmentStatus: order.fulfillmentStatus,
          paymentStatus: order.paymentStatus,
          changedBy: actorId || null,
          note: allSecondaryResolved
            ? `Duplicate secondary capture refunded (${providerRefund.refundId}); all secondary captures resolved.`
            : `Duplicate secondary capture refunded (${providerRefund.refundId}); additional unresolved duplicate captures remain.`,
          changedAt: now,
        });
        await order.save({ session });

        return {
          status: 'SECONDARY_REFUND_PROCESSED',
          idempotentReplay: false,
          allSecondaryResolved,
          order: order.toObject(),
          payment: payment.toObject(),
        };
      }

      // Idempotent replay when already refunded
      if (payment.verificationStatus === 'refunded' && payment.refundStatus === 'processed') {
        if (eventAdded) {
          payment.processedWebhookEventIds = nextEventIds;
          await payment.save({ session });
        }
        return {
          status: 'ALREADY_REFUNDED',
          idempotentReplay: true,
          order: order.toObject(),
          payment: payment.toObject(),
        };
      }

      // Partial external refund on primary payment must NEVER be mistaken for a full refund!
      if (providerRefund.amount !== payment.amount) {
        if (eventAdded) {
          payment.processedWebhookEventIds = nextEventIds;
        }
        payment.reconciliationStatus = 'payment_state_uncertain';
        await payment.save({ session });

        order.reconciliationStatus = 'payment_state_uncertain';
        order.statusHistory.push({
          fulfillmentStatus: order.fulfillmentStatus,
          paymentStatus: order.paymentStatus,
          changedBy: actorId || null,
          note: `Partial external refund (${providerRefund.refundId}, ${providerRefund.amount}/${payment.amount} paise) detected; full refund status NOT applied.`,
          changedAt: now,
        });
        await order.save({ session });

        return {
          status: 'PARTIAL_REFUND_MANUAL_RECONCILIATION_REQUIRED',
          idempotentReplay: false,
          order: order.toObject(),
          payment: payment.toObject(),
        };
      }

      payment.refundId = providerRefund.refundId;
      payment.refundAmount = providerRefund.amount;
      payment.refundStatus = 'processed';
      payment.verificationStatus = 'refunded';
      payment.refundedAt = payment.refundedAt || now;
      if (
        payment.reconciliationStatus === 'late_payment_refund_required' ||
        payment.reconciliationStatus === 'payment_state_uncertain'
      ) {
        payment.reconciliationStatus = 'resolved';
      }
      payment.processedWebhookEventIds = nextEventIds;
      await payment.save({ session });

      // Update Order without EVER auto-restocking consumed ingredients or overwriting delivered history
      order.paymentStatus = 'refunded';
      if (order.fulfillmentStatus !== 'delivered' && order.fulfillmentStatus !== 'cancelled') {
        order.fulfillmentStatus = 'cancelled';
        order.cancelledAt = order.cancelledAt || now;
        order.cancellationReason = order.cancellationReason || 'Full refund processed';
      }
      if (
        order.reconciliationStatus === 'late_payment_refund_required' ||
        order.reconciliationStatus === 'payment_state_uncertain'
      ) {
        order.reconciliationStatus = 'resolved';
      }
      order.statusHistory.push({
        fulfillmentStatus: order.fulfillmentStatus,
        paymentStatus: 'refunded',
        changedBy: actorId || null,
        note: `Full refund processed (${providerRefund.refundId}); consumed inventory not auto-restocked.`,
        changedAt: now,
      });
      await order.save({ session });

      return {
        status: 'REFUNDED',
        idempotentReplay: false,
        order: order.toObject(),
        payment: payment.toObject(),
      };
    });

    if (
      txResult &&
      txResult.status === 'REFUNDED' &&
      txResult.idempotentReplay === false &&
      txResult.order &&
      txResult.payment &&
      commerceNotificationService &&
      typeof commerceNotificationService.notifyOrderRefunded === 'function'
    ) {
      try {
        commerceNotificationService.notifyOrderRefunded({
          order: txResult.order,
          payment: txResult.payment,
          refundedAt: now,
        });
      } catch {
        // Post-commit refund email failure must never affect committed refund state.
      }
    }

    return txResult;
  }

  /**
   * Controlled single full refund initiation for a verified payment.
   * - Establishes a durable atomic pre-call refund claim BEFORE invoking the provider
   *   so concurrent requests, retries, timeouts, and post-call DB failures cannot duplicate refunds.
   * - Blocks automated primary refunds when unresolved secondary duplicate captures exist.
   * - Single full refund scope only (explicitly rejects partial refunds).
   * - Never auto-restocks consumed ingredients or rewrites completed delivery history.
   */
  async function createControlledRefund({
    paymentId,
    amount = null,
    reason = 'controlled_full_refund',
    idempotencyKey = null,
    actorId = null,
    now = new Date(),
  }) {
    assertPaymentsActive();

    if (!paymentId || !mongoose.isValidObjectId(paymentId)) {
      throw new AppError(400, 'Valid paymentId is required.', { code: 'VALIDATION_ERROR' });
    }

    const cleanIdemKey =
      typeof idempotencyKey === 'string' && idempotencyKey.trim()
        ? idempotencyKey.trim().slice(0, 128)
        : null;

    const payment = await PaymentModel.findById(paymentId).lean();
    if (!payment) {
      throw new AppError(404, 'Payment record not found.', { code: 'PAYMENT_NOT_FOUND' });
    }
    const order = await OrderModel.findById(payment.order).lean();
    if (!order) {
      throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
    }

    // Block unsafe primary refund when unresolved duplicate secondary captures exist
    const hasUnresolvedSecondary =
      (Array.isArray(payment.secondaryCapturedPaymentIds) &&
        payment.secondaryCapturedPaymentIds.some((e) => e.refundStatus !== 'processed')) ||
      (payment.secondaryCaptureOverflowCount || 0) > 0;
    if (hasUnresolvedSecondary) {
      throw new AppError(
        409,
        'Payment has unresolved duplicate secondary captures; reconcile and refund duplicate captures before initiating an automated primary refund.',
        { code: 'DUPLICATE_CAPTURE_RECONCILIATION_REQUIRED' }
      );
    }

    // Idempotent replay / conflict check before claiming
    if (payment.verificationStatus === 'refunded' || payment.refundStatus === 'processed') {
      if (!cleanIdemKey || payment.refundIdempotencyKey === cleanIdemKey) {
        return {
          status: 'ALREADY_REFUNDED',
          idempotentReplay: true,
          order,
          payment,
        };
      }
      throw new AppError(409, 'This payment has already been refunded.', {
        code: 'ALREADY_REFUNDED',
      });
    }

    if (payment.refundStatus === 'pending') {
      if (!cleanIdemKey || payment.refundIdempotencyKey === cleanIdemKey) {
        return {
          status: 'REFUND_ALREADY_PENDING',
          idempotentReplay: true,
          order,
          payment,
        };
      }
      throw new AppError(409, 'A refund attempt is already in progress for this payment.', {
        code: 'REFUND_IN_PROGRESS',
      });
    }

    if (payment.verificationStatus !== 'verified' || !payment.gatewayPaymentId) {
      throw new AppError(409, 'Only verified captured payments can be refunded.', {
        code: 'PAYMENT_NOT_REFUNDABLE',
      });
    }

    const targetAmount = amount === null || amount === undefined ? payment.amount : amount;
    if (!Number.isInteger(targetAmount) || targetAmount !== payment.amount) {
      throw new AppError(
        400,
        'Step 24/25 supports a single full refund equal to the original payment amount only.',
        { code: 'PARTIAL_REFUND_NOT_SUPPORTED' }
      );
    }

    // Atomic durable pre-call claim prevents concurrent duplicate outbound refunds!
    const claimSentinel = `pending_refund:${String(payment._id)}`;
    const claimed = await PaymentModel.findOneAndUpdate(
      {
        _id: payment._id,
        verificationStatus: 'verified',
        refundStatus: { $in: ['none', 'failed'] },
      },
      {
        $set: {
          refundStatus: 'pending',
          refundId: claimSentinel,
          refundAmount: targetAmount,
          refundIdempotencyKey: cleanIdemKey,
        },
      },
      { returnDocument: 'after' }
    ).lean();

    if (!claimed) {
      const latest = await PaymentModel.findById(payment._id).lean();
      if (latest && (!cleanIdemKey || latest.refundIdempotencyKey === cleanIdemKey)) {
        return {
          status:
            latest.verificationStatus === 'refunded' || latest.refundStatus === 'processed'
              ? 'ALREADY_REFUNDED'
              : 'REFUND_ALREADY_PENDING',
          idempotentReplay: true,
          order,
          payment: latest,
        };
      }
      throw new AppError(409, 'Concurrent refund attempt already in progress for this payment.', {
        code: 'REFUND_IN_PROGRESS',
      });
    }

    // Outbound provider refund call strictly outside any MongoDB transaction
    let providerRefund;
    try {
      providerRefund = await resolvedAdapter.createRefund({
        gatewayPaymentId: payment.gatewayPaymentId,
        amount: targetAmount,
        receipt: order.orderNumber || String(order._id),
        notes: {
          orderId: String(order._id),
          reason: String(reason || 'controlled_full_refund').slice(0, 120),
          ...(cleanIdemKey ? { idempotencyKey: cleanIdemKey } : {}),
        },
      });
    } catch (providerErr) {
      const isAmbiguous =
        providerErr &&
        (providerErr.code === 'PROVIDER_TIMEOUT' ||
          providerErr.code === 'PROVIDER_NETWORK_ERROR' ||
          (providerErr.details && providerErr.details.ambiguousOutcome === true));

      if (isAmbiguous) {
        // Retain durable pending claim & mark payment_state_uncertain to block blind duplicate retries!
        await PaymentModel.updateOne(
          { _id: payment._id },
          {
            $set: {
              reconciliationStatus: 'payment_state_uncertain',
              failureCode: String(providerErr.code || 'REFUND_AMBIGUOUS').slice(0, 80),
              failureReason: String(providerErr.message || 'Ambiguous refund response').slice(0, 300),
            },
          }
        );
        await OrderModel.updateOne(
          { _id: order._id },
          { $set: { reconciliationStatus: 'payment_state_uncertain' } }
        );
      } else {
        // Conclusive provider 4xx reject -> release claim safely
        await PaymentModel.updateOne(
          { _id: payment._id, refundId: claimSentinel },
          {
            $set: {
              refundStatus: 'failed',
              refundId: null,
              refundAmount: 0,
              failureCode: String((providerErr && providerErr.code) || 'REFUND_REJECTED').slice(0, 80),
              failureReason: String((providerErr && providerErr.message) || 'Provider rejected refund').slice(
                0,
                300
              ),
            },
          }
        );
      }
      throw providerErr;
    }

    try {
      if (testHooks && typeof testHooks.afterProviderRefundCreatedBeforePersist === 'function') {
        await testHooks.afterProviderRefundCreatedBeforePersist({
          order,
          payment: claimed,
          providerRefund,
        });
      }

      if (providerRefund.status === 'processed') {
        return await applyProcessedRefundAtomic({
          paymentId: payment._id,
          gatewayPaymentId: payment.gatewayPaymentId,
          providerRefund,
          actorId,
          now,
        });
      }

      if (providerRefund.status === 'pending') {
        const updatedPayment = await PaymentModel.findByIdAndUpdate(
          payment._id,
          {
            $set: {
              refundId: providerRefund.refundId,
              refundAmount: providerRefund.amount,
              refundStatus: 'pending',
            },
          },
          { returnDocument: 'after' }
        ).lean();

        return {
          status: 'REFUND_PENDING',
          idempotentReplay: false,
          order,
          payment: updatedPayment,
        };
      }

      const failedPayment = await PaymentModel.findByIdAndUpdate(
        payment._id,
        {
          $set: {
            refundId: providerRefund.refundId || null,
            refundStatus: 'failed',
          },
        },
        { returnDocument: 'after' }
      ).lean();

      return {
        status: 'REFUND_FAILED',
        idempotentReplay: false,
        order,
        payment: failedPayment,
      };
    } catch (persistErr) {
      if (persistErr instanceof AppError) throw persistErr;
      // Local persistence failed AFTER provider created refund: retain durable pending claim!
      try {
        await PaymentModel.updateOne(
          { _id: payment._id },
          {
            $set: {
              reconciliationStatus: 'payment_state_uncertain',
              failureCode: 'REFUND_LOCAL_PERSISTENCE_FAILED',
              failureReason: 'Provider refund created, but local persistence failed; reconciliation required.',
            },
          }
        );
        await OrderModel.updateOne(
          { _id: order._id },
          { $set: { reconciliationStatus: 'payment_state_uncertain' } }
        );
      } catch {
        // Best-effort flagging
      }
      throw new AppError(
        500,
        'Provider refund was created, but local persistence failed. Reconciliation is required before retrying.',
        {
          code: 'REFUND_PERSISTENCE_RECONCILIATION_REQUIRED',
          details: {
            paymentId: String(payment._id),
            orderId: String(order._id),
            refundId: providerRefund ? providerRefund.refundId : null,
          },
        }
      );
    }
  }

  /**
   * Hardened client-reported payment dismissal/failure handler (POST /api/payments/fail).
   * Never treats browser dismissal as authoritative failure; inspects gateway-order-level state
   * via checkAuthoritativePaymentStatus and distinguishes all 6 outcomes accurately.
   */
  async function handleClientPaymentFailure({
    orderId,
    customerId,
    gatewayOrderId,
    reason = '',
    now = new Date(),
  }) {
    assertPaymentsActive();

    if (!orderId || !mongoose.isValidObjectId(orderId)) {
      throw new AppError(400, 'Valid orderId is required.', { code: 'VALIDATION_ERROR' });
    }
    const cleanGatewayOrderId = typeof gatewayOrderId === 'string' ? gatewayOrderId.trim() : '';
    if (!cleanGatewayOrderId) {
      throw new AppError(400, 'gatewayOrderId is required.', { code: 'VALIDATION_ERROR' });
    }

    const order = await OrderModel.findById(orderId).lean();
    if (!order) {
      throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
    }
    if (customerId && String(order.customer) !== String(customerId)) {
      throw new AppError(403, 'You do not have permission to update payment status for this order.', {
        code: 'FORBIDDEN',
      });
    }

    const payment = await PaymentModel.findOne({
      order: order._id,
      gateway: paymentConfig.provider,
      gatewayOrderId: cleanGatewayOrderId,
    }).lean();
    if (!payment || isPendingAttemptId(payment.gatewayOrderId)) {
      throw new AppError(400, 'Gateway order ID does not match a stored payment attempt for this order.', {
        code: 'GATEWAY_ORDER_MISMATCH',
      });
    }

    // Never overwrite an already verified or paid payment!
    if (
      payment.verificationStatus === 'verified' ||
      payment.verificationStatus === 'refunded' ||
      order.paymentStatus === 'paid' ||
      order.paymentStatus === 'refunded'
    ) {
      return {
        outcome: 'verified_capture',
        reservationReleased: false,
        reconciliationRequired: order.reconciliationStatus !== 'none' && order.reconciliationStatus !== 'resolved',
        order,
        payment,
      };
    }

    if (payment.verificationStatus === 'failed' && order.fulfillmentStatus === 'cancelled') {
      return {
        outcome: 'definitive_failure',
        idempotentReplay: true,
        reservationReleased: false,
        reconciliationRequired: false,
        order,
        payment,
      };
    }

    let authoritative;
    try {
      authoritative = await resolvedAdapter.checkAuthoritativePaymentStatus({
        gatewayOrderId: payment.gatewayOrderId,
      });
    } catch {
      await PaymentModel.updateOne(
        { _id: payment._id },
        { $set: { reconciliationStatus: 'payment_state_uncertain' } }
      );
      const updatedOrd = await OrderModel.findByIdAndUpdate(
        order._id,
        {
          $set: { reconciliationStatus: 'payment_state_uncertain' },
          $push: {
            statusHistory: {
              fulfillmentStatus: order.fulfillmentStatus,
              paymentStatus: order.paymentStatus,
              changedBy: customerId || null,
              note: 'Provider status lookup failed after client failure report; reservation retained pending reconciliation.',
              changedAt: now,
            },
          },
        },
        { returnDocument: 'after' }
      ).lean();
      const updatedPay = await PaymentModel.findById(payment._id).lean();
      return {
        outcome: 'unknown_provider_outcome',
        reservationReleased: false,
        reconciliationRequired: true,
        order: updatedOrd || order,
        payment: updatedPay || payment,
      };
    }

    if (authoritative.status === 'captured' && authoritative.payment) {
      const finalized = await finalizeCapturedPaymentAtomic({
        orderId: order._id,
        paymentId: payment._id,
        gatewayOrderId: payment.gatewayOrderId,
        providerPayment: authoritative.payment,
        signatureVerified: false,
        eventId: null,
        source: 'fail_reconciliation',
        actorId: customerId,
        now,
      });
      return {
        outcome: 'verified_capture',
        reservationReleased: false,
        latePaymentFlagged: Boolean(finalized.latePaymentFlagged),
        reconciliationRequired: Boolean(finalized.latePaymentFlagged),
        order: finalized.order,
        payment: finalized.payment,
      };
    }

    if (authoritative.status === 'authorized') {
      await PaymentModel.updateOne(
        { _id: payment._id },
        { $set: { reconciliationStatus: 'payment_state_uncertain' } }
      );
      const updatedOrd = await OrderModel.findByIdAndUpdate(
        order._id,
        {
          $set: { reconciliationStatus: 'payment_state_uncertain' },
          $push: {
            statusHistory: {
              fulfillmentStatus: order.fulfillmentStatus,
              paymentStatus: order.paymentStatus,
              changedBy: customerId || null,
              note: 'Payment is authorized but not yet captured at provider; reservation retained for reconciliation.',
              changedAt: now,
            },
          },
        },
        { returnDocument: 'after' }
      ).lean();
      const updatedPay = await PaymentModel.findById(payment._id).lean();
      return {
        outcome: 'authorized_uncaptured',
        reservationReleased: false,
        reconciliationRequired: true,
        order: updatedOrd || order,
        payment: updatedPay || payment,
      };
    }

    if (authoritative.status === 'created') {
      return {
        outcome: 'pending_payment',
        reservationReleased: false,
        reconciliationRequired: false,
        order,
        payment,
      };
    }

    if (authoritative.status === 'unpaid') {
      // Zero failed attempts at provider -> customer simply dismissed modal! Never treat as definitive failure.
      return {
        outcome: 'customer_dismissed',
        reservationReleased: false,
        reconciliationRequired: false,
        order,
        payment,
      };
    }

    // Definitive failure: ALL provider attempts on this gateway order failed, none captured/authorized/in-flight.
    const failedRes = await recordDefinitivePaymentFailureAtomic({
      gatewayOrderId: payment.gatewayOrderId,
      gatewayPaymentId: (authoritative.payment && authoritative.payment.gatewayPaymentId) || null,
      failureCode:
        (authoritative.payment && authoritative.payment.errorCode) || 'PAYMENT_FAILED',
      failureReason:
        (authoritative.payment && authoritative.payment.errorDescription) ||
        String(reason || 'Provider confirmed definitive payment failure.').slice(0, 300),
      eventId: null,
      now,
    });

    return {
      outcome: 'definitive_failure',
      idempotentReplay: Boolean(failedRes.idempotentReplay),
      reservationReleased: Boolean(failedRes.status === 'FAILED_AND_RELEASED'),
      reconciliationRequired: false,
      order: failedRes.order || order,
      payment: failedRes.payment || payment,
    };
  }

  /**
   * Safe customer unpaid order cancellation (POST /api/orders/:id/cancel).
   * Verifies ownership, unpaid awaiting_payment state, and authoritative absence of captured/in-flight payments.
   */
  async function cancelUnpaidOrderSafely({
    orderId,
    customerId,
    reason = 'customer_cancelled',
    now = new Date(),
  }) {
    if (!orderId || !mongoose.isValidObjectId(orderId)) {
      throw new AppError(400, 'Valid orderId is required.', { code: 'VALIDATION_ERROR' });
    }

    const order = await OrderModel.findById(orderId).lean();
    if (!order) {
      throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
    }
    if (customerId && String(order.customer) !== String(customerId)) {
      throw new AppError(403, 'You do not have permission to cancel this order.', {
        code: 'FORBIDDEN',
      });
    }

    // Repeated cancellation on already-cancelled unpaid order is idempotent (zero double stock release)
    if (
      order.fulfillmentStatus === 'cancelled' &&
      order.paymentStatus !== 'paid' &&
      order.paymentStatus !== 'refunded'
    ) {
      const existingRes = await ReservationModel.findOne({ order: order._id }).lean();
      return {
        idempotentReplay: true,
        reservationReleased: false,
        order,
        reservation: existingRes || null,
      };
    }

    if (order.paymentStatus === 'paid' || order.paymentStatus === 'refunded') {
      throw new AppError(409, 'Paid or refunded orders cannot be cancelled via customer unpaid cancellation.', {
        code: 'ORDER_ALREADY_PAID',
      });
    }

    if (order.fulfillmentStatus !== 'awaiting_payment') {
      throw new AppError(
        409,
        `Orders in status "${order.fulfillmentStatus}" cannot be cancelled.`,
        { code: 'INVALID_ORDER_TRANSITION' }
      );
    }

    if (order.reconciliationStatus === 'payment_state_uncertain') {
      throw new AppError(
        409,
        'Order payment state is currently uncertain and requires reconciliation before cancellation.',
        { code: 'PAYMENT_STATE_UNCERTAIN' }
      );
    }

    const payments = await PaymentModel.find({ order: order._id }).sort({ createdAt: -1 }).lean();
    const verifiedPayment = payments.find(
      (p) => p.verificationStatus === 'verified' || p.verificationStatus === 'refunded'
    );
    if (verifiedPayment) {
      throw new AppError(409, 'Order already has a verified payment and cannot be cancelled.', {
        code: 'ORDER_ALREADY_PAID',
      });
    }

    const pendingAttempt = payments.find(
      (p) =>
        p.verificationStatus === 'pending' ||
        p.reconciliationStatus === 'payment_state_uncertain' ||
        isPendingAttemptId(p.gatewayOrderId)
    );
    if (pendingAttempt) {
      throw new AppError(
        409,
        'An unresolved payment attempt exists for this order; reconciliation is required before cancellation.',
        { code: 'PAYMENT_STATE_UNCERTAIN' }
      );
    }

    const activeGatewayPayment = payments.find(
      (p) => p.verificationStatus === 'created' && !isPendingAttemptId(p.gatewayOrderId)
    );
    if (activeGatewayPayment) {
      // Must authoritatively prove no captured/authorized/in-flight payment exists before cancelling!
      if (!paymentConfig || !paymentConfig.enabled || !paymentConfig.valid || !resolvedAdapter) {
        throw new AppError(
          409,
          'Cannot safely cancel an order with an active gateway payment while payment verification is unavailable.',
          { code: 'PAYMENT_STATE_UNCERTAIN' }
        );
      }

      let authoritative;
      try {
        authoritative = await resolvedAdapter.checkAuthoritativePaymentStatus({
          gatewayOrderId: activeGatewayPayment.gatewayOrderId,
        });
      } catch {
        await PaymentModel.updateOne(
          { _id: activeGatewayPayment._id },
          { $set: { reconciliationStatus: 'payment_state_uncertain' } }
        );
        await OrderModel.updateOne(
          { _id: order._id },
          { $set: { reconciliationStatus: 'payment_state_uncertain' } }
        );
        throw new AppError(
          409,
          'Unable to verify payment status with provider; order flagged for reconciliation instead of cancelling.',
          { code: 'PAYMENT_STATE_UNCERTAIN' }
        );
      }

      if (authoritative.status === 'captured' && authoritative.payment) {
        await finalizeCapturedPaymentAtomic({
          orderId: order._id,
          paymentId: activeGatewayPayment._id,
          gatewayOrderId: activeGatewayPayment.gatewayOrderId,
          providerPayment: authoritative.payment,
          signatureVerified: false,
          eventId: null,
          source: 'cancel_reconciliation',
          actorId: customerId,
          now,
        });
        throw new AppError(409, 'Payment was already captured for this order; cancellation rejected.', {
          code: 'ORDER_ALREADY_PAID',
        });
      }

      if (authoritative.status === 'authorized' || authoritative.status === 'created') {
        await PaymentModel.updateOne(
          { _id: activeGatewayPayment._id },
          { $set: { reconciliationStatus: 'payment_state_uncertain' } }
        );
        await OrderModel.updateOne(
          { _id: order._id },
          { $set: { reconciliationStatus: 'payment_state_uncertain' } }
        );
        throw new AppError(
          409,
          'An authorized or in-flight payment exists at the provider; cancellation deferred pending reconciliation.',
          { code: 'PAYMENT_STATE_UNCERTAIN' }
        );
      }
    }

    const rel = await resvService.releaseReservationForOrder({
      orderId: order._id,
      reason: String(reason || 'customer_cancelled').slice(0, 200),
      markPaymentFailed: false,
      actorId: customerId,
      now,
    });

    if (activeGatewayPayment) {
      await PaymentModel.updateOne(
        { _id: activeGatewayPayment._id, verificationStatus: 'created' },
        {
          $set: {
            verificationStatus: 'failed',
            failedAt: now,
            failureCode: 'CUSTOMER_CANCELLED',
            failureReason: String(reason || 'Order cancelled by customer before payment.').slice(0, 300),
          },
        }
      );
    }

    if (
      rel &&
      !rel.idempotentReplay &&
      rel.order &&
      rel.order.fulfillmentStatus === 'cancelled' &&
      commerceNotificationService &&
      typeof commerceNotificationService.notifyOrderCancelled === 'function'
    ) {
      try {
        commerceNotificationService.notifyOrderCancelled({
          order: rel.order,
          cancellationCode: String(reason || 'customer_cancelled'),
          cancelledAt: now,
        });
      } catch {
        // Post-commit cancellation email failure must never affect committed cancellation.
      }
    }

    return {
      idempotentReplay: Boolean(rel.idempotentReplay),
      reservationReleased: Boolean(rel.released),
      order: rel.order,
      reservation: rel.reservation,
    };
  }

  return {
    assertPaymentsActive,
    getGatewayAdapter: () => resolvedAdapter,
    createGatewayOrderForOrder,
    verifyCheckoutPayment,
    finalizeCapturedPaymentAtomic,
    recordDefinitivePaymentFailureAtomic,
    applyProcessedRefundAtomic,
    createControlledRefund,
    handleClientPaymentFailure,
    cancelUnpaidOrderSafely,
  };
}

module.exports = {
  PENDING_ATTEMPT_PREFIX,
  appendBoundedEventId,
  createPaymentService,
};
