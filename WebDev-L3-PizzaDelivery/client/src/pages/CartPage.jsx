import { Link } from 'react-router-dom';
import { useCart } from '../context/useCart';
import { AlertBanner } from '../components/AlertBanner';
import { formatCurrency } from '../data/previewCatalog';

export function CartPage() {
  const {
    items,
    itemCount,
    subtotalPaise,
    deliveryFeePaise,
    totalPaise,
    updateQuantity,
    removeItem,
    clearCart,
  } = useCart();

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">PIZZA RUSH &bull; Order Bag</span>
          <h1 className="pr-section-title">Shopping Cart ({itemCount})</h1>
          <p className="pr-section-subtitle">
            Review your preview selections before continuing to the checkout preview.
          </p>
        </div>
        <span className="pr-preview-tag">Preview Cart Mode</span>
      </div>

      {items.length === 0 ? (
        <div className="pr-glass-card pr-empty-state">
          <h2 style={{ fontSize: '24px', marginBottom: '10px' }}>Your shopping cart is empty</h2>
          <p className="pr-muted" style={{ marginBottom: '22px' }}>
            Add a signature pizza from the menu or craft a custom pizza in our 3D layer builder.
          </p>
          <div className="pr-inline-actions" style={{ justifyContent: 'center' }}>
            <Link to="/menu" className="pr-btn pr-btn--primary">
              Explore Menu
            </Link>
            <Link to="/build-pizza" className="pr-btn pr-btn--secondary">
              Build Your Pizza
            </Link>
          </div>
        </div>
      ) : (
        <div className="pr-builder-grid" style={{ gridTemplateColumns: 'minmax(0, 1.35fr) minmax(0, 0.85fr)' }}>
          <section className="pr-glass-card" aria-label="Cart items">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '12px',
              }}
            >
              <h2 style={{ fontSize: '20px' }}>Items in Cart</h2>
              <button
                type="button"
                className="pr-btn pr-btn--ghost pr-btn--sm"
                onClick={clearCart}
              >
                Clear Cart
              </button>
            </div>

            {items.map((item) => (
              <div key={item.cartKey} className="pr-cart-item">
                <img src={item.image} alt={item.name} className="pr-cart-thumb" />
                <div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: '12px',
                      alignItems: 'flex-start',
                    }}
                  >
                    <div>
                      <strong style={{ fontSize: '16px', color: 'var(--pr-cream)' }}>
                        {item.name}
                      </strong>
                      {item.sizeLabel && (
                        <p className="pr-muted" style={{ fontSize: '13px' }}>
                          Size: {item.sizeLabel}
                        </p>
                      )}
                      {item.customizationSummary && (
                        <p className="pr-muted" style={{ fontSize: '12.5px', marginTop: '3px' }}>
                          {item.customizationSummary}
                        </p>
                      )}
                    </div>
                    <strong style={{ fontSize: '16px', color: 'var(--pr-gold)' }}>
                      {formatCurrency(item.unitPricePaise * item.quantity)}
                    </strong>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginTop: '12px',
                    }}
                  >
                    <div className="pr-qty-controls">
                      <button
                        type="button"
                        className="pr-qty-btn"
                        aria-label={`Decrease quantity for ${item.name}`}
                        onClick={() => updateQuantity(item.cartKey, item.quantity - 1)}
                      >
                        −
                      </button>
                      <span style={{ fontWeight: 700 }}>{item.quantity}</span>
                      <button
                        type="button"
                        className="pr-qty-btn"
                        aria-label={`Increase quantity for ${item.name}`}
                        onClick={() => updateQuantity(item.cartKey, item.quantity + 1)}
                      >
                        +
                      </button>
                    </div>
                    <button
                      type="button"
                      className="pr-btn pr-btn--ghost pr-btn--sm"
                      onClick={() => removeItem(item.cartKey)}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              </div>
            ))}

            <div className="pr-inline-actions">
              <Link to="/menu" className="pr-btn pr-btn--secondary">
                Continue Shopping
              </Link>
            </div>
          </section>

          <aside className="pr-glass-card" aria-label="Order summary">
            <h2 style={{ fontSize: '20px', marginBottom: '18px' }}>Order Summary</h2>

            <AlertBanner variant="info" title="Server Price Authority">
              Displayed totals use preview INR pricing. Authoritative pricing, taxes, and stock
              reservations are validated on the backend when order APIs launch.
            </AlertBanner>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="pr-muted">Items Subtotal</span>
                <span>{formatCurrency(subtotalPaise)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="pr-muted">Preview Delivery Charge</span>
                <span>{formatCurrency(deliveryFeePaise)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="pr-muted">Verified Discounts</span>
                <span className="pr-muted">None active</span>
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  paddingTop: '12px',
                  borderTop: '1px solid var(--pr-border)',
                  fontSize: '18px',
                  fontWeight: 700,
                  color: 'var(--pr-gold)',
                }}
              >
                <span>Estimated Total</span>
                <span>{formatCurrency(totalPaise)}</span>
              </div>
            </div>

            <div className="pr-action-stack" style={{ marginTop: '22px' }}>
              <Link to="/checkout" className="pr-btn pr-btn--primary pr-btn--full">
                Proceed to Checkout
              </Link>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
