const crypto = require('node:crypto');
const AppError = require('../../utils/appError');
const { redactSensitiveText } = require('../../utils/sanitize');
const { RAZORPAY_API_BASE_URL } = require('../../config/payment');
const { PaymentGatewayAdapter } = require('./paymentGatewayAdapter');

const HEX_SHA256_REGEX = /^[a-f0-9]{64}$/i;
const MAX_PROVIDER_RESPONSE_BYTES = 262144; // 256 KB safety ceiling

function timingSafeHexEqual(expectedHex, receivedHex) {
  if (typeof expectedHex !== 'string' || typeof receivedHex !== 'string') {
    return false;
  }
  const cleanExpected = expectedHex.trim().toLowerCase();
  const cleanReceived = receivedHex.trim().toLowerCase();
  if (!HEX_SHA256_REGEX.test(cleanExpected) || !HEX_SHA256_REGEX.test(cleanReceived)) {
    return false;
  }
  const bufA = Buffer.from(cleanExpected, 'hex');
  const bufB = Buffer.from(cleanReceived, 'hex');
  if (bufA.length !== 32 || bufB.length !== 32) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function normalizeRazorpayPayment(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    gateway: 'razorpay',
    gatewayPaymentId: String(raw.id || '').trim(),
    gatewayOrderId: String(raw.order_id || '').trim(),
    amount: Number.isInteger(raw.amount) ? raw.amount : Number(raw.amount),
    currency: String(raw.currency || '').trim().toUpperCase(),
    status: String(raw.status || '').trim().toLowerCase(), // created, authorized, captured, refunded, failed
    captured: raw.captured === true || String(raw.status || '').toLowerCase() === 'captured',
    amountRefunded: Number.isInteger(raw.amount_refunded) ? raw.amount_refunded : 0,
    refundStatus: raw.refund_status ? String(raw.refund_status).toLowerCase() : null,
    errorCode: raw.error_code ? String(raw.error_code).slice(0, 80) : '',
    errorDescription: raw.error_description ? String(raw.error_description).slice(0, 300) : '',
  };
}

function normalizeRazorpayOrder(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    gateway: 'razorpay',
    gatewayOrderId: String(raw.id || '').trim(),
    amount: Number.isInteger(raw.amount) ? raw.amount : Number(raw.amount),
    amountPaid: Number.isInteger(raw.amount_paid) ? raw.amount_paid : 0,
    amountDue: Number.isInteger(raw.amount_due) ? raw.amount_due : 0,
    currency: String(raw.currency || '').trim().toUpperCase(),
    receipt: String(raw.receipt || '').trim(),
    status: String(raw.status || '').trim().toLowerCase(), // created, attempted, paid
    attempts: Number.isInteger(raw.attempts) ? raw.attempts : 0,
  };
}

function normalizeRazorpayRefund(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    gateway: 'razorpay',
    refundId: String(raw.id || '').trim(),
    gatewayPaymentId: String(raw.payment_id || '').trim(),
    amount: Number.isInteger(raw.amount) ? raw.amount : Number(raw.amount),
    currency: String(raw.currency || '').trim().toUpperCase(),
    status: String(raw.status || '').trim().toLowerCase(), // pending, processed, failed
    receipt: raw.receipt ? String(raw.receipt).trim() : null,
  };
}

/**
 * Official Razorpay v1 REST Gateway Adapter (Test-Mode First).
 * Uses Node.js built-in crypto + fetch (zero external SDK dependency).
 * Strict TLS to fixed https://api.razorpay.com/v1 with bounded AbortSignal.timeout.
 */
class RazorpayGatewayAdapter extends PaymentGatewayAdapter {
  constructor({ paymentConfig, httpClient = null } = {}) {
    super('razorpay');
    if (!paymentConfig || !paymentConfig.razorpay) {
      throw new Error('RazorpayGatewayAdapter requires paymentConfig.');
    }
    this.paymentConfig = paymentConfig;
    this.apiBaseUrl = RAZORPAY_API_BASE_URL;
    this.httpClient = httpClient || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  }

  assertEnabledAndValid() {
    if (!this.paymentConfig.enabled) {
      throw new AppError(503, 'Payment gateway is currently disabled.', {
        code: 'PAYMENTS_DISABLED',
      });
    }
    if (!this.paymentConfig.valid) {
      throw new AppError(
        503,
        this.paymentConfig.validationError || 'Payment gateway configuration is invalid.',
        { code: 'PAYMENTS_MISCONFIGURED' }
      );
    }
  }

  getPublicCheckoutKey() {
    this.assertEnabledAndValid();
    return this.paymentConfig.razorpay.keyId;
  }

  async requestProvider(method, pathSegment, { body = undefined } = {}) {
    this.assertEnabledAndValid();

    if (!this.httpClient) {
      throw new AppError(503, 'HTTP client unavailable for payment provider requests.', {
        code: 'PAYMENT_PROVIDER_UNAVAILABLE',
      });
    }

    const fullUrl = `${this.apiBaseUrl}${pathSegment}`;
    const parsedUrl = new URL(fullUrl);
    if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname !== 'api.razorpay.com') {
      throw new AppError(500, 'Refusing payment provider call to unapproved destination.', {
        code: 'UNAPPROVED_PROVIDER_HOST',
      });
    }

