const PLACEHOLDER_PATTERNS = [/<.*>/, /your[-_]/i, /change[-_]?me/i, /placeholder/i];
const EMAIL_ADDRESS_REGEX = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const PLACEHOLDER_DOMAINS = new Set(['example.com', 'example.org', 'example.net', 'your-domain.com']);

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

function normalizeFrontendUrl(rawUrl) {
  const candidate = (rawUrl || 'http://localhost:5173').trim();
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
  if (!config.frontendUrl) {
    return {
      ...config,
      valid: false,
      validationError: 'FRONTEND_URL must be a valid http:// or https:// URL.',
    };
  }

  if (config.verificationExpiresMinutes === null) {
    return {
      ...config,
      valid: false,
      validationError: 'EMAIL_VERIFICATION_EXPIRES_MINUTES must be an integer between 5 and 1440.',
    };
  }

  if (config.resendCooldownSeconds === null) {
    return {
      ...config,
      valid: false,
      validationError:
        'EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS must be an integer between 1 and 3600.',
    };
  }

  if (config.passwordResetExpiresMinutes === null) {
    return {
      ...config,
      valid: false,
      validationError: 'PASSWORD_RESET_EXPIRES_MINUTES must be an integer between 5 and 120.',
    };
  }

  if (config.passwordResetCooldownSeconds === null) {
    return {
      ...config,
      valid: false,
      validationError: 'PASSWORD_RESET_COOLDOWN_SECONDS must be an integer between 1 and 3600.',
    };
  }

  if (!config.enabled) {
    return {
      ...config,
      valid: true,
      validationError: null,
    };
  }

  if (config.transport !== 'smtp') {
    return {
      ...config,
      valid: false,
      validationError: 'EMAIL_TRANSPORT must be set to "smtp" when email delivery is enabled.',
    };
  }

  if (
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
    return {
      ...config,
      valid: false,
      validationError:
        'Valid SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, and EMAIL_FROM are required when EMAIL_ENABLED=true.',
    };
  }

  if (
    !config.smtp.tls ||
    config.smtp.tls.rejectUnauthorized !== true ||
    !config.smtp.tls.minVersion
  ) {
    return {
      ...config,
      valid: false,
      validationError: 'Strict TLS certificate verification is required for SMTP.',
    };
  }

  return {
    ...config,
    valid: true,
    validationError: null,
  };
}

function loadEmailConfig(env = process.env) {
  const rawConfig = {
    enabled: parseBoolean(env.EMAIL_ENABLED, false),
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
  loadEmailConfig,
  validateEmailConfig,
  normalizeFrontendUrl,
  extractEmailAddress,
  isValidSenderAddress,
};
