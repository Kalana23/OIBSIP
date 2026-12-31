import { useCallback, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { useCommerceClient } from '../context/useCommerceClient';
import { AlertBanner } from '../components/AlertBanner';
import { ApiError } from '../services/authClient';
import {
  OrderStatusBadge,
  PaymentStatusBadge,
} from '../components/commerce/CommerceStatusBadges';
import { OrderEmptyState } from '../components/commerce/CheckoutFeedbackComponents';
import { formatCurrency } from '../utils/catalogAssets';
import { formatOrderDateTime } from '../utils/commerceFormatters';

const ACCOUNT_TABS = [
  { id: 'profile', label: 'Profile & Security' },
  { id: 'active-orders', label: 'Active Orders' },
  { id: 'order-history', label: 'Order History' },
  { id: 'addresses', label: 'Saved Addresses' },
];

const ORDERS_PAGE_LIMIT = 10;

export function AccountPage() {
  const { user } = useAuth();
  return <AccountPageContent key={user ? user.id : 'anon'} />;
}

function AccountPageContent() {
  const { user, isAdmin, logout, logoutAll, refreshProfile } = useAuth();
  const { commerceClient } = useCommerceClient();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState('profile');
  const [busyAction, setBusyAction] = useState('');
  const [feedback, setFeedback] = useState(null);

  const [ordersState, setOrdersState] = useState({
    scope: null,
    page: 1,
    items: [],
    pagination: { page: 1, limit: ORDERS_PAGE_LIMIT, total: 0, totalPages: 0 },
    loading: false,
    error: '',
  });

  const loadOrders = useCallback(
    async (scope, page = 1, signal = undefined) => {
      setOrdersState((prev) => ({
        ...prev,
        scope,
        page,
        loading: true,
        error: '',
      }));

      try {
        const res = await commerceClient.listOrders(
          { scope, page, limit: ORDERS_PAGE_LIMIT },
          { signal }
        );
        setOrdersState({
          scope,
          page,
          items: Array.isArray(res && res.items) ? res.items : [],
          pagination: (res && res.pagination) || {
            page,
            limit: ORDERS_PAGE_LIMIT,
            total: 0,
            totalPages: 0,
          },
          loading: false,
          error: '',
        });
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        setOrdersState((prev) => ({
          ...prev,
          loading: false,
          error:
            (err && err.message) || 'Unable to load your orders right now. Please try again.',
        }));
      }
    },
    [commerceClient]
  );

  const handleTabSelect = useCallback(
    (tabId) => {
      setActiveTab(tabId);
      if (tabId === 'active-orders') {
        loadOrders('active', 1);
      } else if (tabId === 'order-history') {
        loadOrders('history', 1);
      }
    },
    [loadOrders]
  );

  async function handleVerifyWithServer() {
    setBusyAction('verify');
    setFeedback(null);
    try {
      await refreshProfile();
      setFeedback({
        variant: 'success',
        title: 'Session Verified',
        message: 'Your profile and active session were verified live against GET /api/auth/me.',
      });
    } catch (error) {
      setFeedback({
        variant: 'error',
        title: 'Verification Failed',
        message:
          error instanceof ApiError
            ? error.message
            : 'Unable to verify your profile with the server.',
      });
    } finally {
      setBusyAction('');
    }
  }

  async function handleLogoutCurrent() {
    setBusyAction('logout');
    setFeedback(null);
    try {
      await logout();
      navigate('/login', { replace: true });
    } catch (error) {
      setFeedback({
        variant: 'error',
        title: 'Sign-Out Warning',
        message:
          error instanceof ApiError ? error.message : 'Unable to reach server during sign-out.',
      });
    } finally {
      setBusyAction('');
    }
  }

  async function handleLogoutAllDevices() {
    setBusyAction('logoutAll');
    setFeedback(null);
    try {
      await logoutAll();
      navigate('/login', { replace: true });
    } catch (error) {
      setFeedback({
        variant: 'error',
        title: 'Global Sign-Out Warning',
        message:
          error instanceof ApiError
            ? error.message
            : 'Unable to complete global sign-out across devices.',
      });
    } finally {
      setBusyAction('');
    }
  }

  const currentScope = activeTab === 'active-orders' ? 'active' : 'history';
  const isOrderTab = activeTab === 'active-orders' || activeTab === 'order-history';

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">
            PIZZA RUSH &bull; {isAdmin ? 'Administrator Account' : 'Customer Account'}
          </span>
          <h1 className="pr-section-title">{user.fullName}</h1>
          <p className="pr-section-subtitle">
            Verified account loaded from <code>GET /api/auth/me</code>.
          </p>
        </div>
        <span className={`pr-role-pill ${isAdmin ? 'pr-role-pill--admin' : ''}`}>
          {user.role}
        </span>
      </div>

      <div className="pr-dashboard-layout">
        <aside className="pr-sidebar" aria-label="Account sections">
          {ACCOUNT_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`pr-sidebar-btn ${activeTab === tab.id ? 'pr-sidebar-btn--active' : ''}`}
              onClick={() => handleTabSelect(tab.id)}
            >
              <span>{tab.label}</span>
            </button>
          ))}
          {isAdmin && (
            <Link
              to="/admin"
              className="pr-sidebar-btn"
              style={{ color: 'var(--pr-gold)', marginTop: '8px' }}
            >
              <span>Open Admin Panel →</span>
            </Link>
          )}
        </aside>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {feedback && (
            <AlertBanner variant={feedback.variant} title={feedback.title}>
              {feedback.message}
            </AlertBanner>
          )}

          {activeTab === 'profile' && (
            <>
              <section className="pr-glass-card" aria-labelledby="account-profile-heading">
                <h2 id="account-profile-heading" style={{ fontSize: '20px', marginBottom: '18px' }}>
                  Verified Profile Information
                </h2>
                <dl className="pr-meta-list">
                  <dt>Full Name</dt>
                  <dd>{user.fullName}</dd>
                  <dt>Email Address</dt>
                  <dd>{user.email}</dd>
                  <dt>Role</dt>
                  <dd style={{ textTransform: 'capitalize' }}>{user.role}</dd>
                  <dt>Email Status</dt>
                  <dd>{user.isEmailVerified ? 'Verified' : 'Unverified'}</dd>
                  <dt>Account Status</dt>
                  <dd style={{ textTransform: 'capitalize' }}>{user.accountStatus}</dd>
                </dl>
              </section>

              <section className="pr-glass-card" aria-labelledby="account-security-heading">
                <h2
                  id="account-security-heading"
                  style={{ fontSize: '20px', marginBottom: '10px' }}
                >
                  Session &amp; Password Controls
                </h2>
                <p className="pr-muted" style={{ fontSize: '14px', marginBottom: '18px' }}>
                  Access tokens stay strictly in memory and rotate via HttpOnly cookies.
                </p>

                <div className="pr-action-stack">
                  <button
                    type="button"
                    className="pr-btn pr-btn--secondary pr-btn--full"
                    onClick={handleVerifyWithServer}
                    disabled={Boolean(busyAction)}
                  >
                    {busyAction === 'verify'
                      ? 'Verifying Session...'
                      : 'Verify Session With Server'}
                  </button>

                  <Link to="/forgot-password" className="pr-btn pr-btn--ghost pr-btn--full">
                    Request Password Reset Email
                  </Link>

                  <button
                    type="button"
                    className="pr-btn pr-btn--primary pr-btn--full"
                    onClick={handleLogoutCurrent}
                    disabled={Boolean(busyAction)}
                  >
                    {busyAction === 'logout' ? 'Signing Out...' : 'Sign Out (This Device)'}
                  </button>

                  <button
                    type="button"
                    className="pr-btn pr-btn--danger pr-btn--full"
                    onClick={handleLogoutAllDevices}
                    disabled={Boolean(busyAction)}
                  >
                    {busyAction === 'logoutAll'
                      ? 'Revoking All Sessions...'
                      : 'Sign Out From All Devices'}
                  </button>
                </div>
              </section>
            </>
          )}

          {isOrderTab && (
            <section
              className="pr-glass-card"
              aria-labelledby="account-orders-heading"
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '12px',
                  flexWrap: 'wrap',
                  marginBottom: '18px',
                }}
              >
                <div>
                  <h2 id="account-orders-heading" style={{ fontSize: '20px' }}>
                    {currentScope === 'active' ? 'Active Orders' : 'Order History'}
                  </h2>
                  <p className="pr-muted" style={{ fontSize: '13.5px', marginTop: '4px' }}>
                    {currentScope === 'active'
                      ? 'Orders currently awaiting payment or moving through kitchen and delivery.'
                      : 'Delivered and cancelled orders recorded for your account.'}
                  </p>
                </div>
                <button
                  type="button"
                  className="pr-btn pr-btn--secondary pr-btn--sm"
                  onClick={() => loadOrders(currentScope, ordersState.page)}
                  disabled={ordersState.loading}
                >
                  {ordersState.loading ? 'Refreshing...' : 'Refresh'}
                </button>
              </div>

              {ordersState.loading && (
                <div className="pr-loading-box" role="status" aria-live="polite">
                  <div className="pr-spinner" aria-hidden="true" />
                  <p>Loading your orders...</p>
                </div>
              )}

              {!ordersState.loading && ordersState.error && (
                <div>
                  <AlertBanner variant="error" title="Could Not Load Orders">
                    {ordersState.error}
                  </AlertBanner>
                  <div style={{ marginTop: '12px' }}>
                    <button
                      type="button"
                      className="pr-btn pr-btn--secondary pr-btn--sm"
                      onClick={() => loadOrders(currentScope, ordersState.page)}
                    >
                      Retry
                    </button>
                  </div>
                </div>
              )}

              {!ordersState.loading && !ordersState.error && ordersState.items.length === 0 && (
                <OrderEmptyState
                  title={
                    currentScope === 'active'
                      ? 'No Active Orders'
                      : 'No Completed or Cancelled Orders Yet'
                  }
                  message={
                    currentScope === 'active'
                      ? 'You do not currently have any in-progress orders. Explore our stone-baked menu when you are ready.'
                      : 'Your delivered and cancelled orders will appear here with immutable checkout receipts.'
                  }
                  primaryAction={
                    <Link to="/menu" className="pr-btn pr-btn--primary">
                      Explore Live Menu
                    </Link>
                  }
                  secondaryAction={
                    currentScope === 'active' ? (
                      <Link to="/track-order" className="pr-btn pr-btn--secondary">
                        Track an Order
                      </Link>
                    ) : null
                  }
                />
              )}

              {!ordersState.loading && !ordersState.error && ordersState.items.length > 0 && (
                <>
                  <div className="pr-order-card-list">
                    {ordersState.items.map((ord) => (
                      <article key={ord.id} className="pr-order-card">
                        <div className="pr-order-card-head">
                          <div>
                            <strong style={{ fontSize: '16px', color: 'var(--pr-cream)' }}>
                              {ord.orderNumber || ord.id}
                            </strong>
                            <div className="pr-muted" style={{ fontSize: '12.5px', marginTop: '3px' }}>
                              {formatOrderDateTime(ord.createdAt)} &bull; {ord.itemsCount}{' '}
                              {ord.itemsCount === 1 ? 'item' : 'items'}
                            </div>
                          </div>
                          <div className="pr-status-group">
                            <PaymentStatusBadge status={ord.paymentStatus} />
                            <OrderStatusBadge status={ord.fulfillmentStatus} />
                          </div>
                        </div>

                        <div className="pr-order-card-foot">
                          <div>
                            <span className="pr-muted" style={{ fontSize: '12.5px' }}>
                              Total:{' '}
                            </span>
                            <strong style={{ color: 'var(--pr-gold)', fontSize: '16px' }}>
                              {formatCurrency(ord.totalAmount, ord.currency)}
                            </strong>
                          </div>
                          <div className="pr-inline-actions" style={{ marginTop: 0 }}>
                            {ord.orderNumber && (
                              <Link
                                to={`/track-order?orderNumber=${encodeURIComponent(ord.orderNumber)}`}
                                className="pr-btn pr-btn--ghost pr-btn--sm"
                              >
                                Track
                              </Link>
                            )}
                            <Link
                              to={`/orders/${ord.id}`}
                              className="pr-btn pr-btn--secondary pr-btn--sm"
                            >
                              View Details
                            </Link>
                          </div>
                        </div>
                      </article>
                    ))}
                  </div>

                  {ordersState.pagination.totalPages > 1 && (
                    <nav
                      className="pr-pagination-bar"
                      aria-label="Orders pagination"
                    >
                      <button
                        type="button"
                        className="pr-btn pr-btn--secondary pr-btn--sm"
                        disabled={ordersState.page <= 1}
                        onClick={() => loadOrders(currentScope, ordersState.page - 1)}
                      >
                        Previous
                      </button>
                      <span className="pr-muted" style={{ fontSize: '13px' }}>
                        Page {ordersState.pagination.page} of {ordersState.pagination.totalPages} (
                        {ordersState.pagination.total} total)
                      </span>
                      <button
                        type="button"
                        className="pr-btn pr-btn--secondary pr-btn--sm"
                        disabled={ordersState.page >= ordersState.pagination.totalPages}
                        onClick={() => loadOrders(currentScope, ordersState.page + 1)}
                      >
                        Next
                      </button>
                    </nav>
                  )}
                </>
              )}
            </section>
          )}

          {activeTab === 'addresses' && (
            <section className="pr-glass-card pr-empty-state">
              <h2 style={{ fontSize: '22px', marginBottom: '8px' }}>Per-Order Delivery Addresses</h2>
              <p className="pr-muted" style={{ maxWidth: '540px', marginInline: 'auto' }}>
                To minimize stored personal data, PIZZA RUSH captures a dedicated delivery address
                snapshot per order at checkout instead of maintaining a saved address book.
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
