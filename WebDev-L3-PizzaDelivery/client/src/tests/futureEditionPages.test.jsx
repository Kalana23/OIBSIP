import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../App';
import { AuthProvider } from '../context/AuthContext';
import { CatalogClientProvider } from '../context/CatalogClientContext';
import { CartProvider } from '../context/CartContext';
import { ToastProvider } from '../context/ToastContext';
import { createAuthClient } from '../services/authClient';

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const SAMPLE_IDS = {
  pizza1: '65f000000000000000000101',
  pizza2: '65f000000000000000000102',
  base1: '65f000000000000000000201',
  sauce1: '65f000000000000000000202',
  cheese1: '65f000000000000000000203',
  veg1: '65f000000000000000000204',
  meat1: '65f000000000000000000205',
};

function createMockCatalogClient() {
  const pizzas = [
    {
      id: SAMPLE_IDS.pizza1,
      slug: 'inferno-cupped-pepperoni',
      name: 'Inferno Cupped Pepperoni',
      description: 'Double-cupped beef pepperoni with charred crust and hot honey glaze.',
      image: 'pizza-pepperoni.jpg',
      itemKind: 'pizza',
      isPizza: true,
      category: 'spicy',
      tags: ['bestseller', 'wood-fired'],
      heatLevel: 'Hot',
      featured: true,
      basePrice: 54900,
      currency: 'INR',
      sizeOptions: [
        { id: 'regular', label: 'Regular (9")', shortLabel: 'Regular', priceDelta: 0, recipeMultiplier: 1, price: 54900, isAvailable: true, maxOrderableQuantity: 10 },
        { id: 'medium', label: 'Medium (12")', shortLabel: 'Medium', priceDelta: 14000, recipeMultiplier: 1.5, price: 68900, isAvailable: true, maxOrderableQuantity: 8 },
        { id: 'large', label: 'Large (15")', shortLabel: 'Large', priceDelta: 26000, recipeMultiplier: 2, price: 80900, isAvailable: true, maxOrderableQuantity: 6 },
      ],
      inventoryTracked: true,
      isAvailable: true,
      maxOrderableQuantity: 10,
      recipe: [{ ingredientId: SAMPLE_IDS.base1, name: 'Neapolitan Sourdough', category: 'base', quantity: 1, isAvailable: true }],
    },
    {
      id: SAMPLE_IDS.pizza2,
      slug: 'smoked-bbq-fire-chicken',
      name: 'Smoked BBQ Fire Chicken',
      description: 'Oak-smoked chicken with caramelized onions and tangy glaze.',
      image: 'pizza-chicken.jpg',
      itemKind: 'pizza',
      isPizza: true,
      category: 'chicken',
      tags: ['chef-special'],
      heatLevel: 'Medium',
      featured: true,
      basePrice: 52900,
      currency: 'INR',
      sizeOptions: [
        { id: 'regular', label: 'Regular (9")', shortLabel: 'Regular', priceDelta: 0, recipeMultiplier: 1, price: 52900, isAvailable: true, maxOrderableQuantity: 12 },
        { id: 'medium', label: 'Medium (12")', shortLabel: 'Medium', priceDelta: 14000, recipeMultiplier: 1.5, price: 66900, isAvailable: true, maxOrderableQuantity: 8 },
        { id: 'large', label: 'Large (15")', shortLabel: 'Large', priceDelta: 26000, recipeMultiplier: 2, price: 78900, isAvailable: true, maxOrderableQuantity: 6 },
      ],
      inventoryTracked: true,
      isAvailable: true,
      maxOrderableQuantity: 12,
      recipe: [{ ingredientId: SAMPLE_IDS.base1, name: 'Neapolitan Sourdough', category: 'base', quantity: 1, isAvailable: true }],
    },
  ];

  const ingredientsByCategory = {
    base: [{ id: SAMPLE_IDS.base1, slug: 'neapolitan-sourdough', name: 'Neapolitan Sourdough', category: 'base', priceAdjustment: 0, isAvailable: true, maxOrderableQuantity: 30, visualMeta: { crustTone: '#d99a4e', rimShade: '#9e5d24' } }],
    sauce: [{ id: SAMPLE_IDS.sauce1, slug: 'san-marzano-tomato', name: 'San Marzano Tomato', category: 'sauce', priceAdjustment: 0, isAvailable: true, maxOrderableQuantity: 30, visualMeta: { sauceTint: '#c8281e', sauceDeep: '#8c1711' } }],
    cheese: [{ id: SAMPLE_IDS.cheese1, slug: 'fior-di-latte', name: 'Fior di Latte', category: 'cheese', priceAdjustment: 4000, isAvailable: true, maxOrderableQuantity: 30, visualMeta: { cheeseTint: '#fff2cc', cheeseBlister: '#d4943a' } }],
    vegetable: [{ id: SAMPLE_IDS.veg1, slug: 'sweet-basil', name: 'Sweet Basil', category: 'vegetable', priceAdjustment: 3000, isAvailable: true, maxOrderableQuantity: 30, visualMeta: { sprite: 'basil' } }],
    meat: [{ id: SAMPLE_IDS.meat1, slug: 'flame-grilled-chicken', name: 'Flame-Grilled Chicken', category: 'meat', priceAdjustment: 8000, isAvailable: true, maxOrderableQuantity: 30, visualMeta: { sprite: 'chicken' } }],
  };

  return {
    listPizzas: vi.fn(async (params = {}) => {
      let filtered = [...pizzas];
      if (params.search) {
        const q = params.search.toLowerCase();
        filtered = filtered.filter((p) => p.name.toLowerCase().includes(q));
      }
      if (params.category && params.category !== 'all') {
        filtered = filtered.filter((p) => p.category === params.category);
      }
      if (params.featured) {
        filtered = filtered.filter((p) => p.featured);
      }
      return {
        items: filtered,
        pagination: { page: 1, limit: 12, totalItems: filtered.length, totalPages: 1, hasNextPage: false, hasPrevPage: false },
      };
    }),
    getPizzaById: vi.fn(async (id) => pizzas.find((p) => p.id === id) || pizzas[0]),
    listIngredients: vi.fn(async () => ({
      ingredientsByCategory,
      flat: Object.values(ingredientsByCategory).flat(),
    })),
    getCatalogMeta: vi.fn(async () => ({
      currency: 'INR',
      categories: [
        { id: 'classic', label: 'Classic' },
        { id: 'chicken', label: 'Chicken' },
        { id: 'spicy', label: 'Spicy' },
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
    })),
    quoteCustomPizza: vi.fn(async (payload) => {
      const sizeDelta = payload.sizeId === 'large' ? 26000 : payload.sizeId === 'medium' ? 14000 : 0;
      const meatSubtotal = (payload.meatIds?.length || 0) * 8000;
      const vegetableSubtotal = (payload.vegetableIds?.length || 0) * 3000;
      const unitTotal = 29900 + sizeDelta + 4000 + meatSubtotal + vegetableSubtotal;
      const quantity = payload.quantity || 1;
      return {
        quoteStatus: 'ESTIMATE_NON_BINDING',
        binding: false,
        inventoryReserved: false,
        generatedAt: new Date().toISOString(),
        currency: 'INR',
        quantity,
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
          base: { id: SAMPLE_IDS.base1, name: 'Neapolitan Sourdough', priceAdjustment: 0 },
          sauce: { id: SAMPLE_IDS.sauce1, name: 'San Marzano Tomato', priceAdjustment: 0 },
          cheese: { id: SAMPLE_IDS.cheese1, name: 'Fior di Latte', priceAdjustment: 4000 },
          vegetables: (payload.vegetableIds || []).map(() => ({ id: SAMPLE_IDS.veg1, name: 'Sweet Basil', priceAdjustment: 3000 })),
          meats: (payload.meatIds || []).map(() => ({ id: SAMPLE_IDS.meat1, name: 'Flame-Grilled Chicken', priceAdjustment: 8000 })),
        },
        pricing: {
          currency: 'INR',
          sizeDelta,
          basePrice: 29900,
          saucePrice: 0,
          cheesePrice: 4000,
          vegetableSubtotal,
          meatSubtotal,
          toppingsPrice: vegetableSubtotal + meatSubtotal,
          unitTotal,
          quantity,
          lineTotal: unitTotal * quantity,
        },
        availability: {
          isAvailable: true,
          maxOrderableQuantity: 10,
        },
      };
    }),
  };
}

