import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useCart } from '../context/useCart';
import { formatCurrency } from '../utils/catalogAssets';

export function CartDrawer() {
  const {
    items,
    itemCount,
    subtotalPaise,
    totalPaise,
    hasLegacyPreviewItems,
    updatingKeys,
    cartNotice,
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
            <p className="pr-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
              Server-verified catalog pricing &bull; Non-binding until checkout
            </p>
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

        {hasLegacyPreviewItems && (
          <div
            role="alert"
            style={{
              marginTop: '12px',
              padding: '10px 12px',
              borderRadius: '8px',
              border: '1px solid rgba(255, 181, 71, 0.45)',
              background: 'rgba(255, 181, 71, 0.08)',
              fontSize: '12.5px',
              color: 'var(--pr-gold)',
            }}
          >
            One or more legacy preview items are in your cart. Please remove and reselect them from
            the live menu before checkout.
          </div>
        )}

        {cartNotice && (
          <div
            role="status"
            style={{
              marginTop: '10px',
              padding: '8px 12px',
              borderRadius: '8px',
              border: '1px solid rgba(215, 25, 32, 0.4)',
              background: 'rgba(215, 25, 32, 0.1)',
              fontSize: '12.5px',
              color: 'var(--pr-cream)',
            }}
          >
            {cartNotice}
          </div>
        )}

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
            <div style={{ flex: 1, marginTop: '8px', overflowY: 'auto' }}>
              {items.map((item) => {
                const isUpdating = Boolean(updatingKeys[item.cartKey]);
                return (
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
                          {formatCurrency(item.unitPricePaise * item.quantity, item.currency)}
                        </strong>
                      </div>
                      {item.isLegacyPreview && (
                        <p style={{ fontSize: '11.5px', color: 'var(--pr-gold)', marginTop: '2px' }}>
                          Legacy preview item — reselect from live menu
                        </p>
                      )}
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
                      {item.repriceError && (
                        <p style={{ fontSize: '11.5px', color: '#ff8a8a', marginTop: '4px' }}>
                          {item.repriceError}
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
                            disabled={isUpdating || item.isLegacyPreview}
                            onClick={() => updateQuantity(item.cartKey, item.quantity - 1)}
                          >
                            −
                          </button>
                          <span style={{ fontSize: '13px', fontWeight: 700 }}>
                            {isUpdating ? '…' : item.quantity}
                          </span>
                          <button
                            type="button"
                            className="pr-qty-btn"
                            aria-label={`Increase quantity for ${item.name}`}
                            disabled={isUpdating || item.isLegacyPreview || item.quantity >= 20}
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
                );
              })}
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
                <span className="pr-muted">Items Subtotal</span>
                <span>{formatCurrency(subtotalPaise)}</span>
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
                <span>Subtotal</span>
                <span>{formatCurrency(totalPaise)}</span>
              </div>
              <p className="pr-muted" style={{ fontSize: '12px' }}>
                Final totals and inventory reservations are confirmed server-side at checkout.
              </p>
              <div className="pr-action-stack" style={{ marginTop: '6px' }}>
                {hasLegacyPreviewItems ? (
                  <button type="button" className="pr-btn pr-btn--primary pr-btn--full" disabled>
                    Remove Legacy Items to Checkout
                  </button>
                ) : (
                  <Link
                    to="/checkout"
                    className="pr-btn pr-btn--primary pr-btn--full"
                    onClick={closeDrawer}
                  >
                    Proceed to Checkout
                  </Link>
                )}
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
