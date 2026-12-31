import { ApiError } from './authClient';

const DEFAULT_API_BASE_URL =
  (typeof import.meta !== 'undefined' &&
    import.meta.env &&
    import.meta.env.VITE_API_BASE_URL) ||
  'http://localhost:5000';

function normalizeBaseUrl(url) {
  return String(url || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
}

function buildQueryString(params = {}) {
  const sp = new URLSearchParams();
  for (const [key, rawVal] of Object.entries(params)) {
    if (rawVal === undefined || rawVal === null || rawVal === '') continue;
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
 * Public Catalog & Custom Pizza Builder API client.
 * Integrates the 5 verified Step 17–18 public endpoints with:
 * - AbortController cancellation
 * - In-flight request deduplication for shared metadata/ingredients reads
 * - Sanitized ApiError responses (including 409 OUT_OF_STOCK & 429 RATE_LIMITED)
 * - Zero silent fallback to preview fixtures on error
 */
export function createCatalogClient(options = {}) {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchImpl =
    options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);

  const inflightGets = new Map();

  async function requestJson(path, { method = 'GET', body = undefined, signal = undefined } = {}) {
    if (!fetchImpl) {
      throw new ApiError('Fetch API is unavailable in this environment.', {
        status: 0,
        code: 'NETWORK_ERROR',
      });
    }

    const headers = { Accept: 'application/json' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let response;
    try {
      const fetchOpts = {
        method,
        headers,
        credentials: 'same-origin',
        body: body !== undefined ? JSON.stringify(body) : undefined,
      };
      if (signal) {
        fetchOpts.signal = signal;
      }
      response = await fetchImpl(`${baseUrl}${path}`, fetchOpts);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw err;
      }
      throw new ApiError(
        'Unable to reach the PIZZA RUSH menu server. Please check your connection and retry.',
        {
          status: 0,
          code: 'NETWORK_ERROR',
        }
      );
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const code =
        (payload && payload.code) || (response.status === 429 ? 'RATE_LIMITED' : 'REQUEST_FAILED');
      const fallbackMsg =
        response.status === 429
          ? 'Too many requests right now. Please pause a moment and try again.'
          : response.status === 404
            ? 'The requested menu item is no longer available.'
            : response.status === 409
              ? 'One or more selected ingredients are currently out of stock.'
              : 'Unable to load menu data right now. Please try again.';

      throw new ApiError((payload && payload.message) || fallbackMsg, {
        status: response.status,
        code,
        details: (payload && (payload.errors || payload.details)) || null,
      });
    }

    return payload && payload.data !== undefined ? payload.data : payload;
  }

  function deduplicatedGet(path, { signal } = {}) {
    if (signal) {
      return requestJson(path, { method: 'GET', signal });
    }
    if (!inflightGets.has(path)) {
      const p = requestJson(path, { method: 'GET' }).finally(() => {
        inflightGets.delete(path);
      });
      inflightGets.set(path, p);
    }
    return inflightGets.get(path);
  }

  async function listPizzas(params = {}, { signal } = {}) {
    const cleanParams = {};
    if (params.category && params.category !== 'all') cleanParams.category = params.category;
    if (typeof params.search === 'string' && params.search.trim()) {
      cleanParams.search = params.search.trim().slice(0, 80);
    }
    if (typeof params.featured === 'boolean') cleanParams.featured = params.featured;
    if (params.heatLevel && params.heatLevel !== 'all') cleanParams.heatLevel = params.heatLevel;
    if (params.sort) cleanParams.sort = params.sort;
    if (typeof params.includeUnavailable === 'boolean') {
      cleanParams.includeUnavailable = params.includeUnavailable;
    }
    if (params.page) cleanParams.page = params.page;
    if (params.limit) cleanParams.limit = params.limit;

    const qs = buildQueryString(cleanParams);
    return requestJson(`/api/pizzas${qs}`, { method: 'GET', signal });
  }

  async function getPizzaById(id, { signal } = {}) {
    const safeId = encodeURIComponent(String(id || '').trim());
    return requestJson(`/api/pizzas/${safeId}`, { method: 'GET', signal });
  }

  async function listIngredients({ signal } = {}) {
    return deduplicatedGet('/api/ingredients', { signal });
  }

  async function getCatalogMeta({ signal } = {}) {
    return deduplicatedGet('/api/catalog/meta', { signal });
  }

  async function quoteCustomPizza(
    { sizeId, baseId, sauceId, cheeseId, vegetableIds = [], meatIds = [], quantity = 1 },
    { signal } = {}
  ) {
    return requestJson('/api/builder/quote', {
      method: 'POST',
      body: {
        sizeId,
        baseId,
        sauceId,
        cheeseId,
        vegetableIds,
        meatIds,
        quantity,
      },
      signal,
    });
  }

  return {
    baseUrl,
    listPizzas,
    getPizzaById,
    listIngredients,
    getCatalogMeta,
    quoteCustomPizza,
  };
}

export const defaultCatalogClient = createCatalogClient();
