import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertBanner } from '../AlertBanner';
import { formatCurrency } from '../../utils/catalogAssets';
import { formatOrderDateTime } from '../../utils/commerceFormatters';
import {
  OrderStatusBadge,
  PaymentStatusBadge,
  ReconciliationNotice,
} from '../commerce/CommerceStatusBadges';
import { OrderProgressTimeline } from '../commerce/OrderProgressTimeline';
import { OrderSummaryCard } from '../commerce/OrderSummaryCard';

const ORDER_PAYMENT_STATUSES = [
  { value: 'pending', label: 'Payment Pending' },
  { value: 'authorized', label: 'Authorized' },
  { value: 'paid', label: 'Paid' },
  { value: 'failed', label: 'Failed' },
  { value: 'refunded', label: 'Refunded' },
];

const ORDER_FULFILLMENT_STATUSES = [
  { value: 'awaiting_payment', label: 'Awaiting Payment' },
  { value: 'order_received', label: 'Order Received' },
  { value: 'in_kitchen', label: 'In Kitchen' },
  { value: 'sent_to_delivery', label: 'Out for Delivery' },
  { value: 'delivered', label: 'Delivered' },
  { value: 'cancelled', label: 'Cancelled' },
];

const PAYMENT_VERIFICATION_STATUSES = [
  { value: 'created', label: 'Created' },
  { value: 'pending', label: 'Pending' },
  { value: 'verified', label: 'Verified' },
  { value: 'failed', label: 'Failed' },
  { value: 'refunded', label: 'Refunded' },
];

const PAYMENT_RECONCILIATION_STATUSES = [
  { value: 'none', label: 'None' },
  { value: 'late_payment_refund_required', label: 'Late Payment — Refund Required' },
  { value: 'duplicate_payment_refund_required', label: 'Duplicate Capture — Refund Required' },
  { value: 'payment_state_uncertain', label: 'Payment State Uncertain' },
  { value: 'resolved', label: 'Resolved' },
];

const PAYMENT_GATEWAYS = [
  { value: 'razorpay', label: 'Razorpay' },
  { value: 'stripe', label: 'Stripe' },
];

const RESERVATION_STATUSES = [
  { value: 'active', label: 'Active' },
  { value: 'consumed', label: 'Consumed' },
  { value: 'released', label: 'Released' },
];

const NEXT_FULFILLMENT_STAGE = {
  order_received: {
    next: 'in_kitchen',
    buttonLabel: 'Mark In Kitchen',
    nextLabel: 'In Kitchen',
    currentLabel: 'Order Received',
  },
  in_kitchen: {
    next: 'sent_to_delivery',
    buttonLabel: 'Mark Out for Delivery',
    nextLabel: 'Out for Delivery',
    currentLabel: 'In Kitchen',
  },
  sent_to_delivery: {
    next: 'delivered',
    buttonLabel: 'Mark Delivered',
    nextLabel: 'Delivered',
    currentLabel: 'Out for Delivery',
  },
};

const VERIFICATION_BADGE_META = {
  created: { label: 'Created', tone: 'neutral', icon: '○' },
  pending: { label: 'Pending', tone: 'warning', icon: '◷' },
  verified: { label: 'Verified', tone: 'success', icon: '✓' },
  failed: { label: 'Failed', tone: 'danger', icon: '✕' },
  refunded: { label: 'Refunded', tone: 'info', icon: '↺' },
};

const REFUND_STATUS_META = {
  none: { label: 'No Refund', tone: 'neutral', icon: '—' },
  pending: { label: 'Refund Pending', tone: 'warning', icon: '◷' },
  processed: { label: 'Refund Processed', tone: 'info', icon: '↺' },
  failed: { label: 'Refund Failed', tone: 'danger', icon: '✕' },
};

const RECON_BADGE_META = {
  none: null,
  late_payment_refund_required: { label: 'Late Payment Refund', tone: 'warning', icon: '!' },
  duplicate_payment_refund_required: { label: 'Duplicate Capture', tone: 'danger', icon: '!' },
  payment_state_uncertain: { label: 'State Uncertain', tone: 'warning', icon: '?' },
  resolved: { label: 'Reconciled', tone: 'success', icon: '✓' },
};

function generateRefundIdempotencyKey(paymentId = '') {
  const shortId = String(paymentId || 'pay').slice(-8).replace(/[^a-zA-Z0-9]/g, '') || 'pay';
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 12);
  return `pr-ref-${shortId}-${Date.now().toString(36)}-${rand}`;
}

function toStartOfDayIso(dateStr) {
  if (!dateStr) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return `${dateStr}T00:00:00.000Z`;
  }
  return dateStr;
}

function toEndOfDayIso(dateStr) {
  if (!dateStr) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return `${dateStr}T23:59:59.999Z`;
  }
  return dateStr;
}

function mapAdminCommerceError(err, fallback) {
  if (!err) return { title: 'Request Error', message: fallback, variant: 'error', code: '' };
  const code = err.code || '';

  if (err.status === 429 || code === 'RATE_LIMITED') {
    return {
      title: 'Rate Limit Reached',
      message: 'Too many requests were sent in a short window. Please wait a moment and try again.',
      variant: 'warning',
      code: 'RATE_LIMITED',
    };
  }
  if (code === 'LIVE_ATLAS_COMMERCE_LOCKED') {
    return {
      title: 'Live Atlas Commerce Lock Active',
      message:
        'Live Atlas commerce mutations are intentionally locked in this environment. Read-only inspection remains available.',
      variant: 'warning',
      code,
    };
  }
  if (code === 'COMMERCE_WRITES_DISABLED') {
    return {
      title: 'Commerce Writes Disabled',
      message:
        'Commerce write operations are disabled by server safety flags in this environment.',
      variant: 'warning',
      code,
    };
  }
  if (code === 'PAYMENTS_DISABLED' || code === 'PAYMENTS_MISCONFIGURED') {
    return {
      title: 'Payment Operations Disabled',
      message:
        'Payment gateway actions are currently disabled by server configuration. Refresh after payment credentials are enabled.',
      variant: 'warning',
      code,
    };
  }
  if (code === 'RESERVATION_SWEEP_DISABLED') {
    return {
      title: 'Manual Reservation Sweeper Disabled',
      message:
        'Manual expired-reservation sweeping is disabled by server configuration (RESERVATION_SWEEPER_ENABLED / RESERVATION_MANUAL_SWEEP_ENABLED).',
      variant: 'warning',
      code,
    };
  }
  if (code === 'UNPAID_ORDER_FORBIDDEN') {
    return {
      title: 'Unpaid Order Cannot Advance',
      message:
        'Only orders with verified paid status can progress through kitchen and delivery stages.',
      variant: 'error',
      code,
    };
  }
  if (code === 'INVALID_ORDER_TRANSITION') {
    return {
      title: 'Invalid Fulfillment Transition',
      message:
        err.message ||
        'Fulfillment stages must advance strictly one step forward without skipping or reverting.',
      variant: 'error',
      code,
    };
  }
  if (code === 'ORDER_STATE_CONFLICT') {
    return {
      title: 'Order State Changed Concurrently',
      message:
        'This order changed state before your update completed. The latest server state has been refreshed—review before trying again.',
      variant: 'warning',
      code,
    };
  }
  if (code === 'DUPLICATE_CAPTURE_RECONCILIATION_REQUIRED') {
    return {
      title: 'Refund Blocked — Unresolved Duplicate Captures',
      message:
        'This payment has unresolved secondary duplicate capture(s) or overflow captures. Reconcile duplicate captures before initiating a primary refund.',
      variant: 'warning',
      code,
    };
  }
  if (code === 'REFUND_IN_PROGRESS') {
    return {
      title: 'Refund Already In Progress',
      message:
        'A refund request is already in flight for this payment. Refresh payment status to verify settlement instead of submitting another refund.',
      variant: 'warning',
      code,
    };
  }
  if (code === 'ALREADY_REFUNDED') {
    return {
      title: 'Payment Already Refunded',
      message: 'This payment has already been fully refunded.',
      variant: 'info',
      code,
    };
  }
  if (code === 'PAYMENT_NOT_REFUNDABLE') {
    return {
      title: 'Payment Not Refundable',
      message: err.message || 'Only verified captured payments can be refunded.',
      variant: 'error',
      code,
    };
  }
  if (code === 'PARTIAL_REFUND_NOT_SUPPORTED') {
    return {
      title: 'Partial Refund Not Supported',
      message: 'Only full server-calculated primary refunds are supported from this dashboard.',
      variant: 'error',
      code,
    };
  }
  if (code === 'REFUND_PERSISTENCE_RECONCILIATION_REQUIRED') {
    return {
      title: 'Refund Submitted — Reconciliation Required',
      message:
        'The refund response could not be finalized cleanly on the server. Do NOT submit a duplicate refund; refresh payment status and reconcile with the payment gateway.',
      variant: 'warning',
      code,
    };
  }
  if (code === 'PROVIDER_TIMEOUT' || code === 'PROVIDER_NETWORK_ERROR' || code === 'NETWORK_ERROR') {
    return {
      title: 'Uncertain Outcome — Refresh Required',
      message:
        'The request timed out or lost connection before confirmation arrived. Refresh payment status before taking any further action.',
      variant: 'warning',
      code,
    };
  }

  const detailMsg =
    Array.isArray(err.details) && err.details.length > 0 && err.details[0]?.message
      ? ` ${err.details[0].message}`
      : '';
  return {
    title: code ? `Error (${code})` : 'Operation Failed',
    message: `${err.message || fallback}${detailMsg}`.trim(),
    variant: 'error',
    code,
  };
}

