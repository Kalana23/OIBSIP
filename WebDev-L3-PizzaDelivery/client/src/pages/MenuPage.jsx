import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useCart } from '../context/useCart';
import { useToast } from '../context/useToast';
import { ProductCard } from '../components/ProductCard';
import { ProductDetailModal } from '../components/ProductDetailModal';
import { PREVIEW_CATEGORIES, PREVIEW_MENU_ITEMS } from '../data/previewCatalog';

export function MenuPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialCategory = searchParams.get('category') || 'all';
  const [activeCategory, setActiveCategory] = useState(initialCategory);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('featured');
  const [selectedProduct, setSelectedProduct] = useState(null);

  const { addItem, openDrawer } = useCart();
  const { pushToast } = useToast();

  function selectCategory(categoryId) {
    setActiveCategory(categoryId);
    if (categoryId === 'all') {
      setSearchParams({});
    } else {
      setSearchParams({ category: categoryId });
    }
  }

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = PREVIEW_MENU_ITEMS.filter((item) => {
      const matchesCategory =
        activeCategory === 'all' ||
        item.category === activeCategory ||
        (Array.isArray(item.tags) && item.tags.includes(activeCategory));

      const matchesSearch =
        !q ||
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.ingredientsSummary.toLowerCase().includes(q);

      return matchesCategory && matchesSearch;
    });

    if (sortBy === 'price-asc') {
      return [...list].sort((a, b) => a.basePricePaise - b.basePricePaise);
    }
    if (sortBy === 'price-desc') {
      return [...list].sort((a, b) => b.basePricePaise - a.basePricePaise);
    }
    if (sortBy === 'name') {
      return [...list].sort((a, b) => a.name.localeCompare(b.name));
    }
    return list;
  }, [activeCategory, searchQuery, sortBy]);

  function handleQuickAdd(item, selectedSize = null) {
    const sizeLabel = selectedSize ? selectedSize.label : item.isPizza ? 'Regular (9")' : null;
    const sizeKey = selectedSize ? selectedSize.id : 'regular';
    const unitPricePaise = selectedSize
      ? item.basePricePaise + selectedSize.priceDeltaPaise
      : item.basePricePaise;

    addItem({
      cartKey: `${item.id}:${sizeKey}`,
      productId: item.id,
      name: item.name,
      image: item.image,
      sizeLabel,
      customizationSummary: item.ingredientsSummary,
      unitPricePaise,
      quantity: 1,
      isPreviewItem: true,
    });
    pushToast({
      title: 'Added to Cart',
      message: `${item.name}${sizeLabel ? ` (${sizeLabel})` : ''} added to your order.`,
      variant: 'success',
    });
    openDrawer();
  }

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">PIZZA RUSH &bull; Menu</span>
          <h1 className="pr-section-title">Signature Pizzas &amp; Pairings</h1>
          <p className="pr-section-subtitle">
            Explore handcrafted pizzas, oven-baked sides, chilled drinks, and desserts. Displayed
            items and INR pricing are shown in menu preview mode.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="pr-preview-tag">Menu Preview</span>
          <Link to="/build-pizza" className="pr-btn pr-btn--primary pr-btn--sm">
            Build Custom Pizza
          </Link>
        </div>
      </div>

      <div className="pr-filter-bar">
        <div style={{ flex: '1 1 280px', maxWidth: '420px' }}>
          <label htmlFor="menu-search" className="sr-only">
            Search pizzas or ingredients
          </label>
          <input
            id="menu-search"
            type="search"
            className="pr-input"
            placeholder="Search pizzas, toppings, or sides..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <label htmlFor="menu-sort" className="pr-muted" style={{ fontSize: '13px' }}>
            Sort by
          </label>
          <select
            id="menu-sort"
            className="pr-select"
            style={{ width: 'auto' }}
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
          >
            <option value="featured">Featured</option>
            <option value="price-asc">Price: Low to High</option>
            <option value="price-desc">Price: High to Low</option>
            <option value="name">Name (A–Z)</option>
          </select>
        </div>
      </div>

      <div className="pr-chip-row" role="tablist" aria-label="Menu categories">
        {PREVIEW_CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            role="tab"
            aria-selected={activeCategory === cat.id}
            className={`pr-chip ${activeCategory === cat.id ? 'pr-chip--active' : ''}`}
            onClick={() => selectCategory(cat.id)}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {filteredItems.length === 0 ? (
        <div className="pr-glass-card pr-empty-state">
          <h2 style={{ fontSize: '22px', marginBottom: '8px' }}>No matching menu items</h2>
          <p className="pr-muted" style={{ marginBottom: '18px' }}>
            Try clearing your search term or switching back to all categories.
          </p>
          <button
            type="button"
            className="pr-btn pr-btn--secondary"
            onClick={() => {
              setSearchQuery('');
              selectCategory('all');
            }}
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="pr-product-grid">
          {filteredItems.map((item) => (
            <ProductCard
              key={item.id}
              item={item}
              onQuickAdd={handleQuickAdd}
              onSelectDetail={setSelectedProduct}
            />
          ))}
        </div>
      )}

      <ProductDetailModal
        item={selectedProduct}
        onClose={() => setSelectedProduct(null)}
        onAddToCart={(cartItem) => {
          addItem(cartItem);
          pushToast({
            title: 'Added to Preview Cart',
            message: `${cartItem.name} added to your order.`,
            variant: 'success',
          });
          openDrawer();
        }}
      />
    </div>
  );
}
