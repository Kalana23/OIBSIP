import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useCart } from '../context/useCart';
import { useToast } from '../context/useToast';
import { ProductCard } from '../components/ProductCard';
import { ProductDetailModal } from '../components/ProductDetailModal';
import {
  PREVIEW_CATEGORIES,
  PREVIEW_MENU_ITEMS,
  VISUAL_ASSETS,
} from '../data/previewCatalog';

export function HomePage() {
  const { addItem, openDrawer } = useCart();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const [tilt, setTilt] = useState({ rx: 0, ry: 0 });
  const [selectedProduct, setSelectedProduct] = useState(null);

  const featuredPizzas = PREVIEW_MENU_ITEMS.filter((item) => item.featured);
  const browseCategories = PREVIEW_CATEGORIES.filter((cat) => cat.id !== 'all');

  function handleHeroPointerMove(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width - 0.5;
    const py = (e.clientY - rect.top) / rect.height - 0.5;
    setTilt({ rx: -py * 8, ry: px * 10 });
  }

  function handleQuickAdd(item) {
    addItem({
      cartKey: `${item.id}:regular`,
      productId: item.id,
      name: item.name,
      image: item.image,
      sizeLabel: item.isPizza ? 'Regular (9")' : null,
      customizationSummary: item.ingredientsSummary,
      unitPricePaise: item.basePricePaise,
      quantity: 1,
      isPreviewItem: true,
    });
    pushToast({
      title: 'Added to Preview Cart',
      message: `${item.name} is ready in your order.`,
      variant: 'success',
    });
    openDrawer();
  }

  return (
    <div>
      {/* A. CINEMATIC 3D HERO */}
      <section className="pr-hero-wrap" aria-labelledby="hero-heading">
        <div className="pr-hero-ambient" aria-hidden="true" />
        <div className="pr-container">
          <div className="pr-hero-grid">
            <div>
              <span className="pr-eyebrow">PIZZA RUSH &bull; FUTURE EDITION</span>
              <h1 id="hero-heading" className="pr-hero-title">
                CRAVING SOMETHING <span className="pr-hero-title-accent">EPIC?</span>
              </h1>
              <p className="pr-hero-lead">
                Handcrafted pizzas. Bold flavors. Delivered hot.
              </p>

              <div className="pr-hero-cta-row">
                <Link to="/menu" className="pr-btn pr-btn--primary">
                  Explore Menu
                </Link>
                <Link to="/build-pizza" className="pr-btn pr-btn--secondary">
                  Build Your Pizza
                </Link>
              </div>

              <div className="pr-hero-pillars" aria-label="Culinary standards">
                <span>72-Hour Fermented Sourdough</span>
                <span>Volcanic Stone-Deck Bake</span>
                <span>Custom 5-Layer Pizza Studio</span>
              </div>
            </div>

            <div
              className="pr-hero-stage"
              onMouseMove={handleHeroPointerMove}
              onMouseLeave={() => setTilt({ rx: 0, ry: 0 })}
            >
              <div
                className="pr-hero-pizza-frame"
                style={{
                  transform: `rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)`,
                }}
              >
                <img
                  src={VISUAL_ASSETS.heroPizza}
                  alt="Floating artisan pepperoni and molten mozzarella pizza with fresh basil under warm oven rim lighting"
                  className="pr-hero-pizza-img"
                  fetchPriority="high"
                />
                <div className="pr-hero-float-chip">
                  <div>
                    <strong>Inferno Cupped Pepperoni</strong>
                    <span>Stone-baked signature preview</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* B. PIZZA CATEGORIES */}
      <section className="pr-section" aria-labelledby="categories-heading">
        <div className="pr-container">
          <div className="pr-section-head">
            <div>
              <span className="pr-eyebrow">Browse by Craving</span>
              <h2 id="categories-heading" className="pr-section-title">
                Curated Categories
              </h2>
            </div>
            <span className="pr-preview-tag">Preview Catalog</span>
          </div>

          <div className="pr-cat-grid">
            {browseCategories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                className="pr-cat-card"
                onClick={() => navigate(`/menu?category=${cat.id}`)}
              >
                <span className="pr-cat-card-title">{cat.label}</span>
                <span className="pr-cat-card-desc">{cat.description}</span>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* C. FEATURED PIZZAS */}
      <section
        className="pr-section"
        style={{ background: 'rgba(25, 25, 29, 0.36)', borderBlock: '1px solid var(--pr-border)' }}
        aria-labelledby="featured-heading"
      >
        <div className="pr-container">
          <div className="pr-section-head">
            <div>
              <span className="pr-eyebrow">From the Stone Deck</span>
              <h2 id="featured-heading" className="pr-section-title">
                Featured Pizzas
              </h2>
              <p className="pr-section-subtitle">
                Signature recipes showcased with development preview pricing in INR until live
                catalog APIs launch.
              </p>
            </div>
            <Link to="/menu" className="pr-btn pr-btn--secondary">
              View Full Menu
            </Link>
          </div>

          <div className="pr-product-grid">
            {featuredPizzas.map((item) => (
              <ProductCard
                key={item.id}
                item={item}
                onQuickAdd={handleQuickAdd}
                onSelectDetail={setSelectedProduct}
              />
            ))}
          </div>
        </div>
      </section>

      {/* D. BUILD YOUR OWN PIZZA PROMOTION */}
      <section className="pr-section" aria-labelledby="builder-promo-heading">
        <div className="pr-container">
          <div className="pr-split-banner">
            <div>
              <span className="pr-eyebrow">Interactive 5-Layer Studio</span>
              <h2 id="builder-promo-heading" className="pr-section-title">
                Engineer Every Single Layer.
              </h2>
              <p className="pr-section-subtitle" style={{ marginBottom: '24px' }}>
                Choose your size, fermented crust base, slow-simmered sauce, molten cheese blend,
                fire-roasted vegetables, and bold meats with live visual layer feedback.
              </p>
              <Link to="/build-pizza" className="pr-btn pr-btn--primary">
                Create Your Pizza
              </Link>
            </div>

            <div className="pr-split-media">
              <img
                src={VISUAL_ASSETS.deconstructedPizza}
                alt="Deconstructed floating 3D pizza showing crust, tomato sauce, melted mozzarella, and toppings in separate layers"
                loading="lazy"
                decoding="async"
              />
            </div>
          </div>
        </div>
      </section>

      {/* E. OFFERS & COMBOS (HONEST PREVIEW / EMPTY STATE) */}
      <section className="pr-section" aria-labelledby="offers-heading">
        <div className="pr-container">
          <div className="pr-section-head">
            <div>
              <span className="pr-eyebrow">Deals &amp; Bundles</span>
              <h2 id="offers-heading" className="pr-section-title">
                Offers &amp; Combos
              </h2>
            </div>
            <Link to="/offers" className="pr-btn pr-btn--ghost pr-btn--sm">
              Offers Status
            </Link>
          </div>

          <div className="pr-glass-card pr-empty-state">
            <span className="pr-preview-tag" style={{ marginBottom: '14px' }}>
              No Active Live Promotions Yet
            </span>
            <h3 style={{ fontSize: '22px', marginBottom: '8px' }}>
              Verified Offers Activate With Live Ordering
            </h3>
            <p className="pr-muted" style={{ maxWidth: '560px', margin: '0 auto 20px' }}>
              PIZZA RUSH never displays fabricated discounts. Verified seasonal combos and coupon
              rules will appear here once backend pricing and promotion services are connected.
            </p>
            <Link to="/menu" className="pr-btn pr-btn--secondary">
              Browse Preview Menu
            </Link>
          </div>
        </div>
      </section>

      {/* F. HOW IT WORKS */}
      <section
        className="pr-section"
        style={{ background: 'rgba(25, 25, 29, 0.36)', borderBlock: '1px solid var(--pr-border)' }}
        aria-labelledby="how-it-works-heading"
      >
        <div className="pr-container">
          <div className="pr-section-head">
            <div>
              <span className="pr-eyebrow">Effortless Flow</span>
              <h2 id="how-it-works-heading" className="pr-section-title">
                How It Works
              </h2>
            </div>
          </div>

          <div className="pr-steps-grid">
            <article className="pr-step-card">
              <div className="pr-step-num">STEP 01</div>
              <h3>Choose Your Pizza</h3>
              <p>Pick a signature stone-baked creation from our curated categories.</p>
            </article>
            <article className="pr-step-card">
              <div className="pr-step-num">STEP 02</div>
              <h3>Customize Your Order</h3>
              <p>Tailor size, crust base, sauce, cheese, vegetables, and meats layer by layer.</p>
            </article>
            <article className="pr-step-card">
              <div className="pr-step-num">STEP 03</div>
              <h3>Checkout</h3>
              <p>Review server-verified totals and complete protected payment once live.</p>
            </article>
            <article className="pr-step-card">
              <div className="pr-step-num">STEP 04</div>
              <h3>Follow Your Delivery</h3>
              <p>Track verified kitchen and delivery milestones from oven to doorstep.</p>
            </article>
          </div>
        </div>
      </section>

      {/* G. BRAND STORY */}
      <section className="pr-section" aria-labelledby="story-heading">
        <div className="pr-container">
          <div className="pr-split-banner" style={{ borderColor: 'var(--pr-border)' }}>
            <div className="pr-split-media">
              <img
                src={VISUAL_ASSETS.brandOven}
                alt="Freshly baked artisan pizza being lifted on a wooden peel from a glowing stone wood-fired oven"
                loading="lazy"
                decoding="async"
              />
            </div>

            <div>
              <span className="pr-eyebrow">Our Craft</span>
              <h2 id="story-heading" className="pr-section-title">
                High Heat. Slow Fermentation. Zero Shortcuts.
              </h2>
              <p className="pr-section-subtitle" style={{ marginBottom: '16px' }}>
                PIZZA RUSH brings together blistered 72-hour sourdough crusts, bright crushed
                tomatoes, rich bubbling mozzarella, and a modern full-stack ordering architecture
                designed for speed and reliability.
              </p>
              <Link to="/build-pizza" className="pr-btn pr-btn--secondary">
                Explore Our Ingredients
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* H. REVIEWS (HONEST EMPTY STATE — ZERO FABRICATED RATINGS/TESTIMONIALS) */}
      <section className="pr-section" aria-labelledby="reviews-heading">
        <div className="pr-container">
          <div className="pr-glass-card pr-empty-state">
            <span className="pr-eyebrow">Verified Customer Voices</span>
            <h2 id="reviews-heading" style={{ fontSize: '26px', marginBottom: '10px' }}>
              Customer Reviews Coming Soon
            </h2>
            <p className="pr-muted" style={{ maxWidth: '560px', margin: '0 auto' }}>
              Genuine reviews from verified delivered orders will be displayed here once live order
              fulfillment is enabled. No synthetic testimonials or placeholder star ratings are
              shown.
            </p>
          </div>
        </div>
      </section>

      <ProductDetailModal
        item={selectedProduct}
        onClose={() => setSelectedProduct(null)}
        onAddToCart={(cartItem) => {
          addItem(cartItem);
          pushToast({
            title: 'Added to Preview Cart',
            message: `${cartItem.name} added to your cart.`,
            variant: 'success',
          });
          openDrawer();
        }}
      />
    </div>
  );
}
