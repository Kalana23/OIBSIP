import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../App';
import { AuthProvider } from '../context/AuthContext';
import { CatalogClientProvider } from '../context/CatalogClientContext';
import { CartProvider } from '../context/CartContext';
import { ToastProvider } from '../context/ToastContext';
import { ApiError, createAuthClient } from '../services/authClient';
import { useCart } from '../context/useCart';

const IDS = {
  pizza1: '65f100000000000000000101',
  drink1: '65f100000000000000000102',
  soldOutPizza: '65f100000000000000000103',
  base1: '65f100000000000000000201',
  sauce1: '65f100000000000000000202',
  cheese1: '65f100000000000000000203',
  vegs: [
    '65f100000000000000000301',
    '65f100000000000000000302',
    '65f100000000000000000303',
    '65f100000000000000000304',
    '65f100000000000000000305',
    '65f100000000000000000306',
    '65f100000000000000000307',
  ],
  meats: [
    '65f100000000000000000401',
    '65f100000000000000000402',
    '65f100000000000000000403',
    '65f100000000000000000404',
    '65f100000000000000000405',
  ],
};

function makeMeta() {
  return {
    currency: 'INR',
    categories: [
      { id: 'classic', label: 'Classic' },
      { id: 'spicy', label: 'Spicy' },
      { id: 'drinks', label: 'Drinks' },
    ],
    heatLevels: ['None', 'Mild', 'Medium', 'Hot', 'Extra Hot'],
    sizeTiers: [
      { id: 'regular', label: 'Regular (9")', shortLabel: 'Regular', priceDelta: 0, recipeMultiplier: 1 },
      { id: 'medium', label: 'Medium (12")', shortLabel: 'Medium', priceDelta: 14000, recipeMultiplier: 1.5 },
      { id: 'large', label: 'Large (15")', shortLabel: 'Large', priceDelta: 26000, recipeMultiplier: 2 },
    ],
    builderRules: {
      maxVegetables: 6,
      maxMeats: 4,
      maxQuantity: 20,
    },
  };
}

function makeRichIngredients() {
  const ingredientsByCategory = {
    base: [{ id: IDS.base1, slug: 'neapolitan-sourdough', name: 'Neapolitan Sourdough', category: 'base', priceAdjustment: 0, isAvailable: true, maxOrderableQuantity: 40 }],
    sauce: [{ id: IDS.sauce1, slug: 'san-marzano-tomato', name: 'San Marzano Tomato', category: 'sauce', priceAdjustment: 0, isAvailable: true, maxOrderableQuantity: 40 }],
    cheese: [{ id: IDS.cheese1, slug: 'fior-di-latte', name: 'Fior di Latte', category: 'cheese', priceAdjustment: 4000, isAvailable: true, maxOrderableQuantity: 40 }],
    vegetable: IDS.vegs.map((id, i) => ({
      id,
      slug: `veg-${i + 1}`,
      name: `Garden Veg ${i + 1}`,
      category: 'vegetable',
      priceAdjustment: 2500,
      isAvailable: true,
      maxOrderableQuantity: 40,
    })),
    meat: IDS.meats.map((id, i) => ({
      id,
      slug: `meat-${i + 1}`,
      name: `Smoked Meat ${i + 1}`,
      category: 'meat',
      priceAdjustment: 7000,
      isAvailable: true,
      maxOrderableQuantity: 40,
    })),
  };
  return {
    ingredientsByCategory,
    flat: Object.values(ingredientsByCategory).flat(),
  };
}

