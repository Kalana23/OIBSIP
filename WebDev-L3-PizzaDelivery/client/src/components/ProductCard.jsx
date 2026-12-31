import { useState } from 'react';
import { Link } from 'react-router-dom';
import { formatCurrency, resolveProductImage } from '../utils/catalogAssets';

export function ProductCard({ item, onQuickAdd, onSelectDetail }) {
  const isPizza = Boolean(item.isPizza || item.itemKind === 'pizza');
  const sizeOptions = Array.isArray(item.sizeOptions) ? item.sizeOptions : [];

  const firstAvailableSize = sizeOptions.find((s) => s.isAvailable !== false) || sizeOptions[0] || null;
  const [selectedSizeId, setSelectedSizeId] = useState(
    (firstAvailableSize && firstAvailableSize.id) || 'regular'
  );

  const activeSize =
    sizeOptions.find((s) => s.id === selectedSizeId) || firstAvailableSize || null;

  const displayPrice =
    isPizza && activeSize && typeof activeSize.price === 'number'
      ? activeSize.price
      : Number(item.basePrice) || 0;

  const selectedSizeAvailable = isPizza
    ? Boolean(item.isAvailable && activeSize && activeSize.isAvailable !== false)
    : Boolean(item.isAvailable);

  const effectiveMaxQty =
    isPizza && activeSize && typeof activeSize.maxOrderableQuantity === 'number'
      ? activeSize.maxOrderableQuantity
      : item.maxOrderableQuantity;

  const isLowAvailability =
    selectedSizeAvailable &&
    item.inventoryTracked &&
    typeof effectiveMaxQty === 'number' &&
    effectiveMaxQty > 0 &&
    effectiveMaxQty <= 3;

  const imageSrc = resolveProductImage(item.image, {
    itemKind: item.itemKind,
    category: item.category,
  });

  const tagsSummary =
    Array.isArray(item.tags) && item.tags.length > 0
      ? item.tags.map((t) => t.replace(/-/g, ' ')).join(' · ')
      : item.category;

  function handleAdd() {
    if (!selectedSizeAvailable) return;
    onQuickAdd(item, isPizza ? activeSize : null);
  }

  return (
    <article className="pr-product-card">
      <div className="pr-product-media">
        <img
          src={imageSrc}
          alt={item.name}
          className="pr-product-img"
          loading="lazy"
          decoding="async"
        />
        <div className="pr-product-media-fade" aria-hidden="true" />
        <div className="pr-product-badges">
          {item.heatLevel && item.heatLevel !== 'None' ? (
            <span className="pr-heat-badge pr-heat-badge--fire">{item.heatLevel}</span>
          ) : (
            <span />
          )}
          <span
            className={`pr-heat-badge ${
              !selectedSizeAvailable
                ? 'pr-heat-badge--out'
                : isLowAvailability
                  ? 'pr-heat-badge--fire'
                  : 'pr-heat-badge--avail'
            }`}
          >
            {!selectedSizeAvailable
              ? 'Out of Stock'
              : isLowAvailability
                ? `Only ${effectiveMaxQty} Left`
                : 'Fresh to Order'}
          </span>
        </div>
      </div>

      <div className="pr-product-body">
        <div className="pr-product-title-row">
          <h3 className="pr-product-title">{item.name}</h3>
          <span className="pr-product-price">{formatCurrency(displayPrice, item.currency)}</span>
        </div>

        <p className="pr-product-desc">{item.description}</p>

        <p className="pr-product-ingredients" style={{ textTransform: 'capitalize' }}>
          {tagsSummary}
        </p>

        {isPizza && sizeOptions.length > 0 && (
          <div className="pr-size-pills" role="group" aria-label={`Select size for ${item.name}`}>
            {sizeOptions.map((sz) => {
              const szAvailable = sz.isAvailable !== false && item.isAvailable !== false;
              return (
                <button
                  key={sz.id}
                  type="button"
                  className={`pr-size-pill ${
                    activeSize && activeSize.id === sz.id ? 'pr-size-pill--active' : ''
                  }`}
                  aria-pressed={Boolean(activeSize && activeSize.id === sz.id)}
                  disabled={!szAvailable}
                  onClick={() => setSelectedSizeId(sz.id)}
                >
                  {sz.shortLabel}
                </button>
              );
            })}
          </div>
        )}

        <div className="pr-product-actions">
          <button
            type="button"
            className="pr-btn pr-btn--primary pr-btn--sm"
            style={{ flex: 1 }}
            disabled={!selectedSizeAvailable}
            onClick={handleAdd}
          >
            {selectedSizeAvailable ? 'Add to Cart' : 'Unavailable'}
          </button>

          {onSelectDetail ? (
            <button
              type="button"
              className="pr-btn pr-btn--secondary pr-btn--sm"
              onClick={() => onSelectDetail(item)}
            >
              Details
            </button>
          ) : (
            <Link to="/build-pizza" className="pr-btn pr-btn--secondary pr-btn--sm">
              Customize
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}
