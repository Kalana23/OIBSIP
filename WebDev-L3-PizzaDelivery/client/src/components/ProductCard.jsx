import { useState } from 'react';
import { Link } from 'react-router-dom';
import { formatCurrency, PIZZA_SIZES } from '../data/previewCatalog';

export function ProductCard({ item, onQuickAdd, onSelectDetail }) {
  const [sizeId, setSizeId] = useState('regular');
  const activeSize = PIZZA_SIZES.find((s) => s.id === sizeId) || PIZZA_SIZES[0];
  const displayPrice = item.isPizza
    ? item.basePricePaise + activeSize.priceDeltaPaise
    : item.basePricePaise;

  function handleAdd() {
    onQuickAdd(item, item.isPizza ? activeSize : null);
  }

  return (
    <article className="pr-product-card">
      <div className="pr-product-media">
        <img
          src={item.image}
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
              item.available ? 'pr-heat-badge--avail' : 'pr-heat-badge--out'
            }`}
          >
            {item.available ? 'Fresh to Order' : 'Out of Stock'}
          </span>
        </div>
      </div>

      <div className="pr-product-body">
        <div className="pr-product-title-row">
          <h3 className="pr-product-title">{item.name}</h3>
          <span className="pr-product-price">{formatCurrency(displayPrice)}</span>
        </div>

        <p className="pr-product-desc">{item.description}</p>

        <p className="pr-product-ingredients">{item.ingredientsSummary}</p>

        {item.isPizza && (
          <div className="pr-size-pills" role="group" aria-label={`Select size for ${item.name}`}>
            {PIZZA_SIZES.map((sz) => (
              <button
                key={sz.id}
                type="button"
                className={`pr-size-pill ${sizeId === sz.id ? 'pr-size-pill--active' : ''}`}
                aria-pressed={sizeId === sz.id}
                onClick={() => setSizeId(sz.id)}
              >
                {sz.shortLabel}
              </button>
            ))}
          </div>
        )}

        <div className="pr-product-actions">
          <button
            type="button"
            className="pr-btn pr-btn--primary pr-btn--sm"
            style={{ flex: 1 }}
            disabled={!item.available}
            onClick={handleAdd}
          >
            {item.available ? 'Add to Cart' : 'Unavailable'}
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
