import { render, screen, waitFor, within } from '@testing-library/react';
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
  fullName: 'Vikram Admin',
  email: 'admin@pizzarush.test',
  role: 'admin',
  isEmailVerified: true,
  accountStatus: 'active',
};

const CUSTOMER_USER = {
  id: '65f900000000000000000099',
  fullName: 'Riya Customer',
  email: 'customer@pizzarush.test',
  role: 'customer',
  isEmailVerified: true,
  accountStatus: 'active',
};

const SAMPLE_OVERVIEW = {
  activeOrdersCount: 3,
  awaitingPaymentCount: 2,
  paidOrdersCount: 5,
  verifiedRevenuePaise: 245000,
  grossCapturedSalesPaise: 245000,
  processedRefundsPaise: 49900,
  unresolvedLatePaymentPaise: 39900,
  unresolvedDuplicateCapturePaise: 45000,
  activeReservationsCount: 4,
  expiredActiveReservationsCount: 2,
  reconciliationAlertsCount: 2,
  currency: 'INR',
};

const PAID_ORDER = {
  id: '65fa00000000000000000011',
  orderNumber: 'PR-20261231-AB12CD',
  customerId: CUSTOMER_USER.id,
  items: [
    {
      itemType: 'catalog',
      itemKindSnapshot: 'pizza',
      pizzaId: '65f900000000000000000101',
      nameSnapshot: 'Margherita Inferno',
      sizeId: 'regular',
      sizeLabel: 'Regular (10")',
      sizePriceDeltaSnapshot: 0,
      recipeMultiplierSnapshot: 1,
      basePriceSnapshot: 39900,
      customSelections: [],
      quantity: 1,
      unitTotalSnapshot: 39900,
      lineTotalSnapshot: 39900,
    },
  ],
  itemsCount: 1,
  deliveryAddress: {
    recipientName: 'Aarav Sharma',
    phone: '+91 9876543210',
    line1: '42 Ember Lane',
    line2: 'Floor 3',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560038',
    country: 'India',
  },
  deliveryNotes: 'Ring doorbell twice',
  subtotalAmount: 39900,
  taxAmount: 0,
  deliveryFeeAmount: 0,
  totalAmount: 39900,
  currency: 'INR',
  paymentStatus: 'paid',
  fulfillmentStatus: 'order_received',
  paymentExpiresAt: '2026-12-31T10:15:00.000Z',
  cancelledAt: null,
  cancellationReason: '',
  reconciliationStatus: 'none',
  statusHistory: [
    {
      fulfillmentStatus: 'awaiting_payment',
      paymentStatus: 'pending',
      note: 'Order created',
      changedAt: '2026-12-31T10:00:00.000Z',
    },
    {
      fulfillmentStatus: 'order_received',
      paymentStatus: 'paid',
      note: 'Payment verified',
      changedAt: '2026-12-31T10:01:00.000Z',
    },
  ],
  createdAt: '2026-12-31T10:00:00.000Z',
  updatedAt: '2026-12-31T10:01:00.000Z',
};

const UNPAID_ORDER = {
  ...PAID_ORDER,
  id: '65fa00000000000000000012',
  orderNumber: 'PR-20261231-UNP001',
  deliveryAddress: { ...PAID_ORDER.deliveryAddress, recipientName: 'Meera Unpaid' },
  paymentStatus: 'pending',
  fulfillmentStatus: 'awaiting_payment',
};

const DELIVERED_ORDER = {
  ...PAID_ORDER,
  id: '65fa00000000000000000013',
  orderNumber: 'PR-20261231-DEL001',
  deliveryAddress: { ...PAID_ORDER.deliveryAddress, recipientName: 'Kabir Done' },
  paymentStatus: 'paid',
  fulfillmentStatus: 'delivered',
};

