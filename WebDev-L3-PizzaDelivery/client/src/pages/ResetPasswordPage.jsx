import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AlertBanner } from '../components/AlertBanner';
import { PasswordInput } from '../components/PasswordInput';
import { ApiError } from '../services/authClient';
import {
  clearFragmentFromUrl,
  evaluatePasswordPolicy,
  peekFragmentToken,
} from '../utils/authSecurity';

export function ResetPasswordPage() {
  const { resetPassword } = useAuth();
  const routerLocation = useLocation();
  const navigate = useNavigate();
  // Pure read on initial render (StrictMode-safe), then clear URL fragment on mount commit.
  const [token, setToken] = useState(
    () => peekFragmentToken(window.location) || peekFragmentToken(routerLocation)
  );
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    clearFragmentFromUrl(window.location, window.history);
    if (routerLocation.hash) {
      navigate(`${routerLocation.pathname}${routerLocation.search}`, { replace: true });
    }
  }, [navigate, routerLocation.hash, routerLocation.pathname, routerLocation.search]);

  async function handleSubmit(event) {
    event.preventDefault();
    setFormError('');

    if (!token || token.length < 16) {
      setFormError(
        'Your password reset link is missing or invalid. Please request a new reset link.'
      );
      return;
    }

    const errors = {};
    const policy = evaluatePasswordPolicy(newPassword);
    if (!policy.isValid) {
      errors.newPassword =
        'New password must be 8–128 characters and include uppercase, lowercase, a number, and a special character.';
    }
    if (confirmPassword !== newPassword) {
      errors.confirmPassword = 'Passwords do not match.';
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }

    setSubmitting(true);
    try {
      const response = await resetPassword({ token, newPassword });
      setSuccessMessage(
        (response && response.message) ||
          'Your password has been reset and all prior sessions have been signed out. Please sign in with your new password.'
      );
      setToken('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (error) {
      if (error instanceof ApiError) {
        setFormError(error.message);
      } else {
        setFormError('Unable to reset your password. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="pr-auth-wrap">
      <section className="pr-card" aria-labelledby="reset-password-heading">
        <div className="pr-card-header">
          <span className="pr-card-kicker">PIZZA RUSH &bull; Choose New Password</span>
          <h1 id="reset-password-heading" className="pr-card-title">
            Set a New Password
          </h1>
          <p className="pr-card-subtitle">
            Completing your password reset will sign out all existing active sessions for your
            account.
          </p>
        </div>

        {successMessage ? (
          <div>
            <AlertBanner variant="success" title="Password Updated">
              {successMessage}
            </AlertBanner>
            <Link to="/login" className="pr-btn pr-btn--primary pr-btn--full">
              Sign In With New Password
            </Link>
          </div>
        ) : !token ? (
          <div>
            <AlertBanner variant="warning" title="Reset Token Not Found">
              This page requires a valid password reset link from your PIZZA RUSH email. For
              security, reset tokens are removed from your address bar as soon as the page opens.
            </AlertBanner>
            <div className="pr-action-stack">
              <Link to="/forgot-password" className="pr-btn pr-btn--primary pr-btn--full">
                Request a New Reset Link
              </Link>
              <Link to="/login" className="pr-btn pr-btn--secondary pr-btn--full">
                Back to Sign In
              </Link>
            </div>
          </div>
        ) : (
          <>
            <AlertBanner variant="info" title="Security Check Active">
              Your reset token was captured securely in memory and removed from the browser address
              bar.
            </AlertBanner>

            {formError && (
              <AlertBanner variant="error" title="Password Reset Failed">
                {formError}
              </AlertBanner>
            )}

            <form className="pr-form" onSubmit={handleSubmit} noValidate>
              <PasswordInput
                id="reset-newPassword"
                name="newPassword"
                label="New Password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                placeholder="Choose a strong new password"
                error={fieldErrors.newPassword}
                showPolicy
                disabled={submitting}
              />

              <PasswordInput
                id="reset-confirmPassword"
                name="confirmPassword"
                label="Confirm New Password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                placeholder="Re-enter your new password"
                error={fieldErrors.confirmPassword}
                disabled={submitting}
              />

              <button
                type="submit"
                className="pr-btn pr-btn--primary pr-btn--full"
                disabled={submitting}
              >
                {submitting ? 'Updating Password...' : 'Reset Password'}
              </button>
            </form>
          </>
        )}

        <div className="pr-card-footer">
          <span>
            Reset link expired? <Link to="/forgot-password">Request another link</Link>
          </span>
        </div>
      </section>
    </div>
  );
}
