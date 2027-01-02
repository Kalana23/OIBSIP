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
const { loadAuthConfig } = require('../config/auth');
const { loadCommerceConfig } = require('../config/commerce');
const { loadPaymentConfig } = require('../config/payment');
const { signAccessToken } = require('../utils/jwt');
const { createApp } = require('../app');
const { runProvisionCatalogSchema } = require('../scripts/provisionCatalogSchema');
const { runSeedCatalog } = require('../scripts/seedCatalog');
const {
  startIsolatedReplicaSet,
  assertStrictLocalTestUri,
} = require('./helpers/isolatedReplicaSet');

const ALLOWED_ORIGIN = 'http://localhost:5173';
const TEST_JWT_SECRET = 'step25_isolated_test_jwt_secret_key_must_be_long_64_chars_123456';
const TEST_KEY_ID = 'rzp_test_Step25ApiKey88';
const TEST_KEY_SECRET = 'step25_checkout_secret_only_value_8899';
const TEST_WEBHOOK_SECRET = 'step25_webhook_distinct_secret_6677';

let mockOrderSeq = 1;
let mockRefundSeq = 1;
let idemCounter = 1;

function nextIdem(prefix = 's25-idem') {
  return `${prefix}-${Date.now()}-${idemCounter++}`;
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

function validAddress(overrides = {}) {
  return {
    recipientName: 'Diya Kapoor',
    phone: '+91 9876543210',
    line1: '77 Ember Heights, Koramangala',
    line2: 'Suite 5A',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560034',
    country: 'India',
    ...overrides,
  };
}

function createMockRazorpayHttpClient() {
  const orders = new Map();
  const payments = new Map();
  const refunds = new Map();
  const callLog = [];
  const nextBehaviors = [];

  function mockResponse(status, body, extraHeaders = {}) {
    const textBody = typeof body === 'string' ? body : JSON.stringify(body);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get(name) {
          const lower = String(name).toLowerCase();
          for (const [k, v] of Object.entries(extraHeaders)) {
            if (k.toLowerCase() === lower) return String(v);
          }
          return null;
        },
      },
      async text() {
        return textBody;
      },
      async json() {
        return JSON.parse(textBody);
      },
    };
  }

  async function httpClient(url, options = {}) {
    const parsed = new URL(url);
    assert.equal(parsed.protocol, 'https:');
    assert.equal(parsed.hostname, 'api.razorpay.com');
    assert.equal(options.redirect, 'error', 'Outbound payment fetch must forbid HTTP redirects');

    const method = (options.method || 'GET').toUpperCase();
    const path = parsed.pathname.replace(/^\/v1/, '') + parsed.search;
    const reqBody = options.body ? JSON.parse(options.body) : null;
    callLog.push({ method, path, body: reqBody });

    if (nextBehaviors.length > 0) {
      const behavior = nextBehaviors.shift();
      return behavior({ method, path, reqBody, mockResponse, orders, payments, refunds });
    }

    if (method === 'POST' && parsed.pathname === '/v1/orders') {
      const id = `order_S25_${String(mockOrderSeq++).padStart(4, '0')}`;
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

    if (method === 'GET' && parsed.pathname === '/v1/orders' && parsed.searchParams.has('receipt')) {
      const receipt = parsed.searchParams.get('receipt');
      const items = Array.from(orders.values()).filter((o) => o.receipt === receipt);
      return mockResponse(200, { entity: 'collection', count: items.length, items });
    }

    const orderPaymentsMatch = parsed.pathname.match(/^\/v1\/orders\/([^/]+)\/payments$/);
    if (method === 'GET' && orderPaymentsMatch) {
      const oid = decodeURIComponent(orderPaymentsMatch[1]);
      const items = Array.from(payments.values()).filter((p) => p.order_id === oid);
      return mockResponse(200, { entity: 'collection', count: items.length, items });
    }

    const orderMatch = parsed.pathname.match(/^\/v1\/orders\/([^/]+)$/);
    if (method === 'GET' && orderMatch) {
      const oid = decodeURIComponent(orderMatch[1]);
      const rec = orders.get(oid);
      if (!rec) return mockResponse(404, { error: { code: 'BAD_REQUEST_ERROR', description: 'Order not found' } });
      return mockResponse(200, rec);
    }

    const refundCreateMatch = parsed.pathname.match(/^\/v1\/payments\/([^/]+)\/refund$/);
    if (method === 'POST' && refundCreateMatch) {
      const pid = decodeURIComponent(refundCreateMatch[1]);
      const pRec = payments.get(pid);
      if (!pRec) {
        return mockResponse(404, { error: { code: 'BAD_REQUEST_ERROR', description: 'Payment not found' } });
      }
      const rid = `rfnd_S25_${String(mockRefundSeq++).padStart(4, '0')}`;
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

    const paymentMatch = parsed.pathname.match(/^\/v1\/payments\/([^/]+)$/);
    if (method === 'GET' && paymentMatch) {
      const pid = decodeURIComponent(paymentMatch[1]);
      const rec = payments.get(pid);
      if (!rec) return mockResponse(404, { error: { code: 'BAD_REQUEST_ERROR', description: 'Payment not found' } });
      return mockResponse(200, rec);
    }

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

function httpRequest(server, { method = 'GET', path, token = null, csrf = false, origin = ALLOWED_ORIGIN, headers = {}, body = undefined, rawBuffer = null }) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payloadBuf =
      rawBuffer !== null
        ? rawBuffer
        : body !== undefined
          ? Buffer.from(JSON.stringify(body), 'utf8')
          : null;

    const reqHeaders = { ...headers };
    if (token) reqHeaders.Authorization = `Bearer ${token}`;
    if (csrf) {
      if (origin !== null) reqHeaders.Origin = origin;
      reqHeaders['X-CSRF-Protection'] = '1';
    }
    if (payloadBuf !== null) {
      if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = payloadBuf.length;
    }

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path,
        method,
        headers: reqHeaders,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payloadBuf !== null) req.write(payloadBuf);
    req.end();
  });
}

function assertNoSecretsInPayload(payload) {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  assert.equal(serialized.includes(TEST_KEY_SECRET), false, 'Must not expose RAZORPAY_KEY_SECRET');
  assert.equal(serialized.includes(TEST_WEBHOOK_SECRET), false, 'Must not expose RAZORPAY_WEBHOOK_SECRET');
  assert.equal(serialized.includes(TEST_JWT_SECRET), false, 'Must not expose JWT secret');
  assert.equal(serialized.includes('$scrypt$'), false, 'Must not expose password hash');
  assert.equal(serialized.includes('checkoutFingerprint'), false, 'Must not expose checkoutFingerprint');
  assert.equal(serialized.includes('processedWebhookEventIds'), false, 'Must not expose processedWebhookEventIds');
}

