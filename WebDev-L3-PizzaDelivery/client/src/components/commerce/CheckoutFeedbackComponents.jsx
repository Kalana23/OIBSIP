import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertBanner } from '../AlertBanner';
import { formatCurrency } from '../../utils/catalogAssets';

export function CheckoutErrorNotice({
  notice,
  onConfirmUpdatedPrice = null,
  onRefreshOrder = null,
}) {
  if (!notice) return null;

  return (
    <div style={{ marginBottom: '18px' }}>
      <AlertBanner variant={notice.variant || 'error'} title={notice.title}>
        <p>{notice.message}</p>

        {notice.code === 'PRICE_CHANGED' && notice.serverPricing && (
          <div style={{ marginTop: '12px' }}>
            <div style={{ fontSize: '13.5px', marginBottom: '10px' }}>
              Updated server total:{' '}
              <strong>
                {formatCurrency(
                  notice.serverPricing.totalAmount,
                  notice.serverPricing.currency || 'INR'
                )}
              </strong>
            </div>
            {typeof onConfirmUpdatedPrice === 'function' && (
              <button
                type="button"
                className="pr-btn pr-btn--primary pr-btn--sm"
                onClick={() => onConfirmUpdatedPrice(notice.serverPricing)}
              >
                Accept Updated Price &amp; Continue
              </button>
            )}
          </div>
        )}

        {notice.code === 'OUT_OF_STOCK' && (
          <div style={{ marginTop: '12px' }}>
            <Link to="/cart" className="pr-btn pr-btn--secondary pr-btn--sm">
              Adjust Cart Items
            </Link>
          </div>
        )}

        {notice.recoverableOrder && notice.recoverableOrder.id && (
          <div className="pr-inline-actions" style={{ marginTop: '12px' }}>
            <Link
              to={`/orders/${notice.recoverableOrder.id}`}
              className="pr-btn pr-btn--secondary pr-btn--sm"
            >
              View Order {notice.recoverableOrder.orderNumber || ''}
            </Link>
            {typeof onRefreshOrder === 'function' && (
              <button
                type="button"
                className="pr-btn pr-btn--ghost pr-btn--sm"
                onClick={() => onRefreshOrder(notice.recoverableOrder.id)}
              >
                Refresh Status
              </button>
            )}
          </div>
        )}
      </AlertBanner>
    </div>
  );
}

const FAILURE_OUTCOME_COPY = {
  customer_dismissed: {
    variant: 'info',
    title: 'Checkout Window Closed',
    message:
      'You closed the hosted payment window before completing payment. Your order is still awaiting payment until its reservation expires.',
  },
  pending_payment: {
    variant: 'info',
    title: 'Payment Pending',
    message:
      'Your payment attempt is still being processed by the provider. Refresh your order status shortly instead of paying twice.',
  },
  authorized_uncaptured: {
    variant: 'warning',
    title: 'Payment Verification In Progress',
    message:
      'Your payment is authorized at the provider and awaiting final capture confirmation. Please refresh your order status rather than retrying immediately.',
  },
  definitive_failure: {
    variant: 'error',
    title: 'Payment Failed',
    message:
      'The payment provider confirmed this payment attempt failed. Your cart remains available if you would like to place a new order.',
  },
  verified_capture: {
    variant: 'success',
    title: 'Payment Confirmed by Server',
    message:
      'Good news — the server verified that your payment succeeded. You can open your confirmed order receipt below.',
  },
  unknown_provider_outcome: {
    variant: 'warning',
    title: 'Payment Cannot Currently Be Confirmed',
    message:
      'We could not reach the payment provider to confirm the final outcome. Your order reference is preserved—refresh status shortly before retrying.',
  },
};

