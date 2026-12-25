import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AlertBanner } from '../components/AlertBanner';
import { PasswordInput } from '../components/PasswordInput';
import { ApiError } from '../services/authClient';
import { sanitizeRedirectPath, validateEmail } from '../utils/authSecurity';

export function LoginPage() {
  const { isAuthenticated, isLoading, login, sessionNotice, clearSessionNotice } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [needsVerification, setNeedsVerification] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const redirectTarget = sanitizeRedirectPath(
    location.state && location.state.from ? location.state.from : '/account',
    '/account'
  );
  const routeNotice = (location.state && location.state.notice) || sessionNotice;

  if (!isLoading && isAuthenticated) {
    return <Navigate to={redirectTarget} replace />;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setFormError('');
    setNeedsVerification(false);
    clearSessionNotice();

    const errors = {};
    const emailErr = validateEmail(email);
    if (emailErr) errors.email = emailErr;
    if (!password) errors.password = 'Password is required.';

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }

    setSubmitting(true);
    try {
      await login({
        email: email.trim().toLowerCase(),
        password,
      });
      setPassword('');
      navigate(redirectTarget, { replace: true });
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.code === 'EMAIL_NOT_VERIFIED') {
          setNeedsVerification(true);
        }
        setFormError(error.message);
      } else {
        setFormError('Unable to sign in right now. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="pr-auth-wrap">
      <section className="pr-card" aria-labelledby="login-heading">
        <div className="pr-card-header">
          <span className="pr-card-kicker">PIZZA RUSH &bull; Welcome Back</span>
          <h1 id="login-heading" className="pr-card-title">
            Sign In to Your Account
          </h1>
          <p className="pr-card-subtitle">
            Enter your verified email and password to access your orders and account settings.
          </p>
        </div>

        {routeNotice && !formError && (
          <AlertBanner variant="info" title="Notice">
            {routeNotice}
          </AlertBanner>
        )}

        {formError && (
          <AlertBanner variant="error" title="Sign-In Unsuccessful">
            <p>{formError}</p>
            {needsVerification && (
              <p style={{ marginTop: '8px' }}>
                <Link to="/resend-verification">Resend verification email</Link>
              </p>
            )}
          </AlertBanner>
        )}

        <form className="pr-form" onSubmit={handleSubmit} noValidate>
          <div className="pr-field">
            <label className="pr-label" htmlFor="login-email">
              Email Address
            </label>
            <input
              id="login-email"
              name="email"
              type="email"
              className="pr-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              placeholder="you@example.com"
              disabled={submitting}
              required
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? 'login-email-error' : undefined}
            />
            {fieldErrors.email && (
              <p id="login-email-error" className="pr-field-error" role="alert">
                {fieldErrors.email}
              </p>
            )}
          </div>

          <PasswordInput
            id="login-password"
            name="password"
            label="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            placeholder="Enter your password"
            error={fieldErrors.password}
            disabled={submitting}
          />

          <button
            type="submit"
            className="pr-btn pr-btn--primary pr-btn--full"
            disabled={submitting}
          >
            {submitting ? 'Signing In...' : 'Sign In'}
          </button>
        </form>

        <div className="pr-card-footer">
          <span>
            <Link to="/forgot-password">Forgot your password?</Link>
          </span>
          <span>
            New to PIZZA RUSH? <Link to="/register">Create an account</Link>
          </span>
        </div>
      </section>
    </div>
  );
}
