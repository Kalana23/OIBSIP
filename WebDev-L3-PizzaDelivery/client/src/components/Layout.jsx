import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AlertBanner } from './AlertBanner';

const CURRENT_YEAR = new Date().getFullYear();

export function Layout() {
  const { user, isAuthenticated, isAdmin, authServiceDisabled, logout } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const navigate = useNavigate();

  async function handleQuickLogout() {
    setSigningOut(true);
    try {
      await logout();
      setMenuOpen(false);
      navigate('/login', { replace: true });
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div className="pr-shell">
      <header className="pr-header">
        <div className="pr-header-inner">
          <Link to="/" className="pr-brand" onClick={() => setMenuOpen(false)}>
            <span className="pr-brand-mark" aria-hidden="true">
              PR
            </span>
            <span className="pr-brand-text">
              <span className="pr-brand-name">PIZZA RUSH</span>
              <span className="pr-brand-tagline">Hot. Fast. Delivered.</span>
            </span>
          </Link>

          <button
            type="button"
            className="pr-menu-toggle"
            aria-expanded={menuOpen}
            aria-controls="primary-navigation"
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            {menuOpen ? 'Close' : 'Menu'}
          </button>

          <nav
            id="primary-navigation"
            aria-label="Primary navigation"
            className={`pr-nav ${menuOpen ? 'pr-nav--open' : ''}`}
          >
            <NavLink to="/" className="pr-nav-link" end onClick={() => setMenuOpen(false)}>
              Home
            </NavLink>

            {isAuthenticated ? (
              <>
                <NavLink
                  to="/account"
                  className="pr-nav-link"
                  onClick={() => setMenuOpen(false)}
                >
                  My Account
                </NavLink>
                {isAdmin && (
                  <NavLink
                    to="/admin"
                    className="pr-nav-link"
                    onClick={() => setMenuOpen(false)}
                  >
                    Admin Panel
                  </NavLink>
                )}
                <span
                  className={`pr-role-pill ${isAdmin ? 'pr-role-pill--admin' : ''}`}
                  aria-label={`Signed in role: ${user.role}`}
                >
                  {user.role}
                </span>
                <button
                  type="button"
                  className="pr-nav-signout"
                  onClick={handleQuickLogout}
                  disabled={signingOut}
                >
                  {signingOut ? 'Signing out...' : 'Sign Out'}
                </button>
              </>
            ) : (
              <>
                <NavLink to="/login" className="pr-nav-link" onClick={() => setMenuOpen(false)}>
                  Sign In
                </NavLink>
                <Link
                  to="/register"
                  className="pr-nav-cta"
                  onClick={() => setMenuOpen(false)}
                >
                  Create Account
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      {authServiceDisabled && (
        <div className="pr-global-banner">
          <AlertBanner variant="warning" title="Authentication Service Paused">
            Authentication endpoints are currently disabled by the server configuration
            (<code>AUTH_ENABLED=false</code>). Account sign-in and registration will activate once
            enabled by the administrator.
          </AlertBanner>
        </div>
      )}

      <main className="pr-main">
        <Outlet />
      </main>

      <footer className="pr-footer">
        &copy; {CURRENT_YEAR} PIZZA RUSH &bull; Hot. Fast. Delivered. &bull; Secure Customer &amp;
        Admin Portal
      </footer>
    </div>
  );
}