export function PaymentVerificationState({
  phase,
  outcomeResult = null,
  order = null,
  onRetryPaymentModal = null,
  onRefreshOrder = null,
}) {
  if (phase === 'verifying') {
    return (
      <div className="pr-glass-card pr-loading-box" role="status" aria-live="polite">
        <div className="pr-spinner" aria-hidden="true" />
        <h2 style={{ fontSize: '20px', marginTop: '12px' }}>Verifying your payment...</h2>
        <p className="pr-muted" style={{ fontSize: '14px', maxWidth: '460px' }}>
          Confirming payment signature and captured status directly with the PIZZA RUSH server.
          Please keep this page open.
        </p>
      </div>
    );
  }

  if (!outcomeResult) return null;

  const copy = FAILURE_OUTCOME_COPY[outcomeResult.outcome] || FAILURE_OUTCOME_COPY.unknown_provider_outcome;
  const targetOrder = outcomeResult.order || order;
  const canReopen =
    outcomeResult.outcome === 'customer_dismissed' &&
    !outcomeResult.reservationReleased &&
    typeof onRetryPaymentModal === 'function';

  return (
    <div style={{ marginBottom: '20px' }}>
      <AlertBanner variant={copy.variant} title={copy.title}>
        <p>{copy.message}</p>
        {outcomeResult.reservationReleased && (
          <p style={{ marginTop: '6px', fontSize: '13px' }}>
            Reserved inventory for the cancelled order has been safely released.
          </p>
        )}
        <div className="pr-inline-actions" style={{ marginTop: '12px' }}>
          {canReopen && (
            <button
              type="button"
              className="pr-btn pr-btn--primary pr-btn--sm"
              onClick={onRetryPaymentModal}
            >
              Resume Payment Window
            </button>
          )}
          {targetOrder && targetOrder.id && (
            <Link to={`/orders/${targetOrder.id}`} className="pr-btn pr-btn--secondary pr-btn--sm">
              View Order {targetOrder.orderNumber || ''}
            </Link>
          )}
          {outcomeResult.reconciliationRequired && targetOrder && targetOrder.id && typeof onRefreshOrder === 'function' && (
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              onClick={() => onRefreshOrder(targetOrder.id)}
            >
              Refresh Order Status
            </button>
          )}
        </div>
      </AlertBanner>
    </div>
  );
}

export function OrderEmptyState({
  title,
  message,
  primaryAction = null,
  secondaryAction = null,
}) {
  return (
    <section className="pr-glass-card pr-empty-state">
      <h2 style={{ fontSize: '22px', marginBottom: '8px' }}>{title}</h2>
      <p className="pr-muted" style={{ marginBottom: '20px', maxWidth: '520px', marginInline: 'auto' }}>
        {message}
      </p>
      {(primaryAction || secondaryAction) && (
        <div className="pr-inline-actions" style={{ justifyContent: 'center' }}>
          {primaryAction}
          {secondaryAction}
        </div>
      )}
    </section>
  );
}

export function CancelOrderDialog({
  open,
  orderNumber,
  submitting = false,
  error = '',
  onConfirm,
  onClose,
}) {
  const [reason, setReason] = useState('');
  const cancelBtnRef = useRef(null);
  const previousFocusRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    previousFocusRef.current = document.activeElement;
    if (cancelBtnRef.current) {
      cancelBtnRef.current.focus();
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [open, submitting, onClose]);

  if (!open) return null;

  return (
    <div
      className="pr-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        className="pr-glass-card pr-cancel-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cancel-order-dialog-title"
      >
        <h2 id="cancel-order-dialog-title" style={{ fontSize: '20px', marginBottom: '8px' }}>
          Cancel Unpaid Order {orderNumber || ''}?
        </h2>
        <p className="pr-muted" style={{ fontSize: '14px', marginBottom: '14px', lineHeight: 1.5 }}>
          Cancellation is confirmed only after the server verifies no payment has been captured or
          is currently in flight for this order.
        </p>

        {error && (
          <div style={{ marginBottom: '12px' }}>
            <AlertBanner variant="error" title="Unable to Cancel">
              {error}
            </AlertBanner>
          </div>
        )}

        <div className="pr-field" style={{ marginBottom: '16px' }}>
          <label className="pr-label" htmlFor="cancel-order-reason">
            Cancellation Reason (Optional)
          </label>
          <input
            id="cancel-order-reason"
            type="text"
            className="pr-input"
            maxLength={200}
            placeholder="e.g., Changed my mind or updating items"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={submitting}
          />
        </div>

        <div className="pr-inline-actions" style={{ justifyContent: 'flex-end' }}>
          <button
            ref={cancelBtnRef}
            type="button"
            className="pr-btn pr-btn--secondary"
            onClick={onClose}
            disabled={submitting}
          >
            Keep Order
          </button>
          <button
            type="button"
            className="pr-btn pr-btn--danger"
            onClick={() => onConfirm(reason.trim() || 'customer_cancelled')}
            disabled={submitting}
          >
            {submitting ? 'Verifying & Cancelling...' : 'Confirm Cancellation'}
          </button>
        </div>
      </div>
    </div>
  );
}
