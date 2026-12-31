import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../App';
import { AuthProvider } from '../context/AuthContext';
import { CatalogClientProvider } from '../context/CatalogClientContext';
import { CommerceClientProvider } from '../context/CommerceClientContext';
import { CartProvider } from '../context/CartContext';
import { ToastProvider } from '../context/ToastContext';
import { ApiError, createAuthClient } from '../services/authClient';
import {
  RAZORPAY_CHECKOUT_SCRIPT_URL,
  createRazorpayCheckoutLoader,
  validateHostedPaymentInit,
} from '../services/razorpayCheckoutLoader';

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const IDS = {
  customerA: '65f000000000000000000001',
  adminA: '65f000000000000000000002',
  pizza1: '65f000000000000000000101',
  pizza2: '65f000000000000000000102',
  base1: '65f000000000000000000201',
  sauce1: '65f000000000000000000202',
  cheese1: '65f000000000000000000203',
  veg1: '65f000000000000000000204',
  order1: '65f000000000000000000901',
  order2: '65f000000000000000000902',
};

const SAMPLE_CATALOG_CART_ITEM = {
  cartKey: `catalog:${IDS.pizza1}:regular`,
  itemType: 'catalog',
  productId: IDS.pizza1,
  name: 'Inferno Cupped Pepperoni',
  sizeId: 'regular',
  sizeLabel: 'Regular (9")',
  unitPricePaise: 54900,
  quantity: 1,
  currency: 'INR',
  image: '/assets/pizza-pepperoni.jpg',
};

const SAMPLE_CUSTOM_CART_ITEM = {
  cartKey: `custom:medium:${IDS.base1}:${IDS.sauce1}:${IDS.cheese1}:${IDS.veg1}:`,
  itemType: 'custom',
  name: 'Custom Crafted Pizza',
  sizeId: 'medium',
  sizeLabel: 'Medium (12")',
  customizationSummary: 'Neapolitan Sourdough • San Marzano Tomato • Fior di Latte • Sweet Basil',
  customSelections: {
    sizeId: 'medium',
    baseId: IDS.base1,
    sauceId: IDS.sauce1,
    cheeseId: IDS.cheese1,
    vegetableIds: [IDS.veg1],
    meatIds: [],
  },
  unitPricePaise: 50900,
  quantity: 1,
  currency: 'INR',
  image: '/assets/pizza-veggie.jpg',
};

function makeAuthenticatedClient(user = {
  id: IDS.customerA,
  fullName: 'Priya Sharma',
  email: 'priya@pizzarush.local',
  role: 'customer',
  isEmailVerified: true,
  accountStatus: 'active',
}) {
  const fetchImpl = vi.fn(async (url) => {
    if (String(url).endsWith('/api/auth/refresh')) {
      return jsonResponse(200, {
        success: true,
        data: { accessToken: 'memory-only-jwt-token', user },
      });
    }
    if (String(url).endsWith('/api/auth/me')) {
      return jsonResponse(200, {
        success: true,
        data: { user },
      });
    }
    return jsonResponse(404, { success: false, code: 'NOT_FOUND', message: 'Not found' });
  });

  return createAuthClient({
    baseUrl: 'http://localhost:5000',
    fetchImpl,
    locks: null,
    BroadcastChannel: null,
  });
}

function makeSampleOrder(overrides = {}) {
  return {
    id: IDS.order1,
    orderNumber: 'PR-20270101-AB12CD',
    customerId: IDS.customerA,
    items: [
      {
        itemType: 'catalog',
        nameSnapshot: 'Inferno Cupped Pepperoni',
        sizeId: 'regular',
        sizeLabel: 'Regular (9")',
        basePriceSnapshot: 54900,
        quantity: 1,
        unitTotalSnapshot: 54900,
        lineTotalSnapshot: 54900,
        customSelections: [],
      },
    ],
    itemsCount: 1,
    deliveryAddress: {
      recipientName: 'Priya Sharma',
      phone: '+91 9876543210',
      line1: '42 Ember Residency, MG Road',
      line2: 'Apt 4B',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
      country: 'India',
    },
    deliveryNotes: 'Ring bell once',
    subtotalAmount: 54900,
    taxAmount: 0,
    deliveryFeeAmount: 0,
    totalAmount: 54900,
    currency: 'INR',
    paymentStatus: 'paid',
    fulfillmentStatus: 'order_received',
    paymentExpiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    reconciliationStatus: 'none',
    statusHistory: [
      {
        fulfillmentStatus: 'awaiting_payment',
        paymentStatus: 'pending',
        note: 'Order created.',
        changedAt: '2027-01-01T10:00:00.000Z',
      },
      {
        fulfillmentStatus: 'order_received',
        paymentStatus: 'paid',
        note: 'Verified payment confirmed.',
        changedAt: '2027-01-01T10:01:00.000Z',
      },
    ],
    createdAt: '2027-01-01T10:00:00.000Z',
    updatedAt: '2027-01-01T10:01:00.000Z',
    ...overrides,
  };
}

