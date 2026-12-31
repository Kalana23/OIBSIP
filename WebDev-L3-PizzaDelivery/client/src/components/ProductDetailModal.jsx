import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useCatalogClient } from '../context/useCatalogClient';
import { AlertBanner } from './AlertBanner';
import { formatCurrency, resolveProductImage } from '../utils/catalogAssets';

const MAX_CART_QUANTITY = 20;

export function ProductDetailModal({ item, onClose, onAddToCart }) {
  const catalogClient = useCatalogClient();
  const productId = item && item.id ? item.id : null;

  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sizeId, setSizeId] = useState('regular');
  const [quantity, setQuantity] = useState(1);

  useEffect(() => {
    if (!productId) {
      return undefined;
    }

    const controller = new AbortController();

    Promise.resolve()
      .then(() => {
        if (controller.signal.aborted) return null;
        setLoading(true);
        setError('');
        setDetail(null);
        setQuantity(1);
        return catalogClient.getPizzaById(productId, { signal: controller.signal });
      })
      .then((data) => {
        if (!data || controller.signal.aborted) return;
        setDetail(data);
        if (data && Array.isArray(data.sizeOptions) && data.sizeOptions.length > 0) {
          const firstAvail =
            data.sizeOptions.find((s) => s.isAvailable) || data.sizeOptions[0];
          setSizeId(firstAvail.id);
        }
      })
      .catch((err) => {
        if (err && err.name === 'AbortError') return;
        setError((err && err.message) || 'Unable to load product details right now.');
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [productId, catalogClient]);

  useEffect(() => {
    if (!productId) return undefined;
    function onKeyDown(e) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [productId, onClose]);

  if (!productId) return null;

  const activeData = detail;
  const isPizza = Boolean(activeData && (activeData.isPizza || activeData.itemKind === 'pizza'));
  const sizeOptions = activeData && Array.isArray(activeData.sizeOptions) ? activeData.sizeOptions : [];
  const selectedSize =
    sizeOptions.find((s) => s.id === sizeId) || sizeOptions[0] || null;

  const unitPricePaise = activeData
    ? isPizza && selectedSize && typeof selectedSize.price === 'number'
      ? selectedSize.price
      : activeData.basePrice
    : 0;

  const rawMaxOrderable = activeData
    ? isPizza && selectedSize
      ? selectedSize.maxOrderableQuantity
      : activeData.maxOrderableQuantity
    : 0;

  const isAvailable = Boolean(
    activeData &&
      !error &&
      activeData.isAvailable &&
      (!isPizza || (selectedSize && selectedSize.isAvailable))
  );

  const effectiveMaxQuantity = !isAvailable
    ? 0
    : typeof rawMaxOrderable === 'number'
      ? Math.max(0, Math.min(MAX_CART_QUANTITY, rawMaxOrderable))
      : MAX_CART_QUANTITY;

  const safeQty = effectiveMaxQuantity > 0 ? Math.min(quantity, effectiveMaxQuantity) : 1;
  const lineTotalPaise = unitPricePaise * safeQty;

  const imageSrc = activeData
    ? resolveProductImage(activeData.image, {
        itemKind: activeData.itemKind,
        category: activeData.category,
      })
    : resolveProductImage(item.image, {
        itemKind: item.itemKind,
        category: item.category,
      });

  function handleAdd() {
    if (!activeData || !isAvailable || effectiveMaxQuantity < 1) return;
    const recipeSummary =
      Array.isArray(activeData.recipe) && activeData.recipe.length > 0
        ? activeData.recipe
            .map((r) => r.name)
            .filter(Boolean)
            .join(' · ')
        : activeData.description;

    onAddToCart({
      itemType: 'catalog',
      cartKey: `catalog:${activeData.id}:${isPizza && selectedSize ? selectedSize.id : 'std'}`,
      productId: activeData.id,
      slug: activeData.slug,
      itemKind: activeData.itemKind,
      name: activeData.name,
      imageKey: activeData.image,
      image: imageSrc,
      sizeId: isPizza && selectedSize ? selectedSize.id : null,
      sizeLabel: isPizza && selectedSize ? selectedSize.label : null,
      customizationSummary: recipeSummary,
      unitPricePaise,
      currency: activeData.currency || 'INR',
      quantity: safeQty,
      inventoryTracked: Boolean(activeData.inventoryTracked),
      maxOrderableQuantity: rawMaxOrderable,
    });
    onClose();
  }

  return (
    <div
      className="pr-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="pr-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="product-modal-title"
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '20px',
          }}
        >
          <span className="pr-eyebrow" style={{ marginBottom: 0 }}>
            PIZZA RUSH &bull; Live Menu Details
          </span>
          <button
            type="button"
            className="pr-btn pr-btn--ghost pr-btn--sm"
            onClick={onClose}
            aria-label="Close product details"
          >
            Close
          </button>
        </div>

        {loading && (
          <div style={{ padding: '32px 0', textAlign: 'center' }} role="status">
            <p className="pr-muted">Loading live product details and availability...</p>
          </div>
        )}

        {!loading && error && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <AlertBanner variant="error" title="Product Unavailable">
              {error}
            </AlertBanner>
            <button type="button" className="pr-btn pr-btn--secondary" onClick={onClose}>
              Return to Menu
            </button>
          </div>
        )}

        {!loading && !error && activeData && (
          <div className="pr-modal-grid">
            <div style={{ borderRadius: 'var(--pr-radius-md)', overflow: 'hidden' }}>
              <img
                src={imageSrc}
                alt={activeData.name}
                style={{ width: '100%', aspectRatio: '1 / 1', objectFit: 'cover' }}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <h2 id="product-modal-title" style={{ fontSize: '24px' }}>
                {activeData.name}
              </h2>
              <p className="pr-muted" style={{ fontSize: '14px' }}>
                {activeData.description}
              </p>

              {Array.isArray(activeData.recipe) && activeData.recipe.length > 0 && (
                <div>
                  <p className="pr-label" style={{ marginBottom: '6px' }}>
                    Ingredients
                  </p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {activeData.recipe.map((r) => (
                      <span
                        key={r.ingredientId}
                        className={`pr-heat-badge ${
                          r.isAvailable ? 'pr-heat-badge--avail' : 'pr-heat-badge--out'
                        }`}
                      >
                        {r.name || 'Ingredient'}
                        {!r.isAvailable ? ' (Unavailable)' : ''}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {isPizza && sizeOptions.length > 0 && (
                <div>
                  <p className="pr-label" style={{ marginBottom: '8px' }}>
                    Select Size
                  </p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    {sizeOptions.map((sz) => (
                      <button
                        key={sz.id}
                        type="button"
                        className={`pr-chip ${sizeId === sz.id ? 'pr-chip--active' : ''}`}
                        disabled={!sz.isAvailable}
                        onClick={() => {
                          setSizeId(sz.id);
                          setQuantity(1);
                        }}
                      >
                        {sz.label} — {formatCurrency(sz.price, activeData.currency)}
                        {!sz.isAvailable ? ' (Out of stock)' : ''}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {!isPizza && !activeData.inventoryTracked && rawMaxOrderable === null && (
                <p className="pr-muted" style={{ fontSize: '12.5px' }}>
                  Prepared fresh to order (inventory untracked; max {MAX_CART_QUANTITY} per line).
                </p>
              )}

              {isAvailable && typeof rawMaxOrderable === 'number' && (
                <p className="pr-muted" style={{ fontSize: '12.5px' }}>
                  Available up to {Math.min(MAX_CART_QUANTITY, rawMaxOrderable)} per order (read-time
                  estimate).
                </p>
              )}

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span className="pr-label">Quantity</span>
                <div className="pr-qty-controls">
                  <button
                    type="button"
                    className="pr-qty-btn"
                    aria-label="Decrease quantity"
                    disabled={!isAvailable || safeQty <= 1}
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  >
                    −
                  </button>
                  <span style={{ fontWeight: 700, minWidth: '20px', textAlign: 'center' }}>
                    {safeQty}
                  </span>
                  <button
                    type="button"
                    className="pr-qty-btn"
                    aria-label="Increase quantity"
                    disabled={!isAvailable || safeQty >= effectiveMaxQuantity}
                    onClick={() => setQuantity((q) => Math.min(effectiveMaxQuantity, q + 1))}
                  >
                    +
                  </button>
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  paddingTop: '12px',
                  borderTop: '1px solid var(--pr-border)',
                }}
              >
                <span className="pr-muted" style={{ fontSize: '14px' }}>
                  Server-Verified Price
                </span>
                <strong
                  style={{
                    fontFamily: 'var(--pr-font-display)',
                    fontSize: '22px',
                    color: 'var(--pr-gold)',
                  }}
                >
                  {formatCurrency(lineTotalPaise, activeData.currency)}
                </strong>
              </div>

              <div className="pr-action-stack">
                <button
                  type="button"
                  className="pr-btn pr-btn--primary pr-btn--full"
                  disabled={!isAvailable}
                  onClick={handleAdd}
                >
                  {isAvailable
                    ? `Add to Cart — ${formatCurrency(lineTotalPaise, activeData.currency)}`
                    : 'Currently Out of Stock'}
                </button>
                {isPizza && (
                  <Link
                    to="/build-pizza"
                    className="pr-btn pr-btn--secondary pr-btn--full"
                    onClick={onClose}
                  >
                    Customize Layers in Pizza Builder
                  </Link>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
