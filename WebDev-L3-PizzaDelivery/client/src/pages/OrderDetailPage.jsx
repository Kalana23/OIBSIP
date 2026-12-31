import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { useCommerceClient } from '../context/useCommerceClient';
import { AlertBanner } from '../components/AlertBanner';
import {
  OrderStatusBadge,
  PaymentStatusBadge,
  ReconciliationNotice,
} from '../components/commerce/CommerceStatusBadges';
import { OrderSummaryCard } from '../components/commerce/OrderSummaryCard';
import { OrderProgressTimeline } from '../components/commerce/OrderProgressTimeline';
import { ReservationCountdown } from '../components/commerce/ReservationCountdown';
import { CancelOrderDialog } from '../components/commerce/CheckoutFeedbackComponents';
import { formatOrderDateTime } from '../utils/commerceFormatters';

export function OrderDetailPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const instanceKey = `${user ? user.id : 'anon'}:${id || ''}`;
  return <OrderDetailView key={instanceKey} orderId={id} />;
}

function OrderDetailView({ orderId: id }) {
  const { commerceClient } = useCommerceClient();

  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorState, setErrorState] = useState(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const [cancelNotice, setCancelNotice] = useState(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchDetail = useCallback(
    async ({ isRefresh = false, signal = undefined } = {}) => {
      if (!id) return;
      if (isRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setErrorState(null);

      try {
        const res = await commerceClient.getOrderDetails(id, { signal });
        if (!mountedRef.current) return;
        setDetail(res);
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        if (!mountedRef.current) return;
        const status = (err && err.status) || 0;
        setErrorState({
          status,
          code: (err && err.code) || 'LOAD_ERROR',
          title:
            status === 403
              ? 'Access Denied'
              : status === 404
                ? 'Order Not Found'
                : 'Unable to Load Order',
          message:
            status === 403
              ? 'You do not have permission to view this order.'
              : status === 404
                ? 'We could not find an order matching this identifier.'
                : (err && err.message) || 'Unable to load order details right now.',
        });
      } finally {
        if (mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [commerceClient, id]
  );

  useEffect(() => {
    if (!id) return undefined;
    const controller = new AbortController();
    let cancelled = false;

    commerceClient
      .getOrderDetails(id, { signal: controller.signal })
      .then((res) => {
        if (!cancelled && mountedRef.current) {
          setDetail(res);
          setErrorState(null);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (cancelled || !mountedRef.current || (err && err.name === 'AbortError')) return;
        const status = (err && err.status) || 0;
        setErrorState({
          status,
          code: (err && err.code) || 'LOAD_ERROR',
          title:
            status === 403
              ? 'Access Denied'
              : status === 404
                ? 'Order Not Found'
                : 'Unable to Load Order',
          message:
            status === 403
              ? 'You do not have permission to view this order.'
              : status === 404
                ? 'We could not find an order matching this identifier.'
                : (err && err.message) || 'Unable to load order details right now.',
        });
        setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [commerceClient, id]);

  const handleConfirmCancel = useCallback(
    async (reason) => {
      if (!id || cancelBusy) return;
      setCancelBusy(true);
      setCancelError('');

      try {
        const res = await commerceClient.cancelOrder(id, { reason });
        if (!mountedRef.current) return;
        setCancelOpen(false);
        setCancelNotice({
          variant: 'success',
          title: res.idempotentReplay ? 'Order Already Cancelled' : 'Order Cancelled',
          message: res.reservationReleased
            ? 'Your unpaid order has been cancelled and its reserved ingredients were safely released.'
            : 'Your unpaid order has been confirmed as cancelled.',
        });
        await fetchDetail({ isRefresh: true });
      } catch (err) {
        if (!mountedRef.current) return;
        setCancelError(
          (err && err.message) || 'Unable to cancel this order right now. Refresh order status first.'
        );
      } finally {
        if (mountedRef.current) {
          setCancelBusy(false);
        }
      }
    },
    [cancelBusy, commerceClient, fetchDetail, id]
  );

  if (loading) {
    return (
      <div className="pr-container pr-section--compact">
        <div className="pr-loading-box" role="status" aria-live="polite">
          <div className="pr-spinner" aria-hidden="true" />
          <p>Loading server-verified order details...</p>
        </div>
      </div>
    );
  }

  if (errorState || !detail || !detail.order) {
    return (
      <div className="pr-container pr-section--compact">
        <AlertBanner
          variant={errorState && errorState.status === 403 ? 'warning' : 'error'}
          title={(errorState && errorState.title) || 'Order Unavailable'}
        >
          <p>{(errorState && errorState.message) || 'Unable to display order details.'}</p>
        </AlertBanner>
        <div className="pr-inline-actions" style={{ marginTop: '18px' }}>
          <button
            type="button"
            className="pr-btn pr-btn--secondary"
            onClick={() => fetchDetail({ isRefresh: false })}
          >
            Try Again
          </button>
          <Link to="/account" className="pr-btn pr-btn--primary">
            Return to Account
          </Link>
          <Link to="/menu" className="pr-btn pr-btn--ghost">
            Explore Live Menu
          </Link>
        </div>
      </div>
    );
  }

  const { order, paymentSummary, reservationSummary } = detail;
  const isConfirmedPaidOrder =
    order.paymentStatus === 'paid' && order.fulfillmentStatus !== 'cancelled';
  const isEligibleForCancel =
    order.fulfillmentStatus === 'awaiting_payment' && order.paymentStatus === 'pending';

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">PIZZA RUSH &bull; Order Receipt</span>
          <h1 className="pr-section-title">Order {order.orderNumber || order.id}</h1>
          <p className="pr-section-subtitle">
            Placed on {formatOrderDateTime(order.createdAt)} &bull; Snapshot prices locked at
            checkout.
          </p>
        </div>
        <div className="pr-status-group">
          <PaymentStatusBadge status={order.paymentStatus} />
          <OrderStatusBadge status={order.fulfillmentStatus} />
        </div>
      </div>

      {isConfirmedPaidOrder && (
        <div style={{ marginBottom: '18px' }}>
          <AlertBanner variant="success" title="Payment Verified &amp; Order Confirmed">
            Your payment has been verified by the server and your order is active in PIZZA RUSH
            fulfillment.
          </AlertBanner>
        </div>
      )}

      {cancelNotice && (
        <div style={{ marginBottom: '18px' }}>
          <AlertBanner variant={cancelNotice.variant} title={cancelNotice.title}>
            {cancelNotice.message}
          </AlertBanner>
        </div>
      )}

      {order.reconciliationStatus &&
        order.reconciliationStatus !== 'none' &&
        order.reconciliationStatus !== 'resolved' && (
          <div style={{ marginBottom: '18px' }}>
            <ReconciliationNotice reconciliationStatus={order.reconciliationStatus} />
          </div>
        )}

      {isEligibleForCancel && order.paymentExpiresAt && (
        <div style={{ marginBottom: '18px' }}>
          <ReservationCountdown
            expiresAt={order.paymentExpiresAt}
            reconciliationStatus={order.reconciliationStatus}
            onExpired={() => fetchDetail({ isRefresh: true })}
          />
        </div>
      )}

      <section className="pr-glass-card" style={{ marginBottom: '24px' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
            marginBottom: '16px',
          }}
        >
          <h2 style={{ fontSize: '20px' }}>Fulfillment Progress</h2>
          <div className="pr-inline-actions" style={{ marginTop: 0 }}>
            <button
              type="button"
              className="pr-btn pr-btn--secondary pr-btn--sm"
              onClick={() => fetchDetail({ isRefresh: true })}
              disabled={refreshing}
            >
              {refreshing ? 'Refreshing...' : 'Refresh Order Status'}
            </button>
            {order.orderNumber && (
              <Link
                to={`/track-order?orderNumber=${encodeURIComponent(order.orderNumber)}`}
                className="pr-btn pr-btn--primary pr-btn--sm"
              >
                Track Order Live
              </Link>
            )}
          </div>
        </div>

        <OrderProgressTimeline
          fulfillmentStatus={order.fulfillmentStatus}
          paymentStatus={order.paymentStatus}
          reconciliationStatus={order.reconciliationStatus}
          statusHistory={order.statusHistory}
        />
      </section>

      <div className="pr-checkout-grid">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <section className="pr-glass-card" aria-labelledby="delivery-snapshot-heading">
            <h2 id="delivery-snapshot-heading" style={{ fontSize: '19px', marginBottom: '14px' }}>
              Delivery Address Snapshot
            </h2>
            {order.deliveryAddress ? (
              <dl className="pr-meta-list">
                <dt>Recipient</dt>
                <dd>{order.deliveryAddress.recipientName}</dd>
                <dt>Phone</dt>
                <dd>{order.deliveryAddress.phone}</dd>
                <dt>Address</dt>
                <dd>
                  {order.deliveryAddress.line1}
                  {order.deliveryAddress.line2 ? `, ${order.deliveryAddress.line2}` : ''}
                </dd>
                <dt>City / State</dt>
                <dd>
                  {order.deliveryAddress.city}, {order.deliveryAddress.state} —{' '}
                  {order.deliveryAddress.postalCode}
                </dd>
                <dt>Country</dt>
                <dd>{order.deliveryAddress.country}</dd>
                {order.deliveryNotes && (
                  <>
                    <dt>Delivery Notes</dt>
                    <dd>{order.deliveryNotes}</dd>
                  </>
                )}
              </dl>
            ) : (
              <p className="pr-muted">No delivery address snapshot recorded.</p>
            )}
          </section>

          <section className="pr-glass-card" aria-labelledby="payment-reservation-heading">
            <h2
              id="payment-reservation-heading"
              style={{ fontSize: '19px', marginBottom: '14px' }}
            >
              Payment &amp; Reservation Summary
            </h2>
            <dl className="pr-meta-list">
              <dt>Payment Status</dt>
              <dd style={{ textTransform: 'capitalize' }}>{order.paymentStatus}</dd>
              {paymentSummary && (
                <>
                  <dt>Gateway</dt>
                  <dd style={{ textTransform: 'capitalize' }}>{paymentSummary.gateway}</dd>
                  {paymentSummary.gatewayOrderId && (
                    <>
                      <dt>Gateway Order Ref</dt>
                      <dd>
                        <code>{paymentSummary.gatewayOrderId}</code>
                      </dd>
                    </>
                  )}
                  {paymentSummary.gatewayPaymentId && (
                    <>
                      <dt>Payment Reference</dt>
                      <dd>
                        <code>{paymentSummary.gatewayPaymentId}</code>
                      </dd>
                    </>
                  )}
                  {paymentSummary.verifiedAt && (
                    <>
                      <dt>Verified At</dt>
                      <dd>{formatOrderDateTime(paymentSummary.verifiedAt)}</dd>
                    </>
                  )}
                  {paymentSummary.refundStatus && paymentSummary.refundStatus !== 'none' && (
                    <>
                      <dt>Refund Status</dt>
                      <dd style={{ textTransform: 'capitalize' }}>{paymentSummary.refundStatus}</dd>
                    </>
                  )}
                </>
              )}
              {reservationSummary && (
                <>
                  <dt>Inventory Reservation</dt>
                  <dd style={{ textTransform: 'capitalize' }}>{reservationSummary.status}</dd>
                  {reservationSummary.expiresAt && (
                    <>
                      <dt>Hold Expiry</dt>
                      <dd>{formatOrderDateTime(reservationSummary.expiresAt)}</dd>
                    </>
                  )}
                </>
              )}
            </dl>
          </section>

          {Array.isArray(order.statusHistory) && order.statusHistory.length > 0 && (
            <section className="pr-glass-card" aria-labelledby="status-history-heading">
              <h2 id="status-history-heading" style={{ fontSize: '19px', marginBottom: '14px' }}>
                Server Status History
              </h2>
              <ul className="pr-history-list">
                {order.statusHistory.map((entry, idx) => (
                  <li key={`${entry.fulfillmentStatus}-${entry.changedAt || idx}`} className="pr-history-item">
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                      <strong style={{ textTransform: 'capitalize', color: 'var(--pr-cream)' }}>
                        {String(entry.fulfillmentStatus || '').replace(/_/g, ' ')} ({entry.paymentStatus})
                      </strong>
                      <span className="pr-muted" style={{ fontSize: '12px' }}>
                        {formatOrderDateTime(entry.changedAt)}
                      </span>
                    </div>
                    {entry.note && (
                      <p className="pr-muted" style={{ fontSize: '13px', marginTop: '4px' }}>
                        {entry.note}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <OrderSummaryCard
          items={order.items || []}
          subtotalPaise={order.subtotalAmount}
          taxPaise={order.taxAmount}
          deliveryFeePaise={order.deliveryFeeAmount}
          totalPaise={order.totalAmount}
          currency={order.currency || 'INR'}
          heading="Purchased Items Snapshot"
          isAuthoritative
          footer={
            <div className="pr-action-stack">
              {isEligibleForCancel && (
                <button
                  type="button"
                  className="pr-btn pr-btn--danger pr-btn--full"
                  onClick={() => {
                    setCancelError('');
                    setCancelOpen(true);
                  }}
                >
                  Cancel Unpaid Order
                </button>
              )}
              <Link to="/account" className="pr-btn pr-btn--secondary pr-btn--full">
                Return to Account
              </Link>
              <Link to="/menu" className="pr-btn pr-btn--ghost pr-btn--full">
                Explore Live Menu
              </Link>
            </div>
          }
        />
      </div>

      <CancelOrderDialog
        open={cancelOpen}
        orderNumber={order.orderNumber}
        submitting={cancelBusy}
        error={cancelError}
        onConfirm={handleConfirmCancel}
        onClose={() => setCancelOpen(false)}
      />
    </div>
  );
}
