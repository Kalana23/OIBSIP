import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AlertBanner } from './AlertBanner';
import { sanitizeRedirectPath } from '../utils/authSecurity';

export function AdminRoute({ children }) {
  const { user, isAuthenticated, isLoading, isAdmin } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="pr-loading-box" role="status" aria-live="polite">
        <div className="pr-spinner" aria-hidden="true" />
        <p>Verifying administrator permissions...</p>
      </div>
    );
  }

  if (!isAuthenticated) {
    const requestedPath = sanitizeRedirectPath(`${location.pathname}${location.search}`, '/admin');
    return (
      <Navigate
        to="/login"
        replace
        state={{
          from: requestedPath,
          notice: 'Please sign in with an administrator account to continue.',
        }}
      />
    );
  }

  if (!isAdmin) {
    return (
      <div className="pr-container pr-section--compact">
        <section
          className="pr-glass-card"
          style={{ maxWidth: '520px', margin: '0 auto' }}
          aria-labelledby="admin-forbidden-heading"
        >
          <div className="pr-card-header">
            <span className="pr-eyebrow">HTTP 403 &bull; Access Restricted</span>
            <h1 id="admin-forbidden-heading" className="pr-card-title">
              Administrator Access Required
            </h1>
            <p className="pr-card-subtitle">
              Your account (<strong>{user && user.email}</strong>) has the{' '}
              <strong>{user && user.role}</strong> role and cannot access administrator resources.
            </p>
          </div>
          <AlertBanner variant="error" title="Permission Denied">
            Administrator privileges are enforced on the server for every protected API request.
          </AlertBanner>
          <Link to="/account" className="pr-btn pr-btn--primary pr-btn--full">
            Return to My Account
          </Link>
        </section>
      </div>
    );
  }

  return children;
}
