import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertBanner } from '../components/AlertBanner';
import { ORDER_TRACKING_STAGES } from '../data/previewCatalog';

export function TrackOrderPage() {
  const [orderNumber, setOrderNumber] = useState('');
  const [lookupAttempted, setLookupAttempted] = useState(false);

  function handleLookup(e) {
    e.preventDefault();
    if (!orderNumber.trim()) return;
    setLookupAttempted(true);
  }

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">PIZZA RUSH &bull; Live Fulfillment</span>
          <h1 className="pr-section-title">Track Your Order</h1>
          <p className="pr-section-subtitle">
            Follow verified fulfillment milestones from payment confirmation through stone-oven
            baking to doorstep delivery.
          </p>
        </div>
        <span className="pr-preview-tag">Backend Order APIs Pending</span>
      </div>

      <section className="pr-glass-card" aria-labelledby="track-lookup-heading">
        <h2 id="track-lookup-heading" style={{ fontSize: '20px', marginBottom: '12px' }}>
          Order Lookup
        </h2>
        <form
          onSubmit={handleLookup}
          style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', maxWidth: '560px' }}
        >
          <label htmlFor="track-order-input" className="sr-only">
            Order Number
          </label>
          <input
            id="track-order-input"
            type="text"
            className="pr-input"
            style={{ flex: '1 1 240px' }}
            placeholder="Enter order reference (e.g., PR-2026-0001)"
            value={orderNumber}
            onChange={(e) => {
              setOrderNumber(e.target.value);
              setLookupAttempted(false);
            }}
          />
          <button type="submit" className="pr-btn pr-btn--primary">
            Check Status
          </button>
        </form>

        {lookupAttempted && (
          <div style={{ marginTop: '18px' }}>
            <AlertBanner variant="info" title="Live Order Tracking Service Not Yet Connected">
              Live status lookups, delivery timelines, and real courier updates will connect to the
              order fulfillment API in the upcoming order-management phase. PIZZA RUSH does not
              simulate fake live driver movement or synthetic order statuses.
            </AlertBanner>
          </div>
        )}

        <div style={{ marginTop: '28px' }}>
          <h3 style={{ fontSize: '15px', color: 'var(--pr-muted)', marginBottom: '6px' }}>
            Supported Fulfillment Stages (Aligned with Order Model)
          </h3>
          <div className="pr-timeline">
            {ORDER_TRACKING_STAGES.map((stage, idx) => (
              <div key={stage.id} className="pr-timeline-step">
                <div className="pr-step-num">STAGE 0{idx + 1}</div>
                <h4 style={{ fontSize: '16px', marginBottom: '6px' }}>{stage.label}</h4>
                <p className="pr-muted" style={{ fontSize: '13px' }}>
                  {stage.description}
                </p>
              </div>
            ))}
          </div>
        </div>

        <div className="pr-inline-actions">
          <Link to="/menu" className="pr-btn pr-btn--secondary">
            Explore Menu
          </Link>
          <Link to="/account" className="pr-btn pr-btn--ghost">
            View My Account
          </Link>
        </div>
      </section>
    </div>
  );
}
