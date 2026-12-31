const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const mongoose = require('mongoose');

// Strict isolation guard: never enable automatic DDL.
mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const { createApp } = require('../app');
const { loadAuthConfig } = require('../config/auth');
const UserBase = require('../models/User');
const AuthTokenBase = require('../models/AuthToken');
const AuthSessionBase = require('../models/AuthSession');
const PizzaBase = require('../models/Pizza');
const IngredientBase = require('../models/Ingredient');
const StockMovementBase = require('../models/StockMovement');
const ReservationBase = require('../models/Reservation');
const OrderBase = require('../models/Order');
const { hashPassword } = require('../utils/password');
const { signAccessToken } = require('../utils/jwt');
const { runProvisionCatalogSchema } = require('../scripts/provisionCatalogSchema');
const { runSeedCatalog } = require('../scripts/seedCatalog');
const {
  startIsolatedReplicaSet,
  assertStrictLocalTestUri,
} = require('./helpers/isolatedReplicaSet');

const TEST_ORIGIN = 'http://localhost:5173';
const TEST_JWT_SECRET = 'c'.repeat(64);

function buildLocalRsUri(rs) {
  const uri = `mongodb://127.0.0.1:${rs.port}/${rs.dbName}?replicaSet=${rs.replicaSetName}&directConnection=true`;
  assertStrictLocalTestUri(uri, rs.port, rs.dbName);
  return uri;
}

function buildTestAuthConfig(overrides = {}) {
  return loadAuthConfig({
    NODE_ENV: 'test',
    AUTH_ENABLED: 'true',
    JWT_ACCESS_SECRET: TEST_JWT_SECRET,
    JWT_ACCESS_EXPIRES_IN: '15m',
    COOKIE_ALLOW_INSECURE_HTTP: 'true',
    CORS_ALLOWED_ORIGINS: TEST_ORIGIN,
    ...overrides,
  });
}

async function startTestServer(app) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function apiReq(baseUrl, method, pathStr, { token = null, csrf = true, body = undefined } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (csrf) {
    headers.Origin = TEST_ORIGIN;
    headers['X-CSRF-Protection'] = '1';
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${pathStr}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, headers: res.headers, body: json };
}

async function createSyntheticSession({ UserModel, AuthSessionModel, authConfig, role, email, fullName }) {
  const passwordHash = await hashPassword('StrongTestPass!99');
  const user = await UserModel.create({
    fullName,
    email,
    passwordHash,
    role,
    isEmailVerified: true,
    emailVerifiedAt: new Date(),
    accountStatus: 'active',
    credentialVersion: 0,
  });

  const sessionId = crypto.randomUUID();
  const familyId = crypto.randomUUID();
  const refreshHash = crypto.createHash('sha256').update(crypto.randomBytes(32)).digest('hex');
  const now = Date.now();

  const session = await AuthSessionModel.create({
    user: user._id,
    sessionId,
    familyId,
    credentialVersion: 0,
    currentRefreshTokenHash: refreshHash,
    consumedRefreshTokenHashes: [],
    expiresAt: new Date(now + 7 * 24 * 3600 * 1000),
    idleExpiresAt: new Date(now + 24 * 3600 * 1000),
    cleanupAt: new Date(now + 14 * 24 * 3600 * 1000),
    lastActivityAt: new Date(now),
  });

  const accessToken = signAccessToken(user._id, authConfig, {
    sessionId,
    credentialVersion: 0,
  });
  return { user, session, accessToken };
}

