import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AuthSplitShell } from '../components/AuthSplitShell';
import { AlertBanner } from '../components/AlertBanner';
import { PasswordInput } from '../components/PasswordInput';
import { ApiError } from '../services/authClient';
import {
  evaluatePasswordPolicy,
  validateEmail,
  validateFullName,
} from '../utils/authSecurity';
import { VISUAL_ASSETS } from '../data/previewCatalog';

const GENERIC_SUCCESS_FALLBACK =
  'If your registration details are eligible, a verification email has been sent to your inbox. Please follow the link to verify your account before signing in.';

export function RegisterPage() {
  const { register } = useAuth();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  function validateForm() {
    const errors = {};
    const nameErr = validateFullName(fullName);
    if (nameErr) errors.fullName = nameErr;

    const emailErr = validateEmail(email);
    if (emailErr) errors.email = emailErr;

    const policy = evaluatePasswordPolicy(password);
    if (!policy.isValid) {
      errors.password =
        'Password must be 8–128 characters and include uppercase, lowercase, a number, and a special character.';
    }

    if (confirmPassword !== password) {
      errors.confirmPassword = 'Passwords do not match.';
    }

    return errors;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setFormError('');
    setSuccessMessage('');

    const errors = validateForm();
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }

    setSubmitting(true);
    try {
      const response = await register({
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        password,
      });
      setSuccessMessage((response && response.message) || GENERIC_SUCCESS_FALLBACK);
      setPassword('');
      setConfirmPassword('');
    } catch (error) {
      if (error instanceof ApiError) {
        if (Array.isArray(error.details) && error.details.length > 0) {
          const serverFields = {};
          for (const item of error.details) {
            if (item && item.field && item.message) {
              serverFields[item.field] = item.message;
            }
          }
          setFieldErrors(serverFields);
        }
        setFormError(error.message);
      } else {
        setFormError('Unable to complete registration. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthSplitShell
      eyebrow="PIZZA RUSH • New Customer"
      title="Create Your Account"
      subtitle="Register to build custom pizzas and track orders with verified email security."
      headingId="register-heading"
      visualImage={VISUAL_ASSETS.heroPizza}
      visualHeading="Crafted For Pizza Lovers."
      visualCopy="Every new PIZZA RUSH account uses password-bound email verification and strong scrypt protection."
    >
      {successMessage && (
        <AlertBanner variant="success" title="Check Your Email">
          <p>{successMessage}</p>
        </AlertBanner>
      )}

      {formError && (
        <AlertBanner variant="error" title="Registration Could Not Be Completed">
          {formError}
        </AlertBanner>
      )}

      <form className="pr-form" onSubmit={handleSubmit} noValidate>
        <div className="pr-field">
          <label className="pr-label" htmlFor="register-fullName">
            Full Name
          </label>
          <input
            id="register-fullName"
            name="fullName"
            type="text"
            className="pr-input"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            autoComplete="name"
            placeholder="Alex Rivera"
            disabled={submitting}
            required
            aria-invalid={Boolean(fieldErrors.fullName)}
            aria-describedby={fieldErrors.fullName ? 'register-fullName-error' : undefined}
          />
          {fieldErrors.fullName && (
            <p id="register-fullName-error" className="pr-field-error" role="alert">
              {fieldErrors.fullName}
            </p>
          )}
        </div>

        <div className="pr-field">
          <label className="pr-label" htmlFor="register-email">
            Email Address
          </label>
          <input
            id="register-email"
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
            aria-describedby={fieldErrors.email ? 'register-email-error' : undefined}
          />
          {fieldErrors.email && (
            <p id="register-email-error" className="pr-field-error" role="alert">
              {fieldErrors.email}
            </p>
          )}
        </div>

        <PasswordInput
          id="register-password"
          name="password"
          label="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          placeholder="Create a strong password"
          error={fieldErrors.password}
          showPolicy
          disabled={submitting}
        />

        <PasswordInput
          id="register-confirmPassword"
          name="confirmPassword"
          label="Confirm Password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          autoComplete="new-password"
          placeholder="Re-enter your password"
          error={fieldErrors.confirmPassword}
          disabled={submitting}
        />

        <button
          type="submit"
          className="pr-btn pr-btn--primary pr-btn--full"
          disabled={submitting}
        >
          {submitting ? 'Creating Account...' : 'Create Account'}
        </button>
      </form>

      <div className="pr-card-footer">
        <span>
          Already have an account? <Link to="/login">Sign in</Link>
        </span>
        <span>
          Need a new verification link? <Link to="/resend-verification">Resend verification</Link>
        </span>
      </div>
    </AuthSplitShell>
  );
}
