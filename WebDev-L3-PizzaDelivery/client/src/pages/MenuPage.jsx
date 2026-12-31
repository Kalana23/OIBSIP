import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useCart } from '../context/useCart';
import { useCatalogClient } from '../context/useCatalogClient';
import { useToast } from '../context/useToast';
import { ProductCard } from '../components/ProductCard';
import { ProductDetailModal } from '../components/ProductDetailModal';
import { AlertBanner } from '../components/AlertBanner';
import { buildCatalogCartKey } from '../utils/cartKeys';
import { resolveProductImage } from '../utils/catalogAssets';

const PAGE_LIMIT = 12;
const SEARCH_DEBOUNCE_MS = 280;

export function MenuPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialCategory = searchParams.get('category') || 'all';

  const catalogClient = useCatalogClient();
  const { addItem, openDrawer } = useCart();
  const { pushToast } = useToast();

  const [meta, setMeta] = useState(null);
  const [activeCategory, setActiveCategory] = useState(initialCategory);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [heatLevel, setHeatLevel] = useState('all');
  const [featuredOnly, setFeaturedOnly] = useState(false);
  const [includeUnavailable, setIncludeUnavailable] = useState(true);
  const [sortBy, setSortBy] = useState('featured');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: PAGE_LIMIT,
    totalItems: 0,
    totalPages: 0,
    hasNextPage: false,
    hasPrevPage: false,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retryTick, setRetryTick] = useState(0);
  const [selectedProduct, setSelectedProduct] = useState(null);

  const requestSeqRef = useRef(0);

  // Debounce text search before hitting GET /api/pizzas
  useEffect(() => {
    const trimmed = searchInput.trim().slice(0, 80);
    if (trimmed === debouncedSearch) return undefined;
    const timer = setTimeout(() => {
      setDebouncedSearch(trimmed);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput, debouncedSearch]);

  // Load canonical server-owned catalog metadata
  useEffect(() => {
    const controller = new AbortController();
    catalogClient
      .getCatalogMeta({ signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setMeta(data);
      })
      .catch(() => {
        // Non-fatal: main list fetch handles user-facing error banner
      });
    return () => controller.abort();
  }, [catalogClient]);

  // Fetch server-filtered, sorted, paginated catalog items with latest-request-wins guard
  useEffect(() => {
    const controller = new AbortController();
    const seq = ++requestSeqRef.current;

    Promise.resolve()
      .then(() => {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return null;
        setLoading(true);
        setError('');
        return catalogClient.listPizzas(
          {
            category: activeCategory,
            search: debouncedSearch,
            featured: featuredOnly ? true : undefined,
            heatLevel: heatLevel !== 'all' ? heatLevel : undefined,
            sort: sortBy,
            includeUnavailable,
            page,
            limit: PAGE_LIMIT,
          },
          { signal: controller.signal }
        );
      })
      .then((data) => {
        if (!data || controller.signal.aborted || seq !== requestSeqRef.current) return;
        setItems(Array.isArray(data && data.items) ? data.items : []);
        if (data && data.pagination) {
          setPagination(data.pagination);
        }
      })
      .catch((err) => {
        if (err && err.name === 'AbortError') return;
        if (seq !== requestSeqRef.current) return;
        setError((err && err.message) || 'Unable to load menu items right now. Please try again.');
        setItems([]);
      })
      .finally(() => {
        if (!controller.signal.aborted && seq === requestSeqRef.current) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [
    catalogClient,
    activeCategory,
    debouncedSearch,
    featuredOnly,
    heatLevel,
    sortBy,
    includeUnavailable,
    page,
    retryTick,
  ]);

  function selectCategory(categoryId) {
    setActiveCategory(categoryId);
    setPage(1);
    if (categoryId === 'all') {
      setSearchParams({});
    } else {
      setSearchParams({ category: categoryId });
    }
  }

  function resetAllFilters() {
    setSearchInput('');
    setDebouncedSearch('');
    setHeatLevel('all');
    setFeaturedOnly(false);
    setIncludeUnavailable(true);
    setSortBy('featured');
    selectCategory('all');
  }

  function handleQuickAdd(item, selectedSize = null) {
    const isPizza = Boolean(item.isPizza || item.itemKind === 'pizza');
    const sizeId = isPizza && selectedSize ? selectedSize.id : null;
    const sizeLabel = isPizza && selectedSize ? selectedSize.label : null;
    const unitPricePaise =
      isPizza && selectedSize && typeof selectedSize.price === 'number'
        ? selectedSize.price
        : item.basePrice;
    const maxOrderableQuantity =
      isPizza && selectedSize ? selectedSize.maxOrderableQuantity : item.maxOrderableQuantity;

    addItem({
      itemType: 'catalog',
      cartKey: buildCatalogCartKey(item.id, sizeId),
      productId: item.id,
      slug: item.slug,
      itemKind: item.itemKind,
      name: item.name,
      imageKey: item.image,
      image: resolveProductImage(item.image, { itemKind: item.itemKind, category: item.category }),
      sizeId,
      sizeLabel,
      customizationSummary: item.description,
      unitPricePaise,
      currency: item.currency || 'INR',
      quantity: 1,
      inventoryTracked: Boolean(item.inventoryTracked),
      maxOrderableQuantity,
    });
    pushToast({
      title: 'Added to Cart',
      message: `${item.name}${sizeLabel ? ` (${sizeLabel})` : ''} added to your order.`,
      variant: 'success',
    });
    openDrawer();
  }

  const categoryTabs = [
    { id: 'all', label: 'All Items' },
    ...(meta && Array.isArray(meta.categories) ? meta.categories : []),
  ];
  const heatOptions = (meta && Array.isArray(meta.heatLevels) && meta.heatLevels) || [
    'None',
    'Mild',
    'Medium',
    'Hot',
    'Extra Hot',
  ];

  const hasActiveFilters =
    activeCategory !== 'all' ||
    Boolean(debouncedSearch) ||
    heatLevel !== 'all' ||
    featuredOnly ||
    !includeUnavailable;

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">PIZZA RUSH &bull; Live Menu</span>
          <h1 className="pr-section-title">Signature Pizzas &amp; Pairings</h1>
          <p className="pr-section-subtitle">
            Explore handcrafted pizzas, oven-baked sides, chilled drinks, and desserts with live
            kitchen availability and server-verified INR pricing.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <Link to="/build-pizza" className="pr-btn pr-btn--primary pr-btn--sm">
            Build Custom Pizza
          </Link>
        </div>
      </div>

      <div className="pr-filter-bar">
        <div style={{ flex: '1 1 260px', maxWidth: '380px' }}>
          <label htmlFor="menu-search" className="sr-only">
            Search pizzas or ingredients
          </label>
          <input
            id="menu-search"
            type="search"
            maxLength={80}
            className="pr-input"
            placeholder="Search pizzas, toppings, or sides..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <label htmlFor="menu-heat" className="sr-only">
            Filter by heat level
          </label>
          <select
            id="menu-heat"
            className="pr-select"
            style={{ width: 'auto' }}
            value={heatLevel}
            onChange={(e) => {
              setHeatLevel(e.target.value);
              setPage(1);
            }}
          >
            <option value="all">All Heat Levels</option>
            {heatOptions.map((lvl) => (
              <option key={lvl} value={lvl}>
                Heat: {lvl}
              </option>
            ))}
          </select>

          <label htmlFor="menu-sort" className="pr-muted" style={{ fontSize: '13px' }}>
            Sort by
          </label>
          <select
            id="menu-sort"
            className="pr-select"
            style={{ width: 'auto' }}
            value={sortBy}
            onChange={(e) => {
              setSortBy(e.target.value);
              setPage(1);
            }}
          >
            <option value="featured">Featured</option>
            <option value="price_asc">Price: Low to High</option>
            <option value="price_desc">Price: High to Low</option>
            <option value="name">Name (A–Z)</option>
          </select>

          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '13px',
              color: 'var(--pr-cream)',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={featuredOnly}
              onChange={(e) => {
                setFeaturedOnly(e.target.checked);
                setPage(1);
              }}
            />
            Featured only
          </label>

          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '13px',
              color: 'var(--pr-cream)',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={!includeUnavailable}
              onChange={(e) => {
                setIncludeUnavailable(!e.target.checked);
                setPage(1);
              }}
            />
            Available only
          </label>
        </div>
      </div>

      <div className="pr-chip-row" role="tablist" aria-label="Menu categories">
        {categoryTabs.map((cat) => (
          <button
            key={cat.id}
            type="button"
            role="tab"
            aria-selected={activeCategory === cat.id}
            className={`pr-chip ${activeCategory === cat.id ? 'pr-chip--active' : ''}`}
            onClick={() => selectCategory(cat.id)}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="pr-product-grid" aria-busy="true" role="status">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="pr-glass-card" style={{ minHeight: '300px', opacity: 0.45 }}>
              <p className="pr-muted">Loading menu items...</p>
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="pr-glass-card pr-empty-state">
          <AlertBanner variant="error" title="Could Not Load Menu">
            {error}
          </AlertBanner>
          <button
            type="button"
            className="pr-btn pr-btn--secondary"
            onClick={() => setRetryTick((t) => t + 1)}
          >
            Try Again
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="pr-glass-card pr-empty-state">
          <h2 style={{ fontSize: '22px', marginBottom: '8px' }}>
            {hasActiveFilters ? 'No matching menu items' : 'Menu catalog is currently empty'}
          </h2>
          <p className="pr-muted" style={{ marginBottom: '18px' }}>
            {hasActiveFilters
              ? 'Try clearing your search term or resetting your filters.'
              : 'No active menu items are currently published in the connected database.'}
          </p>
          {hasActiveFilters ? (
            <button type="button" className="pr-btn pr-btn--secondary" onClick={resetAllFilters}>
              Reset Filters
            </button>
          ) : (
            <Link to="/build-pizza" className="pr-btn pr-btn--primary">
              Open Pizza Studio
            </Link>
          )}
        </div>
      ) : (
        <>
          <div className="pr-product-grid">
            {items.map((item) => (
              <ProductCard
                key={item.id}
                item={item}
                onQuickAdd={handleQuickAdd}
                onSelectDetail={setSelectedProduct}
              />
            ))}
          </div>

          {pagination.totalPages > 1 && (
            <nav
              aria-label="Menu pagination"
              style={{
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                gap: '12px',
                marginTop: '28px',
              }}
            >
              <button
                type="button"
                className="pr-btn pr-btn--secondary pr-btn--sm"
                disabled={!pagination.hasPrevPage}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </button>
              <span className="pr-muted" style={{ fontSize: '13.5px' }}>
                Page {pagination.page} of {pagination.totalPages} ({pagination.totalItems} items)
              </span>
              <button
                type="button"
                className="pr-btn pr-btn--secondary pr-btn--sm"
                disabled={!pagination.hasNextPage}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </button>
            </nav>
          )}
        </>
      )}

      <ProductDetailModal
        item={selectedProduct}
        onClose={() => setSelectedProduct(null)}
        onAddToCart={(cartItem) => {
          addItem(cartItem);
          pushToast({
            title: 'Added to Cart',
            message: `${cartItem.name} added to your order.`,
            variant: 'success',
          });
          openDrawer();
        }}
      />
    </div>
  );
}