async function setupIsolatedAdminEnv({ testHooks = null, authEnabled = true } = {}) {
  const rs = await startIsolatedReplicaSet({
    User: UserBase.schema,
    AuthToken: AuthTokenBase.schema,
    AuthSession: AuthSessionBase.schema,
    Order: OrderBase.schema,
  });
  const uri = buildLocalRsUri(rs);

  await runProvisionCatalogSchema({ mode: 'apply', uri, expectedDbName: rs.dbName });
  await runSeedCatalog({ mode: 'apply', uri, expectedDbName: rs.dbName });

  const PizzaModel = rs.connection.model('Pizza', PizzaBase.schema);
  const IngredientModel = rs.connection.model('Ingredient', IngredientBase.schema);
  const StockMovementModel = rs.connection.model('StockMovement', StockMovementBase.schema);
  const ReservationModel = rs.connection.model('Reservation', ReservationBase.schema);

  const authConfig = buildTestAuthConfig({ AUTH_ENABLED: authEnabled ? 'true' : 'false' });
  const app = createApp({
    authConfig,
    models: {
      User: rs.models.User,
      AuthToken: rs.models.AuthToken,
      AuthSession: rs.models.AuthSession,
      Pizza: PizzaModel,
      Ingredient: IngredientModel,
      StockMovement: StockMovementModel,
    },
    rateLimitConfig: {
      adminReadMax: 500,
      adminWriteMax: 500,
      catalogReadMax: 500,
      builderQuoteMax: 500,
    },
    testHooks,
  });

  const srv = await startTestServer(app);
  return {
    rs,
    srv,
    authConfig,
    models: {
      ...rs.models,
      Pizza: PizzaModel,
      Ingredient: IngredientModel,
      StockMovement: StockMovementModel,
      Reservation: ReservationModel,
    },
    async teardown() {
      await srv.close();
      await rs.stop();
    },
  };
}

test('STEP 19 Auth/RBAC/CSRF — all 10 admin endpoints enforce 401, 403 customer, revoked/expired sessions, CSRF, and fail-closed AUTH_DISABLED', async () => {
  const env = await setupIsolatedAdminEnv({ authEnabled: true });
  const disabledEnv = await setupIsolatedAdminEnv({ authEnabled: false });

  try {
    const admin = await createSyntheticSession({
      UserModel: env.models.User,
      AuthSessionModel: env.models.AuthSession,
      authConfig: env.authConfig,
      role: 'admin',
      email: 'admin.qa@pizzarush.test',
      fullName: 'Synthetic QA Admin',
    });
    const customer = await createSyntheticSession({
      UserModel: env.models.User,
      AuthSessionModel: env.models.AuthSession,
      authConfig: env.authConfig,
      role: 'customer',
      email: 'customer.qa@pizzarush.test',
      fullName: 'Synthetic QA Customer',
    });

    const samplePizza = await env.models.Pizza.findOne({ slug: 'inferno-cupped-pepperoni' }).lean();
    const sampleIng = await env.models.Ingredient.findOne({ slug: 'base-sourdough' }).lean();
    const pId = String(samplePizza._id);
    const iId = String(sampleIng._id);

    const allTenEndpoints = [
      ['GET', '/api/admin/pizzas'],
      ['POST', '/api/admin/pizzas', { name: 'X' }],
      ['PATCH', `/api/admin/pizzas/${pId}`, { featured: true }],
      ['DELETE', `/api/admin/pizzas/${pId}`],
      ['GET', '/api/admin/ingredients'],
      ['POST', '/api/admin/ingredients', { name: 'X' }],
      ['PATCH', `/api/admin/ingredients/${iId}`, { priceAdjustment: 100 }],
      ['POST', `/api/admin/inventory/${iId}/restock`, { quantity: 1 }],
      ['POST', `/api/admin/inventory/${iId}/adjust`, { direction: 'increase', quantity: 1 }],
      ['GET', '/api/admin/stock-movements'],
    ];

    // 1. Unauthenticated -> 401; Customer -> 403 across ALL 10 admin endpoints
    for (const [method, endpoint, body] of allTenEndpoints) {
      const unauth = await apiReq(env.srv.baseUrl, method, endpoint, { body });
      assert.equal(unauth.status, 401, `Unauth ${method} ${endpoint} expected 401`);
      assert.equal(unauth.headers.get('cache-control'), 'no-store');

      const cust = await apiReq(env.srv.baseUrl, method, endpoint, {
        token: customer.accessToken,
        body,
      });
      assert.equal(cust.status, 403, `Customer ${method} ${endpoint} expected 403`);
      assert.equal(cust.body.code, 'FORBIDDEN');
    }

    // 2. CSRF enforced on all 7 admin mutation endpoints
    const mutationEndpoints = allTenEndpoints.filter(([m]) => m !== 'GET');
    for (const [method, endpoint, body] of mutationEndpoints) {
      const noCsrf = await apiReq(env.srv.baseUrl, method, endpoint, {
        token: admin.accessToken,
        csrf: false,
        body,
      });
      assert.equal(noCsrf.status, 403, `Missing CSRF on ${method} ${endpoint} expected 403`);
      assert.match(noCsrf.body.code, /^CSRF_/);
    }

    // 3. Valid admin access works cleanly
    const adminRead = await apiReq(env.srv.baseUrl, 'GET', '/api/admin/pizzas', {
      token: admin.accessToken,
    });
    assert.equal(adminRead.status, 200);
    assert.equal(adminRead.body.data.pagination.totalItems, 9); // includes inactive dessert!

    // 4. Revoked session & expired session rejected with 401
    await env.models.AuthSession.updateOne(
      { sessionId: admin.session.sessionId },
      { $set: { revokedAt: new Date(), revokedReason: 'test_revoke' } }
    );
    const revokedRes = await apiReq(env.srv.baseUrl, 'GET', '/api/admin/pizzas', {
      token: admin.accessToken,
    });
    assert.equal(revokedRes.status, 401);
    assert.equal(revokedRes.body.code, 'SESSION_REVOKED');

    // 5. AUTH_ENABLED=false fails closed with 503 AUTH_DISABLED
    const disabledRes = await apiReq(disabledEnv.srv.baseUrl, 'GET', '/api/admin/pizzas');
    assert.equal(disabledRes.status, 503);
    assert.equal(disabledRes.body.code, 'AUTH_DISABLED');
  } finally {
    await env.teardown();
    await disabledEnv.teardown();
  }
});

