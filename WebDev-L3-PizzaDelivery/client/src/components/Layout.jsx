import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { useCart } from '../context/useCart';
import { BrandLogo } from './BrandLogo';
import { CartDrawer } from './CartDrawer';

const CURRENT_YEAR = new Date().getFullYear();

export function Layout() {
  const { user, isAuthenticated, isAdmin, logout } = useAuth();
  const { itemCount, openDrawer } = useCart();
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
          <Link to="/" className="pr-brand-link" onClick={() => setMenuOpen(false)}>
            <BrandLogo size={40} />
          </Link>

          <nav className="pr-nav-desktop" aria-label="Primary navigation">
            <NavLink to="/" className="pr-nav-link" end>
              Home
            </NavLink>
            <NavLink to="/menu" className="pr-nav-link">
              Menu
            </NavLink>
            <NavLink to="/build-pizza" className="pr-nav-link">
              Build Your Pizza
            </NavLink>
            <NavLink to="/offers" className="pr-nav-link">
              Offers
            </NavLink>
            <NavLink to="/track-order" className="pr-nav-link">
              Track Order
            </NavLink>
            {isAuthenticated ? (
              <>
                <NavLink to="/account" className="pr-nav-link">
                  Account
                </NavLink>
                {isAdmin && (
                  <NavLink to="/admin" className="pr-nav-link">
                    Admin
                  </NavLink>
                )}
              </>
            ) : (
              <NavLink to="/login" className="pr-nav-link">
                Sign In
              </NavLink>
            )}
          </nav>

          <div className="pr-header-actions">
            <button
              type="button"
              className="pr-cart-btn"
              onClick={openDrawer}
              aria-label={`Open shopping cart with ${itemCount} items`}
            >
              <span>Cart</span>
              <span className="pr-cart-badge">{itemCount}</span>
            </button>

            {isAuthenticated ? (
              <button
                type="button"
                className="pr-btn pr-btn--ghost pr-btn--sm pr-header-order-btn"
                onClick={handleQuickLogout}
                disabled={signingOut}
              >
                {signingOut ? 'Signing out...' : 'Sign Out'}
              </button>
            ) : (
              <Link
                to="/menu"
                className="pr-btn pr-btn--primary pr-btn--sm pr-header-order-btn"
              >
                Order Now
              </Link>
            )}

            <button
              type="button"
              className="pr-menu-toggle"
              aria-expanded={menuOpen}
              aria-controls="mobile-navigation"
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              {menuOpen ? 'Close' : 'Menu'}
            </button>
          </div>
        </div>

        <nav
          id="mobile-navigation"
          aria-label="Mobile navigation"
          className={`pr-mobile-drawer ${menuOpen ? 'pr-mobile-drawer--open' : ''}`}
        >
          <div className="pr-mobile-nav-list">
            <NavLink to="/" className="pr-nav-link" end onClick={() => setMenuOpen(false)}>
              Home
            </NavLink>
            <NavLink to="/menu" className="pr-nav-link" onClick={() => setMenuOpen(false)}>
              Menu
            </NavLink>
            <NavLink to="/build-pizza" className="pr-nav-link" onClick={() => setMenuOpen(false)}>
              Build Your Pizza
            </NavLink>
            <NavLink to="/offers" className="pr-nav-link" onClick={() => setMenuOpen(false)}>
              Offers
            </NavLink>
            <NavLink to="/track-order" className="pr-nav-link" onClick={() => setMenuOpen(false)}>
              Track Order
            </NavLink>
            <NavLink to="/cart" className="pr-nav-link" onClick={() => setMenuOpen(false)}>
              Cart ({itemCount})
            </NavLink>
            {isAuthenticated ? (
              <>
                <NavLink to="/account" className="pr-nav-link" onClick={() => setMenuOpen(false)}>
                  My Account ({user.role})
                </NavLink>
                {isAdmin && (
                  <NavLink to="/admin" className="pr-nav-link" onClick={() => setMenuOpen(false)}>
                    Admin Panel
                  </NavLink>
                )}
                <button
                  type="button"
                  className="pr-btn pr-btn--secondary pr-btn--sm"
                  style={{ marginTop: '8px' }}
                  onClick={handleQuickLogout}
                  disabled={signingOut}
                >
                  {signingOut ? 'Signing out...' : 'Sign Out'}
                </button>
              </>
            ) : (
              <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                <Link
                  to="/login"
                  className="pr-btn pr-btn--secondary pr-btn--sm"
                  style={{ flex: 1 }}
                  onClick={() => setMenuOpen(false)}
                >
                  Sign In
                </Link>
                <Link
                  to="/register"
                  className="pr-btn pr-btn--primary pr-btn--sm"
                  style={{ flex: 1 }}
                  onClick={() => setMenuOpen(false)}
                >
                  Create Account
                </Link>
              </div>
            )}
          </div>
        </nav>
      </header>

      <main className="pr-main">
        <Outlet />
      </main>

      <footer className="pr-footer">
        <div className="pr-container">
          <div className="pr-footer-grid">
            <div>
              <div style={{ marginBottom: '16px' }}>
                <BrandLogo size={42} />
              </div>
              <p className="pr-muted" style={{ fontSize: '14px', maxWidth: '330px', lineHeight: 1.6 }}>
                Handcrafted oven-baked pizzas, bold signature toppings, and interactive custom
                creation—delivered hot from our kitchen to your table.
              </p>
            </div>

            <div>
              <h3>Explore</h3>
              <ul>
                <li>
                  <Link to="/menu">Signature Menu</Link>
                </li>
                <li>
                  <Link to="/build-pizza">Build Your Pizza</Link>
                </li>
                <li>
                  <Link to="/offers">Offers &amp; Combos</Link>
                </li>
                <li>
                  <Link to="/track-order">Track Order</Link>
                </li>
              </ul>
            </div>

            <div>
              <h3>Account</h3>
              <ul>
                <li>
                  <Link to="/login">Sign In</Link>
                </li>
                <li>
                  <Link to="/register">Create Account</Link>
                </li>
                <li>
                  <Link to="/account">My Account</Link>
                </li>
                <li>
                  <Link to="/forgot-password">Password Recovery</Link>
                </li>
              </ul>
            </div>

            <div>
              <h3>Ordering</h3>
              <ul>
                <li>
                  <Link to="/cart">Shopping Cart</Link>
                </li>
                <li>
                  <Link to="/checkout">Checkout Preview</Link>
                </li>
                <li className="pr-muted">Menu preview in INR</li>
                <li className="pr-muted">Live delivery launching soon</li>
              </ul>
            </div>
          </div>

          <div className="pr-footer-bottom">
            <span>&copy; {CURRENT_YEAR} PIZZA RUSH. Hot. Fast. Delivered.</span>
            <span>Handcrafted Pizza Experience</span>
          </div>
        </div>
      </footer>

      <nav className="pr-mobile-bottom-bar" aria-label="Quick mobile navigation">
        <NavLink to="/" className="pr-mobile-tab" end>
          <span>Home</span>
        </NavLink>
        <NavLink to="/menu" className="pr-mobile-tab">
          <span>Menu</span>
        </NavLink>
        <NavLink to="/build-pizza" className="pr-mobile-tab">
          <span>Build</span>
        </NavLink>
        <button type="button" className="pr-mobile-tab" onClick={openDrawer}>
          <span>Cart ({itemCount})</span>
        </button>
      </nav>

      <CartDrawer />
    </div>
  );
}