function makeSampleProducts() {
  return [
    {
      id: IDS.pizza1,
      slug: 'inferno-pepperoni',
      name: 'Inferno Pepperoni',
      description: 'Charred sourdough with crispy pepperoni.',
      image: 'pizza-pepperoni.jpg',
      itemKind: 'pizza',
      isPizza: true,
      category: 'spicy',
      tags: ['bestseller'],
      heatLevel: 'Hot',
      featured: true,
      basePrice: 49900,
      currency: 'INR',
      sizeOptions: [
        { id: 'regular', label: 'Regular (9")', shortLabel: 'Regular', priceDelta: 0, recipeMultiplier: 1, price: 49900, isAvailable: true, maxOrderableQuantity: 2 },
        { id: 'medium', label: 'Medium (12")', shortLabel: 'Medium', priceDelta: 14000, recipeMultiplier: 1.5, price: 63900, isAvailable: true, maxOrderableQuantity: 2 },
        { id: 'large', label: 'Large (15")', shortLabel: 'Large', priceDelta: 26000, recipeMultiplier: 2, price: 75900, isAvailable: false, maxOrderableQuantity: 0 },
      ],
      inventoryTracked: true,
      isAvailable: true,
      maxOrderableQuantity: 2,
      recipe: [{ ingredientId: IDS.base1, name: 'Neapolitan Sourdough', category: 'base', quantity: 1, isAvailable: true }],
    },
    {
      id: IDS.drink1,
      slug: 'spiced-cola-craft',
      name: 'Spiced Craft Cola',
      description: 'Chilled artisanal cola with lime.',
      image: 'brand-oven.jpg',
      itemKind: 'drink',
      isPizza: false,
      category: 'drinks',
      tags: ['chilled'],
      heatLevel: 'None',
      featured: false,
      basePrice: 11900,
      currency: 'INR',
      sizeOptions: [],
      inventoryTracked: false,
      isAvailable: true,
      maxOrderableQuantity: null,
      recipe: [],
    },
    {
      id: IDS.soldOutPizza,
      slug: 'truffle-mushroom-out',
      name: 'Truffle Forest Out',
      description: 'Currently out of stock.',
      image: 'pizza-veggie.jpg',
      itemKind: 'pizza',
      isPizza: true,
      category: 'vegetarian',
      tags: [],
      heatLevel: 'None',
      featured: false,
      basePrice: 45900,
      currency: 'INR',
      sizeOptions: [
        { id: 'regular', label: 'Regular (9")', shortLabel: 'Regular', priceDelta: 0, recipeMultiplier: 1, price: 45900, isAvailable: false, maxOrderableQuantity: 0 },
      ],
      inventoryTracked: true,
      isAvailable: false,
      maxOrderableQuantity: 0,
      recipe: [],
    },
  ];
}

function buildQuoteResponse(payload, overrideUnitTotal = null) {
  const sizeDelta = payload.sizeId === 'large' ? 26000 : payload.sizeId === 'medium' ? 14000 : 0;
  const vegSub = (payload.vegetableIds?.length || 0) * 2500;
  const meatSub = (payload.meatIds?.length || 0) * 7000;
  const unitTotal = overrideUnitTotal ?? 33900 + sizeDelta + vegSub + meatSub;
  const qty = payload.quantity || 1;
  return {
    quoteStatus: 'ESTIMATE_NON_BINDING',
    binding: false,
    inventoryReserved: false,
    generatedAt: new Date().toISOString(),
    currency: 'INR',
    quantity: qty,
    size: {
      id: payload.sizeId,
      label: payload.sizeId === 'medium' ? 'Medium (12")' : 'Regular (9")',
      shortLabel: payload.sizeId === 'medium' ? 'Medium' : 'Regular',
      priceDelta: sizeDelta,
      recipeMultiplier: payload.sizeId === 'medium' ? 1.5 : 1,
    },
    selections: {
      sizeId: payload.sizeId,
      baseId: payload.baseId,
      sauceId: payload.sauceId,
      cheeseId: payload.cheeseId,
      vegetableIds: payload.vegetableIds || [],
      meatIds: payload.meatIds || [],
    },
    items: {
      base: { id: IDS.base1, name: 'Neapolitan Sourdough', priceAdjustment: 0 },
      sauce: { id: IDS.sauce1, name: 'San Marzano Tomato', priceAdjustment: 0 },
      cheese: { id: IDS.cheese1, name: 'Fior di Latte', priceAdjustment: 4000 },
      vegetables: (payload.vegetableIds || []).map((id) => ({ id, name: 'Garden Veg', priceAdjustment: 2500 })),
      meats: (payload.meatIds || []).map((id) => ({ id, name: 'Smoked Meat', priceAdjustment: 7000 })),
    },
    pricing: {
      currency: 'INR',
      sizeDelta,
      basePrice: 29900,
      saucePrice: 0,
      cheesePrice: 4000,
      vegetableSubtotal: vegSub,
      meatSubtotal: meatSub,
      toppingsPrice: vegSub + meatSub,
      unitTotal,
      quantity: qty,
      lineTotal: unitTotal * qty,
    },
    availability: {
      isAvailable: true,
      maxOrderableQuantity: 20,
    },
  };
}

