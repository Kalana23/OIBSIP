const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const mongoose = require('mongoose');

mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const UserBase = require('../models/User');
const AuthTokenBase = require('../models/AuthToken');
const AuthSessionBase = require('../models/AuthSession');
const PizzaBase = require('../models/Pizza');
const IngredientBase = require('../models/Ingredient');
const StockMovementBase = require('../models/StockMovement');
const ReservationBase = require('../models/Reservation');
const OrderBase = require('../models/Order');
const PaymentBase = require('../models/Payment');
const { loadPaymentConfig, getSanitizedPaymentConfigSummary } = require('../config/payment');
const { redactSensitiveText } = require('../utils/sanitize');
const { createPaymentGatewayAdapter } = require('../services/payments/paymentGatewayFactory');
const { createReservationService } = require('../services/reservationService');
const { createOrderService } = require('../services/orderService');
const { createPaymentService } = require('../services/paymentService');
const { createWebhookService } = require('../services/webhookService');
const { createPaymentReconciliationService } = require('../services/paymentReconciliationService');
const { createApp } = require('../app');
const { runProvisionCatalogSchema } = require('../scripts/provisionCatalogSchema');
const { runSeedCatalog } = require('../scripts/seedCatalog');
const {
  startIsolatedReplicaSet,
  assertStrictLocalTestUri,
} = require('./helpers/isolatedReplicaSet');

const TEST_KEY_ID = 'rzp_test_Step24UnitKey99';
const TEST_KEY_SECRET = 'step24_checkout_secret_only_value_9988';
const TEST_WEBHOOK_SECRET = 'step24_webhook_distinct_secret_7766';

function enabledTestPaymentConfig(overrides = {}) {
  return loadPaymentConfig({
    PAYMENTS_ENABLED: 'true',
    PAYMENT_MODE: 'test',
    PAYMENT_PROVIDER: 'razorpay',
    PAYMENT_HTTP_TIMEOUT_MS: '5000',
    PAYMENT_WEBHOOK_MAX_BYTES: '65536',
    RAZORPAY_KEY_ID: TEST_KEY_ID,
    RAZORPAY_KEY_SECRET: TEST_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    ...overrides,
  });
}

