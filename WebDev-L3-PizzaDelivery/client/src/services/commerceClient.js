import { defaultAuthClient } from './authClient';

function buildQueryString(params = {}) {
  const sp = new URLSearchParams();
  for (const [key, rawVal] of Object.entries(params)) {
    if (rawVal === undefined || rawVal === null || rawVal === '') continue;
    sp.set(key, String(rawVal).trim());
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Customer Commerce API Client (Phase 05 — Step 26).
 * Integrates all 7 Step 25 customer commerce endpoints via authClient.authorizedFetch:
 * - Strictly memory-only Bearer JWT (zero localStorage/sessionStorage token persistence).
 * - X-CSRF-Protection: 1 on every mutation; browser supplies Origin naturally.
 * - Preserves Idempotency-Key across checkout requests and AbortSignal on reads.
 * - Never fabricates responses or retries ambiguous non-idempotent financial mutations.
 */
export function createCommerceClient(authClient = defaultAuthClient) {
  const authorizedFetch =
    authClient.authorizedFetch || authClient.authorizedRequest;

  async function callCommerce(
    path,
    { method = 'GET', body = undefined, headers = undefined, signal = undefined } = {}
  ) {
    const isMutation = method !== 'GET';
    return authorizedFetch(path, {
      method,
      body,
      headers,
      includeCredentials: false,
      includeCsrf: isMutation,
      signal,
    });
  }

  /**
   * 1. POST /api/orders/checkout
   */
  function checkoutOrder(
    {
      items,
      deliveryAddress,
      deliveryNotes = '',
      expectedTotalAmount = undefined,
      idempotencyKey,
    },
    { signal } = {}
  ) {
    const body = {
      items,
      deliveryAddress,
      deliveryNotes,
      idempotencyKey,
    };
    if (typeof expectedTotalAmount === 'number' && Number.isInteger(expectedTotalAmount)) {
      body.expectedTotalAmount = expectedTotalAmount;
    }

    return callCommerce('/api/orders/checkout', {
      method: 'POST',
      body,
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      signal,
    });
  }

  /**
   * 2. POST /api/payments/verify
   */
  function verifyPayment(
    { orderId, gatewayOrderId, gatewayPaymentId, gatewaySignature },
    { signal } = {}
  ) {
    return callCommerce('/api/payments/verify', {
      method: 'POST',
      body: {
        orderId,
        gatewayOrderId,
        gatewayPaymentId,
        gatewaySignature,
      },
      signal,
    });
  }

  /**
   * 3. POST /api/payments/fail
   */
  function reportPaymentFailure(
    { orderId, gatewayOrderId, reason = '' },
    { signal } = {}
  ) {
    const body = {
      orderId,
      gatewayOrderId,
    };
    if (typeof reason === 'string' && reason.trim()) {
      body.reason = reason.trim().slice(0, 200);
    }
    return callCommerce('/api/payments/fail', {
      method: 'POST',
      body,
      signal,
    });
  }

  /**
   * 4. GET /api/orders?scope=active|history|all&page=1&limit=10
   */
  function listOrders({ scope = 'all', page = 1, limit = 10 } = {}, { signal } = {}) {
    const qs = buildQueryString({ scope, page, limit });
    return callCommerce(`/api/orders${qs}`, { method: 'GET', signal });
  }

  /**
   * 5. GET /api/orders/:id
   */
  function getOrderDetails(orderId, { signal } = {}) {
    const safeId = encodeURIComponent(String(orderId || '').trim());
    return callCommerce(`/api/orders/${safeId}`, { method: 'GET', signal });
  }

  /**
   * 6. GET /api/orders/track/:orderNumber
   */
  function trackOrder(orderNumber, { signal } = {}) {
    const safeNum = encodeURIComponent(String(orderNumber || '').trim().toUpperCase());
    return callCommerce(`/api/orders/track/${safeNum}`, { method: 'GET', signal });
  }

  /**
   * 7. POST /api/orders/:id/cancel
   */
  function cancelOrder(orderId, { reason = 'customer_cancelled' } = {}, { signal } = {}) {
    const safeId = encodeURIComponent(String(orderId || '').trim());
    const body = {};
    if (typeof reason === 'string' && reason.trim()) {
      body.reason = reason.trim().slice(0, 200);
    }
    return callCommerce(`/api/orders/${safeId}/cancel`, {
      method: 'POST',
      body,
      signal,
    });
  }

  return {
    checkoutOrder,
    verifyPayment,
    reportPaymentFailure,
    listOrders,
    getOrderDetails,
    trackOrder,
    cancelOrder,
  };
}

export const defaultCommerceClient = createCommerceClient(defaultAuthClient);
