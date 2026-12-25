import { Link } from 'react-router-dom';
import { useAuth } from '../context/useAuth';

export function HomePage() {
  const { isAuthenticated, isAdmin, user } = useAuth();

  return (
    <div>
      <section className="pr-hero" aria-labelledby="home-hero-heading">
        <div>
          <span className="pr-hero-badge">PIZZA RUSH &bull; Hot. Fast. Delivered.</span>
          <h1 id="home-hero-heading" className="pr-hero-title">
            Handcrafted Pizzas, Delivered Fast &amp; Safely.
          </h1>
          <p className="pr-hero-subtitle">
            Create your verified PIZZA RUSH account to customize artisanal pizzas, track live
            kitchen-to-doorstep orders, and manage your devices with enterprise-grade session
            security.
          </p>
          <div className="pr-hero-actions">
            {isAuthenticated ? (
              <>
                <Link to="/account" className="pr-btn pr-btn--hero-light">
                  Go to My Account ({user.fullName})
                </Link>
                {isAdmin && (
                  <Link to="/admin" className="pr-btn pr-btn--hero-outline">
                    Open Admin Panel
                  </Link>
                )}
              </>
            ) : (
              <>
                <Link to="/register" className="pr-btn pr-btn--hero-light">
                  Create Customer Account
                </Link>
                <Link to="/login" className="pr-btn pr-btn--hero-outline">
                  Sign In
                </Link>
              </>
            )}
          </div>
        </div>

        <aside className="pr-hero-panel" aria-label="Account security highlights">
          <h2>Built-In Account Protection</h2>
          <ul>
            <li>Password-bound email verification prevents pre-hijacking.</li>
            <li>Short-lived in-memory access tokens—never stored in web storage.</li>
            <li>HttpOnly rotating refresh cookies with cross-tab coordination.</li>
            <li>One-click single-device sign-out and sign-out all devices.</li>
          </ul>
        </aside>
      </section>

      <section className="pr-grid" aria-label="Platform capabilities">
        <article className="pr-feature-card">
          <h3>Verified Customer Accounts</h3>
          <p>
            Every account requires email verification and password confirmation before signing in,
            keeping your order history and delivery details protected.
          </p>
        </article>

        <article className="pr-feature-card">
          <h3>Safe Password Recovery</h3>
          <p>
            Reset links are single-use, time-bounded, carried in URL fragments, and automatically
            revoke all prior active sessions upon completion.
          </p>
        </article>

        <article className="pr-feature-card">
          <h3>Role-Based Access Control</h3>
          <p>
            Customer and administrator permissions are enforced on the server on every protected
            request using live database state.
          </p>
        </article>
      </section>
    </div>
  );
}
