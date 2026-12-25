import { Link } from 'react-router-dom';
import { formatCurrency } from '../data/previewCatalog';

export function ProductCard({ item, onQuickAdd, onSelectDetail }) {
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
        <div className="pr-product-badges">
          {item.heatLevel && item.heatLevel !== 'None' ? (
            <span className="pr-heat-badge">{item.heatLevel}</span>
          ) : (
            <span />
          )}
          <span
            className="pr-heat-badge"
            style={{
              color: item.available ? '#4ade80' : '#fda4af',
              borderColor: item.available ? 'rgba(34, 197, 94, 0.35)' : 'rgba(225, 29, 46, 0.4)',
            }}
          >
            {item.available ? 'Available' : 'Out of Stock'}
          </span>
        </div>
      </div>

      <div className="pr-product-body">
        <div className="pr-product-title-row">
          <h3 className="pr-product-title">{item.name}</h3>
          <span className="pr-product-price">{formatCurrency(item.basePricePaise)}</span>
        </div>

        <p className="pr-product-desc">{item.description}</p>

        <p style={{ fontSize: '12px', color: 'var(--pr-subtle)' }}>{item.ingredientsSummary}</p>

        <div className="pr-product-actions">
          <button
            type="button"
            className="pr-btn pr-btn--primary pr-btn--sm"
            style={{ flex: 1 }}
            disabled={!item.available}
            onClick={() => onQuickAdd(item)}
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
