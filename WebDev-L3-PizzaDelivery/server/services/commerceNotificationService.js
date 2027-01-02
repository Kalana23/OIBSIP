const IngredientBase = require('../models/Ingredient');
const { DEFAULT_LOW_STOCK_COOLDOWN_HOURS, normalizeRecipientAddress } = require('../config/email');

const FULFILLMENT_EMAIL_STATUSES = Object.freeze([
  'in_kitchen',
  'sent_to_delivery',
  'delivered',
]);

/**
 * Post-Commit Commerce & Low-Stock Email Notification Coordinator (Phase 05 — Step 28).
 *
 * Mandatory safety guarantees:
 * 1. Always invoked strictly AFTER the authoritative MongoDB transaction has committed.
 * 2. Never invoked inside a MongoDB session/transaction callback and never blocks HTTP responses
 *    waiting on remote SMTP.
 * 3. Respects fail-closed global EMAIL_ENABLED AND narrowly scoped COMMERCE_EMAILS_ENABLED /
 *    LOW_STOCK_ALERTS_ENABLED opt-in gates before performing recipient lookups, cooldown claims,
 *    or dispatcher enqueues.
 * 4. Enforces Decision D-07 6-hour per-ingredient cooldown via atomic MongoDB findOneAndUpdate
 *    (lastLowStockAlertAt records the atomic dispatch claim timestamp; never auto-reset on error).
 * 5. Never allows notification or SMTP failures to propagate into business API failures.
 */
