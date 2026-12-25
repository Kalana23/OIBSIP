import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatCurrency, PIZZA_SIZES } from '../data/previewCatalog';

export function ProductDetailModal({ item, onClose, onAddToCart }) {
  const [sizeId, setSizeId] = useState('regular');
  const [quantity, setQuantity] = useState(1);

  useEffect(() => {
    if (!item) return undefined;
    function onKeyDown(e) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [item, onClose]);

  if (!item) return null;

  const selectedSize = PIZZA_SIZES.find((s) => s.id === sizeId) || PIZZA_SIZES[0];
  const unitPricePaise = item.isPizza
    ? item.basePricePaise + selectedSize.priceDeltaPaise
    : item.basePricePaise;
  const lineTotalPaise = unitPricePaise * quantity;

  function handleAdd() {
    onAddToCart({
      cartKey: `${item.id}:${item.isPizza ? selectedSize.id : 'std'}`,
      productId: item.id,
      name: item.name,
      image: item.image,
      sizeLabel: item.isPizza ? selectedSize.label : null,
      customizationSummary: item.ingredientsSummary,
      unitPricePaise,
      quantity,
      isPreviewItem: true,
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
          <span className="pr-preview-tag">Preview Catalog Item</span>
          <button
            type="button"
            className="pr-btn pr-btn--ghost pr-btn--sm"
            onClick={onClose}
            aria-label="Close product details"
          >
            Close
          </button>
        </div>

        <div className="pr-modal-grid">
          <div style={{ borderRadius: 'var(--pr-radius-md)', overflow: 'hidden' }}>
            <img
              src={item.image}
              alt={item.name}
              style={{ width: '100%', aspectRatio: '1 / 1', objectFit: 'cover' }}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <h2 id="product-modal-title" style={{ fontSize: '24px' }}>
              {item.name}
            </h2>
            <p className="pr-muted" style={{ fontSize: '14px' }}>
              {item.description}
            </p>
            <p style={{ fontSize: '12.5px', color: 'var(--pr-gold)' }}>
              {item.ingredientsSummary}
            </p>

            {item.isPizza && (
              <div>
                <p className="pr-label" style={{ marginBottom: '8px' }}>
                  Select Size
                </p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {PIZZA_SIZES.map((sz) => (
                    <button
                      key={sz.id}
                      type="button"
                      className={`pr-chip ${sizeId === sz.id ? 'pr-chip--active' : ''}`}
                      onClick={() => setSizeId(sz.id)}
                    >
                      {sz.label}
                      {sz.priceDeltaPaise > 0 ? ` (+${formatCurrency(sz.priceDeltaPaise)})` : ''}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span className="pr-label">Quantity</span>
              <div className="pr-qty-controls">
                <button
                  type="button"
                  className="pr-qty-btn"
                  aria-label="Decrease quantity"
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                >
                  −
                </button>
                <span style={{ fontWeight: 700, minWidth: '20px', textAlign: 'center' }}>
                  {quantity}
                </span>
                <button
                  type="button"
                  className="pr-qty-btn"
                  aria-label="Increase quantity"
                  onClick={() => setQuantity((q) => Math.min(20, q + 1))}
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
                Estimated Total
              </span>
              <strong
                style={{
                  fontFamily: 'var(--pr-font-display)',
                  fontSize: '22px',
                  color: 'var(--pr-gold)',
                }}
              >
                {formatCurrency(lineTotalPaise)}
              </strong>
            </div>

            <div className="pr-action-stack">
              <button
                type="button"
                className="pr-btn pr-btn--primary pr-btn--full"
                disabled={!item.available}
                onClick={handleAdd}
              >
                {item.available
                  ? `Add to Cart — ${formatCurrency(lineTotalPaise)}`
                  : 'Currently Out of Stock'}
              </button>
              {item.isPizza && (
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
      </div>
    </div>
  );
}
