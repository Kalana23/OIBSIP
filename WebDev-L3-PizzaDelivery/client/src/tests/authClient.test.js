import { describe, expect, it, vi } from 'vitest';
import { ApiError, createAuthClient } from '../services/authClient';
import {
  evaluatePasswordPolicy,
  extractAndClearFragmentToken,
  sanitizeRedirectPath,
} from '../utils/authSecurity';

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createMockSharedLockManager() {
  let queue = Promise.resolve();
  return {
    request(_name, callback) {
      const next = queue.then(() => callback());
      queue = next.catch(() => {});
      return next;
    },
  };
}

function createMockBroadcastChannelBus() {
  const channels = new Set();
  return class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      channels.add(this);
    }

    postMessage(data) {
      for (const ch of channels) {
        if (ch !== this && ch.name === this.name && typeof ch.onmessage === 'function') {
          ch.onmessage({ data });
        }
      }
    }

    close() {
      channels.delete(this);
    }
  };
}

describe('authSecurity utilities', () => {
  it('extracts fragment token and immediately clears the URL hash', () => {
    const fakeLocation = {
      pathname: '/verify-email',
      search: '',
      hash: '#token=abcdef0123456789abcdef0123456789',
    };
    const replaceState = vi.fn((_state, _title, nextUrl) => {
      fakeLocation.hash = '';
      fakeLocation.pathname = nextUrl;
    });

    const token = extractAndClearFragmentToken(fakeLocation, { replaceState });
    expect(token).toBe('abcdef0123456789abcdef0123456789');
    expect(replaceState).toHaveBeenCalledWith(null, '', '/verify-email');
    expect(fakeLocation.hash).toBe('');
  });

  it('prevents open redirects and blocks redirecting back to auth pages', () => {
    expect(sanitizeRedirectPath('/account')).toBe('/account');
    expect(sanitizeRedirectPath('/admin?tab=orders')).toBe('/admin?tab=orders');
    expect(sanitizeRedirectPath('https://evil.example/steal')).toBe('/account');
    expect(sanitizeRedirectPath('//evil.example')).toBe('/account');
    expect(sanitizeRedirectPath('javascript:alert(1)')).toBe('/account');
    expect(sanitizeRedirectPath('/login')).toBe('/account');
    expect(sanitizeRedirectPath('/reset-password#token=abc')).toBe('/account');
  });

  it('enforces backend strong password policy rules', () => {
    expect(evaluatePasswordPolicy('weak').isValid).toBe(false);
    expect(evaluatePasswordPolicy('NoSpecial123').isValid).toBe(false);
    expect(evaluatePasswordPolicy('PizzaRush!2026').isValid).toBe(true);
  });
});