const VERIFIED_PAYMENT = {
  id: '65fb00000000000000000021',
  orderId: PAID_ORDER.id,
  orderNumber: PAID_ORDER.orderNumber,
  gateway: 'razorpay',
  gatewayOrderId: 'order_TestPay001',
  gatewayOrderPending: false,
  gatewayPaymentId: 'pay_TestPay001',
  amount: 39900,
  currency: 'INR',
  verificationStatus: 'verified',
  refundStatus: 'none',
  refundId: null,
  refundPendingClaim: false,
  refundAmount: 0,
  reconciliationStatus: 'none',
  failureCode: '',
  failureReason: '',
  secondaryCapturedPayments: [],
  secondaryCaptureOverflowCount: 0,
  verifiedAt: '2026-12-31T10:01:00.000Z',
  failedAt: null,
  refundedAt: null,
  createdAt: '2026-12-31T10:00:05.000Z',
  updatedAt: '2026-12-31T10:01:00.000Z',
};

const DUPLICATE_CAPTURE_PAYMENT = {
  ...VERIFIED_PAYMENT,
  id: '65fb00000000000000000022',
  orderNumber: 'PR-20261231-DUP001',
  gatewayOrderId: 'order_Dup001',
  gatewayPaymentId: 'pay_DupPrimary',
  reconciliationStatus: 'duplicate_payment_refund_required',
  secondaryCapturedPayments: [
    {
      paymentId: 'pay_DupSecondary01',
      amount: 39900,
      currency: 'INR',
      detectedAt: '2026-12-31T10:03:00.000Z',
      source: 'webhook',
      refundStatus: 'none',
      refundId: null,
      refundAmount: 0,
      refundedAt: null,
    },
  ],
  secondaryCaptureOverflowCount: 2,
};

const PARTIAL_EXT_REFUND_PAYMENT = {
  ...VERIFIED_PAYMENT,
  id: '65fb00000000000000000023',
  orderNumber: 'PR-20261231-PRT001',
  gatewayOrderId: 'order_Part001',
  gatewayPaymentId: 'pay_PartExt001',
  amount: 50000,
  verificationStatus: 'verified',
  refundStatus: 'processed',
  refundId: 'rfnd_ext_partial_01',
  refundAmount: 15000,
  reconciliationStatus: 'resolved',
};

const ACTIVE_RES = {
  id: '65fc00000000000000000031',
  orderId: UNPAID_ORDER.id,
  orderNumber: UNPAID_ORDER.orderNumber,
  status: 'active',
  expiresAt: '2026-12-31T10:15:00.000Z',
  isExpired: true,
  consumedAt: null,
  releasedAt: null,
  releaseReason: '',
  items: [{ ingredientId: 'ing-1', ingredientName: 'Fior di Latte', quantity: 2 }],
  createdAt: '2026-12-31T10:00:00.000Z',
  updatedAt: '2026-12-31T10:00:00.000Z',
};

const CONSUMED_RES = {
  id: '65fc00000000000000000032',
  orderId: PAID_ORDER.id,
  orderNumber: PAID_ORDER.orderNumber,
  status: 'consumed',
  expiresAt: '2026-12-31T10:15:00.000Z',
  isExpired: false,
  consumedAt: '2026-12-31T10:01:00.000Z',
  releasedAt: null,
  releaseReason: '',
  items: [{ ingredientId: 'ing-1', ingredientName: 'Fior di Latte', quantity: 1 }],
  createdAt: '2026-12-31T10:00:00.000Z',
  updatedAt: '2026-12-31T10:01:00.000Z',
};

