import { Link } from 'react-router-dom';
import { VISUAL_ASSETS } from '../data/previewCatalog';

export function OffersPage() {
  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">PIZZA RUSH &bull; Promotions</span>
          <h1 className="pr-section-title">Offers &amp; Combos</h1>
          <p className="pr-section-subtitle">
            Verified bundle pricing and server-validated promotional codes will appear here once
            promotional APIs are launched.
          </p>
        </div>
        <span className="pr-preview-tag">No Active Live Discounts</span>
      </div>

      <div className="pr-split-banner">
        <div>
          <span className="pr-preview-tag" style={{ marginBottom: '14px' }}>
            Development Preview State
          </span>
          <h2 style={{ fontSize: '28px', marginBottom: '12px' }}>
            Transparent Pricing, Zero Fabricated Discounts
          </h2>
          <p className="pr-muted" style={{ marginBottom: '22px' }}>
            Because promotional validation and checkout services are scheduled for the next phase,
            no simulated coupon codes or fake percentage-off banners are active. Explore the
            interactive menu or craft your own custom pizza below.
          </p>
          <div className="pr-inline-actions">
            <Link to="/menu" className="pr-btn pr-btn--primary">
              Explore Menu
            </Link>
            <Link to="/build-pizza" className="pr-btn pr-btn--secondary">
              Build Your Pizza
            </Link>
          </div>
        </div>

        <div className="pr-split-media">
          <img
            src={VISUAL_ASSETS.spicyChicken}
            alt="Signature peri-peri grilled chicken pizza on dark stone"
            loading="lazy"
          />
        </div>
      </div>
    </div>
  );
}
