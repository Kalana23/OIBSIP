const DEFAULT_API_BASE_URL =
  (typeof import.meta !== 'undefined' &&
    import.meta.env &&
    import.meta.env.VITE_API_BASE_URL) ||
  'http://localhost:5000';

const CSRF_HEADER_NAME = 'X-CSRF-Protection';
const CSRF_HEADER_VALUE = '1';
const REFRESH_LOCK_NAME = 'pizza-rush-auth-refresh';
const BROADCAST_CHANNEL_NAME = 'pizza-rush-auth-sync';
const FRESH_CROSS_TAB_WINDOW_MS = 4000;

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'UNKNOWN_ERROR', details = null, payload = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.payload = payload;
    this.isNetworkError = status === 0;
    this.isAuthDisabled = status === 503 && code === 'AUTH_DISABLED';
    this.isRateLimited = status === 429 || code === 'RATE_LIMITED';
    this.isUnauthorized = status === 401;
    this.isForbidden = status === 403;
  }
}

function createTabId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeBaseUrl(url) {
  return String(url || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
}

/**
 * Create an isolated, memory-only authentication API client with:
 * - Zero localStorage/sessionStorage token persistence
 * - credentials: 'include' + X-CSRF-Protection: '1' for cookie endpoints
 * - In-tab single-flight refresh deduplication
 * - Cross-tab Web Locks (navigator.locks) + in-memory BroadcastChannel sync
 * - Monotonic auth epoch guards to prevent stale refresh/logout resurrection
 */
export function createAuthClient(options = {}) {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchImpl =
    options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  const locksImpl =
    options.locks !== undefined
      ? options.locks
      : typeof navigator !== 'undefined' && navigator.locks
        ? navigator.locks
        : null;
  const BroadcastChannelCtor =
    options.BroadcastChannel !== undefined
      ? options.BroadcastChannel
      : typeof BroadcastChannel !== 'undefined'
        ? BroadcastChannel
        : null;

  const tabId = createTabId();
  const listeners = new Set();

  // Strictly memory-only state (NEVER persisted to localStorage or sessionStorage).
  let accessToken = null;
  let currentUser = null;
  let authEpoch = 0;
  let lastRefreshCompletedAt = 0;
  let inflightRefreshPromise = null;
  let channel = null;

  function emit(event) {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  function postChannelMessage(payload) {
    if (!channel) return;
    try {
      channel.postMessage({ ...payload, senderTabId: tabId });
    } catch {
      // Ignore closed channel errors
    }
  }

  if (typeof BroadcastChannelCtor === 'function') {
    try {
      channel = new BroadcastChannelCtor(BROADCAST_CHANNEL_NAME);
      channel.onmessage = (event) => {
        const msg = event && event.data ? event.data : null;
        if (!msg || msg.senderTabId === tabId) {
          return;
        }

        if (msg.type === 'SESSION_REFRESHED' && typeof msg.accessToken === 'string') {
          authEpoch += 1;
          accessToken = msg.accessToken;
          if (msg.user) {
            currentUser = msg.user;
          }
          lastRefreshCompletedAt = typeof msg.at === 'number' ? msg.at : Date.now();
          emit({
            type: 'SESSION_SYNCED',
            user: currentUser,
            hasAccessToken: Boolean(accessToken),
          });
        } else if (msg.type === 'SESSION_CLEARED') {
          authEpoch += 1;
          accessToken = null;
          currentUser = null;
          lastRefreshCompletedAt = 0;
          emit({
            type: 'SESSION_CLEARED',
            reason: msg.reason || 'signed_out',
          });
        }
      };
    } catch {
      channel = null;
    }
  }

  async function requestJson(
    path,
    {
      method = 'GET',
      body = undefined,
      includeCredentials = false,
      includeCsrf = false,
      bearerToken = null,
      headers: extraHeaders = undefined,
      signal = undefined,
    } = {}
  ) {
    if (!fetchImpl) {
      throw new ApiError('Fetch API is unavailable in this environment.', {
        status: 0,
        code: 'NETWORK_ERROR',
      });
    }

    const headers = {};
    if (extraHeaders && typeof extraHeaders === 'object') {
      for (const [key, val] of Object.entries(extraHeaders)) {
        if (val !== undefined && val !== null && val !== '') {
          const lower = key.toLowerCase();
          if (lower !== 'authorization' && lower !== 'x-csrf-protection') {
            headers[key] = String(val);
          }
        }
      }
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (includeCsrf) {
      headers[CSRF_HEADER_NAME] = CSRF_HEADER_VALUE;
    }
    if (bearerToken) {
      headers.Authorization = `Bearer ${bearerToken}`;
    }

    let response;
    try {
      const fetchOpts = {
        method,
        headers,
        credentials: includeCredentials ? 'include' : 'same-origin',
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
        'Unable to reach the PIZZA RUSH server. Please check your connection and try again.',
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
      const code = (payload && payload.code) || (response.status === 429 ? 'RATE_LIMITED' : 'REQUEST_FAILED');
      const fallbackMsg =
        response.status === 503 && code === 'AUTH_DISABLED'
          ? 'Authentication is currently disabled on the server.'
          : response.status === 429
            ? 'Too many requests. Please wait a moment and try again.'
            : response.status === 403
              ? 'You do not have permission to perform this action.'
              : response.status === 401
                ? 'Your session is invalid or has expired. Please sign in again.'
                : 'Something went wrong. Please try again.';

      throw new ApiError((payload && payload.message) || fallbackMsg, {
        status: response.status,
        code,
        details: (payload && (payload.errors || payload.details)) || null,
        payload,
      });
    }

    return payload;
  }

  function clearMemorySession({ broadcast = false, reason = 'signed_out' } = {}) {
    authEpoch += 1;
    accessToken = null;
    currentUser = null;
    lastRefreshCompletedAt = 0;
    if (broadcast) {
      postChannelMessage({ type: 'SESSION_CLEARED', reason });
    }
    emit({ type: 'SESSION_CLEARED', reason });
  }

  async function executeSingleFlightRefresh() {
    const startEpoch = authEpoch;
    const requestedAt = Date.now();
    const hadActiveSession = Boolean(accessToken || currentUser);

    const performLockedRefresh = async () => {
      // If another tab just completed a refresh while we waited on the cross-tab lock,
      // reuse the synced in-memory access token instead of re-sending the rotated cookie.
      if (
        accessToken &&
        lastRefreshCompletedAt >= requestedAt - FRESH_CROSS_TAB_WINDOW_MS &&
        lastRefreshCompletedAt > 0
      ) {
        return {
          accessToken,
          user: currentUser,
          reusedCrossTab: true,
        };
      }

      // If logout occurred while waiting for the lock, do not resurrect the session.
      if (authEpoch !== startEpoch && !accessToken) {
        throw new ApiError('Session was cleared during refresh.', {
          status: 401,
          code: 'SESSION_CLEARED',
        });
      }

      const payload = await requestJson('/api/auth/refresh', {
        method: 'POST',
        includeCredentials: true,
        includeCsrf: true,
      });

      const nextToken = payload && payload.data ? payload.data.accessToken : null;
      const nextUser = payload && payload.data ? payload.data.user : null;

      if (!nextToken) {
        throw new ApiError('Server did not return a valid access token.', {
          status: 500,
          code: 'INVALID_REFRESH_RESPONSE',
        });
      }

      // Guard against logout racing with an in-flight refresh response.
      if (authEpoch !== startEpoch) {
        throw new ApiError('Session was cleared before refresh completed.', {
          status: 401,
          code: 'SESSION_CLEARED',
        });
      }

      accessToken = nextToken;
      currentUser = nextUser;
      lastRefreshCompletedAt = Date.now();

      postChannelMessage({
        type: 'SESSION_REFRESHED',
        accessToken: nextToken,
        user: nextUser,
        at: lastRefreshCompletedAt,
      });

      emit({
        type: 'SESSION_SYNCED',
        user: nextUser,
        hasAccessToken: true,
      });

      return {
        accessToken: nextToken,
        user: nextUser,
        reusedCrossTab: false,
      };
    };

    try {
      if (locksImpl && typeof locksImpl.request === 'function') {
        return await locksImpl.request(REFRESH_LOCK_NAME, performLockedRefresh);
      }
      return await performLockedRefresh();
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        if (hadActiveSession) {
          clearMemorySession({ broadcast: true, reason: 'session_expired' });
        } else {
          accessToken = null;
          currentUser = null;
          lastRefreshCompletedAt = 0;
        }
      }
      throw error;
    }
  }

  function refresh() {
    if (!inflightRefreshPromise) {
      inflightRefreshPromise = executeSingleFlightRefresh().finally(() => {
        inflightRefreshPromise = null;
      });
    }
    return inflightRefreshPromise;
  }

  /**
   * Perform an authenticated request with automatic one-time single-flight refresh on HTTP 401.
   * Never loops on refresh failure.
   */
  async function authorizedRequest(path, requestOptions = {}) {
    const attempt = async (tokenToUse) =>
      requestJson(path, {
        ...requestOptions,
        bearerToken: tokenToUse,
      });

    if (!accessToken) {
      await refresh();
    }

    try {
      return await attempt(accessToken);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        await refresh();
        return attempt(accessToken);
      }
      throw error;
    }
  }

  async function register({ fullName, email, password }) {
    return requestJson('/api/auth/register', {
      method: 'POST',
      body: { fullName, email, password },
    });
  }

  async function verifyEmail({ token, password }) {
    return requestJson('/api/auth/verify-email', {
      method: 'POST',
      body: { token, password },
    });
  }

  async function resendVerification({ email, password }) {
    return requestJson('/api/auth/resend-verification', {
      method: 'POST',
      body: { email, password },
    });
  }

  async function forgotPassword({ email }) {
    return requestJson('/api/auth/forgot-password', {
      method: 'POST',
      body: { email },
    });
  }

  async function resetPassword({ token, newPassword }) {
    const payload = await requestJson('/api/auth/reset-password', {
      method: 'POST',
      body: { token, newPassword },
    });
    clearMemorySession({ broadcast: true, reason: 'password_reset' });
    return payload;
  }

  async function login({ email, password }) {
    const startEpoch = authEpoch;
    const payload = await requestJson('/api/auth/login', {
      method: 'POST',
      body: { email, password },
      includeCredentials: true,
      includeCsrf: true,
    });

    const nextToken = payload && payload.data ? payload.data.accessToken : null;
    const nextUser = payload && payload.data ? payload.data.user : null;

    if (!nextToken || !nextUser) {
      throw new ApiError('Unexpected authentication response from server.', {
        status: 500,
        code: 'INVALID_LOGIN_RESPONSE',
      });
    }

    if (authEpoch !== startEpoch) {
      // Defensive epoch update on concurrent session state transitions
      authEpoch += 1;
    }

    accessToken = nextToken;
    currentUser = nextUser;
    lastRefreshCompletedAt = Date.now();

    postChannelMessage({
      type: 'SESSION_REFRESHED',
      accessToken: nextToken,
      user: nextUser,
      at: lastRefreshCompletedAt,
    });

    emit({
      type: 'SESSION_SYNCED',
      user: nextUser,
      hasAccessToken: true,
    });

    return {
      user: nextUser,
      expiresIn: payload.data.expiresIn,
      message: payload.message,
    };
  }

  async function getMe() {
    const payload = await authorizedRequest('/api/auth/me', {
      method: 'GET',
      includeCredentials: false,
      includeCsrf: false,
    });
    const serverUser = payload && payload.data ? payload.data.user : null;
    if (serverUser) {
      currentUser = serverUser;
    }
    return serverUser;
  }

  async function logout() {
    const tokenSnapshot = accessToken;
    // Increment epoch and clear memory state immediately so concurrent refreshes cannot resurrect it.
    clearMemorySession({ broadcast: true, reason: 'logout' });
    try {
      return await requestJson('/api/auth/logout', {
        method: 'POST',
        includeCredentials: true,
        includeCsrf: true,
        bearerToken: tokenSnapshot,
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        return { success: true, message: 'Signed out.' };
      }
      throw error;
    }
  }

  async function logoutAll() {
    try {
      const payload = await authorizedRequest('/api/auth/logout-all', {
        method: 'POST',
        includeCredentials: true,
        includeCsrf: true,
      });
      clearMemorySession({ broadcast: true, reason: 'logout_all' });
      return payload;
    } catch (error) {
      clearMemorySession({ broadcast: true, reason: 'logout_all' });
      throw error;
    }
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function destroy() {
    listeners.clear();
    if (channel && typeof channel.close === 'function') {
      try {
        channel.close();
      } catch {
        // Ignore close errors
      }
    }
    channel = null;
  }

  return {
    baseUrl,
    register,
    verifyEmail,
    resendVerification,
    forgotPassword,
    resetPassword,
    login,
    refresh,
    getMe,
    logout,
    logoutAll,
    authorizedRequest,
    authorizedFetch: authorizedRequest,
    clearMemorySession,
    subscribe,
    destroy,
    getAccessTokenForDiagnostics: () => Boolean(accessToken),
    getCurrentUser: () => currentUser,
  };
}

export const defaultAuthClient = createAuthClient();
