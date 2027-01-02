import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AlertBanner } from '../components/AlertBanner';
import { createAdminCatalogClient } from '../services/adminCatalogClient';
import { createAdminCommerceClient } from '../services/adminCommerceClient';
import {
  AdminIngredientsPanel,
  AdminOverviewPanel,
  AdminPizzasPanel,
  AdminStockMovementsPanel,
} from '../components/admin/AdminCatalogPanels';
import {
  AdminOrdersPanel,
  AdminPaymentsPanel,
  AdminReservationsPanel,
} from '../components/admin/AdminCommercePanels';

const ADMIN_MODULES = [
  { id: 'overview', label: 'Overview' },
  { id: 'orders', label: 'Order Management' },
  { id: 'payments', label: 'Payments' },
  { id: 'reservations', label: 'Reservations' },
  { id: 'pizzas', label: 'Pizza Management' },
  { id: 'inventory', label: 'Ingredient Inventory' },
  { id: 'stock-movements', label: 'Stock Movements' },
  { id: 'customers', label: 'Customer Management' },
  { id: 'reports', label: 'Reports & Analytics' },
  { id: 'settings', label: 'Settings' },
];

const PENDING_MODULE_SCHEMAS = {
  customers: {
    title: 'Customer Directory',
    model: 'User.js',
    columns: ['Full Name', 'Email', 'Verified', 'Role', 'Account Status'],
  },
};

function AdminDashboardWorkspace({
  user,
  adminClient,
  adminCommerceClient,
}) {
  const [activeModule, setActiveModule] = useState('overview');
  const [refreshToken, setRefreshToken] = useState(0);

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
        <span className="pr-status-dot">Catalog, Inventory &amp; Commerce APIs Active</span>
      </div>

      <AlertBanner variant="info" title="Server-Enforced Authorization & Live Operations Integrity">
        Administrator access is enforced live via <code>GET /api/auth/me</code> and protected{' '}
        <code>/api/admin/*</code> endpoints with memory-only access tokens and CSRF protection.
        Overview, Orders, Payments, Reservations, Catalog, Inventory, and Stock Movement modules are
        live; Customer Directory, Reports, and Settings remain honestly marked pending.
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

        <div className="pr-admin-main-col">
          {activeModule === 'overview' && (
            <AdminOverviewPanel
              adminClient={adminClient}
              adminCommerceClient={adminCommerceClient}
              refreshToken={refreshToken}
              onNavigateModule={setActiveModule}
            />
          )}

          {activeModule === 'orders' && (
            <AdminOrdersPanel
              adminCommerceClient={adminCommerceClient}
              refreshToken={refreshToken}
              onDataMutated={handleDataMutated}
            />
          )}

          {activeModule === 'payments' && (
            <AdminPaymentsPanel
              adminCommerceClient={adminCommerceClient}
              refreshToken={refreshToken}
              onDataMutated={handleDataMutated}
            />
          )}

          {activeModule === 'reservations' && (
            <AdminReservationsPanel
              adminCommerceClient={adminCommerceClient}
              refreshToken={refreshToken}
              onDataMutated={handleDataMutated}
            />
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
                <span className="pr-preview-tag">Upcoming Admin Module</span>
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
                        No live backend records connected yet for {pendingSchema.title}.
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
                Upcoming Admin Module
              </span>
              <h2 style={{ fontSize: '22px', marginBottom: '8px' }}>
                {activeModule === 'reports' ? 'Reports & Analytics' : 'System Settings'}
              </h2>
              <p className="pr-muted">
                Extended analytics exports and operational settings are scheduled for a future
                enhancement. Live operational metrics are already available in the Overview tab.
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

export function AdminDashboardPage({
  adminClient: injectedAdminClient = null,
  adminCommerceClient: injectedAdminCommerceClient = null,
}) {
  const { user, client: authClient } = useAuth();

  const adminClient = useMemo(
    () => injectedAdminClient || createAdminCatalogClient(authClient),
    [injectedAdminClient, authClient]
  );

  const adminCommerceClient = useMemo(
    () => injectedAdminCommerceClient || createAdminCommerceClient(authClient),
    [injectedAdminCommerceClient, authClient]
  );

  if (!user || user.role !== 'admin') {
    return null;
  }

  // Keyed on user.id so logout, account switch, or role revocation immediately
  // unmounts the workspace, aborting in-flight requests and clearing all private admin state.
  return (
    <AdminDashboardWorkspace
      key={user.id || user.email}
      user={user}
      adminClient={adminClient}
      adminCommerceClient={adminCommerceClient}
    />
  );
}
