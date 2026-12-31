import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AlertBanner } from '../components/AlertBanner';
import { createAdminCatalogClient } from '../services/adminCatalogClient';
import {
  AdminIngredientsPanel,
  AdminOverviewPanel,
  AdminPizzasPanel,
  AdminStockMovementsPanel,
} from '../components/admin/AdminCatalogPanels';

const ADMIN_MODULES = [
  { id: 'overview', label: 'Overview' },
  { id: 'pizzas', label: 'Pizza Management' },
  { id: 'inventory', label: 'Ingredient Inventory' },
  { id: 'stock-movements', label: 'Stock Movements' },
  { id: 'orders', label: 'Order Management' },
  { id: 'customers', label: 'Customer Management' },
  { id: 'payments', label: 'Payments' },
  { id: 'reservations', label: 'Reservations' },
  { id: 'reports', label: 'Reports & Analytics' },
  { id: 'settings', label: 'Settings' },
];

const PENDING_MODULE_SCHEMAS = {
  orders: {
    title: 'Order Management Queue',
    model: 'Order.js',
    columns: ['Order Number', 'Customer', 'Payment Status', 'Fulfillment Status', 'Total'],
  },
  customers: {
    title: 'Customer Directory',
    model: 'User.js',
    columns: ['Full Name', 'Email', 'Verified', 'Role', 'Account Status'],
  },
  payments: {
    title: 'Payment Verification Ledger',
    model: 'Payment.js',
    columns: ['Gateway', 'Order Ref', 'Amount', 'Verification Status', 'Recorded At'],
  },
  reservations: {
    title: 'Inventory Reservations',
    model: 'Reservation.js',
    columns: ['Order Ref', 'Reserved Items', 'Status', 'Expires At'],
  },
};

export function AdminDashboardPage({ adminClient: injectedAdminClient = null }) {
  const { user, client: authClient } = useAuth();
  const [activeModule, setActiveModule] = useState('overview');
  const [refreshToken, setRefreshToken] = useState(0);

  const adminClient = useMemo(
    () => injectedAdminClient || createAdminCatalogClient(authClient),
    [injectedAdminClient, authClient]
  );

  const handleDataMutated = useCallback(() => {
    setRefreshToken((n) => n + 1);
  }, []);

  const pendingSchema = PENDING_MODULE_SCHEMAS[activeModule] || null;

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">PIZZA RUSH &bull; Administrator Portal</span>
          <h1 id="admin-portal-heading" className="pr-section-title">
            Admin Operations Workspace
          </h1>
          <p className="pr-section-subtitle">
            Signed in as <strong>{user.fullName}</strong> ({user.email}) with server-verified{' '}
            <strong>admin</strong> authorization.
          </p>
        </div>
        <span className="pr-status-dot">Catalog &amp; Inventory APIs Active</span>
      </div>

      <AlertBanner variant="info" title="Server-Enforced Authorization & Live Audit Integrity">
        Administrator access is enforced live via <code>GET /api/auth/me</code> and protected{' '}
        <code>/api/admin/*</code> endpoints with memory-only access tokens and CSRF protection.
        Catalog, inventory, and stock movement panels are live; Phase 05 order, payment, and
        reservation modules remain honestly marked pending.
      </AlertBanner>

      <div className="pr-dashboard-layout">
        <aside className="pr-sidebar" aria-label="Admin modules">
          {ADMIN_MODULES.map((mod) => (
            <button
              key={mod.id}
              type="button"
              className={`pr-sidebar-btn ${activeModule === mod.id ? 'pr-sidebar-btn--active' : ''}`}
              aria-current={activeModule === mod.id ? 'page' : undefined}
              onClick={() => setActiveModule(mod.id)}
            >
              <span>{mod.label}</span>
            </button>
          ))}
          <Link to="/account" className="pr-sidebar-btn" style={{ marginTop: '8px' }}>
            <span>← Back to My Account</span>
          </Link>
        </aside>

        <div>
          {activeModule === 'overview' && (
            <AdminOverviewPanel adminClient={adminClient} refreshToken={refreshToken} />
          )}

          {activeModule === 'pizzas' && (
            <AdminPizzasPanel adminClient={adminClient} onDataMutated={handleDataMutated} />
          )}

          {activeModule === 'inventory' && (
            <AdminIngredientsPanel adminClient={adminClient} onDataMutated={handleDataMutated} />
          )}

          {activeModule === 'stock-movements' && (
            <AdminStockMovementsPanel adminClient={adminClient} refreshToken={refreshToken} />
          )}

          {pendingSchema && (
            <section className="pr-glass-card">
              <div className="pr-filter-bar">
                <div>
                  <h2 style={{ fontSize: '20px' }}>{pendingSchema.title}</h2>
                  <p className="pr-muted" style={{ fontSize: '13px', marginTop: '4px' }}>
                    Aligned with <code>server/models/{pendingSchema.model}</code>
                  </p>
                </div>
                <span className="pr-preview-tag">Upcoming Phase 05</span>
              </div>

              <div className="pr-table-wrap">
                <table className="pr-table">
                  <thead>
                    <tr>
                      {pendingSchema.columns.map((col) => (
                        <th key={col}>{col}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td
                        colSpan={pendingSchema.columns.length}
                        style={{ textAlign: 'center', padding: '32px', color: 'var(--pr-muted)' }}
                      >
                        No live backend records connected yet for {pendingSchema.title}. Phase 05
                        order, payment, and reservation endpoints are not yet activated.
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {(activeModule === 'reports' || activeModule === 'settings') && (
            <section className="pr-glass-card pr-empty-state">
              <span className="pr-preview-tag" style={{ marginBottom: '12px' }}>
                Upcoming Admin Module (Phase 05)
              </span>
              <h2 style={{ fontSize: '22px', marginBottom: '8px' }}>
                {activeModule === 'reports' ? 'Reports & Analytics' : 'System Settings'}
              </h2>
              <p className="pr-muted">
                Real reporting aggregates and operational settings will connect once Phase 05 order
                and payment APIs are implemented.
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