test('Phase 05 Step 25 — Customer & Admin Commerce REST APIs + Step 24 Safety Audit', async (t) => {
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
  const AuthTokenModel = rs.models.AuthToken;
  const AuthSessionModel = rs.models.AuthSession;
  const PizzaModel = rs.connection.model('Pizza', PizzaBase.schema);
  const IngredientModel = rs.connection.model('Ingredient', IngredientBase.schema);
  const StockMovementModel = rs.connection.model('StockMovement', StockMovementBase.schema);
  const ReservationModel = rs.models.Reservation;
  const OrderModel = rs.models.Order;
  const PaymentModel = rs.models.Payment;

  const models = {
    User: UserModel,
    AuthToken: AuthTokenModel,
    AuthSession: AuthSessionModel,
    Pizza: PizzaModel,
    Ingredient: IngredientModel,
    StockMovement: StockMovementModel,
    Order: OrderModel,
    Payment: PaymentModel,
    Reservation: ReservationModel,
  };

  const authConfig = loadAuthConfig({
    AUTH_ENABLED: 'true',
    JWT_ACCESS_SECRET: TEST_JWT_SECRET,
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_ISSUER: 'pizza-rush',
    JWT_AUDIENCE: 'pizza-rush-api',
    CORS_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    COOKIE_ALLOW_INSECURE_HTTP: 'true',
  });

  const enabledCommerceConfig = loadCommerceConfig({
    PAYMENTS_ENABLED: 'true',
    COMMERCE_WRITES_ENABLED: 'true',
    RESERVATION_MANUAL_SWEEP_ENABLED: 'true',
    RESERVATION_SWEEPER_ENABLED: 'false',
    RESERVATION_HOLD_MINUTES: '15',
  });

  const enabledPaymentConfig = loadPaymentConfig({
    PAYMENTS_ENABLED: 'true',
    PAYMENT_MODE: 'test',
    PAYMENT_PROVIDER: 'razorpay',
    PAYMENT_HTTP_TIMEOUT_MS: '5000',
    PAYMENT_WEBHOOK_MAX_BYTES: '65536',
    RAZORPAY_KEY_ID: TEST_KEY_ID,
    RAZORPAY_KEY_SECRET: TEST_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
  });

  // Create synthetic users: Customer A, Customer B, Admin, Demotable Admin, Unverified Customer
  const [customerA, customerB, adminUser, demotableAdmin, unverifiedCustomer] = await UserModel.create([
    {
      fullName: 'Customer Alpha',
      email: 's25-alpha@pizzarush.local',
      passwordHash: '$scrypt$N=32768,r=8,p=3$00112233445566778899aabbccddeeff$00112233',
      role: 'customer',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      accountStatus: 'active',
      credentialVersion: 1,
    },
    {
      fullName: 'Customer Beta',
      email: 's25-beta@pizzarush.local',
      passwordHash: '$scrypt$N=32768,r=8,p=3$00112233445566778899aabbccddeeff$00112233',
      role: 'customer',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      accountStatus: 'active',
      credentialVersion: 1,
    },
    {
      fullName: 'Admin Ops',
      email: 's25-admin@pizzarush.local',
      passwordHash: '$scrypt$N=32768,r=8,p=3$00112233445566778899aabbccddeeff$00112233',
      role: 'admin',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      accountStatus: 'active',
      credentialVersion: 1,
    },
    {
      fullName: 'Temp Admin',
      email: 's25-temp-admin@pizzarush.local',
      passwordHash: '$scrypt$N=32768,r=8,p=3$00112233445566778899aabbccddeeff$00112233',
      role: 'admin',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      accountStatus: 'active',
      credentialVersion: 1,
    },
    {
      fullName: 'Unverified Customer',
      email: 's25-unverified@pizzarush.local',
      passwordHash: '$scrypt$N=32768,r=8,p=3$00112233445566778899aabbccddeeff$00112233',
      role: 'customer',
      isEmailVerified: false,
      accountStatus: 'active',
      credentialVersion: 1,
    },
  ]);

  async function issueLiveToken(user) {
    const sid = `sid_${crypto.randomBytes(12).toString('hex')}`;
    const fam = `fam_${crypto.randomBytes(10).toString('hex')}`;
    const now = new Date();
    await AuthSessionModel.create({
      user: user._id,
      sessionId: sid,
      familyId: fam,
      credentialVersion: user.credentialVersion || 1,
      currentTokenHash: crypto.randomBytes(32).toString('hex'),
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
      idleExpiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      cleanupAt: new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000),
      revokedAt: null,
    });
    return signAccessToken(user._id, authConfig, {
      sessionId: sid,
      credentialVersion: user.credentialVersion || 1,
    });
  }

  const tokenA = await issueLiveToken(customerA);
  const tokenB = await issueLiveToken(customerB);
  const tokenAdmin = await issueLiveToken(adminUser);
  const tokenDemotableAdmin = await issueLiveToken(demotableAdmin);
  const tokenUnverified = await issueLiveToken(unverifiedCustomer);

  // Load seeded catalog items and ingredients for checkout payloads
  const trackedPizza = await PizzaModel.findOne({
    isActive: true,
    itemKind: 'pizza',
    'recipe.0': { $exists: true },
  }).lean();
  const untrackedItem = await PizzaModel.findOne({ isActive: true, recipe: { $size: 0 } }).lean();
  const baseIng = await IngredientModel.findOne({ isActive: true, category: 'base' }).lean();
  const sauceIng = await IngredientModel.findOne({ isActive: true, category: 'sauce' }).lean();
  const cheeseIng = await IngredientModel.findOne({ isActive: true, category: 'cheese' }).lean();
  const vegIng = await IngredientModel.findOne({ isActive: true, category: 'vegetable' }).lean();
  assert.ok(trackedPizza && untrackedItem && baseIng && sauceIng && cheeseIng && vegIng);

  function catalogCheckoutPayload(overrides = {}) {
    return {
      items: [
        {
          itemType: 'catalog',
          productId: String(trackedPizza._id),
          sizeId: 'regular',
          quantity: 1,
        },
      ],
      deliveryAddress: validAddress(),
      deliveryNotes: 'Leave at lobby',
      idempotencyKey: nextIdem('cat'),
      ...overrides,
    };
  }

  function customCheckoutPayload(overrides = {}) {
    return {
      items: [
        {
          itemType: 'custom',
          sizeId: 'medium',
          baseId: String(baseIng._id),
          sauceId: String(sauceIng._id),
          cheeseId: String(cheeseIng._id),
          vegetableIds: [String(vegIng._id)],
          meatIds: [],
          quantity: 1,
        },
      ],
      deliveryAddress: validAddress(),
      idempotencyKey: nextIdem('cust'),
      ...overrides,
    };
  }

  async function startServer({
    commerceConfig = enabledCommerceConfig,
    paymentConfig = enabledPaymentConfig,
    rateLimitConfig = {
      checkoutWriteMax: 500,
      paymentVerifyMax: 500,
      orderReadMax: 500,
      adminReadMax: 500,
      adminWriteMax: 500,
      paymentWebhookMax: 500,
    },
    testHooks = null,
    mock = createMockRazorpayHttpClient(),
  } = {}) {
    const app = createApp({
      models,
      authConfig,
      commerceConfig,
      paymentConfig,
      rateLimitConfig,
      paymentHttpClient: mock.httpClient,
      testHooks,
    });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return {
      server,
      mock,
      async close() {
        await new Promise((r) => server.close(r));
      },
    };
  }

  // Primary shared test server for end-to-end API flows
  const primary = await startServer();
  t.after(async () => {
    await primary.close();
  });

  // =========================================================================
  // SUITE A — Auth, Live DB RBAC, Ownership & Origin/CSRF
  // =========================================================================
  await t.test('A1: Auth, unverified user, live DB RBAC demotion, ownership isolation & Origin/CSRF', async () => {
    // Unauthenticated customer & admin rejected (401)
    const rUnauth1 = await httpRequest(primary.server, { method: 'GET', path: '/api/orders' });
    assert.equal(rUnauth1.status, 401);
    const rUnauth2 = await httpRequest(primary.server, { method: 'GET', path: '/api/admin/commerce/overview' });
    assert.equal(rUnauth2.status, 401);

    // Unverified account rejected (403)
    const rUnver = await httpRequest(primary.server, {
      method: 'GET',
      path: '/api/orders',
      token: tokenUnverified,
    });
    assert.equal(rUnver.status, 403);
    assert.equal(rUnver.json.code, 'EMAIL_NOT_VERIFIED');

    // Missing Origin or CSRF rejected on checkout mutation (403)
    const rNoCsrf = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: false,
      body: catalogCheckoutPayload(),
    });
    assert.equal(rNoCsrf.status, 403);

    const rBadOrigin = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      origin: 'https://evil.example.com',
      body: catalogCheckoutPayload(),
    });
    assert.equal(rBadOrigin.status, 403);

    // Customer cannot access ANY of the 8 admin commerce endpoints (403)
    const adminPaths = [
      { method: 'GET', path: '/api/admin/commerce/overview' },
      { method: 'GET', path: '/api/admin/orders' },
      { method: 'GET', path: `/api/admin/orders/${new mongoose.Types.ObjectId()}` },
      { method: 'PATCH', path: `/api/admin/orders/${new mongoose.Types.ObjectId()}/status`, body: { fulfillmentStatus: 'in_kitchen' }, csrf: true },
      { method: 'GET', path: '/api/admin/payments' },
      { method: 'POST', path: `/api/admin/payments/${new mongoose.Types.ObjectId()}/refund`, body: { reason: 'test', idempotencyKey: nextIdem('rf') }, csrf: true },
      { method: 'GET', path: '/api/admin/reservations' },
      { method: 'POST', path: '/api/admin/reservations/sweep-expired', body: { batchSize: 10 }, csrf: true },
    ];
    for (const ep of adminPaths) {
      const resp = await httpRequest(primary.server, { ...ep, token: tokenA });
      assert.equal(resp.status, 403, `Customer must get 403 on ${ep.method} ${ep.path}`);
    }

    // Live DB RBAC: demoting temp admin immediately invalidates admin access with same JWT
    const okBeforeDemote = await httpRequest(primary.server, {
      method: 'GET',
      path: '/api/admin/commerce/overview',
      token: tokenDemotableAdmin,
    });
    assert.equal(okBeforeDemote.status, 200);
    await UserModel.updateOne({ _id: demotableAdmin._id }, { $set: { role: 'customer' } });
    const blockedAfterDemote = await httpRequest(primary.server, {
      method: 'GET',
      path: '/api/admin/commerce/overview',
      token: tokenDemotableAdmin,
    });
    assert.equal(blockedAfterDemote.status, 403);
  });

  // =========================================================================
  // SUITE B — Checkout, Idempotency, Pricing, Concurrency & Fail-Closed Guards
  // =========================================================================
  await t.test('B1: Catalog, custom & mixed checkout, PRICE_CHANGED, OUT_OF_STOCK, validation, idempotency & concurrency', async () => {
    // 1. Catalog checkout -> 201
    const key1 = nextIdem('b1-cat');
    const c1 = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: catalogCheckoutPayload({ idempotencyKey: key1 }),
    });
    assert.equal(c1.status, 201);
    assert.equal(c1.json.idempotentReplay, false);
    assert.equal(c1.json.order.taxAmount, 0);
    assert.equal(c1.json.order.deliveryFeeAmount, 0);
    assert.equal(c1.json.order.currency, 'INR');
    assert.equal(c1.json.paymentInit.keyId, TEST_KEY_ID);
    assert.ok(c1.json.paymentInit.gatewayOrderId);
    assert.ok(c1.json.reservation.expiresAt);
    assertNoSecretsInPayload(c1.json);

    // 2. Customer B cannot read, track, verify, fail, or cancel Customer A's order (403)
    const ordId = c1.json.order.id;
    const ordNum = c1.json.order.orderNumber;
    const gwOrdId = c1.json.paymentInit.gatewayOrderId;
    assert.equal(
      (await httpRequest(primary.server, { method: 'GET', path: `/api/orders/${ordId}`, token: tokenB })).status,
      403
    );
    assert.equal(
      (await httpRequest(primary.server, { method: 'GET', path: `/api/orders/track/${ordNum}`, token: tokenB })).status,
      403
    );
    assert.equal(
      (
        await httpRequest(primary.server, {
          method: 'POST',
          path: '/api/payments/verify',
          token: tokenB,
          csrf: true,
          body: {
            orderId: ordId,
            gatewayOrderId: gwOrdId,
            gatewayPaymentId: 'pay_b_hijack',
            gatewaySignature: signCheckout(gwOrdId, 'pay_b_hijack'),
          },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await httpRequest(primary.server, {
          method: 'POST',
          path: '/api/payments/fail',
          token: tokenB,
          csrf: true,
          body: { orderId: ordId, gatewayOrderId: gwOrdId, reason: 'hijack' },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await httpRequest(primary.server, {
          method: 'POST',
          path: `/api/orders/${ordId}/cancel`,
          token: tokenB,
          csrf: true,
          body: { reason: 'hijack' },
        })
      ).status,
      403
    );

    // 3. Repeated checkout (same key + same payload) -> 200 idempotent replay (even after catalog price changes!)
    const origPrice = trackedPizza.basePrice;
    await PizzaModel.updateOne({ _id: trackedPizza._id }, { $set: { basePrice: origPrice + 5000 } });
    try {
      const replay = await httpRequest(primary.server, {
        method: 'POST',
        path: '/api/orders/checkout',
        token: tokenA,
        csrf: true,
        body: catalogCheckoutPayload({ idempotencyKey: key1 }),
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.json.idempotentReplay, true);
      assert.equal(replay.json.order.id, ordId);
      assert.equal(replay.json.order.totalAmount, c1.json.order.totalAmount, 'Existing order total must never drift');
      assert.equal(replay.json.paymentInit.gatewayOrderId, gwOrdId);
    } finally {
      await PizzaModel.updateOne({ _id: trackedPizza._id }, { $set: { basePrice: origPrice } });
    }

    // 4. Same key + different intent -> 409 IDEMPOTENCY_CONFLICT
    const conflict = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: catalogCheckoutPayload({ idempotencyKey: key1, deliveryNotes: 'Changed note!' }),
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.code, 'IDEMPOTENCY_CONFLICT');

    // 5. Custom pizza checkout + combined catalog & custom checkout -> 201
    const cCustom = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: customCheckoutPayload(),
    });
    assert.equal(cCustom.status, 201);
    assert.equal(cCustom.json.order.items[0].itemType, 'custom');

    const cMixed = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: {
        items: [
          { itemType: 'catalog', productId: String(trackedPizza._id), sizeId: 'regular', quantity: 1 },
          {
            itemType: 'custom',
            sizeId: 'regular',
            baseId: String(baseIng._id),
            sauceId: String(sauceIng._id),
            cheeseId: String(cheeseIng._id),
            vegetableIds: [],
            meatIds: [],
            quantity: 1,
          },
          { itemType: 'catalog', productId: String(untrackedItem._id), sizeId: null, quantity: 1 },
        ],
        deliveryAddress: validAddress(),
        idempotencyKey: nextIdem('mixed'),
      },
    });
    assert.equal(cMixed.status, 201);
    assert.equal(cMixed.json.order.items.length, 3);

    // 6. PRICE_CHANGED with expectedTotalAmount mismatch -> 409 with ZERO DB writes
    const countBeforePrice = await OrderModel.countDocuments();
    const priceChanged = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: catalogCheckoutPayload({ expectedTotalAmount: 100 }),
    });
    assert.equal(priceChanged.status, 409);
    assert.equal(priceChanged.json.code, 'PRICE_CHANGED');
    assert.equal(await OrderModel.countDocuments(), countBeforePrice);

    // 7. Invalid delivery address -> 400
    const badAddr = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: catalogCheckoutPayload({ deliveryAddress: validAddress({ phone: 'bad' }) }),
    });
    assert.equal(badAddr.status, 400);

    // 8. Insufficient stock -> 409 OUT_OF_STOCK with ZERO writes
    const firstRecipeIngId = trackedPizza.recipe[0].ingredient;
    const ingDoc = await IngredientModel.findById(firstRecipeIngId).lean();
    const origAvail = ingDoc.availableStock;
    await IngredientModel.updateOne({ _id: firstRecipeIngId }, { $set: { availableStock: ingDoc.reservedStock } });
    try {
      const oos = await httpRequest(primary.server, {
        method: 'POST',
        path: '/api/orders/checkout',
        token: tokenA,
        csrf: true,
        body: catalogCheckoutPayload(),
      });
      assert.equal(oos.status, 409);
      assert.equal(oos.json.code, 'OUT_OF_STOCK');
    } finally {
      await IngredientModel.updateOne({ _id: firstRecipeIngId }, { $set: { availableStock: origAvail } });
    }

    // 9. Concurrent duplicate HTTP checkout with same Idempotency-Key header -> 1 order, 1 gateway order!
    const concKey = nextIdem('conc-http');
    const concPayload = catalogCheckoutPayload();
    delete concPayload.idempotencyKey;
    const callsBeforeConc = primary.mock.callLog.filter((c) => c.method === 'POST' && c.path === '/orders').length;
    const concResponses = await Promise.all([
      httpRequest(primary.server, {
        method: 'POST',
        path: '/api/orders/checkout',
        token: tokenA,
        csrf: true,
        headers: { 'Idempotency-Key': concKey },
        body: concPayload,
      }),
      httpRequest(primary.server, {
        method: 'POST',
        path: '/api/orders/checkout',
        token: tokenA,
        csrf: true,
        headers: { 'Idempotency-Key': concKey },
        body: concPayload,
      }),
      httpRequest(primary.server, {
        method: 'POST',
        path: '/api/orders/checkout',
        token: tokenA,
        csrf: true,
        headers: { 'Idempotency-Key': concKey },
        body: concPayload,
      }),
    ]);
    const okConc = concResponses.filter((r) => r.status === 201 || r.status === 200);
    assert.ok(okConc.length >= 1);
    const matchingOrders = await OrderModel.find({ customer: customerA._id, checkoutIdempotencyKey: concKey }).lean();
    assert.equal(matchingOrders.length, 1, 'Concurrent duplicate HTTP checkout must create exactly 1 order');
    const callsAfterConc = primary.mock.callLog.filter((c) => c.method === 'POST' && c.path === '/orders').length;
    assert.equal(callsAfterConc - callsBeforeConc, 1, 'Concurrent duplicate HTTP checkout must create exactly 1 gateway order');
  });

  await t.test('B2: Disabled payments / disabled commerce writes / ambiguous gateway creation recovery', async () => {
    // Disabled payments -> 503 PAYMENTS_DISABLED, zero DB writes, zero provider calls
    const disabledSrv = await startServer({
      commerceConfig: loadCommerceConfig({ PAYMENTS_ENABLED: 'false', COMMERCE_WRITES_ENABLED: 'false' }),
      paymentConfig: loadPaymentConfig({ PAYMENTS_ENABLED: 'false' }),
    });
    try {
      const beforeOrders = await OrderModel.countDocuments();
      const resp = await httpRequest(disabledSrv.server, {
        method: 'POST',
        path: '/api/orders/checkout',
        token: tokenA,
        csrf: true,
        body: catalogCheckoutPayload(),
      });
      assert.equal(resp.status, 503);
      assert.equal(resp.json.code, 'PAYMENTS_DISABLED');
      assert.equal(await OrderModel.countDocuments(), beforeOrders);
      assert.equal(disabledSrv.mock.callLog.length, 0);

      // Manual sweep also fails closed when disabled
      const sweepBlocked = await httpRequest(disabledSrv.server, {
        method: 'POST',
        path: '/api/admin/reservations/sweep-expired',
        token: tokenAdmin,
        csrf: true,
        body: { batchSize: 10 },
      });
      assert.equal(sweepBlocked.status, 503);
      assert.equal(sweepBlocked.json.code, 'RESERVATION_SWEEP_DISABLED');

      // Read-only overview still works cleanly while mutations are disabled!
      const readOk = await httpRequest(disabledSrv.server, {
        method: 'GET',
        path: '/api/admin/commerce/overview',
        token: tokenAdmin,
      });
      assert.equal(readOk.status, 200);
    } finally {
      await disabledSrv.close();
    }

    // Ambiguous timeout during checkout gateway order creation -> stable recoverable response
    primary.mock.queueBehavior(async () => {
      const err = new Error('Timeout');
      err.name = 'TimeoutError';
      throw err;
    });
    const ambKey = nextIdem('amb-chk');
    const ambResp = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: catalogCheckoutPayload({ idempotencyKey: ambKey }),
    });
    assert.equal(ambResp.status, 504);
    assert.equal(ambResp.json.recoverable, true);
    assert.equal(ambResp.json.reconciliationRequired, true);
    assert.ok(ambResp.json.order.id);

    // Retrying with same key does NOT blindly create another gateway order -> 409 recoverable
    const ambRetry = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: catalogCheckoutPayload({ idempotencyKey: ambKey }),
    });
    assert.equal(ambRetry.status, 409);
    assert.equal(ambRetry.json.code, 'PAYMENT_ATTEMPT_RECONCILIATION_REQUIRED');
  });

  // =========================================================================
  // SUITE C — Verification, Hardened Failure/Dismissal, Cancellation & Step 24 Audit A/D
  // =========================================================================
  await t.test('C1: Payment verify, forged fields, authorized-uncaptured, dismissal vs failure, multi-attempt capture & safe cancel', async () => {
    // Checkout order for dismissal & later capture test
    const chk1 = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: catalogCheckoutPayload(),
    });
    assert.equal(chk1.status, 201);
    const o1 = chk1.json.order;
    const gw1 = chk1.json.paymentInit.gatewayOrderId;

    // 1. Browser dismissal (zero failed attempts at provider) -> customer_dismissed, reservation NOT released!
    const dismissResp = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/payments/fail',
      token: tokenA,
      csrf: true,
      body: { orderId: o1.id, gatewayOrderId: gw1, reason: 'User closed modal' },
    });
    assert.equal(dismissResp.status, 200);
    assert.equal(dismissResp.json.outcome, 'customer_dismissed');
    assert.equal(dismissResp.json.reservationReleased, false);
    assert.equal(dismissResp.json.order.fulfillmentStatus, 'awaiting_payment');

    // 2. Step 24 Audit A: Attempt #1 failed while Attempt #2 is in-flight ('created') ->
    //    payment.failed webhook for Attempt #1 MUST NOT cancel order; Attempt #2 capture succeeds!
    primary.mock.seedPayment({
      id: 'pay_multi_fail_1',
      order_id: gw1,
      amount: o1.totalAmount,
      status: 'failed',
      captured: false,
      error_code: 'BAD_REQUEST_ERROR',
    });
    primary.mock.seedPayment({
      id: 'pay_multi_inflight_2',
      order_id: gw1,
      amount: o1.totalAmount,
      status: 'created',
      captured: false,
    });
    const failWhBuf = Buffer.from(
      JSON.stringify({
        event: 'payment.failed',
        payload: { payment: { entity: { id: 'pay_multi_fail_1', order_id: gw1, status: 'failed' } } },
      }),
      'utf8'
    );
    const failWhResp = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/webhooks/payments/razorpay',
      headers: {
        'Content-Type': 'application/json',
        'X-Razorpay-Signature': signWebhook(failWhBuf),
        'X-Razorpay-Event-Id': 'evt_multi_fail_1',
      },
      rawBuffer: failWhBuf,
    });
    assert.equal(failWhResp.status, 200);
    assert.equal(failWhResp.json.status, 'IGNORED_ACTIVE_PAYMENT_IN_FLIGHT');

    // POST /api/payments/fail also sees pending_payment (NOT definitive failure)
    const pendingFailResp = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/payments/fail',
      token: tokenA,
      csrf: true,
      body: { orderId: o1.id, gatewayOrderId: gw1, reason: 'attempt 1 declined' },
    });
    assert.equal(pendingFailResp.status, 200);
    assert.equal(pendingFailResp.json.outcome, 'pending_payment');
    assert.equal(pendingFailResp.json.reservationReleased, false);

    // 3. Reject mass-assignment forged flags on POST /api/payments/verify (400)
    const forgedVerify = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/payments/verify',
      token: tokenA,
      csrf: true,
      body: {
        orderId: o1.id,
        gatewayOrderId: gw1,
        gatewayPaymentId: 'pay_multi_inflight_2',
        gatewaySignature: signCheckout(gw1, 'pay_multi_inflight_2'),
        verified: true,
        paid: true,
      },
    });
    assert.equal(forgedVerify.status, 400);

    // 4. Attempt #2 becomes captured -> valid verify + concurrent webhook consume stock EXACTLY ONCE!
    primary.mock.seedPayment({
      id: 'pay_multi_inflight_2',
      order_id: gw1,
      amount: o1.totalAmount,
      status: 'captured',
      captured: true,
    });
    const capWhBuf = Buffer.from(
      JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_multi_inflight_2', order_id: gw1 } } },
      }),
      'utf8'
    );
    const [vResp, wResp] = await Promise.all([
      httpRequest(primary.server, {
        method: 'POST',
        path: '/api/payments/verify',
        token: tokenA,
        csrf: true,
        body: {
          orderId: o1.id,
          gatewayOrderId: gw1,
          gatewayPaymentId: 'pay_multi_inflight_2',
          gatewaySignature: signCheckout(gw1, 'pay_multi_inflight_2'),
        },
      }),
      httpRequest(primary.server, {
        method: 'POST',
        path: '/api/webhooks/payments/razorpay',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': signWebhook(capWhBuf),
          'X-Razorpay-Event-Id': 'evt_conc_cap_o1',
        },
        rawBuffer: capWhBuf,
      }),
    ]);
    assert.equal(vResp.status, 200);
    assert.equal(vResp.json.verified, true);
    assert.equal(wResp.status, 200);
    assert.equal(vResp.json.order.fulfillmentStatus, 'order_received');
    assert.equal(vResp.json.order.paymentStatus, 'paid');
    assertNoSecretsInPayload(vResp.json);

    // Trying to fail or cancel an ALREADY PAID order is safely rejected / non-destructive!
    const failAfterPaid = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/payments/fail',
      token: tokenA,
      csrf: true,
      body: { orderId: o1.id, gatewayOrderId: gw1, reason: 'stale client error' },
    });
    assert.equal(failAfterPaid.status, 200);
    assert.equal(failAfterPaid.json.outcome, 'verified_capture');
    assert.equal(failAfterPaid.json.reservationReleased, false);

    const cancelPaid = await httpRequest(primary.server, {
      method: 'POST',
      path: `/api/orders/${o1.id}/cancel`,
      token: tokenA,
      csrf: true,
      body: { reason: 'changed mind' },
    });
    assert.equal(cancelPaid.status, 409);
    assert.equal(cancelPaid.json.code, 'ORDER_ALREADY_PAID');

    // 5. Safe unpaid customer cancellation + repeated idempotent cancel (zero double release!)
    const chkCancel = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: catalogCheckoutPayload(),
    });
    const oCancel = chkCancel.json.order;
    const cancel1 = await httpRequest(primary.server, {
      method: 'POST',
      path: `/api/orders/${oCancel.id}/cancel`,
      token: tokenA,
      csrf: true,
      body: { reason: 'Ordered wrong crust' },
    });
    assert.equal(cancel1.status, 200);
    assert.equal(cancel1.json.reservationReleased, true);
    assert.equal(cancel1.json.order.fulfillmentStatus, 'cancelled');

    const cancel2 = await httpRequest(primary.server, {
      method: 'POST',
      path: `/api/orders/${oCancel.id}/cancel`,
      token: tokenA,
      csrf: true,
      body: { reason: 'Repeat click' },
    });
    assert.equal(cancel2.status, 200);
    assert.equal(cancel2.json.idempotentReplay, true);
    assert.equal(cancel2.json.reservationReleased, false);

    // 6. Authorized (uncaptured) payment -> cancel blocked with 409 PAYMENT_STATE_UNCERTAIN, fail reports authorized_uncaptured!
    const chkAuth = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: catalogCheckoutPayload(),
    });
    const oAuth = chkAuth.json.order;
    const gwAuth = chkAuth.json.paymentInit.gatewayOrderId;
    primary.mock.seedPayment({
      id: 'pay_auth_only_s25',
      order_id: gwAuth,
      amount: oAuth.totalAmount,
      status: 'authorized',
      captured: false,
    });
    const authFailResp = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/payments/fail',
      token: tokenA,
      csrf: true,
      body: { orderId: oAuth.id, gatewayOrderId: gwAuth },
    });
    assert.equal(authFailResp.status, 200);
    assert.equal(authFailResp.json.outcome, 'authorized_uncaptured');
    assert.equal(authFailResp.json.reservationReleased, false);
    assert.equal(authFailResp.json.reconciliationRequired, true);

    const authCancelResp = await httpRequest(primary.server, {
      method: 'POST',
      path: `/api/orders/${oAuth.id}/cancel`,
      token: tokenA,
      csrf: true,
      body: { reason: 'try cancel authorized' },
    });
    assert.equal(authCancelResp.status, 409);
    assert.equal(authCancelResp.json.code, 'PAYMENT_STATE_UNCERTAIN');

    // 7. Late captured payment via POST /api/payments/verify -> HTTP 409 RESERVATION_EXPIRED_LATE_PAYMENT + durable reconciliation!
    const chkLate = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: catalogCheckoutPayload(),
    });
    const oLate = chkLate.json.order;
    const gwLate = chkLate.json.paymentInit.gatewayOrderId;
    const pastTime = new Date(Date.now() - 60 * 1000);
    await OrderModel.updateOne({ _id: oLate.id }, { $set: { paymentExpiresAt: pastTime } });
    await ReservationModel.updateOne({ order: oLate.id }, { $set: { expiresAt: pastTime } });
    primary.mock.seedPayment({
      id: 'pay_late_s25',
      order_id: gwLate,
      amount: oLate.totalAmount,
      status: 'captured',
      captured: true,
    });
    const lateVerifyResp = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/payments/verify',
      token: tokenA,
      csrf: true,
      body: {
        orderId: oLate.id,
        gatewayOrderId: gwLate,
        gatewayPaymentId: 'pay_late_s25',
        gatewaySignature: signCheckout(gwLate, 'pay_late_s25'),
      },
    });
    assert.equal(lateVerifyResp.status, 409);
    assert.equal(lateVerifyResp.json.code, 'RESERVATION_EXPIRED_LATE_PAYMENT');
    assert.equal(lateVerifyResp.json.latePaymentFlagged, true);
    const persistedLateOrder = await OrderModel.findById(oLate.id).lean();
    assert.equal(persistedLateOrder.fulfillmentStatus, 'cancelled');
    assert.equal(persistedLateOrder.reconciliationStatus, 'late_payment_refund_required');
  });

  await t.test('C2: Step 24 Audit D — Webhook persistence race self-heals pending_attempt:* without losing genuine payment', async () => {
    const raceSrv = await startServer({
      testHooks: {
        async afterProviderOrderCreatedBeforePersist() {
          throw new Error('Simulated local DB drop right after Razorpay order creation');
        },
      },
    });
    try {
      const chk = await httpRequest(raceSrv.server, {
        method: 'POST',
        path: '/api/orders/checkout',
        token: tokenA,
        csrf: true,
        body: catalogCheckoutPayload(),
      });
      assert.equal(chk.status, 500);
      assert.equal(chk.json.code, 'PAYMENT_PERSISTENCE_RECONCILIATION_REQUIRED');
      const ordId = chk.json.order.id;
      const ordNum = chk.json.order.orderNumber;

      // Find the orphaned gateway order in mock provider by receipt
      const providerOrder = Array.from(raceSrv.mock.orders.values()).find((o) => o.receipt === ordNum);
      assert.ok(providerOrder);
      raceSrv.mock.seedPayment({
        id: 'pay_race_heal_01',
        order_id: providerOrder.id,
        amount: providerOrder.amount,
        status: 'captured',
        captured: true,
      });

      // Webhook arrives while DB still only has pending_attempt:* -> self-heals and finalizes!
      const healBuf = Buffer.from(
        JSON.stringify({
          event: 'payment.captured',
          payload: { payment: { entity: { id: 'pay_race_heal_01', order_id: providerOrder.id } } },
        }),
        'utf8'
      );
      const whResp = await httpRequest(raceSrv.server, {
        method: 'POST',
        path: '/api/webhooks/payments/razorpay',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': signWebhook(healBuf),
          'X-Razorpay-Event-Id': 'evt_race_heal_01',
        },
        rawBuffer: healBuf,
      });
      assert.equal(whResp.status, 200);
      assert.equal(whResp.json.status, 'VERIFIED');
      const healedOrder = await OrderModel.findById(ordId).lean();
      assert.equal(healedOrder.paymentStatus, 'paid');
      assert.equal(healedOrder.fulfillmentStatus, 'order_received');
    } finally {
      await raceSrv.close();
    }
  });

  // =========================================================================
  // SUITE D — Customer Read APIs (Orders List, Detail, Tracking)
  // =========================================================================
  await t.test('D1: Customer orders scope=active|history|all, detail, authenticated tracking & validation', async () => {
    // Customer B has 0 orders -> honest empty list
    const emptyB = await httpRequest(primary.server, {
      method: 'GET',
      path: '/api/orders?scope=all&page=1&limit=10',
      token: tokenB,
    });
    assert.equal(emptyB.status, 200);
    assert.equal(emptyB.json.items.length, 0);
    assert.equal(emptyB.json.pagination.total, 0);

    // Customer A active vs history vs all
    const activeA = await httpRequest(primary.server, {
      method: 'GET',
      path: '/api/orders?scope=active&page=1&limit=10',
      token: tokenA,
    });
    const historyA = await httpRequest(primary.server, {
      method: 'GET',
      path: '/api/orders?scope=history&page=1&limit=10',
      token: tokenA,
    });
    assert.equal(activeA.status, 200);
    assert.equal(historyA.status, 200);
    assert.ok(activeA.json.items.length >= 1);
    assert.ok(historyA.json.items.length >= 1);
    assert.ok(activeA.json.items.every((o) => !['delivered', 'cancelled'].includes(o.fulfillmentStatus)));
    assert.ok(historyA.json.items.every((o) => ['delivered', 'cancelled'].includes(o.fulfillmentStatus)));
    assertNoSecretsInPayload(activeA.json);

    // Detail + authenticated tracking by orderNumber (and admin can also read/track)
    const sampleOrder = activeA.json.items[0];
    const detailResp = await httpRequest(primary.server, {
      method: 'GET',
      path: `/api/orders/${sampleOrder.id}`,
      token: tokenA,
    });
    assert.equal(detailResp.status, 200);
    assert.equal(detailResp.json.order.id, sampleOrder.id);
    assert.ok(detailResp.json.paymentSummary);
    assertNoSecretsInPayload(detailResp.json);

    const trackResp = await httpRequest(primary.server, {
      method: 'GET',
      path: `/api/orders/track/${sampleOrder.orderNumber}`,
      token: tokenA,
    });
    assert.equal(trackResp.status, 200);
    assert.equal(trackResp.json.orderNumber, sampleOrder.orderNumber);
    assert.ok(Array.isArray(trackResp.json.itemsSummary));
    assert.ok(Array.isArray(trackResp.json.statusHistory));

    // Invalid orderNumber & invalid pagination rejected (400)
    assert.equal(
      (await httpRequest(primary.server, { method: 'GET', path: '/api/orders/track/BAD-FORMAT', token: tokenA })).status,
      400
    );
    assert.equal(
      (await httpRequest(primary.server, { method: 'GET', path: '/api/orders?limit=999', token: tokenA })).status,
      400
    );
  });

  // =========================================================================
  // SUITE E — Admin Overview, Orders, Fulfillment State Machine, Payments & Refunds
  // =========================================================================
  await t.test('E1: Admin overview revenue accounting, order filters, detail, strict fulfillment matrix & concurrent transitions', async () => {
    // Create & verify a clean paid order to step through the full fulfillment chain
    const chk = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenB,
      csrf: true,
      body: catalogCheckoutPayload(),
    });
    const ord = chk.json.order;
    const gwId = chk.json.paymentInit.gatewayOrderId;
    primary.mock.seedPayment({
      id: 'pay_admin_flow_01',
      order_id: gwId,
      amount: ord.totalAmount,
      status: 'captured',
      captured: true,
    });
    const ver = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/payments/verify',
      token: tokenB,
      csrf: true,
      body: {
        orderId: ord.id,
        gatewayOrderId: gwId,
        gatewayPaymentId: 'pay_admin_flow_01',
        gatewaySignature: signCheckout(gwId, 'pay_admin_flow_01'),
      },
    });
    assert.equal(ver.status, 200);

    // Trigger 2 secondary duplicate captures on this order to prove overview revenue NEVER inflates
    // AND Audit B: multiple secondary captures cannot be resolved by refunding only one!
    for (const secId of ['pay_admin_sec_1', 'pay_admin_sec_2']) {
      primary.mock.seedPayment({
        id: secId,
        order_id: gwId,
        amount: ord.totalAmount,
        status: 'captured',
        captured: true,
      });
      const buf = Buffer.from(
        JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: secId, order_id: gwId } } } }),
        'utf8'
      );
      const r = await httpRequest(primary.server, {
        method: 'POST',
        path: '/api/webhooks/payments/razorpay',
        headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': signWebhook(buf) },
        rawBuffer: buf,
      });
      assert.equal(r.status, 200);
      assert.equal(r.json.status, 'DUPLICATE_CAPTURE_FLAGGED');
    }

    // Overview check: unresolvedDuplicateCapturePaise tracks 2x secondary captures separately from verifiedRevenuePaise!
    const ov = await httpRequest(primary.server, {
      method: 'GET',
      path: '/api/admin/commerce/overview',
      token: tokenAdmin,
    });
    assert.equal(ov.status, 200);
    assert.equal(ov.json.overview.unresolvedDuplicateCapturePaise, ord.totalAmount * 2);
    assert.ok(ov.json.overview.reconciliationAlertsCount >= 1);

    // Automated primary refund MUST be blocked while secondary captures are unresolved (409)
    const payId = ver.json.payment.id;
    const blockedPrimaryRefund = await httpRequest(primary.server, {
      method: 'POST',
      path: `/api/admin/payments/${payId}/refund`,
      token: tokenAdmin,
      csrf: true,
      body: { reason: 'Attempt refund with unresolved dup captures', idempotencyKey: nextIdem('blk-rf') },
    });
    assert.equal(blockedPrimaryRefund.status, 409);
    assert.equal(blockedPrimaryRefund.json.code, 'DUPLICATE_CAPTURE_RECONCILIATION_REQUIRED');

    // Audit B: Partial external refund on secondary capture #1 must NOT resolve it!
    primary.mock.seedRefund({
      id: 'rfnd_sec_partial',
      payment_id: 'pay_admin_sec_1',
      amount: Math.floor(ord.totalAmount / 2),
      status: 'processed',
    });
    const partBuf = Buffer.from(
      JSON.stringify({ event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_sec_partial', payment_id: 'pay_admin_sec_1' } } } }),
      'utf8'
    );
    const partWh = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/webhooks/payments/razorpay',
      headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': signWebhook(partBuf) },
      rawBuffer: partBuf,
    });
    assert.equal(partWh.status, 200);
    assert.equal(partWh.json.status, 'PARTIAL_REFUND_MANUAL_RECONCILIATION_REQUIRED');

    // Full refund of secondary capture #1 ONLY -> STILL duplicate_payment_refund_required because #2 remains!
    primary.mock.seedRefund({
      id: 'rfnd_sec_full_1',
      payment_id: 'pay_admin_sec_1',
      amount: ord.totalAmount,
      status: 'processed',
    });
    const s1Buf = Buffer.from(
      JSON.stringify({ event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_sec_full_1', payment_id: 'pay_admin_sec_1' } } } }),
      'utf8'
    );
    await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/webhooks/payments/razorpay',
      headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': signWebhook(s1Buf) },
      rawBuffer: s1Buf,
    });
    assert.equal((await PaymentModel.findById(payId).lean()).reconciliationStatus, 'duplicate_payment_refund_required');

    // Full refund of secondary capture #2 -> NOW all secondary captures are resolved!
    primary.mock.seedRefund({
      id: 'rfnd_sec_full_2',
      payment_id: 'pay_admin_sec_2',
      amount: ord.totalAmount,
      status: 'processed',
    });
    const s2Buf = Buffer.from(
      JSON.stringify({ event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_sec_full_2', payment_id: 'pay_admin_sec_2' } } } }),
      'utf8'
    );
    await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/webhooks/payments/razorpay',
      headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': signWebhook(s2Buf) },
      rawBuffer: s2Buf,
    });
    assert.equal((await PaymentModel.findById(payId).lean()).reconciliationStatus, 'resolved');

    // Admin list orders (literal search + filters) & admin order detail
    const adminList = await httpRequest(primary.server, {
      method: 'GET',
      path: `/api/admin/orders?paymentStatus=paid&search=${encodeURIComponent(ord.orderNumber)}`,
      token: tokenAdmin,
    });
    assert.equal(adminList.status, 200);
    assert.equal(adminList.json.items.length, 1);

    const adminDetail = await httpRequest(primary.server, {
      method: 'GET',
      path: `/api/admin/orders/${ord.id}`,
      token: tokenAdmin,
    });
    assert.equal(adminDetail.status, 200);
    assert.ok(adminDetail.json.payments.length >= 1);
    assert.ok(adminDetail.json.stockMovements.length >= 1);
    assertNoSecretsInPayload(adminDetail.json);

    // Fulfillment State Machine: reject skipped jump (order_received -> delivered = 409) & forged fields (400)
    const skipJump = await httpRequest(primary.server, {
      method: 'PATCH',
      path: `/api/admin/orders/${ord.id}/status`,
      token: tokenAdmin,
      csrf: true,
      body: { fulfillmentStatus: 'delivered' },
    });
    assert.equal(skipJump.status, 409);

    const forgedStatus = await httpRequest(primary.server, {
      method: 'PATCH',
      path: `/api/admin/orders/${ord.id}/status`,
      token: tokenAdmin,
      csrf: true,
      body: { fulfillmentStatus: 'in_kitchen', paymentStatus: 'paid' },
    });
    assert.equal(forgedStatus.status, 400);

    // Concurrent identical transition order_received -> in_kitchen: exactly ONE succeeds, ONE gets 409!
    const histBefore = (await OrderModel.findById(ord.id).lean()).statusHistory.length;
    const [st1, st2] = await Promise.all([
      httpRequest(primary.server, {
        method: 'PATCH',
        path: `/api/admin/orders/${ord.id}/status`,
        token: tokenAdmin,
        csrf: true,
        body: { fulfillmentStatus: 'in_kitchen', note: 'Oven firing' },
      }),
      httpRequest(primary.server, {
        method: 'PATCH',
        path: `/api/admin/orders/${ord.id}/status`,
        token: tokenAdmin,
        csrf: true,
        body: { fulfillmentStatus: 'in_kitchen', note: 'Oven firing dup' },
      }),
    ]);
    const stCodes = [st1.status, st2.status].sort();
    assert.deepEqual(stCodes, [200, 409], 'Concurrent identical status update must prevent duplicate history');
    assert.equal((await OrderModel.findById(ord.id).lean()).statusHistory.length, histBefore + 1);

    // Finish valid chain: in_kitchen -> sent_to_delivery -> delivered
    assert.equal(
      (
        await httpRequest(primary.server, {
          method: 'PATCH',
          path: `/api/admin/orders/${ord.id}/status`,
          token: tokenAdmin,
          csrf: true,
          body: { fulfillmentStatus: 'sent_to_delivery' },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await httpRequest(primary.server, {
          method: 'PATCH',
          path: `/api/admin/orders/${ord.id}/status`,
          token: tokenAdmin,
          csrf: true,
          body: { fulfillmentStatus: 'delivered' },
        })
      ).status,
      200
    );

    // Reverse transition rejected (409)
    assert.equal(
      (
        await httpRequest(primary.server, {
          method: 'PATCH',
          path: `/api/admin/orders/${ord.id}/status`,
          token: tokenAdmin,
          csrf: true,
          body: { fulfillmentStatus: 'in_kitchen' },
        })
      ).status,
      409
    );

    // Admin payments list + Audit C concurrent refund claim protection!
    const adminPays = await httpRequest(primary.server, {
      method: 'GET',
      path: '/api/admin/payments?verificationStatus=verified&gateway=razorpay',
      token: tokenAdmin,
    });
    assert.equal(adminPays.status, 200);
    assert.ok(adminPays.json.items.length >= 1);
    assertNoSecretsInPayload(adminPays.json);

    const rfKey = nextIdem('conc-rf');
    const refundCallsBefore = primary.mock.callLog.filter((c) => c.path.includes('/refund')).length;
    const [rf1, rf2, rf3] = await Promise.all([
      httpRequest(primary.server, {
        method: 'POST',
        path: `/api/admin/payments/${payId}/refund`,
        token: tokenAdmin,
        csrf: true,
        body: { reason: 'Customer satisfaction full refund', idempotencyKey: rfKey },
      }),
      httpRequest(primary.server, {
        method: 'POST',
        path: `/api/admin/payments/${payId}/refund`,
        token: tokenAdmin,
        csrf: true,
        body: { reason: 'Customer satisfaction full refund', idempotencyKey: rfKey },
      }),
      httpRequest(primary.server, {
        method: 'POST',
        path: `/api/admin/payments/${payId}/refund`,
        token: tokenAdmin,
        csrf: true,
        body: { reason: 'Different key conflict', idempotencyKey: nextIdem('other-rf') },
      }),
    ]);
    const refundCallsAfter = primary.mock.callLog.filter((c) => c.path.includes('/refund')).length;
    assert.equal(
      refundCallsAfter - refundCallsBefore,
      1,
      'Concurrent refund requests MUST trigger AT MOST ONE provider refund'
    );
    // Under true concurrency, either the rfKey pair (rf1+rf2 -> 200, rf3 -> 409) OR the alternate key
    // (rf3 -> 200, rf1+rf2 -> 409) may win the atomic claim; both enforce single-refund mutual exclusion.
    const rfKeyGroupWon = rf1.status === 200 && rf2.status === 200 && rf3.status === 409;
    const altKeyWon = rf3.status === 200 && rf1.status === 409 && rf2.status === 409;
    assert.ok(
      rfKeyGroupWon || altKeyWon,
      `Expected deterministic single-winner concurrency outcome; got statuses rf1=${rf1.status}, rf2=${rf2.status}, rf3=${rf3.status}`
    );
    const savedRefundPay = await PaymentModel.findById(payId).lean();
    assert.ok(savedRefundPay.refundId, 'Winning concurrent refund must persist a single provider refundId');
    for (const r of [rf1, rf2, rf3]) {
      if (r.status === 200 && r.json.payment && r.json.payment.refundId) {
        assert.equal(r.json.payment.refundId, savedRefundPay.refundId);
      }
    }
    // Pending refund must NOT show order as refunded yet
    assert.equal((await OrderModel.findById(ord.id).lean()).paymentStatus, 'paid');
    assert.equal((await OrderModel.findById(ord.id).lean()).fulfillmentStatus, 'delivered');
  });

  // =========================================================================
  // SUITE F — Admin Reservations & Manual Sweep
  // =========================================================================
  await t.test('F1: Admin reservations list, expiredOnly filter, batchSize cap, manual sweep & concurrent sweep safety', async () => {
    // Create an expired tracked unpaid order + expired untracked unpaid order
    const expTracked = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: catalogCheckoutPayload(),
    });
    const expUntracked = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: {
        items: [{ itemType: 'catalog', productId: String(untrackedItem._id), sizeId: null, quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: nextIdem('exp-untr'),
      },
    });
    const past = new Date(Date.now() - 5 * 60 * 1000);
    await OrderModel.updateMany(
      { _id: { $in: [expTracked.json.order.id, expUntracked.json.order.id] } },
      { $set: { paymentExpiresAt: past } }
    );
    await ReservationModel.updateOne({ order: expTracked.json.order.id }, { $set: { expiresAt: past } });

    // GET /api/admin/reservations?expiredOnly=true
    const resList = await httpRequest(primary.server, {
      method: 'GET',
      path: '/api/admin/reservations?expiredOnly=true&page=1&limit=20',
      token: tokenAdmin,
    });
    assert.equal(resList.status, 200);
    assert.ok(resList.json.summary.expiredActiveCount >= 1);
    assert.ok(resList.json.items.some((r) => r.orderId === expTracked.json.order.id));

    // batchSize > 50 rejected (400)
    const badBatch = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/admin/reservations/sweep-expired',
      token: tokenAdmin,
      csrf: true,
      body: { batchSize: 51 },
    });
    assert.equal(badBatch.status, 400);

    // Concurrent manual sweep -> releases stock exactly once!
    const [sw1, sw2] = await Promise.all([
      httpRequest(primary.server, {
        method: 'POST',
        path: '/api/admin/reservations/sweep-expired',
        token: tokenAdmin,
        csrf: true,
        body: { batchSize: 50 },
      }),
      httpRequest(primary.server, {
        method: 'POST',
        path: '/api/admin/reservations/sweep-expired',
        token: tokenAdmin,
        csrf: true,
        body: { batchSize: 50 },
      }),
    ]);
    assert.equal(sw1.status, 200);
    assert.equal(sw2.status, 200);
    const totalReleasedTracked = await StockMovementModel.countDocuments({
      order: expTracked.json.order.id,
      movementType: 'release',
    });
    assert.equal(totalReleasedTracked, trackedPizza.recipe.length, 'Concurrent sweep must release stock exactly once');
    assert.equal((await OrderModel.findById(expUntracked.json.order.id).lean()).fulfillmentStatus, 'cancelled');
  });

  // =========================================================================
  // SUITE G — Security, NoSQL, Rate Limits, Oversized Provider Response & Regressions
  // =========================================================================
  await t.test('G1: NoSQL injection, rate limits, oversized provider response guard & existing API preservation', async () => {
    // NoSQL operator rejected (400)
    const nosqlResp = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: { $where: '1==1', items: [] },
    });
    assert.equal(nosqlResp.status, 400);
    assert.equal(nosqlResp.json.code, 'UNSAFE_PAYLOAD');

    // Audit E: Oversized provider response (> 256 KB) rejected cleanly
    primary.mock.queueBehavior(async ({ mockResponse }) =>
      mockResponse(200, 'X'.repeat(300000), { 'content-length': '300000' })
    );
    const oversizeProv = await httpRequest(primary.server, {
      method: 'POST',
      path: '/api/orders/checkout',
      token: tokenA,
      csrf: true,
      body: catalogCheckoutPayload(),
    });
    assert.equal(oversizeProv.status, 502);
    assert.equal(oversizeProv.json.code, 'PROVIDER_RESPONSE_TOO_LARGE');

    // Existing health, catalog, and auth/me APIs remain unaffected
    assert.equal((await httpRequest(primary.server, { method: 'GET', path: '/api/health' })).status, 200);
    assert.equal((await httpRequest(primary.server, { method: 'GET', path: '/api/pizzas' })).status, 200);
    assert.equal(
      (await httpRequest(primary.server, { method: 'GET', path: '/api/auth/me', token: tokenA })).status,
      200
    );

    // Rate limit enforcement (429 RATE_LIMITED) on tight-limit server
    const tightSrv = await startServer({
      rateLimitConfig: { orderReadMax: 2, checkoutWriteMax: 2, paymentVerifyMax: 2 },
    });
    try {
      assert.equal((await httpRequest(tightSrv.server, { method: 'GET', path: '/api/orders', token: tokenA })).status, 200);
      assert.equal((await httpRequest(tightSrv.server, { method: 'GET', path: '/api/orders', token: tokenA })).status, 200);
      const r429 = await httpRequest(tightSrv.server, { method: 'GET', path: '/api/orders', token: tokenA });
      assert.equal(r429.status, 429);
      assert.equal(r429.json.code, 'RATE_LIMITED');
    } finally {
      await tightSrv.close();
    }
  });

  // =========================================================================
  // SUITE H — Step 24 Audit Edge Cases (Overflow, Refund Persist Fail, Live Atlas Guard)
  // =========================================================================
  await t.test('H1: Secondary capture overflow durability, post-provider refund persistence failure & live Atlas mutation guard', async () => {
    const { createCommerceGuards } = require('../middleware/commerceGuards');

    // 1. Live Atlas target guard blocks mutations fail-closed even if commerceWritesEnabled=true
    const atlasGuard = createCommerceGuards({
      commerceConfig: { commerceWritesEnabled: true, manualSweepEnabled: true },
      paymentConfig: enabledPaymentConfig,
      OrderModel: { db: { host: 'pizzarushcluster.9hsb7kf.mongodb.net' } },
    });
    let blockedErr = null;
    atlasGuard.requireCommerceWritesEnabled({}, {}, (err) => {
      blockedErr = err;
    });
    assert.ok(blockedErr);
    assert.equal(blockedErr.statusCode, 503);
    assert.equal(blockedErr.code, 'LIVE_ATLAS_COMMERCE_LOCKED');

    // 2. Post-provider refund persistence failure retains durable pending claim (zero duplicate provider refunds!)
    const rfFailSrv = await startServer({
      testHooks: {
        async afterProviderRefundCreatedBeforePersist() {
          throw new Error('Simulated DB drop right after Razorpay refund creation');
        },
      },
    });
    try {
      const chk = await httpRequest(rfFailSrv.server, {
        method: 'POST',
        path: '/api/orders/checkout',
        token: tokenA,
        csrf: true,
        body: catalogCheckoutPayload(),
      });
      const o = chk.json.order;
      const gw = chk.json.paymentInit.gatewayOrderId;
      rfFailSrv.mock.seedPayment({
        id: 'pay_rf_persist_01',
        order_id: gw,
        amount: o.totalAmount,
        status: 'captured',
        captured: true,
      });
      const ver = await httpRequest(rfFailSrv.server, {
        method: 'POST',
        path: '/api/payments/verify',
        token: tokenA,
        csrf: true,
        body: {
          orderId: o.id,
          gatewayOrderId: gw,
          gatewayPaymentId: 'pay_rf_persist_01',
          gatewaySignature: signCheckout(gw, 'pay_rf_persist_01'),
        },
      });
      const payId = ver.json.payment.id;

      // Test overflow beyond 10 secondary captures (11th capture increments secondaryCaptureOverflowCount)
      for (let i = 1; i <= 11; i += 1) {
        const secId = `pay_ovf_${i}`;
        rfFailSrv.mock.seedPayment({
          id: secId,
          order_id: gw,
          amount: o.totalAmount,
          status: 'captured',
          captured: true,
        });
        const buf = Buffer.from(
          JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: secId, order_id: gw } } } }),
          'utf8'
        );
        const r = await httpRequest(rfFailSrv.server, {
          method: 'POST',
          path: '/api/webhooks/payments/razorpay',
          headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': signWebhook(buf) },
          rawBuffer: buf,
        });
        assert.equal(r.status, 200);
      }
      const ovfPay = await PaymentModel.findById(payId).lean();
      assert.equal(ovfPay.secondaryCapturedPaymentIds.length, 10);
      assert.equal(ovfPay.secondaryCaptureOverflowCount, 1, '11th capture must increment overflow count, never silently drop');

      // Now test post-provider refund DB drop on a clean captured order
      const chk2 = await httpRequest(rfFailSrv.server, {
        method: 'POST',
        path: '/api/orders/checkout',
        token: tokenA,
        csrf: true,
        body: catalogCheckoutPayload(),
      });
      const o2 = chk2.json.order;
      const gw2 = chk2.json.paymentInit.gatewayOrderId;
      rfFailSrv.mock.seedPayment({
        id: 'pay_rf_drop_02',
        order_id: gw2,
        amount: o2.totalAmount,
        status: 'captured',
        captured: true,
      });
      const ver2 = await httpRequest(rfFailSrv.server, {
        method: 'POST',
        path: '/api/payments/verify',
        token: tokenA,
        csrf: true,
        body: {
          orderId: o2.id,
          gatewayOrderId: gw2,
          gatewayPaymentId: 'pay_rf_drop_02',
          gatewaySignature: signCheckout(gw2, 'pay_rf_drop_02'),
        },
      });
      const payId2 = ver2.json.payment.id;

      const rfCallsBefore = rfFailSrv.mock.callLog.filter((c) => c.path.includes('/refund')).length;
      const rfDrop = await httpRequest(rfFailSrv.server, {
        method: 'POST',
        path: `/api/admin/payments/${payId2}/refund`,
        token: tokenAdmin,
        csrf: true,
        body: { reason: 'Drop test', idempotencyKey: nextIdem('rf-drop') },
      });
      assert.equal(rfDrop.status, 500);
      assert.equal(rfDrop.json.code, 'REFUND_PERSISTENCE_RECONCILIATION_REQUIRED');

      // Retrying with a new key MUST be blocked with 409 REFUND_IN_PROGRESS and ZERO second provider call!
      const rfRetryBlocked = await httpRequest(rfFailSrv.server, {
        method: 'POST',
        path: `/api/admin/payments/${payId2}/refund`,
        token: tokenAdmin,
        csrf: true,
        body: { reason: 'Retry after drop', idempotencyKey: nextIdem('rf-drop-2') },
      });
      assert.equal(rfRetryBlocked.status, 409);
      assert.equal(rfRetryBlocked.json.code, 'REFUND_IN_PROGRESS');
      assert.equal(
        rfFailSrv.mock.callLog.filter((c) => c.path.includes('/refund')).length,
        rfCallsBefore + 1,
        'Durable refund claim must prevent duplicate provider refund after DB persistence failure'
      );
    } finally {
      await rfFailSrv.close();
    }
  });
});