function StatusPill({ meta }) {
  if (!meta) return <span className="pr-muted">—</span>;
  return (
    <span className={`pr-status-pill pr-status-pill--${meta.tone}`}>
      <span aria-hidden="true">{meta.icon}</span>
      <span>{meta.label}</span>
    </span>
  );
}

function ReconciliationPill({ status }) {
  const meta = RECON_BADGE_META[status];
  if (!meta) return <span className="pr-muted">None</span>;
  return <StatusPill meta={meta} />;
}

function getNextTransition(order) {
  if (!order || order.paymentStatus !== 'paid') return null;
  return NEXT_FULFILLMENT_STAGE[order.fulfillmentStatus] || null;
}

function getPaymentRefundEligibility(payment) {
  if (!payment) {
    return { canRefund: false, blockedReason: '' };
  }
  const secondaries = Array.isArray(payment.secondaryCapturedPayments)
    ? payment.secondaryCapturedPayments
    : [];
  const unresolvedSecondaryCount = secondaries.filter(
    (s) => s.refundStatus !== 'processed'
  ).length;
  const overflowCount = Number(payment.secondaryCaptureOverflowCount || 0);
  const hasUnresolvedDuplicates =
    unresolvedSecondaryCount > 0 ||
    overflowCount > 0 ||
    payment.reconciliationStatus === 'duplicate_payment_refund_required';

  const isPartialExternalRefund =
    Number(payment.refundAmount || 0) > 0 &&
    Number(payment.amount || 0) > 0 &&
    Number(payment.refundAmount) < Number(payment.amount);

  if (payment.verificationStatus === 'refunded' && payment.refundStatus === 'processed') {
    return {
      canRefund: false,
      blockedReason: 'Already refunded',
      hasUnresolvedDuplicates,
      unresolvedSecondaryCount,
      overflowCount,
      isPartialExternalRefund,
    };
  }
  if (payment.refundStatus === 'pending' || payment.refundPendingClaim) {
    return {
      canRefund: false,
      blockedReason: 'Refund pending provider settlement',
      hasUnresolvedDuplicates,
      unresolvedSecondaryCount,
      overflowCount,
      isPartialExternalRefund,
    };
  }
  if (payment.verificationStatus !== 'verified') {
    return {
      canRefund: false,
      blockedReason: 'Only verified captured payments can be refunded',
      hasUnresolvedDuplicates,
      unresolvedSecondaryCount,
      overflowCount,
      isPartialExternalRefund,
    };
  }
  if (hasUnresolvedDuplicates) {
    return {
      canRefund: false,
      blockedReason: 'Blocked: unresolved duplicate capture(s) require reconciliation first',
      hasUnresolvedDuplicates,
      unresolvedSecondaryCount,
      overflowCount,
      isPartialExternalRefund,
    };
  }
  return {
    canRefund: payment.refundStatus === 'none' || payment.refundStatus === 'failed',
    blockedReason: '',
    hasUnresolvedDuplicates,
    unresolvedSecondaryCount,
    overflowCount,
    isPartialExternalRefund,
  };
}

function useModalAccessibility({ isOpen, onClose, disabled = false }) {
  const dialogRef = useRef(null);
  const returnFocusRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusTimer = setTimeout(() => {
      if (dialogRef.current) {
        const focusTarget = dialogRef.current.querySelector(
          'button, input, textarea, select, [tabindex]:not([tabindex="-1"])'
        );
        if (focusTarget instanceof HTMLElement) {
          focusTarget.focus();
        } else {
          dialogRef.current.focus();
        }
      }
    }, 0);

    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !disabled) {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      const opener = returnFocusRef.current;
      if (opener && opener.isConnected) {
        opener.focus();
      }
    };
  }, [isOpen, onClose, disabled]);

  return dialogRef;
}

