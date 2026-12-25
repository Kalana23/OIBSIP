import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AlertBanner } from '../components/AlertBanner';
import { ApiError } from '../services/authClient';
import { validateEmail } from '../utils/authSecurity';

const GENERIC_FORGOT_FALLBACK =
  'If an eligible PIZZA RUSH account matches that email address, a password reset link has been sent. Please check your inbox.';

export function ForgotPasswordPage() {
  const { forgotPassword } = useAuth();
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [formError, setFormError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setFieldError('');
    setFormError('');
    setSuccessMessage('');

    const emailErr = validateEmail(email);
    if (emailErr) {
      setFieldError(emailErr);
      return;
    }

    setSubmitting(true);
    try {
      const response = await forgotPassword({ email: email.trim().toLowerCase() });
      setSuccessMessage((response && response.message) || GENERIC_FORGOT_FALLBACK);
    } catch (error) {
      if (error instanceof ApiError) {
        setFormError(error.message);
      } else {
        setFormError('Unable to submit password reset request. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="pr-auth-wrap">
      <section className="pr-card" aria-labelledby="forgot-password-heading">
        <div className="pr-card-header">
          <span className="pr-card-kicker">PIZZA RUSH &bull; Account Recovery</span>
          <h1 id="forgot-password-heading" className="pr-card-title">
            Reset Your Password
          </h1>
          <p className="pr-card-subtitle">
            Enter your registered email address and we will send you a single-use password reset
            link if your account is eligible.
          </p>
        </div>

        {successMessage && (
          <AlertBanner variant="success" title="Reset Instructions Sent">
            {successMessage}
          </AlertBanner>
        )}

        {formError && (
          <AlertBanner variant="error" title="Request Failed">
            {formError}
          </AlertBanner>
        )}

        <form className="pr-form" onSubmit={handleSubmit} noValidate>
          <div className="pr-field">
            <label className="pr-label" htmlFor="forgot-email">
              Email Address
            </label>
            <input
              id="forgot-email"
              name="email"
              type="email"
              className="pr-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              placeholder="you@example.com"
              disabled={submitting}
              required
              aria-invalid={Boolean(fieldError)}
              aria-describedby={fieldError ? 'forgot-email-error' : undefined}
            />
            {fieldError && (
              <p id="forgot-email-error" className="pr-field-error" role="alert">
                {fieldError}
              </p>
            )}
          </div>

          <button
            type="submit"
            className="pr-btn pr-btn--primary pr-btn--full"
            disabled={submitting}
          >
            {submitting ? 'Sending Reset Link...' : 'Send Password Reset Link'}
          </button>
        </form>

        <div className="pr-card-footer">
          <span>
            Remembered your password? <Link to="/login">Back to sign in</Link>
          </span>
        </div>
      </section>
    </div>
  );
}
