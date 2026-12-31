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

    return runWithTransactionRetry(conn, async (session) => {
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
        if (
          !alreadyRecordedSecondary &&
          (payment.secondaryCapturedPaymentIds || []).length <
            PaymentBase.MAX_SECONDARY_CAPTURED_PAYMENTS
        ) {
          payment.secondaryCapturedPaymentIds.push({
            paymentId: providerPayment.gatewayPaymentId,
            amount: providerPayment.amount,
            currency: providerPayment.currency,
            detectedAt: now,
            source: String(source || 'webhook').slice(0, 40),
          });
        }
        payment.reconciliationStatus = 'duplicate_payment_refund_required';
        await payment.save({ session });

        if (!alreadyRecordedSecondary || order.reconciliationStatus !== 'duplicate_payment_refund_required') {
          order.reconciliationStatus = 'duplicate_payment_refund_required';
          order.statusHistory.push({
            fulfillmentStatus: order.fulfillmentStatus,
            paymentStatus: order.paymentStatus,
            changedBy: actorId || null,
            note: `Duplicate captured payment detected (${providerPayment.gatewayPaymentId}); flagged for refund reconciliation without double-consuming inventory.`,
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
    return runWithTransactionRetry(conn, async (session) => {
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

    return runWithTransactionRetry(conn, async (session) => {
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

      // Refunding a duplicate secondary capture resolves duplicate_payment_refund_required
      // without changing the order's primary paid/fulfillment state or inventory.
      if (isSecondaryCaptureRefund) {
        if (eventAdded) {
          payment.processedWebhookEventIds = nextEventIds;
        }
        if (payment.reconciliationStatus === 'duplicate_payment_refund_required') {
          payment.reconciliationStatus = 'resolved';
        }
        await payment.save({ session });

        if (order.reconciliationStatus === 'duplicate_payment_refund_required') {
          order.reconciliationStatus = 'resolved';
          order.statusHistory.push({
            fulfillmentStatus: order.fulfillmentStatus,
            paymentStatus: order.paymentStatus,
            changedBy: actorId || null,
            note: `Duplicate secondary capture refunded (${providerRefund.refundId}); primary paid order preserved.`,
            changedAt: now,
          });
          await order.save({ session });
        }

        return {
          status: 'SECONDARY_REFUND_PROCESSED',
          idempotentReplay: !eventAdded && payment.reconciliationStatus === 'resolved',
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

      if (providerRefund.amount !== payment.amount) {
        throw new AppError(
          400,
          'Step 24 supports a single full refund matching the original captured payment amount only.',
          { code: 'PARTIAL_REFUND_NOT_SUPPORTED' }
        );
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
  }

  /**
   * Controlled single full refund initiation for a verified payment.
   * - Single full refund scope only (explicitly rejects partial refunds in Step 24).
   * - Prevents duplicate provider refund calls when a refund is already pending or processed.
   * - Never auto-restocks consumed ingredients or rewrites completed delivery history.
   */
  async function createControlledRefund({
    paymentId,
    amount = null,
    reason = 'controlled_full_refund',
    actorId = null,
    now = new Date(),
  }) {
    assertPaymentsActive();

    if (!paymentId || !mongoose.isValidObjectId(paymentId)) {
      throw new AppError(400, 'Valid paymentId is required.', { code: 'VALIDATION_ERROR' });
    }

    const payment = await PaymentModel.findById(paymentId).lean();
    if (!payment) {
      throw new AppError(404, 'Payment record not found.', { code: 'PAYMENT_NOT_FOUND' });
    }
    const order = await OrderModel.findById(payment.order).lean();
    if (!order) {
      throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
    }

    // Idempotent duplicate prevention: never trigger a second refund when pending or processed
    if (
      payment.refundId &&
      (payment.refundStatus === 'pending' ||
        payment.refundStatus === 'processed' ||
        payment.verificationStatus === 'refunded')
    ) {
      return {
        status:
          payment.refundStatus === 'processed' || payment.verificationStatus === 'refunded'
            ? 'ALREADY_REFUNDED'
            : 'REFUND_ALREADY_PENDING',
        idempotentReplay: true,
        order,
        payment,
      };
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
        'Step 24 supports a single full refund equal to the original payment amount only.',
        { code: 'PARTIAL_REFUND_NOT_SUPPORTED' }
      );
    }

    let providerRefund;
    try {
      providerRefund = await resolvedAdapter.createRefund({
        gatewayPaymentId: payment.gatewayPaymentId,
        amount: targetAmount,
        receipt: order.orderNumber || String(order._id),
        notes: {
          orderId: String(order._id),
          reason: String(reason || 'controlled_full_refund').slice(0, 120),
        },
      });
    } catch (providerErr) {
      const isAmbiguous =
        providerErr &&
        (providerErr.code === 'PROVIDER_TIMEOUT' ||
          providerErr.code === 'PROVIDER_NETWORK_ERROR' ||
          (providerErr.details && providerErr.details.ambiguousOutcome === true));
      if (isAmbiguous) {
        await PaymentModel.updateOne(
          { _id: payment._id },
          { $set: { reconciliationStatus: 'payment_state_uncertain' } }
        );
        await OrderModel.updateOne(
          { _id: order._id },
          { $set: { reconciliationStatus: 'payment_state_uncertain' } }
        );
      }
      throw providerErr;
    }

    if (providerRefund.status === 'processed') {
      return applyProcessedRefundAtomic({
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
          refundId: providerRefund.refundId || payment.refundId,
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
  };
}

module.exports = {
  PENDING_ATTEMPT_PREFIX,
  appendBoundedEventId,
  createPaymentService,
};