// ===========================================================================
// 1. FULFILLMENT TRANSITION CONFIRMATION DIALOG
// ===========================================================================
function FulfillmentTransitionDialog({
  order,
  transition,
  adminCommerceClient,
  onClose,
  onSuccess,
  onConflictRefresh,
}) {
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorNotice, setErrorNotice] = useState(null);
  const submittingRef = useRef(false);

  const dialogRef = useModalAccessibility({
    isOpen: Boolean(order && transition),
    onClose,
    disabled: submitting,
  });

  if (!order || !transition) return null;

  async function handleConfirm(e) {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setErrorNotice(null);

    try {
      const result = await adminCommerceClient.updateOrderStatus(order.id, {
        fulfillmentStatus: transition.next,
        note: note.trim(),
      });
      onSuccess(result.order);
    } catch (err) {
      const mapped = mapAdminCommerceError(err, 'Unable to update fulfillment stage.');
      setErrorNotice(mapped);
      if (err?.code === 'ORDER_STATE_CONFLICT' || err?.status === 409) {
        onConflictRefresh();
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="pr-modal-backdrop" role="presentation">
      <div
        ref={dialogRef}
        className="pr-modal-card pr-admin-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fulfillment-dialog-title"
        tabIndex={-1}
      >
        <div className="pr-modal-head">
          <div>
            <span className="pr-eyebrow">Fulfillment Progression</span>
            <h3 id="fulfillment-dialog-title" style={{ fontSize: '20px', marginTop: '4px' }}>
              Confirm Stage Update — {order.orderNumber}
            </h3>
          </div>
          <button
            type="button"
            className="pr-btn pr-btn--ghost pr-btn--sm"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close fulfillment confirmation dialog"
          >
            ✕
          </button>
        </div>

        <p className="pr-muted" style={{ fontSize: '14px', marginBottom: '14px' }}>
          Advance order <strong>{order.orderNumber}</strong> from{' '}
          <strong>{transition.currentLabel}</strong> to{' '}
          <strong>{transition.nextLabel}</strong>. This action is recorded in the order status
          history and cannot be skipped or reversed.
        </p>

        {errorNotice && (
          <div style={{ marginBottom: '14px' }}>
            <AlertBanner variant={errorNotice.variant} title={errorNotice.title}>
              {errorNotice.message}
            </AlertBanner>
          </div>
        )}

        <form onSubmit={handleConfirm}>
          <div className="pr-field" style={{ marginBottom: '16px' }}>
            <label htmlFor="fulfillment-note-input" className="pr-label">
              Operational Note (optional, max 300 chars)
            </label>
            <textarea
              id="fulfillment-note-input"
              className="pr-input"
              rows={3}
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={`e.g. Moving order to ${transition.nextLabel}`}
              disabled={submitting}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="pr-btn pr-btn--primary pr-btn--sm"
              disabled={submitting}
              data-testid="confirm-fulfillment-transition-btn"
            >
              {submitting ? 'Updating…' : `Confirm ${transition.nextLabel}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ===========================================================================
// 2. ADMIN ORDER DETAIL DIALOG (GET /api/admin/orders/:id)
// ===========================================================================
function AdminOrderDetailDialog({
  orderId,
  adminCommerceClient,
  refreshNonce,
  onClose,
  onRequestTransition,
  onRequestRefund,
}) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorNotice, setErrorNotice] = useState(null);

  const dialogRef = useModalAccessibility({
    isOpen: Boolean(orderId),
    onClose,
    disabled: false,
  });

  const loadDetail = useCallback(
    async (signal) => {
      if (!orderId) return;
      setLoading(true);
      setErrorNotice(null);
      try {
        const res = await adminCommerceClient.getOrderDetail(orderId, { signal });
        if (signal?.aborted) return;
        setDetail(res);
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) return;
        setErrorNotice(mapAdminCommerceError(err, 'Unable to load order details.'));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [adminCommerceClient, orderId]
  );

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) loadDetail(controller.signal);
    });
    return () => controller.abort();
  }, [loadDetail, refreshNonce]);

  const order = detail?.order || null;
  const payments = Array.isArray(detail?.payments) ? detail.payments : [];
  const reservation = detail?.reservation || null;
  const stockMovements = Array.isArray(detail?.stockMovements) ? detail.stockMovements : [];
  const nextTransition = getNextTransition(order);

  return (
    <div className="pr-modal-backdrop" role="presentation">
      <div
        ref={dialogRef}
        className="pr-modal-card pr-admin-detail-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-order-detail-title"
        tabIndex={-1}
      >
        <div className="pr-modal-head">
          <div>
            <span className="pr-eyebrow">Admin Order Inspector</span>
            <h3 id="admin-order-detail-title" style={{ fontSize: '22px', marginTop: '4px' }}>
              {order ? order.orderNumber : 'Order Details'}
            </h3>
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              onClick={() => loadDetail()}
              disabled={loading}
            >
              {loading ? 'Loading…' : 'Refresh'}
            </button>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              onClick={onClose}
              aria-label="Close order details dialog"
            >
              ✕
            </button>
          </div>
        </div>

        {errorNotice && (
          <div style={{ marginBottom: '16px' }}>
            <AlertBanner variant={errorNotice.variant} title={errorNotice.title}>
              {errorNotice.message}
            </AlertBanner>
          </div>
        )}

        {loading && !order ? (
          <div style={{ padding: '28px', textAlign: 'center' }} className="pr-muted">
            Loading authoritative order snapshot, payments, reservation, and stock movements…
          </div>
        ) : order ? (
          <div className="pr-admin-detail-stack">
            <div className="pr-admin-detail-header-bar">
              <div className="pr-status-group">
                <PaymentStatusBadge status={order.paymentStatus} />
                <OrderStatusBadge status={order.fulfillmentStatus} />
                {order.reconciliationStatus && order.reconciliationStatus !== 'none' && (
                  <ReconciliationPill status={order.reconciliationStatus} />
                )}
              </div>

              {nextTransition && (
                <button
                  type="button"
                  className="pr-btn pr-btn--primary pr-btn--sm"
                  onClick={() => onRequestTransition(order, nextTransition)}
                  data-testid="detail-next-stage-btn"
                >
                  {nextTransition.buttonLabel}
                </button>
              )}
            </div>

            {order.reconciliationStatus &&
              order.reconciliationStatus !== 'none' &&
              order.reconciliationStatus !== 'resolved' && (
                <ReconciliationNotice reconciliationStatus={order.reconciliationStatus} />
              )}

            <div className="pr-admin-detail-grid">
              <div>
                <OrderSummaryCard
                  items={order.items}
                  subtotalPaise={order.subtotalAmount}
                  taxPaise={order.taxAmount}
                  deliveryFeePaise={order.deliveryFeeAmount}
                  totalPaise={order.totalAmount}
                  currency={order.currency}
                  heading="Immutable Order Snapshot"
                  isAuthoritative
                />
              </div>

              <div className="pr-admin-detail-meta-col">
                <section className="pr-glass-card">
                  <h4 style={{ fontSize: '16px', marginBottom: '10px' }}>
                    Customer &amp; Delivery Snapshot
                  </h4>
                  {order.deliveryAddress ? (
                    <div style={{ fontSize: '13.5px', lineHeight: 1.6 }}>
                      <div>
                        <strong>{order.deliveryAddress.recipientName}</strong>
                      </div>
                      <div className="pr-muted">Phone: {order.deliveryAddress.phone}</div>
                      <div>
                        {order.deliveryAddress.line1}
                        {order.deliveryAddress.line2 ? `, ${order.deliveryAddress.line2}` : ''}
                      </div>
                      <div>
                        {order.deliveryAddress.city}, {order.deliveryAddress.state}{' '}
                        {order.deliveryAddress.postalCode}
                      </div>
                      <div className="pr-muted">{order.deliveryAddress.country || 'India'}</div>
                      {order.deliveryNotes && (
                        <div style={{ marginTop: '8px' }}>
                          <span className="pr-muted">Notes:</span> {order.deliveryNotes}
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="pr-muted">No delivery address snapshot recorded.</p>
                  )}

                  <div
                    style={{
                      marginTop: '12px',
                      paddingTop: '10px',
                      borderTop: '1px solid var(--pr-border)',
                      fontSize: '12.5px',
                    }}
                    className="pr-muted"
                  >
                    <div>Created: {formatOrderDateTime(order.createdAt)}</div>
                    {order.paymentExpiresAt && (
                      <div>Hold Deadline: {formatOrderDateTime(order.paymentExpiresAt)}</div>
                    )}
                    {order.cancelledAt && (
                      <div>
                        Cancelled: {formatOrderDateTime(order.cancelledAt)} (
                        {order.cancellationReason || 'cancelled'})
                      </div>
                    )}
                  </div>
                </section>

                <section className="pr-glass-card">
                  <h4 style={{ fontSize: '16px', marginBottom: '10px' }}>Inventory Reservation</h4>
                  {reservation ? (
                    <div style={{ fontSize: '13px', lineHeight: 1.6 }}>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '8px' }}>
                        <StatusPill
                          meta={
                            reservation.isExpired
                              ? { label: 'Expired — Not Yet Released', tone: 'danger', icon: '!' }
                              : reservation.status === 'active'
                                ? { label: 'Active Hold', tone: 'warning', icon: '◷' }
                                : reservation.status === 'consumed'
                                  ? { label: 'Consumed', tone: 'success', icon: '✓' }
                                  : { label: 'Released', tone: 'info', icon: '↺' }
                          }
                        />
                        <span className="pr-muted">
                          Expires: {formatOrderDateTime(reservation.expiresAt)}
                        </span>
                      </div>
                      {reservation.consumedAt && (
                        <div className="pr-muted">
                          Consumed: {formatOrderDateTime(reservation.consumedAt)}
                        </div>
                      )}
                      {reservation.releasedAt && (
                        <div className="pr-muted">
                          Released: {formatOrderDateTime(reservation.releasedAt)}{' '}
                          {reservation.releaseReason ? `(${reservation.releaseReason})` : ''}
                        </div>
                      )}
                      {Array.isArray(reservation.items) && reservation.items.length > 0 && (
                        <ul style={{ margin: '8px 0 0 18px', padding: 0 }}>
                          {reservation.items.map((item) => (
                            <li key={`${item.ingredientId}-${item.quantity}`}>
                              {item.ingredientName || item.ingredientId}: <strong>{item.quantity}</strong>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ) : (
                    <p className="pr-muted" style={{ fontSize: '13px' }}>
                      No reservation record linked (untracked order or no recipe ingredients).
                    </p>
                  )}
                </section>
              </div>
            </div>

            <section className="pr-glass-card">
              <h4 style={{ fontSize: '16px', marginBottom: '12px' }}>Fulfillment Progress</h4>
              <OrderProgressTimeline
                fulfillmentStatus={order.fulfillmentStatus}
                paymentStatus={order.paymentStatus}
                reconciliationStatus={order.reconciliationStatus}
                statusHistory={order.statusHistory}
              />
              {Array.isArray(order.statusHistory) && order.statusHistory.length > 0 && (
                <div style={{ marginTop: '14px' }}>
                  <h5 style={{ fontSize: '13px', marginBottom: '8px' }} className="pr-muted">
                    Status Audit History
                  </h5>
                  <ul className="pr-history-list">
                    {order.statusHistory.map((entry, idx) => (
                      <li key={`${entry.fulfillmentStatus}-${entry.changedAt || idx}`} className="pr-history-item">
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', fontSize: '13px' }}>
                          <strong>
                            {entry.fulfillmentStatus} ({entry.paymentStatus})
                          </strong>
                          <span className="pr-muted">{formatOrderDateTime(entry.changedAt)}</span>
                        </div>
                        {entry.note && (
                          <div className="pr-muted" style={{ fontSize: '12.5px', marginTop: '2px' }}>
                            {entry.note}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>

            <section className="pr-glass-card">
              <h4 style={{ fontSize: '16px', marginBottom: '10px' }}>Linked Payment Attempts</h4>
              {payments.length === 0 ? (
                <p className="pr-muted" style={{ fontSize: '13px' }}>
                  No payment attempts recorded for this order.
                </p>
              ) : (
                <div className="pr-table-wrap">
                  <table className="pr-table">
                    <thead>
                      <tr>
                        <th>Gateway</th>
                        <th>Payment Ref</th>
                        <th>Amount</th>
                        <th>Verification</th>
                        <th>Refund</th>
                        <th>Reconciliation</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {payments.map((pay) => {
                        const elig = getPaymentRefundEligibility(pay);
                        return (
                          <tr key={pay.id}>
                            <td style={{ textTransform: 'capitalize' }}>{pay.gateway}</td>
                            <td>
                              <code style={{ fontSize: '11.5px' }}>
                                {pay.gatewayPaymentId ||
                                  pay.gatewayOrderId ||
                                  (pay.gatewayOrderPending ? 'Pending gateway order' : '—')}
                              </code>
                            </td>
                            <td>{formatCurrency(pay.amount, pay.currency)}</td>
                            <td>
                              <StatusPill meta={VERIFICATION_BADGE_META[pay.verificationStatus]} />
                            </td>
                            <td>
                              <StatusPill meta={REFUND_STATUS_META[pay.refundStatus]} />
                              {elig.isPartialExternalRefund && (
                                <div style={{ fontSize: '11px', color: '#ffd166', marginTop: '4px' }}>
                                  Partial external refund ({formatCurrency(pay.refundAmount, pay.currency)})
                                </div>
                              )}
                            </td>
                            <td>
                              <ReconciliationPill status={pay.reconciliationStatus} />
                            </td>
                            <td>
                              {elig.canRefund ? (
                                <button
                                  type="button"
                                  className="pr-btn pr-btn--ghost pr-btn--sm"
                                  onClick={() => onRequestRefund(pay)}
                                >
                                  Refund
                                </button>
                              ) : (
                                <span className="pr-muted" style={{ fontSize: '12px' }}>
                                  {elig.blockedReason || '—'}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="pr-glass-card">
              <h4 style={{ fontSize: '16px', marginBottom: '10px' }}>
                Order Stock Movements ({stockMovements.length})
              </h4>
              {stockMovements.length === 0 ? (
                <p className="pr-muted" style={{ fontSize: '13px' }}>
                  No stock movements recorded for this order.
                </p>
              ) : (
                <div className="pr-table-wrap">
                  <table className="pr-table">
                    <thead>
                      <tr>
                        <th>Timestamp</th>
                        <th>Ingredient</th>
                        <th>Type</th>
                        <th>Qty</th>
                        <th>Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stockMovements.map((mov) => (
                        <tr key={mov.id}>
                          <td style={{ whiteSpace: 'nowrap', fontSize: '12px' }}>
                            {formatOrderDateTime(mov.createdAt)}
                          </td>
                          <td>{mov.ingredientName || mov.ingredientId || '—'}</td>
                          <td>
                            <code>{mov.movementType}</code>
                          </td>
                          <td>
                            <strong>{mov.quantity}</strong>
                          </td>
                          <td style={{ fontSize: '12.5px' }}>{mov.reason || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ===========================================================================
// 3. CONTROLLED FULL PRIMARY REFUND DIALOG (POST /api/admin/payments/:id/refund)
// ===========================================================================
function ControlledRefundDialog({
  payment,
  adminCommerceClient,
  onClose,
  onCompleted,
  onRefreshStatus,
}) {
  const [reason, setReason] = useState('');
  const [idempotencyKey] = useState(() => generateRefundIdempotencyKey(payment?.id));
  const [submitting, setSubmitting] = useState(false);
  const [validationError, setValidationError] = useState('');
  const [resultNotice, setResultNotice] = useState(null);
  const [errorNotice, setErrorNotice] = useState(null);
  const [canRetrySameKey, setCanRetrySameKey] = useState(false);
  const submittingRef = useRef(false);

  const dialogRef = useModalAccessibility({
    isOpen: Boolean(payment),
    onClose,
    disabled: submitting,
  });

  if (!payment) return null;

  const elig = getPaymentRefundEligibility(payment);

  async function handleSubmit(e) {
    e.preventDefault();
    if (submittingRef.current) return;

    const trimmedReason = reason.trim();
    if (trimmedReason.length < 3 || trimmedReason.length > 200) {
      setValidationError('Enter a refund reason between 3 and 200 characters.');
      return;
    }

    setValidationError('');
    setErrorNotice(null);
    setResultNotice(null);
    submittingRef.current = true;
    setSubmitting(true);

    try {
      const res = await adminCommerceClient.refundPayment(payment.id, {
        reason: trimmedReason,
        idempotencyKey,
      });

      const status = res?.status || '';
      if (status === 'REFUND_PENDING' || status === 'REFUND_ALREADY_PENDING') {
        setResultNotice({
          variant: 'info',
          title:
            status === 'REFUND_ALREADY_PENDING'
              ? 'Refund Already Submitted (Pending Settlement)'
              : 'Refund Initiated — Awaiting Provider Settlement',
          message:
            'The full primary refund has been accepted by the payment gateway and is currently pending final settlement (confirmed via refund.processed webhook). Order inventory is NOT automatically restocked.',
        });
      } else if (status === 'REFUNDED' || status === 'ALREADY_REFUNDED') {
        setResultNotice({
          variant: 'success',
          title:
            status === 'ALREADY_REFUNDED'
              ? 'Payment Already Refunded'
              : 'Full Primary Refund Processed',
          message:
            'The full primary refund has been confirmed and recorded. Consumed order inventory is preserved without automatic restocking.',
        });
      } else {
        setResultNotice({
          variant: 'warning',
          title: `Refund Status: ${status || 'Updated'}`,
          message: 'Refresh payment status to inspect the latest provider state.',
        });
      }

      setCanRetrySameKey(false);
      onCompleted(res);
    } catch (err) {
      const mapped = mapAdminCommerceError(err, 'Unable to initiate controlled refund.');
      setErrorNotice(mapped);
      const isAmbiguous =
        mapped.code === 'PROVIDER_TIMEOUT' ||
        mapped.code === 'PROVIDER_NETWORK_ERROR' ||
        mapped.code === 'NETWORK_ERROR' ||
        mapped.code === 'REFUND_PERSISTENCE_RECONCILIATION_REQUIRED';
      setCanRetrySameKey(isAmbiguous);
      if (
        mapped.code === 'ALREADY_REFUNDED' ||
        mapped.code === 'REFUND_IN_PROGRESS' ||
        mapped.code === 'DUPLICATE_CAPTURE_RECONCILIATION_REQUIRED'
      ) {
        onRefreshStatus();
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="pr-modal-backdrop" role="presentation">
      <div
        ref={dialogRef}
        className="pr-modal-card pr-admin-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="controlled-refund-dialog-title"
        tabIndex={-1}
      >
        <div className="pr-modal-head">
          <div>
            <span className="pr-eyebrow">Controlled Full Primary Refund</span>
            <h3 id="controlled-refund-dialog-title" style={{ fontSize: '20px', marginTop: '4px' }}>
              Refund {payment.orderNumber || payment.orderId || 'Payment'}
            </h3>
          </div>
          <button
            type="button"
            className="pr-btn pr-btn--ghost pr-btn--sm"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close controlled refund dialog"
          >
            ✕
          </button>
        </div>

        <div className="pr-admin-refund-summary">
          <div className="pr-summary-row">
            <span className="pr-muted">Order Reference</span>
            <strong>{payment.orderNumber || payment.orderId || '—'}</strong>
          </div>
          <div className="pr-summary-row">
            <span className="pr-muted">Gateway Payment Reference</span>
            <code style={{ fontSize: '12px' }}>
              {payment.gatewayPaymentId || payment.gatewayOrderId || payment.id}
            </code>
          </div>
          <div className="pr-summary-row">
            <span className="pr-muted">Server-Authoritative Full Refund Amount</span>
            <strong
              style={{ color: 'var(--pr-gold)', fontSize: '16px' }}
              data-testid="refund-dialog-amount"
            >
              {formatCurrency(payment.amount, payment.currency)}
            </strong>
          </div>
          <div className="pr-summary-row">
            <span className="pr-muted">Refund Idempotency Key</span>
            <code style={{ fontSize: '11px' }} data-testid="refund-dialog-idempotency-key">
              {idempotencyKey}
            </code>
          </div>
        </div>

        <div style={{ marginBottom: '14px' }}>
          <AlertBanner variant="info" title="Full Primary Refund Policy">
            Only the server-calculated full primary payment amount can be refunded here (partial
            refunds are not supported). Issuing a refund does <strong>not</strong> automatically
            restock already-consumed ingredients.
          </AlertBanner>
        </div>

        {!elig.canRefund && !resultNotice && (
          <div style={{ marginBottom: '14px' }}>
            <AlertBanner variant="warning" title="Refund Blocked">
              {elig.blockedReason}
            </AlertBanner>
          </div>
        )}

        {errorNotice && (
          <div style={{ marginBottom: '14px' }}>
            <AlertBanner variant={errorNotice.variant} title={errorNotice.title}>
              <div>{errorNotice.message}</div>
              {canRetrySameKey && (
                <div style={{ marginTop: '8px', fontSize: '12.5px' }}>
                  If you refresh status first and confirm no refund was created, submitting again
                  reuses the same idempotency key above to prevent duplicate refunds.
                </div>
              )}
            </AlertBanner>
          </div>
        )}

        {resultNotice && (
          <div style={{ marginBottom: '14px' }} data-testid="refund-dialog-result">
            <AlertBanner variant={resultNotice.variant} title={resultNotice.title}>
              {resultNotice.message}
            </AlertBanner>
          </div>
        )}

        {resultNotice ? (
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
            <button
              type="button"
              className="pr-btn pr-btn--primary pr-btn--sm"
              onClick={onClose}
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            <div className="pr-field" style={{ marginBottom: '14px' }}>
              <label htmlFor="refund-reason-input" className="pr-label">
                Refund Reason <span style={{ color: 'var(--pr-fire)' }}>*</span> (3–200 characters)
              </label>
              <textarea
                id="refund-reason-input"
                className="pr-input"
                rows={3}
                minLength={3}
                maxLength={200}
                required
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (validationError) setValidationError('');
                }}
                placeholder="e.g. Customer requested full refund due to kitchen delay"
                disabled={submitting || !elig.canRefund}
              />
              {validationError && (
                <div style={{ color: '#fca5a5', fontSize: '12.5px', marginTop: '4px' }}>
                  {validationError}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', flexWrap: 'wrap' }}>
              {canRetrySameKey && (
                <button
                  type="button"
                  className="pr-btn pr-btn--ghost pr-btn--sm"
                  onClick={onRefreshStatus}
                  disabled={submitting}
                >
                  Refresh Payment Status
                </button>
              )}
              <button
                type="button"
                className="pr-btn pr-btn--ghost pr-btn--sm"
                onClick={onClose}
                disabled={submitting}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="pr-btn pr-btn--primary pr-btn--sm"
                disabled={submitting || !elig.canRefund}
                data-testid="confirm-controlled-refund-btn"
              >
                {submitting
                  ? 'Submitting Refund…'
                  : `Confirm Full Refund (${formatCurrency(payment.amount, payment.currency)})`}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

// ===========================================================================
// 4. ADMIN ORDERS PANEL (GET /api/admin/orders + Detail + Fulfillment)
// ===========================================================================
export function AdminOrdersPanel({
  adminCommerceClient,
  refreshToken = 0,
  onDataMutated = () => {},
}) {
  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 15, total: 0, totalPages: 0 });
  const [loading, setLoading] = useState(true);
  const [errorNotice, setErrorNotice] = useState(null);
  const [statusBanner, setStatusBanner] = useState('');

  // Filters
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('all');
  const [fulfillmentStatus, setFulfillmentStatus] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [page, setPage] = useState(1);

  // Dialogs
  const [detailOrderId, setDetailOrderId] = useState(null);
  const [detailRefreshNonce, setDetailRefreshNonce] = useState(0);
  const [transitionTarget, setTransitionTarget] = useState(null); // { order, transition }
  const [refundTarget, setRefundTarget] = useState(null);

  const requestSeqRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadOrders = useCallback(
    async (signal) => {
      if (startDate && endDate && Date.parse(startDate) > Date.parse(endDate)) {
        setErrorNotice({
          variant: 'warning',
          title: 'Invalid Date Range',
          message: 'Start date must be earlier than or equal to end date.',
        });
        setLoading(false);
        return;
      }

      const seq = ++requestSeqRef.current;
      setLoading(true);
      setErrorNotice(null);

      try {
        const res = await adminCommerceClient.listOrders(
          {
            paymentStatus,
            fulfillmentStatus,
            search: debouncedSearch,
            startDate: toStartOfDayIso(startDate),
            endDate: toEndOfDayIso(endDate),
            page,
            limit: 15,
          },
          { signal }
        );
        if (signal?.aborted || seq !== requestSeqRef.current) return;
        setItems(Array.isArray(res?.items) ? res.items : []);
        setPagination(
          res?.pagination || { page, limit: 15, total: 0, totalPages: 0 }
        );
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted || seq !== requestSeqRef.current) return;
        setErrorNotice(mapAdminCommerceError(err, 'Unable to load orders queue.'));
      } finally {
        if (!signal?.aborted && seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [
      adminCommerceClient,
      paymentStatus,
      fulfillmentStatus,
      debouncedSearch,
      startDate,
      endDate,
      page,
    ]
  );

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) loadOrders(controller.signal);
    });
    return () => controller.abort();
  }, [loadOrders, refreshToken]);

  function handleClearFilters() {
    setSearchInput('');
    setDebouncedSearch('');
    setPaymentStatus('all');
    setFulfillmentStatus('all');
    setStartDate('');
    setEndDate('');
    setPage(1);
    setErrorNotice(null);
  }

  function handleTransitionSuccess(updatedOrder) {
    setTransitionTarget(null);
    setStatusBanner(
      `Order ${updatedOrder?.orderNumber || ''} updated to ${updatedOrder?.fulfillmentStatus || 'next stage'}.`
    );
    setDetailRefreshNonce((n) => n + 1);
    onDataMutated();
    loadOrders();
  }

  return (
    <section className="pr-glass-card" aria-label="Order Management Queue">
      <div className="pr-filter-bar" style={{ marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontSize: '20px' }}>Order Management Queue</h2>
          <p className="pr-muted" style={{ fontSize: '13px', marginTop: '4px' }}>
            Live orders from <code>GET /api/admin/orders</code> with single-step server-enforced
            fulfillment progression.
          </p>
        </div>
        <button
          type="button"
          className="pr-btn pr-btn--ghost pr-btn--sm"
          onClick={() => loadOrders()}
          disabled={loading}
        >
          {loading ? 'Refreshing…' : 'Refresh Orders'}
        </button>
      </div>

      {statusBanner && (
        <div style={{ marginBottom: '14px' }}>
          <AlertBanner variant="success" title="Order Updated">
            {statusBanner}
          </AlertBanner>
        </div>
      )}

      {errorNotice && (
        <div style={{ marginBottom: '14px' }}>
          <AlertBanner variant={errorNotice.variant} title={errorNotice.title}>
            {errorNotice.message}
          </AlertBanner>
        </div>
      )}

      <div className="pr-admin-filter-row" role="search" aria-label="Filter orders">
        <input
          type="search"
          aria-label="Search orders by order number or recipient name"
          className="pr-input pr-admin-filter-search"
          placeholder="Search PR-YYYYMMDD-XXXXXX or recipient…"
          maxLength={80}
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
        />

        <select
          aria-label="Filter orders by payment status"
          className="pr-input pr-admin-filter-select"
          value={paymentStatus}
          onChange={(e) => {
            setPaymentStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All Payment Statuses</option>
          {ORDER_PAYMENT_STATUSES.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter orders by fulfillment status"
          className="pr-input pr-admin-filter-select"
          value={fulfillmentStatus}
          onChange={(e) => {
            setFulfillmentStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All Fulfillment Stages</option>
          {ORDER_FULFILLMENT_STATUSES.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <input
          type="date"
          aria-label="Order start date"
          className="pr-input pr-admin-filter-date"
          value={startDate}
          onChange={(e) => {
            setStartDate(e.target.value);
            setPage(1);
          }}
        />
        <input
          type="date"
          aria-label="Order end date"
          className="pr-input pr-admin-filter-date"
          value={endDate}
          onChange={(e) => {
            setEndDate(e.target.value);
            setPage(1);
          }}
        />

        <button
          type="button"
          className="pr-btn pr-btn--ghost pr-btn--sm"
          onClick={handleClearFilters}
        >
          Clear Filters
        </button>
      </div>

      <div className="pr-table-wrap">
        <table className="pr-table">
          <thead>
            <tr>
              <th>Order Number</th>
              <th>Customer</th>
              <th>Placed At</th>
              <th>Items</th>
              <th>Total</th>
              <th>Payment</th>
              <th>Fulfillment</th>
              <th>Reconciliation</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', padding: '28px', color: 'var(--pr-muted)' }}>
                  Loading orders queue…
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', padding: '28px', color: 'var(--pr-muted)' }}>
                  No orders found for the selected filters.
                </td>
              </tr>
            ) : (
              items.map((order) => {
                const nextTransition = getNextTransition(order);
                return (
                  <tr key={order.id} data-testid={`admin-order-row-${order.orderNumber || order.id}`}>
                    <td>
                      <code style={{ fontWeight: 700 }}>{order.orderNumber || order.id}</code>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>
                        {order.deliveryAddress?.recipientName || '—'}
                      </div>
                      <div className="pr-muted" style={{ fontSize: '11.5px' }}>
                        {order.deliveryAddress?.city || ''}
                      </div>
                    </td>
                    <td style={{ whiteSpace: 'nowrap', fontSize: '12px' }}>
                      {formatOrderDateTime(order.createdAt)}
                    </td>
                    <td>{order.itemsCount ?? (Array.isArray(order.items) ? order.items.length : 0)}</td>
                    <td style={{ fontWeight: 700, color: 'var(--pr-gold)', whiteSpace: 'nowrap' }}>
                      {formatCurrency(order.totalAmount, order.currency)}
                    </td>
                    <td>
                      <PaymentStatusBadge status={order.paymentStatus} />
                    </td>
                    <td>
                      <OrderStatusBadge status={order.fulfillmentStatus} />
                    </td>
                    <td>
                      <ReconciliationPill status={order.reconciliationStatus} />
                    </td>
                    <td>
                      <div className="pr-admin-action-cell">
                        <button
                          type="button"
                          className="pr-btn pr-btn--ghost pr-btn--sm"
                          onClick={() => setDetailOrderId(order.id)}
                        >
                          View Details
                        </button>
                        {nextTransition && (
                          <button
                            type="button"
                            className="pr-btn pr-btn--primary pr-btn--sm"
                            onClick={() => setTransitionTarget({ order, transition: nextTransition })}
                          >
                            {nextTransition.buttonLabel}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {pagination.totalPages > 1 && (
        <div className="pr-pagination-bar">
          <span className="pr-muted" style={{ fontSize: '13px' }}>
            Page {pagination.page} of {pagination.totalPages} ({pagination.total} orders)
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              disabled={pagination.page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </button>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              disabled={pagination.page >= pagination.totalPages || loading}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      )}

      {detailOrderId && (
        <AdminOrderDetailDialog
          orderId={detailOrderId}
          adminCommerceClient={adminCommerceClient}
          refreshNonce={detailRefreshNonce}
          onClose={() => setDetailOrderId(null)}
          onRequestTransition={(order, transition) => setTransitionTarget({ order, transition })}
          onRequestRefund={(pay) => setRefundTarget(pay)}
        />
      )}

      {transitionTarget && (
        <FulfillmentTransitionDialog
          order={transitionTarget.order}
          transition={transitionTarget.transition}
          adminCommerceClient={adminCommerceClient}
          onClose={() => setTransitionTarget(null)}
          onSuccess={handleTransitionSuccess}
          onConflictRefresh={() => {
            setDetailRefreshNonce((n) => n + 1);
            loadOrders();
            onDataMutated();
          }}
        />
      )}

      {refundTarget && (
        <ControlledRefundDialog
          payment={refundTarget}
          adminCommerceClient={adminCommerceClient}
          onClose={() => setRefundTarget(null)}
          onCompleted={() => {
            setDetailRefreshNonce((n) => n + 1);
            loadOrders();
            onDataMutated();
          }}
          onRefreshStatus={() => {
            setDetailRefreshNonce((n) => n + 1);
            loadOrders();
            onDataMutated();
          }}
        />
      )}
    </section>
  );
}

// ===========================================================================
// 5. ADMIN PAYMENTS PANEL (GET /api/admin/payments + Controlled Refund)
// ===========================================================================
export function AdminPaymentsPanel({
  adminCommerceClient,
  refreshToken = 0,
  onDataMutated = () => {},
}) {
  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 15, total: 0, totalPages: 0 });
  const [loading, setLoading] = useState(true);
  const [errorNotice, setErrorNotice] = useState(null);

  // Filters
  const [verificationStatus, setVerificationStatus] = useState('all');
  const [reconciliationStatus, setReconciliationStatus] = useState('all');
  const [gateway, setGateway] = useState('all');
  const [page, setPage] = useState(1);

  const [refundTarget, setRefundTarget] = useState(null);
  const requestSeqRef = useRef(0);

  const loadPayments = useCallback(
    async (signal) => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      setErrorNotice(null);
      try {
        const res = await adminCommerceClient.listPayments(
          {
            verificationStatus,
            reconciliationStatus,
            gateway,
            page,
            limit: 15,
          },
          { signal }
        );
        if (signal?.aborted || seq !== requestSeqRef.current) return;
        setItems(Array.isArray(res?.items) ? res.items : []);
        setPagination(res?.pagination || { page, limit: 15, total: 0, totalPages: 0 });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted || seq !== requestSeqRef.current) return;
        setErrorNotice(mapAdminCommerceError(err, 'Unable to load payment verification ledger.'));
      } finally {
        if (!signal?.aborted && seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [adminCommerceClient, verificationStatus, reconciliationStatus, gateway, page]
  );

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) loadPayments(controller.signal);
    });
    return () => controller.abort();
  }, [loadPayments, refreshToken]);

  function handleClearFilters() {
    setVerificationStatus('all');
    setReconciliationStatus('all');
    setGateway('all');
    setPage(1);
  }

  return (
    <section className="pr-glass-card" aria-label="Payment Verification & Refund Ledger">
      <div className="pr-filter-bar" style={{ marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontSize: '20px' }}>Payment Verification &amp; Reconciliation Ledger</h2>
          <p className="pr-muted" style={{ fontSize: '13px', marginTop: '4px' }}>
            Sanitized payment records from <code>GET /api/admin/payments</code> with controlled
            full primary refunds.
          </p>
        </div>
        <button
          type="button"
          className="pr-btn pr-btn--ghost pr-btn--sm"
          onClick={() => loadPayments()}
          disabled={loading}
        >
          {loading ? 'Refreshing…' : 'Refresh Payments'}
        </button>
      </div>

      {errorNotice && (
        <div style={{ marginBottom: '14px' }}>
          <AlertBanner variant={errorNotice.variant} title={errorNotice.title}>
            {errorNotice.message}
          </AlertBanner>
        </div>
      )}

      <div className="pr-admin-filter-row" role="search" aria-label="Filter payments">
        <select
          aria-label="Filter payments by verification status"
          className="pr-input pr-admin-filter-select"
          value={verificationStatus}
          onChange={(e) => {
            setVerificationStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All Verification Statuses</option>
          {PAYMENT_VERIFICATION_STATUSES.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter payments by reconciliation status"
          className="pr-input pr-admin-filter-select"
          value={reconciliationStatus}
          onChange={(e) => {
            setReconciliationStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All Reconciliation States</option>
          {PAYMENT_RECONCILIATION_STATUSES.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter payments by gateway"
          className="pr-input pr-admin-filter-select"
          value={gateway}
          onChange={(e) => {
            setGateway(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All Gateways</option>
          {PAYMENT_GATEWAYS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          className="pr-btn pr-btn--ghost pr-btn--sm"
          onClick={handleClearFilters}
        >
          Clear Filters
        </button>
      </div>

      <div className="pr-table-wrap">
        <table className="pr-table">
          <thead>
            <tr>
              <th>Order Ref</th>
              <th>Gateway &amp; Refs</th>
              <th>Amount</th>
              <th>Verification</th>
              <th>Refund Status</th>
              <th>Reconciliation &amp; Secondaries</th>
              <th>Recorded</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={8} style={{ textAlign: 'center', padding: '28px', color: 'var(--pr-muted)' }}>
                  Loading payment verification ledger…
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={8} style={{ textAlign: 'center', padding: '28px', color: 'var(--pr-muted)' }}>
                  No payment records found for the selected filters.
                </td>
              </tr>
            ) : (
              items.map((pay) => {
                const elig = getPaymentRefundEligibility(pay);
                const secondaries = Array.isArray(pay.secondaryCapturedPayments)
                  ? pay.secondaryCapturedPayments
                  : [];
                return (
                  <tr key={pay.id} data-testid={`admin-payment-row-${pay.gatewayPaymentId || pay.id}`}>
                    <td>
                      <code style={{ fontWeight: 700 }}>{pay.orderNumber || pay.orderId || '—'}</code>
                    </td>
                    <td>
                      <div style={{ textTransform: 'capitalize', fontWeight: 600 }}>
                        {pay.gateway}
                      </div>
                      <div className="pr-muted" style={{ fontSize: '11px' }}>
                        Order: {pay.gatewayOrderId || (pay.gatewayOrderPending ? 'Pending claim' : '—')}
                      </div>
                      {pay.gatewayPaymentId && (
                        <div className="pr-muted" style={{ fontSize: '11px' }}>
                          Pay: <code>{pay.gatewayPaymentId}</code>
                        </div>
                      )}
                    </td>
                    <td style={{ fontWeight: 700, color: 'var(--pr-gold)', whiteSpace: 'nowrap' }}>
                      {formatCurrency(pay.amount, pay.currency)}
                    </td>
                    <td>
                      <StatusPill meta={VERIFICATION_BADGE_META[pay.verificationStatus]} />
                      {pay.failureReason && (
                        <div className="pr-muted" style={{ fontSize: '11px', marginTop: '4px' }}>
                          {pay.failureReason}
                        </div>
                      )}
                    </td>
                    <td>
                      <StatusPill
                        meta={
                          pay.refundPendingClaim
                            ? REFUND_STATUS_META.pending
                            : REFUND_STATUS_META[pay.refundStatus]
                        }
                      />
                      {pay.refundId && (
                        <div className="pr-muted" style={{ fontSize: '11px', marginTop: '4px' }}>
                          Ref: <code>{pay.refundId}</code>
                        </div>
                      )}
                      {elig.isPartialExternalRefund && (
                        <div
                          style={{ fontSize: '11.5px', color: '#ffd166', marginTop: '4px', fontWeight: 600 }}
                          data-testid={`partial-external-refund-${pay.id}`}
                        >
                          Partial external refund recorded:{' '}
                          {formatCurrency(pay.refundAmount, pay.currency)} of{' '}
                          {formatCurrency(pay.amount, pay.currency)}
                        </div>
                      )}
                    </td>
                    <td>
                      <ReconciliationPill status={pay.reconciliationStatus} />
                      {secondaries.length > 0 && (
                        <div style={{ fontSize: '11.5px', marginTop: '6px' }}>
                          <strong>{secondaries.length} secondary capture(s):</strong>
                          <ul style={{ margin: '4px 0 0 14px', padding: 0 }}>
                            {secondaries.map((sec) => (
                              <li key={sec.paymentId}>
                                <code>{sec.paymentId}</code> (
                                {formatCurrency(sec.amount, sec.currency || pay.currency)} ·{' '}
                                {sec.refundStatus || 'none'})
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {elig.overflowCount > 0 && (
                        <div
                          style={{ fontSize: '11.5px', color: '#fca5a5', marginTop: '4px', fontWeight: 600 }}
                          data-testid={`overflow-capture-warning-${pay.id}`}
                        >
                          +{elig.overflowCount} overflow duplicate capture(s) truncated — check gateway
                          reconciliation ledger.
                        </div>
                      )}
                    </td>
                    <td style={{ whiteSpace: 'nowrap', fontSize: '12px' }}>
                      <div>{formatOrderDateTime(pay.createdAt)}</div>
                      {pay.verifiedAt && (
                        <div className="pr-muted" style={{ fontSize: '11px' }}>
                          Verified: {formatOrderDateTime(pay.verifiedAt)}
                        </div>
                      )}
                      {pay.refundedAt && (
                        <div className="pr-muted" style={{ fontSize: '11px' }}>
                          Refunded: {formatOrderDateTime(pay.refundedAt)}
                        </div>
                      )}
                    </td>
                    <td>
                      {elig.canRefund ? (
                        <button
                          type="button"
                          className="pr-btn pr-btn--primary pr-btn--sm"
                          onClick={() => setRefundTarget(pay)}
                        >
                          Refund Full Amount
                        </button>
                      ) : elig.hasUnresolvedDuplicates && pay.verificationStatus === 'verified' ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                          <button
                            type="button"
                            className="pr-btn pr-btn--ghost pr-btn--sm"
                            disabled
                            title={elig.blockedReason}
                          >
                            Refund Blocked
                          </button>
                          <span className="pr-muted" style={{ fontSize: '11px' }}>
                            Reconcile duplicate capture(s) first
                          </span>
                        </div>
                      ) : (
                        <span className="pr-muted" style={{ fontSize: '12px' }}>
                          {elig.blockedReason || '—'}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {pagination.totalPages > 1 && (
        <div className="pr-pagination-bar">
          <span className="pr-muted" style={{ fontSize: '13px' }}>
            Page {pagination.page} of {pagination.totalPages} ({pagination.total} payments)
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              disabled={pagination.page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </button>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              disabled={pagination.page >= pagination.totalPages || loading}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      )}

      {refundTarget && (
        <ControlledRefundDialog
          payment={refundTarget}
          adminCommerceClient={adminCommerceClient}
          onClose={() => setRefundTarget(null)}
          onCompleted={() => {
            loadPayments();
            onDataMutated();
          }}
          onRefreshStatus={() => {
            loadPayments();
            onDataMutated();
          }}
        />
      )}
    </section>
  );
}

// ===========================================================================
// 6. MANUAL EXPIRED RESERVATION SWEEP DIALOG
// ===========================================================================
function ManualSweepDialog({
  expiredActiveCount,
  adminCommerceClient,
  onClose,
  onSwept,
}) {
  const [batchSize, setBatchSize] = useState('25');
  const [submitting, setSubmitting] = useState(false);
  const [errorNotice, setErrorNotice] = useState(null);
  const [sweepResult, setSweepResult] = useState(null);
  const submittingRef = useRef(false);

  const dialogRef = useModalAccessibility({
    isOpen: true,
    onClose,
    disabled: submitting,
  });

  async function handleConfirmSweep(e) {
    e.preventDefault();
    if (submittingRef.current) return;

    const parsed = Number(batchSize);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
      setErrorNotice({
        variant: 'warning',
        title: 'Invalid Batch Size',
        message: 'Batch size must be an integer between 1 and 50.',
      });
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setErrorNotice(null);

    try {
      const res = await adminCommerceClient.sweepExpiredReservations({ batchSize: parsed });
      setSweepResult(res);
      onSwept(res);
    } catch (err) {
      setErrorNotice(mapAdminCommerceError(err, 'Unable to sweep expired reservations.'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="pr-modal-backdrop" role="presentation">
      <div
        ref={dialogRef}
        className="pr-modal-card pr-admin-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sweep-reservations-dialog-title"
        tabIndex={-1}
      >
        <div className="pr-modal-head">
          <div>
            <span className="pr-eyebrow">Manual Reservation Sweeper</span>
            <h3 id="sweep-reservations-dialog-title" style={{ fontSize: '20px', marginTop: '4px' }}>
              Sweep Expired Unpaid Reservations
            </h3>
          </div>
          <button
            type="button"
            className="pr-btn pr-btn--ghost pr-btn--sm"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close reservation sweep dialog"
          >
            ✕
          </button>
        </div>

        <p className="pr-muted" style={{ fontSize: '14px', marginBottom: '14px' }}>
          Reclaims held ingredient inventory for expired unpaid orders (currently{' '}
          <strong>{expiredActiveCount}</strong> expired active hold(s) reported). Any expired order
          with uncertain or captured gateway state is safely deferred for reconciliation rather than
          force-released.
        </p>

        {errorNotice && (
          <div style={{ marginBottom: '14px' }}>
            <AlertBanner variant={errorNotice.variant} title={errorNotice.title}>
              {errorNotice.message}
            </AlertBanner>
          </div>
        )}

        {sweepResult ? (
          <div data-testid="sweep-result-summary">
            <AlertBanner
              variant={
                sweepResult.failedCount > 0 || sweepResult.deferredForReconciliationCount > 0
                  ? 'warning'
                  : 'success'
              }
              title="Sweep Completed"
            >
              <div style={{ fontSize: '13.5px', lineHeight: 1.6 }}>
                <div>
                  Swept total: <strong>{sweepResult.sweptCount}</strong> (tracked:{' '}
                  <strong>{sweepResult.sweptTrackedCount}</strong>, untracked:{' '}
                  <strong>{sweepResult.sweptUntrackedCount}</strong>)
                </div>
                <div>
                  Deferred for reconciliation:{' '}
                  <strong>{sweepResult.deferredForReconciliationCount}</strong> · Skipped:{' '}
                  <strong>{sweepResult.skippedCount}</strong> · Failed:{' '}
                  <strong>{sweepResult.failedCount}</strong>
                </div>
                {sweepResult.checkedAt && (
                  <div className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
                    Checked at: {formatOrderDateTime(sweepResult.checkedAt)}
                  </div>
                )}
              </div>
            </AlertBanner>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '14px' }}>
              <button
                type="button"
                className="pr-btn pr-btn--primary pr-btn--sm"
                onClick={onClose}
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleConfirmSweep}>
            <div className="pr-field" style={{ marginBottom: '16px' }}>
              <label htmlFor="sweep-batch-size-input" className="pr-label">
                Batch Size (1–50, default 25)
              </label>
              <input
                id="sweep-batch-size-input"
                type="number"
                min={1}
                max={50}
                step={1}
                className="pr-input"
                value={batchSize}
                onChange={(e) => setBatchSize(e.target.value)}
                disabled={submitting}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="pr-btn pr-btn--ghost pr-btn--sm"
                onClick={onClose}
                disabled={submitting}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="pr-btn pr-btn--primary pr-btn--sm"
                disabled={submitting}
                data-testid="confirm-sweep-reservations-btn"
              >
                {submitting ? 'Sweeping…' : 'Confirm Sweep'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

// ===========================================================================
// 7. ADMIN RESERVATIONS PANEL (GET /api/admin/reservations + Manual Sweep)
// ===========================================================================
export function AdminReservationsPanel({
  adminCommerceClient,
  refreshToken = 0,
  onDataMutated = () => {},
}) {
  const [items, setItems] = useState([]);
  const [summary, setSummary] = useState({ activeCount: 0, expiredActiveCount: 0 });
  const [pagination, setPagination] = useState({ page: 1, limit: 15, total: 0, totalPages: 0 });
  const [loading, setLoading] = useState(true);
  const [errorNotice, setErrorNotice] = useState(null);
  const [lastSweepBanner, setLastSweepBanner] = useState('');

  // Filters
  const [status, setStatus] = useState('all');
  const [expiredOnly, setExpiredOnly] = useState(false);
  const [page, setPage] = useState(1);

  const [sweepDialogOpen, setSweepDialogOpen] = useState(false);
  const requestSeqRef = useRef(0);

  const loadReservations = useCallback(
    async (signal) => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      setErrorNotice(null);
      try {
        const res = await adminCommerceClient.listReservations(
          {
            status,
            expiredOnly,
            page,
            limit: 15,
          },
          { signal }
        );
        if (signal?.aborted || seq !== requestSeqRef.current) return;
        setItems(Array.isArray(res?.items) ? res.items : []);
        setSummary(res?.summary || { activeCount: 0, expiredActiveCount: 0 });
        setPagination(res?.pagination || { page, limit: 15, total: 0, totalPages: 0 });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted || seq !== requestSeqRef.current) return;
        setErrorNotice(mapAdminCommerceError(err, 'Unable to load inventory reservations.'));
      } finally {
        if (!signal?.aborted && seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [adminCommerceClient, status, expiredOnly, page]
  );

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) loadReservations(controller.signal);
    });
    return () => controller.abort();
  }, [loadReservations, refreshToken]);

  function handleClearFilters() {
    setStatus('all');
    setExpiredOnly(false);
    setPage(1);
  }

  return (
    <section className="pr-glass-card" aria-label="Inventory Reservations Management">
      <div className="pr-filter-bar" style={{ marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontSize: '20px' }}>Inventory Reservations</h2>
          <p className="pr-muted" style={{ fontSize: '13px', marginTop: '4px' }}>
            Live holds from <code>GET /api/admin/reservations</code>. Reservations use explicit
            transactional release — no MongoDB TTL auto-deletion.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="pr-btn pr-btn--ghost pr-btn--sm"
            onClick={() => loadReservations()}
            disabled={loading}
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
          <button
            type="button"
            className="pr-btn pr-btn--primary pr-btn--sm"
            onClick={() => setSweepDialogOpen(true)}
            data-testid="open-sweep-reservations-btn"
          >
            Sweep Expired Reservations
          </button>
        </div>
      </div>

      <div className="pr-status-group" style={{ marginBottom: '14px' }}>
        <span className="pr-status-pill pr-status-pill--info" data-testid="reservations-active-count">
          Active Holds: <strong>{summary.activeCount}</strong>
        </span>
        <span
          className={`pr-status-pill ${summary.expiredActiveCount > 0 ? 'pr-status-pill--danger' : 'pr-status-pill--neutral'}`}
          data-testid="reservations-expired-active-count"
        >
          Expired (Not Yet Released): <strong>{summary.expiredActiveCount}</strong>
        </span>
      </div>

      {lastSweepBanner && (
        <div style={{ marginBottom: '14px' }}>
          <AlertBanner variant="info" title="Last Manual Sweep Summary">
            {lastSweepBanner}
          </AlertBanner>
        </div>
      )}

      {errorNotice && (
        <div style={{ marginBottom: '14px' }}>
          <AlertBanner variant={errorNotice.variant} title={errorNotice.title}>
            {errorNotice.message}
          </AlertBanner>
        </div>
      )}

      <div className="pr-admin-filter-row" role="search" aria-label="Filter reservations">
        <select
          aria-label="Filter reservations by status"
          className="pr-input pr-admin-filter-select"
          value={status}
          disabled={expiredOnly}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All Reservation Statuses</option>
          {RESERVATION_STATUSES.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <label className="pr-admin-checkbox-label">
          <input
            type="checkbox"
            checked={expiredOnly}
            onChange={(e) => {
              setExpiredOnly(e.target.checked);
              setPage(1);
            }}
          />
          <span>Expired Active Holds Only</span>
        </label>

        <button
          type="button"
          className="pr-btn pr-btn--ghost pr-btn--sm"
          onClick={handleClearFilters}
        >
          Clear Filters
        </button>
      </div>

      <div className="pr-table-wrap">
        <table className="pr-table">
          <thead>
            <tr>
              <th>Order Ref</th>
              <th>Status</th>
              <th>Reserved Ingredients</th>
              <th>Created</th>
              <th>Expires At</th>
              <th>Resolution</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: '28px', color: 'var(--pr-muted)' }}>
                  Loading inventory reservations…
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: '28px', color: 'var(--pr-muted)' }}>
                  No inventory reservations found for the selected filters.
                </td>
              </tr>
            ) : (
              items.map((res) => (
                <tr key={res.id} data-testid={`admin-reservation-row-${res.orderNumber || res.id}`}>
                  <td>
                    <code style={{ fontWeight: 700 }}>{res.orderNumber || res.orderId || '—'}</code>
                  </td>
                  <td>
                    <StatusPill
                      meta={
                        res.isExpired
                          ? { label: 'Expired — Not Yet Released', tone: 'danger', icon: '!' }
                          : res.status === 'active'
                            ? { label: 'Active Hold', tone: 'warning', icon: '◷' }
                            : res.status === 'consumed'
                              ? { label: 'Consumed', tone: 'success', icon: '✓' }
                              : { label: 'Released', tone: 'info', icon: '↺' }
                      }
                    />
                  </td>
                  <td>
                    {Array.isArray(res.items) && res.items.length > 0 ? (
                      <ul style={{ margin: 0, paddingLeft: '16px', fontSize: '12.5px' }}>
                        {res.items.map((item) => (
                          <li key={`${item.ingredientId}-${item.quantity}`}>
                            {item.ingredientName || item.ingredientId}: <strong>{item.quantity}</strong>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="pr-muted">—</span>
                    )}
                  </td>
                  <td style={{ whiteSpace: 'nowrap', fontSize: '12px' }}>
                    {formatOrderDateTime(res.createdAt)}
                  </td>
                  <td style={{ whiteSpace: 'nowrap', fontSize: '12px' }}>
                    {formatOrderDateTime(res.expiresAt)}
                  </td>
                  <td style={{ fontSize: '12px' }}>
                    {res.consumedAt && (
                      <div>Consumed: {formatOrderDateTime(res.consumedAt)}</div>
                    )}
                    {res.releasedAt && (
                      <div>
                        Released: {formatOrderDateTime(res.releasedAt)}
                        {res.releaseReason ? ` (${res.releaseReason})` : ''}
                      </div>
                    )}
                    {!res.consumedAt && !res.releasedAt && (
                      <span className="pr-muted">
                        {res.isExpired ? 'Awaiting sweep or reconciliation' : 'Holding stock'}
                      </span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {pagination.totalPages > 1 && (
        <div className="pr-pagination-bar">
          <span className="pr-muted" style={{ fontSize: '13px' }}>
            Page {pagination.page} of {pagination.totalPages} ({pagination.total} reservations)
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              disabled={pagination.page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </button>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              disabled={pagination.page >= pagination.totalPages || loading}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      )}

      {sweepDialogOpen && (
        <ManualSweepDialog
          expiredActiveCount={summary.expiredActiveCount}
          adminCommerceClient={adminCommerceClient}
          onClose={() => setSweepDialogOpen(false)}
          onSwept={(res) => {
            setLastSweepBanner(
              `Swept ${res.sweptCount} expired order(s) (tracked: ${res.sweptTrackedCount}, untracked: ${res.sweptUntrackedCount}, deferred: ${res.deferredForReconciliationCount}, skipped: ${res.skippedCount}, failed: ${res.failedCount}).`
            );
            loadReservations();
            onDataMutated();
          }}
        />
      )}
    </section>
  );
}