function renderWithCatalog(initialEntries, catalogClient, extraChildren = null) {
  const authClient = createAuthClient({
    baseUrl: 'http://localhost:5000',
    fetchImpl: vi.fn(async () => new Response(JSON.stringify({ success: false }), { status: 401 })),
    locks: null,
    BroadcastChannel: null,
  });

  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <ToastProvider>
        <CatalogClientProvider client={catalogClient}>
          <CartProvider>
            <AuthProvider client={authClient} skipInitialBootstrap={true}>
              {extraChildren}
              <AppRoutes />
            </AuthProvider>
          </CartProvider>
        </CatalogClientProvider>
      </ToastProvider>
    </MemoryRouter>
  );
}

describe('Phase 04 Step 20 — Public Catalog, Product Detail Modal, Custom Builder & Cart QA', () => {
  it('renders honest empty catalog state when live DB has zero products (never falls back to mock preview items)', async () => {
    const catalogClient = {
      listPizzas: vi.fn(async () => ({
        items: [],
        pagination: { page: 1, limit: 12, totalItems: 0, totalPages: 1, hasNextPage: false, hasPrevPage: false },
      })),
      getCatalogMeta: vi.fn(async () => makeMeta()),
      getPizzaById: vi.fn(),
      listIngredients: vi.fn(),
      quoteCustomPizza: vi.fn(),
    };

    renderWithCatalog(['/menu'], catalogClient);

    expect(await screen.findByText(/Menu catalog is currently empty/i)).toBeInTheDocument();
    expect(screen.queryByText('Inferno Cupped Pepperoni')).not.toBeInTheDocument();
  });

  it('handles catalog API failure with Try Again button without falling back to preview data', async () => {
    const user = userEvent.setup();
    let callCount = 0;
    const products = makeSampleProducts();

    const catalogClient = {
      listPizzas: vi.fn(async () => {
        callCount += 1;
        if (callCount === 1) {
          throw new ApiError('Database unreachable', { status: 503, code: 'DB_UNAVAILABLE' });
        }
        return {
          items: [products[0]],
          pagination: { page: 1, limit: 12, totalItems: 1, totalPages: 1, hasNextPage: false, hasPrevPage: false },
        };
      }),
      getCatalogMeta: vi.fn(async () => makeMeta()),
      getPizzaById: vi.fn(),
      listIngredients: vi.fn(),
      quoteCustomPizza: vi.fn(),
    };

    renderWithCatalog(['/menu'], catalogClient);

    expect(await screen.findByText(/Database unreachable/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Try Again/i }));
    expect(await screen.findByText('Inferno Pepperoni')).toBeInTheDocument();
  });

  it('opens ProductDetailModal via live GET /api/pizzas/:id, enforces size availability & non-pizza untracked policy', async () => {
    const user = userEvent.setup();
    const products = makeSampleProducts();

    const catalogClient = {
      listPizzas: vi.fn(async () => ({
        items: products,
        pagination: { page: 1, limit: 12, totalItems: 3, totalPages: 1, hasNextPage: false, hasPrevPage: false },
      })),
      getCatalogMeta: vi.fn(async () => makeMeta()),
      getPizzaById: vi.fn(async (id) => products.find((p) => p.id === id)),
      listIngredients: vi.fn(),
      quoteCustomPizza: vi.fn(),
    };

    renderWithCatalog(['/menu'], catalogClient);

    expect(await screen.findByText('Inferno Pepperoni')).toBeInTheDocument();
    expect(screen.getByText('Spiced Craft Cola')).toBeInTheDocument();

    // Drink image must use honest branded fallback (not pizza/oven jpg)
    const drinkImg = screen.getByAltText(/Spiced Craft Cola/i);
    expect(drinkImg.getAttribute('src')).toContain('data:image/svg+xml');

    // Open ProductDetailModal for pizza -> Large is unavailable
    const detailBtns = screen.getAllByRole('button', { name: /Details/i });
    await user.click(detailBtns[0]);
    expect(catalogClient.getPizzaById).toHaveBeenCalledWith(IDS.pizza1, expect.any(Object));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Large \(15"\)/i })).toBeDisabled();
    });

    // Close modal & open Drink modal -> inventoryTracked=false, maxOrderableQuantity=null
    await user.click(screen.getByRole('button', { name: /Close product details/i }));
    await user.click(screen.getAllByRole('button', { name: /Details/i })[1]);
    expect(await screen.findByText(/inventory untracked; max 20 per line/i)).toBeInTheDocument();
    expect(screen.queryByText(/unlimited/i)).not.toBeInTheDocument();
  });

  it('enforces custom builder 6-veg cap, 4-meat cap, out-of-order protection, 409 highlighting, and 429 safe handling', async () => {
    const user = userEvent.setup();
    const ingData = makeRichIngredients();

    let quoteMode = 'ok';
    let deferredFirstResolve = null;
    let quoteCallCount = 0;

    const catalogClient = {
      listPizzas: vi.fn(async () => ({ items: [], pagination: { page: 1, limit: 12, totalItems: 0, totalPages: 1 } })),
      getCatalogMeta: vi.fn(async () => makeMeta()),
      listIngredients: vi.fn(async () => ingData),
      getPizzaById: vi.fn(),
      quoteCustomPizza: vi.fn(async (payload) => {
        quoteCallCount += 1;
        if (quoteMode === 'out_of_order_first') {
          quoteMode = 'ok';
          return new Promise((resolve) => {
            deferredFirstResolve = () => resolve(buildQuoteResponse(payload, 99999));
          });
        }
        if (quoteMode === '409') {
          throw new ApiError('Selected meat is out of stock.', {
            status: 409,
            code: 'OUT_OF_STOCK',
            details: { unavailableIngredientIds: [IDS.meats[0]] },
          });
        }
        if (quoteMode === '429') {
          throw new ApiError('Too many quote requests.', {
            status: 429,
            code: 'RATE_LIMITED',
          });
        }
        return buildQuoteResponse(payload);
      }),
    };

    renderWithCatalog(['/build-pizza'], catalogClient);

    // Wait for initial quote
    expect(await screen.findByText('Garden Veg 1')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Add Custom Pizza to Cart' })).not.toBeDisabled();
    });

    // Enforce max 6 vegetables -> 7th vegetable disabled
    for (let i = 1; i <= 6; i += 1) {
      await user.click(screen.getByRole('button', { name: new RegExp(`Garden Veg ${i}`, 'i') }));
    }
    expect(screen.getByRole('button', { name: /Garden Veg 7/i })).toBeDisabled();

    // Enforce max 4 meats -> 5th meat disabled
    for (let i = 1; i <= 4; i += 1) {
      await user.click(screen.getByRole('button', { name: new RegExp(`Smoked Meat ${i}`, 'i') }));
    }
    expect(screen.getByRole('button', { name: /Smoked Meat 5/i })).toBeDisabled();

    // Out-of-order response guard: start slow request, then supersede with newer request
    quoteMode = 'out_of_order_first';
    await user.click(screen.getByRole('button', { name: /Garden Veg 6/i }));
    await waitFor(() => expect(deferredFirstResolve).not.toBeNull());
    await user.click(screen.getByRole('button', { name: /Garden Veg 5/i }));
    // Resolve stale quote late — UI must NOT display ₹999.99
    deferredFirstResolve();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Add Custom Pizza to Cart' })).not.toBeDisabled();
    });
    expect(screen.queryByText(/₹999\.99/)).not.toBeInTheDocument();

    // 409 OUT_OF_STOCK highlights offending ingredient & disables Add to Cart
    quoteMode = '409';
    await user.click(screen.getByRole('button', { name: /Garden Veg 4/i }));
    expect(await screen.findByText(/Selected meat is out of stock\./i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Custom Pizza to Cart' })).toBeDisabled();

    // 429 RATE_LIMITED displays calm message without retry loop
    quoteMode = '429';
    const callsBefore429 = quoteCallCount;
    await user.click(screen.getByRole('button', { name: /Garden Veg 3/i }));
    expect((await screen.findAllByText(/Quote rate limit reached/i)).length).toBeGreaterThan(0);
    expect(quoteCallCount).toBe(callsBefore429 + 1);
  });

  it('detects legacy preview cart items, blocks checkout, and preserves honest zero-invented-fee subtotals', async () => {
    const user = userEvent.setup();
    const catalogClient = {
      listPizzas: vi.fn(async () => ({ items: [], pagination: { page: 1, limit: 12, totalItems: 0, totalPages: 1 } })),
      getCatalogMeta: vi.fn(async () => makeMeta()),
      listIngredients: vi.fn(),
      getPizzaById: vi.fn(),
      quoteCustomPizza: vi.fn(),
    };

    function LegacyInjector() {
      const { addItem } = useCart();
      return (
        <button
          type="button"
          onClick={() =>
            addItem({
              cartKey: 'legacy-1',
              productId: 'preview-old-slug',
              name: 'Legacy Preview Pizza',
              unitPricePaise: 44900,
              quantity: 1,
            })
          }
        >
          Inject Legacy Item
        </button>
      );
    }

    renderWithCatalog(['/cart'], catalogClient, <LegacyInjector />);

    await user.click(screen.getByRole('button', { name: 'Inject Legacy Item' }));

    expect(await screen.findByText('Legacy Preview Pizza')).toBeInTheDocument();
    expect(screen.getByText(/Legacy Preview Items Detected/i)).toBeInTheDocument();
    expect(screen.getByText(/Calculated at checkout/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Remove Legacy Preview Items to Continue/i })).toBeDisabled();

    // Remove legacy item restores honest empty cart
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText(/Your shopping cart is empty/i)).toBeInTheDocument();
  });

  it('reprices custom pizza cart items via live POST /api/builder/quote when quantity changes', async () => {
    const user = userEvent.setup();
    const quoteSpy = vi.fn(async (payload) => buildQuoteResponse(payload));
    const catalogClient = {
      listPizzas: vi.fn(async () => ({ items: [], pagination: { page: 1, limit: 12, totalItems: 0, totalPages: 1 } })),
      getCatalogMeta: vi.fn(async () => makeMeta()),
      listIngredients: vi.fn(),
      getPizzaById: vi.fn(),
      quoteCustomPizza: quoteSpy,
    };

    function CustomCartInjector() {
      const { addItem } = useCart();
      return (
        <button
          type="button"
          onClick={() =>
            addItem({
              itemType: 'custom',
              cartKey: `custom|regular|${IDS.base1}|${IDS.sauce1}|${IDS.cheese1}||`,
              productId: null,
              name: 'Custom Crafted Pizza',
              sizeId: 'regular',
              sizeLabel: 'Regular (9")',
              customSelections: {
                sizeId: 'regular',
                baseId: IDS.base1,
                sauceId: IDS.sauce1,
                cheeseId: IDS.cheese1,
                vegetableIds: [],
                meatIds: [],
              },
              unitPricePaise: 33900,
              currency: 'INR',
              quantity: 1,
              quoteStatus: 'ESTIMATE_NON_BINDING',
            })
          }
        >
          Inject Custom Pizza
        </button>
      );
    }

    renderWithCatalog(['/cart'], catalogClient, <CustomCartInjector />);
    await user.click(screen.getByRole('button', { name: 'Inject Custom Pizza' }));
    expect(await screen.findByText('Custom Crafted Pizza')).toBeInTheDocument();

    // Increasing quantity triggers live server re-quote
    await user.click(screen.getByRole('button', { name: /Increase quantity for Custom Crafted Pizza/i }));
    await waitFor(() => {
      expect(quoteSpy).toHaveBeenCalledWith(expect.objectContaining({ quantity: 2 }));
    });
  });
});
