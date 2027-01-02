const mongoose = require('mongoose');
const AppError = require('../utils/appError');
const IngredientBase = require('../models/Ingredient');
const OrderBase = require('../models/Order');
const { computeRequiredIngredientQuantity, computeUnreservedStock } = require('../utils/inventoryAvailability');
const { loadCommerceConfig } = require('../config/commerce');

const TRUSTED_PAYMENT_SOURCE = 'verified_payment_workflow';

function isTransientTxError(err) {
  if (!err) return false;
  if (typeof err.hasErrorLabel === 'function') {
    if (
      err.hasErrorLabel('TransientTransactionError') ||
      err.hasErrorLabel('UnknownTransactionCommitResult')
    ) {
      return true;
    }
  }
  return err.code === 112; // WriteConflict
}

async function runWithTransactionRetry(conn, fn, maxAttempts = 4) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const session = await conn.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        result = await fn(session);
      });
      return result;
    } catch (err) {
      lastErr = err;
      if (isTransientTxError(err) && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 25 * attempt));
        continue;
      }
      throw err;
    } finally {
      await session.endSession();
    }
  }
  throw lastErr;
}

/**
 * Aggregates total integer ingredient units required across an entire priced cart.
 *
 * Rounding rule (aligned with Step 17/18 inventoryAvailability.js):
 * - For each ingredient in each cart line:
 *     perUnitRequired = Math.ceil(recipeQuantity * recipeMultiplier)
 *     lineRequired    = perUnitRequired * itemQuantity
 * - Totals are then summed across cart lines sharing the same canonical ingredient ObjectId.
 * - Untracked products (empty recipeRequirements) contribute zero reservations.
 * - Output is deterministically sorted ascending by canonical lowercase ingredientId
 *   to prevent cross-transaction lock-order deadlocks.
 */
function aggregateCartIngredientRequirements(pricedLines = []) {
  const totalsById = new Map();

  for (const line of pricedLines) {
    if (!line || !Array.isArray(line.recipeRequirements) || line.recipeRequirements.length === 0) {
      continue;
    }
    const itemQuantity = Number(line.quantity);
    if (!Number.isInteger(itemQuantity) || itemQuantity < 1) {
      throw new AppError(400, 'Invalid cart line quantity during inventory aggregation.', {
        code: 'VALIDATION_ERROR',
      });
    }
    const recipeMultiplier = Number(line.recipeMultiplierSnapshot || 1);

    for (const reqItem of line.recipeRequirements) {
      const ingId = String(reqItem.ingredientId || '').trim().toLowerCase();
      if (!ingId) continue;

      const perUnitRequired = computeRequiredIngredientQuantity(
        reqItem.baseQuantity,
        recipeMultiplier
      );
      if (perUnitRequired < 1) continue;

      const lineRequired = perUnitRequired * itemQuantity;
      if (!Number.isSafeInteger(lineRequired) || lineRequired < 1) {
        throw new AppError(400, 'Inventory requirement overflow detected.', {
          code: 'QUANTITY_OVERFLOW',
        });
      }

      const prev = totalsById.get(ingId) || 0;
      const next = prev + lineRequired;
      if (!Number.isSafeInteger(next)) {
        throw new AppError(400, 'Aggregated inventory requirement overflow detected.', {
          code: 'QUANTITY_OVERFLOW',
        });
      }
      totalsById.set(ingId, next);
    }
  }

  return Array.from(totalsById.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([ingredientId, quantity]) => ({ ingredientId, quantity }));
}

function buildMovementKey(operation, orderId, ingredientId) {
  return `resv:${operation}:${String(orderId)}:${String(ingredientId).toLowerCase()}`;
}

