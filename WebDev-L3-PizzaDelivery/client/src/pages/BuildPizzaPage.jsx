import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useCart } from '../context/useCart';
import { useCatalogClient } from '../context/useCatalogClient';
import { useToast } from '../context/useToast';
import { AlertBanner } from '../components/AlertBanner';
import {
  IngredientSwatch,
  RealisticPizzaStage,
} from '../components/RealisticPizzaStage';
import { buildCustomCartKey } from '../utils/cartKeys';
import {
  BRAND_VISUAL_ASSETS,
  SIZE_VISUAL_SCALE,
  formatCurrency,
} from '../utils/catalogAssets';

const QUOTE_DEBOUNCE_MS = 320;

function serializeQuoteKey({ sizeId, baseId, sauceId, cheeseId, vegetableIds, meatIds, quantity }) {
  return JSON.stringify({
    sizeId,
    baseId,
    sauceId,
    cheeseId,
    vegetableIds: [...vegetableIds].sort(),
    meatIds: [...meatIds].sort(),
    quantity,
  });
}

export function BuildPizzaPage() {
  const catalogClient = useCatalogClient();
  const { addItem, openDrawer } = useCart();
  const { pushToast } = useToast();

  const [meta, setMeta] = useState(null);
  const [ingredientsByCategory, setIngredientsByCategory] = useState({
    base: [],
    sauce: [],
    cheese: [],
    vegetable: [],
    meat: [],
  });
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [retryTick, setRetryTick] = useState(0);

  const [sizeId, setSizeId] = useState('medium');
  const [baseId, setBaseId] = useState('');
  const [sauceId, setSauceId] = useState('');
  const [cheeseId, setCheeseId] = useState('');
  const [selectedVeggies, setSelectedVeggies] = useState([]);
  const [selectedMeats, setSelectedMeats] = useState([]);
  const [viewMode, setViewMode] = useState('assembled');
  const [quantity, setQuantity] = useState(1);

  const [quote, setQuote] = useState(null);
  const [quoteKeyMatched, setQuoteKeyMatched] = useState('');
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState('');
  const [quoteRateLimited, setQuoteRateLimited] = useState(false);
  const [unavailableIds, setUnavailableIds] = useState([]);

  const quoteSeqRef = useRef(0);
  const lastCompletedKeyRef = useRef('');

  // 1. Load live ingredients & server-owned metadata
  useEffect(() => {
    const controller = new AbortController();

    Promise.resolve()
      .then(() => {
        if (controller.signal.aborted) return null;
        setLoadingCatalog(true);
        setCatalogError('');
        return Promise.all([
          catalogClient.getCatalogMeta({ signal: controller.signal }),
          catalogClient.listIngredients({ signal: controller.signal }),
        ]);
      })
      .then((res) => {
        if (!res || controller.signal.aborted) return;
        const [metaData, ingData] = res;
        setMeta(metaData);

        const grouped = (ingData && ingData.ingredientsByCategory) || {
          base: [],
          sauce: [],
          cheese: [],
          vegetable: [],
          meat: [],
        };
        setIngredientsByCategory(grouped);

        const firstAvail = (list) =>
          (Array.isArray(list) ? list.find((i) => i.isAvailable) || list[0] : null);
        const defBase = firstAvail(grouped.base);
        const defSauce = firstAvail(grouped.sauce);
        const defCheese = firstAvail(grouped.cheese);

        setBaseId((prev) => prev || (defBase ? defBase.id : ''));
        setSauceId((prev) => prev || (defSauce ? defSauce.id : ''));
        setCheeseId((prev) => prev || (defCheese ? defCheese.id : ''));
      })
      .catch((err) => {
        if (err && err.name === 'AbortError') return;
        setCatalogError(
          (err && err.message) || 'Unable to load builder ingredients from the server.'
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingCatalog(false);
      });

    return () => controller.abort();
  }, [catalogClient, retryTick]);

  const sizeTiers = useMemo(() => {
    const raw =
      (meta && Array.isArray(meta.sizeTiers) && meta.sizeTiers.length > 0 && meta.sizeTiers) || [
        { id: 'regular', label: 'Regular (9")', shortLabel: 'Regular', priceDelta: 0, recipeMultiplier: 1 },
        { id: 'medium', label: 'Medium (12")', shortLabel: 'Medium', priceDelta: 14000, recipeMultiplier: 1.5 },
        { id: 'large', label: 'Large (15")', shortLabel: 'Large', priceDelta: 26000, recipeMultiplier: 2 },
      ];
    return raw.map((sz) => ({ ...sz, scale: SIZE_VISUAL_SCALE[sz.id] || 0.94 }));
  }, [meta]);

  const maxVegetables = (meta && meta.builderLimits && meta.builderLimits.vegetable && meta.builderLimits.vegetable.max) || 6;
  const maxMeats = (meta && meta.builderLimits && meta.builderLimits.meat && meta.builderLimits.meat.max) || 4;
  const maxQuoteQty = (meta && meta.quoteLimits && meta.quoteLimits.maxQuantity) || 20;

  const selectedSize = sizeTiers.find((s) => s.id === sizeId) || sizeTiers[0];
  const selectedBase =
    ingredientsByCategory.base.find((b) => b.id === baseId) || null;
  const selectedSauce =
    ingredientsByCategory.sauce.find((s) => s.id === sauceId) || null;
  const selectedCheese =
    ingredientsByCategory.cheese.find((c) => c.id === cheeseId) || null;

  const activeToppings = useMemo(() => {
    const meats = ingredientsByCategory.meat.filter((m) => selectedMeats.includes(m.id));
    const veggies = ingredientsByCategory.vegetable.filter((v) => selectedVeggies.includes(v.id));
    return [...meats, ...veggies];
  }, [ingredientsByCategory, selectedVeggies, selectedMeats]);

  const hasCoreSelections = Boolean(selectedSize && baseId && sauceId && cheeseId);

  const currentSelectionKey = useMemo(() => {
    if (!hasCoreSelections) return '';
    return serializeQuoteKey({
      sizeId,
      baseId,
      sauceId,
      cheeseId,
      vegetableIds: selectedVeggies,
      meatIds: selectedMeats,
      quantity,
    });
  }, [hasCoreSelections, sizeId, baseId, sauceId, cheeseId, selectedVeggies, selectedMeats, quantity]);

  // 2. Debounced, cancellable, latest-request-wins server quotation (POST /api/builder/quote)
  useEffect(() => {
    if (!hasCoreSelections || loadingCatalog) return undefined;

    // Deduplicate identical already-completed selection
    if (lastCompletedKeyRef.current === currentSelectionKey && quoteKeyMatched === currentSelectionKey) {
      return undefined;
    }

    const controller = new AbortController();
    const seq = ++quoteSeqRef.current;

    const timer = setTimeout(() => {
      setQuote(null);
      setQuoteLoading(true);
      setQuoteError('');
      setUnavailableIds([]);
      setQuoteRateLimited(false);

      catalogClient
        .quoteCustomPizza(
          {
            sizeId,
            baseId,
            sauceId,
            cheeseId,
            vegetableIds: selectedVeggies,
            meatIds: selectedMeats,
            quantity,
          },
          { signal: controller.signal }
        )
        .then((data) => {
          if (controller.signal.aborted || seq !== quoteSeqRef.current) return;
          setQuote(data);
          setQuoteKeyMatched(currentSelectionKey);
          lastCompletedKeyRef.current = currentSelectionKey;
          setUnavailableIds([]);
          setQuoteError('');
        })
        .catch((err) => {
          if (err && err.name === 'AbortError') return;
          if (seq !== quoteSeqRef.current) return;
          setQuote(null);
          setQuoteKeyMatched('');
          lastCompletedKeyRef.current = '';

          if (err && err.status === 409 && err.code === 'OUT_OF_STOCK') {
            const ids =
              err.details && Array.isArray(err.details.unavailableIngredientIds)
                ? err.details.unavailableIngredientIds
                : [];
            setUnavailableIds(ids);
            const maxAvail =
              err.details && typeof err.details.maxOrderableQuantity === 'number'
                ? err.details.maxOrderableQuantity
                : null;
            setQuoteError(
              maxAvail !== null && maxAvail > 0
                ? `${err.message} Maximum currently available for these selections: ${maxAvail}.`
                : err.message
            );
          } else if (err && err.status === 429) {
            setQuoteRateLimited(true);
            setQuoteError(
              'Quote rate limit reached. Pause briefly and change a selection or click Retry Quote.'
            );
          } else {
            setQuoteError(
              (err && err.message) || 'Unable to fetch server quote for this configuration.'
            );
          }
        })
        .finally(() => {
          if (!controller.signal.aborted && seq === quoteSeqRef.current) {
            setQuoteLoading(false);
          }
        });
    }, QUOTE_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    hasCoreSelections,
    loadingCatalog,
    currentSelectionKey,
    catalogClient,
    sizeId,
    baseId,
    sauceId,
    cheeseId,
    selectedVeggies,
    selectedMeats,
    quantity,
    quoteKeyMatched,
    quote,
  ]);

  function toggleTopping(id, currentList, setter, maxLimit) {
    if (currentList.includes(id)) {
      setter(currentList.filter((item) => item !== id));
    } else if (currentList.length < maxLimit) {
      setter([...currentList, id]);
    }
  }

  function handleReset() {
    const firstAvail = (list) =>
      (Array.isArray(list) ? list.find((i) => i.isAvailable) || list[0] : null);
    const defBase = firstAvail(ingredientsByCategory.base);
    const defSauce = firstAvail(ingredientsByCategory.sauce);
    const defCheese = firstAvail(ingredientsByCategory.cheese);
    setSizeId('medium');
    setBaseId(defBase ? defBase.id : '');
    setSauceId(defSauce ? defSauce.id : '');
    setCheeseId(defCheese ? defCheese.id : '');
    setSelectedVeggies([]);
    setSelectedMeats([]);
    setViewMode('assembled');
    setQuantity(1);
    lastCompletedKeyRef.current = '';
  }

  function handleManualRetryQuote() {
    lastCompletedKeyRef.current = '';
    setQuoteKeyMatched('');
    setQuoteRateLimited(false);
    setQuoteError('');
  }

  const quoteMatchesCurrent = Boolean(
    quote &&
      !quoteLoading &&
      !quoteError &&
      quoteKeyMatched === currentSelectionKey &&
      quote.availability &&
      quote.availability.isAvailable
  );

  const effectiveQtyCap =
    quote && quote.availability && typeof quote.availability.maxOrderableQuantity === 'number'
      ? Math.max(1, Math.min(maxQuoteQty, quote.availability.maxOrderableQuantity))
      : maxQuoteQty;

  function handleAddCustomPizza() {
    if (!quoteMatchesCurrent || !quote) return;

    const toppingNames = [
      ...(quote.items.vegetables || []).map((v) => v.name),
      ...(quote.items.meats || []).map((m) => m.name),
    ];
    const summaryParts = [
      quote.items.base.name,
      quote.items.sauce.name,
      quote.items.cheese.name,
      ...(toppingNames.length > 0 ? toppingNames : ['No extra toppings']),
    ];

    addItem({
      itemType: 'custom',
      cartKey: buildCustomCartKey(quote.selections),
      productId: null,
      itemKind: 'pizza',
      name: 'Custom Crafted Pizza',
      imageKey: 'deconstructed-pizza.jpg',
      image: BRAND_VISUAL_ASSETS.deconstructedPizza,
      sizeId: quote.size.id,
      sizeLabel: quote.size.label,
      customSelections: quote.selections,
      customizationSummary: summaryParts.join(' · '),
      unitPricePaise: quote.pricing.unitTotal,
      pricing: quote.pricing,
      currency: quote.currency || 'INR',
      quantity: quote.quantity,
      quoteGeneratedAt: quote.generatedAt,
      quoteStatus: quote.quoteStatus,
      inventoryTracked: true,
      maxOrderableQuantity: quote.availability.maxOrderableQuantity,
    });

    pushToast({
      title: 'Custom Pizza Added',
      message: `${quote.size.label} custom pizza added at ${formatCurrency(quote.pricing.lineTotal, quote.currency)}.`,
      variant: 'success',
    });
    openDrawer();
  }

  const totalLoadedIngredients =
    ingredientsByCategory.base.length +
    ingredientsByCategory.sauce.length +
    ingredientsByCategory.cheese.length +
    ingredientsByCategory.vegetable.length +
    ingredientsByCategory.meat.length;

  const isEmptyStudio =
    !loadingCatalog &&
    !catalogError &&
    (ingredientsByCategory.base.length === 0 ||
      ingredientsByCategory.sauce.length === 0 ||
      ingredientsByCategory.cheese.length === 0);

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">PIZZA RUSH &bull; Interactive Pizza Studio</span>
          <h1 className="pr-section-title">Build Your Own Pizza</h1>
          <p className="pr-section-subtitle">
            Select your crust, sauce, cheese, fresh vegetables (up to {maxVegetables}), and savory
            meats (up to {maxMeats})—backed by live kitchen inventory and server-verified INR
            quotes.
          </p>
        </div>
        <span className="pr-preview-tag">Live Server Quotation</span>
      </div>

      {loadingCatalog ? (
        <div className="pr-glass-card pr-empty-state" role="status" aria-busy="true">
          <p className="pr-muted">Loading live ingredients from the kitchen...</p>
        </div>
      ) : catalogError ? (
        <div className="pr-glass-card pr-empty-state">
          <AlertBanner variant="error" title="Could Not Load Pizza Builder Ingredients">
            {catalogError}
          </AlertBanner>
          <button
            type="button"
            className="pr-btn pr-btn--secondary"
            onClick={() => setRetryTick((t) => t + 1)}
          >
            Retry Loading Builder
          </button>
        </div>
      ) : isEmptyStudio ? (
        <div className="pr-glass-card pr-empty-state">
          <h2 style={{ fontSize: '22px', marginBottom: '8px' }}>
            Kitchen Ingredients Not Yet Stocked
          </h2>
          <p className="pr-muted" style={{ marginBottom: '18px' }}>
            The connected database currently has {totalLoadedIngredients} active ingredients. Base,
            sauce, and cheese ingredients must be published before building a custom pizza.
          </p>
          <Link to="/menu" className="pr-btn pr-btn--secondary">
            Return to Menu
          </Link>
        </div>
      ) : (
        <div className="pr-builder-grid">
          {/* LEFT: STICKY REALISTIC PIZZA STAGE & LIVE SERVER QUOTE SUMMARY */}
          <div className="pr-builder-sticky">
            <div className="pr-builder-stage">
              <div className="pr-builder-stage-head">
                <div>
                  <span className="pr-eyebrow" style={{ marginBottom: '2px' }}>
                    Live Kitchen Visualizer
                  </span>
                  <p className="pr-muted" style={{ fontSize: '13px' }}>
                    {selectedSize.label} &bull; {activeToppings.length} topping
                    {activeToppings.length === 1 ? '' : 's'}
                  </p>
                </div>

                <div className="pr-view-toggle" role="group" aria-label="Pizza preview view mode">
                  <button
                    type="button"
                    className={`pr-view-toggle-btn ${
                      viewMode === 'assembled' ? 'pr-view-toggle-btn--active' : ''
                    }`}
                    aria-pressed={viewMode === 'assembled'}
                    onClick={() => setViewMode('assembled')}
                  >
                    Assembled
                  </button>
                  <button
                    type="button"
                    className={`pr-view-toggle-btn ${
                      viewMode === 'exploded' ? 'pr-view-toggle-btn--active' : ''
                    }`}
                    aria-pressed={viewMode === 'exploded'}
                    onClick={() => setViewMode('exploded')}
                  >
                    Exploded Layers
                  </button>
                </div>
              </div>

              <RealisticPizzaStage
                selectedSize={selectedSize}
                selectedBase={selectedBase}
                selectedSauce={selectedSauce}
                selectedCheese={selectedCheese}
                activeToppings={activeToppings}
                viewMode={viewMode}
              />

              <div className="pr-builder-summary">
                <dl className="pr-meta-list" style={{ gridTemplateColumns: '96px 1fr' }}>
                  <dt>Size</dt>
                  <dd>{selectedSize.label}</dd>
                  <dt>Base</dt>
                  <dd>{(selectedBase && selectedBase.name) || '—'}</dd>
                  <dt>Sauce</dt>
                  <dd>{(selectedSauce && selectedSauce.name) || '—'}</dd>
                  <dt>Cheese</dt>
                  <dd>{(selectedCheese && selectedCheese.name) || '—'}</dd>
                  <dt>Toppings</dt>
                  <dd>
                    {activeToppings.length > 0
                      ? activeToppings.map((t) => t.name).join(', ')
                      : 'Cheese & Sauce Only'}
                  </dd>
                </dl>

                {quote && quoteMatchesCurrent && (
                  <div
                    style={{
                      marginTop: '12px',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      background: 'rgba(255, 245, 230, 0.03)',
                      border: '1px solid var(--pr-border)',
                      fontSize: '12.5px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '4px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span className="pr-muted">Size Adjustment</span>
                      <span>{formatCurrency(quote.pricing.sizeDelta, quote.currency)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span className="pr-muted">Base + Sauce + Cheese</span>
                      <span>
                        {formatCurrency(
                          quote.pricing.basePrice +
                            quote.pricing.saucePrice +
                            quote.pricing.cheesePrice,
                          quote.currency
                        )}
                      </span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span className="pr-muted">
                        Toppings (Veg {formatCurrency(quote.pricing.vegetableSubtotal)} + Meat{' '}
                        {formatCurrency(quote.pricing.meatSubtotal)})
                      </span>
                      <span>{formatCurrency(quote.pricing.toppingsPrice, quote.currency)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
                      <span>Unit Price</span>
                      <span>{formatCurrency(quote.pricing.unitTotal, quote.currency)}</span>
                    </div>
                  </div>
                )}

                {quoteError && (
                  <div style={{ marginTop: '12px' }}>
                    <AlertBanner
                      variant={quoteRateLimited ? 'warning' : 'error'}
                      title={
                        unavailableIds.length > 0
                          ? 'Insufficient Ingredient Stock'
                          : quoteRateLimited
                            ? 'Quote Rate Limit Reached'
                            : 'Quote Unavailable'
                      }
                    >
                      {quoteError}
                    </AlertBanner>
                    {quoteRateLimited && (
                      <button
                        type="button"
                        className="pr-btn pr-btn--secondary pr-btn--sm"
                        style={{ marginTop: '8px' }}
                        onClick={handleManualRetryQuote}
                      >
                        Retry Quote
                      </button>
                    )}
                  </div>
                )}

                <div className="pr-builder-price-row">
                  <div className="pr-qty-controls">
                    <button
                      type="button"
                      className="pr-qty-btn"
                      aria-label="Decrease custom pizza quantity"
                      disabled={quantity <= 1}
                      onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    >
                      −
                    </button>
                    <span style={{ fontWeight: 700 }}>{quantity}</span>
                    <button
                      type="button"
                      className="pr-qty-btn"
                      aria-label="Increase custom pizza quantity"
                      disabled={quantity >= maxQuoteQty}
                      onClick={() => setQuantity((q) => Math.min(maxQuoteQty, q + 1))}
                    >
                      +
                    </button>
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <div className="pr-muted" style={{ fontSize: '12px' }}>
                      {quoteLoading
                        ? 'Calculating server quote...'
                        : quoteMatchesCurrent
                          ? 'Server Quote (Non-Binding Estimate)'
                          : 'Awaiting verified quote'}
                    </div>
                    <strong className="pr-builder-price-val">
                      {quoteMatchesCurrent && quote
                        ? formatCurrency(quote.pricing.lineTotal, quote.currency)
                        : '—'}
                    </strong>
                  </div>
                </div>

                {quoteMatchesCurrent && quote && (
                  <p className="pr-muted" style={{ fontSize: '11.5px', marginTop: '6px' }}>
                    Estimate only &bull; Stock is not reserved until checkout (up to{' '}
                    {effectiveQtyCap} currently available).
                  </p>
                )}

                <div style={{ display: 'flex', gap: '10px', marginTop: '14px' }}>
                  <button
                    type="button"
                    className="pr-btn pr-btn--primary"
                    style={{ flex: 1 }}
                    disabled={!quoteMatchesCurrent}
                    onClick={handleAddCustomPizza}
                  >
                    {quoteLoading ? 'Confirming Quote...' : 'Add Custom Pizza to Cart'}
                  </button>
                  <button type="button" className="pr-btn pr-btn--ghost" onClick={handleReset}>
                    Reset
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT: LIVE DATABASE-DRIVEN INGREDIENT SELECTORS */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
            <section className="pr-glass-card" aria-labelledby="step-size">
              <h2 id="step-size" style={{ fontSize: '19px', marginBottom: '14px' }}>
                1. Choose Size
              </h2>
              <div className="pr-chip-row" style={{ marginBottom: 0 }}>
                {sizeTiers.map((sz) => (
                  <button
                    key={sz.id}
                    type="button"
                    aria-pressed={sizeId === sz.id}
                    className={`pr-chip ${sizeId === sz.id ? 'pr-chip--active' : ''}`}
                    onClick={() => setSizeId(sz.id)}
                  >
                    {sz.label}{' '}
                    {sz.priceDelta > 0 ? `(+${formatCurrency(sz.priceDelta)})` : '(Base)'}
                  </button>
                ))}
              </div>
            </section>

            {/* 2. Base */}
            <section className="pr-glass-card" aria-labelledby="step-base">
              <h2 id="step-base" style={{ fontSize: '19px', marginBottom: '14px' }}>
                2. Pizza Base (Select 1)
              </h2>
              <div className="pr-builder-options-grid">
                {ingredientsByCategory.base.map((item) => {
                  const isConflict = unavailableIds.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={baseId === item.id}
                      className={`pr-option-tile pr-option-tile--with-swatch ${
                        baseId === item.id ? 'pr-option-tile--selected' : ''
                      }`}
                      style={isConflict ? { borderColor: '#d71920' } : undefined}
                      disabled={!item.isAvailable}
                      onClick={() => setBaseId(item.id)}
                    >
                      <IngredientSwatch item={item} />
                      <span className="pr-option-meta">
                        <strong>{item.name}</strong>
                        <span className="pr-muted" style={{ fontSize: '12px' }}>
                          {!item.isAvailable
                            ? 'Out of stock'
                            : isConflict
                              ? 'Insufficient stock for qty'
                              : (item.visualMeta && item.visualMeta.note) || 'Hand-stretched'}
                        </span>
                        <span style={{ color: 'var(--pr-gold)', fontSize: '13px', fontWeight: 700 }}>
                          {formatCurrency(item.priceAdjustment, item.currency)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 3. Sauce */}
            <section className="pr-glass-card" aria-labelledby="step-sauce">
              <h2 id="step-sauce" style={{ fontSize: '19px', marginBottom: '14px' }}>
                3. Signature Sauce (Select 1)
              </h2>
              <div className="pr-builder-options-grid">
                {ingredientsByCategory.sauce.map((item) => {
                  const isConflict = unavailableIds.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={sauceId === item.id}
                      className={`pr-option-tile pr-option-tile--with-swatch ${
                        sauceId === item.id ? 'pr-option-tile--selected' : ''
                      }`}
                      style={isConflict ? { borderColor: '#d71920' } : undefined}
                      disabled={!item.isAvailable}
                      onClick={() => setSauceId(item.id)}
                    >
                      <IngredientSwatch item={item} />
                      <span className="pr-option-meta">
                        <strong>{item.name}</strong>
                        <span className="pr-muted" style={{ fontSize: '12px' }}>
                          {!item.isAvailable
                            ? 'Out of stock'
                            : isConflict
                              ? 'Insufficient stock for qty'
                              : (item.visualMeta && item.visualMeta.note) || 'Signature sauce'}
                        </span>
                        <span style={{ color: 'var(--pr-gold)', fontSize: '13px', fontWeight: 700 }}>
                          +{formatCurrency(item.priceAdjustment, item.currency)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 4. Cheese */}
            <section className="pr-glass-card" aria-labelledby="step-cheese">
              <h2 id="step-cheese" style={{ fontSize: '19px', marginBottom: '14px' }}>
                4. Cheese Layer (Select 1)
              </h2>
              <div className="pr-builder-options-grid">
                {ingredientsByCategory.cheese.map((item) => {
                  const isConflict = unavailableIds.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={cheeseId === item.id}
                      className={`pr-option-tile pr-option-tile--with-swatch ${
                        cheeseId === item.id ? 'pr-option-tile--selected' : ''
                      }`}
                      style={isConflict ? { borderColor: '#d71920' } : undefined}
                      disabled={!item.isAvailable}
                      onClick={() => setCheeseId(item.id)}
                    >
                      <IngredientSwatch item={item} />
                      <span className="pr-option-meta">
                        <strong>{item.name}</strong>
                        <span className="pr-muted" style={{ fontSize: '12px' }}>
                          {!item.isAvailable
                            ? 'Out of stock'
                            : isConflict
                              ? 'Insufficient stock for qty'
                              : (item.visualMeta && item.visualMeta.note) || 'Fresh cheese'}
                        </span>
                        <span style={{ color: 'var(--pr-gold)', fontSize: '13px', fontWeight: 700 }}>
                          +{formatCurrency(item.priceAdjustment, item.currency)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 5. Vegetables (Up to 6) */}
            <section className="pr-glass-card" aria-labelledby="step-veggies">
              <h2 id="step-veggies" style={{ fontSize: '19px', marginBottom: '14px' }}>
                5. Fresh Vegetables &amp; Herbs ({selectedVeggies.length}/{maxVegetables})
              </h2>
              <div className="pr-builder-options-grid">
                {ingredientsByCategory.vegetable.map((item) => {
                  const selected = selectedVeggies.includes(item.id);
                  const isConflict = unavailableIds.includes(item.id);
                  const atLimit = !selected && selectedVeggies.length >= maxVegetables;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={selected}
                      className={`pr-option-tile pr-option-tile--with-swatch ${
                        selected ? 'pr-option-tile--selected' : ''
                      }`}
                      style={isConflict ? { borderColor: '#d71920' } : undefined}
                      disabled={(!item.isAvailable && !selected) || atLimit}
                      onClick={() =>
                        toggleTopping(item.id, selectedVeggies, setSelectedVeggies, maxVegetables)
                      }
                    >
                      <IngredientSwatch item={item} />
                      <span className="pr-option-meta">
                        <strong>{item.name}</strong>
                        <span className="pr-muted" style={{ fontSize: '12px' }}>
                          {!item.isAvailable
                            ? 'Out of stock'
                            : isConflict
                              ? 'Insufficient stock for qty'
                              : 'Available'}
                        </span>
                        <span style={{ color: 'var(--pr-gold)', fontSize: '13px', fontWeight: 700 }}>
                          +{formatCurrency(item.priceAdjustment, item.currency)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 6. Savory Meats (Up to 4) */}
            <section className="pr-glass-card" aria-labelledby="step-meats">
              <h2 id="step-meats" style={{ fontSize: '19px', marginBottom: '14px' }}>
                6. Savory Meats ({selectedMeats.length}/{maxMeats})
              </h2>
              <div className="pr-builder-options-grid">
                {ingredientsByCategory.meat.map((item) => {
                  const selected = selectedMeats.includes(item.id);
                  const isConflict = unavailableIds.includes(item.id);
                  const atLimit = !selected && selectedMeats.length >= maxMeats;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={selected}
                      className={`pr-option-tile pr-option-tile--with-swatch ${
                        selected ? 'pr-option-tile--selected' : ''
                      }`}
                      style={isConflict ? { borderColor: '#d71920' } : undefined}
                      disabled={(!item.isAvailable && !selected) || atLimit}
                      onClick={() =>
                        toggleTopping(item.id, selectedMeats, setSelectedMeats, maxMeats)
                      }
                    >
                      <IngredientSwatch item={item} />
                      <span className="pr-option-meta">
                        <strong>{item.name}</strong>
                        <span className="pr-muted" style={{ fontSize: '12px' }}>
                          {!item.isAvailable
                            ? 'Out of stock'
                            : isConflict
                              ? 'Insufficient stock for qty'
                              : 'Available'}
                        </span>
                        <span style={{ color: 'var(--pr-gold)', fontSize: '13px', fontWeight: 700 }}>
                          +{formatCurrency(item.priceAdjustment, item.currency)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
