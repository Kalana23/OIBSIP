import { defaultAuthClient } from './authClient';

function buildQueryString(params = {}) {
  const sp = new URLSearchParams();
  for (const [key, rawVal] of Object.entries(params)) {
    if (rawVal === undefined || rawVal === null || rawVal === '' || rawVal === 'all') continue;
    if (typeof rawVal === 'boolean') {
      sp.set(key, rawVal ? 'true' : 'false');
    } else {
      sp.set(key, String(rawVal).trim());
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Protected Admin Catalog & Inventory API client.
 * Delegates all 10 Step 19 admin endpoints through authClient.authorizedFetch
 * (memory-only access tokens, single-flight refresh, X-CSRF-Protection: 1 on mutations,
 * and browser-native Origin header — never forging Origin or using web storage).
 */
export function createAdminCatalogClient(authClient = defaultAuthClient) {
  const authorizedFetch =
    authClient.authorizedFetch || authClient.authorizedRequest;

  async function callAdmin(path, { method = 'GET', body = undefined, signal = undefined } = {}) {
    const isMutation = method !== 'GET';
    const payload = await authorizedFetch(path, {
      method,
      body,
      includeCredentials: false,
      includeCsrf: isMutation,
      signal,
    });
    return payload && payload.data !== undefined ? payload.data : payload;
  }

  // --- Pizza Catalog Management (4 endpoints) ---
  function listPizzas(params = {}, { signal } = {}) {
    const qs = buildQueryString(params);
    return callAdmin(`/api/admin/pizzas${qs}`, { method: 'GET', signal });
  }

  function createPizza(body, { signal } = {}) {
    return callAdmin('/api/admin/pizzas', { method: 'POST', body, signal });
  }

  function updatePizza(id, body, { signal } = {}) {
    const safeId = encodeURIComponent(String(id || '').trim());
    return callAdmin(`/api/admin/pizzas/${safeId}`, { method: 'PATCH', body, signal });
  }

  function deactivatePizza(id, { signal } = {}) {
    const safeId = encodeURIComponent(String(id || '').trim());
    return callAdmin(`/api/admin/pizzas/${safeId}`, { method: 'DELETE', signal });
  }

  // --- Ingredient Management (3 endpoints) ---
  function listIngredients(params = {}, { signal } = {}) {
    const qs = buildQueryString(params);
    return callAdmin(`/api/admin/ingredients${qs}`, { method: 'GET', signal });
  }

  function createIngredient(body, { signal } = {}) {
    return callAdmin('/api/admin/ingredients', { method: 'POST', body, signal });
  }

  function updateIngredient(id, body, { signal } = {}) {
    const safeId = encodeURIComponent(String(id || '').trim());
    return callAdmin(`/api/admin/ingredients/${safeId}`, { method: 'PATCH', body, signal });
  }

  // --- Atomic Inventory Operations & Immutable Ledger (3 endpoints) ---
  function restockIngredient(id, { quantity, reason, idempotencyKey }, { signal } = {}) {
    const safeId = encodeURIComponent(String(id || '').trim());
    return callAdmin(`/api/admin/inventory/${safeId}/restock`, {
      method: 'POST',
      body: { quantity, reason, idempotencyKey },
      signal,
    });
  }

  function adjustIngredient(id, { direction, quantity, reason, idempotencyKey }, { signal } = {}) {
    const safeId = encodeURIComponent(String(id || '').trim());
    return callAdmin(`/api/admin/inventory/${safeId}/adjust`, {
      method: 'POST',
      body: { direction, quantity, reason, idempotencyKey },
      signal,
    });
  }

  function listStockMovements(params = {}, { signal } = {}) {
    const qs = buildQueryString(params);
    return callAdmin(`/api/admin/stock-movements${qs}`, { method: 'GET', signal });
  }

  return {
    listPizzas,
    createPizza,
    updatePizza,
    deactivatePizza,
    listIngredients,
    createIngredient,
    updateIngredient,
    restockIngredient,
    adjustIngredient,
    listStockMovements,
  };
}

export const defaultAdminCatalogClient = createAdminCatalogClient(defaultAuthClient);