function renderFutureApp(initialEntries = ['/'], fetchImpl = null, catalogClient = createMockCatalogClient()) {
  const client = createAuthClient({
    baseUrl: 'http://localhost:5000',
    fetchImpl:
      fetchImpl ||
      vi.fn(async () =>
        jsonResponse(503, {
          success: false,
          code: 'AUTH_DISABLED',
          message: 'Authentication is currently disabled.',
        })
      ),
    locks: null,
    BroadcastChannel: null,
  });

  return {
    catalogClient,
    ...render(
      <MemoryRouter initialEntries={initialEntries}>
        <ToastProvider>
          <CatalogClientProvider client={catalogClient}>
            <CartProvider>
              <AuthProvider client={client} skipInitialBootstrap={false}>
                <AppRoutes />
              </AuthProvider>
            </CartProvider>
          </CatalogClientProvider>
        </ToastProvider>
      </MemoryRouter>
    ),
  };
}

describe('PIZZA RUSH Cinematic Inferno — Storefront, Realistic Pizza Builder, Cart & Preview Flows', () => {
  it('renders seamless cinematic homepage with FIRE. FLAVOUR. RUSH. and zero auth warning pollution', async () => {
    renderFutureApp(['/']);

    expect(
      screen.getByRole('heading', { name: /FIRE\. FLAVOUR\. RUSH\./i })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Your perfect pizza is one bite away\./i)
    ).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Order Now' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Explore Menu' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Build Your Pizza/i }).length).toBeGreaterThan(0);

    // Live API featured pizzas populate cleanly
    expect((await screen.findAllByText('Inferno Cupped Pepperoni')).length).toBeGreaterThan(0);

    // Technical AUTH_DISABLED banner must NOT pollute the public homepage
    expect(screen.queryByText('Sign-In Temporarily Unavailable')).not.toBeInTheDocument();
    expect(screen.queryByText('Authentication Service Paused')).not.toBeInTheDocument();

    // Honest empty states for offers & reviews (zero fabricated ratings/discounts)
    expect(screen.getByText('Verified Customer Reviews Coming Soon')).toBeInTheDocument();
  });

  it('supports live API menu search, size selection, quick add to cart, and Phase 05 checkout safety', async () => {
    const user = userEvent.setup();
    renderFutureApp(['/menu']);

    expect(screen.getByRole('heading', { name: /Signature Pizzas & Pairings/i })).toBeInTheDocument();
    expect(await screen.findByText('Inferno Cupped Pepperoni')).toBeInTheDocument();

    // Filter by debounced search
    await user.type(screen.getByPlaceholderText(/Search pizzas, toppings, or sides/i), 'Inferno');
    await waitFor(() => {
      expect(screen.queryByText('Smoked BBQ Fire Chicken')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Inferno Cupped Pepperoni')).toBeInTheDocument();

    // Switch size to Medium on product card, then add to cart -> drawer opens
    await user.click(screen.getByRole('button', { name: 'Medium' }));
    await user.click(screen.getByRole('button', { name: 'Add to Cart' }));
    expect(await screen.findByRole('dialog', { name: /Your Order \(1\)/i })).toBeInTheDocument();
    expect(screen.getAllByText(/Medium \(12"\)/i).length).toBeGreaterThan(0);

    // Navigate to Checkout preview -> real payment button must stay disabled
    await user.click(screen.getByRole('link', { name: 'Proceed to Checkout' }));
    expect(
      await screen.findByRole('heading', { name: /Delivery & Payment Preview/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Checkout Preview — Payment APIs Pending/i })
    ).toBeDisabled();
  });

  it('builds a custom realistic layered pizza with live server quote, toggles exploded view, and adds to cart', async () => {
    const user = userEvent.setup();
    renderFutureApp(['/build-pizza']);

    expect(screen.getByRole('heading', { name: 'Build Your Own Pizza' })).toBeInTheDocument();

    // Wait for live ingredients & initial server quote
    const chickenBtn = await screen.findByRole('button', { name: /Flame-Grilled Chicken/i });

    // Toggle between Assembled and Exploded Layers view
    const explodedBtn = screen.getByRole('button', { name: 'Exploded Layers' });
    await user.click(explodedBtn);
    expect(explodedBtn).toHaveAttribute('aria-pressed', 'true');

    // Toggle topping, wait for fresh server quote, then add custom pizza to cart
    await user.click(chickenBtn);
    const addBtn = screen.getByRole('button', { name: 'Add Custom Pizza to Cart' });
    await waitFor(() => {
      expect(addBtn).not.toBeDisabled();
    });
    await user.click(addBtn);

    expect(await screen.findByRole('dialog', { name: /Your Order \(1\)/i })).toBeInTheDocument();
    expect(screen.getByText('Custom Crafted Pizza')).toBeInTheDocument();
  });

  it('renders honest Order Tracking and Offers preview screens without fake live data', async () => {
    const user = userEvent.setup();
    const { unmount } = renderFutureApp(['/track-order']);

    expect(screen.getByRole('heading', { name: 'Track Your Order' })).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText(/Enter order reference/i), 'PR-2026-0001');
    await user.click(screen.getByRole('button', { name: 'Check Status' }));
    expect(
      await screen.findByText('Live Order Tracking Service Not Yet Connected')
    ).toBeInTheDocument();
    unmount();

    renderFutureApp(['/offers']);
    expect(screen.getByRole('heading', { name: 'Offers & Combos' })).toBeInTheDocument();
    expect(screen.getByText(/Transparent Pricing, Zero Fabricated Discounts/i)).toBeInTheDocument();
  });
});
