import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AuthSplitShell } from '../components/AuthSplitShell';
import { AlertBanner } from '../components/AlertBanner';
import { ApiError } from '../services/authClient';
import { validateEmail } from '../utils/authSecurity';
import { VISUAL_ASSETS } from '../data/previewCatalog';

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
    <AuthSplitShell
      eyebrow="PIZZA RUSH • Account Recovery"
      title="Reset Your Password"
      subtitle="Enter your registered email address and we will send a single-use password reset link if your account is eligible."
      headingId="forgot-password-heading"
      visualImage={VISUAL_ASSETS.chicken}
      visualHeading="Safe Account Recovery."
      visualCopy="Single-use 15-minute reset links with automatic revocation of all prior sessions upon reset."
    >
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
    </AuthSplitShell>
  );
}
