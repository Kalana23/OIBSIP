const PLACEHOLDER_PATTERNS = [/<.*>/, /your[-_]/i, /change[-_]?me/i, /placeholder/i];
const EMAIL_ADDRESS_REGEX = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const CONTROL_CHAR_REGEX = /[\r\n\0]/;
const PLACEHOLDER_DOMAINS = new Set(['example.com', 'example.org', 'example.net', 'your-domain.com']);

const DEFAULT_LOW_STOCK_COOLDOWN_HOURS = 6; // Approved Decision D-07: 6 hours = 21,600,000 ms

function parseBoolean(value, defaultValue = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return defaultValue;
}

function parseBoundedInt(value, defaultValue, min, max) {
  if (value === undefined || value === null || value === '') return defaultValue;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return null;
  }
  return parsed;
}

function isPlaceholder(value) {
  return typeof value === 'string' && PLACEHOLDER_PATTERNS.some((p) => p.test(value));
}

function extractEmailAddress(rawFrom) {
  if (typeof rawFrom !== 'string') return null;
  if (CONTROL_CHAR_REGEX.test(rawFrom)) return null;
  const trimmed = rawFrom.trim();
  if (!trimmed) return null;

  // Support RFC 5322 "Display Name <user@domain.tld>" or bare "user@domain.tld".
  const angleMatch = trimmed.match(/^[^<>]*<\s*([^<>\s]+)\s*>$/);
  if (angleMatch) {
    return angleMatch[1].trim().toLowerCase();
  }

  if (trimmed.includes('<') || trimmed.includes('>')) {
    return null;
  }

  return trimmed.toLowerCase();
}

function isValidSenderAddress(rawFrom) {
  const email = extractEmailAddress(rawFrom);
  if (!email || !EMAIL_ADDRESS_REGEX.test(email)) {
    return false;
  }
  if (/your[-_]|change[-_]?me|placeholder/i.test(rawFrom)) {
    return false;
  }
  const domain = email.split('@')[1];
  if (PLACEHOLDER_DOMAINS.has(domain)) {
    return false;
  }
  return true;
}

/**
 * Validates a bare recipient email address (rejects CR/LF, angle brackets, display names,
 * and placeholder domains for admin alert mailbox configuration).
 */
function normalizeRecipientAddress(rawEmail, { rejectPlaceholderDomains = false } = {}) {
  if (typeof rawEmail !== 'string') return null;
  if (CONTROL_CHAR_REGEX.test(rawEmail)) return null;
  const trimmed = rawEmail.trim();
  if (!trimmed || trimmed.length > 254) return null;
  if (trimmed.includes('<') || trimmed.includes('>') || trimmed.includes(',') || trimmed.includes(';')) {
    return null;
  }
  if (isPlaceholder(trimmed)) return null;
  const lower = trimmed.toLowerCase();
  if (!EMAIL_ADDRESS_REGEX.test(lower)) return null;
  if (rejectPlaceholderDomains) {
    const domain = lower.split('@')[1];
    if (PLACEHOLDER_DOMAINS.has(domain)) return null;
  }
  return lower;
}

