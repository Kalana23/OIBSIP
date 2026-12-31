import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useCart } from '../context/useCart';
import { useCatalogClient } from '../context/useCatalogClient';
import { useToast } from '../context/useToast';
import { ProductCard } from '../components/ProductCard';
import { ProductDetailModal } from '../components/ProductDetailModal';
import { AlertBanner } from '../components/AlertBanner';
import { buildCatalogCartKey } from '../utils/cartKeys';
import {
  BRAND_VISUAL_ASSETS,
  CATEGORY_VISUAL_META,
  resolveProductImage,
} from '../utils/catalogAssets';

const EMBER_PARTICLES = [
  { id: 'e1', left: '54%', bottom: '18%', size: 4, delay: '0s', duration: '6.2s' },
  { id: 'e2', left: '63%', bottom: '10%', size: 3, delay: '1.1s', duration: '7.4s' },
  { id: 'e3', left: '72%', bottom: '24%', size: 5, delay: '2.4s', duration: '6.8s' },
  { id: 'e4', left: '81%', bottom: '14%', size: 3, delay: '0.7s', duration: '8.1s' },
  { id: 'e5', left: '88%', bottom: '26%', size: 4, delay: '3.2s', duration: '7.0s' },
  { id: 'e6', left: '48%', bottom: '32%', size: 2.5, delay: '1.8s', duration: '8.6s' },
  { id: 'e7', left: '76%', bottom: '8%', size: 3.5, delay: '4.1s', duration: '6.5s' },
  { id: 'e8', left: '92%', bottom: '18%', size: 3, delay: '2.9s', duration: '7.8s' },
];

