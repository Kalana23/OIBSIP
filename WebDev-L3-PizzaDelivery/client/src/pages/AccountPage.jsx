import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AlertBanner } from '../components/AlertBanner';
import { ApiError } from '../services/authClient';

const ACCOUNT_TABS = [
  { id: 'profile', label: 'Profile & Security' },
  { id: 'active-orders', label: 'Active Orders' },
  { id: 'order-history', label: 'Order History' },
  { id: 'addresses', label: 'Saved Addresses' },
];

export function AccountPage() {
  const { user, isAdmin, logout, logoutAll, refreshProfile } = useAuth();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('profile');
  const [busyAction, setBusyAction] = useState('');
  const [feedback, setFeedback] = useState(null);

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

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">PIZZA RUSH &bull; Customer Dashboard</span>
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
              onClick={() => setActiveTab(tab.id)}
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

          {activeTab === 'active-orders' && (
            <section className="pr-glass-card pr-empty-state">
              <span className="pr-preview-tag" style={{ marginBottom: '12px' }}>
                Order API Pending
              </span>
              <h2 style={{ fontSize: '22px', marginBottom: '8px' }}>No Active Orders</h2>
              <p className="pr-muted" style={{ marginBottom: '20px' }}>
                Live in-progress orders and real-time kitchen status updates will appear here once
                order placement APIs are connected.
              </p>
              <Link to="/track-order" className="pr-btn pr-btn--secondary">
                View Order Tracking Stages
              </Link>
            </section>
          )}

          {activeTab === 'order-history' && (
            <section className="pr-glass-card pr-empty-state">
              <span className="pr-preview-tag" style={{ marginBottom: '12px' }}>
                Order History API Pending
              </span>
              <h2 style={{ fontSize: '22px', marginBottom: '8px' }}>No Completed Orders Yet</h2>
              <p className="pr-muted" style={{ marginBottom: '20px' }}>
                Past orders, receipts, and one-click reordering will populate from MongoDB once
                checkout and fulfillment services launch.
              </p>
              <Link to="/menu" className="pr-btn pr-btn--primary">
                Explore Preview Menu
              </Link>
            </section>
          )}

          {activeTab === 'addresses' && (
            <section className="pr-glass-card pr-empty-state">
              <span className="pr-preview-tag" style={{ marginBottom: '12px' }}>
                Address Book API Pending
              </span>
              <h2 style={{ fontSize: '22px', marginBottom: '8px' }}>No Saved Delivery Addresses</h2>
              <p className="pr-muted">
                Saved delivery addresses will sync securely with your customer profile once the
                address management backend endpoints are implemented.
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