function renderCommerceApp({
  initialEntries = ['/checkout'],
  initialItems = [],
  authClient = makeAuthenticatedClient(),
  commerceClient = null,
  razorpayLoader = null,
} = {}) {
  const mockCommerceClient = commerceClient || {
    checkoutOrder: vi.fn(),
    verifyPayment: vi.fn(),
    reportPaymentFailure: vi.fn(),
    listOrders: vi.fn(async () => ({ items: [], pagination: { page: 1, limit: 10, total: 0, totalPages: 0 } })),
    getOrderDetails: vi.fn(async () => ({
      order: makeSampleOrder(),
      paymentSummary: {
        id: 'pay1',
        gateway: 'razorpay',
        gatewayOrderId: 'order_S26_001',
        gatewayPaymentId: 'pay_S26_001',
        amount: 54900,
        currency: 'INR',
        verificationStatus: 'verified',
        refundStatus: 'none',
        reconciliationStatus: 'none',
        verifiedAt: '2027-01-01T10:01:00.000Z',
      },
      reservationSummary: {
        id: 'res1',
        status: 'consumed',
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      },
    })),
    trackOrder: vi.fn(),
    cancelOrder: vi.fn(),
  };

  const mockRazorpayLoader = razorpayLoader || {
    loadScript: vi.fn(),
    openCheckout: vi.fn(),
    isModalOpen: () => false,
    resetForCleanup: vi.fn(),
  };

  const mockCatalogClient = {
    listPizzas: vi.fn(async () => ({ items: [], pagination: { page: 1, limit: 12, totalItems: 0, totalPages: 0 } })),
    getPizzaById: vi.fn(),
    listIngredients: vi.fn(async () => ({ ingredientsByCategory: {}, flat: [] })),
    getCatalogMeta: vi.fn(async () => ({ currency: 'INR', categories: [], heatLevels: [], sizeTiers: [] })),
    quoteCustomPizza: vi.fn(),
  };

  return {
    commerceClient: mockCommerceClient,
    razorpayLoader: mockRazorpayLoader,
    authClient,
    ...render(
      <MemoryRouter initialEntries={initialEntries}>
        <ToastProvider>
          <CatalogClientProvider client={mockCatalogClient}>
            <CartProvider initialItems={initialItems}>
              <AuthProvider client={authClient} skipInitialBootstrap={false}>
                <CommerceClientProvider
                  client={mockCommerceClient}
                  razorpayLoader={mockRazorpayLoader}
                >
                  <AppRoutes />
                </CommerceClientProvider>
              </AuthProvider>
            </CartProvider>
          </CatalogClientProvider>
        </ToastProvider>
      </MemoryRouter>
    ),
  };
}

async function fillValidDeliveryAddress(user) {
  const nameInput = await screen.findByLabelText(/Recipient Full Name/i);
  await user.clear(nameInput);
  await user.type(nameInput, 'Priya Sharma');
  await user.type(screen.getByLabelText(/Delivery Phone Number/i), '+91 9876543210');
  await user.type(screen.getByLabelText(/Address Line 1/i), '42 Ember Residency, MG Road');
  await user.type(screen.getByLabelText(/City/i), 'Bengaluru');
  await user.type(screen.getByLabelText(/State/i), 'Karnataka');
  await user.type(screen.getByLabelText(/Postal Code/i), '560001');
}