export function HomePage() {
  const { addItem, openDrawer } = useCart();
  const catalogClient = useCatalogClient();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  const [pointerShift, setPointerShift] = useState({ x: 0, y: 0 });
  const [scrollDepth, setScrollDepth] = useState(0);
  const [selectedProduct, setSelectedProduct] = useState(null);

  const [categories, setCategories] = useState([]);
  const [featuredPizzas, setFeaturedPizzas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retryCount, setRetryCount] = useState(0);

  const loadHomeCatalog = useCallback(
    (signal) => {
      setLoading(true);
      setLoadError('');

      return Promise.all([
        catalogClient.getCatalogMeta({ signal }),
        catalogClient.listPizzas({ featured: true, sort: 'featured', limit: 6 }, { signal }),
      ])
        .then(([metaData, pizzasData]) => {
          if (signal && signal.aborted) return;
          setCategories(Array.isArray(metaData && metaData.categories) ? metaData.categories : []);
          setFeaturedPizzas(Array.isArray(pizzasData && pizzasData.items) ? pizzasData.items : []);
        })
        .catch((err) => {
          if (err && err.name === 'AbortError') return;
          setLoadError(
            (err && err.message) || 'Unable to load the live menu right now. Please try again.'
          );
          setFeaturedPizzas([]);
        })
        .finally(() => {
          if (!signal || !signal.aborted) {
            setLoading(false);
          }
        });
    },
    [catalogClient]
  );

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) {
        loadHomeCatalog(controller.signal);
      }
    });
    return () => controller.abort();
  }, [loadHomeCatalog, retryCount]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const reduced =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return undefined;

    function onScroll() {
      const y = Math.min(window.scrollY || 0, 1400);
      setScrollDepth(y);
    }

    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  function handleHeroPointerMove(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width - 0.5;
    const py = (e.clientY - rect.top) / rect.height - 0.5;
    setPointerShift({ x: px * 16, y: py * 12 });
  }

  function handleQuickAdd(item, selectedSize = null) {
    const isPizza = Boolean(item.isPizza || item.itemKind === 'pizza');
    const sizeId = isPizza && selectedSize ? selectedSize.id : null;
    const sizeLabel = isPizza && selectedSize ? selectedSize.label : null;
    const unitPricePaise =
      isPizza && selectedSize && typeof selectedSize.price === 'number'
        ? selectedSize.price
        : item.basePrice;
    const maxOrderableQuantity =
      isPizza && selectedSize ? selectedSize.maxOrderableQuantity : item.maxOrderableQuantity;

    addItem({
      itemType: 'catalog',
      cartKey: buildCatalogCartKey(item.id, sizeId),
      productId: item.id,
      slug: item.slug,
      itemKind: item.itemKind,
      name: item.name,
      imageKey: item.image,
      image: resolveProductImage(item.image, { itemKind: item.itemKind, category: item.category }),
      sizeId,
      sizeLabel,
      customizationSummary: item.description,
      unitPricePaise,
      currency: item.currency || 'INR',
      quantity: 1,
      inventoryTracked: Boolean(item.inventoryTracked),
      maxOrderableQuantity,
    });
    pushToast({
      title: 'Added to Cart',
      message: `${item.name}${sizeLabel ? ` (${sizeLabel})` : ''} is ready in your order.`,
      variant: 'success',
    });
    openDrawer();
  }

  const deconstructedShift = Math.max(-18, Math.min(18, (scrollDepth - 700) * 0.03));
  const spotlightPizza = featuredPizzas[0] || null;

  return (
    <div className="pr-inferno-home">
      {/* SCENE 01 — FULL-SCREEN SEAMLESS CINEMATIC HERO */}
      <section
        className="pr-cinematic-hero"
        aria-labelledby="hero-heading"
        onMouseMove={handleHeroPointerMove}
        onMouseLeave={() => setPointerShift({ x: 0, y: 0 })}
      >
        <div className="pr-hero-ambient" aria-hidden="true" />

        <div
          className="pr-hero-backdrop-art"
          aria-hidden="true"
          style={{
            transform: `translate3d(${pointerShift.x * -0.45}px, ${pointerShift.y * -0.45}px, 0)`,
          }}
        >
          <img
            src={BRAND_VISUAL_ASSETS.heroPizza}
            alt=""
            className="pr-hero-backdrop-img"
            fetchPriority="high"
          />
          <div className="pr-hero-backdrop-mask" />
        </div>

        <div className="pr-ember-field" aria-hidden="true">
          {EMBER_PARTICLES.map((ember) => (
            <span
              key={ember.id}
              className="pr-ember-dot"
              style={{
                left: ember.left,
                bottom: ember.bottom,
                width: `${ember.size}px`,
                height: `${ember.size}px`,
                animationDelay: ember.delay,
                animationDuration: ember.duration,
              }}
            />
          ))}
        </div>

        <div className="pr-container pr-cinematic-hero-inner">
          <div className="pr-hero-copy">
            <span className="pr-eyebrow">PIZZA RUSH &bull; Hot. Fast. Delivered.</span>
            <h1 id="hero-heading" className="pr-hero-title">
              FIRE. <span className="pr-hero-title-accent">FLAVOUR.</span>{' '}
              <br />
              RUSH.
            </h1>
            <p className="pr-hero-lead">Your perfect pizza is one bite away.</p>

            <div className="pr-hero-cta-row">
              <Link to="/menu" className="pr-btn pr-btn--primary pr-btn--lg">
                Order Now
              </Link>
              <a href="#signature-pizzas" className="pr-btn pr-btn--secondary pr-btn--lg">
                Explore Menu
              </a>
              <Link to="/build-pizza" className="pr-btn pr-btn--ember-link">
                Build Your Pizza &rarr;
              </Link>
            </div>

            <div className="pr-hero-pillars" aria-label="Kitchen highlights">
              <span>Hand-Stretched Fresh Dough</span>
              <span>Bubbling Melted Mozzarella</span>
              <span>Custom Interactive Pizza Studio</span>
            </div>
          </div>

          <div className="pr-hero-visual-spacer" aria-hidden="true">
            <div className="pr-hero-spotlight-caption">
              <span className="pr-spotlight-dot" />
              <div>
                <strong>{spotlightPizza ? spotlightPizza.name : 'Stone-Baked Artisan Craft'}</strong>
                <span>Blistered crust &bull; Melted mozzarella &bull; Fresh basil</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SCENE 02 — EXPLORE OUR MENU (SERVER-OWNED CATEGORIES) */}
      <section className="pr-section" aria-labelledby="categories-heading">
        <div className="pr-container">
          <div className="pr-section-head">
            <div>
              <span className="pr-eyebrow">Browse by Craving</span>
              <h2 id="categories-heading" className="pr-section-title">
                Explore Our Menu
              </h2>
              <p className="pr-section-subtitle">
                From smoky grilled chicken and crisp pepperoni to roasted vegetables and sweet
                finishes.
              </p>
            </div>
            <Link to="/menu" className="pr-btn pr-btn--ghost pr-btn--sm">
              View All Categories &rarr;
            </Link>
          </div>

          {loading ? (
            <div className="pr-visual-cat-grid" aria-busy="true" aria-label="Loading categories">
              {[1, 2, 3, 4].map((n) => (
                <div
                  key={n}
                  className="pr-visual-cat-card"
                  style={{ minHeight: '140px', opacity: 0.45 }}
                />
              ))}
            </div>
          ) : categories.length > 0 ? (
            <div className="pr-visual-cat-grid">
              {categories.map((cat) => {
                const visual = CATEGORY_VISUAL_META[cat.id] || {};
                return (
                  <button
                    key={cat.id}
                    type="button"
                    className="pr-visual-cat-card"
                    onClick={() => navigate(`/menu?category=${cat.id}`)}
                  >
                    <img
                      src={visual.image || BRAND_VISUAL_ASSETS.heroPizza}
                      alt={cat.label}
                      className="pr-visual-cat-img"
                      loading="lazy"
                      decoding="async"
                    />
                    <div className="pr-visual-cat-overlay" aria-hidden="true" />
                    <div className="pr-visual-cat-content">
                      <span className="pr-visual-cat-title">{cat.label}</span>
                      <span className="pr-visual-cat-desc">
                        {visual.description || 'Explore this category'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="pr-glass-card pr-empty-state">
              <p className="pr-muted">Menu categories will appear once connected to the API.</p>
            </div>
          )}
        </div>
      </section>

      {/* SCENE 03 — SIGNATURE PIZZAS (LIVE DATABASE-DRIVEN FEATURED CATALOG) */}
      <section
        id="signature-pizzas"
        className="pr-section pr-section--band"
        aria-labelledby="featured-heading"
      >
        <div className="pr-container">
          <div className="pr-section-head">
            <div>
              <span className="pr-eyebrow">Chef&apos;s Selection</span>
              <h2 id="featured-heading" className="pr-section-title">
                Signature Pizzas
              </h2>
              <p className="pr-section-subtitle">
                Choose your size, inspect every ingredient, and add straight to your order bag.
              </p>
            </div>
            <Link to="/menu" className="pr-btn pr-btn--secondary">
              Full Menu
            </Link>
          </div>

          {loading ? (
            <div className="pr-product-grid" aria-busy="true" role="status">
              {[1, 2, 3].map((n) => (
                <div key={n} className="pr-glass-card" style={{ minHeight: '320px', opacity: 0.45 }}>
                  <p className="pr-muted">Loading signature pizza...</p>
                </div>
              ))}
            </div>
          ) : loadError ? (
            <div className="pr-glass-card pr-empty-state">
              <AlertBanner variant="error" title="Unable to Load Featured Menu">
                {loadError}
              </AlertBanner>
              <button
                type="button"
                className="pr-btn pr-btn--secondary"
                onClick={() => setRetryCount((c) => c + 1)}
              >
                Retry Loading Menu
              </button>
            </div>
          ) : featuredPizzas.length === 0 ? (
            <div className="pr-glass-card pr-empty-state">
              <h3 style={{ fontSize: '22px', marginBottom: '8px' }}>
                Signature Menu Preparing in the Kitchen
              </h3>
              <p className="pr-muted" style={{ marginBottom: '18px' }}>
                No featured products are currently published in the connected catalog. Check the
                full menu or customize a pizza in our studio once catalog seeding is activated.
              </p>
              <div className="pr-inline-actions" style={{ justifyContent: 'center' }}>
                <Link to="/menu" className="pr-btn pr-btn--secondary">
                  Browse Full Menu
                </Link>
                <Link to="/build-pizza" className="pr-btn pr-btn--primary">
                  Open Pizza Studio
                </Link>
              </div>
            </div>
          ) : (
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
          )}
        </div>
      </section>

      {/* SCENE 04 — BUILD YOUR MASTERPIECE (DECONSTRUCTED LAYER SHOWCASE) */}
      <section className="pr-section pr-masterpiece-section" aria-labelledby="builder-promo-heading">
        <div className="pr-container">
          <div className="pr-masterpiece-grid">
            <div className="pr-masterpiece-copy">
              <span className="pr-eyebrow">Interactive Pizza Studio</span>
              <h2 id="builder-promo-heading" className="pr-section-title">
                Build Your <span className="pr-hero-title-accent">Masterpiece.</span>
              </h2>
              <p className="pr-section-subtitle" style={{ marginBottom: '26px' }}>
                Layer every detail from crust to garnish—toggle between assembled and exploded
                views, scale your pizza size, and watch every topping land live.
              </p>

              <ul className="pr-masterpiece-layers">
                <li>
                  <strong>01 &bull; Crust Base</strong>
                  <span>Hand-tossed, crispy thin, golden pan, whole wheat, or cheese-stuffed</span>
                </li>
                <li>
                  <strong>02 &bull; Signature Sauce</strong>
                  <span>Crushed tomato, fiery arrabbiata, smoky BBQ, garlic cream, or basil pesto</span>
                </li>
                <li>
                  <strong>03 &bull; Cheese &amp; Toppings</strong>
                  <span>Fresh mozzarella, roasted vegetables, fresh herbs, and flame-grilled meats</span>
                </li>
              </ul>

              <div className="pr-inline-actions" style={{ marginTop: '28px' }}>
                <Link to="/build-pizza" className="pr-btn pr-btn--primary pr-btn--lg">
                  Create Your Pizza
                </Link>
              </div>
            </div>

            <div className="pr-masterpiece-stage">
              <div className="pr-masterpiece-glow" aria-hidden="true" />
              <img
                src={BRAND_VISUAL_ASSETS.deconstructedPizza}
                alt="Deconstructed floating pizza layers displaying artisan crust, tomato sauce, melted mozzarella, pepperoni, and fresh basil"
                className="pr-masterpiece-img"
                style={{ transform: `translate3d(0, ${deconstructedShift}px, 0)` }}
                loading="lazy"
                decoding="async"
              />
            </div>
          </div>
        </div>
      </section>

      {/* SCENE 05 — FROM OVEN TO DOORSTEP (EDITORIAL CRAFT SECTION) */}
      <section className="pr-section pr-section--band" aria-labelledby="story-heading">
        <div className="pr-container">
          <div className="pr-editorial-grid">
            <div className="pr-editorial-media">
              <figure className="pr-editorial-photo pr-editorial-photo--primary">
                <img
                  src={BRAND_VISUAL_ASSETS.brandOven}
                  alt="Freshly baked blistered pizza lifted on a wooden peel from a glowing brick oven"
                  loading="lazy"
                  decoding="async"
                />
              </figure>
              <figure className="pr-editorial-photo pr-editorial-photo--secondary">
                <img
                  src={BRAND_VISUAL_ASSETS.chefDough}
                  alt="Chef with flour-dusted hands stretching fresh artisan pizza dough"
                  loading="lazy"
                  decoding="async"
                />
              </figure>
            </div>

            <div className="pr-editorial-copy">
              <span className="pr-eyebrow">Our Craft</span>
              <h2 id="story-heading" className="pr-section-title">
                From Oven to Doorstep.
              </h2>
              <p className="pr-editorial-lead">
                Every pizza starts with hand-stretched dough, vibrant crushed tomatoes, creamy
                melted mozzarella, and bold toppings finished in intense radiant heat for a light,
                blistered crust.
              </p>
              <p className="pr-muted" style={{ marginTop: '14px', lineHeight: 1.65 }}>
                Whether you pick a signature favourite or compose your own custom creation in the
                studio, PIZZA RUSH is built around fresh ingredients, bold fire-kissed flavour, and
                a seamless ordering journey.
              </p>

              <div className="pr-editorial-steps">
                <div>
                  <span>01</span>
                  <strong>Hand-Stretched</strong>
                </div>
                <div>
                  <span>02</span>
                  <strong>Topped Fresh</strong>
                </div>
                <div>
                  <span>03</span>
                  <strong>Oven-Blistered</strong>
                </div>
              </div>

              <div className="pr-inline-actions" style={{ marginTop: '28px' }}>
                <Link to="/menu" className="pr-btn pr-btn--secondary">
                  Explore Signature Menu
                </Link>
                <Link to="/track-order" className="pr-btn pr-btn--ghost">
                  Track an Order
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SCENE 06 — OFFERS & VERIFIED FEEDBACK */}
      <section className="pr-section" aria-labelledby="offers-heading">
        <div className="pr-container">
          <div className="pr-dual-promo-grid">
            <article className="pr-glass-card pr-promo-card">
              <span className="pr-eyebrow">Deals &amp; Combos</span>
              <h2 id="offers-heading" style={{ fontSize: '26px', marginBottom: '10px' }}>
                Seasonal Offers Launching Soon
              </h2>
              <p className="pr-muted" style={{ marginBottom: '22px', lineHeight: 1.6 }}>
                Special combo bundles and verified promotional offers will appear here when live
                delivery ordering opens. Browse the menu or create a custom pizza anytime.
              </p>
              <div className="pr-inline-actions" style={{ marginTop: 0 }}>
                <Link to="/offers" className="pr-btn pr-btn--secondary pr-btn--sm">
                  View Offers
                </Link>
                <Link to="/build-pizza" className="pr-btn pr-btn--ghost pr-btn--sm">
                  Custom Studio
                </Link>
              </div>
            </article>

            <article className="pr-glass-card pr-promo-card">
              <span className="pr-eyebrow">Guest Reviews</span>
              <h2 style={{ fontSize: '26px', marginBottom: '10px' }}>
                Verified Customer Reviews Coming Soon
              </h2>
              <p className="pr-muted" style={{ marginBottom: '22px', lineHeight: 1.6 }}>
                Authentic reviews from completed deliveries will be featured right here. We never
                publish placeholder ratings or synthetic testimonials.
              </p>
              <div className="pr-inline-actions" style={{ marginTop: 0 }}>
                <Link to="/register" className="pr-btn pr-btn--primary pr-btn--sm">
                  Create Your Account
                </Link>
                <Link to="/login" className="pr-btn pr-btn--ghost pr-btn--sm">
                  Sign In
                </Link>
              </div>
            </article>
          </div>
        </div>
      </section>

      <ProductDetailModal
        item={selectedProduct}
        onClose={() => setSelectedProduct(null)}
        onAddToCart={(cartItem) => {
          addItem(cartItem);
          pushToast({
            title: 'Added to Cart',
            message: `${cartItem.name} added to your order.`,
            variant: 'success',
          });
          openDrawer();
        }}
      />
    </div>
  );
}