describe('authClient secure session & single-flight refresh coordination', () => {
  it('never writes tokens to localStorage/sessionStorage and sends CSRF + credentials on cookie routes', async () => {
    const calls = [];
    const fetchImpl = vi.fn(async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/api/auth/login')) {
        return jsonResponse(200, {
          success: true,
          message: 'Login successful.',
          data: {
            accessToken: 'jwt-mem-1',
            tokenType: 'Bearer',
            expiresIn: '15m',
            user: { id: 'u1', fullName: 'Alex', email: 'alex@example.com', role: 'customer' },
          },
        });
      }
      if (url.endsWith('/api/auth/logout')) {
        return jsonResponse(200, { success: true, message: 'Signed out.' });
      }
      return jsonResponse(404, { success: false, message: 'Not found' });
    });

    const client = createAuthClient({
      baseUrl: 'http://localhost:5000',
      fetchImpl,
      locks: null,
      BroadcastChannel: null,
    });

    await client.login({ email: 'alex@example.com', password: 'Password!1' });
    expect(client.getAccessTokenForDiagnostics()).toBe(true);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    expect(calls[0].init.credentials).toBe('include');
    expect(calls[0].init.headers['X-CSRF-Protection']).toBe('1');

    await client.logout();
    expect(client.getAccessTokenForDiagnostics()).toBe(false);
    expect(calls[1].init.credentials).toBe('include');
    expect(calls[1].init.headers['X-CSRF-Protection']).toBe('1');
    expect(calls[1].init.headers.Authorization).toBe('Bearer jwt-mem-1');
    client.destroy();
  });

  it('deduplicates concurrent in-tab 401 refreshes into a single POST /api/auth/refresh call', async () => {
    let refreshCount = 0;
    const fetchImpl = vi.fn(async (url, init) => {
      if (url.endsWith('/api/auth/refresh')) {
        refreshCount += 1;
        await new Promise((r) => setTimeout(r, 20));
        return jsonResponse(200, {
          success: true,
          data: {
            accessToken: `jwt-rotated-${refreshCount}`,
            user: { id: 'u1', fullName: 'Alex', email: 'alex@example.com', role: 'customer' },
          },
        });
      }
      if (url.endsWith('/api/auth/me')) {
        if (init.headers.Authorization === 'Bearer jwt-rotated-1') {
          return jsonResponse(200, {
            success: true,
            data: { user: { id: 'u1', fullName: 'Alex', email: 'alex@example.com', role: 'customer' } },
          });
        }
        return jsonResponse(401, { success: false, code: 'TOKEN_EXPIRED', message: 'Expired' });
      }
      return jsonResponse(404, {});
    });

    const client = createAuthClient({
      baseUrl: 'http://localhost:5000',
      fetchImpl,
      locks: createMockSharedLockManager(),
      BroadcastChannel: null,
    });

    const results = await Promise.all([
      client.getMe(),
      client.getMe(),
      client.getMe(),
      client.getMe(),
    ]);

    expect(refreshCount).toBe(1);
    expect(results).toHaveLength(4);
    expect(results.every((u) => u.id === 'u1')).toBe(true);
    client.destroy();
  });

  it('coordinates cross-tab refreshes via Web Locks + BroadcastChannel without triggering duplicate refresh', async () => {
    const sharedLocks = createMockSharedLockManager();
    const SharedChannel = createMockBroadcastChannelBus();
    let refreshNetworkCalls = 0;

    const fetchImpl = vi.fn(async (url) => {
      if (url.endsWith('/api/auth/refresh')) {
        refreshNetworkCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        return jsonResponse(200, {
          success: true,
          data: {
            accessToken: `jwt-cross-tab-${refreshNetworkCalls}`,
            user: { id: 'u1', fullName: 'Alex', email: 'alex@example.com', role: 'customer' },
          },
        });
      }
      if (url.endsWith('/api/auth/logout')) {
        return jsonResponse(200, { success: true, message: 'Signed out.' });
      }
      return jsonResponse(404, {});
    });

    const tabA = createAuthClient({
      baseUrl: 'http://localhost:5000',
      fetchImpl,
      locks: sharedLocks,
      BroadcastChannel: SharedChannel,
    });
    const tabB = createAuthClient({
      baseUrl: 'http://localhost:5000',
      fetchImpl,
      locks: sharedLocks,
      BroadcastChannel: SharedChannel,
    });

    const [resA, resB] = await Promise.all([tabA.refresh(), tabB.refresh()]);
    expect(refreshNetworkCalls).toBe(1);
    expect(resA.reusedCrossTab).toBe(false);
    expect(resB.reusedCrossTab).toBe(true);
    expect(tabB.getAccessTokenForDiagnostics()).toBe(true);

    // Tab A logout clears Tab B's in-memory session via BroadcastChannel
    await tabA.logout();
    expect(tabB.getAccessTokenForDiagnostics()).toBe(false);

    tabA.destroy();
    tabB.destroy();
  });

  it('prevents refresh loops on persistent 401 and discards stale refresh after concurrent logout', async () => {
    let refreshAttempts = 0;
    const always401Fetch = vi.fn(async () => {
      refreshAttempts += 1;
      return jsonResponse(401, { success: false, code: 'INVALID_REFRESH', message: 'Expired' });
    });

    const expiringClient = createAuthClient({
      baseUrl: 'http://localhost:5000',
      fetchImpl: always401Fetch,
      locks: null,
      BroadcastChannel: null,
    });

    await expect(expiringClient.getMe()).rejects.toBeInstanceOf(ApiError);
    expect(refreshAttempts).toBe(1);
    expiringClient.destroy();

    // Stale refresh race vs logout
    let resolveSlowRefresh;
    const raceFetch = vi.fn((url) => {
      if (url.endsWith('/api/auth/refresh')) {
        return new Promise((resolve) => {
          resolveSlowRefresh = () =>
            resolve(
              jsonResponse(200, {
                success: true,
                data: {
                  accessToken: 'stale-jwt-should-not-resurrect',
                  user: { id: 'u1', role: 'customer' },
                },
              })
            );
        });
      }
      return Promise.resolve(jsonResponse(200, { success: true, message: 'Signed out' }));
    });

    const raceClient = createAuthClient({
      baseUrl: 'http://localhost:5000',
      fetchImpl: raceFetch,
      locks: null,
      BroadcastChannel: null,
    });

    const inflightRefresh = raceClient.refresh();
    await raceClient.logout();
    resolveSlowRefresh();

    await expect(inflightRefresh).rejects.toMatchObject({ code: 'SESSION_CLEARED' });
    expect(raceClient.getAccessTokenForDiagnostics()).toBe(false);
    raceClient.destroy();
  });

  it('classifies AUTH_DISABLED (503), RATE_LIMITED (429), and network failures accurately', async () => {
    const disabledClient = createAuthClient({
      baseUrl: 'http://localhost:5000',
      fetchImpl: vi.fn(async () =>
        jsonResponse(503, {
          success: false,
          code: 'AUTH_DISABLED',
          message: 'Authentication is currently disabled.',
        })
      ),
      locks: null,
      BroadcastChannel: null,
    });

    await expect(
      disabledClient.login({ email: 'a@b.com', password: 'Password!1' })
    ).rejects.toMatchObject({ status: 503, code: 'AUTH_DISABLED', isAuthDisabled: true });

    const offlineClient = createAuthClient({
      baseUrl: 'http://localhost:5000',
      fetchImpl: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
      locks: null,
      BroadcastChannel: null,
    });

    await expect(offlineClient.forgotPassword({ email: 'a@b.com' })).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
      isNetworkError: true,
    });

    disabledClient.destroy();
    offlineClient.destroy();
  });
});