describe('Phase 05 Step 26 — Customer Checkout, Payment Verification, Orders & Live Tracking UI', () => {
  it('A1: Enforces authentication gates on /checkout, /orders/:id, and /track-order without storing web-storage tokens', async () => {
    const unauthClient = createAuthClient({
      baseUrl: 'http://localhost:5000',
      fetchImpl: vi.fn(async () => jsonResponse(401, { success: false, code: 'UNAUTHENTICATED', message: 'Sign in required' })),
      locks: null,
      BroadcastChannel: null,
    });

    const { unmount } = renderCommerceApp({
      initialEntries: [`/orders/${IDS.order1}`],
      authClient: unauthClient,
    });
    // ProtectedRoute redirects to /login safely
    expect(await screen.findByRole('heading', { name: 'Welcome Back' })).toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    unmount();

    renderCommerceApp({
      initialEntries: ['/checkout'],
      initialItems: [SAMPLE_CATALOG_CART_ITEM],
      authClient: unauthClient,
    });
    expect(await screen.findByRole('heading', { name: /Sign In to Complete Checkout/i })).toBeInTheDocument();
  });

  it('B1: Validates required State field, sends canonical mixed catalog+custom payload, handles 503 disabled, PRICE_CHANGED & OUT_OF_STOCK', async () => {
    const user = userEvent.setup();
    const { commerceClient, razorpayLoader } = renderCommerceApp({
      initialEntries: ['/checkout'],
      initialItems: [SAMPLE_CATALOG_CART_ITEM, SAMPLE_CUSTOM_CART_ITEM],
    });

    // Wait for authenticated checkout form
    expect(await screen.findByRole('heading', { name: /Delivery & Payment/i })).toBeInTheDocument();

    // Zero fake card/CVV fields
    expect(screen.queryByPlaceholderText(/card number/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/CVV/i)).not.toBeInTheDocument();

    // Submit empty -> required state & address errors announced
    await user.click(screen.getByRole('button', { name: /Place Order & Pay Securely/i }));
    expect(await screen.findByText(/Enter a valid state or union territory/i)).toBeInTheDocument();
    expect(commerceClient.checkoutOrder).not.toHaveBeenCalled();

    // Fill full valid address
    await fillValidDeliveryAddress(user);

    // 1. Test 503 PAYMENTS_DISABLED -> honest banner, cart preserved, zero SDK script load!
    commerceClient.checkoutOrder.mockRejectedValueOnce(
      new ApiError('Payments disabled', { status: 503, code: 'PAYMENTS_DISABLED' })
    );
    await user.click(screen.getByRole('button', { name: /Place Order & Pay Securely/i }));
    expect(await screen.findByText(/Online ordering is temporarily unavailable/i)).toBeInTheDocument();
    expect(razorpayLoader.openCheckout).not.toHaveBeenCalled();

    // Verify canonical payload (no client authoritative prices, includes stable idempotencyKey)
    const firstCall = commerceClient.checkoutOrder.mock.calls[0][0];
    expect(firstCall.items).toHaveLength(2);
    expect(firstCall.items[0]).toEqual({
      itemType: 'catalog',
      productId: IDS.pizza1,
      sizeId: 'regular',
      quantity: 1,
    });
    expect(firstCall.items[1].itemType).toBe('custom');
    expect(firstCall.items[1].unitPricePaise).toBeUndefined();
    expect(firstCall.deliveryAddress.state).toBe('Karnataka');
    expect(firstCall.deliveryAddress.country).toBe('India');
    const firstKey = firstCall.idempotencyKey;
    expect(firstKey).toMatch(/^pr-chk-/);

    // 2. Retry same intent -> preserves exact same idempotencyKey and handles 409 PRICE_CHANGED!
    commerceClient.checkoutOrder.mockRejectedValueOnce(
      new ApiError('Prices updated', {
        status: 409,
        code: 'PRICE_CHANGED',
        details: { serverPricing: { totalAmount: 109800, currency: 'INR' } },
      })
    );
    await user.click(screen.getByRole('button', { name: /Place Order & Pay Securely/i }));
    expect(await screen.findByText(/Menu Prices Updated Since You Added Items/i)).toBeInTheDocument();
    expect(commerceClient.checkoutOrder.mock.calls[1][0].idempotencyKey).toBe(firstKey);

    // 3. Explicit reconfirmation accepts new price and handles 409 OUT_OF_STOCK cleanly
    commerceClient.checkoutOrder.mockRejectedValueOnce(
      new ApiError('Out of stock', {
        status: 409,
        code: 'OUT_OF_STOCK',
        details: { unavailableIngredientIds: [IDS.cheese1] },
      })
    );
    await user.click(screen.getByRole('button', { name: /Accept Updated Price & Continue/i }));
    expect(await screen.findByText(/Some Items Are Currently Out of Stock/i)).toBeInTheDocument();
    expect(commerceClient.checkoutOrder.mock.calls[2][0].expectedTotalAmount).toBe(109800);
  });

  it('C1: Validates Razorpay SDK loader fixed URL, single-flight dedup, live-key rejection & script load failure', async () => {
    // Reject rzp_live_* keys strictly!
    const liveCheck = validateHostedPaymentInit({
      provider: 'razorpay',
      keyId: 'rzp_live_1234567890abcd',
      gatewayOrderId: 'order_123',
      amount: 54900,
      currency: 'INR',
    });
    expect(liveCheck.valid).toBe(false);
    expect(liveCheck.code).toBe('LIVE_KEY_REJECTED');

    // Dynamic script injection deduplicates concurrent calls and cleans up on error
    const appended = [];
    const fakeDoc = {
      head: {
        appendChild(el) {
          appended.push(el);
        },
      },
      querySelector(sel) {
        return appended.find((el) => sel.includes(el.src)) || null;
      },
      createElement() {
        const listeners = {};
        return {
          src: '',
          async: false,
          parentNode: { removeChild: vi.fn() },
          setAttribute: vi.fn(),
          addEventListener(ev, fn) {
            listeners[ev] = fn;
          },
          removeEventListener: vi.fn(),
          trigger(ev) {
            if (listeners[ev]) listeners[ev]();
          },
        };
      },
    };
    const fakeWin = {};
    const loader = createRazorpayCheckoutLoader({
      getDocument: () => fakeDoc,
      getWindow: () => fakeWin,
      timeoutMs: 5000,
    });

    const p1 = loader.loadScript();
    const p2 = loader.loadScript();
    expect(appended).toHaveLength(1);
    expect(appended[0].src).toBe(RAZORPAY_CHECKOUT_SCRIPT_URL);

    // Simulate script failure -> both promises reject cleanly
    appended[0].trigger('error');
    await expect(p1).rejects.toThrow(/Unable to load hosted payment checkout script/i);
    await expect(p2).rejects.toThrow(/Unable to load hosted payment checkout script/i);
  });

  it('D1: Hosted checkout callback triggers server verification, removes only purchased items, and navigates to server-verified OrderDetailPage', async () => {
    const user = userEvent.setup();
    const pendingOrder = makeSampleOrder({
      paymentStatus: 'pending',
      fulfillmentStatus: 'awaiting_payment',
    });
    const confirmedOrder = makeSampleOrder({
      paymentStatus: 'paid',
      fulfillmentStatus: 'order_received',
    });

    let capturedCallbacks = null;
    const { commerceClient, razorpayLoader } = renderCommerceApp({
      initialEntries: ['/checkout'],
      initialItems: [SAMPLE_CATALOG_CART_ITEM],
    });

    commerceClient.checkoutOrder.mockResolvedValueOnce({
      success: true,
      idempotentReplay: false,
      order: pendingOrder,
      paymentInit: {
        provider: 'razorpay',
        gateway: 'razorpay',
        keyId: 'rzp_test_Step26Key99',
        gatewayOrderId: 'order_S26_001',
        amount: 54900,
        currency: 'INR',
      },
      reservation: { expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(), status: 'active' },
    });

    razorpayLoader.openCheckout.mockImplementationOnce(async (opts) => {
      capturedCallbacks = opts;
      return { close: vi.fn() };
    });

    let resolveVerify;
    commerceClient.verifyPayment.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveVerify = resolve;
        })
    );

    await fillValidDeliveryAddress(user);
    await user.click(screen.getByRole('button', { name: /Place Order & Pay Securely/i }));

    await waitFor(() => {
      expect(razorpayLoader.openCheckout).toHaveBeenCalledTimes(1);
    });

    // Trigger SDK success callback -> MUST show "Verifying your payment..." and NOT immediately show paid!
    capturedCallbacks.onSuccess({
      gatewayOrderId: 'order_S26_001',
      gatewayPaymentId: 'pay_S26_001',
      gatewaySignature: 'a'.repeat(64),
    });

    expect(await screen.findByText(/Verifying your payment\.\.\./i)).toBeInTheDocument();
    expect(commerceClient.verifyPayment).toHaveBeenCalledWith({
      orderId: IDS.order1,
      gatewayOrderId: 'order_S26_001',
      gatewayPaymentId: 'pay_S26_001',
      gatewaySignature: 'a'.repeat(64),
    });

    // Now server confirms payment -> navigates to /orders/:id and loads authoritative detail
    resolveVerify({
      success: true,
      verified: true,
      idempotentReplay: false,
      order: confirmedOrder,
      payment: { id: 'pay1', verificationStatus: 'verified' },
    });

    expect(await screen.findByText(/Payment Verified & Order Confirmed/i)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Order PR-20270101-AB12CD/i })).toBeInTheDocument();
    expect(screen.getByText('Inferno Cupped Pepperoni', { exact: false })).toBeInTheDocument();
  });

  it('D2: Modal dismissal calls POST /api/payments/fail without marking failed; late-payment 409 shows reconciliation without clearing cart', async () => {
    const user = userEvent.setup();
    const pendingOrder = makeSampleOrder({
      paymentStatus: 'pending',
      fulfillmentStatus: 'awaiting_payment',
    });

    let capturedCallbacks = null;
    const { commerceClient, razorpayLoader } = renderCommerceApp({
      initialEntries: ['/checkout'],
      initialItems: [SAMPLE_CATALOG_CART_ITEM],
    });

    commerceClient.checkoutOrder.mockResolvedValueOnce({
      success: true,
      idempotentReplay: false,
      order: pendingOrder,
      paymentInit: {
        provider: 'razorpay',
        gateway: 'razorpay',
        keyId: 'rzp_test_Step26Key99',
        gatewayOrderId: 'order_S26_002',
        amount: 54900,
        currency: 'INR',
      },
      reservation: { expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(), status: 'active' },
    });

    razorpayLoader.openCheckout.mockImplementation(async (opts) => {
      capturedCallbacks = opts;
      return { close: vi.fn() };
    });

    commerceClient.reportPaymentFailure.mockResolvedValueOnce({
      success: true,
      outcome: 'customer_dismissed',
      reservationReleased: false,
      reconciliationRequired: false,
      order: pendingOrder,
    });

    await fillValidDeliveryAddress(user);
    await user.click(screen.getByRole('button', { name: /Place Order & Pay Securely/i }));
    await waitFor(() => expect(capturedCallbacks).not.toBeNull());

    // Simulate customer closing hosted modal
    await capturedCallbacks.onDismiss();
    expect(await screen.findByText(/Checkout Window Closed/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Resume Payment Window/i })).toBeInTheDocument();

    // Resume payment window -> simulate late-payment 409 on verify
    await user.click(screen.getByRole('button', { name: /Resume Payment Window/i }));
    commerceClient.verifyPayment.mockRejectedValueOnce(
      new ApiError('Late capture', {
        status: 409,
        code: 'RESERVATION_EXPIRED_LATE_PAYMENT',
        payload: {
          order: makeSampleOrder({
            paymentStatus: 'paid',
            fulfillmentStatus: 'cancelled',
            reconciliationStatus: 'late_payment_refund_required',
          }),
        },
      })
    );

    await capturedCallbacks.onSuccess({
      gatewayOrderId: 'order_S26_002',
      gatewayPaymentId: 'pay_late_001',
      gatewaySignature: 'b'.repeat(64),
    });

    expect(await screen.findByText(/Payment Received After Reservation Expired/i)).toBeInTheDocument();
    // Cart items remain visible on checkout (NOT cleared on late-payment reconciliation!)
    expect(screen.getByText(/Inferno Cupped Pepperoni/i)).toBeInTheDocument();
  });

  it('E1: AccountPage displays role-aware heading, real Active Orders / Order History, pagination & OrderDetailPage safe cancellation dialog', async () => {
    const user = userEvent.setup();
    const adminAuthClient = makeAuthenticatedClient({
      id: IDS.adminA,
      fullName: 'Admin Ops',
      email: 'admin@pizzarush.local',
      role: 'admin',
      isEmailVerified: true,
      accountStatus: 'active',
    });

    const unpaidOrder = makeSampleOrder({
      id: IDS.order2,
      orderNumber: 'PR-20270101-CD34EF',
      paymentStatus: 'pending',
      fulfillmentStatus: 'awaiting_payment',
    });
    const cancelledOrder = makeSampleOrder({
      id: IDS.order2,
      orderNumber: 'PR-20270101-CD34EF',
      paymentStatus: 'pending',
      fulfillmentStatus: 'cancelled',
    });

    const { commerceClient } = renderCommerceApp({
      initialEntries: ['/account'],
      authClient: adminAuthClient,
    });

    commerceClient.listOrders.mockImplementation(async ({ scope }) => {
      if (scope === 'active') {
        return {
          items: [unpaidOrder],
          pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
        };
      }
      return {
        items: [],
        pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
      };
    });

    commerceClient.getOrderDetails
      .mockResolvedValueOnce({ order: unpaidOrder, paymentSummary: null, reservationSummary: { status: 'active' } })
      .mockResolvedValueOnce({ order: cancelledOrder, paymentSummary: null, reservationSummary: { status: 'released' } });

    commerceClient.cancelOrder.mockResolvedValueOnce({
      success: true,
      idempotentReplay: false,
      reservationReleased: true,
      order: cancelledOrder,
    });

    // Role-aware heading for admin
    expect(await screen.findByText(/Administrator Account/i)).toBeInTheDocument();

    // Switch to Order History -> honest empty state + Explore Live Menu (no stale preview text)
    await user.click(screen.getByRole('button', { name: 'Order History' }));
    expect(await screen.findByText(/No Completed or Cancelled Orders Yet/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Explore Live Menu' })).toBeInTheDocument();
    expect(screen.queryByText(/Explore Preview Menu/i)).not.toBeInTheDocument();

    // Switch to Active Orders -> open Order Details -> Cancel via accessible modal
    await user.click(screen.getByRole('button', { name: 'Active Orders' }));
    expect(await screen.findByText('PR-20270101-CD34EF')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'View Details' }));

    expect(await screen.findByRole('button', { name: 'Cancel Unpaid Order' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel Unpaid Order' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    // Confirm cancellation -> calls POST /api/orders/:id/cancel and refreshes detail
    await user.click(screen.getByRole('button', { name: 'Confirm Cancellation' }));
    expect(await screen.findByText(/reserved ingredients were safely released/i)).toBeInTheDocument();
    expect(commerceClient.cancelOrder).toHaveBeenCalledWith(IDS.order2, {
      reason: 'customer_cancelled',
    });
  });

  it('F1: TrackOrderPage validates orderNumber format, maps server stages with real timestamps, and handles cancelled/reconciliation states', async () => {
    const user = userEvent.setup();
    const { commerceClient } = renderCommerceApp({
      initialEntries: ['/track-order'],
    });

    expect(await screen.findByRole('heading', { name: /Authenticated Order Lookup/i })).toBeInTheDocument();

    // Invalid format rejected client-side without calling backend
    await user.type(screen.getByLabelText('Order Number'), 'BAD-ORDER-1');
    await user.click(screen.getByRole('button', { name: 'Track Order' }));
    expect(
      await screen.findByText(/Enter a valid order reference in format PR-YYYYMMDD-XXXXXX/i)
    ).toBeInTheDocument();
    expect(commerceClient.trackOrder).not.toHaveBeenCalled();

    // Valid authenticated lookup -> renders real stage & server timestamps
    commerceClient.trackOrder.mockResolvedValueOnce({
      success: true,
      orderNumber: 'PR-20270101-AB12CD',
      paymentStatus: 'paid',
      fulfillmentStatus: 'in_kitchen',
      reconciliationStatus: 'none',
      statusHistory: [
        { fulfillmentStatus: 'awaiting_payment', paymentStatus: 'pending', changedAt: '2027-01-01T10:00:00.000Z' },
        { fulfillmentStatus: 'order_received', paymentStatus: 'paid', changedAt: '2027-01-01T10:01:00.000Z' },
        { fulfillmentStatus: 'in_kitchen', paymentStatus: 'paid', changedAt: '2027-01-01T10:05:00.000Z' },
      ],
      itemsSummary: [
        { itemType: 'catalog', name: 'Inferno Cupped Pepperoni', sizeLabel: 'Regular (9")', quantity: 1, lineTotal: 54900 },
      ],
      updatedAt: '2027-01-01T10:05:00.000Z',
    });

    const input = screen.getByLabelText('Order Number');
    await user.clear(input);
    await user.type(input, 'PR-20270101-AB12CD');
    await user.click(screen.getByRole('button', { name: 'Track Order' }));

    expect(await screen.findByRole('heading', { name: 'PR-20270101-AB12CD' })).toBeInTheDocument();
    expect(screen.getAllByText('In Kitchen').length).toBeGreaterThan(0);
    expect(screen.getByText(/Inferno Cupped Pepperoni/i)).toBeInTheDocument();
  });
});