function createReservationService({
  OrderModel,
  IngredientModel,
  ReservationModel,
  StockMovementModel,
  PaymentModel = null,
  commerceConfig = loadCommerceConfig(),
  commerceNotificationService = null,
  testHooks = null,
}) {
  const conn = OrderModel.db || mongoose.connection;

  /**
   * Reserves aggregated ingredients inside an active MongoDB replica-set transaction.
   * Never modifies lastLowStockAlertAt. Aborts the full transaction if ANY ingredient
   * lacks sufficient unreserved stock (zero partial reservations).
   */
  async function reserveIngredientsInSession({
    session,
    orderId,
    aggregatedRequirements,
    expiresAt,
    actorId = null,
  }) {
    if (!Array.isArray(aggregatedRequirements) || aggregatedRequirements.length === 0) {
      return { reservation: null, movements: [] };
    }

    const sorted = [...aggregatedRequirements].sort((a, b) =>
      a.ingredientId < b.ingredientId ? -1 : a.ingredientId > b.ingredientId ? 1 : 0
    );

    const unavailableIngredientIds = [];
    const movementsToInsert = [];

    for (const reqItem of sorted) {
      const { ingredientId, quantity } = reqItem;
      const updated = await IngredientModel.findOneAndUpdate(
        {
          _id: ingredientId,
          isActive: true,
          $expr: {
            $gte: [{ $subtract: ['$availableStock', '$reservedStock'] }, quantity],
          },
        },
        {
          $inc: { reservedStock: quantity },
        },
        {
          returnDocument: 'after',
          session,
        }
      );

      if (!updated) {
        unavailableIngredientIds.push(ingredientId);
        continue;
      }

      const nextAlert = IngredientBase.computeStockAlertState(
        updated.availableStock,
        updated.reservedStock,
        updated.lowStockThreshold
      );
      if (updated.stockAlertState !== nextAlert) {
        await IngredientModel.updateOne(
          { _id: updated._id },
          { $set: { stockAlertState: nextAlert } },
          { session }
        );
      }

      movementsToInsert.push({
        ingredient: updated._id,
        order: orderId,
        movementType: 'reserve',
        quantity,
        actor: actorId || null,
        reason: 'Order checkout inventory reservation',
        idempotencyKey: buildMovementKey('hold', orderId, ingredientId),
      });
    }

    if (unavailableIngredientIds.length > 0) {
      throw new AppError(
        409,
        'One or more required ingredients do not have sufficient unreserved stock.',
        {
          code: 'OUT_OF_STOCK',
          details: {
            unavailableIngredientIds,
          },
        }
      );
    }

    const [reservation] = await ReservationModel.create(
      [
        {
          order: orderId,
          items: sorted.map((r) => ({
            ingredient: r.ingredientId,
            quantity: r.quantity,
          })),
          expiresAt,
          status: 'active',
        },
      ],
      { session }
    );

    const movements = await StockMovementModel.create(movementsToInsert, { session, ordered: true });

    if (testHooks && typeof testHooks.afterReserveBeforeCommit === 'function') {
      await testHooks.afterReserveBeforeCommit({ orderId, reservation, movements, session });
    }

    return { reservation, movements };
  }

  /**
   * Internal transactional release helper (used by cancellation, confirmed failure, and expiration).
   */
  async function releaseReservationInSession({
    session,
    orderId,
    reason,
    markPaymentFailed = false,
    actorId = null,
    now = new Date(),
  }) {
    const order = await OrderModel.findById(orderId).session(session);
    if (!order) {
      throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
    }

    const reservation = await ReservationModel.findOne({ order: order._id }).session(session);

    // Never release or cancel a paid / consumed order via unpaid release path.
    if (order.paymentStatus === 'paid' || (reservation && reservation.status === 'consumed')) {
      throw new AppError(
        409,
        'Cannot release reservation or cancel an order that has already been paid and consumed.',
        { code: 'ORDER_ALREADY_PAID' }
      );
    }

    // Idempotent replay when already cancelled and reservation already released (or untracked).
    if (
      order.fulfillmentStatus === 'cancelled' &&
      (!reservation || reservation.status === 'released')
    ) {
      return {
        idempotentReplay: true,
        released: false,
        order: order.toObject(),
        reservation: reservation ? reservation.toObject() : null,
      };
    }

    let updatedReservation = reservation;
    let releasedTrackedStock = false;

    if (reservation && reservation.status === 'active') {
      const transitioned = await ReservationModel.findOneAndUpdate(
        { _id: reservation._id, order: order._id, status: 'active' },
        {
          $set: {
            status: 'released',
            releasedAt: now,
            releaseReason: String(reason || 'reservation_released').slice(0, 200),
          },
        },
        { returnDocument: 'after', session }
      );

      if (!transitioned) {
        throw new AppError(409, 'Reservation state changed concurrently; retry safely.', {
          code: 'RESERVATION_CONFLICT',
        });
      }

      updatedReservation = transitioned;
      releasedTrackedStock = true;

      const sortedItems = [...transitioned.items].sort((a, b) =>
        String(a.ingredient) < String(b.ingredient) ? -1 : 1
      );

      for (const item of sortedItems) {
        const ingId = String(item.ingredient);
        const qty = item.quantity;

        const updatedIng = await IngredientModel.findOneAndUpdate(
          {
            _id: item.ingredient,
            reservedStock: { $gte: qty },
          },
          {
            $inc: { reservedStock: -qty },
          },
          { returnDocument: 'after', session }
        );

        if (!updatedIng) {
          throw new AppError(
            500,
            'Inventory invariant violation: reservedStock lower than active reservation quantity.',
            { code: 'INVENTORY_INVARIANT_ERROR' }
          );
        }

        const nextAlert = IngredientBase.computeStockAlertState(
          updatedIng.availableStock,
          updatedIng.reservedStock,
          updatedIng.lowStockThreshold
        );
        if (updatedIng.stockAlertState !== nextAlert) {
          await IngredientModel.updateOne(
            { _id: updatedIng._id },
            { $set: { stockAlertState: nextAlert } },
            { session }
          );
        }

        const idemKey = buildMovementKey('release', order._id, ingId);
        const existingMove = await StockMovementModel.findOne({ idempotencyKey: idemKey }).session(
          session
        );
        if (!existingMove) {
          await StockMovementModel.create(
            [
              {
                ingredient: item.ingredient,
                order: order._id,
                movementType: 'release',
                quantity: qty,
                actor: actorId || null,
                reason: String(reason || 'Reservation released').slice(0, 300),
                idempotencyKey: idemKey,
              },
            ],
            { session }
          );
        }
      }
    }

    const nextPaymentStatus =
      markPaymentFailed && order.paymentStatus === 'pending' ? 'failed' : order.paymentStatus;

    order.paymentStatus = nextPaymentStatus;
    order.fulfillmentStatus = 'cancelled';
    order.cancelledAt = order.cancelledAt || now;
    order.cancellationReason = String(reason || 'Order cancelled').slice(0, 300);
    order.statusHistory.push({
      fulfillmentStatus: 'cancelled',
      paymentStatus: nextPaymentStatus,
      changedBy: actorId || null,
      note: String(reason || 'Reservation released and order cancelled').slice(0, 300),
      changedAt: now,
    });
    await order.save({ session });

    if (testHooks && typeof testHooks.afterReleaseBeforeCommit === 'function') {
      await testHooks.afterReleaseBeforeCommit({ order, reservation: updatedReservation, session });
    }

    return {
      idempotentReplay: false,
      released: releasedTrackedStock,
      order: order.toObject(),
      reservation: updatedReservation ? updatedReservation.toObject() : null,
    };
  }

  async function releaseReservationForOrder({
    orderId,
    reason = 'order_cancelled',
    markPaymentFailed = false,
    actorId = null,
    now = new Date(),
  }) {
    return runWithTransactionRetry(conn, (session) =>
      releaseReservationInSession({
        session,
        orderId,
        reason,
        markPaymentFailed,
        actorId,
        now,
      })
    );
  }

  /**
   * Session-aware atomic consumption helper (allows paymentService to finalize Payment,
   * Order, Reservation, Ingredient, and StockMovement inside ONE single MongoDB transaction
   * with zero nested transactions).
   *
   * Unified Expiration Boundary Policy (Section 12):
   * - Strictly BEFORE expiration (`now.getTime() < expiresAt.getTime()`) -> eligible to consume.
   * - AT or AFTER expiration (`now.getTime() >= expiresAt.getTime()`) -> EXPIRED (late capture ->
   *   `late_payment_refund_required`, matches sweeper query `expiresAt: { $lte: now }`).
   */
  async function consumeReservationInSession({
    session,
    orderId,
    paymentVerificationContext,
    actorId = null,
    now = new Date(),
  }) {
    if (
      !paymentVerificationContext ||
      paymentVerificationContext.verified !== true ||
      paymentVerificationContext.trustedSource !== TRUSTED_PAYMENT_SOURCE ||
      typeof paymentVerificationContext.gatewayPaymentId !== 'string' ||
      paymentVerificationContext.gatewayPaymentId.trim().length < 3 ||
      !Number.isInteger(paymentVerificationContext.verifiedAmount)
    ) {
      throw new AppError(
        403,
        'Reservation consumption requires a trusted verified-payment precondition.',
        { code: 'PAYMENT_VERIFICATION_REQUIRED' }
      );
    }

    const order = await OrderModel.findById(orderId).session(session);
    if (!order) {
      throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
    }

    if (paymentVerificationContext.verifiedAmount !== order.totalAmount) {
      throw new AppError(
        409,
        'Verified payment amount does not match authoritative order total.',
        { code: 'AMOUNT_MISMATCH' }
      );
    }

    const reservation = await ReservationModel.findOne({ order: order._id }).session(session);

    // Idempotent replay: order already paid & reservation already consumed (or untracked order already paid).
    if (
      order.paymentStatus === 'paid' &&
      order.fulfillmentStatus !== 'cancelled' &&
      (!reservation || reservation.status === 'consumed')
    ) {
      return {
        status: 'CONSUMED',
        idempotentReplay: true,
        latePaymentFlagged: false,
        order: order.toObject(),
        reservation: reservation ? reservation.toObject() : null,
      };
    }

    // Unified exact-boundary check: `now >= expiresAt` is expired (aligned with sweeper `$lte`).
    const isExpiredByOrderDeadline = Boolean(
      order.paymentExpiresAt && now.getTime() >= new Date(order.paymentExpiresAt).getTime()
    );
    const isExpiredByReservationDeadline = Boolean(
      reservation && reservation.expiresAt && now.getTime() >= new Date(reservation.expiresAt).getTime()
    );
    const isCancelledOrReleased =
      order.fulfillmentStatus === 'cancelled' ||
      (reservation && reservation.status === 'released');

    // Decision D-06: Late payment at/after expiration or cancellation -> NEVER enter kitchen or resurrect!
    if (isCancelledOrReleased || isExpiredByOrderDeadline || isExpiredByReservationDeadline) {
      let updatedRes = reservation;

      if (reservation && reservation.status === 'active') {
        const releaseRes = await releaseReservationInSession({
          session,
          orderId: order._id,
          reason: 'late_payment_after_expiration_release',
          markPaymentFailed: false,
          actorId,
          now,
        });
        updatedRes = releaseRes.reservation;
      }

      const freshOrder = await OrderModel.findById(order._id).session(session);
      freshOrder.paymentStatus = 'paid';
      freshOrder.fulfillmentStatus = 'cancelled';
      freshOrder.cancelledAt = freshOrder.cancelledAt || now;
      freshOrder.cancellationReason =
        freshOrder.cancellationReason || 'Payment arrived after reservation expiration';
      freshOrder.reconciliationStatus = 'late_payment_refund_required';
      freshOrder.statusHistory.push({
        fulfillmentStatus: 'cancelled',
        paymentStatus: 'paid',
        changedBy: actorId || null,
        note: 'Late verified payment received after expiration/cancellation; flagged for refund reconciliation.',
        changedAt: now,
      });
      await freshOrder.save({ session });

      return {
        status: 'LATE_PAYMENT_REFUND_REQUIRED',
        idempotentReplay: false,
        latePaymentFlagged: true,
        order: freshOrder.toObject(),
        reservation: updatedRes
          ? typeof updatedRes.toObject === 'function'
            ? updatedRes.toObject()
            : updatedRes
          : null,
      };
    }

    // Guard: only unpaid awaiting_payment orders may transition to paid / order_received
    if (order.fulfillmentStatus !== 'awaiting_payment') {
      throw new AppError(
        409,
        `Cannot consume reservation for order in fulfillmentStatus "${order.fulfillmentStatus}".`,
        { code: 'INVALID_ORDER_TRANSITION' }
      );
    }

    let updatedReservation = reservation;
    if (reservation) {
      const transitioned = await ReservationModel.findOneAndUpdate(
        {
          _id: reservation._id,
          order: order._id,
          status: 'active',
          expiresAt: { $gt: now },
        },
        {
          $set: {
            status: 'consumed',
            consumedAt: now,
          },
        },
        { returnDocument: 'after', session }
      );

      if (!transitioned) {
        throw new AppError(
          409,
          'Reservation could not be consumed because it is no longer active or has expired.',
          { code: 'RESERVATION_CONFLICT' }
        );
      }

      updatedReservation = transitioned;

      const sortedItems = [...transitioned.items].sort((a, b) =>
        String(a.ingredient) < String(b.ingredient) ? -1 : 1
      );

      for (const item of sortedItems) {
        const ingId = String(item.ingredient);
        const qty = item.quantity;

        const updatedIng = await IngredientModel.findOneAndUpdate(
          {
            _id: item.ingredient,
            availableStock: { $gte: qty },
            reservedStock: { $gte: qty },
          },
          {
            $inc: {
              availableStock: -qty,
              reservedStock: -qty,
            },
          },
          { returnDocument: 'after', session }
        );

        if (!updatedIng) {
          throw new AppError(
            500,
            'Inventory invariant violation while consuming reservation.',
            { code: 'INVENTORY_INVARIANT_ERROR' }
          );
        }

        const nextAlert = IngredientBase.computeStockAlertState(
          updatedIng.availableStock,
          updatedIng.reservedStock,
          updatedIng.lowStockThreshold
        );
        if (updatedIng.stockAlertState !== nextAlert) {
          await IngredientModel.updateOne(
            { _id: updatedIng._id },
            { $set: { stockAlertState: nextAlert } },
            { session }
          );
        }

        const idemKey = buildMovementKey('consume', order._id, ingId);
        const existingMove = await StockMovementModel.findOne({ idempotencyKey: idemKey }).session(
          session
        );
        if (!existingMove) {
          await StockMovementModel.create(
            [
              {
                ingredient: item.ingredient,
                order: order._id,
                movementType: 'consume',
                quantity: qty,
                actor: actorId || null,
                reason: 'Order payment verified; reserved inventory consumed',
                idempotencyKey: idemKey,
              },
            ],
            { session }
          );
        }
      }
    }

    order.paymentStatus = 'paid';
    order.fulfillmentStatus = 'order_received';
    order.statusHistory.push({
      fulfillmentStatus: 'order_received',
      paymentStatus: 'paid',
      changedBy: actorId || null,
      note: 'Verified payment confirmed; order received for kitchen fulfillment.',
      changedAt: now,
    });
    await order.save({ session });

    if (testHooks && typeof testHooks.afterConsumeBeforeCommit === 'function') {
      await testHooks.afterConsumeBeforeCommit({
        order,
        reservation: updatedReservation,
        session,
      });
    }

    return {
      status: 'CONSUMED',
      idempotentReplay: false,
      latePaymentFlagged: false,
      order: order.toObject(),
      reservation: updatedReservation ? updatedReservation.toObject() : null,
    };
  }

  async function consumeReservationForVerifiedPayment({
    orderId,
    paymentVerificationContext,
    actorId = null,
    now = new Date(),
  }) {
    if (
      !paymentVerificationContext ||
      paymentVerificationContext.verified !== true ||
      paymentVerificationContext.trustedSource !== TRUSTED_PAYMENT_SOURCE ||
      typeof paymentVerificationContext.gatewayPaymentId !== 'string' ||
      paymentVerificationContext.gatewayPaymentId.trim().length < 3 ||
      !Number.isInteger(paymentVerificationContext.verifiedAmount)
    ) {
      throw new AppError(
        403,
        'Reservation consumption requires a trusted verified-payment precondition.',
        { code: 'PAYMENT_VERIFICATION_REQUIRED' }
      );
    }

    return runWithTransactionRetry(conn, (session) =>
      consumeReservationInSession({
        session,
        orderId,
        paymentVerificationContext,
        actorId,
        now,
      })
    );
  }

  /**
   * Bounded internal expiration sweep service (never auto-scheduled in Step 23).
   * - Sweeps expired active Reservations oldest-first using `{ status: 1, expiresAt: 1 }`.
   * - Also sweeps expired unpaid orders containing ONLY untracked products (no Reservation doc)
   *   using `Order.paymentExpiresAt`.
   * - If an in-flight Payment record exists and its status cannot be safely proven unpaid/failed,
   *   defers automatic release and flags `reconciliationStatus: 'payment_state_uncertain'`.
   */
  async function sweepExpiredUnpaidOrders({
    batchSize = commerceConfig.defaultSweepBatchSize,
    now = new Date(),
    paymentStateChecker = null,
  } = {}) {
    const safeBatch = Math.max(
      1,
      Math.min(
        commerceConfig.maxSweepBatchSize,
        Number.isInteger(batchSize) ? batchSize : commerceConfig.defaultSweepBatchSize
      )
    );

    const summary = {
      checkedAt: now.toISOString(),
      batchSize: safeBatch,
      sweptTrackedCount: 0,
      sweptUntrackedCount: 0,
      deferredForReconciliationCount: 0,
      skippedAlreadyHandledCount: 0,
      failedCount: 0,
      releasedOrderIds: [],
      deferredOrderIds: [],
      errors: [],
    };

    // 1. Collect candidate expired tracked reservations (oldest first, indexed)
    const expiredReservations = await ReservationModel.find({
      status: 'active',
      expiresAt: { $lte: now },
    })
      .sort({ expiresAt: 1 })
      .limit(safeBatch)
      .select('_id order expiresAt')
      .lean();

    const handledOrderIds = new Set();
    let remainingBudget = safeBatch;

    async function processExpiredOrderCandidate(orderId, isTracked) {
      const idStr = String(orderId);
      if (handledOrderIds.has(idStr) || remainingBudget <= 0) return;
      handledOrderIds.add(idStr);
      remainingBudget -= 1;

      try {
        // Inspect in-flight payment attempts BEFORE releasing stock
        if (PaymentModel) {
          const inflightPayment = await PaymentModel.findOne({
            order: orderId,
            verificationStatus: { $in: ['created', 'pending'] },
          })
            .sort({ createdAt: -1 })
            .lean();

          if (inflightPayment) {
            let resolvedState = 'uncertain';
            if (typeof paymentStateChecker === 'function') {
              try {
                resolvedState = await paymentStateChecker({
                  orderId: idStr,
                  payment: inflightPayment,
                });
              } catch {
                resolvedState = 'uncertain';
              }
            }

            if (resolvedState !== 'unpaid' && resolvedState !== 'failed') {
              // Defer automatic release & flag reconciliation instead of inventing a failure!
              await runWithTransactionRetry(conn, async (session) => {
                const ord = await OrderModel.findById(orderId).session(session);
                if (!ord || ord.fulfillmentStatus !== 'awaiting_payment' || ord.paymentStatus !== 'pending') {
                  return;
                }
                if (ord.reconciliationStatus !== 'payment_state_uncertain') {
                  ord.reconciliationStatus = 'payment_state_uncertain';
                  ord.statusHistory.push({
                    fulfillmentStatus: ord.fulfillmentStatus,
                    paymentStatus: ord.paymentStatus,
                    changedBy: null,
                    note: 'Expiration sweep deferred release due to uncertain in-flight payment attempt.',
                    changedAt: now,
                  });
                  await ord.save({ session });
                }
                await PaymentModel.updateOne(
                  { _id: inflightPayment._id },
                  { $set: { reconciliationStatus: 'payment_state_uncertain' } },
                  { session }
                );
              });

              summary.deferredForReconciliationCount += 1;
              summary.deferredOrderIds.push(idStr);
              return;
            }
          }
        }

        const outcome = await runWithTransactionRetry(conn, async (session) => {
          const freshOrder = await OrderModel.findById(orderId).session(session);
          if (!freshOrder) {
            return { skipped: true };
          }
          if (
            freshOrder.paymentStatus !== 'pending' ||
            freshOrder.fulfillmentStatus !== 'awaiting_payment'
          ) {
            return { skipped: true };
          }
          if (
            freshOrder.paymentExpiresAt &&
            new Date(freshOrder.paymentExpiresAt).getTime() > now.getTime()
          ) {
            return { skipped: true };
          }
          if (isTracked) {
            const freshRes = await ReservationModel.findOne({ order: orderId }).session(session);
            if (!freshRes || freshRes.status !== 'active' || new Date(freshRes.expiresAt).getTime() > now.getTime()) {
              return { skipped: true };
            }
          }

          const rel = await releaseReservationInSession({
            session,
            orderId,
            reason: 'expired_unpaid_timeout',
            markPaymentFailed: false,
            actorId: null,
            now,
          });
          return { skipped: rel.idempotentReplay, rel };
        });

        if (outcome.skipped) {
          summary.skippedAlreadyHandledCount += 1;
        } else {
          if (isTracked) summary.sweptTrackedCount += 1;
          else summary.sweptUntrackedCount += 1;
          summary.releasedOrderIds.push(idStr);

          if (
            outcome.rel &&
            !outcome.rel.idempotentReplay &&
            outcome.rel.order &&
            commerceNotificationService &&
            typeof commerceNotificationService.notifyOrderCancelled === 'function'
          ) {
            try {
              commerceNotificationService.notifyOrderCancelled({
                order: outcome.rel.order,
                cancellationCode: 'expired_unpaid_timeout',
                cancelledAt: now,
              });
            } catch {
              // Post-commit email failure must never affect completed expiration sweep.
            }
          }
        }
      } catch (err) {
        if (err && (err.code === 'ORDER_ALREADY_PAID' || err.code === 'RESERVATION_CONFLICT')) {
          summary.skippedAlreadyHandledCount += 1;
        } else {
          summary.failedCount += 1;
          summary.errors.push({
            orderId: idStr,
            code: (err && err.code) || 'SWEEP_ERROR',
          });
        }
      }
    }

    for (const resDoc of expiredReservations) {
      await processExpiredOrderCandidate(resDoc.order, true);
    }

    // 2. Also sweep expired unpaid orders containing ONLY untracked items (no Reservation doc)
    if (remainingBudget > 0) {
      const expiredUnpaidOrders = await OrderModel.find({
        fulfillmentStatus: 'awaiting_payment',
        paymentStatus: 'pending',
        paymentExpiresAt: { $ne: null, $lte: now },
        reconciliationStatus: { $ne: 'payment_state_uncertain' },
      })
        .sort({ paymentExpiresAt: 1 })
        .limit(remainingBudget)
        .select('_id')
        .lean();

      for (const ord of expiredUnpaidOrders) {
        if (handledOrderIds.has(String(ord._id))) continue;
        const hasRes = await ReservationModel.exists({ order: ord._id });
        if (!hasRes) {
          await processExpiredOrderCandidate(ord._id, false);
        }
      }
    }

    return summary;
  }

  return {
    aggregateCartIngredientRequirements,
    reserveIngredientsInSession,
    consumeReservationInSession,
    releaseReservationInSession,
    consumeReservationForVerifiedPayment,
    releaseReservationForOrder,
    sweepExpiredUnpaidOrders,
    computeUnreservedStock,
  };
}

module.exports = {
  TRUSTED_PAYMENT_SOURCE,
  aggregateCartIngredientRequirements,
  buildMovementKey,
  runWithTransactionRetry,
  createReservationService,
};