    const { keyId, keySecret } = this.paymentConfig.razorpay;
    const authHeader = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;

    let response;
    try {
      response = await this.httpClient(fullUrl, {
        method,
        redirect: 'error',
        headers: {
          Authorization: authHeader,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.paymentConfig.timeoutMs),
      });
    } catch (err) {
      const isTimeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new AppError(
        504,
        isTimeout
          ? 'Payment provider request timed out; outcome is uncertain.'
          : 'Network error communicating with payment provider; outcome is uncertain.',
        {
          code: isTimeout ? 'PROVIDER_TIMEOUT' : 'PROVIDER_NETWORK_ERROR',
          details: { ambiguousOutcome: true },
        }
      );
    }

    const declaredLen =
      response && response.headers && typeof response.headers.get === 'function'
        ? Number(response.headers.get('content-length'))
        : NaN;
    if (Number.isFinite(declaredLen) && declaredLen > MAX_PROVIDER_RESPONSE_BYTES) {
      throw new AppError(502, 'Payment provider response exceeded maximum permitted size.', {
        code: 'PROVIDER_RESPONSE_TOO_LARGE',
        details: { ambiguousOutcome: true },
      });
    }

    let payload = null;
    try {
      if (typeof response.text === 'function') {
        const rawText = await response.text();
        if (Buffer.byteLength(rawText, 'utf8') > MAX_PROVIDER_RESPONSE_BYTES) {
          throw new AppError(502, 'Payment provider response exceeded maximum permitted size.', {
            code: 'PROVIDER_RESPONSE_TOO_LARGE',
            details: { ambiguousOutcome: true },
          });
        }
        payload = rawText ? JSON.parse(rawText) : null;
      } else {
        payload = await response.json();
      }
    } catch (parseErr) {
      if (parseErr instanceof AppError) throw parseErr;
      payload = null;
    }

    if (!response.ok) {
      const providerErr = (payload && payload.error) || {};
      const status = response.status;
      const isClientReject = status === 400 || status === 422;
      const safeDesc = redactSensitiveText(
        String(providerErr.description || `Payment provider returned HTTP ${status}.`)
      ).slice(0, 300);
      throw new AppError(
        isClientReject ? 400 : status === 404 ? 404 : 502,
        safeDesc,
        {
          code: isClientReject
            ? 'PROVIDER_VALIDATION_REJECTED'
            : status === 404
              ? 'PROVIDER_ENTITY_NOT_FOUND'
              : 'PROVIDER_REQUEST_FAILED',
          details: {
            providerHttpStatus: status,
            providerErrorCode: providerErr.code ? String(providerErr.code).slice(0, 80) : null,
            ambiguousOutcome: status >= 500,
          },
        }
      );
    }

