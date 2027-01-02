import { defaultAuthClient } from './authClient';

function buildQueryString(params = {}) {
  const sp = new URLSearchParams();
  for (const [key, rawVal] of Object.entries(params)) {
    if (rawVal === undefined || rawVal === null || rawVal === '' || rawVal === 'all') {
      continue;
    }
    if (typeof rawVal === 'boolean') {
      sp.set(key, rawVal ? 'true' : 'false');
    } else {
      const trimmed = String(rawVal).trim();
      if (trimmed) {
        sp.set(key, trimmed);
      }
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

function clampInt(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

/**
 * Protected Admin Commerce Operations API Client (Phase 05 — Step 27).
 * Integrates all 8 Step 25 admin commerce endpoints via authClient.authorizedFetch:
 * - Strictly memory-only Bearer JWT (zero localStorage/sessionStorage token storage).
 * - X-CSRF-Protection: 1 on every state-changing request; browser supplies Origin naturally.
 * - Preserves Idempotency-Key header + body on controlled refunds without auto-retrying.
 * - Supports AbortSignal cancellation on read endpoints.
 */
export function createAdminCommerceClient(authClient = defaultAuthClient) {
  const authorizedFetch =
    authClient.authorizedFetch || authClient.authorizedRequest;

  async function callAdminCommerce(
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
   * 1. GET /api/admin/commerce/overview
   */
  function getCommerceOverview({ signal } = {}) {
    return callAdminCommerce('/api/admin/commerce/overview', {
      method: 'GET',
      signal,
    });
  }

  /**
   * 2. GET /api/admin/orders
   */
  function listOrders(
    {
      paymentStatus = '',
      fulfillmentStatus = '',
      search = '',
      startDate = '',
      endDate = '',
      page = 1,
      limit = 15,
    } = {},
    { signal } = {}
  ) {
    const qs = buildQueryString({
      paymentStatus,
      fulfillmentStatus,
      search,
      startDate,
      endDate,
      page: clampInt(page, 1, 1, 1000),
      limit: clampInt(limit, 15, 1, 50),
    });
    return callAdminCommerce(`/api/admin/orders${qs}`, {
      method: 'GET',
      signal,
    });
  }

  /**
   * 3. GET /api/admin/orders/:id
   */
  function getOrderDetail(orderId, { signal } = {}) {
    const safeId = encodeURIComponent(String(orderId || '').trim());
    return callAdminCommerce(`/api/admin/orders/${safeId}`, {
      method: 'GET',
      signal,
    });
  }

  /**
   * 4. PATCH /api/admin/orders/:id/status
   */
  function updateOrderStatus(
    orderId,
    { fulfillmentStatus, note = '' } = {},
    { signal } = {}
  ) {
    const safeId = encodeURIComponent(String(orderId || '').trim());
    const body = {
      fulfillmentStatus: String(fulfillmentStatus || '').trim(),
    };
    if (typeof note === 'string' && note.trim()) {
      body.note = note.trim().slice(0, 300);
    }
    return callAdminCommerce(`/api/admin/orders/${safeId}/status`, {
      method: 'PATCH',
      body,
      signal,
    });
  }

  /**
   * 5. GET /api/admin/payments
   */
  function listPayments(
    {
      verificationStatus = '',
      reconciliationStatus = '',
      gateway = '',
      page = 1,
      limit = 15,
    } = {},
    { signal } = {}
  ) {
    const qs = buildQueryString({
      verificationStatus,
      reconciliationStatus,
      gateway,
      page: clampInt(page, 1, 1, 1000),
      limit: clampInt(limit, 15, 1, 50),
    });
    return callAdminCommerce(`/api/admin/payments${qs}`, {
      method: 'GET',
      signal,
    });
  }

  /**
   * 6. POST /api/admin/payments/:id/refund
   * Never auto-retries. Sends matching Idempotency-Key header and body field.
   */
  function refundPayment(
    paymentId,
    { reason, idempotencyKey } = {},
    { signal } = {}
  ) {
    const safeId = encodeURIComponent(String(paymentId || '').trim());
    const trimmedReason = String(reason || '').trim().slice(0, 200);
    const trimmedKey = String(idempotencyKey || '').trim();
    const body = {
      reason: trimmedReason,
    };
    if (trimmedKey) {
      body.idempotencyKey = trimmedKey;
    }

    return callAdminCommerce(`/api/admin/payments/${safeId}/refund`, {
      method: 'POST',
      body,
      headers: trimmedKey ? { 'Idempotency-Key': trimmedKey } : undefined,
      signal,
    });
  }

  /**
   * 7. GET /api/admin/reservations
   */
  function listReservations(
    { status = '', expiredOnly = false, page = 1, limit = 15 } = {},
    { signal } = {}
  ) {
    const qs = buildQueryString({
      status: expiredOnly ? '' : status,
      expiredOnly: expiredOnly ? 'true' : undefined,
      page: clampInt(page, 1, 1, 1000),
      limit: clampInt(limit, 15, 1, 50),
    });
    return callAdminCommerce(`/api/admin/reservations${qs}`, {
      method: 'GET',
      signal,
    });
  }

  /**
   * 8. POST /api/admin/reservations/sweep-expired
   */
  function sweepExpiredReservations({ batchSize = 25 } = {}, { signal } = {}) {
    return callAdminCommerce('/api/admin/reservations/sweep-expired', {
      method: 'POST',
      body: {
        batchSize: clampInt(batchSize, 25, 1, 50),
      },
      signal,
    });
  }

  return {
    getCommerceOverview,
    listOrders,
    getOrderDetail,
    updateOrderStatus,
    listPayments,
    refundPayment,
    listReservations,
    sweepExpiredReservations,
  };
}

export const defaultAdminCommerceClient = createAdminCommerceClient(defaultAuthClient);
