import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AlertBanner } from '../components/AlertBanner';
import { PasswordInput } from '../components/PasswordInput';
import { ApiError } from '../services/authClient';
import { validateEmail } from '../utils/authSecurity';

const GENERIC_RESEND_FALLBACK =
  'If your account is eligible for email verification, a new verification link has been sent to your inbox.';

export function ResendVerificationPage() {
  const { resendVerification } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setFormError('');
    setSuccessMessage('');

    const errors = {};
    const emailErr = validateEmail(email);
    if (emailErr) errors.email = emailErr;
    if (!password) errors.password = 'Registration password is required.';

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }

    setSubmitting(true);
    try {
      const response = await resendVerification({
        email: email.trim().toLowerCase(),
        password,
      });
      setSuccessMessage((response && response.message) || GENERIC_RESEND_FALLBACK);
      setPassword('');
    } catch (error) {
      if (error instanceof ApiError) {
        setFormError(error.message);
      } else {
        setFormError('Unable to resend verification email. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="pr-auth-wrap">
      <section className="pr-card" aria-labelledby="resend-heading">
        <div className="pr-card-header">
          <span className="pr-card-kicker">PIZZA RUSH &bull; Email Verification</span>
          <h1 id="resend-heading" className="pr-card-title">
            Resend Verification Email
          </h1>
          <p className="pr-card-subtitle">
            Enter your email and registration password to request a fresh verification link. Any
            previous unused link will be invalidated.
          </p>
        </div>

        {successMessage && (
          <AlertBanner variant="success" title="Request Received">
            {successMessage}
          </AlertBanner>
        )}

        {formError && (
          <AlertBanner variant="error" title="Could Not Resend Verification">
            {formError}
          </AlertBanner>
        )}

        <form className="pr-form" onSubmit={handleSubmit} noValidate>
          <div className="pr-field">
            <label className="pr-label" htmlFor="resend-email">
              Email Address
            </label>
            <input
              id="resend-email"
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
              aria-describedby={fieldErrors.email ? 'resend-email-error' : undefined}
            />
            {fieldErrors.email && (
              <p id="resend-email-error" className="pr-field-error" role="alert">
                {fieldErrors.email}
              </p>
            )}
          </div>

          <PasswordInput
            id="resend-password"
            name="password"
            label="Registration Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            placeholder="Enter your registration password"
            error={fieldErrors.password}
            disabled={submitting}
          />

          <button
            type="submit"
            className="pr-btn pr-btn--primary pr-btn--full"
            disabled={submitting}
          >
            {submitting ? 'Sending Verification...' : 'Send New Verification Link'}
          </button>
        </form>

        <div className="pr-card-footer">
          <span>
            Already verified? <Link to="/login">Sign in</Link>
          </span>
        </div>
      </section>
    </div>
  );
}