function signCheckout(gatewayOrderId, gatewayPaymentId, secret = TEST_KEY_SECRET) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${gatewayOrderId}|${gatewayPaymentId}`)
    .digest('hex');
}

function signWebhook(rawBuffer, secret = TEST_WEBHOOK_SECRET) {
  return crypto.createHmac('sha256', secret).update(rawBuffer).digest('hex');
}

function validAddress() {
  return {
    recipientName: 'Aarav Mehta',
    phone: '+91 9876543210',
    line1: '18 Obsidian Residency, Indiranagar',
    line2: 'Floor 3',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560038',
    country: 'India',
  };
}

let globalMockOrderCounter = 1;
let globalMockRefundCounter = 1;

/**
 * Deterministic in-memory Razorpay REST mock transport (zero real external network calls).
 */
function createMockRazorpayHttpClient() {
  const orders = new Map();
  const payments = new Map();
  const refunds = new Map();
  const callLog = [];
  const nextBehaviors = [];

  function mockResponse(status, body) {
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() {
        return body;
      },
    };
  }

  async function httpClient(url, options = {}) {
    const parsed = new URL(url);
    assert.equal(parsed.protocol, 'https:');
    assert.equal(parsed.hostname, 'api.razorpay.com');
    const method = (options.method || 'GET').toUpperCase();
    const path = parsed.pathname.replace(/^\/v1/, '') + parsed.search;
    const reqBody = options.body ? JSON.parse(options.body) : null;
    callLog.push({ method, path, body: reqBody, hasAuth: Boolean(options.headers && options.headers.Authorization) });

    if (nextBehaviors.length > 0) {
      const behavior = nextBehaviors.shift();
      return behavior({ method, path, reqBody, mockResponse, orders, payments, refunds });
    }

    // POST /orders
    if (method === 'POST' && parsed.pathname === '/v1/orders') {
      const id = `order_Step24_${String(globalMockOrderCounter++).padStart(4, '0')}`;
      const record = {
        id,
        entity: 'order',
        amount: reqBody.amount,
        amount_paid: 0,
        amount_due: reqBody.amount,
        currency: reqBody.currency || 'INR',
        receipt: reqBody.receipt || '',
        status: 'created',
        attempts: 0,
        notes: reqBody.notes || {},
      };
      orders.set(id, record);
      return mockResponse(200, record);
    }

    // GET /orders?receipt=...
    if (method === 'GET' && parsed.pathname === '/v1/orders' && parsed.searchParams.has('receipt')) {
      const receipt = parsed.searchParams.get('receipt');
      const items = Array.from(orders.values()).filter((o) => o.receipt === receipt);
      return mockResponse(200, { entity: 'collection', count: items.length, items });
    }

    // GET /orders/:id/payments
    const orderPaymentsMatch = parsed.pathname.match(/^\/v1\/orders\/([^/]+)\/payments$/);
    if (method === 'GET' && orderPaymentsMatch) {
      const oid = decodeURIComponent(orderPaymentsMatch[1]);
      const items = Array.from(payments.values()).filter((p) => p.order_id === oid);
      return mockResponse(200, { entity: 'collection', count: items.length, items });
    }

    // GET /orders/:id
    const orderMatch = parsed.pathname.match(/^\/v1\/orders\/([^/]+)$/);
    if (method === 'GET' && orderMatch) {
      const oid = decodeURIComponent(orderMatch[1]);
      const rec = orders.get(oid);
      if (!rec) return mockResponse(404, { error: { code: 'BAD_REQUEST_ERROR', description: 'Order not found' } });
      return mockResponse(200, rec);
    }

    // POST /payments/:id/refund
    const refundCreateMatch = parsed.pathname.match(/^\/v1\/payments\/([^/]+)\/refund$/);
    if (method === 'POST' && refundCreateMatch) {
      const pid = decodeURIComponent(refundCreateMatch[1]);
      const pRec = payments.get(pid);
      if (!pRec) {
        return mockResponse(404, { error: { code: 'BAD_REQUEST_ERROR', description: 'Payment not found' } });
      }
      const rid = `rfnd_Step24_${String(globalMockRefundCounter++).padStart(4, '0')}`;
      const rRec = {
        id: rid,
        entity: 'refund',
        amount: reqBody.amount,
        currency: pRec.currency || 'INR',
        payment_id: pid,
        receipt: reqBody.receipt || null,
        status: 'pending',
      };
      refunds.set(rid, rRec);
      return mockResponse(200, rRec);
    }

    // GET /payments/:id
    const paymentMatch = parsed.pathname.match(/^\/v1\/payments\/([^/]+)$/);
    if (method === 'GET' && paymentMatch) {
      const pid = decodeURIComponent(paymentMatch[1]);
      const rec = payments.get(pid);
      if (!rec) return mockResponse(404, { error: { code: 'BAD_REQUEST_ERROR', description: 'Payment not found' } });
      return mockResponse(200, rec);
    }

    // GET /refunds/:id
    const refundMatch = parsed.pathname.match(/^\/v1\/refunds\/([^/]+)$/);
    if (method === 'GET' && refundMatch) {
      const rid = decodeURIComponent(refundMatch[1]);
      const rec = refunds.get(rid);
      if (!rec) return mockResponse(404, { error: { code: 'BAD_REQUEST_ERROR', description: 'Refund not found' } });
      return mockResponse(200, rec);
    }

    return mockResponse(404, { error: { code: 'NOT_FOUND', description: `Unhandled mock path ${path}` } });
  }

  return {
    httpClient,
    orders,
    payments,
    refunds,
    callLog,
    queueBehavior(fn) {
      nextBehaviors.push(fn);
    },
    seedPayment(paymentObj) {
      payments.set(paymentObj.id, {
        entity: 'payment',
        currency: 'INR',
        captured: paymentObj.status === 'captured',
        ...paymentObj,
      });
      if (paymentObj.status === 'captured' && orders.has(paymentObj.order_id)) {
        const o = orders.get(paymentObj.order_id);
        o.status = 'paid';
        o.amount_paid = paymentObj.amount;
        o.amount_due = 0;
      }
    },
    seedRefund(refundObj) {
      refunds.set(refundObj.id, { entity: 'refund', currency: 'INR', ...refundObj });
    },
  };
}

function sendRawHttpRequest(server, { method = 'POST', path, headers = {}, bodyBuffer }) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path,
        method,
        headers: {
          'Content-Length': bodyBuffer ? bodyBuffer.length : 0,
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const rawText = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(rawText);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, rawText, json });
        });
      }
    );
    req.on('error', reject);
    if (bodyBuffer) req.write(bodyBuffer);
    req.end();
  });
}

test('Phase 05 Step 24 — Payment Gateway Abstraction, Verification & Raw-Body Webhooks', async (t) => {
  const rs = await startIsolatedReplicaSet({
    User: UserBase.schema,
    AuthToken: AuthTokenBase.schema,
    AuthSession: AuthSessionBase.schema,
    Order: OrderBase.schema,
    Payment: PaymentBase.schema,
    Reservation: ReservationBase.schema,
  });
  t.after(async () => {
    await rs.stop();
  });

  const uri = `mongodb://127.0.0.1:${rs.port}/${rs.dbName}?replicaSet=${rs.replicaSetName}&directConnection=true`;
  assertStrictLocalTestUri(uri, rs.port, rs.dbName);

  await runProvisionCatalogSchema({ mode: 'apply', uri, expectedDbName: rs.dbName });
  await runSeedCatalog({ mode: 'apply', uri, expectedDbName: rs.dbName });

  const UserModel = rs.models.User;
  const PizzaModel = rs.connection.model('Pizza', PizzaBase.schema);
  const IngredientModel = rs.connection.model('Ingredient', IngredientBase.schema);
  const StockMovementModel = rs.connection.model('StockMovement', StockMovementBase.schema);
  const ReservationModel = rs.models.Reservation;
  const OrderModel = rs.models.Order;
  const PaymentModel = rs.models.Payment;

  const [customerA, customerB] = await UserModel.create([
    {
      fullName: 'Customer Alpha',
      email: 'step24-alpha@pizzarush.local',
      passwordHash: '$scrypt$N=32768,r=8,p=3$00112233445566778899aabbccddeeff$00112233',
      role: 'customer',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      accountStatus: 'active',
    },
    {
      fullName: 'Customer Beta',
      email: 'step24-beta@pizzarush.local',
      passwordHash: '$scrypt$N=32768,r=8,p=3$00112233445566778899aabbccddeeff$00112233',
      role: 'customer',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      accountStatus: 'active',
    },
  ]);

  const activeTrackedPizza = await PizzaModel.findOne({
    isActive: true,
    'recipe.0': { $exists: true },
  }).lean();
  const activeUntrackedProduct = await PizzaModel.findOne({
    isActive: true,
    recipe: { $size: 0 },
  }).lean();
  assert.ok(activeTrackedPizza, 'Expected seeded active tracked pizza');
  assert.ok(activeUntrackedProduct, 'Expected seeded active untracked product');

  const reservationService = createReservationService({
    OrderModel,
    IngredientModel,
    ReservationModel,
    StockMovementModel,
    PaymentModel,
  });
  const orderService = createOrderService({
    OrderModel,
    PizzaModel,
    IngredientModel,
    ReservationModel,
    StockMovementModel,
    PaymentModel,
    reservationService,
  });

  let idemSeq = 1;
  async function createTrackedOrder(customer = customerA, now = new Date()) {
    const res = await orderService.createPendingOrderWithReservation({
      customerId: customer._id,
      input: {
        items: [
          {
            itemType: 'catalog',
            productId: String(activeTrackedPizza._id),
            sizeId:
              activeTrackedPizza.sizeOptions && activeTrackedPizza.sizeOptions.length
                ? 'regular'
                : null,
            quantity: 1,
          },
        ],
        deliveryAddress: validAddress(),
        deliveryNotes: 'Ring bell once',
      },
      headerIdempotencyKey: `step24-idem-${Date.now()}-${idemSeq++}`,
      now,
    });
    return res.order;
  }

  async function createUntrackedOrder(customer = customerA, now = new Date()) {
    const res = await orderService.createPendingOrderWithReservation({
      customerId: customer._id,
      input: {
        items: [
          {
            itemType: 'catalog',
            productId: String(activeUntrackedProduct._id),
            sizeId: null,
            quantity: 1,
          },
        ],
        deliveryAddress: validAddress(),
      },
      headerIdempotencyKey: `step24-untracked-${Date.now()}-${idemSeq++}`,
      now,
    });
    return res.order;
  }

  function buildStack({ config = enabledTestPaymentConfig(), testHooks = null } = {}) {
    const mock = createMockRazorpayHttpClient();
    const resvSvc = createReservationService({
      OrderModel,
      IngredientModel,
      ReservationModel,
      StockMovementModel,
      PaymentModel,
      testHooks,
    });
    const paymentService = createPaymentService({
      OrderModel,
      PaymentModel,
      ReservationModel,
      IngredientModel,
      StockMovementModel,
      reservationService: resvSvc,
      paymentConfig: config,
      httpClient: mock.httpClient,
      testHooks,
    });
    const webhookService = createWebhookService({
      paymentService,
      PaymentModel,
      paymentConfig: config,
    });
    const reconciliationService = createPaymentReconciliationService({
      OrderModel,
      PaymentModel,
      paymentService,
      reservationService: resvSvc,
      paymentConfig: config,
    });
    return { mock, resvSvc, paymentService, webhookService, reconciliationService };
  }

  // =========================================================================
  // CATEGORY A — Configuration, Fail-Closed Behavior & Sanitization
  // =========================================================================
  await t.test('A1: Fail-closed config validation, live-key rejection, distinct secrets & redaction', async () => {
    // 1. Default disabled config
    const defaultCfg = loadPaymentConfig({});
    assert.equal(defaultCfg.enabled, false);
    assert.equal(defaultCfg.mode, 'test');
    assert.equal(defaultCfg.provider, 'razorpay');
    assert.equal(defaultCfg.valid, true);
    assert.equal(defaultCfg.razorpay.keySecret, '');

    // 2. Missing/placeholder credentials fail closed when enabled
    const missingCfg = loadPaymentConfig({
      PAYMENTS_ENABLED: 'true',
      PAYMENT_MODE: 'test',
      PAYMENT_PROVIDER: 'razorpay',
      RAZORPAY_KEY_ID: '<your-razorpay-test-key-id>',
      RAZORPAY_KEY_SECRET: 'placeholder',
      RAZORPAY_WEBHOOK_SECRET: 'placeholder2',
    });
    assert.equal(missingCfg.valid, false);

    // 3. Live key rejected in test mode
    const liveKeyCfg = loadPaymentConfig({
      PAYMENTS_ENABLED: 'true',
      PAYMENT_MODE: 'test',
      PAYMENT_PROVIDER: 'razorpay',
      RAZORPAY_KEY_ID: 'rzp_live_1234567890abcd',
      RAZORPAY_KEY_SECRET: TEST_KEY_SECRET,
      RAZORPAY_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    });
    assert.equal(liveKeyCfg.valid, false);
    assert.match(liveKeyCfg.validationError, /Live payment credentials/i);

    // 4. Identical checkout and webhook secrets rejected
    const sameSecretCfg = loadPaymentConfig({
      PAYMENTS_ENABLED: 'true',
      PAYMENT_MODE: 'test',
      PAYMENT_PROVIDER: 'razorpay',
      RAZORPAY_KEY_ID: TEST_KEY_ID,
      RAZORPAY_KEY_SECRET: TEST_KEY_SECRET,
      RAZORPAY_WEBHOOK_SECRET: TEST_KEY_SECRET,
    });
    assert.equal(sameSecretCfg.valid, false);
    assert.match(sameSecretCfg.validationError, /separate distinct secrets/i);

    // 5. Mock/stub provider forbidden at runtime
    const mockProvCfg = loadPaymentConfig({
      PAYMENTS_ENABLED: 'true',
      PAYMENT_MODE: 'test',
      PAYMENT_PROVIDER: 'mock',
    });
    assert.equal(mockProvCfg.valid, false);
    assert.throws(
      () => createPaymentGatewayAdapter({ paymentConfig: mockProvCfg }),
      (err) => err.code === 'UNSUPPORTED_PAYMENT_PROVIDER'
    );

    // 6. Stripe stays interface-compatible placeholder
    const stripeAdapter = createPaymentGatewayAdapter({
      paymentConfig: loadPaymentConfig({ PAYMENT_PROVIDER: 'stripe', PAYMENTS_ENABLED: 'false' }),
    });
    assert.equal(stripeAdapter.providerName, 'stripe');
    await assert.rejects(
      () => stripeAdapter.createGatewayOrder({ amount: 50000 }),
      (err) => err.statusCode === 501 && err.code === 'PROVIDER_METHOD_NOT_IMPLEMENTED'
    );

    // 7. Sanitized summary and redaction never leak secrets
    const validCfg = enabledTestPaymentConfig();
    const summary = getSanitizedPaymentConfigSummary(validCfg);
    const serialized = JSON.stringify(summary);
    assert.equal(serialized.includes(TEST_KEY_SECRET), false);
    assert.equal(serialized.includes(TEST_WEBHOOK_SECRET), false);
    assert.equal(serialized.includes(TEST_KEY_ID), false);
    assert.equal(summary.hasKeyId, true);
    assert.equal(summary.hasKeySecret, true);
    assert.equal(summary.hasWebhookSecret, true);

    const leakedText = `Authorization: Basic cnpwX3Rlc3Q6c2VjcmV0 key=rzp_test_AbCdEf12345 whsec_secret123456`;
    const redacted = redactSensitiveText(leakedText);
    assert.equal(redacted.includes('cnpwX3Rlc3Q6c2VjcmV0'), false);
    assert.equal(redacted.includes('rzp_test_AbCdEf12345'), false);
    assert.equal(redacted.includes('whsec_secret123456'), false);
  });

  await t.test('A2: PAYMENTS_ENABLED=false blocks payment actions and webhook with 503 and zero writes/calls', async () => {
    const order = await createTrackedOrder(customerA);
    const disabledCfg = loadPaymentConfig({ PAYMENTS_ENABLED: 'false' });
    const { mock, paymentService } = buildStack({ config: disabledCfg });

    const beforeCount = await PaymentModel.countDocuments({ order: order._id });
    await assert.rejects(
      () => paymentService.createGatewayOrderForOrder({ orderId: order._id, customerId: customerA._id }),
      (err) => err.statusCode === 503 && err.code === 'PAYMENTS_DISABLED'
    );
    assert.equal(await PaymentModel.countDocuments({ order: order._id }), beforeCount);
    assert.equal(mock.callLog.length, 0);

    // Also verify HTTP webhook returns 503 when disabled
    const app = createApp({
      models: {
        User: UserModel,
        AuthToken: rs.models.AuthToken,
        AuthSession: rs.models.AuthSession,
        Pizza: PizzaModel,
        Ingredient: IngredientModel,
        StockMovement: StockMovementModel,
        Order: OrderModel,
        Payment: PaymentModel,
        Reservation: ReservationModel,
      },
      paymentConfig: disabledCfg,
      paymentHttpClient: mock.httpClient,
    });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const bodyBuf = Buffer.from(JSON.stringify({ event: 'payment.captured' }));
      const resp = await sendRawHttpRequest(server, {
        path: '/api/webhooks/payments/razorpay',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': signWebhook(bodyBuf),
        },
        bodyBuffer: bodyBuf,
      });
      assert.equal(resp.status, 503);
      assert.equal(resp.json.code, 'PAYMENTS_DISABLED');
      assert.equal(mock.callLog.length, 0);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  // =========================================================================
  // CATEGORY B — Gateway Order Creation, Concurrency & Failure Recovery
  // =========================================================================
  await t.test('B1: Server-authoritative gateway order creation, ownership guard, idempotent reuse & concurrency', async () => {
    const order = await createTrackedOrder(customerA);
    const { mock, paymentService } = buildStack();

    // Wrong customer rejected with 403
    await assert.rejects(
      () => paymentService.createGatewayOrderForOrder({ orderId: order._id, customerId: customerB._id }),
      (err) => err.statusCode === 403 && err.code === 'FORBIDDEN'
    );
    assert.equal(mock.callLog.length, 0);

    // Concurrent calls for the same unpaid order create AT MOST ONE provider gateway order
    const [r1, r2, r3] = await Promise.allSettled([
      paymentService.createGatewayOrderForOrder({ orderId: order._id, customerId: customerA._id }),
      paymentService.createGatewayOrderForOrder({ orderId: order._id, customerId: customerA._id }),
      paymentService.createGatewayOrderForOrder({ orderId: order._id, customerId: customerA._id }),
    ]);
    const fulfilled = [r1, r2, r3].filter((r) => r.status === 'fulfilled');
    assert.ok(fulfilled.length >= 1, 'At least one concurrent create call must succeed');
    const createCalls = mock.callLog.filter((c) => c.method === 'POST' && c.path === '/orders');
    assert.equal(createCalls.length, 1, 'Exactly ONE outbound provider order creation allowed');
    assert.equal(createCalls[0].body.amount, order.totalAmount);
    assert.equal(createCalls[0].body.currency, 'INR');
    assert.equal(createCalls[0].body.receipt, order.orderNumber);

    const firstResult = fulfilled[0].value;
    assert.equal(firstResult.checkout.keyId, TEST_KEY_ID);
    assert.equal(firstResult.checkout.amount, order.totalAmount);
    assert.equal(firstResult.checkout.currency, 'INR');

    // Subsequent call idempotently reuses existing active gateway order without calling provider again
    const replay = await paymentService.createGatewayOrderForOrder({
      orderId: order._id,
      customerId: customerA._id,
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.checkout.gatewayOrderId, firstResult.checkout.gatewayOrderId);
    assert.equal(mock.callLog.filter((c) => c.method === 'POST' && c.path === '/orders').length, 1);

    // Expired order cannot create a gateway order
    const expiredOrder = await createTrackedOrder(customerA, new Date(Date.now() - 20 * 60 * 1000));
    await assert.rejects(
      () => paymentService.createGatewayOrderForOrder({ orderId: expiredOrder._id, customerId: customerA._id }),
      (err) => err.statusCode === 409 && err.code === 'ORDER_EXPIRED'
    );
  });

  await t.test('B2: Provider timeout and post-create local DB persistence failure mark payment_state_uncertain & reconcile by receipt', async () => {
    // 1. Timeout during provider createGatewayOrder -> durable attempt kept & marked uncertain
    const orderTimeout = await createTrackedOrder(customerA);
    const stack1 = buildStack();
    stack1.mock.queueBehavior(async () => {
      const err = new Error('Simulated timeout');
      err.name = 'TimeoutError';
      throw err;
    });

    await assert.rejects(
      () =>
        stack1.paymentService.createGatewayOrderForOrder({
          orderId: orderTimeout._id,
          customerId: customerA._id,
        }),
      (err) => err.code === 'PROVIDER_TIMEOUT'
    );

    const uncertainPayment = await PaymentModel.findOne({ order: orderTimeout._id }).lean();
    const uncertainOrder = await OrderModel.findById(orderTimeout._id).lean();
    assert.ok(uncertainPayment, 'Durable pre-call attempt must NOT be deleted on timeout');
    assert.equal(uncertainPayment.verificationStatus, 'pending');
    assert.equal(uncertainPayment.reconciliationStatus, 'payment_state_uncertain');
    assert.equal(uncertainOrder.reconciliationStatus, 'payment_state_uncertain');

    // Blind retry blocked until reconciled
    await assert.rejects(
      () =>
        stack1.paymentService.createGatewayOrderForOrder({
          orderId: orderTimeout._id,
          customerId: customerA._id,
        }),
      (err) => err.statusCode === 409 && err.code === 'PAYMENT_ATTEMPT_RECONCILIATION_REQUIRED'
    );

    // Reconcile when provider never actually created the order -> safely marked failed & resolved
    const recNotCreated = await stack1.reconciliationService.reconcileAmbiguousGatewayOrder({
      orderId: orderTimeout._id,
    });
    assert.equal(recNotCreated.status, 'NO_PROVIDER_ORDER_MARKED_FAILED');
    const resolvedOrder = await OrderModel.findById(orderTimeout._id).lean();
    assert.equal(resolvedOrder.reconciliationStatus, 'resolved');

    // 2. Simulated local persistence failure AFTER provider created gateway order
    const orderPersistFail = await createTrackedOrder(customerA);
    const stack2 = buildStack({
      testHooks: {
        async afterProviderOrderCreatedBeforePersist() {
          throw new Error('Simulated local DB write drop after provider order creation');
        },
      },
    });

    let recoveredGatewayOrderId = null;
    await assert.rejects(
      () =>
        stack2.paymentService.createGatewayOrderForOrder({
          orderId: orderPersistFail._id,
          customerId: customerA._id,
        }),
      (err) => {
        recoveredGatewayOrderId = err.details && err.details.gatewayOrderId;
        return err.statusCode === 500 && err.code === 'PAYMENT_PERSISTENCE_RECONCILIATION_REQUIRED';
      }
    );
    assert.ok(recoveredGatewayOrderId, 'Must surface safe gatewayOrderId reference for reconciliation');

    // Provider actually captured a payment against that orphaned gateway order -> reconcile recovers & finalizes!
    stack2.mock.seedPayment({
      id: 'pay_recovered_001',
      order_id: recoveredGatewayOrderId,
      amount: orderPersistFail.totalAmount,
      currency: 'INR',
      status: 'captured',
    });

    const recovered = await stack2.reconciliationService.reconcileAmbiguousGatewayOrder({
      orderId: orderPersistFail._id,
    });
    assert.equal(recovered.status, 'VERIFIED');
    const finalOrder = await OrderModel.findById(orderPersistFail._id).lean();
    const finalPayment = await PaymentModel.findOne({ order: orderPersistFail._id }).lean();
    assert.equal(finalOrder.paymentStatus, 'paid');
    assert.equal(finalOrder.fulfillmentStatus, 'order_received');
    assert.equal(finalOrder.reconciliationStatus, 'resolved');
    assert.equal(finalPayment.gatewayOrderId, recoveredGatewayOrderId);
    assert.equal(finalPayment.gatewayPaymentId, 'pay_recovered_001');
  });

  // =========================================================================
  // CATEGORY C — Checkout Verification & Fraud Prevention
  // =========================================================================
  await t.test('C1: Reject invalid/malformed signatures, mismatched order/payment/amount/currency, authorized-uncaptured & forged flags', async () => {
    const order = await createTrackedOrder(customerA);
    const { mock, paymentService } = buildStack();
    const created = await paymentService.createGatewayOrderForOrder({
      orderId: order._id,
      customerId: customerA._id,
    });
    const gwOrderId = created.checkout.gatewayOrderId;

    // 1. Invalid signature (wrong secret) -> 400 INVALID_PAYMENT_SIGNATURE, zero provider calls
    const badSig = signCheckout(gwOrderId, 'pay_fraud_01', TEST_WEBHOOK_SECRET);
    await assert.rejects(
      () =>
        paymentService.verifyCheckoutPayment({
          orderId: order._id,
          customerId: customerA._id,
          gatewayOrderId: gwOrderId,
          gatewayPaymentId: 'pay_fraud_01',
          gatewaySignature: badSig,
          paid: true, // forged flag ignored
          verified: true,
        }),
      (err) => err.statusCode === 400 && err.code === 'INVALID_PAYMENT_SIGNATURE'
    );

    // 2. Malformed / wrong-length signature -> 400 INVALID_PAYMENT_SIGNATURE
    await assert.rejects(
      () =>
        paymentService.verifyCheckoutPayment({
          orderId: order._id,
          customerId: customerA._id,
          gatewayOrderId: gwOrderId,
          gatewayPaymentId: 'pay_fraud_01',
          gatewaySignature: 'not-valid-hex-short',
        }),
      (err) => err.statusCode === 400 && err.code === 'INVALID_PAYMENT_SIGNATURE'
    );

    // 3. Substituted gatewayOrderId -> 400 GATEWAY_ORDER_MISMATCH
    await assert.rejects(
      () =>
        paymentService.verifyCheckoutPayment({
          orderId: order._id,
          customerId: customerA._id,
          gatewayOrderId: 'order_ForeignOther999',
          gatewayPaymentId: 'pay_fraud_01',
          gatewaySignature: signCheckout('order_ForeignOther999', 'pay_fraud_01'),
        }),
      (err) => err.statusCode === 400 && err.code === 'GATEWAY_ORDER_MISMATCH'
    );

    // 4. Authorized (NOT captured) payment -> 409 PAYMENT_NOT_CAPTURED (stock NOT consumed!)
    mock.seedPayment({
      id: 'pay_auth_only_01',
      order_id: gwOrderId,
      amount: order.totalAmount,
      currency: 'INR',
      status: 'authorized',
      captured: false,
    });
    await assert.rejects(
      () =>
        paymentService.verifyCheckoutPayment({
          orderId: order._id,
          customerId: customerA._id,
          gatewayOrderId: gwOrderId,
          gatewayPaymentId: 'pay_auth_only_01',
          gatewaySignature: signCheckout(gwOrderId, 'pay_auth_only_01'),
        }),
      (err) => err.statusCode === 409 && err.code === 'PAYMENT_NOT_CAPTURED'
    );

    // 5. Amount mismatch from provider -> 409 AMOUNT_MISMATCH
    mock.seedPayment({
      id: 'pay_short_amt_01',
      order_id: gwOrderId,
      amount: order.totalAmount - 100,
      currency: 'INR',
      status: 'captured',
    });
    await assert.rejects(
      () =>
        paymentService.verifyCheckoutPayment({
          orderId: order._id,
          customerId: customerA._id,
          gatewayOrderId: gwOrderId,
          gatewayPaymentId: 'pay_short_amt_01',
          gatewaySignature: signCheckout(gwOrderId, 'pay_short_amt_01'),
        }),
      (err) => err.statusCode === 409 && err.code === 'AMOUNT_MISMATCH'
    );

    // 6. Currency mismatch -> 409 CURRENCY_MISMATCH
    mock.seedPayment({
      id: 'pay_usd_01',
      order_id: gwOrderId,
      amount: order.totalAmount,
      currency: 'USD',
      status: 'captured',
    });
    await assert.rejects(
      () =>
        paymentService.verifyCheckoutPayment({
          orderId: order._id,
          customerId: customerA._id,
          gatewayOrderId: gwOrderId,
          gatewayPaymentId: 'pay_usd_01',
          gatewaySignature: signCheckout(gwOrderId, 'pay_usd_01'),
        }),
      (err) => err.statusCode === 409 && err.code === 'CURRENCY_MISMATCH'
    );

    // 7. Provider payment bound to DIFFERENT gatewayOrderId -> 400 GATEWAY_ORDER_MISMATCH
    mock.seedPayment({
      id: 'pay_wrong_ord_01',
      order_id: 'order_Different999',
      amount: order.totalAmount,
      currency: 'INR',
      status: 'captured',
    });
    await assert.rejects(
      () =>
        paymentService.verifyCheckoutPayment({
          orderId: order._id,
          customerId: customerA._id,
          gatewayOrderId: gwOrderId,
          gatewayPaymentId: 'pay_wrong_ord_01',
          gatewaySignature: signCheckout(gwOrderId, 'pay_wrong_ord_01'),
        }),
      (err) => err.statusCode === 400 && err.code === 'GATEWAY_ORDER_MISMATCH'
    );

    // Verify order & reservation remain completely untouched after all 7 attacks
    const untouchedOrder = await OrderModel.findById(order._id).lean();
    const untouchedRes = await ReservationModel.findOne({ order: order._id }).lean();
    assert.equal(untouchedOrder.paymentStatus, 'pending');
    assert.equal(untouchedOrder.fulfillmentStatus, 'awaiting_payment');
    assert.equal(untouchedRes.status, 'active');

    // 8. Valid signature + authoritative captured payment succeeds atomically!
    const beforeIngStocks = new Map();
    for (const item of untouchedRes.items) {
      const ing = await IngredientModel.findById(item.ingredient).lean();
      beforeIngStocks.set(String(item.ingredient), {
        availableStock: ing.availableStock,
        reservedStock: ing.reservedStock,
        qty: item.quantity,
      });
    }

    mock.seedPayment({
      id: 'pay_valid_capture_01',
      order_id: gwOrderId,
      amount: order.totalAmount,
      currency: 'INR',
      status: 'captured',
    });
    const verified = await paymentService.verifyCheckoutPayment({
      orderId: order._id,
      customerId: customerA._id,
      gatewayOrderId: gwOrderId,
      gatewayPaymentId: 'pay_valid_capture_01',
      gatewaySignature: signCheckout(gwOrderId, 'pay_valid_capture_01'),
    });
    assert.equal(verified.status, 'VERIFIED');
    assert.equal(verified.order.paymentStatus, 'paid');
    assert.equal(verified.order.fulfillmentStatus, 'order_received');
    assert.equal(verified.payment.verificationStatus, 'verified');
    assert.equal(verified.payment.gatewaySignatureVerified, true);
    assert.equal(verified.reservation.status, 'consumed');

    for (const [ingId, prev] of beforeIngStocks.entries()) {
      const afterIng = await IngredientModel.findById(ingId).lean();
      assert.equal(afterIng.availableStock, prev.availableStock - prev.qty);
      assert.equal(afterIng.reservedStock, prev.reservedStock - prev.qty);
    }
  });

  // =========================================================================
  // CATEGORY D — Raw-Body Webhook Security & HTTP Processing
  // =========================================================================
  await t.test('D1: Raw-body HMAC verification, tamper/secret/JSON/size rejections, unknown events, out-of-order & 500 propagation', async () => {
    const cfg = enabledTestPaymentConfig({ PAYMENT_WEBHOOK_MAX_BYTES: '4096' });
    const stack = buildStack({ config: cfg });
    const app = createApp({
      models: {
        User: UserModel,
        AuthToken: rs.models.AuthToken,
        AuthSession: rs.models.AuthSession,
        Pizza: PizzaModel,
        Ingredient: IngredientModel,
        StockMovement: StockMovementModel,
        Order: OrderModel,
        Payment: PaymentModel,
        Reservation: ReservationModel,
      },
      paymentConfig: cfg,
      paymentService: stack.paymentService,
      webhookService: stack.webhookService,
      rateLimitConfig: { paymentWebhookMax: 500 },
    });

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));

    try {
      const order = await createTrackedOrder(customerA);
      const created = await stack.paymentService.createGatewayOrderForOrder({
        orderId: order._id,
        customerId: customerA._id,
      });
      const gwOrderId = created.checkout.gatewayOrderId;
      stack.mock.seedPayment({
        id: 'pay_wh_001',
        order_id: gwOrderId,
        amount: order.totalAmount,
        currency: 'INR',
        status: 'captured',
      });

      const validPayloadObj = {
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_wh_001',
              order_id: gwOrderId,
              amount: order.totalAmount,
              currency: 'INR',
              status: 'captured',
            },
          },
        },
      };
      // Include non-canonical spacing to prove exact raw bytes (not re-serialized JSON) are verified!
      const rawValidBuffer = Buffer.from(`  ${JSON.stringify(validPayloadObj, null, 2)}  `, 'utf8');
      const validSig = signWebhook(rawValidBuffer);

      // 1. Missing signature -> 400
      const noSigResp = await sendRawHttpRequest(server, {
        path: '/api/webhooks/payments/razorpay',
        headers: { 'Content-Type': 'application/json' },
        bodyBuffer: rawValidBuffer,
      });
      assert.equal(noSigResp.status, 400);
      assert.equal(noSigResp.json.code, 'INVALID_WEBHOOK_SIGNATURE');

      // 2. Signed with checkout keySecret instead of webhookSecret -> 400
      const wrongSecretResp = await sendRawHttpRequest(server, {
        path: '/api/webhooks/payments/razorpay',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': signWebhook(rawValidBuffer, TEST_KEY_SECRET),
        },
        bodyBuffer: rawValidBuffer,
      });
      assert.equal(wrongSecretResp.status, 400);
      assert.equal(wrongSecretResp.json.code, 'INVALID_WEBHOOK_SIGNATURE');

      // 3. Modified raw bytes (1 trailing space removed!) with original sig -> 400
      const tamperedBuffer = Buffer.from(rawValidBuffer.toString('utf8').trim(), 'utf8');
      const tamperResp = await sendRawHttpRequest(server, {
        path: '/api/webhooks/payments/razorpay',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': validSig,
        },
        bodyBuffer: tamperedBuffer,
      });
      assert.equal(tamperResp.status, 400);
      assert.equal(tamperResp.json.code, 'INVALID_WEBHOOK_SIGNATURE');

      // 4. Malformed JSON signed with valid webhook secret -> 400 INVALID_WEBHOOK_PAYLOAD
      const malformedBuf = Buffer.from('{not valid json', 'utf8');
      const malformedResp = await sendRawHttpRequest(server, {
        path: '/api/webhooks/payments/razorpay',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': signWebhook(malformedBuf),
        },
        bodyBuffer: malformedBuf,
      });
      assert.equal(malformedResp.status, 400);
      assert.equal(malformedResp.json.code, 'INVALID_WEBHOOK_PAYLOAD');

      // 5. Oversized payload (> 4096 bytes) -> 413 PAYLOAD_TOO_LARGE
      const hugeBuf = Buffer.from(JSON.stringify({ pad: 'A'.repeat(5000) }), 'utf8');
      const hugeResp = await sendRawHttpRequest(server, {
        path: '/api/webhooks/payments/razorpay',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': signWebhook(hugeBuf),
        },
        bodyBuffer: hugeBuf,
      });
      assert.equal(hugeResp.status, 413);
      assert.equal(hugeResp.json.code, 'PAYLOAD_TOO_LARGE');

      // 6. Unknown event type -> sanitized 200
      const unknownEvBuf = Buffer.from(JSON.stringify({ event: 'invoice.paid', payload: {} }), 'utf8');
      const unknownEvResp = await sendRawHttpRequest(server, {
        path: '/api/webhooks/payments/razorpay',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': signWebhook(unknownEvBuf),
        },
        bodyBuffer: unknownEvBuf,
      });
      assert.equal(unknownEvResp.status, 200);
      assert.equal(unknownEvResp.json.status, 'IGNORED_UNSUPPORTED_EVENT');

      // 7. Unknown gatewayOrderId -> sanitized 200
      const unknownOrdBuf = Buffer.from(
        JSON.stringify({
          event: 'payment.captured',
          payload: { payment: { entity: { id: 'pay_ghost', order_id: 'order_Ghost999' } } },
        }),
        'utf8'
      );
      const unknownOrdResp = await sendRawHttpRequest(server, {
        path: '/api/webhooks/payments/razorpay',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': signWebhook(unknownOrdBuf),
        },
        bodyBuffer: unknownOrdBuf,
      });
      assert.equal(unknownOrdResp.status, 200);
      assert.equal(unknownOrdResp.json.status, 'IGNORED_UNKNOWN_ORDER');

      // 8. Valid raw-body payment.captured webhook succeeds (with charset header!)
      const okResp = await sendRawHttpRequest(server, {
        path: '/api/webhooks/payments/razorpay',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Razorpay-Signature': validSig,
          'X-Razorpay-Event-Id': 'evt_wh_capture_001',
        },
        bodyBuffer: rawValidBuffer,
      });
      assert.equal(okResp.status, 200);
      assert.equal(okResp.json.status, 'VERIFIED');

      // 9. Duplicate webhook delivery is idempotent (HTTP 200, zero double consumption)
      const dupResp = await sendRawHttpRequest(server, {
        path: '/api/webhooks/payments/razorpay',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': validSig,
          'X-Razorpay-Event-Id': 'evt_wh_capture_001',
        },
        bodyBuffer: rawValidBuffer,
      });
      assert.equal(dupResp.status, 200);
      assert.equal(dupResp.json.status, 'ALREADY_VERIFIED');

      // 10. Out-of-order payment.failed arriving AFTER verification is safely ignored!
      const oooFailBuf = Buffer.from(
        JSON.stringify({
          event: 'payment.failed',
          payload: {
            payment: {
              entity: {
                id: 'pay_wh_001',
                order_id: gwOrderId,
                status: 'failed',
                error_code: 'BAD_REQUEST_ERROR',
              },
            },
          },
        }),
        'utf8'
      );
      const oooResp = await sendRawHttpRequest(server, {
        path: '/api/webhooks/payments/razorpay',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': signWebhook(oooFailBuf),
          'X-Razorpay-Event-Id': 'evt_wh_ooo_fail_001',
        },
        bodyBuffer: oooFailBuf,
      });
      assert.equal(oooResp.status, 200);
      assert.equal(oooResp.json.status, 'OUT_OF_ORDER_IGNORED');
      const stillPaidOrder = await OrderModel.findById(order._id).lean();
      assert.equal(stillPaidOrder.paymentStatus, 'paid');
      assert.equal(stillPaidOrder.fulfillmentStatus, 'order_received');

      // 11. Transient provider/internal failure returns non-2xx (never falsely acks 200!)
      const transientOrder = await createTrackedOrder(customerA);
      const tCreated = await stack.paymentService.createGatewayOrderForOrder({
        orderId: transientOrder._id,
        customerId: customerA._id,
      });
      stack.mock.queueBehavior(async () => {
        throw new Error('Simulated transient upstream outage');
      });
      const tBuf = Buffer.from(
        JSON.stringify({
          event: 'payment.captured',
          payload: {
            payment: {
              entity: { id: 'pay_transient_01', order_id: tCreated.checkout.gatewayOrderId },
            },
          },
        }),
        'utf8'
      );
      const tResp = await sendRawHttpRequest(server, {
        path: '/api/webhooks/payments/razorpay',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': signWebhook(tBuf),
        },
        bodyBuffer: tBuf,
      });
      assert.ok(tResp.status >= 500, `Expected 5xx on transient failure, got ${tResp.status}`);

      // 12. Global JSON routes remain completely unaffected
      const healthResp = await sendRawHttpRequest(server, {
        method: 'GET',
        path: '/api/health',
      });
      assert.equal(healthResp.status, 200);
      assert.equal(healthResp.json.status, 'OK');
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  // =========================================================================
  // CATEGORY E — Atomic Finalization, Concurrency, FIFO Eviction & Boundaries
  // =========================================================================
  await t.test('E1: Concurrent callback + payment.captured + order.paid consume stock EXACTLY ONCE; replay safe after 50-event FIFO eviction', async () => {
    const order = await createTrackedOrder(customerA);
    const { mock, paymentService, webhookService } = buildStack();
    const created = await paymentService.createGatewayOrderForOrder({
      orderId: order._id,
      customerId: customerA._id,
    });
    const gwOrderId = created.checkout.gatewayOrderId;
    const resBefore = await ReservationModel.findOne({ order: order._id }).lean();
    const ingBefore = new Map();
    for (const item of resBefore.items) {
      const doc = await IngredientModel.findById(item.ingredient).lean();
      ingBefore.set(String(item.ingredient), {
        availableStock: doc.availableStock,
        reservedStock: doc.reservedStock,
        qty: item.quantity,
      });
    }

    mock.seedPayment({
      id: 'pay_race_001',
      order_id: gwOrderId,
      amount: order.totalAmount,
      currency: 'INR',
      status: 'captured',
    });

    const capBuf = Buffer.from(
      JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_race_001', order_id: gwOrderId } } },
      }),
      'utf8'
    );
    const paidBuf = Buffer.from(
      JSON.stringify({
        event: 'order.paid',
        payload: {
          order: { entity: { id: gwOrderId } },
          payment: { entity: { id: 'pay_race_001', order_id: gwOrderId } },
        },
      }),
      'utf8'
    );

    const results = await Promise.all([
      paymentService.verifyCheckoutPayment({
        orderId: order._id,
        customerId: customerA._id,
        gatewayOrderId: gwOrderId,
        gatewayPaymentId: 'pay_race_001',
        gatewaySignature: signCheckout(gwOrderId, 'pay_race_001'),
      }),
      webhookService.processRazorpayWebhook({
        rawBodyBuffer: capBuf,
        signatureHeader: signWebhook(capBuf),
        eventIdHeader: 'evt_race_cap_1',
      }),
      webhookService.processRazorpayWebhook({
        rawBodyBuffer: paidBuf,
        signatureHeader: signWebhook(paidBuf),
        eventIdHeader: 'evt_race_paid_1',
      }),
    ]);

    assert.equal(results.length, 3);
    const consumeMovements = await StockMovementModel.find({
      order: order._id,
      movementType: 'consume',
    }).lean();
    assert.equal(consumeMovements.length, resBefore.items.length, 'Exactly one consume movement per ingredient');

    for (const [ingId, prev] of ingBefore.entries()) {
      const after = await IngredientModel.findById(ingId).lean();
      assert.equal(after.availableStock, prev.availableStock - prev.qty);
      assert.equal(after.reservedStock, prev.reservedStock - prev.qty);
    }

    // Fill processedWebhookEventIds past 50 entries so original eventId is evicted via FIFO,
    // then replay original webhook -> MUST still be idempotent!
    const syntheticIds = Array.from({ length: 50 }, (_, idx) => `evt_fill_${idx + 1}`);
    await PaymentModel.updateOne(
      { order: order._id },
      { $set: { processedWebhookEventIds: syntheticIds } }
    );

    const replayAfterEviction = await webhookService.processRazorpayWebhook({
      rawBodyBuffer: capBuf,
      signatureHeader: signWebhook(capBuf),
      eventIdHeader: 'evt_race_cap_1',
    });
    assert.equal(replayAfterEviction.status, 'ALREADY_VERIFIED');
    assert.equal(replayAfterEviction.idempotentReplay, true);
    const paymentAfterEvict = await PaymentModel.findOne({ order: order._id }).lean();
    assert.equal(paymentAfterEvict.processedWebhookEventIds.length, 50);
    assert.equal(paymentAfterEvict.processedWebhookEventIds.includes('evt_race_cap_1'), true);
    assert.equal(paymentAfterEvict.processedWebhookEventIds.includes('evt_fill_1'), false);
    assert.equal(
      await StockMovementModel.countDocuments({ order: order._id, movementType: 'consume' }),
      resBefore.items.length
    );
  });

  await t.test('E2: Full atomic rollback on mid-transaction failure & untracked-only order finalization', async () => {
    const order = await createTrackedOrder(customerA);
    const stackRollback = buildStack({
      testHooks: {
        async afterPaymentFinalizeBeforeCommit() {
          throw new Error('Simulated crash right before transaction commit');
        },
      },
    });

    const created = await stackRollback.paymentService.createGatewayOrderForOrder({
      orderId: order._id,
      customerId: customerA._id,
    });
    const gwOrderId = created.checkout.gatewayOrderId;
    stackRollback.mock.seedPayment({
      id: 'pay_rollback_01',
      order_id: gwOrderId,
      amount: order.totalAmount,
      currency: 'INR',
      status: 'captured',
    });

    const resBefore = await ReservationModel.findOne({ order: order._id }).lean();
    const ingDocBefore = await IngredientModel.findById(resBefore.items[0].ingredient).lean();

    await assert.rejects(
      () =>
        stackRollback.paymentService.verifyCheckoutPayment({
          orderId: order._id,
          customerId: customerA._id,
          gatewayOrderId: gwOrderId,
          gatewayPaymentId: 'pay_rollback_01',
          gatewaySignature: signCheckout(gwOrderId, 'pay_rollback_01'),
        }),
      /Simulated crash right before transaction commit/
    );

    // Confirm ZERO partial persistence across all 5 collections!
    const orderAfter = await OrderModel.findById(order._id).lean();
    const paymentAfter = await PaymentModel.findOne({ order: order._id }).lean();
    const resAfter = await ReservationModel.findOne({ order: order._id }).lean();
    const ingAfter = await IngredientModel.findById(resBefore.items[0].ingredient).lean();
    const consumeMoves = await StockMovementModel.countDocuments({
      order: order._id,
      movementType: 'consume',
    });

    assert.equal(orderAfter.paymentStatus, 'pending');
    assert.equal(orderAfter.fulfillmentStatus, 'awaiting_payment');
    assert.equal(paymentAfter.verificationStatus, 'created');
    assert.equal(paymentAfter.gatewayPaymentId, undefined);
    assert.equal(resAfter.status, 'active');
    assert.equal(ingAfter.availableStock, ingDocBefore.availableStock);
    assert.equal(ingAfter.reservedStock, ingDocBefore.reservedStock);
    assert.equal(consumeMoves, 0);

    // Untracked-only order (e.g. cold drink with no Reservation document) finalizes cleanly!
    const untrackedOrder = await createUntrackedOrder(customerA);
    assert.equal(await ReservationModel.findOne({ order: untrackedOrder._id }), null);
    const stackOk = buildStack();
    const uCreated = await stackOk.paymentService.createGatewayOrderForOrder({
      orderId: untrackedOrder._id,
      customerId: customerA._id,
    });
    stackOk.mock.seedPayment({
      id: 'pay_untracked_01',
      order_id: uCreated.checkout.gatewayOrderId,
      amount: untrackedOrder.totalAmount,
      currency: 'INR',
      status: 'captured',
    });
    const uVerified = await stackOk.paymentService.verifyCheckoutPayment({
      orderId: untrackedOrder._id,
      customerId: customerA._id,
      gatewayOrderId: uCreated.checkout.gatewayOrderId,
      gatewayPaymentId: 'pay_untracked_01',
      gatewaySignature: signCheckout(uCreated.checkout.gatewayOrderId, 'pay_untracked_01'),
    });
    assert.equal(uVerified.status, 'VERIFIED');
    assert.equal(uVerified.order.paymentStatus, 'paid');
    assert.equal(uVerified.order.fulfillmentStatus, 'order_received');
    assert.equal(uVerified.reservation, null);
  });

  // =========================================================================
  // CATEGORY F — Definitive Failure, Unified Boundary Late Capture, Duplicate Capture & Refunds
  // =========================================================================
  await t.test('F1: Authoritative payment.failed releases stock; sweeper defers authorized/uncertain attempts', async () => {
    const orderFail = await createTrackedOrder(customerA);
    const { mock, paymentService, webhookService, reconciliationService, resvSvc } = buildStack();
    const created = await paymentService.createGatewayOrderForOrder({
      orderId: orderFail._id,
      customerId: customerA._id,
    });
    const gwOrderId = created.checkout.gatewayOrderId;
    const resBefore = await ReservationModel.findOne({ order: orderFail._id }).lean();
    const firstIngBefore = await IngredientModel.findById(resBefore.items[0].ingredient).lean();

    mock.seedPayment({
      id: 'pay_def_fail_01',
      order_id: gwOrderId,
      amount: orderFail.totalAmount,
      currency: 'INR',
      status: 'failed',
      captured: false,
      error_code: 'GATEWAY_ERROR',
      error_description: 'Card declined by issuer',
    });

    const failBuf = Buffer.from(
      JSON.stringify({
        event: 'payment.failed',
        payload: {
          payment: {
            entity: {
              id: 'pay_def_fail_01',
              order_id: gwOrderId,
              status: 'failed',
              error_code: 'GATEWAY_ERROR',
              error_description: 'Card declined by issuer',
            },
          },
        },
      }),
      'utf8'
    );
    const failRes = await webhookService.processRazorpayWebhook({
      rawBodyBuffer: failBuf,
      signatureHeader: signWebhook(failBuf),
      eventIdHeader: 'evt_fail_001',
    });
    assert.equal(failRes.status, 'FAILED_AND_RELEASED');

    const failedOrder = await OrderModel.findById(orderFail._id).lean();
    const failedPayment = await PaymentModel.findOne({ order: orderFail._id }).lean();
    const releasedRes = await ReservationModel.findOne({ order: orderFail._id }).lean();
    const firstIngAfter = await IngredientModel.findById(resBefore.items[0].ingredient).lean();

    assert.equal(failedOrder.paymentStatus, 'failed');
    assert.equal(failedOrder.fulfillmentStatus, 'cancelled');
    assert.equal(failedPayment.verificationStatus, 'failed');
    assert.equal(releasedRes.status, 'released');
    assert.equal(firstIngAfter.reservedStock, firstIngBefore.reservedStock - resBefore.items[0].quantity);

    // Sweeper with buildSweeperPaymentStateChecker defers authorized in-flight payment!
    const oldTime = new Date(Date.now() - 25 * 60 * 1000);
    const orderAuthExpired = await createTrackedOrder(customerA, oldTime);
    const cAuth = await paymentService.createGatewayOrderForOrder({
      orderId: orderAuthExpired._id,
      customerId: customerA._id,
      now: oldTime,
    });
    mock.seedPayment({
      id: 'pay_sweep_auth_01',
      order_id: cAuth.checkout.gatewayOrderId,
      amount: orderAuthExpired.totalAmount,
      currency: 'INR',
      status: 'authorized',
      captured: false,
    });

    const sweepSummary = await resvSvc.sweepExpiredUnpaidOrders({
      now: new Date(),
      paymentStateChecker: reconciliationService.buildSweeperPaymentStateChecker(),
    });
    assert.ok(sweepSummary.deferredOrderIds.includes(String(orderAuthExpired._id)));
    const deferredOrder = await OrderModel.findById(orderAuthExpired._id).lean();
    assert.equal(deferredOrder.fulfillmentStatus, 'awaiting_payment');
    assert.equal(deferredOrder.reconciliationStatus, 'payment_state_uncertain');
  });

  await t.test('F2: Unified exact expiration boundary (before vs AT vs after) & late capture -> late_payment_refund_required', async () => {
    const t0 = new Date('2026-06-01T12:00:00.000Z');
    const stack = buildStack();

    // 1. Strictly BEFORE expiration (expiresAt - 1ms) -> eligible to consume
    const ordBefore = await createTrackedOrder(customerA, t0);
    const cBefore = await stack.paymentService.createGatewayOrderForOrder({
      orderId: ordBefore._id,
      customerId: customerA._id,
      now: t0,
    });
    stack.mock.seedPayment({
      id: 'pay_boundary_before',
      order_id: cBefore.checkout.gatewayOrderId,
      amount: ordBefore.totalAmount,
      currency: 'INR',
      status: 'captured',
    });
    const justBeforeExpiry = new Date(new Date(ordBefore.paymentExpiresAt).getTime() - 1);
    const resBefore = await stack.paymentService.verifyCheckoutPayment({
      orderId: ordBefore._id,
      customerId: customerA._id,
      gatewayOrderId: cBefore.checkout.gatewayOrderId,
      gatewayPaymentId: 'pay_boundary_before',
      gatewaySignature: signCheckout(cBefore.checkout.gatewayOrderId, 'pay_boundary_before'),
      now: justBeforeExpiry,
    });
    assert.equal(resBefore.status, 'VERIFIED');
    assert.equal(resBefore.latePaymentFlagged, false);
    assert.equal(resBefore.order.fulfillmentStatus, 'order_received');

    // 2. AT exact expiration (now === expiresAt) -> EXPIRED -> late_payment_refund_required!
    const ordExact = await createTrackedOrder(customerA, t0);
    const cExact = await stack.paymentService.createGatewayOrderForOrder({
      orderId: ordExact._id,
      customerId: customerA._id,
      now: t0,
    });
    stack.mock.seedPayment({
      id: 'pay_boundary_exact',
      order_id: cExact.checkout.gatewayOrderId,
      amount: ordExact.totalAmount,
      currency: 'INR',
      status: 'captured',
    });
    const exactExpiry = new Date(ordExact.paymentExpiresAt);
    const resExact = await stack.paymentService.verifyCheckoutPayment({
      orderId: ordExact._id,
      customerId: customerA._id,
      gatewayOrderId: cExact.checkout.gatewayOrderId,
      gatewayPaymentId: 'pay_boundary_exact',
      gatewaySignature: signCheckout(cExact.checkout.gatewayOrderId, 'pay_boundary_exact'),
      now: exactExpiry,
    });
    assert.equal(resExact.status, 'LATE_PAYMENT_REFUND_REQUIRED');
    assert.equal(resExact.latePaymentFlagged, true);
    assert.equal(resExact.order.paymentStatus, 'paid');
    assert.equal(resExact.order.fulfillmentStatus, 'cancelled');
    assert.equal(resExact.order.reconciliationStatus, 'late_payment_refund_required');
    assert.equal(resExact.payment.reconciliationStatus, 'late_payment_refund_required');
    assert.equal(resExact.reservation.status, 'released');
    assert.equal(
      await StockMovementModel.countDocuments({ order: ordExact._id, movementType: 'consume' }),
      0
    );

    // 3. AFTER cancellation/expiration -> late_payment_refund_required (never resurrects order!)
    const ordAfter = await createTrackedOrder(customerA, t0);
    const cAfter = await stack.paymentService.createGatewayOrderForOrder({
      orderId: ordAfter._id,
      customerId: customerA._id,
      now: t0,
    });
    await stack.resvSvc.releaseReservationForOrder({
      orderId: ordAfter._id,
      reason: 'expired_unpaid_timeout',
      now: new Date(new Date(ordAfter.paymentExpiresAt).getTime() + 5000),
    });
    stack.mock.seedPayment({
      id: 'pay_boundary_after',
      order_id: cAfter.checkout.gatewayOrderId,
      amount: ordAfter.totalAmount,
      currency: 'INR',
      status: 'captured',
    });
    const lateBuf = Buffer.from(
      JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: { id: 'pay_boundary_after', order_id: cAfter.checkout.gatewayOrderId },
          },
        },
      }),
      'utf8'
    );
    const lateWhRes = await stack.webhookService.processRazorpayWebhook({
      rawBodyBuffer: lateBuf,
      signatureHeader: signWebhook(lateBuf),
      eventIdHeader: 'evt_late_after_01',
      now: new Date(new Date(ordAfter.paymentExpiresAt).getTime() + 10000),
    });
    assert.equal(lateWhRes.status, 'LATE_PAYMENT_REFUND_REQUIRED');
    assert.equal(lateWhRes.latePaymentFlagged, true);
    const ordAfterDoc = await OrderModel.findById(ordAfter._id).lean();
    assert.equal(ordAfterDoc.fulfillmentStatus, 'cancelled');
    assert.equal(ordAfterDoc.paymentStatus, 'paid');
    assert.equal(ordAfterDoc.reconciliationStatus, 'late_payment_refund_required');
  });

  await t.test('F3: Duplicate secondary capture flagging + controlled single full refund (pending -> processed, idempotent, no auto-restock)', async () => {
    const order = await createTrackedOrder(customerA);
    const { mock, paymentService, webhookService } = buildStack();
    const created = await paymentService.createGatewayOrderForOrder({
      orderId: order._id,
      customerId: customerA._id,
    });
    const gwOrderId = created.checkout.gatewayOrderId;

    // 1. Primary capture succeeds
    mock.seedPayment({
      id: 'pay_primary_100',
      order_id: gwOrderId,
      amount: order.totalAmount,
      currency: 'INR',
      status: 'captured',
    });
    const verified = await paymentService.verifyCheckoutPayment({
      orderId: order._id,
      customerId: customerA._id,
      gatewayOrderId: gwOrderId,
      gatewayPaymentId: 'pay_primary_100',
      gatewaySignature: signCheckout(gwOrderId, 'pay_primary_100'),
    });
    assert.equal(verified.status, 'VERIFIED');
    const consumeCountAfterPrimary = await StockMovementModel.countDocuments({
      order: order._id,
      movementType: 'consume',
    });
    assert.ok(consumeCountAfterPrimary > 0);

    // 2. Secondary captured payment on SAME gatewayOrderId -> flagged duplicate_payment_refund_required!
    mock.seedPayment({
      id: 'pay_secondary_200',
      order_id: gwOrderId,
      amount: order.totalAmount,
      currency: 'INR',
      status: 'captured',
    });
    const dupCapBuf = Buffer.from(
      JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: { entity: { id: 'pay_secondary_200', order_id: gwOrderId } },
        },
      }),
      'utf8'
    );
    const dupCapRes = await webhookService.processRazorpayWebhook({
      rawBodyBuffer: dupCapBuf,
      signatureHeader: signWebhook(dupCapBuf),
      eventIdHeader: 'evt_dup_cap_200',
    });
    assert.equal(dupCapRes.status, 'DUPLICATE_CAPTURE_FLAGGED');
    assert.equal(dupCapRes.duplicateCapture, true);

    const dupPayment = await PaymentModel.findOne({ order: order._id }).lean();
    const dupOrder = await OrderModel.findById(order._id).lean();
    assert.equal(dupPayment.gatewayPaymentId, 'pay_primary_100', 'Primary gatewayPaymentId must NEVER be overwritten');
    assert.equal(dupPayment.secondaryCapturedPaymentIds.length, 1);
    assert.equal(dupPayment.secondaryCapturedPaymentIds[0].paymentId, 'pay_secondary_200');
    assert.equal(dupPayment.reconciliationStatus, 'duplicate_payment_refund_required');
    assert.equal(dupOrder.reconciliationStatus, 'duplicate_payment_refund_required');
    assert.equal(
      await StockMovementModel.countDocuments({ order: order._id, movementType: 'consume' }),
      consumeCountAfterPrimary,
      'Secondary capture must NEVER double-consume inventory'
    );

    // Refund webhook for secondary capture resolves duplicate flag while keeping primary order paid
    mock.seedRefund({
      id: 'rfnd_sec_200',
      payment_id: 'pay_secondary_200',
      amount: order.totalAmount,
      status: 'processed',
    });
    const secRfndBuf = Buffer.from(
      JSON.stringify({
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_sec_200', payment_id: 'pay_secondary_200', status: 'processed' } },
        },
      }),
      'utf8'
    );
    const secRfndRes = await webhookService.processRazorpayWebhook({
      rawBodyBuffer: secRfndBuf,
      signatureHeader: signWebhook(secRfndBuf),
      eventIdHeader: 'evt_sec_rfnd_200',
    });
    assert.equal(secRfndRes.status, 'SECONDARY_REFUND_PROCESSED');
    assert.equal((await OrderModel.findById(order._id).lean()).paymentStatus, 'paid');
    assert.equal((await OrderModel.findById(order._id).lean()).reconciliationStatus, 'resolved');

    // 3. Mark order as delivered, then test controlled full refund (pending -> processed, no auto-restock!)
    await OrderModel.updateOne({ _id: order._id }, { $set: { fulfillmentStatus: 'delivered' } });
    const resDoc = await ReservationModel.findOne({ order: order._id }).lean();
    const ingSnapshotBeforeRefund = await IngredientModel.findById(resDoc.items[0].ingredient).lean();

    // Partial refund explicitly rejected in Step 24
    await assert.rejects(
      () =>
        paymentService.createControlledRefund({
          paymentId: dupPayment._id,
          amount: Math.floor(order.totalAmount / 2),
          reason: 'partial_attempt',
        }),
      (err) => err.statusCode === 400 && err.code === 'PARTIAL_REFUND_NOT_SUPPORTED'
    );

    // Initiate full refund -> mock returns status: 'pending'
    const refundCallCountBefore = mock.callLog.filter((c) => c.path.includes('/refund')).length;
    const pendingRefundRes = await paymentService.createControlledRefund({
      paymentId: dupPayment._id,
      reason: 'customer_post_delivery_issue',
    });
    assert.equal(pendingRefundRes.status, 'REFUND_PENDING');
    assert.equal(pendingRefundRes.payment.refundStatus, 'pending');
    assert.equal(pendingRefundRes.payment.verificationStatus, 'verified', 'Pending refund keeps verificationStatus=verified');
    assert.equal((await OrderModel.findById(order._id).lean()).paymentStatus, 'paid');

    // Duplicate refund initiation while pending -> idempotent, ZERO extra provider call!
    const dupRefundReq = await paymentService.createControlledRefund({
      paymentId: dupPayment._id,
      reason: 'duplicate_click',
    });
    assert.equal(dupRefundReq.status, 'REFUND_ALREADY_PENDING');
    assert.equal(dupRefundReq.idempotentReplay, true);
    assert.equal(
      mock.callLog.filter((c) => c.path.includes('/refund')).length,
      refundCallCountBefore + 1
    );

    // Provider finishes refund -> refund.processed webhook arrives!
    const pendingRefundId = pendingRefundRes.payment.refundId;
    mock.refunds.get(pendingRefundId).status = 'processed';

    const rfndProcessedBuf = Buffer.from(
      JSON.stringify({
        event: 'refund.processed',
        payload: {
          refund: {
            entity: {
              id: pendingRefundId,
              payment_id: 'pay_primary_100',
              amount: order.totalAmount,
              status: 'processed',
            },
          },
        },
      }),
      'utf8'
    );
    const rfndWh1 = await webhookService.processRazorpayWebhook({
      rawBodyBuffer: rfndProcessedBuf,
      signatureHeader: signWebhook(rfndProcessedBuf),
      eventIdHeader: 'evt_rfnd_proc_100',
    });
    assert.equal(rfndWh1.status, 'REFUNDED');

    // Duplicate refund.processed webhook -> idempotent!
    const rfndWh2 = await webhookService.processRazorpayWebhook({
      rawBodyBuffer: rfndProcessedBuf,
      signatureHeader: signWebhook(rfndProcessedBuf),
      eventIdHeader: 'evt_rfnd_proc_100_dup',
    });
    assert.equal(rfndWh2.status, 'ALREADY_REFUNDED');
    assert.equal(rfndWh2.idempotentReplay, true);

    const finalDeliveredRefundedOrder = await OrderModel.findById(order._id).lean();
    const finalRefundedPayment = await PaymentModel.findById(dupPayment._id).lean();
    const ingAfterRefund = await IngredientModel.findById(resDoc.items[0].ingredient).lean();

    assert.equal(finalDeliveredRefundedOrder.paymentStatus, 'refunded');
    assert.equal(
      finalDeliveredRefundedOrder.fulfillmentStatus,
      'delivered',
      'Delivered fulfillment history must be preserved on post-delivery refund'
    );
    assert.equal(finalRefundedPayment.verificationStatus, 'refunded');
    assert.equal(finalRefundedPayment.refundStatus, 'processed');
    assert.equal(finalRefundedPayment.refundAmount, order.totalAmount);
    assert.equal(
      ingAfterRefund.availableStock,
      ingSnapshotBeforeRefund.availableStock,
      'Refund must NEVER auto-restock consumed ingredients'
    );
    assert.equal(
      ingAfterRefund.reservedStock,
      ingSnapshotBeforeRefund.reservedStock,
      'Refund must NEVER alter reservedStock of consumed order'
    );
  });
});
