/**
 * PIZZA RUSH — Fail-Closed Payment Gateway Configuration (Phase 05, Step 24)
 *
 * Security invariants:
 * - PAYMENTS_ENABLED defaults strictly to false (zero outbound provider calls or commerce writes).
 * - PAYMENT_MODE defaults to 'test' and strictly rejects live keys (rzp_live_ / sk_live_).
 * - Checkout secret (RAZORPAY_KEY_SECRET) and webhook secret (RAZORPAY_WEBHOOK_SECRET) MUST be distinct.
 * - Fixed approved HTTPS provider endpoint (https://api.razorpay.com/v1) with bounded timeouts.
 * - Never permits runtime mock/fake/stub providers via environment configuration.
 * - Never exposes secrets in sanitized configuration summaries or logs.
 */

const SUPPORTED_PROVIDERS = Object.freeze(['razorpay', 'stripe']);
const SUPPORTED_MODES = Object.freeze(['test']); // Live mode locked until explicit future approval
const FORBIDDEN_PLACEHOLDER_PATTERNS = [/<.*>/, /your[-_]?/i, /placeholder/i, /change[-_]?me/i, /^secret$/i];
const RAZORPAY_API_BASE_URL = 'https://api.razorpay.com/v1';

function parseBoolean(value, defaultValue = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return defaultValue;
  const norm = value.trim().toLowerCase();
  if (norm === 'true') return true;
  if (norm === 'false') return false;
  return defaultValue;
}

function parseBoundedInt(value, defaultValue, min, max) {
  if (value === undefined || value === null || value === '') return defaultValue;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

function isPlaceholder(val) {
  if (typeof val !== 'string' || !val.trim()) return true;
  return FORBIDDEN_PLACEHOLDER_PATTERNS.some((re) => re.test(val.trim()));
}

function loadPaymentConfig(env = process.env) {
  const enabled = parseBoolean(env.PAYMENTS_ENABLED, false);
  const mode = String(env.PAYMENT_MODE || 'test').trim().toLowerCase();
  const provider = String(env.PAYMENT_PROVIDER || 'razorpay').trim().toLowerCase();
  const timeoutMs = parseBoundedInt(env.PAYMENT_HTTP_TIMEOUT_MS, 8000, 1000, 30000);
  const webhookMaxBytes = parseBoundedInt(env.PAYMENT_WEBHOOK_MAX_BYTES, 65536, 4096, 262144);

  const keyId = String(env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = String(env.RAZORPAY_KEY_SECRET || '').trim();
  const webhookSecret = String(env.RAZORPAY_WEBHOOK_SECRET || '').trim();

  let valid = true;
  let validationError = null;

  const fail = (msg) => {
    valid = false;
    if (!validationError) validationError = msg;
  };

  if (timeoutMs === null) {
    fail('PAYMENT_HTTP_TIMEOUT_MS must be an integer between 1000 and 30000.');
  }
  if (webhookMaxBytes === null) {
    fail('PAYMENT_WEBHOOK_MAX_BYTES must be an integer between 4096 and 262144.');
  }
  if (!SUPPORTED_MODES.includes(mode)) {
    fail(`Unsupported PAYMENT_MODE "${mode}". Only "test" mode is permitted in Phase 05.`);
  }
  if (!SUPPORTED_PROVIDERS.includes(provider)) {
    fail(
      `Unsupported PAYMENT_PROVIDER "${provider}". Allowed providers: ${SUPPORTED_PROVIDERS.join(', ')}. Mock providers are forbidden at runtime.`
    );
  }

  // Always reject live keys whenever PAYMENT_MODE is test, even if enabled is false or true
  if (mode === 'test') {
    if (/^rzp_live_/i.test(keyId) || /^sk_live_/i.test(keyId) || /^sk_live_/i.test(keySecret)) {
      fail('Live payment credentials are strictly forbidden while PAYMENT_MODE=test.');
    }
  }

  if (enabled) {
    if (provider === 'razorpay') {
      if (isPlaceholder(keyId) || !/^rzp_test_[A-Za-z0-9]{8,}$/.test(keyId)) {
        fail('RAZORPAY_KEY_ID must be a valid rzp_test_* credential when PAYMENTS_ENABLED=true in test mode.');
      }
      if (isPlaceholder(keySecret) || keySecret.length < 12) {
        fail('RAZORPAY_KEY_SECRET must be a valid non-placeholder secret (min 12 chars) when PAYMENTS_ENABLED=true.');
      }
      if (isPlaceholder(webhookSecret) || webhookSecret.length < 12) {
        fail('RAZORPAY_WEBHOOK_SECRET must be a valid non-placeholder secret (min 12 chars) when PAYMENTS_ENABLED=true.');
      }
      if (keySecret && webhookSecret && keySecret === webhookSecret) {
        fail('RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET must be separate distinct secrets.');
      }
    } else if (provider === 'stripe') {
      fail('Stripe adapter is interface-compatible only and not activated in Phase 05 Step 24.');
    }
  }

  const config = {
    enabled,
    mode,
    provider,
    valid,
    validationError,
    timeoutMs: timeoutMs || 8000,
    webhookMaxBytes: webhookMaxBytes || 65536,
    razorpay: Object.freeze({
      apiBaseUrl: RAZORPAY_API_BASE_URL,
      keyId: enabled && valid ? keyId : '',
      keySecret: enabled && valid ? keySecret : '',
      webhookSecret: enabled && valid ? webhookSecret : '',
    }),
  };

  return Object.freeze(config);
}

function getSanitizedPaymentConfigSummary(config) {
  return {
    enabled: Boolean(config && config.enabled),
    mode: (config && config.mode) || 'test',
    provider: (config && config.provider) || 'razorpay',
    valid: Boolean(config && config.valid),
    validationError: (config && config.validationError) || null,
    timeoutMs: (config && config.timeoutMs) || 8000,
    hasKeyId: Boolean(config && config.razorpay && config.razorpay.keyId),
    hasKeySecret: Boolean(config && config.razorpay && config.razorpay.keySecret),
    hasWebhookSecret: Boolean(config && config.razorpay && config.razorpay.webhookSecret),
  };
}

module.exports = {
  SUPPORTED_PROVIDERS,
  SUPPORTED_MODES,
  RAZORPAY_API_BASE_URL,
  loadPaymentConfig,
  getSanitizedPaymentConfigSummary,
};
