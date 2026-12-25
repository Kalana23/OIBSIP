import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AlertBanner } from '../components/AlertBanner';
import { ApiError } from '../services/authClient';

export function AccountPage() {
  const { user, isAdmin, logout, logoutAll, refreshProfile } = useAuth();
  const navigate = useNavigate();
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
        message: 'Your profile and active session were verified against the server.',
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
        message: error instanceof ApiError ? error.message : 'Unable to reach server during sign-out.',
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
    <div className="pr-dashboard-grid">
      <section className="pr-card" aria-labelledby="account-profile-heading">
        <div className="pr-card-header">
          <span className="pr-card-kicker">PIZZA RUSH &bull; Customer Account</span>
          <h1 id="account-profile-heading" className="pr-card-title">
            {user.fullName}
          </h1>
          <p className="pr-card-subtitle">
            Verified profile loaded live from <code>GET /api/auth/me</code>.
          </p>
        </div>

        {feedback && (
          <AlertBanner variant={feedback.variant} title={feedback.title}>
            {feedback.message}
          </AlertBanner>
        )}

        <dl className="pr-meta-list">
          <dt>Full Name</dt>
          <dd>{user.fullName}</dd>

          <dt>Email Address</dt>
          <dd>{user.email}</dd>

          <dt>Role</dt>
          <dd>
            <span className={`pr-role-pill ${isAdmin ? 'pr-role-pill--admin' : ''}`}>
              {user.role}
            </span>
          </dd>

          <dt>Email Status</dt>
          <dd>{user.isEmailVerified ? 'Verified' : 'Unverified'}</dd>

          <dt>Account Status</dt>
          <dd style={{ textTransform: 'capitalize' }}>{user.accountStatus}</dd>
        </dl>
      </section>

      <section className="pr-card" aria-labelledby="account-security-heading">
        <div className="pr-card-header">
          <span className="pr-card-kicker">Session &amp; Device Controls</span>
          <h2 id="account-security-heading" className="pr-card-title" style={{ fontSize: '22px' }}>
            Active Session Security
          </h2>
          <p className="pr-card-subtitle">
            Access tokens stay strictly in memory and rotate via HttpOnly cookies.
          </p>
        </div>

        <div className="pr-action-stack">
          <button
            type="button"
            className="pr-btn pr-btn--secondary pr-btn--full"
            onClick={handleVerifyWithServer}
            disabled={Boolean(busyAction)}
          >
            {busyAction === 'verify' ? 'Verifying Session...' : 'Verify Session With Server'}
          </button>

          {isAdmin && (
            <Link to="/admin" className="pr-btn pr-btn--secondary pr-btn--full">
              Open Administrator Panel
            </Link>
          )}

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
    </div>
  );
}