function renderAdminApp(fetchImpl, initialPath = '/admin') {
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
    <MemoryRouter initialEntries={[initialPath]}>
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

function makeBaseAdminFetch(overrides = {}) {
  return vi.fn(async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const parsed = new URL(url);
    const pathname = parsed.pathname;

    if (typeof overrides.custom === 'function') {
      const customRes = await overrides.custom(url, init, parsed, method);
      if (customRes) return customRes;
    }

    if (pathname === '/api/auth/refresh') {
      return jsonResponse(200, {
        success: true,
        data: { accessToken: 'mem-admin-jwt', user: overrides.user || ADMIN_USER },
      });
    }
    if (pathname === '/api/auth/me') {
      return jsonResponse(200, {
        success: true,
        data: { user: overrides.user || ADMIN_USER },
      });
    }
    if (pathname === '/api/auth/logout') {
      return jsonResponse(200, { success: true, message: 'Signed out.' });
    }
    if (pathname === '/api/admin/pizzas' && method === 'GET') {
      return jsonResponse(200, {
        success: true,
        data: { items: [], pagination: { page: 1, limit: 10, totalItems: 9, totalPages: 1 } },
      });
    }
    if (pathname === '/api/admin/ingredients' && method === 'GET') {
      return jsonResponse(200, {
        success: true,
        data: {
          items: [],
          summary: { totalActive: 25, lowStockCount: 1, outOfStockCount: 0 },
          pagination: { page: 1, limit: 15, totalItems: 25, totalPages: 1 },
        },
      });
    }
    if (pathname === '/api/admin/commerce/overview' && method === 'GET') {
      if (overrides.overviewError) {
        return jsonResponse(overrides.overviewError.status || 503, overrides.overviewError.body);
      }
      return jsonResponse(200, {
        success: true,
        overview: overrides.overview || SAMPLE_OVERVIEW,
      });
    }
    if (pathname === '/api/admin/stock-movements' && method === 'GET') {
      return jsonResponse(200, {
        success: true,
        data: {
          items: [],
          pagination: { page: 1, limit: 15, totalItems: 0, totalPages: 1, hasNextPage: false, hasPrevPage: false },
        },
      });
    }
    return jsonResponse(404, { success: false, message: `Unhandled ${method} ${pathname}` });
  });
}