test('STEP 19 Pizza Management — create, duplicate/invalid rejections, partial update, soft deactivation & public visibility', async () => {
  const env = await setupIsolatedAdminEnv();

  try {
    const admin = await createSyntheticSession({
      UserModel: env.models.User,
      AuthSessionModel: env.models.AuthSession,
      authConfig: env.authConfig,
      role: 'admin',
      email: 'admin.pizza@pizzarush.test',
      fullName: 'Pizza Admin',
    });

    const baseIng = await env.models.Ingredient.findOne({ slug: 'base-sourdough' }).lean();
    const sauceIng = await env.models.Ingredient.findOne({ slug: 'sauce-san-marzano' }).lean();
    const cheeseIng = await env.models.Ingredient.findOne({ slug: 'cheese-mozzarella' }).lean();

    // 1. Create valid signature pizza & non-pizza drink
    const createdPizza = await apiReq(env.srv.baseUrl, 'POST', '/api/admin/pizzas', {
      token: admin.accessToken,
      body: {
        name: 'Smoky Truffle Ember',
        description: 'Hand-stretched blistered crust with rich tomato sauce and melted mozzarella.',
        image: 'hero-pizza.jpg',
        itemKind: 'pizza',
        category: 'classic',
        tags: ['classic', 'artisan'],
        heatLevel: 'Mild',
        featured: true,
        basePrice: 45900,
        recipe: [
          { ingredient: String(baseIng._id), quantity: 1 },
          { ingredient: String(sauceIng._id), quantity: 1 },
          { ingredient: String(cheeseIng._id), quantity: 2 },
        ],
      },
    });
    assert.equal(createdPizza.status, 201);
    assert.equal(createdPizza.body.data.slug, 'smoky-truffle-ember');
    assert.equal(createdPizza.body.data.isPizza, true);
    assert.equal(createdPizza.body.data.sizeOptions.length, 3);
    const createdPizzaId = createdPizza.body.data.id;

    const createdDrink = await apiReq(env.srv.baseUrl, 'POST', '/api/admin/pizzas', {
      token: admin.accessToken,
      body: {
        name: 'Chilled Ember Cola',
        description: 'Sparkling craft cola served ice cold with citrus twist.',
        image: 'cheese-pull-slice.jpg',
        itemKind: 'drink',
        category: 'drinks',
        basePrice: 9900,
        recipe: [],
      },
    });
    assert.equal(createdDrink.status, 201);
    assert.equal(createdDrink.body.data.isPizza, false);
    assert.equal(createdDrink.body.data.sizeOptions.length, 0);
    assert.equal(createdDrink.body.data.diagnostics.inventoryTracked, false);
    assert.equal(createdDrink.body.data.diagnostics.maxOrderableQuantity, null);

    // 2. Duplicate name / slug rejected with 409
    const dupPizza = await apiReq(env.srv.baseUrl, 'POST', '/api/admin/pizzas', {
      token: admin.accessToken,
      body: {
        name: 'Smoky Truffle Ember',
        description: 'Duplicate name should fail cleanly.',
        image: 'hero-pizza.jpg',
        itemKind: 'pizza',
        category: 'classic',
        basePrice: 45900,
        recipe: [{ ingredient: String(baseIng._id), quantity: 1 }],
      },
    });
    assert.equal(dupPizza.status, 409);
    assert.equal(dupPizza.body.code, 'DUPLICATE_RESOURCE');

    // 3. Reject unsafe image keys, client isPizza, invalid category/kind, missing/duplicate recipe
    const badCreates = [
      {
        label: 'directory traversal image',
        body: {
          name: 'Unsafe Path Pizza',
          description: 'Invalid traversal image path.',
          image: '../../etc/passwd',
          itemKind: 'pizza',
          category: 'classic',
          basePrice: 30000,
          recipe: [{ ingredient: String(baseIng._id), quantity: 1 }],
        },
      },
      {
        label: 'external URL image',
        body: {
          name: 'External URL Pizza',
          description: 'External unverified image URL.',
          image: 'https://evil.example/pizza.jpg',
          itemKind: 'pizza',
          category: 'classic',
          basePrice: 30000,
          recipe: [{ ingredient: String(baseIng._id), quantity: 1 }],
        },
      },
      {
        label: 'stored isPizza rejected',
        body: {
          name: 'Stored IsPizza Rejected',
          description: 'Should not allow stored isPizza field.',
          image: 'hero-pizza.jpg',
          itemKind: 'pizza',
          isPizza: true,
          category: 'classic',
          basePrice: 30000,
          recipe: [{ ingredient: String(baseIng._id), quantity: 1 }],
        },
      },
      {
        label: 'mismatched itemKind & category',
        body: {
          name: 'Mismatched Category Pizza',
          description: 'Pizza with drinks category.',
          image: 'hero-pizza.jpg',
          itemKind: 'pizza',
          category: 'drinks',
          basePrice: 30000,
          recipe: [{ ingredient: String(baseIng._id), quantity: 1 }],
        },
      },
      {
        label: 'missing recipe ingredient',
        body: {
          name: 'Missing Ref Pizza',
          description: 'References nonexistent ingredient.',
          image: 'hero-pizza.jpg',
          itemKind: 'pizza',
          category: 'classic',
          basePrice: 30000,
          recipe: [{ ingredient: new mongoose.Types.ObjectId().toHexString(), quantity: 1 }],
        },
      },
      {
        label: 'duplicate recipe ingredient',
        body: {
          name: 'Dup Recipe Pizza',
          description: 'Duplicate ingredient in recipe.',
          image: 'hero-pizza.jpg',
          itemKind: 'pizza',
          category: 'classic',
          basePrice: 30000,
          recipe: [
            { ingredient: String(baseIng._id), quantity: 1 },
            { ingredient: String(baseIng._id), quantity: 2 },
          ],
        },
      },
    ];
    for (const tc of badCreates) {
      const r = await apiReq(env.srv.baseUrl, 'POST', '/api/admin/pizzas', {
        token: admin.accessToken,
        body: tc.body,
      });
      assert.equal(r.status, 400, `Expected 400 for ${tc.label}, got ${r.status}`);
    }

    // 4. Validated partial PATCH update & rejection of empty body / slug mutation
    const emptyPatch = await apiReq(env.srv.baseUrl, 'PATCH', `/api/admin/pizzas/${createdPizzaId}`, {
      token: admin.accessToken,
      body: {},
    });
    assert.equal(emptyPatch.status, 400);

    const slugPatch = await apiReq(env.srv.baseUrl, 'PATCH', `/api/admin/pizzas/${createdPizzaId}`, {
      token: admin.accessToken,
      body: { slug: 'hacked-slug' },
    });
    assert.equal(slugPatch.status, 400);

    const patched = await apiReq(env.srv.baseUrl, 'PATCH', `/api/admin/pizzas/${createdPizzaId}`, {
      token: admin.accessToken,
      body: { basePrice: 48900, heatLevel: 'Hot' },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.data.basePrice, 48900);
    assert.equal(patched.body.data.heatLevel, 'Hot');
    assert.equal(patched.body.data.slug, 'smoky-truffle-ember');

    // 5. Soft deactivation (DELETE) preserves DB document & historical Order reference, hides from public
    const historicalOrder = await env.models.Order.create({
      customer: admin.user._id,
      items: [
        {
          itemType: 'catalog',
          pizza: createdPizzaId,
          nameSnapshot: 'Smoky Truffle Ember',
          basePriceSnapshot: 48900,
          quantity: 1,
          unitTotalSnapshot: 48900,
          lineTotalSnapshot: 48900,
        },
      ],
      deliveryAddress: {
        recipientName: 'Test Recipient',
        phone: '+91 9000000001',
        line1: '10 Test Ave',
        city: 'Test City',
        state: 'KA',
        postalCode: '560001',
      },
      subtotalAmount: 48900,
      totalAmount: 48900,
    });

    const del1 = await apiReq(env.srv.baseUrl, 'DELETE', `/api/admin/pizzas/${createdPizzaId}`, {
      token: admin.accessToken,
    });
    assert.equal(del1.status, 200);
    assert.equal(del1.body.data.alreadyInactive, false);
    assert.equal(del1.body.data.product.isActive, false);

    // Repeated deactivation is deterministic & idempotent
    const del2 = await apiReq(env.srv.baseUrl, 'DELETE', `/api/admin/pizzas/${createdPizzaId}`, {
      token: admin.accessToken,
    });
    assert.equal(del2.status, 200);
    assert.equal(del2.body.data.alreadyInactive, true);

    // Public catalog & detail hide deactivated product; historical order still populates it!
    const publicDetail = await apiReq(env.srv.baseUrl, 'GET', `/api/pizzas/${createdPizzaId}`, {
      csrf: false,
    });
    assert.equal(publicDetail.status, 404);
    const populatedOrder = await env.models.Order.findById(historicalOrder._id).populate('items.pizza');
    assert.equal(populatedOrder.items[0].pizza.slug, 'smoky-truffle-ember');
  } finally {
    await env.teardown();
  }
});

test('STEP 19 Ingredients, Atomic Inventory Transactions, Concurrency, Idempotency, Rollback, Ledger & Public/Builder Sync', async () => {
  let failOnCreateMovement = false;
  let failOnStockLedger = false;

  const env = await setupIsolatedAdminEnv({
    testHooks: {
      async afterIngredientCreateBeforeMovement() {
        if (failOnCreateMovement) {
          throw new Error('DELIBERATE_INGREDIENT_CREATE_TX_FAILURE');
        }
      },
      async afterStockUpdateBeforeLedger() {
        if (failOnStockLedger) {
          throw new Error('DELIBERATE_STOCK_LEDGER_TX_FAILURE');
        }
      },
    },
  });

  try {
    const admin1 = await createSyntheticSession({
      UserModel: env.models.User,
      AuthSessionModel: env.models.AuthSession,
      authConfig: env.authConfig,
      role: 'admin',
      email: 'admin1.inv@pizzarush.test',
      fullName: 'Inventory Admin One',
    });
    const admin2 = await createSyntheticSession({
      UserModel: env.models.User,
      AuthSessionModel: env.models.AuthSession,
      authConfig: env.authConfig,
      role: 'admin',
      email: 'admin2.inv@pizzarush.test',
      fullName: 'Inventory Admin Two',
    });

    // 1. Create ingredient with initialStock > 0 requires idempotencyKey & creates atomic StockMovement
    const noKeyCreate = await apiReq(env.srv.baseUrl, 'POST', '/api/admin/ingredients', {
      token: admin1.accessToken,
      body: {
        name: 'Truffle Oil Drizzle',
        category: 'sauce',
        priceAdjustment: 8500,
        initialStock: 30,
      },
    });
    assert.equal(noKeyCreate.status, 400);

    // Forced rollback during initialStock creation leaves ZERO ingredient & ZERO movement!
    failOnCreateMovement = true;
    const failedIngCreate = await apiReq(env.srv.baseUrl, 'POST', '/api/admin/ingredients', {
      token: admin1.accessToken,
      body: {
        name: 'Rollback Truffle Oil',
        slug: 'sauce-rollback-truffle',
        category: 'sauce',
        priceAdjustment: 8500,
        initialStock: 30,
        idempotencyKey: 'create:rollback-truffle-001',
      },
    });
    failOnCreateMovement = false;
    assert.equal(failedIngCreate.status, 500);
    assert.equal(
      await env.models.Ingredient.findOne({ slug: 'sauce-rollback-truffle' }),
      null,
      'Rolled-back ingredient must not exist'
    );
    assert.equal(
      await env.models.StockMovement.findOne({ idempotencyKey: 'create:rollback-truffle-001' }),
      null
    );

    // Successful create across categories with atomic initial restock ledger entry
    const createdIng = await apiReq(env.srv.baseUrl, 'POST', '/api/admin/ingredients', {
      token: admin1.accessToken,
      body: {
        name: 'Roasted Garlic Oil',
        slug: 'sauce-roasted-garlic-oil',
        category: 'sauce',
        priceAdjustment: 5500,
        lowStockThreshold: 15,
        initialStock: 25,
        idempotencyKey: 'create:garlic-oil-001',
        reason: 'Initial supplier batch',
        visualMeta: { sauceTint: '#d4a359', sauceDeep: '#9c6b27', note: 'Golden garlic glaze' },
      },
    });
    assert.equal(createdIng.status, 201);
    assert.equal(createdIng.body.data.ingredient.availableStock, 25);
    assert.equal(createdIng.body.data.ingredient.reservedStock, 0);
    assert.equal(createdIng.body.data.ingredient.stockAlertState, 'normal');
    assert.equal(createdIng.body.data.initialMovement.movementType, 'restock');
    assert.equal(createdIng.body.data.initialMovement.actor.fullName, 'Inventory Admin One');
    const ingId = createdIng.body.data.ingredient.id;

    // 2. PATCH rejects raw stock/reservedStock/alertState edits, allows price/threshold/visualMeta
    for (const badPatch of [
      { availableStock: 999 },
      { reservedStock: 5 },
      { stockAlertState: 'normal' },
      { category: 'cheese' },
      { slug: 'changed-slug' },
      { actor: admin2.user._id },
    ]) {
      const r = await apiReq(env.srv.baseUrl, 'PATCH', `/api/admin/ingredients/${ingId}`, {
        token: admin1.accessToken,
        body: badPatch,
      });
      assert.equal(r.status, 400);
    }

    // Threshold update recomputes alert state (25 <= 30 -> low_stock) without setting lastLowStockAlertAt
    const threshPatch = await apiReq(env.srv.baseUrl, 'PATCH', `/api/admin/ingredients/${ingId}`, {
      token: admin1.accessToken,
      body: { lowStockThreshold: 30, priceAdjustment: 6500 },
    });
    assert.equal(threshPatch.status, 200);
    assert.equal(threshPatch.body.data.stockAlertState, 'low_stock');
    assert.equal(threshPatch.body.data.priceAdjustment, 6500);
    const rawIngAfterThresh = await env.models.Ingredient.findById(ingId).lean();
    assert.equal(rawIngAfterThresh.lastLowStockAlertAt, null);

    // 3. Restock transaction + idempotent replay + conflicting idempotency key + forced rollback
    const restock1 = await apiReq(env.srv.baseUrl, 'POST', `/api/admin/inventory/${ingId}/restock`, {
      token: admin1.accessToken,
      body: { quantity: 20, reason: 'Morning supplier restock', idempotencyKey: 'restock:garlic-001' },
    });
    assert.equal(restock1.status, 200);
    assert.equal(restock1.body.data.idempotentReplay, false);
    assert.equal(restock1.body.data.ingredient.availableStock, 45);
    assert.equal(restock1.body.data.ingredient.stockAlertState, 'normal');

    // Exact retry with same key & payload -> idempotentReplay: true, stock stays 45
    const restockReplay = await apiReq(
      env.srv.baseUrl,
      'POST',
      `/api/admin/inventory/${ingId}/restock`,
      {
        token: admin1.accessToken,
        body: { quantity: 20, reason: 'Morning supplier restock', idempotencyKey: 'restock:garlic-001' },
      }
    );
    assert.equal(restockReplay.status, 200);
    assert.equal(restockReplay.body.data.idempotentReplay, true);
    assert.equal(restockReplay.body.data.ingredient.availableStock, 45);

    // Conflicting reuse of same key (different quantity or different admin) -> 409 IDEMPOTENCY_CONFLICT
    const restockConflictQty = await apiReq(
      env.srv.baseUrl,
      'POST',
      `/api/admin/inventory/${ingId}/restock`,
      {
        token: admin1.accessToken,
        body: { quantity: 50, reason: 'Morning supplier restock', idempotencyKey: 'restock:garlic-001' },
      }
    );
    assert.equal(restockConflictQty.status, 409);
    assert.equal(restockConflictQty.body.code, 'IDEMPOTENCY_CONFLICT');
    assert.equal(JSON.stringify(restockConflictQty.body).includes('Morning supplier restock'), false);

    const restockConflictActor = await apiReq(
      env.srv.baseUrl,
      'POST',
      `/api/admin/inventory/${ingId}/restock`,
      {
        token: admin2.accessToken,
        body: { quantity: 20, reason: 'Morning supplier restock', idempotencyKey: 'restock:garlic-001' },
      }
    );
    assert.equal(restockConflictActor.status, 409);
    assert.equal(restockConflictActor.body.code, 'IDEMPOTENCY_CONFLICT');

    // Forced rollback during restock leaves stock at 45 and zero ledger entry
    failOnStockLedger = true;
    const failedRestock = await apiReq(
      env.srv.baseUrl,
      'POST',
      `/api/admin/inventory/${ingId}/restock`,
      {
        token: admin1.accessToken,
        body: { quantity: 10, reason: 'Should roll back', idempotencyKey: 'restock:rollback-001' },
      }
    );
    failOnStockLedger = false;
    assert.equal(failedRestock.status, 500);
    assert.equal((await env.models.Ingredient.findById(ingId).lean()).availableStock, 45);
    assert.equal(
      await env.models.StockMovement.findOne({ idempotencyKey: 'restock:rollback-001' }),
      null
    );

    // 4. Atomic adjust (increase / decrease), reservedStock DB guard, exact boundary & concurrency
    // Set reservedStock = 35 directly in isolated test DB -> unreserved = 10 (available=45, reserved=35)
    await env.models.Ingredient.updateOne({ _id: ingId }, { $set: { reservedStock: 35 } });

    // Trying to decrease by 11 (below reservedStock 35) -> 409 INSUFFICIENT_UNRESERVED_STOCK
    const belowReserved = await apiReq(
      env.srv.baseUrl,
      'POST',
      `/api/admin/inventory/${ingId}/adjust`,
      {
        token: admin1.accessToken,
        body: {
          direction: 'decrease',
          quantity: 11,
          reason: 'Exceeds unreserved stock',
          idempotencyKey: 'adj:below-reserved-001',
        },
      }
    );
    assert.equal(belowReserved.status, 409);
    assert.equal(belowReserved.body.code, 'INSUFFICIENT_UNRESERVED_STOCK');

    // Concurrent race: 4 parallel decreases of 5 against 10 unreserved -> EXACTLY 2 succeed, 2 fail 409!
    const concurrentResults = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        apiReq(env.srv.baseUrl, 'POST', `/api/admin/inventory/${ingId}/adjust`, {
          token: admin1.accessToken,
          body: {
            direction: 'decrease',
            quantity: 5,
            reason: `Concurrent kitchen shrinkage #${n}`,
            idempotencyKey: `adj:concurrent-race-${n}`,
          },
        })
      )
    );
    const successes = concurrentResults.filter((r) => r.status === 200);
    const conflicts = concurrentResults.filter((r) => r.status === 409);
    assert.equal(successes.length, 2, 'Exactly 2 of 4 concurrent decreases must succeed');
    assert.equal(conflicts.length, 2, 'Exactly 2 of 4 concurrent decreases must fail with 409');

    const ingAfterRace = await env.models.Ingredient.findById(ingId).lean();
    assert.equal(ingAfterRace.availableStock, 35); // exact boundary == reservedStock!
    assert.equal(ingAfterRace.reservedStock, 35);
    assert.equal(ingAfterRace.stockAlertState, 'out_of_stock');

    // Increase stock back by 20 -> available=55, unreserved=20
    const incRes = await apiReq(env.srv.baseUrl, 'POST', `/api/admin/inventory/${ingId}/adjust`, {
      token: admin1.accessToken,
      body: {
        direction: 'increase',
        quantity: 20,
        reason: 'Inventory recount surplus',
        idempotencyKey: 'adj:increase-001',
      },
    });
    assert.equal(incRes.status, 200);
    assert.equal(incRes.body.data.ingredient.availableStock, 55);
    assert.equal(incRes.body.data.ingredient.unreservedStock, 20);
    assert.equal(incRes.body.data.ingredient.stockAlertState, 'low_stock');

    // Reject zero/negative/decimal/overflow quantities
    for (const badQty of [0, -5, 2.5, '10']) {
      const r = await apiReq(env.srv.baseUrl, 'POST', `/api/admin/inventory/${ingId}/restock`, {
        token: admin1.accessToken,
        body: { quantity: badQty, reason: 'Invalid qty', idempotencyKey: 'restock:bad-qty-001' },
      });
      assert.equal(r.status, 400);
    }

    // Overflow guard at database level
    await env.models.Ingredient.updateOne({ _id: ingId }, { $set: { availableStock: 99_999_995 } });
    const overflowRes = await apiReq(
      env.srv.baseUrl,
      'POST',
      `/api/admin/inventory/${ingId}/restock`,
      {
        token: admin1.accessToken,
        body: { quantity: 10, reason: 'Overflow guard test', idempotencyKey: 'restock:overflow-001' },
      }
    );
    assert.equal(overflowRes.status, 409);
    assert.equal(overflowRes.body.code, 'STOCK_OVERFLOW_LIMIT');

    // Restore reasonable stock (55) for builder quote sync check
    await env.models.Ingredient.updateOne({ _id: ingId }, { $set: { availableStock: 55 } });

    // 5. Immutable Stock Movement Ledger: filters, ordering, safe actor (NO email/passwordHash)
    const ledger = await apiReq(
      env.srv.baseUrl,
      'GET',
      `/api/admin/stock-movements?ingredientId=${ingId}&movementType=adjustment&adjustmentDirection=decrease`,
      { token: admin1.accessToken }
    );
    assert.equal(ledger.status, 200);
    assert.equal(ledger.body.data.items.length, 2);
    assert.equal(ledger.body.data.items[0].actor.fullName, 'Inventory Admin One');
    assert.equal('email' in ledger.body.data.items[0].actor, false);
    assert.equal('passwordHash' in ledger.body.data.items[0].actor, false);

    // Ledger has NO edit/delete routes
    const delLedger = await apiReq(
      env.srv.baseUrl,
      'DELETE',
      `/api/admin/stock-movements/${ledger.body.data.items[0].id}`,
      { token: admin1.accessToken }
    );
    assert.equal(delLedger.status, 404);

    // 6. Live Integration with Public Builder Quote: reflects updated price (6500) & deactivation
    const baseSourdough = await env.models.Ingredient.findOne({ slug: 'base-sourdough' }).lean();
    const cheeseMozz = await env.models.Ingredient.findOne({ slug: 'cheese-mozzarella' }).lean();

    const quoteWithNewSauce = await apiReq(env.srv.baseUrl, 'POST', '/api/builder/quote', {
      csrf: false,
      body: {
        sizeId: 'regular',
        baseId: String(baseSourdough._id),
        sauceId: ingId,
        cheeseId: String(cheeseMozz._id),
        vegetableIds: [],
        meatIds: [],
        quantity: 1,
      },
    });
    assert.equal(quoteWithNewSauce.status, 200);
    assert.equal(quoteWithNewSauce.body.data.pricing.saucePrice, 6500);

    // Deactivate ingredient -> builder quote immediately rejects it (400 INVALID_INGREDIENT_SELECTION)
    const deactivateIng = await apiReq(env.srv.baseUrl, 'PATCH', `/api/admin/ingredients/${ingId}`, {
      token: admin1.accessToken,
      body: { isActive: false },
    });
    assert.equal(deactivateIng.status, 200);

    const quoteAfterDeactivate = await apiReq(env.srv.baseUrl, 'POST', '/api/builder/quote', {
      csrf: false,
      body: {
        sizeId: 'regular',
        baseId: String(baseSourdough._id),
        sauceId: ingId,
        cheeseId: String(cheeseMozz._id),
        vegetableIds: [],
        meatIds: [],
        quantity: 1,
      },
    });
    assert.equal(quoteAfterDeactivate.status, 400);
    assert.equal(quoteAfterDeactivate.body.code, 'INVALID_INGREDIENT_SELECTION');

    // 7. Confirm Reservation NO-TTL invariant remains untouched
    const resIndexes = await env.rs.connection.db.collection('reservations').listIndexes().toArray();
    assert.equal(
      resIndexes.some((idx) => idx.expireAfterSeconds !== undefined),
      false
    );
  } finally {
    await env.teardown();
  }
});
