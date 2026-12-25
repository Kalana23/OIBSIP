import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AlertBanner } from '../components/AlertBanner';
import { PasswordInput } from '../components/PasswordInput';
import { ApiError } from '../services/authClient';
import { clearFragmentFromUrl, peekFragmentToken } from '../utils/authSecurity';

export function VerifyEmailPage() {
  const { verifyEmail } = useAuth();
  const routerLocation = useLocation();
  const navigate = useNavigate();
  // Pure read on initial render (StrictMode-safe), then clear URL fragment on mount commit.
  const [token, setToken] = useState(
    () => peekFragmentToken(window.location) || peekFragmentToken(routerLocation)
  );
  const [password, setPassword] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [formError, setFormError] = useState('');
  const [verifiedMessage, setVerifiedMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    clearFragmentFromUrl(window.location, window.history);
    if (routerLocation.hash) {
      navigate(`${routerLocation.pathname}${routerLocation.search}`, { replace: true });
    }
  }, [navigate, routerLocation.hash, routerLocation.pathname, routerLocation.search]);

  async function handleSubmit(event) {
    event.preventDefault();
    setFieldError('');
    setFormError('');

    if (!token || token.length < 16) {
      setFormError(
        'Your verification link is missing or invalid. Please open the full link from your email or request a new one.'
      );
      return;
    }

    if (!password) {
      setFieldError('Please enter your registration password to verify your email.');
      return;
    }

    setSubmitting(true);
    try {
      const response = await verifyEmail({ token, password });
      setVerifiedMessage(
        (response && response.message) ||
          'Email verified successfully. You may now sign in to your PIZZA RUSH account.'
      );
      // Clear sensitive token & password from memory immediately after verification.
      setToken('');
      setPassword('');
    } catch (error) {
      if (error instanceof ApiError) {
        setFormError(error.message);
      } else {
        setFormError('Unable to verify your email address. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="pr-auth-wrap">
      <section className="pr-card" aria-labelledby="verify-email-heading">
        <div className="pr-card-header">
          <span className="pr-card-kicker">PIZZA RUSH &bull; Account Activation</span>
          <h1 id="verify-email-heading" className="pr-card-title">
            Verify Your Email Address
          </h1>
          <p className="pr-card-subtitle">
            For your security, confirm your original registration password to activate your account.
          </p>
        </div>

        {verifiedMessage ? (
          <div>
            <AlertBanner variant="success" title="Email Verified">
              {verifiedMessage}
            </AlertBanner>
            <Link to="/login" className="pr-btn pr-btn--primary pr-btn--full">
              Proceed to Sign In
            </Link>
          </div>
        ) : !token ? (
          <div>
            <AlertBanner variant="warning" title="Verification Token Not Found">
              This page requires a valid verification link from your PIZZA RUSH email. For security,
              verification tokens are cleared from your address bar as soon as the page opens.
            </AlertBanner>
            <div className="pr-action-stack">
              <Link to="/resend-verification" className="pr-btn pr-btn--primary pr-btn--full">
                Request a New Verification Link
              </Link>
              <Link to="/login" className="pr-btn pr-btn--secondary pr-btn--full">
                Back to Sign In
              </Link>
            </div>
          </div>
        ) : (
          <>
            <AlertBanner variant="info" title="Security Check Active">
              Your verification token was captured securely in memory and removed from the browser
              address bar.
            </AlertBanner>

            {formError && (
              <AlertBanner variant="error" title="Verification Failed">
                {formError}
              </AlertBanner>
            )}

            <form className="pr-form" onSubmit={handleSubmit} noValidate>
              <PasswordInput
                id="verify-password"
                name="password"
                label="Registration Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="Enter the password you registered with"
                error={fieldError}
                disabled={submitting}
              />

              <button
                type="submit"
                className="pr-btn pr-btn--primary pr-btn--full"
                disabled={submitting}
              >
                {submitting ? 'Verifying Email...' : 'Verify Email Address'}
              </button>
            </form>
          </>
        )}

        <div className="pr-card-footer">
          <span>
            Link expired? <Link to="/resend-verification">Resend verification email</Link>
          </span>
        </div>
      </section>
    </div>
  );
}