function normalizeFrontendUrl(rawUrl) {
  const candidate = (rawUrl || 'http://localhost:5173').trim();
  if (CONTROL_CHAR_REGEX.test(candidate)) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function validateEmailConfig(config) {
  let baseValid = true;
  let validationError = null;

  if (!config.frontendUrl) {
    baseValid = false;
    validationError = 'FRONTEND_URL must be a valid http:// or https:// URL.';
  } else if (config.verificationExpiresMinutes === null) {
    baseValid = false;
    validationError = 'EMAIL_VERIFICATION_EXPIRES_MINUTES must be an integer between 5 and 1440.';
  } else if (config.resendCooldownSeconds === null) {
    baseValid = false;
    validationError =
      'EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS must be an integer between 1 and 3600.';
  } else if (config.passwordResetExpiresMinutes === null) {
    baseValid = false;
    validationError = 'PASSWORD_RESET_EXPIRES_MINUTES must be an integer between 5 and 120.';
  } else if (config.passwordResetCooldownSeconds === null) {
    baseValid = false;
    validationError = 'PASSWORD_RESET_COOLDOWN_SECONDS must be an integer between 1 and 3600.';
  } else if (config.lowStockAlertCooldownHours === null) {
    baseValid = false;
    validationError = 'LOW_STOCK_ALERT_COOLDOWN_HOURS must be an integer between 1 and 168.';
  } else if (config.enabled) {
    if (config.transport !== 'smtp') {
      baseValid = false;
      validationError = 'EMAIL_TRANSPORT must be set to "smtp" when email delivery is enabled.';
    } else if (
      !config.smtp.host ||
      isPlaceholder(config.smtp.host) ||
      config.smtp.port === null ||
      !config.smtp.user ||
      isPlaceholder(config.smtp.user) ||
      !EMAIL_ADDRESS_REGEX.test(config.smtp.user) ||
      !config.smtp.pass ||
      isPlaceholder(config.smtp.pass) ||
      !isValidSenderAddress(config.from)
    ) {
      baseValid = false;
      validationError =
        'Valid SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, and EMAIL_FROM are required when EMAIL_ENABLED=true.';
    } else if (
      !config.smtp.tls ||
      config.smtp.tls.rejectUnauthorized !== true ||
      !config.smtp.tls.minVersion
    ) {
      baseValid = false;
      validationError = 'Strict TLS certificate verification is required for SMTP.';
    }
  }

  // Narrowly scoped Step 28 commerce & low-stock opt-in gates.
  // Neither gate can ever bypass the global EMAIL_ENABLED=true + valid SMTP config gate.
  const commerceEmailsReady = Boolean(
    config.enabled && baseValid && config.commerceEmailsEnabled === true
  );

  let lowStockAlertValidationError = null;
  if (config.rawAdminAlertEmail && !config.adminAlertEmail) {
    lowStockAlertValidationError =
      'ADMIN_ALERT_EMAIL must be a valid non-placeholder email address without control characters.';
  } else if (config.enabled && config.lowStockAlertsEnabled && !config.adminAlertEmail) {
    lowStockAlertValidationError =
      'ADMIN_ALERT_EMAIL is required when EMAIL_ENABLED=true and LOW_STOCK_ALERTS_ENABLED=true.';
  }

  const lowStockAlertsReady = Boolean(
    config.enabled &&
      baseValid &&
      config.lowStockAlertsEnabled === true &&
      Boolean(config.adminAlertEmail) &&
      !lowStockAlertValidationError
  );

  return {
    ...config,
    valid: baseValid,
    validationError,
    commerceEmailsReady,
    lowStockAlertsReady,
    lowStockAlertValidationError,
  };
}

function loadEmailConfig(env = process.env) {
  const lowStockAlertCooldownHours = parseBoundedInt(
    env.LOW_STOCK_ALERT_COOLDOWN_HOURS,
    DEFAULT_LOW_STOCK_COOLDOWN_HOURS,
    1,
    168
  );
  const rawAdminAlertEmail = typeof env.ADMIN_ALERT_EMAIL === 'string' ? env.ADMIN_ALERT_EMAIL.trim() : '';
  const adminAlertEmail = rawAdminAlertEmail
    ? normalizeRecipientAddress(rawAdminAlertEmail, { rejectPlaceholderDomains: true })
    : null;

  const rawConfig = {
    enabled: parseBoolean(env.EMAIL_ENABLED, false),
    commerceEmailsEnabled: parseBoolean(env.COMMERCE_EMAILS_ENABLED, false),
    lowStockAlertsEnabled: parseBoolean(env.LOW_STOCK_ALERTS_ENABLED, false),
    rawAdminAlertEmail,
    adminAlertEmail,
    lowStockAlertCooldownHours,
    lowStockAlertCooldownMs:
      lowStockAlertCooldownHours !== null ? lowStockAlertCooldownHours * 60 * 60 * 1000 : null,
    transport: (env.EMAIL_TRANSPORT || 'smtp').trim().toLowerCase(),
    smtp: Object.freeze({
      host: (env.SMTP_HOST || '').trim(),
      port: parseBoundedInt(env.SMTP_PORT, 587, 1, 65535),
      secure: parseBoolean(env.SMTP_SECURE, false),
      user: (env.SMTP_USER || '').trim(),
      pass: env.SMTP_PASS || '',
      connectionTimeoutMs: 10000,
      greetingTimeoutMs: 10000,
      socketTimeoutMs: 15000,
      tls: Object.freeze({
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
      }),
    }),
    from: (env.EMAIL_FROM || 'PIZZA RUSH <no-reply@pizzarush.local>').trim(),
    frontendUrl: normalizeFrontendUrl(env.FRONTEND_URL),
    verificationExpiresMinutes: parseBoundedInt(
      env.EMAIL_VERIFICATION_EXPIRES_MINUTES,
      60,
      5,
      1440
    ),
    resendCooldownSeconds: parseBoundedInt(
      env.EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS,
      60,
      1,
      3600
    ),
    passwordResetExpiresMinutes: parseBoundedInt(
      env.PASSWORD_RESET_EXPIRES_MINUTES,
      15,
      5,
      120
    ),
    passwordResetCooldownSeconds: parseBoundedInt(
      env.PASSWORD_RESET_COOLDOWN_SECONDS,
      60,
      1,
      3600
    ),
  };

  return Object.freeze(validateEmailConfig(rawConfig));
}

module.exports = {
  DEFAULT_LOW_STOCK_COOLDOWN_HOURS,
  loadEmailConfig,
  validateEmailConfig,
  normalizeFrontendUrl,
  extractEmailAddress,
  isValidSenderAddress,
  normalizeRecipientAddress,
};
