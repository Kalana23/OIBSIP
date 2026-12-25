import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useCart } from '../context/useCart';
import { formatCurrency } from '../data/previewCatalog';

export function CartDrawer() {
  const {
    items,
    itemCount,
    subtotalPaise,
    deliveryFeePaise,
    totalPaise,
    drawerOpen,
    closeDrawer,
    updateQuantity,
    removeItem,
  } = useCart();

  useEffect(() => {
    if (!drawerOpen) return undefined;
    function onKeyDown(e) {
      if (e.key === 'Escape') closeDrawer();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen, closeDrawer]);

  if (!drawerOpen) {
    return null;
  }

  return (
    <div
      className="pr-drawer-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeDrawer();
      }}
    >
      <aside
        className="pr-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cart-drawer-title"
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingBottom: '16px',
            borderBottom: '1px solid var(--pr-border)',
          }}
        >
          <div>
            <h2 id="cart-drawer-title" style={{ fontSize: '20px' }}>
              Your Order ({itemCount})
            </h2>
            <span className="pr-preview-tag" style={{ marginTop: '6px' }}>
              Preview Cart
            </span>
          </div>
          <button
            type="button"
            className="pr-btn pr-btn--ghost pr-btn--sm"
            onClick={closeDrawer}
            aria-label="Close shopping cart"
          >
            Close
          </button>
        </div>

        {items.length === 0 ? (
          <div className="pr-empty-state" style={{ margin: 'auto 0' }}>
            <h3 style={{ marginBottom: '8px' }}>Your cart is empty</h3>
            <p className="pr-muted" style={{ fontSize: '14px', marginBottom: '20px' }}>
              Explore our signature stone-baked pizzas or craft your own custom creation.
            </p>
            <div className="pr-action-stack">
              <Link to="/menu" className="pr-btn pr-btn--primary" onClick={closeDrawer}>
                Explore Menu
              </Link>
              <Link to="/build-pizza" className="pr-btn pr-btn--secondary" onClick={closeDrawer}>
                Build Your Pizza
              </Link>
            </div>
          </div>
        ) : (
          <>
            <div style={{ flex: 1, marginTop: '8px' }}>
              {items.map((item) => (
                <div key={item.cartKey} className="pr-cart-item">
                  <img src={item.image} alt={item.name} className="pr-cart-thumb" />
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: '8px',
                        alignItems: 'flex-start',
                      }}
                    >
                      <strong style={{ fontSize: '14px', color: 'var(--pr-cream)' }}>
                        {item.name}
                      </strong>
                      <strong style={{ fontSize: '14px', color: 'var(--pr-gold)' }}>
                        {formatCurrency(item.unitPricePaise * item.quantity)}
                      </strong>
                    </div>
                    {item.sizeLabel && (
                      <p className="pr-muted" style={{ fontSize: '12px', marginTop: '2px' }}>
                        Size: {item.sizeLabel}
                      </p>
                    )}
                    {item.customizationSummary && (
                      <p className="pr-muted" style={{ fontSize: '12px', marginTop: '2px' }}>
                        {item.customizationSummary}
                      </p>
                    )}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        marginTop: '10px',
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
                        <span style={{ fontSize: '13px', fontWeight: 700 }}>{item.quantity}</span>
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
            </div>

            <div
              style={{
                paddingTop: '16px',
                borderTop: '1px solid var(--pr-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '14px' }}>
                <span className="pr-muted">Subtotal</span>
                <span>{formatCurrency(subtotalPaise)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '14px' }}>
                <span className="pr-muted">Preview Delivery Charge</span>
                <span>{formatCurrency(deliveryFeePaise)}</span>
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: '17px',
                  fontWeight: 700,
                  color: 'var(--pr-gold)',
                }}
              >
                <span>Estimated Total</span>
                <span>{formatCurrency(totalPaise)}</span>
              </div>
              <p className="pr-muted" style={{ fontSize: '12px' }}>
                Final order totals are validated server-side when checkout APIs launch.
              </p>
              <div className="pr-action-stack" style={{ marginTop: '6px' }}>
                <Link
                  to="/checkout"
                  className="pr-btn pr-btn--primary pr-btn--full"
                  onClick={closeDrawer}
                >
                  Proceed to Checkout
                </Link>
                <Link
                  to="/cart"
                  className="pr-btn pr-btn--secondary pr-btn--full"
                  onClick={closeDrawer}
                >
                  View Full Cart
                </Link>
              </div>
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
