import { useMemo, useState } from 'react';
import { useCart } from '../context/useCart';
import { useToast } from '../context/useToast';
import {
  IngredientSwatch,
  RealisticPizzaStage,
} from '../components/RealisticPizzaStage';
import {
  formatCurrency,
  PIZZA_SIZES,
  PREVIEW_BUILDER_INGREDIENTS,
  VISUAL_ASSETS,
} from '../data/previewCatalog';

const DEFAULT_BASE = PREVIEW_BUILDER_INGREDIENTS.base[0].id;
const DEFAULT_SAUCE = PREVIEW_BUILDER_INGREDIENTS.sauce[0].id;
const DEFAULT_CHEESE = PREVIEW_BUILDER_INGREDIENTS.cheese[0].id;

export function BuildPizzaPage() {
  const { addItem, openDrawer } = useCart();
  const { pushToast } = useToast();

  const [sizeId, setSizeId] = useState('medium');
  const [baseId, setBaseId] = useState(DEFAULT_BASE);
  const [sauceId, setSauceId] = useState(DEFAULT_SAUCE);
  const [cheeseId, setCheeseId] = useState(DEFAULT_CHEESE);
  const [selectedVeggies, setSelectedVeggies] = useState(['veg-basil', 'veg-cherry-tomato']);
  const [selectedMeats, setSelectedMeats] = useState(['meat-pepperoni']);
  const [viewMode, setViewMode] = useState('assembled');
  const [quantity, setQuantity] = useState(1);

  const selectedSize = PIZZA_SIZES.find((s) => s.id === sizeId) || PIZZA_SIZES[0];
  const selectedBase =
    PREVIEW_BUILDER_INGREDIENTS.base.find((b) => b.id === baseId) ||
    PREVIEW_BUILDER_INGREDIENTS.base[0];
  const selectedSauce =
    PREVIEW_BUILDER_INGREDIENTS.sauce.find((s) => s.id === sauceId) ||
    PREVIEW_BUILDER_INGREDIENTS.sauce[0];
  const selectedCheese =
    PREVIEW_BUILDER_INGREDIENTS.cheese.find((c) => c.id === cheeseId) ||
    PREVIEW_BUILDER_INGREDIENTS.cheese[0];

  const activeToppings = useMemo(() => {
    const meats = PREVIEW_BUILDER_INGREDIENTS.meat.filter((m) => selectedMeats.includes(m.id));
    const veggies = PREVIEW_BUILDER_INGREDIENTS.vegetable.filter((v) =>
      selectedVeggies.includes(v.id)
    );
    return [...meats, ...veggies];
  }, [selectedVeggies, selectedMeats]);

  const unitPricePaise = useMemo(() => {
    const toppingsSum = activeToppings.reduce((sum, t) => sum + t.pricePaise, 0);
    return (
      selectedSize.priceDeltaPaise +
      selectedBase.pricePaise +
      selectedSauce.pricePaise +
      selectedCheese.pricePaise +
      toppingsSum
    );
  }, [selectedSize, selectedBase, selectedSauce, selectedCheese, activeToppings]);

  const totalPaise = unitPricePaise * quantity;

  function toggleSelection(id, currentList, setter) {
    if (currentList.includes(id)) {
      setter(currentList.filter((item) => item !== id));
    } else if (currentList.length < 6) {
      setter([...currentList, id]);
    }
  }

  function handleReset() {
    setSizeId('medium');
    setBaseId(DEFAULT_BASE);
    setSauceId(DEFAULT_SAUCE);
    setCheeseId(DEFAULT_CHEESE);
    setSelectedVeggies(['veg-basil']);
    setSelectedMeats([]);
    setViewMode('assembled');
    setQuantity(1);
  }

  function handleAddCustomPizza() {
    const toppingNames = activeToppings.map((t) => t.name);
    const summaryParts = [
      selectedBase.name,
      selectedSauce.name,
      selectedCheese.name,
      ...(toppingNames.length > 0 ? toppingNames : ['No extra toppings']),
    ];

    const customKey = [
      'custom',
      sizeId,
      baseId,
      sauceId,
      cheeseId,
      ...selectedVeggies.slice().sort(),
      ...selectedMeats.slice().sort(),
    ].join('|');

    addItem({
      cartKey: customKey,
      productId: 'custom-pizza',
      name: 'Custom Crafted Pizza',
      image: VISUAL_ASSETS.deconstructedPizza,
      sizeLabel: selectedSize.label,
      customizationSummary: summaryParts.join(' · '),
      unitPricePaise,
      quantity,
      isPreviewItem: true,
    });

    pushToast({
      title: 'Custom Pizza Added',
      message: `${selectedSize.label} custom pizza added to your order.`,
      variant: 'success',
    });
    openDrawer();
  }

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">PIZZA RUSH &bull; Interactive Pizza Studio</span>
          <h1 className="pr-section-title">Build Your Own Pizza</h1>
          <p className="pr-section-subtitle">
            Select your crust, sauce, cheese, fresh vegetables, and savory meats—preview your
            creation assembled or inspect every floating layer in 3D exploded view.
          </p>
        </div>
        <span className="pr-preview-tag">Live Preview Pricing</span>
      </div>

      <div className="pr-builder-grid">
        {/* LEFT: STICKY REALISTIC PIZZA STAGE & LIVE SUMMARY */}
        <div className="pr-builder-sticky">
          <div className="pr-builder-stage">
            <div className="pr-builder-stage-head">
              <div>
                <span className="pr-eyebrow" style={{ marginBottom: '2px' }}>
                  Live Kitchen Preview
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
              <dl className="pr-meta-list" style={{ gridTemplateColumns: '86px 1fr' }}>
                <dt>Size</dt>
                <dd>{selectedSize.label}</dd>
                <dt>Base</dt>
                <dd>{selectedBase.name}</dd>
                <dt>Sauce</dt>
                <dd>{selectedSauce.name}</dd>
                <dt>Cheese</dt>
                <dd>{selectedCheese.name}</dd>
                <dt>Toppings</dt>
                <dd>
                  {activeToppings.length > 0
                    ? activeToppings.map((t) => t.name).join(', ')
                    : 'Cheese & Sauce Only'}
                </dd>
              </dl>

              <div className="pr-builder-price-row">
                <div className="pr-qty-controls">
                  <button
                    type="button"
                    className="pr-qty-btn"
                    aria-label="Decrease custom pizza quantity"
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  >
                    −
                  </button>
                  <span style={{ fontWeight: 700 }}>{quantity}</span>
                  <button
                    type="button"
                    className="pr-qty-btn"
                    aria-label="Increase custom pizza quantity"
                    onClick={() => setQuantity((q) => Math.min(10, q + 1))}
                  >
                    +
                  </button>
                </div>

                <div style={{ textAlign: 'right' }}>
                  <div className="pr-muted" style={{ fontSize: '12px' }}>
                    Estimated Preview Price
                  </div>
                  <strong className="pr-builder-price-val">{formatCurrency(totalPaise)}</strong>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '10px', marginTop: '16px' }}>
                <button
                  type="button"
                  className="pr-btn pr-btn--primary"
                  style={{ flex: 1 }}
                  onClick={handleAddCustomPizza}
                >
                  Add Custom Pizza to Cart
                </button>
                <button type="button" className="pr-btn pr-btn--ghost" onClick={handleReset}>
                  Reset
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT: STEP-BY-STEP INGREDIENT SELECTORS WITH REALISTIC SWATCHES */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
          <section className="pr-glass-card" aria-labelledby="step-size">
            <h2 id="step-size" style={{ fontSize: '19px', marginBottom: '14px' }}>
              1. Choose Size
            </h2>
            <div className="pr-chip-row" style={{ marginBottom: 0 }}>
              {PIZZA_SIZES.map((sz) => (
                <button
                  key={sz.id}
                  type="button"
                  aria-pressed={sizeId === sz.id}
                  className={`pr-chip ${sizeId === sz.id ? 'pr-chip--active' : ''}`}
                  onClick={() => setSizeId(sz.id)}
                >
                  {sz.label}{' '}
                  {sz.priceDeltaPaise > 0 ? `(+${formatCurrency(sz.priceDeltaPaise)})` : '(Base)'}
                </button>
              ))}
            </div>
          </section>

          <section className="pr-glass-card" aria-labelledby="step-base">
            <h2 id="step-base" style={{ fontSize: '19px', marginBottom: '14px' }}>
              2. Pizza Base
            </h2>
            <div className="pr-builder-options-grid">
              {PREVIEW_BUILDER_INGREDIENTS.base.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={baseId === item.id}
                  className={`pr-option-tile pr-option-tile--with-swatch ${
                    baseId === item.id ? 'pr-option-tile--selected' : ''
                  }`}
                  disabled={!item.available}
                  onClick={() => setBaseId(item.id)}
                >
                  <IngredientSwatch item={item} />
                  <span className="pr-option-meta">
                    <strong>{item.name}</strong>
                    <span className="pr-muted" style={{ fontSize: '12px' }}>
                      {item.note}
                    </span>
                    <span style={{ color: 'var(--pr-gold)', fontSize: '13px', fontWeight: 700 }}>
                      {formatCurrency(item.pricePaise)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="pr-glass-card" aria-labelledby="step-sauce">
            <h2 id="step-sauce" style={{ fontSize: '19px', marginBottom: '14px' }}>
              3. Signature Sauce
            </h2>
            <div className="pr-builder-options-grid">
              {PREVIEW_BUILDER_INGREDIENTS.sauce.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={sauceId === item.id}
                  className={`pr-option-tile pr-option-tile--with-swatch ${
                    sauceId === item.id ? 'pr-option-tile--selected' : ''
                  }`}
                  disabled={!item.available}
                  onClick={() => setSauceId(item.id)}
                >
                  <IngredientSwatch item={item} />
                  <span className="pr-option-meta">
                    <strong>{item.name}</strong>
                    <span className="pr-muted" style={{ fontSize: '12px' }}>
                      {item.note}
                    </span>
                    <span style={{ color: 'var(--pr-gold)', fontSize: '13px', fontWeight: 700 }}>
                      +{formatCurrency(item.pricePaise)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="pr-glass-card" aria-labelledby="step-cheese">
            <h2 id="step-cheese" style={{ fontSize: '19px', marginBottom: '14px' }}>
              4. Cheese Layer
            </h2>
            <div className="pr-builder-options-grid">
              {PREVIEW_BUILDER_INGREDIENTS.cheese.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={cheeseId === item.id}
                  className={`pr-option-tile pr-option-tile--with-swatch ${
                    cheeseId === item.id ? 'pr-option-tile--selected' : ''
                  }`}
                  disabled={!item.available}
                  onClick={() => setCheeseId(item.id)}
                >
                  <IngredientSwatch item={item} />
                  <span className="pr-option-meta">
                    <strong>{item.name}</strong>
                    <span className="pr-muted" style={{ fontSize: '12px' }}>
                      {item.note}
                    </span>
                    <span style={{ color: 'var(--pr-gold)', fontSize: '13px', fontWeight: 700 }}>
                      +{formatCurrency(item.pricePaise)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="pr-glass-card" aria-labelledby="step-veggies">
            <h2 id="step-veggies" style={{ fontSize: '19px', marginBottom: '14px' }}>
              5. Fresh Vegetables &amp; Herbs (Up to 6)
            </h2>
            <div className="pr-builder-options-grid">
              {PREVIEW_BUILDER_INGREDIENTS.vegetable.map((item) => {
                const selected = selectedVeggies.includes(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={selected}
                    className={`pr-option-tile pr-option-tile--with-swatch ${
                      selected ? 'pr-option-tile--selected' : ''
                    }`}
                    disabled={!item.available}
                    onClick={() => toggleSelection(item.id, selectedVeggies, setSelectedVeggies)}
                  >
                    <IngredientSwatch item={item} />
                    <span className="pr-option-meta">
                      <strong>{item.name}</strong>
                      <span style={{ color: 'var(--pr-gold)', fontSize: '13px', fontWeight: 700 }}>
                        +{formatCurrency(item.pricePaise)}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="pr-glass-card" aria-labelledby="step-meats">
            <h2 id="step-meats" style={{ fontSize: '19px', marginBottom: '14px' }}>
              6. Savory Meats (Optional)
            </h2>
            <div className="pr-builder-options-grid">
              {PREVIEW_BUILDER_INGREDIENTS.meat.map((item) => {
                const selected = selectedMeats.includes(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={selected}
                    className={`pr-option-tile pr-option-tile--with-swatch ${
                      selected ? 'pr-option-tile--selected' : ''
                    }`}
                    disabled={!item.available}
                    onClick={() => toggleSelection(item.id, selectedMeats, setSelectedMeats)}
                  >
                    <IngredientSwatch item={item} />
                    <span className="pr-option-meta">
                      <strong>{item.name}</strong>
                      <span className="pr-muted" style={{ fontSize: '12px' }}>
                        {item.available ? 'Available' : 'Out of stock'}
                      </span>
                      <span style={{ color: 'var(--pr-gold)', fontSize: '13px', fontWeight: 700 }}>
                        +{formatCurrency(item.pricePaise)}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