    return payload;
  }

  async createGatewayOrder({ amount, currency = 'INR', receipt, notes = {} }) {
    this.assertEnabledAndValid();
    if (!Number.isInteger(amount) || amount < 100) {
      throw new AppError(400, 'Gateway order amount must be an integer >= 100 INR paise.', {
        code: 'INVALID_AMOUNT',
      });
    }
    if (String(currency).toUpperCase() !== 'INR') {
      throw new AppError(400, 'Only INR currency is supported for Razorpay orders.', {
        code: 'UNSUPPORTED_CURRENCY',
      });
    }

    const raw = await this.requestProvider('POST', '/orders', {
      body: {
        amount,
        currency: 'INR',
        receipt: String(receipt || '').slice(0, 40),
        notes,
      },
    });
    return normalizeRazorpayOrder(raw);
  }

  async getGatewayOrder(gatewayOrderId) {
    this.assertEnabledAndValid();
    const safeId = encodeURIComponent(String(gatewayOrderId || '').trim());
    const raw = await this.requestProvider('GET', `/orders/${safeId}`);
    return normalizeRazorpayOrder(raw);
  }

  async findGatewayOrdersByReceipt(receipt) {
    this.assertEnabledAndValid();
    const safeReceipt = encodeURIComponent(String(receipt || '').trim());
    const raw = await this.requestProvider('GET', `/orders?receipt=${safeReceipt}`);
    const items = raw && Array.isArray(raw.items) ? raw.items : [];
    return items.map(normalizeRazorpayOrder).filter(Boolean);
  }

  async getGatewayOrderPayments(gatewayOrderId) {
    this.assertEnabledAndValid();
    const safeId = encodeURIComponent(String(gatewayOrderId || '').trim());
    const raw = await this.requestProvider('GET', `/orders/${safeId}/payments`);
    const items = raw && Array.isArray(raw.items) ? raw.items : [];
    return items.map(normalizeRazorpayPayment).filter(Boolean);
  }

  async getPayment(gatewayPaymentId) {
    this.assertEnabledAndValid();
    const safeId = encodeURIComponent(String(gatewayPaymentId || '').trim());
    const raw = await this.requestProvider('GET', `/payments/${safeId}`);
    return normalizeRazorpayPayment(raw);
  }

  /**
   * Official Razorpay Standard Checkout signature verification:
   * HMAC-SHA256(storedGatewayOrderId + "|" + gatewayPaymentId, RAZORPAY_KEY_SECRET)
   * Uses constant-time comparison and rejects malformed/wrong-length signatures safely.
   */
  verifyCheckoutSignature({ gatewayOrderId, gatewayPaymentId, signature }) {
    this.assertEnabledAndValid();
    const cleanOrderId = typeof gatewayOrderId === 'string' ? gatewayOrderId.trim() : '';
    const cleanPaymentId = typeof gatewayPaymentId === 'string' ? gatewayPaymentId.trim() : '';
    if (!cleanOrderId || !cleanPaymentId || typeof signature !== 'string') {
      return false;
    }

    const expected = crypto
      .createHmac('sha256', this.paymentConfig.razorpay.keySecret)
      .update(`${cleanOrderId}|${cleanPaymentId}`)
      .digest('hex');

    return timingSafeHexEqual(expected, signature);
  }

  /**
   * Official Razorpay Webhook signature verification:
   * HMAC-SHA256(exactRawBodyBytes, RAZORPAY_WEBHOOK_SECRET)
   * Strictly requires raw Buffer bytes and separate webhook secret.
   */
  verifyWebhookSignature({ rawBodyBuffer, signature }) {
    this.assertEnabledAndValid();
    if (!Buffer.isBuffer(rawBodyBuffer) || rawBodyBuffer.length === 0 || typeof signature !== 'string') {
      return false;
    }

    const expected = crypto
      .createHmac('sha256', this.paymentConfig.razorpay.webhookSecret)
      .update(rawBodyBuffer)
      .digest('hex');

    return timingSafeHexEqual(expected, signature);
  }

  /**
   * Retrieves authoritative payment state for an order or payment ID from Razorpay.
   */
  async checkAuthoritativePaymentStatus({ gatewayOrderId = null, gatewayPaymentId = null }) {
    this.assertEnabledAndValid();
    if (gatewayPaymentId) {
      const payment = await this.getPayment(gatewayPaymentId);
      return {
        status: payment.status,
        captured: payment.captured,
        payment,
        payments: [payment],
      };
    }
    if (gatewayOrderId) {
      const [order, payments] = await Promise.all([
        this.getGatewayOrder(gatewayOrderId),
        this.getGatewayOrderPayments(gatewayOrderId),
      ]);
      const capturedPayments = payments.filter((p) => p.captured || p.status === 'captured');
      const capturedPayment = capturedPayments[0] || null;
      const authorizedPayment = payments.find((p) => p.status === 'authorized') || null;
      const inFlightPayment = payments.find((p) => p.status === 'created') || null;
      const failedPayments = payments.filter((p) => p.status === 'failed');

      let resolvedStatus = 'unpaid';
      if (capturedPayment || order.status === 'paid') {
        resolvedStatus = 'captured';
      } else if (authorizedPayment) {
        resolvedStatus = 'authorized';
      } else if (inFlightPayment) {
        resolvedStatus = 'created';
      } else if (payments.length > 0 && failedPayments.length === payments.length) {
        resolvedStatus = 'failed';
      }

      return {
        status: resolvedStatus,
        captured: Boolean(capturedPayment),
        capturedPayments,
        order,
        payment: capturedPayment || authorizedPayment || inFlightPayment || failedPayments[0] || null,
        payments,
      };
    }

    throw new AppError(400, 'gatewayOrderId or gatewayPaymentId is required for status lookup.', {
      code: 'VALIDATION_ERROR',
    });
  }

  async createRefund({ gatewayPaymentId, amount, receipt = null, notes = {} }) {
    this.assertEnabledAndValid();
    if (!gatewayPaymentId || typeof gatewayPaymentId !== 'string') {
      throw new AppError(400, 'gatewayPaymentId is required to initiate a refund.', {
        code: 'VALIDATION_ERROR',
      });
    }
    if (!Number.isInteger(amount) || amount < 100) {
      throw new AppError(400, 'Refund amount must be a valid integer >= 100 INR paise.', {
        code: 'INVALID_REFUND_AMOUNT',
      });
    }

    const safeId = encodeURIComponent(gatewayPaymentId.trim());
    const body = { amount, notes };
    if (receipt) body.receipt = String(receipt).slice(0, 40);

    const raw = await this.requestProvider('POST', `/payments/${safeId}/refund`, { body });
    return normalizeRazorpayRefund(raw);
  }

  async getRefund(refundId) {
    this.assertEnabledAndValid();
    const safeId = encodeURIComponent(String(refundId || '').trim());
    const raw = await this.requestProvider('GET', `/refunds/${safeId}`);
    return normalizeRazorpayRefund(raw);
  }
}

module.exports = {
  timingSafeHexEqual,
  normalizeRazorpayPayment,
  normalizeRazorpayOrder,
  normalizeRazorpayRefund,
  RazorpayGatewayAdapter,
};