describe('Phase 05 Step 27 — Admin Frontend Commerce Dashboard Integration', () => {
  it('A1: Displays authoritative live commerce overview metrics, alerts, INR formatting, and honest unavailable state on failure', async () => {
    const fetchImpl = makeBaseAdminFetch({ overview: SAMPLE_OVERVIEW });
    renderAdminApp(fetchImpl);

    await waitFor(() => {
      expect(screen.getByTestId('admin-stat-active-orders')).toHaveTextContent('3');
    });

    expect(screen.getByTestId('admin-stat-verified-revenue')).toHaveTextContent('₹2,450');
    expect(screen.getByTestId('admin-stat-processed-refunds')).toHaveTextContent('₹499');
    expect(screen.getByTestId('admin-stat-active-reservations')).toHaveTextContent('4');
    expect(screen.getByTestId('admin-stat-reconciliation-alerts')).toHaveTextContent('2');
    expect(screen.getByTestId('admin-stat-unresolved-late')).toHaveTextContent('₹399');
    expect(screen.getByTestId('admin-stat-unresolved-duplicate')).toHaveTextContent('₹450');
    expect(screen.getByTestId('admin-overview-reconciliation-alert')).toBeInTheDocument();
    expect(screen.getByTestId('admin-overview-expired-reservations-alert')).toBeInTheDocument();
    expect(screen.getByTestId('admin-stat-total-products')).toHaveTextContent('9');

    // Now verify graceful Unavailable state (never showing 0) when commerce overview fails
    const failFetch = makeBaseAdminFetch({
      overviewError: { status: 503, body: { success: false, code: 'SERVICE_UNAVAILABLE', message: 'Overview temporarily unavailable' } },
    });
    const { unmount } = renderAdminApp(failFetch);

    await waitFor(() => {
      expect(screen.getAllByTestId('admin-commerce-overview-error').length).toBeGreaterThan(0);
    });
    const activeOrderStats = screen.getAllByTestId('admin-stat-active-orders');
    expect(activeOrderStats[activeOrderStats.length - 1]).toHaveTextContent('Unavailable');
    unmount();
  });

  it('B1 & C1: Searches/filters/paginates orders, opens Order Detail dialog, advances fulfillment with CSRF + double-submit guard, blocks unpaid/delivered, and recovers on 409 conflict', async () => {
    const user = userEvent.setup();
    let orderState = { ...PAID_ORDER };
    const orderListQueries = [];
    const patchRequests = [];
    let forceConflictOnce = false;
    let resolveSlowPatch = null;

    const fetchImpl = makeBaseAdminFetch({
      custom: async (url, init, parsed, method) => {
        if (parsed.pathname === '/api/admin/orders' && method === 'GET') {
          orderListQueries.push(parsed.searchParams.toString());
          const pageParam = Number(parsed.searchParams.get('page') || 1);
          const allOrders = [orderState, UNPAID_ORDER, DELIVERED_ORDER];
          return jsonResponse(200, {
            success: true,
            items: pageParam === 2 ? [DELIVERED_ORDER] : allOrders,
            pagination: { page: pageParam, limit: 15, total: 20, totalPages: 2 },
          });
        }
        if (parsed.pathname === `/api/admin/orders/${PAID_ORDER.id}` && method === 'GET') {
          return jsonResponse(200, {
            success: true,
            order: orderState,
            payments: [VERIFIED_PAYMENT],
            reservation: CONSUMED_RES,
            stockMovements: [
              {
                id: 'mov-1',
                ingredientId: 'ing-1',
                ingredientName: 'Fior di Latte',
                movementType: 'consume',
                quantity: 1,
                reason: 'Order payment verified',
                createdAt: '2026-12-31T10:01:00.000Z',
              },
            ],
          });
        }
        if (parsed.pathname === `/api/admin/orders/${PAID_ORDER.id}/status` && method === 'PATCH') {
          const body = JSON.parse(init.body);
          patchRequests.push({ headers: init.headers, body });
          if (forceConflictOnce) {
            forceConflictOnce = false;
            return jsonResponse(409, {
              success: false,
              code: 'ORDER_STATE_CONFLICT',
              message: 'Order state changed concurrently.',
            });
          }
          if (resolveSlowPatch === 'arm') {
            await new Promise((resolve) => {
              resolveSlowPatch = resolve;
            });
          }
          orderState = {
            ...orderState,
            fulfillmentStatus: body.fulfillmentStatus,
            statusHistory: [
              ...orderState.statusHistory,
              {
                fulfillmentStatus: body.fulfillmentStatus,
                paymentStatus: 'paid',
                note: body.note || '',
                changedAt: '2026-12-31T10:05:00.000Z',
              },
            ],
          };
          return jsonResponse(200, { success: true, order: orderState });
        }
        return null;
      },
    });

    renderAdminApp(fetchImpl);
    await waitFor(() => expect(screen.getByTestId('admin-stat-active-orders')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Order Management' }));
    expect(await screen.findByText(PAID_ORDER.orderNumber)).toBeInTheDocument();

    // Unpaid and delivered rows must NOT have a fulfillment progression button
    const unpaidRow = screen.getByTestId(`admin-order-row-${UNPAID_ORDER.orderNumber}`);
    expect(within(unpaidRow).queryByRole('button', { name: /Mark /i })).not.toBeInTheDocument();
    const deliveredRow = screen.getByTestId(`admin-order-row-${DELIVERED_ORDER.orderNumber}`);
    expect(within(deliveredRow).queryByRole('button', { name: /Mark /i })).not.toBeInTheDocument();

    // Search & filters send exact query params
    await user.selectOptions(screen.getByLabelText('Filter orders by payment status'), 'paid');
    await user.selectOptions(screen.getByLabelText('Filter orders by fulfillment status'), 'order_received');
    await user.type(screen.getByLabelText('Search orders by order number or recipient name'), 'Aarav');
    await waitFor(() => {
      expect(
        orderListQueries.some(
          (q) => q.includes('paymentStatus=paid') && q.includes('fulfillmentStatus=order_received') && q.includes('search=Aarav')
        )
      ).toBe(true);
    });

    // Pagination Next
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(orderListQueries.some((q) => q.includes('page=2'))).toBe(true));
    await user.click(screen.getByRole('button', { name: 'Clear Filters' }));
    expect(await screen.findByText(PAID_ORDER.orderNumber)).toBeInTheDocument();

    // Open Order Detail modal and verify immutable snapshot + stock movement + reservation
    const paidRow = screen.getByTestId(`admin-order-row-${PAID_ORDER.orderNumber}`);
    await user.click(within(paidRow).getByRole('button', { name: 'View Details' }));
    const dialog = await screen.findByRole('dialog', { name: new RegExp(PAID_ORDER.orderNumber) });
    expect(within(dialog).getByText(/Margherita Inferno/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/42 Ember Lane/i)).toBeInTheDocument();
    expect(within(dialog).getByText('consume')).toBeInTheDocument();
    await user.click(within(dialog).getByLabelText('Close order details dialog'));

    // Single-next-stage transition with double-submit prevention & CSRF header
    resolveSlowPatch = 'arm';
    const paidRowAgain = screen.getByTestId(`admin-order-row-${PAID_ORDER.orderNumber}`);
    await user.click(within(paidRowAgain).getByRole('button', { name: 'Mark In Kitchen' }));
    await user.type(screen.getByLabelText(/Operational Note/i), 'Placed in stone oven');
    const confirmBtn = screen.getByTestId('confirm-fulfillment-transition-btn');
    await user.click(confirmBtn);
    await user.click(confirmBtn); // second click must be blocked while submitting
    await waitFor(() => expect(typeof resolveSlowPatch).toBe('function'));
    resolveSlowPatch();

    await waitFor(() => {
      expect(screen.getByText(/updated to in_kitchen/i)).toBeInTheDocument();
    });
    expect(patchRequests.length).toBe(1);
    expect(patchRequests[0].headers['X-CSRF-Protection']).toBe('1');
    expect(patchRequests[0].headers.Authorization).toBe('Bearer mem-admin-jwt');
    expect(patchRequests[0].body).toEqual({
      fulfillmentStatus: 'in_kitchen',
      note: 'Placed in stone oven',
    });

    // 409 ORDER_STATE_CONFLICT recovery
    forceConflictOnce = true;
    const updatedRow = screen.getByTestId(`admin-order-row-${PAID_ORDER.orderNumber}`);
    await user.click(within(updatedRow).getByRole('button', { name: 'Mark Out for Delivery' }));
    await user.click(screen.getByTestId('confirm-fulfillment-transition-btn'));
    expect(await screen.findByText(/Order State Changed Concurrently/i)).toBeInTheDocument();
  });

  it('D1: Lists payments with duplicate-capture blocking, overflow & partial external refund warnings, stable idempotencyKey retry, and REFUND_PENDING vs REFUNDED handling', async () => {
    const user = userEvent.setup();
    const refundCalls = [];
    let failFirstRefundWithTimeout = true;
    let paymentsList = [VERIFIED_PAYMENT, DUPLICATE_CAPTURE_PAYMENT, PARTIAL_EXT_REFUND_PAYMENT];

    const fetchImpl = makeBaseAdminFetch({
      custom: async (_url, init, parsed, method) => {
        if (parsed.pathname === '/api/admin/payments' && method === 'GET') {
          return jsonResponse(200, {
            success: true,
            items: paymentsList,
            pagination: { page: 1, limit: 15, total: paymentsList.length, totalPages: 1 },
          });
        }
        if (parsed.pathname === `/api/admin/payments/${VERIFIED_PAYMENT.id}/refund` && method === 'POST') {
          const body = JSON.parse(init.body);
          refundCalls.push({
            idempotencyHeader: init.headers['Idempotency-Key'],
            csrfHeader: init.headers['X-CSRF-Protection'],
            body,
          });
          if (failFirstRefundWithTimeout) {
            failFirstRefundWithTimeout = false;
            return jsonResponse(504, {
              success: false,
              code: 'PROVIDER_TIMEOUT',
              message: 'Gateway timed out before confirming refund.',
            });
          }
          paymentsList = paymentsList.map((p) =>
            p.id === VERIFIED_PAYMENT.id
              ? { ...p, refundStatus: 'pending', refundId: 'rfnd_test_001' }
              : p
          );
          return jsonResponse(200, {
            success: true,
            status: 'REFUND_PENDING',
            idempotentReplay: false,
            payment: paymentsList[0],
            order: PAID_ORDER,
          });
        }
        return null;
      },
    });

    renderAdminApp(fetchImpl);
    await waitFor(() => expect(screen.getByTestId('admin-stat-active-orders')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Payments' }));
    expect(await screen.findByText('pay_TestPay001')).toBeInTheDocument();

    // Overflow & secondary capture warning + disabled refund button for unresolved duplicate capture
    expect(screen.getByTestId(`overflow-capture-warning-${DUPLICATE_CAPTURE_PAYMENT.id}`)).toBeInTheDocument();
    const dupRow = screen.getByTestId(`admin-payment-row-${DUPLICATE_CAPTURE_PAYMENT.gatewayPaymentId}`);
    expect(within(dupRow).getByRole('button', { name: 'Refund Blocked' })).toBeDisabled();

    // Partial external refund visibility
    expect(screen.getByTestId(`partial-external-refund-${PARTIAL_EXT_REFUND_PAYMENT.id}`)).toHaveTextContent(
      /Partial external refund recorded/i
    );

    // Open Controlled Refund dialog on eligible verified payment
    const okRow = screen.getByTestId(`admin-payment-row-${VERIFIED_PAYMENT.gatewayPaymentId}`);
    await user.click(within(okRow).getByRole('button', { name: 'Refund Full Amount' }));

    const refundDialog = await screen.findByRole('dialog', { name: new RegExp(PAID_ORDER.orderNumber) });
    expect(within(refundDialog).getByTestId('refund-dialog-amount')).toHaveTextContent('₹399');
    const stableKey = within(refundDialog).getByTestId('refund-dialog-idempotency-key').textContent.trim();
    expect(stableKey.length).toBeGreaterThanOrEqual(8);

    // Reason required & non-editable amount
    await user.type(within(refundDialog).getByLabelText(/Refund Reason/i), 'Customer cancelled after kitchen delay');
    await user.click(within(refundDialog).getByTestId('confirm-controlled-refund-btn'));

    // First attempt times out -> uncertain guidance shown, does NOT auto-retry
    expect(await within(refundDialog).findByText(/Uncertain Outcome — Refresh Required/i)).toBeInTheDocument();
    expect(refundCalls.length).toBe(1);

    // Manual retry reuses the EXACT same idempotencyKey in both header and body
    await user.click(within(refundDialog).getByTestId('confirm-controlled-refund-btn'));
    expect(await within(refundDialog).findByTestId('refund-dialog-result')).toHaveTextContent(
      /Refund Initiated — Awaiting Provider Settlement/i
    );
    expect(refundCalls.length).toBe(2);
    expect(refundCalls[0].idempotencyHeader).toBe(stableKey);
    expect(refundCalls[1].idempotencyHeader).toBe(stableKey);
    expect(refundCalls[1].body.idempotencyKey).toBe(stableKey);
    expect(refundCalls[1].csrfHeader).toBe('1');
  });

  it('E1: Displays active/expired reservations, filters by expiredOnly, runs manual sweep confirmation, and handles RESERVATION_SWEEP_DISABLED', async () => {
    const user = userEvent.setup();
    const resQueries = [];
    const sweepBodies = [];
    let disableSweep = false;

    const fetchImpl = makeBaseAdminFetch({
      custom: async (_url, init, parsed, method) => {
        if (parsed.pathname === '/api/admin/reservations' && method === 'GET') {
          resQueries.push(parsed.searchParams.toString());
          return jsonResponse(200, {
            success: true,
            items: [ACTIVE_RES, CONSUMED_RES],
            summary: { activeCount: 1, expiredActiveCount: 1 },
            pagination: { page: 1, limit: 15, total: 2, totalPages: 1 },
          });
        }
        if (parsed.pathname === '/api/admin/reservations/sweep-expired' && method === 'POST') {
          sweepBodies.push(JSON.parse(init.body));
          if (disableSweep) {
            return jsonResponse(503, {
              success: false,
              code: 'RESERVATION_SWEEP_DISABLED',
              message: 'Manual reservation sweeper is disabled.',
            });
          }
          return jsonResponse(200, {
            success: true,
            sweptCount: 2,
            sweptTrackedCount: 1,
            sweptUntrackedCount: 1,
            deferredForReconciliationCount: 1,
            skippedCount: 0,
            failedCount: 0,
            releasedOrderIds: [UNPAID_ORDER.id],
            deferredOrderIds: ['65fa00000000000000000099'],
            checkedAt: '2026-12-31T10:30:00.000Z',
          });
        }
        return null;
      },
    });

    renderAdminApp(fetchImpl);
    await waitFor(() => expect(screen.getByTestId('admin-stat-active-orders')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Reservations' }));
    expect(await screen.findByText('Expired — Not Yet Released')).toBeInTheDocument();
    expect(screen.getByTestId('reservations-active-count')).toHaveTextContent('1');
    expect(screen.getByTestId('reservations-expired-active-count')).toHaveTextContent('1');

    // Toggle expiredOnly filter
    await user.click(screen.getByLabelText('Expired Active Holds Only'));
    await waitFor(() => expect(resQueries.some((q) => q.includes('expiredOnly=true'))).toBe(true));

    // Open Sweep Expired Reservations modal, enter batchSize 10, confirm
    await user.click(screen.getByTestId('open-sweep-reservations-btn'));
    const sweepDialog = await screen.findByRole('dialog', { name: /Sweep Expired Unpaid Reservations/i });
    const batchInput = within(sweepDialog).getByLabelText(/Batch Size/i);
    await user.clear(batchInput);
    await user.type(batchInput, '10');
    await user.click(within(sweepDialog).getByTestId('confirm-sweep-reservations-btn'));

    const summaryEl = await within(sweepDialog).findByTestId('sweep-result-summary');
    expect(summaryEl).toHaveTextContent(/Swept total:\s*2/i);
    expect(summaryEl).toHaveTextContent(/Deferred for reconciliation:\s*1/i);
    expect(sweepBodies[0]).toEqual({ batchSize: 10 });
    await user.click(within(sweepDialog).getByRole('button', { name: 'Done' }));

    // Disabled sweeper returns clean 503 warning banner
    disableSweep = true;
    await user.click(screen.getByTestId('open-sweep-reservations-btn'));
    await user.click(screen.getByTestId('confirm-sweep-reservations-btn'));
    expect(await screen.findByText(/Manual Reservation Sweeper Disabled/i)).toBeInTheDocument();
  });

  it('F1 & G1: Enforces customer 403 RBAC, zero web-storage tokens, 429 rate-limit banner, and canonical StockMovement filter enums', async () => {
    const user = userEvent.setup();

    // 1. Customer attempting /admin receives HTTP 403 UI and triggers ZERO admin API calls
    let adminApiCalledByCustomer = false;
    const customerFetch = makeBaseAdminFetch({
      user: CUSTOMER_USER,
      custom: async (_u, _i, parsed) => {
        if (parsed.pathname.startsWith('/api/admin/')) {
          adminApiCalledByCustomer = true;
        }
        return null;
      },
    });
    const { unmount } = renderAdminApp(customerFetch, '/admin');
    expect(await screen.findByText(/403/i)).toBeInTheDocument();
    expect(adminApiCalledByCustomer).toBe(false);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    unmount();

    // 2. Admin StockMovement filter dropdown exposes exact canonical backend enums + handles 429 safely
    const movementQueries = [];
    const adminFetch = makeBaseAdminFetch({
      custom: async (_u, _i, parsed, method) => {
        if (parsed.pathname === '/api/admin/stock-movements' && method === 'GET') {
          movementQueries.push(parsed.searchParams.toString());
          return jsonResponse(200, {
            success: true,
            data: {
              items: [],
              pagination: { page: 1, limit: 15, totalItems: 0, totalPages: 1, hasNextPage: false, hasPrevPage: false },
            },
          });
        }
        if (parsed.pathname === '/api/admin/orders' && method === 'GET') {
          return jsonResponse(429, {
            success: false,
            code: 'RATE_LIMITED',
            message: 'Too many admin read requests.',
          });
        }
        return null;
      },
    });

    renderAdminApp(adminFetch, '/admin');
    await waitFor(() => expect(screen.getByTestId('admin-stat-active-orders')).toBeInTheDocument());

    // Rate limit 429 on Orders renders safe warning banner
    await user.click(screen.getByRole('button', { name: 'Order Management' }));
    expect(await screen.findByText(/Rate Limit Reached/i)).toBeInTheDocument();

    // Stock Movements filter contains ALL 5 exact canonical enum values
    await user.click(screen.getByRole('button', { name: 'Stock Movements' }));
    const typeSelect = await screen.findByLabelText('Filter ledger by movement type');
    const optionValues = Array.from(typeSelect.querySelectorAll('option')).map((o) => o.value);
    expect(optionValues).toEqual(['all', 'restock', 'reserve', 'release', 'consume', 'adjustment']);

    await user.selectOptions(typeSelect, 'consume');
    await waitFor(() => {
      expect(movementQueries.some((q) => q.includes('movementType=consume'))).toBe(true);
    });
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('F2: Handles unauthenticated redirect, disabled commerce writes / payments 503 banners, and logout cleanup of private admin state', async () => {
    const user = userEvent.setup();

    // 1. Unauthenticated /admin redirects cleanly to /login
    const unauthFetch = vi.fn(async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/api/auth/refresh') {
        return jsonResponse(401, { success: false, code: 'REFRESH_TOKEN_MISSING', message: 'Not signed in.' });
      }
      return jsonResponse(401, { success: false, message: 'Unauthorized' });
    });
    const unauthRender = renderAdminApp(unauthFetch, '/admin');
    expect(await screen.findByRole('button', { name: /^Sign In$/i })).toBeInTheDocument();
    expect(screen.queryByTestId('admin-stat-active-orders')).not.toBeInTheDocument();
    unauthRender.unmount();

    // 2. Disabled commerce writes (503 COMMERCE_WRITES_DISABLED) & sign-out clears admin data from DOM
    const lockedFetch = makeBaseAdminFetch({
      custom: async (_u, _i, parsed, method) => {
        if (parsed.pathname === '/api/admin/orders' && method === 'GET') {
          return jsonResponse(200, {
            success: true,
            items: [PAID_ORDER],
            pagination: { page: 1, limit: 15, total: 1, totalPages: 1 },
          });
        }
        if (parsed.pathname === `/api/admin/orders/${PAID_ORDER.id}/status` && method === 'PATCH') {
          return jsonResponse(503, {
            success: false,
            code: 'LIVE_ATLAS_COMMERCE_LOCKED',
            message: 'Live Atlas commerce lock is active.',
          });
        }
        return null;
      },
    });

    renderAdminApp(lockedFetch, '/admin');
    await waitFor(() => expect(screen.getByTestId('admin-stat-active-orders')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Order Management' }));
    expect(await screen.findByText(PAID_ORDER.orderNumber)).toBeInTheDocument();

    // Attempt transition against locked backend -> clean warning banner
    await user.click(screen.getByRole('button', { name: 'Mark In Kitchen' }));
    await user.click(screen.getByTestId('confirm-fulfillment-transition-btn'));
    expect(await screen.findByText(/Live Atlas Commerce Lock Active/i)).toBeInTheDocument();
    await user.click(screen.getByLabelText('Close fulfillment confirmation dialog'));

    // Sign Out directly from header -> private admin state unmounted
    const signOutButtons = await screen.findAllByRole('button', { name: /^Sign Out$/i });
    await user.click(signOutButtons[0]);
    await waitFor(() => {
      expect(screen.queryByText(PAID_ORDER.orderNumber)).not.toBeInTheDocument();
    });
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
});
