import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { useCart } from '../context/useCart';
import { AlertBanner } from '../components/AlertBanner';
import { formatCurrency } from '../utils/catalogAssets';

export function CheckoutPage() {
  const { user } = useAuth();
  const { items, subtotalPaise, totalPaise, hasLegacyPreviewItems } = useCart();

  const [customerName, setCustomerName] = useState((user && user.fullName) || '');
  const [phone, setPhone] = useState('');
  const [addressLine, setAddressLine] = useState('');
  const [city, setCity] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [notes, setNotes] = useState('');

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">PIZZA RUSH &bull; Checkout</span>
          <h1 className="pr-section-title">Delivery &amp; Payment Preview</h1>
          <p className="pr-section-subtitle">
            Structured delivery and order summary interface prepared for Phase 05 backend order
            creation and hosted payment gateway integration.
          </p>
        </div>
        <span className="pr-preview-tag">Preview Only — Real Transactions Disabled</span>
      </div>

      <AlertBanner variant="warning" title="Order & Payment Processing Not Yet Active">
        Backend order submission, inventory reservation transactions, and hosted Razorpay/Stripe
        payment verification are scheduled for Phase 05. This checkout screen operates strictly in
        preview mode—no payment details are collected and no real order is submitted.
      </AlertBanner>

      {hasLegacyPreviewItems && (
        <AlertBanner variant="error" title="Legacy Preview Items Cannot Proceed">
          Remove legacy preview items in your cart and reselect live products from the menu.
        </AlertBanner>
      )}

      {items.length === 0 ? (
        <div className="pr-glass-card pr-empty-state">
          <h2 style={{ fontSize: '22px', marginBottom: '8px' }}>No items selected for checkout</h2>
          <p className="pr-muted" style={{ marginBottom: '18px' }}>
            Add items from the live menu or pizza builder to inspect the checkout summary.
          </p>
          <Link to="/menu" className="pr-btn pr-btn--primary">
            Explore Menu
          </Link>
        </div>
      ) : (
        <div
          className="pr-builder-grid"
          style={{ gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 0.95fr)' }}
        >
          <form
            className="pr-glass-card pr-form"
            onSubmit={(e) => e.preventDefault()}
            aria-label="Preview delivery details"
          >
            <h2 style={{ fontSize: '20px' }}>1. Delivery Details</h2>

            <div className="pr-field">
              <label className="pr-label" htmlFor="checkout-name">
                Recipient Full Name
              </label>
              <input
                id="checkout-name"
                type="text"
                className="pr-input"
                placeholder="Alex Rivera"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
              />
            </div>

            <div className="pr-field">
              <label className="pr-label" htmlFor="checkout-phone">
                Contact Phone Number
              </label>
              <input
                id="checkout-phone"
                type="tel"
                className="pr-input"
                placeholder="+91 98765 43210"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </div>

            <div className="pr-field">
              <label className="pr-label" htmlFor="checkout-address">
                Street Address &amp; Apartment
              </label>
              <input
                id="checkout-address"
                type="text"
                className="pr-input"
                placeholder="House / Flat number, street, landmark"
                value={addressLine}
                onChange={(e) => setAddressLine(e.target.value)}
              />
            </div>

            <div className="pr-builder-options-grid">
              <div className="pr-field">
                <label className="pr-label" htmlFor="checkout-city">
                  City
                </label>
                <input
                  id="checkout-city"
                  type="text"
                  className="pr-input"
                  placeholder="Bengaluru"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                />
              </div>
              <div className="pr-field">
                <label className="pr-label" htmlFor="checkout-postal">
                  Postal Code
                </label>
                <input
                  id="checkout-postal"
                  type="text"
                  className="pr-input"
                  placeholder="560001"
                  value={postalCode}
                  onChange={(e) => setPostalCode(e.target.value)}
                />
              </div>
            </div>

            <div className="pr-field">
              <label className="pr-label" htmlFor="checkout-notes">
                Delivery &amp; Kitchen Notes (Optional)
              </label>
              <textarea
                id="checkout-notes"
                rows={3}
                className="pr-textarea"
                placeholder="Gate instructions or cutlery preferences..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            <div style={{ paddingTop: '12px', borderTop: '1px solid var(--pr-border)' }}>
              <h2 style={{ fontSize: '20px', marginBottom: '10px' }}>2. Payment Method</h2>
              <p className="pr-muted" style={{ fontSize: '13.5px' }}>
                For PCI security, PIZZA RUSH never collects raw card numbers or CVV directly in
                application forms. Approved hosted payment checkout (Razorpay/Stripe with server
                signature verification) will connect here in Phase 05.
              </p>
            </div>
          </form>

          <aside className="pr-glass-card" aria-label="Checkout order summary">
            <h2 style={{ fontSize: '20px', marginBottom: '16px' }}>Order Summary</h2>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '18px' }}>
              {items.map((item) => (
                <div
                  key={item.cartKey}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: '12px',
                    fontSize: '14px',
                    paddingBottom: '10px',
                    borderBottom: '1px solid var(--pr-border)',
                  }}
                >
                  <div>
                    <strong>
                      {item.quantity}× {item.name}
                    </strong>
                    {item.sizeLabel && (
                      <div className="pr-muted" style={{ fontSize: '12px' }}>
                        {item.sizeLabel}
                      </div>
                    )}
                  </div>
                  <span style={{ color: 'var(--pr-gold)', fontWeight: 700 }}>
                    {formatCurrency(item.unitPricePaise * item.quantity, item.currency)}
                  </span>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="pr-muted">Items Subtotal</span>
                <span>{formatCurrency(subtotalPaise)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="pr-muted">Taxes &amp; Delivery</span>
                <span className="pr-muted">Calculated in Phase 05</span>
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  paddingTop: '12px',
                  borderTop: '1px solid var(--pr-border)',
                  fontSize: '19px',
                  fontWeight: 700,
                  color: 'var(--pr-gold)',
                }}
              >
                <span>Subtotal</span>
                <span>{formatCurrency(totalPaise)}</span>
              </div>
            </div>

            <div className="pr-action-stack" style={{ marginTop: '22px' }}>
              <button type="button" className="pr-btn pr-btn--primary pr-btn--full" disabled>
                Checkout Preview — Payment APIs Pending
              </button>
              <Link to="/cart" className="pr-btn pr-btn--secondary pr-btn--full">
                Return to Cart
              </Link>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
