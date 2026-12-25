import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { AlertBanner } from '../components/AlertBanner';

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

const MODULE_SCHEMAS = {
  pizzas: {
    title: 'Pizza Catalog Management',
    model: 'Pizza.js',
    columns: ['Name', 'Base Price (Minor)', 'Recipe Ingredients', 'Status'],
  },
  inventory: {
    title: 'Ingredient Inventory',
    model: 'Ingredient.js',
    columns: ['Ingredient', 'Category', 'Available Stock', 'Reserved Stock', 'Alert State'],
  },
  'stock-movements': {
    title: 'Stock Movement Ledger',
    model: 'StockMovement.js',
    columns: ['Timestamp', 'Ingredient', 'Movement Type', 'Quantity', 'Idempotency Key'],
  },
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

export function AdminDashboardPage() {
  const { user } = useAuth();
  const [activeModule, setActiveModule] = useState('overview');
  const [filterText, setFilterText] = useState('');

  const activeSchema = MODULE_SCHEMAS[activeModule] || null;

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
        <span className="pr-preview-tag">Domain Admin APIs Pending</span>
      </div>

      <AlertBanner variant="info" title="Server-Enforced Authorization & Honest Data Policy">
        Administrator role checks are verified live via <code>GET /api/auth/me</code>. No fabricated
        revenue, sales figures, inventory stock numbers, or customer records are displayed—module
        tables will populate directly from authorized backend endpoints in Phases 04–05.
      </AlertBanner>

      <div className="pr-dashboard-layout">
        <aside className="pr-sidebar" aria-label="Admin modules">
          {ADMIN_MODULES.map((mod) => (
            <button
              key={mod.id}
              type="button"
              className={`pr-sidebar-btn ${activeModule === mod.id ? 'pr-sidebar-btn--active' : ''}`}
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
            <>
              <div className="pr-stats-grid">
                <div className="pr-stat-card">
                  <div className="pr-stat-label">Active Orders</div>
                  <div className="pr-stat-value">—</div>
                  <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
                    Order API pending
                  </p>
                </div>
                <div className="pr-stat-card">
                  <div className="pr-stat-label">Low-Stock Alerts</div>
                  <div className="pr-stat-value">—</div>
                  <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
                    Inventory API pending
                  </p>
                </div>
                <div className="pr-stat-card">
                  <div className="pr-stat-label">Verified Revenue</div>
                  <div className="pr-stat-value">—</div>
                  <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
                    Payment API pending
                  </p>
                </div>
                <div className="pr-stat-card">
                  <div className="pr-stat-label">Active Reservations</div>
                  <div className="pr-stat-value">—</div>
                  <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
                    Reservation API pending
                  </p>
                </div>
              </div>

              <section className="pr-glass-card">
                <h2 style={{ fontSize: '20px', marginBottom: '12px' }}>
                  Platform Operations Readiness
                </h2>
                <div className="pr-table-wrap">
                  <table className="pr-table">
                    <thead>
                      <tr>
                        <th>Module</th>
                        <th>Mongoose Model</th>
                        <th>Backend API Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>Authentication &amp; RBAC</td>
                        <td>
                          <code>User</code>, <code>AuthToken</code>, <code>AuthSession</code>
                        </td>
                        <td>
                          <span className="pr-status-dot">Implemented (Phase 03)</span>
                        </td>
                      </tr>
                      <tr>
                        <td>Catalog &amp; Inventory</td>
                        <td>
                          <code>Pizza</code>, <code>Ingredient</code>, <code>StockMovement</code>
                        </td>
                        <td>
                          <span className="pr-preview-tag">Upcoming Phase 04</span>
                        </td>
                      </tr>
                      <tr>
                        <td>Orders, Payments &amp; Reservations</td>
                        <td>
                          <code>Order</code>, <code>Payment</code>, <code>Reservation</code>
                        </td>
                        <td>
                          <span className="pr-preview-tag">Upcoming Phase 05</span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}

          {activeSchema && (
            <section className="pr-glass-card">
              <div className="pr-filter-bar">
                <div>
                  <h2 style={{ fontSize: '20px' }}>{activeSchema.title}</h2>
                  <p className="pr-muted" style={{ fontSize: '13px', marginTop: '4px' }}>
                    Aligned with <code>server/models/{activeSchema.model}</code>
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                  <label htmlFor="admin-filter" className="sr-only">
                    Filter records
                  </label>
                  <input
                    id="admin-filter"
                    type="search"
                    className="pr-input"
                    style={{ width: '220px' }}
                    placeholder="Filter table..."
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                  />
                  <button type="button" className="pr-btn pr-btn--primary pr-btn--sm" disabled>
                    Action Pending API
                  </button>
                </div>
              </div>

              <div className="pr-table-wrap">
                <table className="pr-table">
                  <thead>
                    <tr>
                      {activeSchema.columns.map((col) => (
                        <th key={col}>{col}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td
                        colSpan={activeSchema.columns.length}
                        style={{ textAlign: 'center', padding: '32px', color: 'var(--pr-muted)' }}
                      >
                        No live backend records connected yet for {activeSchema.title}. Administrative
                        write endpoints remain disabled until implemented and authorized.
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
                Real reporting aggregates and operational settings will connect once order,
                inventory, and payment APIs are active.
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
