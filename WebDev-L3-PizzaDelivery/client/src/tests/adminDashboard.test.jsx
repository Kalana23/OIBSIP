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

const ADMIN_USER = {
  id: '65f900000000000000000001',
  fullName: 'Elena Admin',
  email: 'admin@pizzarush.test',
  role: 'admin',
  isEmailVerified: true,
  accountStatus: 'active',
};

const ING_1 = {
  id: '65f900000000000000000201',
  slug: 'fior-di-latte',
  name: 'Fior di Latte',
  category: 'cheese',
  priceAdjustment: 4000,
  availableStock: 12,
  reservedStock: 2,
  unreservedStock: 10,
  lowStockThreshold: 15,
  stockAlertState: 'low_stock',
  isActive: true,
};

const PIZZA_1 = {
  id: '65f900000000000000000101',
  slug: 'margherita-inferno',
  name: 'Margherita Inferno',
  description: 'San Marzano tomato, fior di latte, basil.',
  image: 'pizza-margherita.jpg',
  itemKind: 'pizza',
  isPizza: true,
  category: 'classic',
  tags: ['classic'],
  heatLevel: 'None',
  featured: true,
  basePrice: 39900,
  currency: 'INR',
  recipe: [{ ingredient: { id: ING_1.id, name: ING_1.name, category: 'cheese' }, quantity: 1 }],
  isActive: true,
  diagnostics: { inventoryTracked: true, isAvailable: true, maxOrderableQuantity: 10 },
};

const MOVEMENT_1 = {
  id: '65f900000000000000000301',
  ingredient: { id: ING_1.id, slug: ING_1.slug, name: ING_1.name, category: ING_1.category },
  movementType: 'restock',
  adjustmentDirection: null,
  quantity: 20,
  reason: 'Morning supplier delivery',
  idempotencyKey: 'restock-seed-0001',
  actor: { id: ADMIN_USER.id, fullName: ADMIN_USER.fullName, role: 'admin' },
  createdAt: '2026-12-30T10:00:00.000Z',
};

function renderAdminApp(fetchImpl) {
  const authClient = createAuthClient({
    baseUrl: 'http://localhost:5000',
    fetchImpl,
    locks: null,
    BroadcastChannel: null,
  });

  const catalogClient = {
    listPizzas: vi.fn(async () => ({ items: [], pagination: { page: 1, limit: 12, totalItems: 0, totalPages: 1 } })),
    getCatalogMeta: vi.fn(async () => ({ currency: 'INR', categories: [], heatLevels: [], sizeTiers: [] })),
    listIngredients: vi.fn(async () => ({ ingredientsByCategory: {}, flat: [] })),
    getPizzaById: vi.fn(),
    quoteCustomPizza: vi.fn(),
  };

  return render(
    <MemoryRouter initialEntries={['/admin']}>
      <ToastProvider>
        <CatalogClientProvider client={catalogClient}>
          <CartProvider>
            <AuthProvider client={authClient} skipInitialBootstrap={false}>
              <AppRoutes />
            </AuthProvider>
          </CartProvider>
        </CatalogClientProvider>
      </ToastProvider>
    </MemoryRouter>
  );
}

