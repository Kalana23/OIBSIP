import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, defaultAuthClient } from '../services/authClient';
import { AuthContext } from './authContextInstance';

export function AuthProvider({ children, client = defaultAuthClient, skipInitialBootstrap = false }) {
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState(skipInitialBootstrap ? 'unauthenticated' : 'loading');
  const [authServiceDisabled, setAuthServiceDisabled] = useState(false);
  const [sessionNotice, setSessionNotice] = useState('');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Subscribe to cross-tab / client session state updates (refresh sync, logout, expiration).
  useEffect(() => {
    return client.subscribe((event) => {
      if (!mountedRef.current) return;

      if (event.type === 'SESSION_SYNCED') {
        if (event.user) {
          setUser(event.user);
          setStatus('authenticated');
          setAuthServiceDisabled(false);
        }
      } else if (event.type === 'SESSION_CLEARED') {
        setUser(null);
        setStatus('unauthenticated');
        if (event.reason === 'session_expired') {
          setSessionNotice('Your session expired. Please sign in again.');
        } else if (event.reason === 'logout_all') {
          setSessionNotice('You have been signed out from all devices.');
        }
      }
    });
  }, [client]);

  // Restore session safely on mount: single-flight refresh -> live GET /api/auth/me verification.
  useEffect(() => {
    if (skipInitialBootstrap) {
      return;
    }

    let cancelled = false;

    async function bootstrap() {
      try {
        await client.refresh();
        const serverUser = await client.getMe();
        if (!cancelled && mountedRef.current) {
          setUser(serverUser);
          setStatus(serverUser ? 'authenticated' : 'unauthenticated');
          setAuthServiceDisabled(false);
        }
      } catch (error) {
        if (cancelled || !mountedRef.current) return;

        if (error instanceof ApiError && error.isAuthDisabled) {
          setAuthServiceDisabled(true);
        }
        setUser(null);
        setStatus('unauthenticated');
      }
    }

    bootstrap();

    return () => {
      cancelled = true;
    };
  }, [client, skipInitialBootstrap]);

  const clearSessionNotice = useCallback(() => {
    setSessionNotice('');
  }, []);

  const refreshProfile = useCallback(async () => {
    try {
      const serverUser = await client.getMe();
      if (mountedRef.current) {
        setUser(serverUser);
        setStatus(serverUser ? 'authenticated' : 'unauthenticated');
        setAuthServiceDisabled(false);
      }
      return serverUser;
    } catch (error) {
      if (mountedRef.current) {
        if (error instanceof ApiError && error.isAuthDisabled) {
          setAuthServiceDisabled(true);
        } else if (error instanceof ApiError && error.status === 401) {
          setUser(null);
          setStatus('unauthenticated');
          setSessionNotice('Your session expired. Please sign in again.');
        }
      }
      throw error;
    }
  }, [client]);

  const login = useCallback(
    async ({ email, password }) => {
      setSessionNotice('');
      try {
        const result = await client.login({ email, password });
        // Confirm server-backed user & role immediately via GET /api/auth/me.
        const serverUser = await client.getMe();
        const verifiedUser = serverUser || result.user;
        if (mountedRef.current) {
          setUser(verifiedUser);
          setStatus('authenticated');
          setAuthServiceDisabled(false);
        }
        return { ...result, user: verifiedUser };
      } catch (error) {
        if (mountedRef.current && error instanceof ApiError && error.isAuthDisabled) {
          setAuthServiceDisabled(true);
        }
        throw error;
      }
    },
    [client]
  );

  const register = useCallback(
    async (payload) => {
      try {
        return await client.register(payload);
      } catch (error) {
        if (mountedRef.current && error instanceof ApiError && error.isAuthDisabled) {
          setAuthServiceDisabled(true);
        }
        throw error;
      }
    },
    [client]
  );

  const verifyEmail = useCallback(
    async (payload) => {
      try {
        return await client.verifyEmail(payload);
      } catch (error) {
        if (mountedRef.current && error instanceof ApiError && error.isAuthDisabled) {
          setAuthServiceDisabled(true);
        }
        throw error;
      }
    },
    [client]
  );

  const resendVerification = useCallback(
    async (payload) => {
      try {
        return await client.resendVerification(payload);
      } catch (error) {
        if (mountedRef.current && error instanceof ApiError && error.isAuthDisabled) {
          setAuthServiceDisabled(true);
        }
        throw error;
      }
    },
    [client]
  );

  const forgotPassword = useCallback(
    async (payload) => {
      try {
        return await client.forgotPassword(payload);
      } catch (error) {
        if (mountedRef.current && error instanceof ApiError && error.isAuthDisabled) {
          setAuthServiceDisabled(true);
        }
        throw error;
      }
    },
    [client]
  );

  const resetPassword = useCallback(
    async (payload) => {
      try {
        return await client.resetPassword(payload);
      } catch (error) {
        if (mountedRef.current && error instanceof ApiError && error.isAuthDisabled) {
          setAuthServiceDisabled(true);
        }
        throw error;
      }
    },
    [client]
  );

  const logout = useCallback(async () => {
    try {
      await client.logout();
    } finally {
      if (mountedRef.current) {
        setUser(null);
        setStatus('unauthenticated');
        setSessionNotice('You have been signed out.');
      }
    }
  }, [client]);

  const logoutAll = useCallback(async () => {
    try {
      await client.logoutAll();
    } finally {
      if (mountedRef.current) {
        setUser(null);
        setStatus('unauthenticated');
        setSessionNotice('You have been signed out from all devices.');
      }
    }
  }, [client]);

  const value = useMemo(
    () => ({
      user,
      status,
      isLoading: status === 'loading',
      isAuthenticated: status === 'authenticated' && Boolean(user),
      isAdmin: status === 'authenticated' && Boolean(user) && user.role === 'admin',
      authServiceDisabled,
      sessionNotice,
      clearSessionNotice,
      login,
      register,
      verifyEmail,
      resendVerification,
      forgotPassword,
      resetPassword,
      logout,
      logoutAll,
      refreshProfile,
      client,
    }),
    [
      user,
      status,
      authServiceDisabled,
      sessionNotice,
      clearSessionNotice,
      login,
      register,
      verifyEmail,
      resendVerification,
      forgotPassword,
      resetPassword,
      logout,
      logoutAll,
      refreshProfile,
      client,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
