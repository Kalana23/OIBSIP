const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Pure read of `#token=...` from the URL hash fragment (React StrictMode-safe).
 */
export function peekFragmentToken(
  locationObj = typeof window !== 'undefined' ? window.location : null
) {
  if (!locationObj || typeof locationObj.hash !== 'string' || !locationObj.hash) {
    return '';
  }

  const hashWithoutPrefix = locationObj.hash.startsWith('#')
    ? locationObj.hash.slice(1)
    : locationObj.hash;
  const params = new URLSearchParams(hashWithoutPrefix);
  return (params.get('token') || '').trim();
}

/**
 * Remove any hash fragment from the visible address bar & browser history.
 */
export function clearFragmentFromUrl(
  locationObj = typeof window !== 'undefined' ? window.location : null,
  historyObj = typeof window !== 'undefined' ? window.history : null
) {
  if (!locationObj || !locationObj.hash) {
    return;
  }
  if (historyObj && typeof historyObj.replaceState === 'function') {
    const cleanUrl = `${locationObj.pathname || '/'}${locationObj.search || ''}`;
    historyObj.replaceState(historyObj.state || null, '', cleanUrl);
  }
}

/**
 * Extract `#token=...` from the URL hash fragment and immediately clear the
 * fragment from browser history/address bar so raw tokens never persist in the URL.
 */
export function extractAndClearFragmentToken(
  locationObj = typeof window !== 'undefined' ? window.location : null,
  historyObj = typeof window !== 'undefined' ? window.history : null
) {
  const rawToken = peekFragmentToken(locationObj);
  if (locationObj && locationObj.hash) {
    clearFragmentFromUrl(locationObj, historyObj);
  }
  return rawToken;
}

/**
 * Prevent open-redirect vulnerabilities by allowing strictly relative internal routes.
 */
export function sanitizeRedirectPath(candidate, fallback = '/account') {
  if (typeof candidate !== 'string') {
    return fallback;
  }

  const trimmed = candidate.trim();
  if (
    !trimmed ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/\\') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ||
    trimmed.includes('\r') ||
    trimmed.includes('\n')
  ) {
    return fallback;
  }

  // Never redirect back to auth utility pages after login.
  const disallowedAfterLogin = new Set([
    '/login',
    '/register',
    '/verify-email',
    '/reset-password',
    '/forgot-password',
    '/resend-verification',
  ]);
  const pathnameOnly = trimmed.split(/[?#]/)[0];
  if (disallowedAfterLogin.has(pathnameOnly)) {
    return fallback;
  }

  return trimmed;
}

export function evaluatePasswordPolicy(password) {
  const value = typeof password === 'string' ? password : '';
  const checks = {
    minLength: value.length >= 8 && value.length <= 128,
    hasUpper: /[A-Z]/.test(value),
    hasLower: /[a-z]/.test(value),
    hasDigit: /[0-9]/.test(value),
    hasSpecial: /[^A-Za-z0-9]/.test(value),
  };

  const isValid = Object.values(checks).every(Boolean);
  return { checks, isValid };
}

export function validateEmail(email) {
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalized) {
    return 'Email address is required.';
  }
  if (normalized.length > 254 || !EMAIL_REGEX.test(normalized)) {
    return 'Please enter a valid email address.';
  }
  return '';
}

export function validateFullName(fullName) {
  const trimmed = typeof fullName === 'string' ? fullName.trim() : '';
  if (trimmed.length < 2) {
    return 'Full name must be at least 2 characters.';
  }
  if (trimmed.length > 100) {
    return 'Full name cannot exceed 100 characters.';
  }
  return '';
}
