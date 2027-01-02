import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertBanner } from '../AlertBanner';
import {
  VERIFIED_IMAGE_KEYS,
  formatCurrency,
  resolveProductImage,
} from '../../utils/catalogAssets';

const PIZZA_CATEGORIES = ['classic', 'chicken', 'meat-lovers', 'vegetarian', 'spicy'];
const NON_PIZZA_CATEGORY_BY_KIND = {
  side: 'sides',
  drink: 'drinks',
  dessert: 'desserts',
};
const ALL_PRODUCT_CATEGORIES = [...PIZZA_CATEGORIES, 'sides', 'drinks', 'desserts'];
const ITEM_KINDS = ['pizza', 'side', 'drink', 'dessert'];
const HEAT_LEVELS = ['None', 'Mild', 'Medium', 'Hot', 'Extra Hot'];
const INGREDIENT_CATEGORIES = ['base', 'sauce', 'cheese', 'vegetable', 'meat'];
const MOVEMENT_TYPE_OPTIONS = [
  { value: 'restock', label: 'Restock' },
  { value: 'reserve', label: 'Reserve' },
  { value: 'release', label: 'Release' },
  { value: 'consume', label: 'Consume' },
  { value: 'adjustment', label: 'Adjustment' },
];

function generateIdempotencyKey(prefix, entityId = '') {
  const shortId = String(entityId || 'new').slice(-6).replace(/[^a-zA-Z0-9]/g, '') || 'op';
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}-${shortId}-${Date.now().toString(36)}-${rand}`;
}

function paiseToRupeesInput(paise) {
  const n = Number(paise);
  if (!Number.isFinite(n) || n < 0) return '0';
  return (n / 100).toFixed(n % 100 === 0 ? 0 : 2);
}

function rupeesInputToPaise(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return NaN;
  return Math.round(num * 100);
}

function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function extractApiError(err, fallback) {
  if (!err) return fallback;
  const code = err.code ? `[${err.code}] ` : '';
  const detailMsg =
    Array.isArray(err.details) && err.details.length > 0 && err.details[0]?.message
      ? ` ${err.details[0].message}`
      : '';
  return `${code}${err.message || fallback}${detailMsg}`.trim();
}

function alertBadgeStyle(state) {
  if (state === 'out_of_stock' || state === 'out') {
    return {
      color: '#ff9090',
      borderColor: 'rgba(215, 25, 32, 0.55)',
      background: 'rgba(215, 25, 32, 0.16)',
    };
  }
  if (state === 'low_stock' || state === 'low') {
    return {
      color: '#ffd166',
      borderColor: 'rgba(255, 181, 71, 0.55)',
      background: 'rgba(255, 181, 71, 0.14)',
    };
  }
  return {
    color: '#6ee7b7',
    borderColor: 'rgba(52, 211, 153, 0.45)',
    background: 'rgba(16, 185, 129, 0.12)',
  };
}

function formatStockAlertLabel(state) {
  if (state === 'out_of_stock') return 'OUT OF STOCK';
  if (state === 'low_stock') return 'LOW STOCK';
  return 'NORMAL';
}

// ---------------------------------------------------------------------------
// 1. OVERVIEW PANEL (Authoritative Global Catalog + Commerce Summary Counts)
// ---------------------------------------------------------------------------
export function AdminOverviewPanel({
  adminClient,
  adminCommerceClient = null,
  refreshToken,
  onNavigateModule = null,
}) {
  const [summary, setSummary] = useState(null);
  const [commerceOverview, setCommerceOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [commerceLoading, setCommerceLoading] = useState(Boolean(adminCommerceClient));
  const [error, setError] = useState('');
  const [commerceError, setCommerceError] = useState('');

  const loadSummary = useCallback(
    async (signal) => {
      setLoading(true);
      setCommerceLoading(Boolean(adminCommerceClient));
      setError('');
      setCommerceError('');

      const catalogPromise = Promise.all([
        adminClient.listPizzas({ limit: 1 }, { signal }),
        adminClient.listPizzas({ isActive: true, limit: 1 }, { signal }),
        adminClient.listPizzas({ isActive: false, limit: 1 }, { signal }),
        adminClient.listIngredients({ limit: 1 }, { signal }),
      ]);

      const commercePromise = adminCommerceClient
        ? adminCommerceClient.getCommerceOverview({ signal })
        : Promise.resolve(null);

      const [catalogResult, commerceResult] = await Promise.allSettled([
        catalogPromise,
        commercePromise,
      ]);

      if (signal?.aborted) return;

      if (catalogResult.status === 'fulfilled') {
        const [allPizzas, activePizzas, inactivePizzas, ingredientsRes] = catalogResult.value;
        setSummary({
          totalProducts: allPizzas?.pagination?.totalItems ?? 0,
          activeProducts: activePizzas?.pagination?.totalItems ?? 0,
          inactiveProducts: inactivePizzas?.pagination?.totalItems ?? 0,
          totalIngredients: ingredientsRes?.pagination?.totalItems ?? 0,
          activeIngredients: ingredientsRes?.summary?.totalActive ?? 0,
          lowStockCount: ingredientsRes?.summary?.lowStockCount ?? 0,
          outOfStockCount: ingredientsRes?.summary?.outOfStockCount ?? 0,
        });
      } else if (catalogResult.reason?.name !== 'AbortError') {
        setError(extractApiError(catalogResult.reason, 'Unable to load authoritative catalog summary.'));
      }

      if (adminCommerceClient) {
        if (commerceResult.status === 'fulfilled') {
          const payload = commerceResult.value;
          const ov = payload && payload.overview ? payload.overview : null;
          if (ov) {
            setCommerceOverview(ov);
          } else {
            setCommerceOverview(null);
            setCommerceError('Commerce overview returned an unexpected payload.');
          }
        } else if (commerceResult.reason?.name !== 'AbortError') {
          setCommerceOverview(null);
          setCommerceError(
            extractApiError(
              commerceResult.reason,
              'Live commerce overview metrics are currently unavailable.'
            )
          );
        }
      }

      if (!signal?.aborted) {
        setLoading(false);
        setCommerceLoading(false);
      }
    },
    [adminClient, adminCommerceClient]
  );

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) loadSummary(controller.signal);
    });
    return () => controller.abort();
  }, [loadSummary, refreshToken]);

  const ovCurrency = commerceOverview?.currency || 'INR';
  const hasReconciliationAlerts =
    (commerceOverview?.reconciliationAlertsCount ?? 0) > 0 ||
    (commerceOverview?.unresolvedLatePaymentPaise ?? 0) > 0 ||
    (commerceOverview?.unresolvedDuplicateCapturePaise ?? 0) > 0;
  const hasExpiredActiveReservations =
    (commerceOverview?.expiredActiveReservationsCount ?? 0) > 0;

  return (
    <>
      {error && (
        <div style={{ marginBottom: '16px' }}>
          <AlertBanner variant="error" title="Unable to Load Catalog Summary">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <span>{error}</span>
              <button
                type="button"
                className="pr-btn pr-btn--ghost pr-btn--sm"
                onClick={() => loadSummary()}
              >
                Retry
              </button>
            </div>
          </AlertBanner>
        </div>
      )}

      {commerceError && (
        <div style={{ marginBottom: '16px' }} data-testid="admin-commerce-overview-error">
          <AlertBanner variant="warning" title="Live Commerce Overview Unavailable">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <span>
                {commerceError} Unavailable commerce metrics are shown as unavailable rather than zero.
              </span>
              <button
                type="button"
                className="pr-btn pr-btn--ghost pr-btn--sm"
                onClick={() => loadSummary()}
              >
                Retry
              </button>
            </div>
          </AlertBanner>
        </div>
      )}

      {hasReconciliationAlerts && (
        <div style={{ marginBottom: '16px' }} data-testid="admin-overview-reconciliation-alert">
          <AlertBanner variant="warning" title="Payment Reconciliation Attention Required">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <span>
                <strong>{commerceOverview.reconciliationAlertsCount}</strong> order(s) have active
                reconciliation flags (unresolved late payments:{' '}
                <strong>{formatCurrency(commerceOverview.unresolvedLatePaymentPaise, ovCurrency)}</strong>
                ; unresolved duplicate captures:{' '}
                <strong>{formatCurrency(commerceOverview.unresolvedDuplicateCapturePaise, ovCurrency)}</strong>
                ). Review in Payments before taking refund action.
              </span>
              {typeof onNavigateModule === 'function' && (
                <button
                  type="button"
                  className="pr-btn pr-btn--ghost pr-btn--sm"
                  onClick={() => onNavigateModule('payments')}
                >
                  Open Payments
                </button>
              )}
            </div>
          </AlertBanner>
        </div>
      )}

      {hasExpiredActiveReservations && (
        <div style={{ marginBottom: '16px' }} data-testid="admin-overview-expired-reservations-alert">
          <AlertBanner variant="warning" title="Expired Reservations Pending Sweep">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <span>
                <strong>{commerceOverview.expiredActiveReservationsCount}</strong> active inventory
                reservation(s) have passed their 15-minute hold deadline and are not yet released.
              </span>
              {typeof onNavigateModule === 'function' && (
                <button
                  type="button"
                  className="pr-btn pr-btn--ghost pr-btn--sm"
                  onClick={() => onNavigateModule('reservations')}
                >
                  Open Reservations
                </button>
              )}
            </div>
          </AlertBanner>
        </div>
      )}

      <div className="pr-stats-grid" aria-label="Live catalog and inventory metrics">
        <div className="pr-stat-card">
          <div className="pr-stat-label">Catalog Products</div>
          <div className="pr-stat-value" data-testid="admin-stat-total-products">
            {loading ? '…' : summary ? summary.totalProducts : '—'}
          </div>
          <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
            {summary
              ? `${summary.activeProducts} active · ${summary.inactiveProducts} inactive`
              : 'Live from GET /api/admin/pizzas'}
          </p>
        </div>

        <div className="pr-stat-card">
          <div className="pr-stat-label">Ingredients</div>
          <div className="pr-stat-value" data-testid="admin-stat-total-ingredients">
            {loading ? '…' : summary ? summary.totalIngredients : '—'}
          </div>
          <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
            {summary
              ? `${summary.activeIngredients} active ingredients`
              : 'Live from GET /api/admin/ingredients'}
          </p>
        </div>

        <div className="pr-stat-card">
          <div className="pr-stat-label">Low-Stock Alerts</div>
          <div
            className="pr-stat-value"
            data-testid="admin-stat-low-stock"
            style={{ color: summary?.lowStockCount > 0 ? '#ffd166' : undefined }}
          >
            {loading ? '…' : summary ? summary.lowStockCount : '—'}
          </div>
          <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
            Active ingredients at or below threshold
          </p>
        </div>

        <div className="pr-stat-card">
          <div className="pr-stat-label">Out-of-Stock Alerts</div>
          <div
            className="pr-stat-value"
            data-testid="admin-stat-out-of-stock"
            style={{ color: summary?.outOfStockCount > 0 ? '#ff9090' : undefined }}
          >
            {loading ? '…' : summary ? summary.outOfStockCount : '—'}
          </div>
          <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
            Active ingredients with zero unreserved stock
          </p>
        </div>
      </div>

      <div className="pr-stats-grid" style={{ marginTop: '14px' }} aria-label="Live commerce operations metrics">
        <div className="pr-stat-card">
          <div className="pr-stat-label">Active Orders</div>
          <div className="pr-stat-value" data-testid="admin-stat-active-orders">
            {commerceLoading
              ? '…'
              : commerceOverview
                ? commerceOverview.activeOrdersCount
                : 'Unavailable'}
          </div>
          <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
            {commerceOverview
              ? `${commerceOverview.awaitingPaymentCount} awaiting payment · ${commerceOverview.paidOrdersCount} paid non-cancelled`
              : 'Live from GET /api/admin/commerce/overview'}
          </p>
        </div>

        <div className="pr-stat-card">
          <div className="pr-stat-label">Confirmed Paid Sales</div>
          <div className="pr-stat-value" data-testid="admin-stat-verified-revenue">
            {commerceLoading
              ? '…'
              : commerceOverview
                ? formatCurrency(commerceOverview.verifiedRevenuePaise, ovCurrency)
                : 'Unavailable'}
          </div>
          <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
            Gross captured non-cancelled order totals (excludes unpaid, refunded, late &amp; duplicate captures)
          </p>
        </div>

        <div className="pr-stat-card">
          <div className="pr-stat-label">Processed Refunds</div>
          <div className="pr-stat-value" data-testid="admin-stat-processed-refunds">
            {commerceLoading
              ? '…'
              : commerceOverview
                ? formatCurrency(commerceOverview.processedRefundsPaise, ovCurrency)
                : 'Unavailable'}
          </div>
          <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
            Confirmed primary payment refunds settled by provider
          </p>
        </div>

        <div className="pr-stat-card">
          <div className="pr-stat-label">Active Reservations</div>
          <div
            className="pr-stat-value"
            data-testid="admin-stat-active-reservations"
            style={{ color: hasExpiredActiveReservations ? '#ffd166' : undefined }}
          >
            {commerceLoading
              ? '…'
              : commerceOverview
                ? commerceOverview.activeReservationsCount
                : 'Unavailable'}
          </div>
          <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
            {commerceOverview
              ? `${commerceOverview.expiredActiveReservationsCount} expired awaiting sweep`
              : 'Live inventory holds awaiting payment or sweep'}
          </p>
        </div>
      </div>

      <div className="pr-stats-grid" style={{ marginTop: '14px' }} aria-label="Reconciliation and exception metrics">
        <div className="pr-stat-card">
          <div className="pr-stat-label">Reconciliation Alerts</div>
          <div
            className="pr-stat-value"
            data-testid="admin-stat-reconciliation-alerts"
            style={{ color: (commerceOverview?.reconciliationAlertsCount ?? 0) > 0 ? '#ff9090' : undefined }}
          >
            {commerceLoading
              ? '…'
              : commerceOverview
                ? commerceOverview.reconciliationAlertsCount
                : 'Unavailable'}
          </div>
          <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
            Orders or payments flagged late, duplicate, or uncertain
          </p>
        </div>

        <div className="pr-stat-card">
          <div className="pr-stat-label">Unresolved Late Payments</div>
          <div
            className="pr-stat-value"
            data-testid="admin-stat-unresolved-late"
            style={{ color: (commerceOverview?.unresolvedLatePaymentPaise ?? 0) > 0 ? '#ffd166' : undefined }}
          >
            {commerceLoading
              ? '…'
              : commerceOverview
                ? formatCurrency(commerceOverview.unresolvedLatePaymentPaise, ovCurrency)
                : 'Unavailable'}
          </div>
          <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
            Captured after hold expiration — refund required (never enters kitchen)
          </p>
        </div>

        <div className="pr-stat-card">
          <div className="pr-stat-label">Unresolved Duplicate Captures</div>
          <div
            className="pr-stat-value"
            data-testid="admin-stat-unresolved-duplicate"
            style={{ color: (commerceOverview?.unresolvedDuplicateCapturePaise ?? 0) > 0 ? '#ff9090' : undefined }}
          >
            {commerceLoading
              ? '…'
              : commerceOverview
                ? formatCurrency(commerceOverview.unresolvedDuplicateCapturePaise, ovCurrency)
                : 'Unavailable'}
          </div>
          <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
            Tracked secondary captures awaiting reconciliation (overflow captures tracked per payment)
          </p>
        </div>
      </div>

      <section className="pr-glass-card" style={{ marginTop: '18px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', gap: '12px', flexWrap: 'wrap' }}>
          <h2 style={{ fontSize: '20px' }}>Platform Operations Readiness</h2>
          <button
            type="button"
            className="pr-btn pr-btn--ghost pr-btn--sm"
            onClick={() => loadSummary()}
            disabled={loading || commerceLoading}
          >
            {loading || commerceLoading ? 'Refreshing…' : 'Refresh Metrics'}
          </button>
        </div>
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
                  <span className="pr-status-dot">Live (Phase 03)</span>
                </td>
              </tr>
              <tr>
                <td>Catalog, Inventory &amp; Stock Ledger</td>
                <td>
                  <code>Pizza</code>, <code>Ingredient</code>, <code>StockMovement</code>
                </td>
                <td>
                  <span className="pr-status-dot">Live (Phase 04 — Step 19 &amp; 20)</span>
                </td>
              </tr>
              <tr>
                <td>Orders, Payments &amp; Reservations</td>
                <td>
                  <code>Order</code>, <code>Payment</code>, <code>Reservation</code>
                </td>
                <td>
                  <span className="pr-status-dot">Live (Phase 05 — Step 25 &amp; 27)</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------
// 2. PIZZA MANAGEMENT PANEL (GET/POST/PATCH/DELETE /api/admin/pizzas)
// ---------------------------------------------------------------------------
function makeEmptyPizzaForm() {
  return {
    name: '',
    slug: '',
    description: '',
    image: VERIFIED_IMAGE_KEYS[0],
    itemKind: 'pizza',
    category: 'classic',
    heatLevel: 'None',
    basePriceRupees: '399',
    tagsText: '',
    featured: false,
    isActive: true,
    recipe: [],
  };
}

export function AdminPizzasPanel({ adminClient, onDataMutated }) {
  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 10, totalItems: 0, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');

  // Filters
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [activeFilter, setActiveFilter] = useState('all');
  const [sortBy, setSortBy] = useState('updated_desc');
  const [page, setPage] = useState(1);

  // Recipe ingredient lookup
  const [ingredientOptions, setIngredientOptions] = useState([]);

  // Create / Edit modal state
  const [formMode, setFormMode] = useState(null); // null | 'create' | 'edit'
  const [editingPizza, setEditingPizza] = useState(null);
  const [form, setForm] = useState(makeEmptyPizzaForm);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Deactivate confirmation state
  const [confirmDeactivate, setConfirmDeactivate] = useState(null);
  const [deactivatingId, setDeactivatingId] = useState(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadIngredientsLookup = useCallback(
    async (signal) => {
      try {
        const res = await adminClient.listIngredients({ limit: 100, sort: 'name' }, { signal });
        if (!signal?.aborted) {
          setIngredientOptions(Array.isArray(res?.items) ? res.items : []);
        }
      } catch {
        // Non-blocking; recipe editor displays empty list gracefully
      }
    },
    [adminClient]
  );

  const loadPizzas = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const params = {
          page,
          limit: 10,
          sort: sortBy,
        };
        if (debouncedSearch) params.search = debouncedSearch;
        if (categoryFilter !== 'all') params.category = categoryFilter;
        if (activeFilter === 'true') params.isActive = true;
        if (activeFilter === 'false') params.isActive = false;

        const data = await adminClient.listPizzas(params, { signal });
        if (signal?.aborted) return;

        setItems(Array.isArray(data?.items) ? data.items : []);
        setPagination(
          data?.pagination || { page: 1, limit: 10, totalItems: 0, totalPages: 1 }
        );
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) return;
        setError(extractApiError(err, 'Unable to load catalog products.'));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [adminClient, page, sortBy, debouncedSearch, categoryFilter, activeFilter]
  );

  useEffect(() => {
    const c = new AbortController();
    Promise.resolve().then(() => {
      if (!c.signal.aborted) loadPizzas(c.signal);
    });
    return () => c.abort();
  }, [loadPizzas]);

  useEffect(() => {
    const c = new AbortController();
    Promise.resolve().then(() => {
      if (!c.signal.aborted) loadIngredientsLookup(c.signal);
    });
    return () => c.abort();
  }, [loadIngredientsLookup]);

  const openCreateForm = () => {
    setFormMode('create');
    setEditingPizza(null);
    setForm(makeEmptyPizzaForm());
    setFormError('');
    setStatusMessage('');
  };

  const openEditForm = (product) => {
    setFormMode('edit');
    setEditingPizza(product);
    setForm({
      name: product.name || '',
      slug: product.slug || '',
      description: product.description || '',
      image: VERIFIED_IMAGE_KEYS.includes(product.image)
        ? product.image
        : VERIFIED_IMAGE_KEYS[0],
      itemKind: product.itemKind || 'pizza',
      category: product.category || 'classic',
      heatLevel: product.heatLevel || 'None',
      basePriceRupees: paiseToRupeesInput(product.basePrice),
      tagsText: Array.isArray(product.tags) ? product.tags.join(', ') : '',
      featured: Boolean(product.featured),
      isActive: Boolean(product.isActive),
      recipe: Array.isArray(product.recipe)
        ? product.recipe.map((r) => ({
            ingredient: typeof r.ingredient === 'object' ? r.ingredient?.id : r.ingredient,
            quantity: Number(r.quantity) || 1,
          }))
        : [],
    });
    setFormError('');
    setStatusMessage('');
  };

  const handleItemKindChange = (nextKind) => {
    setForm((prev) => {
      const nextCategory =
        nextKind === 'pizza'
          ? PIZZA_CATEGORIES.includes(prev.category)
            ? prev.category
            : 'classic'
          : NON_PIZZA_CATEGORY_BY_KIND[nextKind] || 'sides';
      return {
        ...prev,
        itemKind: nextKind,
        category: nextCategory,
        recipe: nextKind === 'pizza' ? prev.recipe : [],
      };
    });
  };

  const addRecipeRow = () => {
    const firstAvailable = ingredientOptions.find(
      (ing) => !form.recipe.some((r) => r.ingredient === ing.id)
    );
    if (!firstAvailable) return;
    setForm((prev) => ({
      ...prev,
      recipe: [...prev.recipe, { ingredient: firstAvailable.id, quantity: 1 }],
    }));
  };

  const updateRecipeRow = (idx, patch) => {
    setForm((prev) => ({
      ...prev,
      recipe: prev.recipe.map((row, i) => (i === idx ? { ...row, ...patch } : row)),
    }));
  };

  const removeRecipeRow = (idx) => {
    setForm((prev) => ({
      ...prev,
      recipe: prev.recipe.filter((_, i) => i !== idx),
    }));
  };

  const handleSubmitForm = async (e) => {
    e.preventDefault();
    if (submitting) return;
    setFormError('');

    const basePrice = rupeesInputToPaise(form.basePriceRupees);
    if (!Number.isInteger(basePrice) || basePrice < 0) {
      setFormError('Base price must be a valid non-negative amount in INR.');
      return;
    }

    const tags = form.tagsText
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length >= 2);

    const recipe = form.recipe
      .filter((r) => r.ingredient)
      .map((r) => ({
        ingredient: String(r.ingredient),
        quantity: Math.max(1, Math.min(100, Number.parseInt(r.quantity, 10) || 1)),
      }));

    const payload = {
      name: form.name.trim(),
      description: form.description.trim(),
      image: form.image,
      itemKind: form.itemKind,
      category: form.category,
      heatLevel: form.heatLevel,
      basePrice,
      tags,
      featured: Boolean(form.featured),
      isActive: Boolean(form.isActive),
      recipe,
    };

    if (formMode === 'create' && form.slug.trim()) {
      payload.slug = form.slug.trim().toLowerCase();
    }

    setSubmitting(true);
    try {
      if (formMode === 'create') {
        const res = await adminClient.createPizza(payload);
        setStatusMessage(`Created product "${res?.name || res?.product?.name || payload.name}".`);
      } else if (editingPizza) {
        const res = await adminClient.updatePizza(editingPizza.id, payload);
        setStatusMessage(`Updated product "${res?.name || res?.product?.name || payload.name}".`);
      }
      setFormMode(null);
      setEditingPizza(null);
      await loadPizzas();
      onDataMutated?.();
    } catch (err) {
      setFormError(extractApiError(err, 'Unable to save product.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeactivate = async (product) => {
    if (!product || deactivatingId) return;
    setDeactivatingId(product.id);
    setError('');
    setStatusMessage('');
    try {
      const res = await adminClient.deactivatePizza(product.id);
      setStatusMessage(
        res?.alreadyInactive
          ? `"${product.name}" was already inactive.`
          : `Soft-deactivated "${product.name}". Record preserved for order/audit integrity.`
      );
      setConfirmDeactivate(null);
      await loadPizzas();
      onDataMutated?.();
    } catch (err) {
      setError(extractApiError(err, 'Unable to deactivate product.'));
    } finally {
      setDeactivatingId(null);
    }
  };

  const availableCategoriesForKind =
    form.itemKind === 'pizza'
      ? PIZZA_CATEGORIES
      : [NON_PIZZA_CATEGORY_BY_KIND[form.itemKind] || 'sides'];

  return (
    <section className="pr-glass-card">
      <div className="pr-filter-bar" style={{ marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontSize: '20px' }}>Pizza Catalog Management</h2>
          <p className="pr-muted" style={{ fontSize: '13px', marginTop: '4px' }}>
            Live <code>/api/admin/pizzas</code> — soft-deactivation only, integer paise pricing, verified local assets.
          </p>
        </div>
        <button
          type="button"
          className="pr-btn pr-btn--primary pr-btn--sm"
          onClick={openCreateForm}
        >
          + New Product
        </button>
      </div>

      {statusMessage && (
        <div style={{ marginBottom: '14px' }}>
          <AlertBanner variant="success" title="Catalog Updated">
            {statusMessage}
          </AlertBanner>
        </div>
      )}

      {error && (
        <div style={{ marginBottom: '14px' }}>
          <AlertBanner variant="error" title="Catalog Request Failed">
            {error}
          </AlertBanner>
        </div>
      )}

      {formMode && (
        <form
          onSubmit={handleSubmitForm}
          className="pr-glass-card"
          style={{
            marginBottom: '18px',
            borderColor: 'rgba(255, 101, 0, 0.35)',
            background: 'rgba(20, 14, 10, 0.92)',
          }}
          aria-label={formMode === 'create' ? 'Create catalog product' : 'Edit catalog product'}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
            <h3 style={{ fontSize: '17px' }}>
              {formMode === 'create'
                ? 'Create Catalog Product'
                : `Edit Product: ${editingPizza?.name}`}
            </h3>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              onClick={() => {
                setFormMode(null);
                setEditingPizza(null);
              }}
            >
              Cancel
            </button>
          </div>

          {formError && (
            <div style={{ marginBottom: '12px' }}>
              <AlertBanner variant="error" title="Validation Error">
                {formError}
              </AlertBanner>
            </div>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: '12px',
            }}
          >
            <div>
              <label htmlFor="admin-pizza-name" className="pr-label">
                Product Name *
              </label>
              <input
                id="admin-pizza-name"
                type="text"
                className="pr-input"
                required
                minLength={2}
                maxLength={120}
                value={form.name}
                onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              />
            </div>

            {formMode === 'create' ? (
              <div>
                <label htmlFor="admin-pizza-slug" className="pr-label">
                  Slug (optional kebab-case)
                </label>
                <input
                  id="admin-pizza-slug"
                  type="text"
                  className="pr-input"
                  placeholder="auto-generated-from-name"
                  value={form.slug}
                  onChange={(e) => setForm((p) => ({ ...p, slug: e.target.value }))}
                />
              </div>
            ) : (
              <div>
                <label htmlFor="admin-pizza-slug-ro" className="pr-label">
                  Slug (immutable)
                </label>
                <input
                  id="admin-pizza-slug-ro"
                  type="text"
                  className="pr-input"
                  value={form.slug}
                  disabled
                />
              </div>
            )}

            <div>
              <label htmlFor="admin-pizza-kind" className="pr-label">
                Item Kind *
              </label>
              <select
                id="admin-pizza-kind"
                className="pr-input"
                value={form.itemKind}
                onChange={(e) => handleItemKindChange(e.target.value)}
              >
                {ITEM_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="admin-pizza-category" className="pr-label">
                Category *
              </label>
              <select
                id="admin-pizza-category"
                className="pr-input"
                value={form.category}
                onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}
              >
                {availableCategoriesForKind.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="admin-pizza-price" className="pr-label">
                Base Price (INR ₹) *
              </label>
              <input
                id="admin-pizza-price"
                type="number"
                step="0.01"
                min="0"
                className="pr-input"
                required
                value={form.basePriceRupees}
                onChange={(e) => setForm((p) => ({ ...p, basePriceRupees: e.target.value }))}
              />
            </div>

            <div>
              <label htmlFor="admin-pizza-heat" className="pr-label">
                Heat Level
              </label>
              <select
                id="admin-pizza-heat"
                className="pr-input"
                value={form.heatLevel}
                onChange={(e) => setForm((p) => ({ ...p, heatLevel: e.target.value }))}
              >
                {HEAT_LEVELS.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="admin-pizza-image" className="pr-label">
                Verified Local Image Asset *
              </label>
              <select
                id="admin-pizza-image"
                className="pr-input"
                value={form.image}
                onChange={(e) => setForm((p) => ({ ...p, image: e.target.value }))}
              >
                {VERIFIED_IMAGE_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {key}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="admin-pizza-tags" className="pr-label">
                Tags (comma-separated)
              </label>
              <input
                id="admin-pizza-tags"
                type="text"
                className="pr-input"
                placeholder="bestseller, wood-fired"
                value={form.tagsText}
                onChange={(e) => setForm((p) => ({ ...p, tagsText: e.target.value }))}
              />
            </div>
          </div>

          <div style={{ marginTop: '12px' }}>
            <label htmlFor="admin-pizza-description" className="pr-label">
              Description *
            </label>
            <textarea
              id="admin-pizza-description"
              className="pr-input"
              rows={2}
              required
              minLength={5}
              maxLength={500}
              value={form.description}
              onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
            />
          </div>

          <div style={{ display: 'flex', gap: '20px', marginTop: '12px', flexWrap: 'wrap' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '14px' }}>
              <input
                type="checkbox"
                checked={form.featured}
                onChange={(e) => setForm((p) => ({ ...p, featured: e.target.checked }))}
              />
              Featured on Homepage
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '14px' }}>
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => setForm((p) => ({ ...p, isActive: e.target.checked }))}
              />
              Active in Public Catalog
            </label>
          </div>

          {form.itemKind === 'pizza' && (
            <div style={{ marginTop: '14px', paddingTop: '12px', borderTop: '1px solid var(--pr-border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <span className="pr-label" style={{ marginBottom: 0 }}>
                  Recipe Ingredients ({form.recipe.length})
                </span>
                <button
                  type="button"
                  className="pr-btn pr-btn--ghost pr-btn--sm"
                  onClick={addRecipeRow}
                  disabled={ingredientOptions.length === 0 || form.recipe.length >= ingredientOptions.length}
                >
                  + Add Ingredient
                </button>
              </div>
              {form.recipe.length === 0 ? (
                <p className="pr-muted" style={{ fontSize: '12px' }}>
                  No recipe ingredients assigned. Pizza products without recipe ingredients are marked unavailable or untracked per inventory rules.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {form.recipe.map((row, idx) => (
                    <div key={`${row.ingredient}-${idx}`} style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                      <select
                        aria-label={`Recipe ingredient ${idx + 1}`}
                        className="pr-input"
                        style={{ flex: '1 1 200px' }}
                        value={row.ingredient}
                        onChange={(e) => updateRecipeRow(idx, { ingredient: e.target.value })}
                      >
                        {ingredientOptions.map((ing) => (
                          <option key={ing.id} value={ing.id}>
                            {ing.name} ({ing.category})
                          </option>
                        ))}
                      </select>
                      <input
                        aria-label={`Recipe quantity ${idx + 1}`}
                        type="number"
                        min={1}
                        max={100}
                        className="pr-input"
                        style={{ width: '90px' }}
                        value={row.quantity}
                        onChange={(e) => updateRecipeRow(idx, { quantity: e.target.value })}
                      />
                      <button
                        type="button"
                        className="pr-btn pr-btn--ghost pr-btn--sm"
                        onClick={() => removeRecipeRow(idx)}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div style={{ marginTop: '16px', display: 'flex', gap: '10px' }}>
            <button type="submit" className="pr-btn pr-btn--primary pr-btn--sm" disabled={submitting}>
              {submitting
                ? 'Saving…'
                : formMode === 'create'
                  ? 'Create Product'
                  : 'Save Product Changes'}
            </button>
          </div>
        </form>
      )}

      {confirmDeactivate && (
        <div style={{ marginBottom: '14px' }}>
          <AlertBanner variant="warning" title={`Confirm Soft Deactivation: ${confirmDeactivate.name}`}>
            <p style={{ marginBottom: '10px' }}>
              Deactivating hides this product from the public storefront while preserving its
              historical record. It will not be permanently deleted.
            </p>
            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                type="button"
                className="pr-btn pr-btn--primary pr-btn--sm"
                disabled={Boolean(deactivatingId)}
                onClick={() => handleDeactivate(confirmDeactivate)}
              >
                {deactivatingId ? 'Deactivating…' : 'Confirm Soft Deactivate'}
              </button>
              <button
                type="button"
                className="pr-btn pr-btn--ghost pr-btn--sm"
                onClick={() => setConfirmDeactivate(null)}
              >
                Cancel
              </button>
            </div>
          </AlertBanner>
        </div>
      )}

      {/* Filter Bar */}
      <div
        style={{
          display: 'flex',
          gap: '10px',
          flexWrap: 'wrap',
          alignItems: 'center',
          marginBottom: '14px',
        }}
      >
        <label htmlFor="admin-pizza-search" className="sr-only">
          Search products
        </label>
        <input
          id="admin-pizza-search"
          type="search"
          className="pr-input"
          style={{ flex: '1 1 200px', maxWidth: '280px' }}
          placeholder="Search products…"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
        />
        <select
          aria-label="Filter products by category"
          className="pr-input"
          style={{ width: 'auto' }}
          value={categoryFilter}
          onChange={(e) => {
            setCategoryFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All Categories</option>
          {ALL_PRODUCT_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter products by active status"
          className="pr-input"
          style={{ width: 'auto' }}
          value={activeFilter}
          onChange={(e) => {
            setActiveFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All Statuses</option>
          <option value="true">Active Only</option>
          <option value="false">Inactive Only</option>
        </select>
        <select
          aria-label="Sort products"
          className="pr-input"
          style={{ width: 'auto' }}
          value={sortBy}
          onChange={(e) => {
            setSortBy(e.target.value);
            setPage(1);
          }}
        >
          <option value="updated_desc">Recently Updated</option>
          <option value="name">Name (A–Z)</option>
          <option value="price_asc">Price (Low–High)</option>
          <option value="price_desc">Price (High–Low)</option>
          <option value="featured">Featured First</option>
        </select>
      </div>

      <div className="pr-table-wrap">
        <table className="pr-table">
          <thead>
            <tr>
              <th>Product</th>
              <th>Kind / Category</th>
              <th>Base Price</th>
              <th>Recipe / Stock</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: '28px', color: 'var(--pr-muted)' }}>
                  Loading catalog products…
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: '28px', color: 'var(--pr-muted)' }}>
                  No catalog products found in the database for the selected filters.
                </td>
              </tr>
            ) : (
              items.map((product) => {
                const imgSrc = resolveProductImage(product.image, {
                  itemKind: product.itemKind,
                  category: product.category,
                });
                const diag = product.diagnostics || {};
                return (
                  <tr key={product.id}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <img
                          src={imgSrc}
                          alt={product.name}
                          style={{
                            width: '40px',
                            height: '40px',
                            borderRadius: '8px',
                            objectFit: 'cover',
                            flexShrink: 0,
                          }}
                        />
                        <div>
                          <div style={{ fontWeight: 600 }}>{product.name}</div>
                          <div className="pr-muted" style={{ fontSize: '11px' }}>
                            <code>{product.slug}</code>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span style={{ textTransform: 'capitalize' }}>{product.itemKind}</span>
                      <div className="pr-muted" style={{ fontSize: '12px' }}>
                        {product.category}
                      </div>
                    </td>
                    <td>
                      <strong>{formatCurrency(product.basePrice)}</strong>
                      <div className="pr-muted" style={{ fontSize: '11px' }}>
                        {product.basePrice} paise
                      </div>
                    </td>
                    <td>
                      <div>{Array.isArray(product.recipe) ? product.recipe.length : 0} ingredients</div>
                      <div className="pr-muted" style={{ fontSize: '11px' }}>
                        {diag.inventoryTracked
                          ? diag.isAvailable
                            ? `Max qty: ${diag.maxOrderableQuantity}`
                            : 'Out of stock'
                          : 'Untracked non-pizza'}
                      </div>
                    </td>
                    <td>
                      <span
                        className="pr-preview-tag"
                        style={
                          product.isActive
                            ? alertBadgeStyle('ok')
                            : alertBadgeStyle('out')
                        }
                      >
                        {product.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="pr-btn pr-btn--ghost pr-btn--sm"
                          onClick={() => openEditForm(product)}
                        >
                          Edit
                        </button>
                        {product.isActive && (
                          <button
                            type="button"
                            className="pr-btn pr-btn--ghost pr-btn--sm"
                            style={{ color: '#ff9090' }}
                            onClick={() => setConfirmDeactivate(product)}
                          >
                            Deactivate
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {pagination.totalPages > 1 && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: '14px',
            gap: '10px',
            flexWrap: 'wrap',
          }}
        >
          <span className="pr-muted" style={{ fontSize: '13px' }}>
            Page {pagination.page} of {pagination.totalPages} ({pagination.totalItems} products)
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              disabled={!pagination.hasPrevPage}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </button>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              disabled={!pagination.hasNextPage}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 3. INGREDIENT INVENTORY + RESTOCK / ADJUST PANEL
// ---------------------------------------------------------------------------
function makeEmptyIngredientForm() {
  return {
    name: '',
    slug: '',
    category: 'vegetable',
    priceAdjustmentRupees: '30',
    lowStockThreshold: '20',
    isActive: true,
    initialStock: '0',
    reason: 'Initial inventory seed',
    idempotencyKey: generateIdempotencyKey('init-ing'),
  };
}

export function AdminIngredientsPanel({ adminClient, onDataMutated }) {
  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 15, totalItems: 0, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [statusBanner, setStatusBanner] = useState(null); // { variant, title, message }

  // Filters
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [alertFilter, setAlertFilter] = useState('all');
  const [activeFilter, setActiveFilter] = useState('all');
  const [sortBy, setSortBy] = useState('name');
  const [page, setPage] = useState(1);

  // Create / Edit Ingredient Form
  const [formMode, setFormMode] = useState(null); // null | 'create' | 'edit'
  const [editingIng, setEditingIng] = useState(null);
  const [ingForm, setIngForm] = useState(makeEmptyIngredientForm);
  const [ingFormError, setIngFormError] = useState('');
  const [savingIng, setSavingIng] = useState(false);

  // Dedicated Stock Operation (Restock or Adjust)
  const [stockOp, setStockOp] = useState(null); // null | { mode: 'restock'|'adjust', ingredient }
  const [opDirection, setOpDirection] = useState('increase');
  const [opQuantity, setOpQuantity] = useState('10');
  const [opReason, setOpReason] = useState('');
  const [opIdempotencyKey, setOpIdempotencyKey] = useState('');
  const [opDecreaseConfirmed, setOpDecreaseConfirmed] = useState(false);
  const [opSubmitting, setOpSubmitting] = useState(false);
  const [opError, setOpError] = useState(null); // { code, message, retryable }
  const stockOpInFlightRef = useRef(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadIngredients = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const params = { page, limit: 15, sort: sortBy };
        if (debouncedSearch) params.search = debouncedSearch;
        if (categoryFilter !== 'all') params.category = categoryFilter;
        if (alertFilter !== 'all') params.stockAlertState = alertFilter;
        if (activeFilter === 'true') params.isActive = true;
        if (activeFilter === 'false') params.isActive = false;

        const data = await adminClient.listIngredients(params, { signal });
        if (signal?.aborted) return;

        setItems(Array.isArray(data?.items) ? data.items : []);
        setPagination(
          data?.pagination || { page: 1, limit: 15, totalItems: 0, totalPages: 1 }
        );
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) return;
        setError(extractApiError(err, 'Unable to load ingredient inventory.'));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [adminClient, page, sortBy, debouncedSearch, categoryFilter, alertFilter, activeFilter]
  );

  useEffect(() => {
    const c = new AbortController();
    Promise.resolve().then(() => {
      if (!c.signal.aborted) loadIngredients(c.signal);
    });
    return () => c.abort();
  }, [loadIngredients]);

  const openCreateIngredient = () => {
    setFormMode('create');
    setEditingIng(null);
    setIngForm(makeEmptyIngredientForm());
    setIngFormError('');
    setStockOp(null);
  };

  const openEditIngredient = (ing) => {
    setFormMode('edit');
    setEditingIng(ing);
    setIngForm({
      name: ing.name || '',
      slug: ing.slug || '',
      category: ing.category || 'vegetable',
      priceAdjustmentRupees: paiseToRupeesInput(ing.priceAdjustment),
      lowStockThreshold: String(ing.lowStockThreshold ?? 20),
      isActive: Boolean(ing.isActive),
      initialStock: '0',
      reason: '',
      idempotencyKey: '',
    });
    setIngFormError('');
    setStockOp(null);
  };

  const openStockOperation = (mode, ingredient) => {
    setFormMode(null);
    setEditingIng(null);
    setStockOp({ mode, ingredient });
    setOpDirection('increase');
    setOpQuantity('10');
    setOpReason(mode === 'restock' ? 'Supplier kitchen restock' : 'Kitchen stock audit adjustment');
    setOpIdempotencyKey(generateIdempotencyKey(mode, ingredient.id));
    setOpDecreaseConfirmed(false);
    setOpError(null);
    setStatusBanner(null);
  };

  // Rotate key ONLY when operator deliberately changes payload fields
  const handleOpPayloadChange = (setter, value) => {
    setter(value);
    if (stockOp) {
      setOpIdempotencyKey(generateIdempotencyKey(stockOp.mode, stockOp.ingredient.id));
    }
    setOpDecreaseConfirmed(false);
    setOpError(null);
  };

  const handleSaveIngredient = async (e) => {
    e.preventDefault();
    if (savingIng) return;
    setIngFormError('');

    const priceAdjustment = rupeesInputToPaise(ingForm.priceAdjustmentRupees);
    const lowStockThreshold = Number.parseInt(ingForm.lowStockThreshold, 10);
    if (!Number.isInteger(priceAdjustment) || priceAdjustment < 0) {
      setIngFormError('Price adjustment must be a valid non-negative INR amount.');
      return;
    }
    if (!Number.isInteger(lowStockThreshold) || lowStockThreshold < 0) {
      setIngFormError('Low-stock threshold must be a non-negative integer.');
      return;
    }

    setSavingIng(true);
    try {
      if (formMode === 'create') {
        const initialStock = Number.parseInt(ingForm.initialStock, 10) || 0;
        const body = {
          name: ingForm.name.trim(),
          category: ingForm.category,
          priceAdjustment,
          lowStockThreshold,
          isActive: Boolean(ingForm.isActive),
          initialStock,
        };
        if (ingForm.slug.trim()) body.slug = ingForm.slug.trim().toLowerCase();
        if (initialStock > 0) {
          body.idempotencyKey = ingForm.idempotencyKey;
          if (ingForm.reason.trim().length >= 3) body.reason = ingForm.reason.trim();
        }
        const res = await adminClient.createIngredient(body);
        setStatusBanner({
          variant: 'success',
          title: 'Ingredient Created',
          message: `Created "${res?.ingredient?.name || body.name}" successfully.`,
        });
      } else if (editingIng) {
        // Strictly editable metadata ONLY — never raw stock/category/slug
        const body = {
          name: ingForm.name.trim(),
          priceAdjustment,
          lowStockThreshold,
          isActive: Boolean(ingForm.isActive),
        };
        const res = await adminClient.updateIngredient(editingIng.id, body);
        setStatusBanner({
          variant: 'success',
          title: 'Ingredient Updated',
          message: `Updated metadata for "${res?.ingredient?.name || body.name}".`,
        });
      }
      setFormMode(null);
      setEditingIng(null);
      await loadIngredients();
      onDataMutated?.();
    } catch (err) {
      setIngFormError(extractApiError(err, 'Unable to save ingredient.'));
    } finally {
      setSavingIng(false);
    }
  };

  const handleSubmitStockOp = async (e) => {
    e.preventDefault();
    if (!stockOp || opSubmitting || stockOpInFlightRef.current) return;

    const quantity = Number.parseInt(opQuantity, 10);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000000) {
      setOpError({
        code: 'VALIDATION_ERROR',
        message: 'Quantity must be an integer between 1 and 1,000,000.',
        retryable: false,
      });
      return;
    }

    const reason = opReason.trim();
    if (reason.length < 3) {
      setOpError({
        code: 'VALIDATION_ERROR',
        message: 'Please provide an audit reason of at least 3 characters.',
        retryable: false,
      });
      return;
    }

    if (stockOp.mode === 'adjust' && opDirection === 'decrease' && !opDecreaseConfirmed) {
      setOpError({
        code: 'CONFIRMATION_REQUIRED',
        message: 'Please confirm the stock decrease before submitting.',
        retryable: false,
      });
      return;
    }

    stockOpInFlightRef.current = true;
    setOpSubmitting(true);
    setOpError(null);

    try {
      let res;
      if (stockOp.mode === 'restock') {
        res = await adminClient.restockIngredient(stockOp.ingredient.id, {
          quantity,
          reason,
          idempotencyKey: opIdempotencyKey,
        });
      } else {
        res = await adminClient.adjustIngredient(stockOp.ingredient.id, {
          direction: opDirection,
          quantity,
          reason,
          idempotencyKey: opIdempotencyKey,
        });
      }

      const updated = res?.ingredient;
      const isReplay = Boolean(res?.idempotentReplay);
      setStatusBanner({
        variant: isReplay ? 'info' : 'success',
        title: isReplay
          ? 'Idempotent Replay Confirmed (No Duplicate Stock Change)'
          : stockOp.mode === 'restock'
            ? 'Stock Restocked'
            : 'Stock Adjusted',
        message: updated
          ? `${updated.name}: available ${updated.availableStock}, reserved ${updated.reservedStock}, unreserved ${updated.unreservedStock} (alert: ${updated.stockAlertState}).`
          : 'Inventory operation completed and logged.',
      });

      // Reset operation state ONLY after confirmed success
      setStockOp(null);
      setOpIdempotencyKey('');
      setOpDecreaseConfirmed(false);

      // Refetch authoritative ingredient list & global summary (no optimistic mutation)
      await loadIngredients();
      onDataMutated?.();
    } catch (err) {
      const code = err?.code || 'REQUEST_FAILED';
      const isConflict = code === 'IDEMPOTENCY_CONFLICT';
      const isBusinessBlock =
        code === 'INSUFFICIENT_UNRESERVED_STOCK' || code === 'STOCK_OVERFLOW_LIMIT';
      const retryable = !isConflict && !isBusinessBlock && (err?.status === 0 || err?.status >= 500 || err?.status === 429);

      // Keep the EXACT same idempotencyKey intact so retrying is safe and duplicate-free!
      setOpError({
        code,
        message: extractApiError(err, 'Inventory operation failed.'),
        retryable,
        isConflict,
      });
    } finally {
      stockOpInFlightRef.current = false;
      setOpSubmitting(false);
    }
  };

  return (
    <section className="pr-glass-card">
      <div className="pr-filter-bar" style={{ marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontSize: '20px' }}>Ingredient Inventory</h2>
          <p className="pr-muted" style={{ fontSize: '13px', marginTop: '4px' }}>
            Live <code>/api/admin/ingredients</code> &amp; atomic stock operations with idempotent ledger logging.
          </p>
        </div>
        <button
          type="button"
          className="pr-btn pr-btn--primary pr-btn--sm"
          onClick={openCreateIngredient}
        >
          + New Ingredient
        </button>
      </div>

      {statusBanner && (
        <div style={{ marginBottom: '14px' }}>
          <AlertBanner variant={statusBanner.variant} title={statusBanner.title}>
            {statusBanner.message}
          </AlertBanner>
        </div>
      )}

      {error && (
        <div style={{ marginBottom: '14px' }}>
          <AlertBanner variant="error" title="Inventory Request Failed">
            {error}
          </AlertBanner>
        </div>
      )}

      {/* Create / Edit Ingredient Form */}
      {formMode && (
        <form
          onSubmit={handleSaveIngredient}
          className="pr-glass-card"
          style={{
            marginBottom: '18px',
            borderColor: 'rgba(255, 101, 0, 0.35)',
            background: 'rgba(20, 14, 10, 0.92)',
          }}
          aria-label={formMode === 'create' ? 'Create ingredient' : 'Edit ingredient'}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
            <h3 style={{ fontSize: '17px' }}>
              {formMode === 'create'
                ? 'Create New Ingredient'
                : `Edit Ingredient Metadata: ${editingIng?.name}`}
            </h3>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              onClick={() => {
                setFormMode(null);
                setEditingIng(null);
              }}
            >
              Cancel
            </button>
          </div>

          {formMode === 'edit' && (
            <p className="pr-muted" style={{ fontSize: '12px', marginBottom: '12px' }}>
              Stock balances cannot be edited directly here. Use <strong>Restock</strong> or{' '}
              <strong>Adjust Stock</strong> so every balance change is recorded in the Stock Movements ledger.
            </p>
          )}

          {ingFormError && (
            <div style={{ marginBottom: '12px' }}>
              <AlertBanner variant="error" title="Validation Error">
                {ingFormError}
              </AlertBanner>
            </div>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: '12px',
            }}
          >
            <div>
              <label htmlFor="admin-ing-name" className="pr-label">
                Ingredient Name *
              </label>
              <input
                id="admin-ing-name"
                type="text"
                className="pr-input"
                required
                minLength={2}
                maxLength={100}
                value={ingForm.name}
                onChange={(e) => setIngForm((p) => ({ ...p, name: e.target.value }))}
              />
            </div>

            {formMode === 'create' && (
              <>
                <div>
                  <label htmlFor="admin-ing-slug" className="pr-label">
                    Slug (optional)
                  </label>
                  <input
                    id="admin-ing-slug"
                    type="text"
                    className="pr-input"
                    placeholder="auto-generated"
                    value={ingForm.slug}
                    onChange={(e) => setIngForm((p) => ({ ...p, slug: e.target.value }))}
                  />
                </div>
                <div>
                  <label htmlFor="admin-ing-category" className="pr-label">
                    Category *
                  </label>
                  <select
                    id="admin-ing-category"
                    className="pr-input"
                    value={ingForm.category}
                    onChange={(e) => setIngForm((p) => ({ ...p, category: e.target.value }))}
                  >
                    {INGREDIENT_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}

            <div>
              <label htmlFor="admin-ing-price" className="pr-label">
                Price Adjustment (INR ₹) *
              </label>
              <input
                id="admin-ing-price"
                type="number"
                step="0.01"
                min="0"
                className="pr-input"
                required
                value={ingForm.priceAdjustmentRupees}
                onChange={(e) => setIngForm((p) => ({ ...p, priceAdjustmentRupees: e.target.value }))}
              />
            </div>

            <div>
              <label htmlFor="admin-ing-threshold" className="pr-label">
                Low-Stock Threshold *
              </label>
              <input
                id="admin-ing-threshold"
                type="number"
                min="0"
                max="1000000"
                className="pr-input"
                required
                value={ingForm.lowStockThreshold}
                onChange={(e) => setIngForm((p) => ({ ...p, lowStockThreshold: e.target.value }))}
              />
            </div>

            {formMode === 'create' && (
              <div>
                <label htmlFor="admin-ing-init-stock" className="pr-label">
                  Initial Stock (optional)
                </label>
                <input
                  id="admin-ing-init-stock"
                  type="number"
                  min="0"
                  max="1000000"
                  className="pr-input"
                  value={ingForm.initialStock}
                  onChange={(e) =>
                    setIngForm((p) => ({
                      ...p,
                      initialStock: e.target.value,
                      idempotencyKey: generateIdempotencyKey('init-ing'),
                    }))
                  }
                />
              </div>
            )}
          </div>

          {formMode === 'create' && Number.parseInt(ingForm.initialStock, 10) > 0 && (
            <div style={{ marginTop: '12px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
              <div>
                <label htmlFor="admin-ing-init-reason" className="pr-label">
                  Initial Stock Reason
                </label>
                <input
                  id="admin-ing-init-reason"
                  type="text"
                  className="pr-input"
                  minLength={3}
                  maxLength={300}
                  value={ingForm.reason}
                  onChange={(e) => setIngForm((p) => ({ ...p, reason: e.target.value }))}
                />
              </div>
              <div>
                <label htmlFor="admin-ing-init-idem" className="pr-label">
                  Idempotency Key (auto-generated)
                </label>
                <input
                  id="admin-ing-init-idem"
                  type="text"
                  className="pr-input"
                  value={ingForm.idempotencyKey}
                  readOnly
                />
              </div>
            </div>
          )}

          <div style={{ marginTop: '12px' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '14px' }}>
              <input
                type="checkbox"
                checked={ingForm.isActive}
                onChange={(e) => setIngForm((p) => ({ ...p, isActive: e.target.checked }))}
              />
              Active Ingredient
            </label>
          </div>

          <div style={{ marginTop: '14px' }}>
            <button type="submit" className="pr-btn pr-btn--primary pr-btn--sm" disabled={savingIng}>
              {savingIng
                ? 'Saving…'
                : formMode === 'create'
                  ? 'Create Ingredient'
                  : 'Save Metadata'}
            </button>
          </div>
        </form>
      )}

      {/* Dedicated Restock / Stock Adjustment Operation Panel */}
      {stockOp && (
        <form
          onSubmit={handleSubmitStockOp}
          className="pr-glass-card"
          style={{
            marginBottom: '18px',
            borderColor: 'rgba(255, 181, 71, 0.45)',
            background: 'rgba(24, 16, 10, 0.94)',
          }}
          aria-label={stockOp.mode === 'restock' ? 'Restock ingredient' : 'Adjust ingredient stock'}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <h3 style={{ fontSize: '17px' }}>
                {stockOp.mode === 'restock'
                  ? `Restock: ${stockOp.ingredient.name}`
                  : `Adjust Stock: ${stockOp.ingredient.name}`}
              </h3>
              <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
                Current balance — Available: <strong>{stockOp.ingredient.availableStock}</strong> ·
                Reserved: <strong>{stockOp.ingredient.reservedStock}</strong> · Unreserved:{' '}
                <strong>{stockOp.ingredient.unreservedStock}</strong>
              </p>
            </div>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              onClick={() => setStockOp(null)}
              disabled={opSubmitting}
            >
              Close
            </button>
          </div>

          {opError && (
            <div style={{ marginBottom: '12px' }}>
              <AlertBanner variant="error" title={`Operation Error (${opError.code})`}>
                <p>{opError.message}</p>
                {opError.retryable && (
                  <p style={{ marginTop: '6px', fontSize: '12px' }}>
                    The same idempotency key is preserved. Click submit again to retry safely
                    without double-counting stock.
                  </p>
                )}
                {opError.isConflict && (
                  <div style={{ marginTop: '8px' }}>
                    <button
                      type="button"
                      className="pr-btn pr-btn--ghost pr-btn--sm"
                      onClick={() => {
                        setOpIdempotencyKey(
                          generateIdempotencyKey(stockOp.mode, stockOp.ingredient.id)
                        );
                        setOpError(null);
                      }}
                    >
                      Generate Fresh Operation Key
                    </button>
                  </div>
                )}
              </AlertBanner>
            </div>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
              gap: '12px',
            }}
          >
            {stockOp.mode === 'adjust' && (
              <div>
                <label htmlFor="admin-op-direction" className="pr-label">
                  Direction *
                </label>
                <select
                  id="admin-op-direction"
                  className="pr-input"
                  value={opDirection}
                  onChange={(e) => handleOpPayloadChange(setOpDirection, e.target.value)}
                >
                  <option value="increase">Increase (+)</option>
                  <option value="decrease">Decrease (-)</option>
                </select>
              </div>
            )}

            <div>
              <label htmlFor="admin-op-quantity" className="pr-label">
                Quantity *
              </label>
              <input
                id="admin-op-quantity"
                type="number"
                min={1}
                max={1000000}
                required
                className="pr-input"
                value={opQuantity}
                onChange={(e) => handleOpPayloadChange(setOpQuantity, e.target.value)}
              />
            </div>

            <div style={{ gridColumn: 'span 2' }}>
              <label htmlFor="admin-op-reason" className="pr-label">
                Audit Reason (min 3 chars) *
              </label>
              <input
                id="admin-op-reason"
                type="text"
                minLength={3}
                maxLength={300}
                required
                className="pr-input"
                value={opReason}
                onChange={(e) => handleOpPayloadChange(setOpReason, e.target.value)}
              />
            </div>
          </div>

          <div style={{ marginTop: '10px' }}>
            <label htmlFor="admin-op-idem" className="pr-label">
              Operation Idempotency Key (reused safely on retry)
            </label>
            <input
              id="admin-op-idem"
              type="text"
              className="pr-input"
              value={opIdempotencyKey}
              readOnly
            />
          </div>

          {stockOp.mode === 'adjust' && opDirection === 'decrease' && (
            <div
              style={{
                marginTop: '12px',
                padding: '10px 12px',
                borderRadius: '10px',
                border: '1px solid rgba(255, 181, 71, 0.4)',
                background: 'rgba(255, 181, 71, 0.08)',
              }}
            >
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px' }}>
                <input
                  type="checkbox"
                  checked={opDecreaseConfirmed}
                  onChange={(e) => setOpDecreaseConfirmed(e.target.checked)}
                />
                I confirm decreasing unreserved stock for{' '}
                <strong>{stockOp.ingredient.name}</strong> by <strong>{opQuantity || 0}</strong>{' '}
                unit(s).
              </label>
            </div>
          )}

          <div style={{ marginTop: '14px', display: 'flex', gap: '10px', alignItems: 'center' }}>
            <button
              type="submit"
              className="pr-btn pr-btn--primary pr-btn--sm"
              disabled={
                opSubmitting ||
                (stockOp.mode === 'adjust' && opDirection === 'decrease' && !opDecreaseConfirmed)
              }
            >
              {opSubmitting
                ? 'Applying Operation…'
                : opError?.retryable
                  ? 'Retry Safely (Same Key)'
                  : stockOp.mode === 'restock'
                    ? 'Confirm Restock'
                    : `Confirm Stock ${opDirection === 'decrease' ? 'Decrease' : 'Increase'}`}
            </button>
          </div>
        </form>
      )}

      {/* Filter Bar */}
      <div
        style={{
          display: 'flex',
          gap: '10px',
          flexWrap: 'wrap',
          alignItems: 'center',
          marginBottom: '14px',
        }}
      >
        <label htmlFor="admin-ing-search" className="sr-only">
          Search ingredients
        </label>
        <input
          id="admin-ing-search"
          type="search"
          className="pr-input"
          style={{ flex: '1 1 190px', maxWidth: '260px' }}
          placeholder="Search ingredients…"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
        />
        <select
          aria-label="Filter ingredients by category"
          className="pr-input"
          style={{ width: 'auto' }}
          value={categoryFilter}
          onChange={(e) => {
            setCategoryFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All Categories</option>
          {INGREDIENT_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter ingredients by stock alert"
          className="pr-input"
          style={{ width: 'auto' }}
          value={alertFilter}
          onChange={(e) => {
            setAlertFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All Alert States</option>
          <option value="normal">Normal</option>
          <option value="low_stock">Low Stock</option>
          <option value="out_of_stock">Out of Stock</option>
        </select>
        <select
          aria-label="Filter ingredients by active status"
          className="pr-input"
          style={{ width: 'auto' }}
          value={activeFilter}
          onChange={(e) => {
            setActiveFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All Statuses</option>
          <option value="true">Active Only</option>
          <option value="false">Inactive Only</option>
        </select>
        <select
          aria-label="Sort ingredients"
          className="pr-input"
          style={{ width: 'auto' }}
          value={sortBy}
          onChange={(e) => {
            setSortBy(e.target.value);
            setPage(1);
          }}
        >
          <option value="name">Name (A–Z)</option>
          <option value="category">Category</option>
          <option value="stock_asc">Stock (Low–High)</option>
          <option value="stock_desc">Stock (High–Low)</option>
          <option value="alert">Alert Priority</option>
        </select>
      </div>

      <div className="pr-table-wrap">
        <table className="pr-table">
          <thead>
            <tr>
              <th>Ingredient</th>
              <th>Category</th>
              <th>Price Adj.</th>
              <th>Available</th>
              <th>Reserved</th>
              <th>Unreserved</th>
              <th>Threshold</th>
              <th>Alert</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', padding: '28px', color: 'var(--pr-muted)' }}>
                  Loading ingredient inventory…
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', padding: '28px', color: 'var(--pr-muted)' }}>
                  No ingredients found in the database for the selected filters.
                </td>
              </tr>
            ) : (
              items.map((ing) => (
                <tr key={ing.id}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{ing.name}</div>
                    <div className="pr-muted" style={{ fontSize: '11px' }}>
                      <code>{ing.slug}</code> {!ing.isActive ? '· Inactive' : ''}
                    </div>
                  </td>
                  <td style={{ textTransform: 'capitalize' }}>{ing.category}</td>
                  <td>{formatCurrency(ing.priceAdjustment)}</td>
                  <td>{ing.availableStock}</td>
                  <td>{ing.reservedStock}</td>
                  <td>
                    <strong>{ing.unreservedStock}</strong>
                  </td>
                  <td>{ing.lowStockThreshold}</td>
                  <td>
                    <span
                      className="pr-preview-tag"
                      style={alertBadgeStyle(ing.stockAlertState)}
                    >
                      {formatStockAlertLabel(ing.stockAlertState)}
                    </span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="pr-btn pr-btn--ghost pr-btn--sm"
                        onClick={() => openEditIngredient(ing)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="pr-btn pr-btn--ghost pr-btn--sm"
                        onClick={() => openStockOperation('restock', ing)}
                      >
                        Restock
                      </button>
                      <button
                        type="button"
                        className="pr-btn pr-btn--ghost pr-btn--sm"
                        onClick={() => openStockOperation('adjust', ing)}
                      >
                        Adjust
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {pagination.totalPages > 1 && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: '14px',
            gap: '10px',
            flexWrap: 'wrap',
          }}
        >
          <span className="pr-muted" style={{ fontSize: '13px' }}>
            Page {pagination.page} of {pagination.totalPages} ({pagination.totalItems} ingredients)
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              disabled={!pagination.hasPrevPage}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </button>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              disabled={!pagination.hasNextPage}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 4. READ-ONLY STOCK MOVEMENTS AUDIT LEDGER PANEL
// ---------------------------------------------------------------------------
export function AdminStockMovementsPanel({ adminClient, refreshToken }) {
  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 15, totalItems: 0, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [ingredientOptions, setIngredientOptions] = useState([]);
  const [ingredientId, setIngredientId] = useState('all');
  const [movementType, setMovementType] = useState('all');
  const [adjustmentDirection, setAdjustmentDirection] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    const c = new AbortController();
    adminClient
      .listIngredients({ limit: 100, sort: 'name' }, { signal: c.signal })
      .then((res) => {
        if (!c.signal.aborted) {
          setIngredientOptions(Array.isArray(res?.items) ? res.items : []);
        }
      })
      .catch(() => {});
    return () => c.abort();
  }, [adminClient, refreshToken]);

  const loadMovements = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const params = { page, limit: 15 };
        if (ingredientId !== 'all') params.ingredientId = ingredientId;
        if (movementType !== 'all') params.movementType = movementType;
        if (movementType === 'adjustment' && adjustmentDirection !== 'all') {
          params.adjustmentDirection = adjustmentDirection;
        }
        if (startDate) params.startDate = new Date(startDate).toISOString();
        if (endDate) params.endDate = new Date(`${endDate}T23:59:59.999Z`).toISOString();

        const data = await adminClient.listStockMovements(params, { signal });
        if (signal?.aborted) return;

        setItems(Array.isArray(data?.items) ? data.items : []);
        setPagination(
          data?.pagination || { page: 1, limit: 15, totalItems: 0, totalPages: 1 }
        );
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) return;
        setError(extractApiError(err, 'Unable to load stock movement ledger.'));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [adminClient, page, ingredientId, movementType, adjustmentDirection, startDate, endDate]
  );

  useEffect(() => {
    const c = new AbortController();
    Promise.resolve().then(() => {
      if (!c.signal.aborted) loadMovements(c.signal);
    });
    return () => c.abort();
  }, [loadMovements, refreshToken]);

  return (
    <section className="pr-glass-card">
      <div className="pr-filter-bar" style={{ marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontSize: '20px' }}>Stock Movement Audit Ledger</h2>
          <p className="pr-muted" style={{ fontSize: '13px', marginTop: '4px' }}>
            Immutable read-only ledger from <code>GET /api/admin/stock-movements</code> (newest first).
          </p>
        </div>
        <button
          type="button"
          className="pr-btn pr-btn--ghost pr-btn--sm"
          onClick={() => loadMovements()}
          disabled={loading}
        >
          {loading ? 'Refreshing…' : 'Refresh Ledger'}
        </button>
      </div>

      {error && (
        <div style={{ marginBottom: '14px' }}>
          <AlertBanner variant="error" title="Ledger Query Failed">
            {error}
          </AlertBanner>
        </div>
      )}

      <div
        style={{
          display: 'flex',
          gap: '10px',
          flexWrap: 'wrap',
          alignItems: 'center',
          marginBottom: '14px',
        }}
      >
        <select
          aria-label="Filter ledger by ingredient"
          className="pr-input"
          style={{ width: 'auto', maxWidth: '220px' }}
          value={ingredientId}
          onChange={(e) => {
            setIngredientId(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All Ingredients</option>
          {ingredientOptions.map((ing) => (
            <option key={ing.id} value={ing.id}>
              {ing.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter ledger by movement type"
          className="pr-input"
          style={{ width: 'auto' }}
          value={movementType}
          onChange={(e) => {
            setMovementType(e.target.value);
            if (e.target.value !== 'adjustment') setAdjustmentDirection('all');
            setPage(1);
          }}
        >
          <option value="all">All Movement Types</option>
          {MOVEMENT_TYPE_OPTIONS.map((mt) => (
            <option key={mt.value} value={mt.value}>
              {mt.label}
            </option>
          ))}
        </select>

        {movementType === 'adjustment' && (
          <select
            aria-label="Filter adjustments by direction"
            className="pr-input"
            style={{ width: 'auto' }}
            value={adjustmentDirection}
            onChange={(e) => {
              setAdjustmentDirection(e.target.value);
              setPage(1);
            }}
          >
            <option value="all">Both Directions</option>
            <option value="increase">Increase Only</option>
            <option value="decrease">Decrease Only</option>
          </select>
        )}

        <input
          aria-label="Start date"
          type="date"
          className="pr-input"
          style={{ width: 'auto' }}
          value={startDate}
          onChange={(e) => {
            setStartDate(e.target.value);
            setPage(1);
          }}
        />
        <input
          aria-label="End date"
          type="date"
          className="pr-input"
          style={{ width: 'auto' }}
          value={endDate}
          onChange={(e) => {
            setEndDate(e.target.value);
            setPage(1);
          }}
        />
      </div>

      <div className="pr-table-wrap">
        <table className="pr-table">
          <thead>
            <tr>
              <th>Timestamp</th>
              <th>Ingredient</th>
              <th>Type</th>
              <th>Qty</th>
              <th>Reason</th>
              <th>Idempotency Key</th>
              <th>Actor</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: '28px', color: 'var(--pr-muted)' }}>
                  Loading stock movement ledger…
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: '28px', color: 'var(--pr-muted)' }}>
                  No stock movements recorded for the selected filters.
                </td>
              </tr>
            ) : (
              items.map((mov) => (
                <tr key={mov.id}>
                  <td style={{ whiteSpace: 'nowrap', fontSize: '12px' }}>
                    {formatDateTime(mov.createdAt)}
                  </td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{mov.ingredient?.name || '—'}</div>
                    <div className="pr-muted" style={{ fontSize: '11px' }}>
                      {mov.ingredient?.category || ''}
                    </div>
                  </td>
                  <td>
                    <code>{mov.movementType}</code>
                    {mov.adjustmentDirection && (
                      <div className="pr-muted" style={{ fontSize: '11px' }}>
                        ({mov.adjustmentDirection})
                      </div>
                    )}
                  </td>
                  <td>
                    <strong>{mov.quantity}</strong>
                  </td>
                  <td style={{ maxWidth: '220px', fontSize: '13px' }}>{mov.reason || '—'}</td>
                  <td>
                    <code style={{ fontSize: '11px', wordBreak: 'break-all' }}>
                      {mov.idempotencyKey}
                    </code>
                  </td>
                  <td style={{ fontSize: '12px' }}>
                    {mov.actor?.fullName || 'System'}
                    {mov.actor?.role ? ` (${mov.actor.role})` : ''}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {pagination.totalPages > 1 && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: '14px',
            gap: '10px',
            flexWrap: 'wrap',
          }}
        >
          <span className="pr-muted" style={{ fontSize: '13px' }}>
            Page {pagination.page} of {pagination.totalPages} ({pagination.totalItems} movements)
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              disabled={!pagination.hasPrevPage}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </button>
            <button
              type="button"
              className="pr-btn pr-btn--ghost pr-btn--sm"
              disabled={!pagination.hasNextPage}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
