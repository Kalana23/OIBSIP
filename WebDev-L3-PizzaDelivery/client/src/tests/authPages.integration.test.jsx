import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../App';
import { AuthProvider } from '../context/AuthContext';
import { CartProvider } from '../context/CartContext';
import { ToastProvider } from '../context/ToastContext';
import { createAuthClient } from '../services/authClient';

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderApp({ initialEntries = ['/'], fetchImpl, skipInitialBootstrap = false }) {
  const client = createAuthClient({
    baseUrl: 'http://localhost:5000',
    fetchImpl,
    locks: null,
    BroadcastChannel: null,
  });

  const view = render(
    <MemoryRouter initialEntries={initialEntries}>
      <ToastProvider>
        <CartProvider>
          <AuthProvider client={client} skipInitialBootstrap={skipInitialBootstrap}>
            <AppRoutes />
          </AuthProvider>
        </CartProvider>
      </ToastProvider>
    </MemoryRouter>
  );

  return { ...view, client };
}

describe('PIZZA RUSH Frontend Authentication Integration', () => {
  it('validates registration inputs, toggles password visibility, and displays generic success message', async () => {
    const user = userEvent.setup();
    const fetchImpl = vi.fn(async (url) => {
      if (url.endsWith('/api/auth/register')) {
        return jsonResponse(202, {
          success: true,
          message:
            'If your registration details are eligible, a verification link has been sent to your email.',
        });
      }
      return jsonResponse(401, { success: false, code: 'UNAUTHORIZED' });
    });

    renderApp({
      initialEntries: ['/register'],
      fetchImpl,
      skipInitialBootstrap: true,
    });

    // Submit empty/invalid form triggers client validation
    await user.click(screen.getByRole('button', { name: 'Create Account' }));
    expect(screen.getByText('Full name must be at least 2 characters.')).toBeInTheDocument();
    expect(screen.getByText('Email address is required.')).toBeInTheDocument();

    // Fill valid inputs and test password visibility toggle
    await user.type(screen.getByLabelText('Full Name'), 'Maya Lin');
    await user.type(screen.getByLabelText('Email Address'), 'maya@example.com');
    const passInput = screen.getByLabelText('Password');
    expect(passInput).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    expect(passInput).toHaveAttribute('type', 'text');

    await user.type(passInput, 'PizzaRush!2026');
    await user.type(screen.getByLabelText('Confirm Password'), 'PizzaRush!2026');
    await user.click(screen.getByRole('button', { name: 'Create Account' }));

    expect(
      await screen.findByText(/If your registration details are eligible/i)
    ).toBeInTheDocument();
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://localhost:5000/api/auth/register',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('extracts & clears #token on /verify-email, submits password-bound POST, and handles resend', async () => {
    const user = userEvent.setup();
    const syntheticToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
    window.history.replaceState(null, '', `/verify-email#token=${syntheticToken}`);

    let verifyCalls = 0;
    const fetchImpl = vi.fn(async (url, init) => {
      if (url.endsWith('/api/auth/verify-email')) {
        verifyCalls += 1;
        const parsed = JSON.parse(init.body);
        expect(parsed.token).toBe(syntheticToken);
        if (parsed.password === 'WrongPass!1') {
          return jsonResponse(401, {
            success: false,
            code: 'INVALID_CREDENTIALS',
            message: 'Invalid email verification credentials.',
          });
        }
        return jsonResponse(200, {
          success: true,
          message: 'Email verified successfully. You may now sign in.',
        });
      }
      if (url.endsWith('/api/auth/resend-verification')) {
        return jsonResponse(202, {
          success: true,
          message: 'If eligible, a new verification email has been sent.',
        });
      }
      return jsonResponse(401, {});
    });

    renderApp({
      initialEntries: [`/verify-email#token=${syntheticToken}`],
      fetchImpl,
      skipInitialBootstrap: true,
    });

    // Hash must be stripped immediately from visible browser URL
    await waitFor(() => {
      expect(window.location.hash).toBe('');
    });

    // Wrong password rejected (401)
    await user.type(screen.getByLabelText('Registration Password'), 'WrongPass!1');
    await user.click(screen.getByRole('button', { name: 'Verify Email Address' }));
    expect(await screen.findByText('Invalid email verification credentials.')).toBeInTheDocument();

    // Correct password succeeds without auto-login
    await user.clear(screen.getByLabelText('Registration Password'));
    await user.type(screen.getByLabelText('Registration Password'), 'PizzaRush!2026');
    await user.click(screen.getByRole('button', { name: 'Verify Email Address' }));
    expect(
      await screen.findByText('Email verified successfully. You may now sign in.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Proceed to Sign In' })).toBeInTheDocument();
    expect(verifyCalls).toBe(2);

    // Resend verification route preserves generic anti-enumeration message
    await user.click(screen.getByRole('link', { name: 'Resend verification email' }));
    await user.type(screen.getByLabelText('Email Address'), 'maya@example.com');
    await user.type(screen.getByLabelText('Registration Password'), 'PizzaRush!2026');
    await user.click(screen.getByRole('button', { name: 'Send New Verification Link' }));
    expect(
      await screen.findByText('If eligible, a new verification email has been sent.')
    ).toBeInTheDocument();
  });

  it('handles unverified login, successful login with GET /api/auth/me, RBAC (customer vs admin), logout & logout-all', async () => {
    const user = userEvent.setup();
    const customerProfile = {
      id: 'cust-1',
      fullName: 'Maya Lin',
      email: 'maya@example.com',
      role: 'customer',
      isEmailVerified: true,
      accountStatus: 'active',
    };

    let loginAttempt = 0;
    let logoutCalled = false;
    let logoutAllCalled = false;

    const fetchImpl = vi.fn(async (url, init) => {
      if (url.endsWith('/api/auth/refresh')) {
        return jsonResponse(401, { success: false, code: 'NO_SESSION' });
      }
      if (url.endsWith('/api/auth/login')) {
        loginAttempt += 1;
        if (loginAttempt === 1) {
          return jsonResponse(403, {
            success: false,
            code: 'EMAIL_NOT_VERIFIED',
            message: 'Please verify your email address before signing in.',
          });
        }
        return jsonResponse(200, {
          success: true,
          message: 'Login successful.',
          data: {
            accessToken: 'jwt-cust-1',
            tokenType: 'Bearer',
            expiresIn: '15m',
            user: customerProfile,
          },
        });
      }
      if (url.endsWith('/api/auth/me')) {
        expect(init.headers.Authorization).toBe('Bearer jwt-cust-1');
        return jsonResponse(200, { success: true, data: { user: customerProfile } });
      }
      if (url.endsWith('/api/auth/logout')) {
        logoutCalled = true;
        return jsonResponse(200, { success: true, message: 'Logged out.' });
      }
      if (url.endsWith('/api/auth/logout-all')) {
        logoutAllCalled = true;
        return jsonResponse(200, { success: true, message: 'All sessions revoked.' });
      }
      return jsonResponse(404, {});
    });

    // Unauthenticated access to /account redirects to /login
    renderApp({
      initialEntries: ['/account'],
      fetchImpl,
      skipInitialBootstrap: false,
    });

    expect(
      await screen.findByRole('heading', { name: 'Sign In to Your Account' })
    ).toBeInTheDocument();

    // First attempt: unverified email shows resend link
    await user.type(screen.getByLabelText('Email Address'), 'maya@example.com');
    await user.type(screen.getByLabelText('Password'), 'PizzaRush!2026');
    await user.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(
      await screen.findByText('Please verify your email address before signing in.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Resend verification email' })).toBeInTheDocument();

    // Second attempt: verified customer signs in and lands on /account
    await user.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(await screen.findByRole('heading', { name: 'Maya Lin' })).toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    // Single-device logout
    await user.click(screen.getByRole('button', { name: 'Sign Out (This Device)' }));
    expect(
      await screen.findByRole('heading', { name: 'Sign In to Your Account' })
    ).toBeInTheDocument();
    expect(logoutCalled).toBe(true);

    // Re-login & test logout-all
    await user.type(screen.getByLabelText('Email Address'), 'maya@example.com');
    await user.type(screen.getByLabelText('Password'), 'PizzaRush!2026');
    await user.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(await screen.findByRole('heading', { name: 'Maya Lin' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Sign Out From All Devices' }));
    expect(
      await screen.findByRole('heading', { name: 'Sign In to Your Account' })
    ).toBeInTheDocument();
    expect(logoutAllCalled).toBe(true);
  });

  it('blocks customers on /admin with HTTP 403 UI and allows server-verified admins via session restore', async () => {
    const customerFetch = vi.fn(async (url) => {
      if (url.endsWith('/api/auth/refresh')) {
        return jsonResponse(200, {
          success: true,
          data: {
            accessToken: 'jwt-restored-cust',
            user: { id: 'c1', fullName: 'Sam', email: 'sam@example.com', role: 'customer' },
          },
        });
      }
      if (url.endsWith('/api/auth/me')) {
        return jsonResponse(200, {
          success: true,
          data: {
            user: {
              id: 'c1',
              fullName: 'Sam',
              email: 'sam@example.com',
              role: 'customer',
              isEmailVerified: true,
              accountStatus: 'active',
            },
          },
        });
      }
      return jsonResponse(404, {});
    });

    const { unmount } = renderApp({
      initialEntries: ['/admin'],
      fetchImpl: customerFetch,
      skipInitialBootstrap: false,
    });

    expect(
      await screen.findByRole('heading', { name: 'Administrator Access Required' })
    ).toBeInTheDocument();
    unmount();

    // Admin session restoration via refresh + GET /api/auth/me grants /admin access
    const adminFetch = vi.fn(async (url) => {
      if (url.endsWith('/api/auth/refresh')) {
        return jsonResponse(200, {
          success: true,
          data: {
            accessToken: 'jwt-restored-admin',
            user: { id: 'a1', fullName: 'Jordan Admin', email: 'admin@pizzarush.test', role: 'admin' },
          },
        });
      }
      if (url.endsWith('/api/auth/me')) {
        return jsonResponse(200, {
          success: true,
          data: {
            user: {
              id: 'a1',
              fullName: 'Jordan Admin',
              email: 'admin@pizzarush.test',
              role: 'admin',
              isEmailVerified: true,
              accountStatus: 'active',
            },
          },
        });
      }
      return jsonResponse(404, {});
    });

    renderApp({
      initialEntries: ['/admin'],
      fetchImpl: adminFetch,
      skipInitialBootstrap: false,
    });

    expect(
      await screen.findByRole('heading', { name: 'Admin Operations Workspace' })
    ).toBeInTheDocument();
  });

  it('supports forgot-password, fragment-cleared reset-password, AUTH_DISABLED banner, and mobile menu accessibility', async () => {
    const user = userEvent.setup();
    const resetToken = '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff';

    // 1. AUTH_DISABLED banner + mobile menu toggle
    const disabledFetch = vi.fn(async () =>
      jsonResponse(503, {
        success: false,
        code: 'AUTH_DISABLED',
        message: 'Authentication is currently disabled.',
      })
    );

    const { unmount } = renderApp({
      initialEntries: ['/forgot-password'],
      fetchImpl: disabledFetch,
      skipInitialBootstrap: false,
    });

    expect(await screen.findByText('Authentication Service Paused')).toBeInTheDocument();
    const menuBtn = screen.getByRole('button', { name: 'Menu' });
    expect(menuBtn).toHaveAttribute('aria-expanded', 'false');
    await user.click(menuBtn);
    expect(screen.getByRole('button', { name: 'Close' })).toHaveAttribute('aria-expanded', 'true');
    unmount();

    // 2. Forgot-password + Reset-password flow
    window.history.replaceState(null, '', `/reset-password#token=${resetToken}`);
    const recoveryFetch = vi.fn(async (url, init) => {
      if (url.endsWith('/api/auth/reset-password')) {
        const parsed = JSON.parse(init.body);
        expect(parsed.token).toBe(resetToken);
        return jsonResponse(200, {
          success: true,
          message: 'Password reset successful. Please sign in with your new password.',
        });
      }
      return jsonResponse(401, {});
    });

    renderApp({
      initialEntries: [`/reset-password#token=${resetToken}`],
      fetchImpl: recoveryFetch,
      skipInitialBootstrap: true,
    });

    await waitFor(() => {
      expect(window.location.hash).toBe('');
    });

    await user.type(screen.getByLabelText('New Password'), 'NewPizzaPass!2026');
    await user.type(screen.getByLabelText('Confirm New Password'), 'NewPizzaPass!2026');
    await user.click(screen.getByRole('button', { name: 'Reset Password' }));

    expect(
      await screen.findByText('Password reset successful. Please sign in with your new password.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign In With New Password' })).toBeInTheDocument();
  });

  it('handles missing/expired tokens, rate limiting (429), and network failures cleanly in the UI', async () => {
    const user = userEvent.setup();

    // 1. Missing token on /verify-email shows helpful recovery state
    const { unmount: unmountVerify } = renderApp({
      initialEntries: ['/verify-email'],
      fetchImpl: vi.fn(async () => jsonResponse(401, {})),
      skipInitialBootstrap: true,
    });
    expect(screen.getByText('Verification Token Not Found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Request a New Verification Link' })).toBeInTheDocument();
    unmountVerify();

    // 2. Expired/invalid reset token returns 400 error banner cleanly
    const expiredToken = '99887766554433221100ffeeddccbbaa99887766554433221100ffeeddccbbaa';
    window.history.replaceState(null, '', `/reset-password#token=${expiredToken}`);
    const { unmount: unmountReset } = renderApp({
      initialEntries: [`/reset-password#token=${expiredToken}`],
      fetchImpl: vi.fn(async () =>
        jsonResponse(400, {
          success: false,
          code: 'INVALID_RESET_TOKEN',
          message: 'Invalid or expired password reset token.',
        })
      ),
      skipInitialBootstrap: true,
    });
    await user.type(screen.getByLabelText('New Password'), 'NewPizzaPass!2026');
    await user.type(screen.getByLabelText('Confirm New Password'), 'NewPizzaPass!2026');
    await user.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('Invalid or expired password reset token.')).toBeInTheDocument();
    unmountReset();

    // 3. Network error on /login displays accessible offline error banner
    renderApp({
      initialEntries: ['/login'],
      fetchImpl: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
      skipInitialBootstrap: true,
    });
    await user.type(screen.getByLabelText('Email Address'), 'maya@example.com');
    await user.type(screen.getByLabelText('Password'), 'PizzaRush!2026');
    await user.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(
      await screen.findByText(/Unable to reach the PIZZA RUSH server/i)
    ).toBeInTheDocument();
  });
});