function createCommerceNotificationService({
  UserModel,
  IngredientModel,
  emailConfig,
  emailService,
  emailDispatcher,
  onEvent = null,
}) {
  function recordEvent(type, meta = {}) {
    if (typeof onEvent !== 'function') return;
    try {
      onEvent({ type, ...meta });
    } catch {
      // Never allow observability hooks to throw into business paths
    }
  }

  function isCommerceEmailReady() {
    return Boolean(
      emailConfig &&
        emailConfig.enabled === true &&
        emailConfig.valid === true &&
        emailConfig.commerceEmailsEnabled === true &&
        emailService &&
        emailDispatcher
    );
  }

  function isLowStockAlertReady() {
    return Boolean(
      emailConfig &&
        emailConfig.enabled === true &&
        emailConfig.valid === true &&
        emailConfig.lowStockAlertsEnabled === true &&
        emailConfig.adminAlertEmail &&
        !emailConfig.lowStockAlertValidationError &&
        emailService &&
        emailDispatcher
    );
  }

  function getCooldownMs() {
    if (emailConfig && Number.isInteger(emailConfig.lowStockAlertCooldownMs) && emailConfig.lowStockAlertCooldownMs > 0) {
      return emailConfig.lowStockAlertCooldownMs;
    }
    return DEFAULT_LOW_STOCK_COOLDOWN_HOURS * 60 * 60 * 1000;
  }

  async function resolveOrderOwnerRecipient(order) {
    if (!order || !order.customer || !UserModel) return null;
    try {
      const owner = await UserModel.findById(order.customer)
        .select('email fullName accountStatus')
        .lean();
      if (!owner || !owner.email) return null;
      const safeEmail = normalizeRecipientAddress(owner.email);
      if (!safeEmail) return null;
      return {
        to: safeEmail,
        fullName: owner.fullName || order.deliveryAddress?.recipientName || 'Customer',
      };
    } catch {
      return null;
    }
  }

  /**
   * 1. Verified Order & Payment Confirmation (post-commit of paid / order_received transition).
   */
  function notifyOrderConfirmed({ order, confirmedAt = null }) {
    if (!order || order.paymentStatus !== 'paid' || order.fulfillmentStatus !== 'order_received') {
      recordEvent('skipped', { kind: 'order_confirmed', reason: 'ineligible_order_state' });
      return { status: 'skipped' };
    }
    if (!isCommerceEmailReady()) {
      recordEvent('disabled', { kind: 'order_confirmed', orderNumber: order.orderNumber || null });
      return { status: 'disabled' };
    }

    const label = `order_confirmed:${order.orderNumber || String(order._id || '')}`;
    const queued = emailDispatcher.dispatch(label, async () => {
      const recipient = await resolveOrderOwnerRecipient(order);
      if (!recipient) {
        recordEvent('skipped', { kind: 'order_confirmed', reason: 'owner_email_unavailable' });
        return { status: 'skipped' };
      }
      const res = await emailService.sendOrderConfirmedEmail({
        to: recipient.to,
        customerName: recipient.fullName,
        order,
        confirmedAt: confirmedAt || order.updatedAt || order.createdAt,
      });
      recordEvent('transport_accepted', {
        kind: 'order_confirmed',
        orderNumber: order.orderNumber || null,
        messageId: res.messageId || null,
      });
      return res;
    });

    if (!queued) {
      recordEvent('queue_saturated', { kind: 'order_confirmed', orderNumber: order.orderNumber || null });
      return { status: 'queue_saturated' };
    }

    recordEvent('queued', { kind: 'order_confirmed', orderNumber: order.orderNumber || null });
    return { status: 'queued' };
  }

  /**
   * 2. Committed Admin Fulfillment Status Notification (in_kitchen, sent_to_delivery, delivered).
   */
  function notifyOrderFulfillmentStatus({ order, fulfillmentStatus, changedAt = null }) {
    if (
      !order ||
      order.paymentStatus !== 'paid' ||
      !FULFILLMENT_EMAIL_STATUSES.includes(fulfillmentStatus) ||
      order.fulfillmentStatus !== fulfillmentStatus
    ) {
      recordEvent('skipped', { kind: 'order_status', fulfillmentStatus, reason: 'ineligible_state' });
      return { status: 'skipped' };
    }
    if (!isCommerceEmailReady()) {
      recordEvent('disabled', {
        kind: 'order_status',
        fulfillmentStatus,
        orderNumber: order.orderNumber || null,
      });
      return { status: 'disabled' };
    }

    const label = `order_status:${fulfillmentStatus}:${order.orderNumber || String(order._id || '')}`;
    const queued = emailDispatcher.dispatch(label, async () => {
      const recipient = await resolveOrderOwnerRecipient(order);
      if (!recipient) {
        recordEvent('skipped', {
          kind: 'order_status',
          fulfillmentStatus,
          reason: 'owner_email_unavailable',
        });
        return { status: 'skipped' };
      }
      const res = await emailService.sendOrderStatusEmail({
        to: recipient.to,
        customerName: recipient.fullName,
        order,
        fulfillmentStatus,
        changedAt: changedAt || order.updatedAt,
      });
      recordEvent('transport_accepted', {
        kind: 'order_status',
        fulfillmentStatus,
        orderNumber: order.orderNumber || null,
        messageId: res.messageId || null,
      });
      return res;
    });

    if (!queued) {
      recordEvent('queue_saturated', {
        kind: 'order_status',
        fulfillmentStatus,
        orderNumber: order.orderNumber || null,
      });
      return { status: 'queue_saturated' };
    }

    recordEvent('queued', {
      kind: 'order_status',
      fulfillmentStatus,
      orderNumber: order.orderNumber || null,
    });
    return { status: 'queued' };
  }

  /**
   * 3. Confirmed Order Cancellation Notification (strictly separate from processed refund).
   */
  function notifyOrderCancelled({ order, cancellationCode = '', cancelledAt = null }) {
    if (!order || order.fulfillmentStatus !== 'cancelled') {
      recordEvent('skipped', { kind: 'order_cancelled', reason: 'ineligible_state' });
      return { status: 'skipped' };
    }
    if (!isCommerceEmailReady()) {
      recordEvent('disabled', { kind: 'order_cancelled', orderNumber: order.orderNumber || null });
      return { status: 'disabled' };
    }

    const label = `order_cancelled:${order.orderNumber || String(order._id || '')}`;
    const queued = emailDispatcher.dispatch(label, async () => {
      const recipient = await resolveOrderOwnerRecipient(order);
      if (!recipient) {
        recordEvent('skipped', { kind: 'order_cancelled', reason: 'owner_email_unavailable' });
        return { status: 'skipped' };
      }
      const res = await emailService.sendOrderCancelledEmail({
        to: recipient.to,
        customerName: recipient.fullName,
        order,
        cancellationCode: cancellationCode || order.cancellationReason || '',
        cancelledAt: cancelledAt || order.cancelledAt || order.updatedAt,
      });
      recordEvent('transport_accepted', {
        kind: 'order_cancelled',
        orderNumber: order.orderNumber || null,
        messageId: res.messageId || null,
      });
      return res;
    });

    if (!queued) {
      recordEvent('queue_saturated', {
        kind: 'order_cancelled',
        orderNumber: order.orderNumber || null,
      });
      return { status: 'queue_saturated' };
    }

    recordEvent('queued', { kind: 'order_cancelled', orderNumber: order.orderNumber || null });
    return { status: 'queued' };
  }

  /**
   * 4. Confirmed Processed Full Primary Refund Notification.
   * Never invoked for REFUND_PENDING, REFUND_FAILED, secondary captures, or partial refunds.
   */
  function notifyOrderRefunded({ order, payment, refundedAt = null }) {
    if (
      !order ||
      !payment ||
      payment.verificationStatus !== 'refunded' ||
      payment.refundStatus !== 'processed' ||
      payment.refundAmount !== payment.amount
    ) {
      recordEvent('skipped', { kind: 'order_refunded', reason: 'ineligible_refund_state' });
      return { status: 'skipped' };
    }
    if (!isCommerceEmailReady()) {
      recordEvent('disabled', { kind: 'order_refunded', orderNumber: order.orderNumber || null });
      return { status: 'disabled' };
    }

    const label = `order_refunded:${order.orderNumber || String(order._id || '')}`;
    const queued = emailDispatcher.dispatch(label, async () => {
      const recipient = await resolveOrderOwnerRecipient(order);
      if (!recipient) {
        recordEvent('skipped', { kind: 'order_refunded', reason: 'owner_email_unavailable' });
        return { status: 'skipped' };
      }
      const res = await emailService.sendOrderRefundedEmail({
        to: recipient.to,
        customerName: recipient.fullName,
        order,
        payment,
        refundedAt: refundedAt || payment.refundedAt || payment.updatedAt,
      });
      recordEvent('transport_accepted', {
        kind: 'order_refunded',
        orderNumber: order.orderNumber || null,
        messageId: res.messageId || null,
      });
      return res;
    });

    if (!queued) {
      recordEvent('queue_saturated', {
        kind: 'order_refunded',
        orderNumber: order.orderNumber || null,
      });
      return { status: 'queue_saturated' };
    }

    recordEvent('queued', { kind: 'order_refunded', orderNumber: order.orderNumber || null });
    return { status: 'queued' };
  }

  /**
   * 5. Low-Stock & Out-of-Stock Admin Alert Evaluation (Decision D-07 — Atomic 6-Hour Cooldown).
   *
   * Triggered ONLY after committed `consume` or `adjustment` (decrease) operations.
   * - If alerts are disabled or ADMIN_ALERT_EMAIL is missing/invalid: exits immediately with
   *   ZERO database writes and ZERO cooldown timestamp consumption.
   * - For each affected ingredient ID, rechecks authoritative committed stock state AND atomically
   *   claims the 6-hour cooldown via `findOneAndUpdate` so concurrent operations cannot spam.
   * - `lastLowStockAlertAt` stores the atomic dispatch claim timestamp; it is never automatically
   *   reset on SMTP errors to avoid infinite spam loops during outages.
   */
  async function evaluateAndNotifyLowStockAlerts({
    ingredientIds = [],
    triggerSource = 'consume',
    now = new Date(),
  }) {
    if (triggerSource !== 'consume' && triggerSource !== 'adjustment_decrease') {
      recordEvent('skipped', { kind: 'low_stock_alert', triggerSource, reason: 'unapproved_trigger' });
      return { status: 'skipped', claimedCount: 0, queuedCount: 0 };
    }

    const uniqueIds = Array.from(
      new Set((Array.isArray(ingredientIds) ? ingredientIds : []).map((id) => String(id)).filter(Boolean))
    ).sort();

    if (uniqueIds.length === 0) {
      return { status: 'skipped', claimedCount: 0, queuedCount: 0 };
    }

    if (!isLowStockAlertReady() || !IngredientModel) {
      recordEvent('disabled', {
        kind: 'low_stock_alert',
        triggerSource,
        candidateCount: uniqueIds.length,
      });
      return { status: 'disabled', claimedCount: 0, queuedCount: 0 };
    }

    const cooldownMs = getCooldownMs();
    const cutoff = new Date(now.getTime() - cooldownMs);
    let claimedCount = 0;
    let queuedCount = 0;
    let cooldownBlockedCount = 0;

    for (const ingredientId of uniqueIds) {
      try {
        // Atomic conditional claim enforcing:
        // 1. Ingredient is active.
        // 2. Authoritative committed stockAlertState is low_stock or out_of_stock.
        // 3. No prior alert OR prior claim timestamp is at/before exact 6-hour cooldown cutoff.
        const claimed = await IngredientModel.findOneAndUpdate(
          {
            _id: ingredientId,
            isActive: true,
            stockAlertState: { $in: ['low_stock', 'out_of_stock'] },
            $or: [
              { lastLowStockAlertAt: null },
              { lastLowStockAlertAt: { $exists: false } },
              { lastLowStockAlertAt: { $lte: cutoff } },
            ],
          },
          {
            $set: { lastLowStockAlertAt: now },
          },
          { returnDocument: 'after' }
        ).lean();

        if (!claimed) {
          // Check whether skipped because normal stock vs blocked by cooldown (for accurate telemetry)
          const current = await IngredientModel.findById(ingredientId)
            .select('isActive stockAlertState lastLowStockAlertAt')
            .lean();
          if (
            current &&
            current.isActive &&
            (current.stockAlertState === 'low_stock' || current.stockAlertState === 'out_of_stock')
          ) {
            cooldownBlockedCount += 1;
            recordEvent('cooldown_prevented', {
              kind: 'low_stock_alert',
              triggerSource,
              ingredientId,
            });
          } else {
            recordEvent('skipped', {
              kind: 'low_stock_alert',
              triggerSource,
              ingredientId,
              reason: 'normal_or_inactive',
            });
          }
          continue;
        }

        // Recheck canonical state defensively against authoritative committed numbers
        const computedState = IngredientBase.computeStockAlertState(
          claimed.availableStock,
          claimed.reservedStock,
          claimed.lowStockThreshold
        );
        if (computedState !== 'low_stock' && computedState !== 'out_of_stock') {
          recordEvent('skipped', {
            kind: 'low_stock_alert',
            triggerSource,
            ingredientId,
            reason: 'computed_normal',
          });
          continue;
        }

        claimedCount += 1;
        const alertSnapshot = {
          name: claimed.name,
          category: claimed.category,
          availableStock: claimed.availableStock,
          reservedStock: claimed.reservedStock,
          lowStockThreshold: claimed.lowStockThreshold,
          stockAlertState: computedState,
        };

        const label = `low_stock_alert:${computedState}:${claimed.slug || ingredientId}`;
        const queued = emailDispatcher.dispatch(label, async () => {
          const res = await emailService.sendLowStockAlertEmail({
            ingredient: alertSnapshot,
            triggeredAt: now,
          });
          recordEvent('transport_accepted', {
            kind: 'low_stock_alert',
            triggerSource,
            alertState: computedState,
            ingredientSlug: claimed.slug || null,
            messageId: res.messageId || null,
          });
          return res;
        });

        if (!queued) {
          recordEvent('queue_saturated', {
            kind: 'low_stock_alert',
            triggerSource,
            alertState: computedState,
            ingredientSlug: claimed.slug || null,
          });
        } else {
          queuedCount += 1;
          recordEvent('queued', {
            kind: 'low_stock_alert',
            triggerSource,
            alertState: computedState,
            ingredientSlug: claimed.slug || null,
          });
        }
      } catch {
        // Isolate per-ingredient alert claim errors so committed commerce/inventory work never fails
        recordEvent('failed', {
          kind: 'low_stock_alert',
          triggerSource,
          ingredientId,
        });
      }
    }

    return {
      status: queuedCount > 0 ? 'queued' : cooldownBlockedCount > 0 ? 'cooldown_prevented' : 'skipped',
      claimedCount,
      queuedCount,
      cooldownBlockedCount,
    };
  }

  return {
    notifyOrderConfirmed,
    notifyOrderFulfillmentStatus,
    notifyOrderCancelled,
    notifyOrderRefunded,
    evaluateAndNotifyLowStockAlerts,
    isCommerceEmailReady,
    isLowStockAlertReady,
  };
}

module.exports = {
  FULFILLMENT_EMAIL_STATUSES,
  createCommerceNotificationService,
};
