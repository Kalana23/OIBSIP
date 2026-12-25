import { Link } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AlertBanner } from '../components/AlertBanner';

export function AdminDashboardPage() {
  const { user } = useAuth();

  return (
    <div className="pr-auth-wrap" style={{ maxWidth: '680px' }}>
      <section className="pr-card" aria-labelledby="admin-portal-heading">
        <div className="pr-card-header">
          <span className="pr-card-kicker">PIZZA RUSH &bull; Administrator Portal</span>
          <h1 id="admin-portal-heading" className="pr-card-title">
            Admin Operations Workspace
          </h1>
          <p className="pr-card-subtitle">
            Signed in as <strong>{user.fullName}</strong> ({user.email}) with server-verified{' '}
            <strong>admin</strong> authorization.
          </p>
        </div>

        <AlertBanner variant="info" title="Server-Enforced Authorization">
          This route verifies your live role from <code>GET /api/auth/me</code>. Every future
          inventory, menu, and order status endpoint enforces administrator RBAC independently on
          the Express backend.
        </AlertBanner>

        <div className="pr-action-stack">
          <Link to="/account" className="pr-btn pr-btn--secondary pr-btn--full">
            Back to My Account
          </Link>
        </div>
      </section>
    </div>
  );
}
