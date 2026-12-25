import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { sanitizeRedirectPath } from '../utils/authSecurity';

export function ProtectedRoute({ children }) {
  const { isAuthenticated, isLoading, sessionNotice } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="pr-loading-box" role="status" aria-live="polite">
        <div className="pr-spinner" aria-hidden="true" />
        <p>Verifying your PIZZA RUSH session...</p>
      </div>
    );
  }

  if (!isAuthenticated) {
    const requestedPath = sanitizeRedirectPath(`${location.pathname}${location.search}`, '/account');
    return (
      <Navigate
        to="/login"
        replace
        state={{
          from: requestedPath,
          notice: sessionNotice || 'Please sign in to access your account.',
        }}
      />
    );
  }

  return children;
}