describe('Phase 04 Step 20 — Admin Dashboard Real Step 19 API Integration & Security QA', () => {
  it('loads authoritative global overview metrics, verifies CSRF & memory-only auth, and supports Pizza create & soft-deactivate', async () => {
    const user = userEvent.setup();
    const pizzas = [{ ...PIZZA_1 }];
    const mutationHeaders = [];

    const fetchImpl = vi.fn(async (url, init = {}) => {
      const method = (init.method || 'GET').toUpperCase();
      if (url.endsWith('/api/auth/refresh')) {
        return jsonResponse(200, {
          success: true,
          data: { accessToken: 'mem-admin-jwt', user: ADMIN_USER },
        });
      }
      if (url.endsWith('/api/auth/me')) {
        return jsonResponse(200, { success: true, data: { user: ADMIN_USER } });
      }
      if (url.includes('/api/admin/pizzas') && method === 'GET') {
        const parsedUrl = new URL(url);
        const isActiveParam = parsedUrl.searchParams.get('isActive');
        const filtered =
          isActiveParam === 'true'
            ? pizzas.filter((p) => p.isActive)
            : isActiveParam === 'false'
              ? pizzas.filter((p) => !p.isActive)
              : pizzas;
        return jsonResponse(200, {
          success: true,
          data: {
            items: filtered,
            pagination: { page: 1, limit: 10, totalItems: filtered.length, totalPages: 1, hasNextPage: false, hasPrevPage: false },
          },
        });
      }
      if (url.endsWith('/api/admin/pizzas') && method === 'POST') {
        mutationHeaders.push(init.headers);
        const body = JSON.parse(init.body);
        expect(body.isPizza).toBeUndefined();
        const created = {
          ...PIZZA_1,
          id: '65f900000000000000000102',
          slug: 'diavola-fire',
          name: body.name,
          basePrice: body.basePrice,
          isActive: true,
        };
        pizzas.push(created);
        return jsonResponse(201, { success: true, data: { product: created } });
      }
      if (url.includes('/api/admin/pizzas/') && method === 'DELETE') {
        mutationHeaders.push(init.headers);
        pizzas[0] = { ...pizzas[0], isActive: false };
        return jsonResponse(200, {
          success: true,
          data: { alreadyInactive: false, product: pizzas[0] },
        });
      }
      if (url.includes('/api/admin/ingredients') && method === 'GET') {
        return jsonResponse(200, {
          success: true,
          data: {
            items: [ING_1],
            summary: { totalActive: 1, lowStockCount: 1, outOfStockCount: 0 },
            pagination: { page: 1, limit: 15, totalItems: 1, totalPages: 1, hasNextPage: false, hasPrevPage: false },
          },
        });
      }
      return jsonResponse(404, { success: false });
    });

    renderAdminApp(fetchImpl);

    // Overview displays authoritative global summary counts
    await waitFor(() => {
      expect(screen.getByTestId('admin-stat-total-products')).toHaveTextContent('1');
    });
    expect(screen.getByTestId('admin-stat-total-ingredients')).toHaveTextContent('1');
    expect(screen.getByTestId('admin-stat-low-stock')).toHaveTextContent('1');
    expect(screen.getByTestId('admin-stat-out-of-stock')).toHaveTextContent('0');

    // Zero auth tokens in localStorage or sessionStorage
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    // Switch to Pizza Management & create product
    await user.click(screen.getByRole('button', { name: 'Pizza Management' }));
    expect(await screen.findByText('Margherita Inferno')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '+ New Product' }));
    await user.type(screen.getByLabelText(/Product Name/i), 'Diavola Fire');
    await user.type(screen.getByLabelText(/Description/i), 'Fiery Calabrian chili pizza.');
    await user.click(screen.getByRole('button', { name: 'Create Product' }));

    expect(await screen.findByText('Diavola Fire')).toBeInTheDocument();

    // Soft-deactivate Margherita Inferno
    const deactivateBtns = screen.getAllByRole('button', { name: 'Deactivate' });
    await user.click(deactivateBtns[0]);
    await user.click(screen.getByRole('button', { name: 'Confirm Soft Deactivate' }));

    expect(await screen.findByText(/Soft-deactivated "Margherita Inferno"/i)).toBeInTheDocument();

    // Verify CSRF header and Bearer token on all mutations
    expect(mutationHeaders.length).toBe(2);
    for (const h of mutationHeaders) {
      expect(h.Authorization).toBe('Bearer mem-admin-jwt');
      expect(h['X-CSRF-Protection']).toBe('1');
    }
  });

  it('handles Ingredient metadata edit (no raw stock), Restock same-key retry, Adjust decrease confirmation, 409 conflicts, and read-only Stock Movements ledger', async () => {
    const user = userEvent.setup();
    let ingredient = { ...ING_1 };
    const seenRestockKeys = [];
    let restockAttempt = 0;
    let adjustAttempt = 0;
    let patchPayload = null;
    const movements = [MOVEMENT_1];

    const fetchImpl = vi.fn(async (url, init = {}) => {
      const method = (init.method || 'GET').toUpperCase();
      if (url.endsWith('/api/auth/refresh')) {
        return jsonResponse(200, { success: true, data: { accessToken: 'mem-admin-jwt', user: ADMIN_USER } });
      }
      if (url.endsWith('/api/auth/me')) {
        return jsonResponse(200, { success: true, data: { user: ADMIN_USER } });
      }
      if (url.includes('/api/admin/pizzas') && method === 'GET') {
        return jsonResponse(200, {
          success: true,
          data: { items: [PIZZA_1], pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 } },
        });
      }
      if (url.includes('/api/admin/ingredients/') && method === 'PATCH') {
        patchPayload = JSON.parse(init.body);
        ingredient = { ...ingredient, ...patchPayload };
        return jsonResponse(200, { success: true, data: { ingredient } });
      }
      if (url.includes('/api/admin/ingredients') && method === 'GET') {
        return jsonResponse(200, {
          success: true,
          data: {
            items: [ingredient],
            summary: {
              totalActive: 1,
              lowStockCount: ingredient.stockAlertState === 'low_stock' ? 1 : 0,
              outOfStockCount: ingredient.stockAlertState === 'out_of_stock' ? 1 : 0,
            },
            pagination: { page: 1, limit: 15, totalItems: 1, totalPages: 1 },
          },
        });
      }
      if (url.includes('/restock') && method === 'POST') {
        restockAttempt += 1;
        const body = JSON.parse(init.body);
        seenRestockKeys.push(body.idempotencyKey);
        if (restockAttempt === 1) {
          return jsonResponse(503, {
            success: false,
            code: 'TEMPORARY_UNAVAILABLE',
            message: 'Transient server timeout during restock.',
          });
        }
        ingredient = {
          ...ingredient,
          availableStock: ingredient.availableStock + body.quantity,
          unreservedStock: ingredient.unreservedStock + body.quantity,
          stockAlertState: 'normal',
        };
        movements.unshift({
          id: '65f900000000000000000302',
          ingredient: { id: ingredient.id, slug: ingredient.slug, name: ingredient.name, category: ingredient.category },
          movementType: 'restock',
          adjustmentDirection: null,
          quantity: body.quantity,
          reason: body.reason,
          idempotencyKey: body.idempotencyKey,
          actor: { id: ADMIN_USER.id, fullName: ADMIN_USER.fullName, role: 'admin' },
          createdAt: '2026-12-30T11:00:00.000Z',
        });
        return jsonResponse(200, {
          success: true,
          data: { idempotentReplay: false, ingredient, movement: movements[0] },
        });
      }
      if (url.includes('/adjust') && method === 'POST') {
        adjustAttempt += 1;
        if (adjustAttempt === 1) {
          return jsonResponse(409, {
            success: false,
            code: 'INSUFFICIENT_UNRESERVED_STOCK',
            message: 'Cannot decrease stock below reserved stock.',
          });
        }
        return jsonResponse(409, {
          success: false,
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'Idempotency key already used with different payload.',
        });
      }
      if (url.includes('/api/admin/stock-movements') && method === 'GET') {
        return jsonResponse(200, {
          success: true,
          data: {
            items: movements,
            pagination: { page: 1, limit: 15, totalItems: movements.length, totalPages: 1 },
          },
        });
      }
      return jsonResponse(404, { success: false });
    });

    renderAdminApp(fetchImpl);

    // Navigate to Ingredient Inventory
    expect(await screen.findByRole('heading', { name: 'Admin Operations Workspace' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ingredient Inventory' }));
    expect(await screen.findByText('Fior di Latte')).toBeInTheDocument();

    // Edit Ingredient metadata -> verify raw stock inputs are NOT present & PATCH omits stock/category/slug
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.queryByLabelText(/Available Stock/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Reserved Stock/i)).not.toBeInTheDocument();
    const thresholdInput = screen.getByLabelText(/Low-Stock Threshold/i);
    await user.clear(thresholdInput);
    await user.type(thresholdInput, '18');
    await user.click(screen.getByRole('button', { name: 'Save Metadata' }));
    expect(await screen.findByText(/Ingredient Updated/i)).toBeInTheDocument();
    expect(patchPayload).toEqual({
      name: 'Fior di Latte',
      priceAdjustment: 4000,
      lowStockThreshold: 18,
      isActive: true,
    });
    expect(patchPayload.availableStock).toBeUndefined();
    expect(patchPayload.reservedStock).toBeUndefined();
    expect(patchPayload.category).toBeUndefined();

    // Open Restock -> first submit fails transiently -> key preserved -> retry reuses EXACT SAME key
    await user.click(screen.getByRole('button', { name: 'Restock' }));
    await user.click(screen.getByRole('button', { name: 'Confirm Restock' }));
    expect(await screen.findByText(/Transient server timeout during restock/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Retry Safely \(Same Key\)/i }));
    expect(await screen.findByText(/Stock Restocked/i)).toBeInTheDocument();

    expect(seenRestockKeys.length).toBe(2);
    expect(seenRestockKeys[0]).toBe(seenRestockKeys[1]);

    // Open Adjust Stock -> choose Decrease -> confirm checkbox required -> 409 INSUFFICIENT_UNRESERVED_STOCK shown
    await user.click(screen.getByRole('button', { name: 'Adjust' }));
    await user.selectOptions(screen.getByLabelText(/Direction/i), 'decrease');
    const submitAdjustBtn = screen.getByRole('button', { name: /Confirm Stock Decrease/i });
    expect(submitAdjustBtn).toBeDisabled();

    await user.click(screen.getByRole('checkbox', { name: /I confirm decreasing unreserved stock/i }));
    expect(submitAdjustBtn).not.toBeDisabled();
    await user.click(submitAdjustBtn);
    expect(await screen.findByText(/Cannot decrease stock below reserved stock/i)).toBeInTheDocument();

    // Second submit triggers IDEMPOTENCY_CONFLICT -> offers Generate Fresh Operation Key
    await user.click(submitAdjustBtn);
    expect(await screen.findByText(/Idempotency key already used with different payload/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Generate Fresh Operation Key' })).toBeInTheDocument();

    // Navigate to Stock Movements read-only audit ledger
    await user.click(screen.getByRole('button', { name: 'Stock Movements' }));
    expect(await screen.findByText('Morning supplier delivery')).toBeInTheDocument();
    expect(screen.getAllByText(/Elena Admin/i).length).toBeGreaterThan(0);
    // Verify strictly read-only (no delete/edit buttons in ledger)
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });
});
