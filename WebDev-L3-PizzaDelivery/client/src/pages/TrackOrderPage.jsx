import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { useCommerceClient } from '../context/useCommerceClient';
import { AlertBanner } from '../components/AlertBanner';
import {
  OrderStatusBadge,
  PaymentStatusBadge,
} from '../components/commerce/CommerceStatusBadges';
import { OrderProgressTimeline } from '../components/commerce/OrderProgressTimeline';
import { formatCurrency } from '../utils/catalogAssets';
import {
  FULFILLMENT_STAGES,
  ORDER_NUMBER_REGEX,
  formatOrderDateTime,
} from '../utils/commerceFormatters';

const TERMINAL_STATUSES = new Set(['delivered', 'cancelled']);
const BASE_POLL_INTERVAL_MS = 15000;
const MAX_BACKOFF_INTERVAL_MS = 60000;

export function TrackOrderPage() {
  const { user, isAuthenticated, isLoading } = useAuth();
  const key = `${isAuthenticated ? 'auth' : 'guest'}:${user ? user.id : 'anon'}`;
  return <TrackOrderPageContent key={key} isAuthenticated={isAuthenticated} isLoading={isLoading} />;
}

function TrackOrderPageContent({ isAuthenticated, isLoading }) {
  const { commerceClient } = useCommerceClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();

  const initialQueryOrder = (searchParams.get('orderNumber') || '').trim().toUpperCase();
  const [inputNumber, setInputNumber] = useState(initialQueryOrder);
  const [activeOrderNumber, setActiveOrderNumber] = useState(
    ORDER_NUMBER_REGEX.test(initialQueryOrder) ? initialQueryOrder : ''
  );
  const [validationError, setValidationError] = useState('');
  const [tracking, setTracking] = useState(null);
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState(null);

  const inflightRef = useRef(false);
  const backoffMsRef = useRef(BASE_POLL_INTERVAL_MS);
  const pollTimerRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    };
  }, []);

  const fetchTracking = useCallback(
    async (orderNum, { silent = false, signal = undefined } = {}) => {
      if (!orderNum || !isAuthenticated || inflightRef.current) return null;
      inflightRef.current = true;
      if (!silent) {
        setLoading(true);
        setApiError(null);
      }

      try {
        const res = await commerceClient.trackOrder(orderNum, { signal });
        if (!mountedRef.current) return null;
        backoffMsRef.current = BASE_POLL_INTERVAL_MS;
        setTracking(res);
        setApiError(null);
        return res;
      } catch (err) {
        if (err && err.name === 'AbortError') return null;
        if (!mountedRef.current) return null;
        if (err && (err.status === 429 || err.code === 'RATE_LIMITED')) {
          backoffMsRef.current = Math.min(MAX_BACKOFF_INTERVAL_MS, backoffMsRef.current * 2);
        }
        if (!silent) {
          setTracking(null);
          setApiError({
            status: (err && err.status) || 0,
            title:
              err && err.status === 403
                ? 'Access Restricted'
                : err && err.status === 404
                  ? 'Order Not Found'
                  : 'Tracking Unavailable',
            message:
              err && err.status === 403
                ? 'You can only track orders belonging to your signed-in account.'
                : err && err.status === 404
                  ? `No order was found with reference ${orderNum}.`
                  : (err && err.message) || 'Unable to check order status right now.',
          });
        }
        return null;
      } finally {
        inflightRef.current = false;
        if (mountedRef.current && !silent) {
          setLoading(false);
        }
      }
    },
    [commerceClient, isAuthenticated]
  );

  // Fetch when activeOrderNumber changes and schedule bounded polling while active & visible
  useEffect(() => {
    if (!isAuthenticated || !activeOrderNumber) {
      return undefined;
    }

    const controller = new AbortController();
    let cancelled = false;

    const scheduleNext = (latestData) => {
      if (cancelled || !mountedRef.current) return;
      if (!latestData || TERMINAL_STATUSES.has(latestData.fulfillmentStatus)) return;
      if (typeof document !== 'undefined' && document.hidden) return;

      pollTimerRef.current = setTimeout(async () => {
        if (cancelled || !mountedRef.current) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        const refreshed = await fetchTracking(activeOrderNumber, {
          silent: true,
          signal: controller.signal,
        });
        scheduleNext(refreshed || latestData);
      }, backoffMsRef.current);
    };

    const runInitial = async () => {
      const data = await fetchTracking(activeOrderNumber, {
        silent: false,
        signal: controller.signal,
      });
      scheduleNext(data);
    };

    const onVisibilityChange = () => {
      if (typeof document === 'undefined') return;
      if (document.hidden) {
        if (pollTimerRef.current) {
          clearTimeout(pollTimerRef.current);
          pollTimerRef.current = null;
        }
      } else if (!cancelled && activeOrderNumber) {
        fetchTracking(activeOrderNumber, { silent: true, signal: controller.signal }).then(
          (latest) => scheduleNext(latest)
        );
      }
    };

    runInitial();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      cancelled = true;
      controller.abort();
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [activeOrderNumber, fetchTracking, isAuthenticated]);

  function handleLookup(e) {
    e.preventDefault();
    const cleaned = inputNumber.trim().toUpperCase();
    if (!ORDER_NUMBER_REGEX.test(cleaned)) {
      setValidationError('Enter a valid order reference in format PR-YYYYMMDD-XXXXXX.');
      return;
    }
    setValidationError('');
    setInputNumber(cleaned);
    setActiveOrderNumber(cleaned);
    setSearchParams({ orderNumber: cleaned }, { replace: true });
    if (cleaned === activeOrderNumber) {
      fetchTracking(cleaned, { silent: false });
    }
  }

  if (isLoading) {
    return (
      <div className="pr-container pr-section--compact">
        <div className="pr-loading-box" role="status" aria-live="polite">
          <div className="pr-spinner" aria-hidden="true" />
          <p>Verifying your PIZZA RUSH session...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">PIZZA RUSH &bull; Live Fulfillment</span>
          <h1 className="pr-section-title">Track Your Order</h1>
          <p className="pr-section-subtitle">
            Follow authenticated, server-verified fulfillment milestones from payment confirmation
            through stone-oven baking to delivery.
          </p>
        </div>
      </div>

      {!isAuthenticated ? (
        <section className="pr-glass-card pr-empty-state">
          <h2 style={{ fontSize: '22px', marginBottom: '10px' }}>Sign In to Track Your Order</h2>
          <p className="pr-muted" style={{ marginBottom: '20px', maxWidth: '520px', marginInline: 'auto' }}>
            To protect customer privacy and prevent public order enumeration, live order tracking
            requires an authenticated PIZZA RUSH account.
          </p>
          <div className="pr-inline-actions" style={{ justifyContent: 'center' }}>
            <Link
              to="/login"
              state={{
                from: `${location.pathname}${location.search}`,
                notice: 'Sign in to track your PIZZA RUSH order.',
              }}
              className="pr-btn pr-btn--primary"
            >
              Sign In to Track Order
            </Link>
            <Link to="/menu" className="pr-btn pr-btn--secondary">
              Explore Live Menu
            </Link>
          </div>
        </section>
      ) : (
        <section className="pr-glass-card" aria-labelledby="track-lookup-heading">
          <h2 id="track-lookup-heading" style={{ fontSize: '20px', marginBottom: '12px' }}>
            Authenticated Order Lookup
          </h2>
          <form
            onSubmit={handleLookup}
            style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', maxWidth: '580px' }}
            noValidate
          >
            <label htmlFor="track-order-input" className="sr-only">
              Order Number
            </label>
            <input
              id="track-order-input"
              type="text"
              className="pr-input"
              style={{ flex: '1 1 240px' }}
              placeholder="PR-20270101-A1B2C3"
              value={inputNumber}
              onChange={(e) => {
                setInputNumber(e.target.value);
                setValidationError('');
              }}
              aria-invalid={Boolean(validationError)}
              aria-describedby={validationError ? 'track-order-error' : undefined}
            />
            <button type="submit" className="pr-btn pr-btn--primary" disabled={loading}>
              {loading ? 'Checking...' : 'Track Order'}
            </button>
          </form>

          {validationError && (
            <p id="track-order-error" className="pr-field-error" role="alert" style={{ marginTop: '8px' }}>
              {validationError}
            </p>
          )}

          {apiError && (
            <div style={{ marginTop: '18px' }}>
              <AlertBanner
                variant={apiError.status === 403 ? 'warning' : 'error'}
                title={apiError.title}
              >
                {apiError.message}
              </AlertBanner>
            </div>
          )}

          {loading && !tracking && (
            <div className="pr-loading-box" role="status" aria-live="polite" style={{ marginTop: '20px' }}>
              <div className="pr-spinner" aria-hidden="true" />
              <p>Fetching live server status...</p>
            </div>
          )}

          {tracking && (
            <div style={{ marginTop: '24px' }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '12px',
                  flexWrap: 'wrap',
                  marginBottom: '16px',
                  paddingBottom: '14px',
                  borderBottom: '1px solid var(--pr-border)',
                }}
              >
                <div>
                  <h3 style={{ fontSize: '20px', color: 'var(--pr-cream)' }}>
                    {tracking.orderNumber}
                  </h3>
                  <p className="pr-muted" style={{ fontSize: '12.5px', marginTop: '4px' }}>
                    Last updated: {formatOrderDateTime(tracking.updatedAt)}
                  </p>
                </div>
                <div className="pr-status-group">
                  <PaymentStatusBadge status={tracking.paymentStatus} />
                  <OrderStatusBadge status={tracking.fulfillmentStatus} />
                  <button
                    type="button"
                    className="pr-btn pr-btn--ghost pr-btn--sm"
                    onClick={() => fetchTracking(tracking.orderNumber, { silent: false })}
                    disabled={loading}
                  >
                    Refresh
                  </button>
                </div>
              </div>

              <OrderProgressTimeline
                fulfillmentStatus={tracking.fulfillmentStatus}
                paymentStatus={tracking.paymentStatus}
                reconciliationStatus={tracking.reconciliationStatus}
                statusHistory={tracking.statusHistory}
              />

              {Array.isArray(tracking.itemsSummary) && tracking.itemsSummary.length > 0 && (
                <div style={{ marginTop: '22px' }}>
                  <h4 style={{ fontSize: '15px', marginBottom: '10px', color: 'var(--pr-cream)' }}>
                    Items in This Order
                  </h4>
                  <div className="pr-summary-items">
                    {tracking.itemsSummary.map((item, idx) => (
                      <div key={`${item.name}-${idx}`} className="pr-summary-line">
                        <div>
                          <strong>
                            {item.quantity}× {item.name}
                          </strong>
                          {item.sizeLabel && (
                            <span className="pr-muted" style={{ fontSize: '12px', marginLeft: '8px' }}>
                              ({item.sizeLabel})
                            </span>
                          )}
                        </div>
                        <span style={{ color: 'var(--pr-gold)', fontWeight: 700 }}>
                          {formatCurrency(item.lineTotal, 'INR')}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {!tracking && !loading && (
            <div style={{ marginTop: '28px' }}>
              <h3 style={{ fontSize: '15px', color: 'var(--pr-muted)', marginBottom: '10px' }}>
                Order Fulfillment Milestones
              </h3>
              <ol className="pr-timeline" aria-label="Standard fulfillment stages">
                {FULFILLMENT_STAGES.map((stage, idx) => (
                  <li key={stage.key} className="pr-timeline-step">
                    <div className="pr-step-num">STAGE 0{idx + 1}</div>
                    <h4 style={{ fontSize: '16px', marginBottom: '6px' }}>{stage.label}</h4>
                    <p className="pr-muted" style={{ fontSize: '13px' }}>
                      {stage.description}
                    </p>
                  </li>
                ))}
              </ol>
            </div>
          )}

          <div className="pr-inline-actions" style={{ marginTop: '24px' }}>
            <Link to="/account" className="pr-btn pr-btn--secondary">
              View My Account &amp; Orders
            </Link>
            <Link to="/menu" className="pr-btn pr-btn--ghost">
              Explore Live Menu
            </Link>
          </div>
        </section>
      )}
    </div>
  );
}
