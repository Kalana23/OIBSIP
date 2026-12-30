const test = require('node:test');
const assert = require('node:assert/strict');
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
const PaymentBase = require('../models/Payment');
const { runProvisionCatalogSchema } = require('../scripts/provisionCatalogSchema');
const { runSeedCatalog } = require('../scripts/seedCatalog');
const {
  startIsolatedReplicaSet,
  assertStrictLocalTestUri,
} = require('./helpers/isolatedReplicaSet');

function buildLocalRsUri(rs) {
  const uri = `mongodb://127.0.0.1:${rs.port}/${rs.dbName}?replicaSet=${rs.replicaSetName}&directConnection=true`;
  assertStrictLocalTestUri(uri, rs.port, rs.dbName);
  return uri;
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

async function postJson(baseUrl, pathStr, payload) {
  const rawBody = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const res = await fetch(`${baseUrl}${pathStr}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: rawBody,
  });
  const body = await res.json();
  return { status: res.status, headers: res.headers, body };
}

async function getJson(baseUrl, pathStr) {
  const res = await fetch(`${baseUrl}${pathStr}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  const body = await res.json();
  return { status: res.status, headers: res.headers, body };
}

function assertNoPrivateFields(obj, label) {
  const forbidden = new Set([
    'availableStock',
    'reservedStock',
    'lowStockThreshold',
    'lastLowStockAlertAt',
    '__v',
    'idempotencyKey',
    'passwordHash',
  ]);
  function walk(val, pathStr) {
    if (val === null || typeof val !== 'object') return;
    if (Array.isArray(val)) {
      val.forEach((v, idx) => walk(v, `${pathStr}[${idx}]`));
      return;
    }
    for (const k of Object.keys(val)) {
      assert.equal(forbidden.has(k), false, `${label} leaked forbidden field ${pathStr}.${k}`);
      walk(val[k], `${pathStr}.${k}`);
    }
  }
  walk(obj, label);
}

test('STEP 18 — Successful quotes (sizes, toppings, max toppings, multi-qty), pricing accuracy & read-only invariant', async () => {
  const rs = await startIsolatedReplicaSet({});
  const uri = buildLocalRsUri(rs);
  let srv = null;

  try {
    await runProvisionCatalogSchema({ mode: 'apply', uri, expectedDbName: rs.dbName });
    await runSeedCatalog({ mode: 'apply', uri, expectedDbName: rs.dbName });

    const IngredientModel = rs.connection.model('Ingredient', IngredientBase.schema);
    const PizzaModel = rs.connection.model('Pizza', PizzaBase.schema);
    const StockMovementModel = rs.connection.model('StockMovement', StockMovementBase.schema);
    const ReservationModel = rs.connection.model('Reservation', ReservationBase.schema);
    const OrderModel = rs.connection.model('Order', OrderBase.schema);
    const PaymentModel = rs.connection.model('Payment', PaymentBase.schema);
    const UserModel = rs.connection.model('User', UserBase.schema);
    const AuthTokenModel = rs.connection.model('AuthToken', AuthTokenBase.schema);
    const AuthSessionModel = rs.connection.model('AuthSession', AuthSessionBase.schema);

    // Add one extra in-stock meat so we can verify maximum allowed 4 active meats + 6 vegetables
    const extraMeat = await IngredientModel.create({
      slug: 'meat-charred-bacon',
      name: 'Charred Turkey Bacon',
      category: 'meat',
      priceAdjustment: 11500,
      availableStock: 60,
      reservedStock: 0,
      lowStockThreshold: 15,
      stockAlertState: 'normal',
      isActive: true,
    });

    const app = createApp({
      authConfig: loadAuthConfig({
        NODE_ENV: 'test',
        AUTH_ENABLED: 'true',
        JWT_ACCESS_SECRET: 'b'.repeat(64),
        COOKIE_ALLOW_INSECURE_HTTP: 'true',
      }),
      models: {
        User: UserModel,
        AuthToken: AuthTokenModel,
        AuthSession: AuthSessionModel,
        Pizza: PizzaModel,
        Ingredient: IngredientModel,
      },
      rateLimitConfig: { builderQuoteMax: 500, catalogReadMax: 500 },
    });
    srv = await startTestServer(app);

    const bySlug = new Map(
      (await IngredientModel.find({}).lean()).map((d) => [d.slug, d])
    );
    const idOf = (slug) => String(bySlug.get(slug)._id);

    // Verify GET /api/catalog/meta exposes quoteLimits additively
    const meta = await getJson(srv.baseUrl, '/api/catalog/meta');
    assert.equal(meta.status, 200);
    assert.deepEqual(meta.body.data.quoteLimits, { minQuantity: 1, maxQuantity: 20 });

    const snapshotDbState = async () => {
      const ings = await IngredientModel.find({}).lean();
      return {
        totalAvailableStock: ings.reduce((s, i) => s + i.availableStock, 0),
        totalReservedStock: ings.reduce((s, i) => s + i.reservedStock, 0),
        stockMovements: await StockMovementModel.countDocuments({}),
        reservations: await ReservationModel.countDocuments({}),
        orders: await OrderModel.countDocuments({}),
        payments: await PaymentModel.countDocuments({}),
      };
    };

    const beforeState = await snapshotDbState();

    // 1. Regular pizza without optional toppings
    // base-sourdough (19900) + sauce-san-marzano (3900) + cheese-mozzarella (6900) + regular (0) = 30700
    const regNoToppings = await postJson(srv.baseUrl, '/api/builder/quote', {
      sizeId: 'regular',
      baseId: idOf('base-sourdough'),
      sauceId: idOf('sauce-san-marzano'),
      cheeseId: idOf('cheese-mozzarella'),
      vegetableIds: [],
      meatIds: [],
      quantity: 1,
    });
    assert.equal(regNoToppings.status, 200);
    assert.equal(regNoToppings.headers.get('cache-control'), 'no-store');
    assertNoPrivateFields(regNoToppings.body, 'regular quote');
    assert.equal(regNoToppings.body.data.quoteStatus, 'ESTIMATE_NON_BINDING');
    assert.equal(regNoToppings.body.data.binding, false);
    assert.equal(regNoToppings.body.data.inventoryReserved, false);
    assert.equal(regNoToppings.body.data.pricing.sizeDelta, 0);
    assert.equal(regNoToppings.body.data.pricing.toppingsPrice, 0);
    assert.equal(regNoToppings.body.data.pricing.unitTotal, 30700);
    assert.equal(regNoToppings.body.data.pricing.lineTotal, 30700);
    assert.equal(regNoToppings.body.data.availability.requiredUnitsPerIngredient, 1);

    // 2. Medium vegetarian custom pizza with multiple quantity (qty=3)
    // medium (14000) + thin-crust (17900) + pesto (6900) + mozz (6900) + basil (2900) + mushrooms (4900) = 53500
    // lineTotal = 53500 * 3 = 160500
    const medVeg = await postJson(srv.baseUrl, '/api/builder/quote', {
      sizeId: 'medium',
      baseId: idOf('base-thin-crust'),
      sauceId: idOf('sauce-basil-pesto'),
      cheeseId: idOf('cheese-mozzarella'),
      vegetableIds: [idOf('veg-basil'), idOf('veg-mushrooms')],
      meatIds: [],
      quantity: 3,
    });
    assert.equal(medVeg.status, 200);
    assert.equal(medVeg.body.data.pricing.sizeDelta, 14000);
    assert.equal(medVeg.body.data.pricing.vegetableSubtotal, 7800);
    assert.equal(medVeg.body.data.pricing.meatSubtotal, 0);
    assert.equal(medVeg.body.data.pricing.toppingsPrice, 7800);
    assert.equal(medVeg.body.data.pricing.unitTotal, 53500);
    assert.equal(medVeg.body.data.pricing.lineTotal, 160500);
    assert.equal(medVeg.body.data.availability.requiredUnitsPerIngredient, 2); // ceil(1 * 1.5) = 2
    assert.equal(medVeg.body.data.availability.totalUnitsPerIngredientForQuote, 6);

    // 3. Large meat custom pizza (qty=2)
    // large (26000) + pan-gold (21900) + bbq (4900) + cheddar (8900) + pepperoni (9900) + chicken (8900) = 80500
    // lineTotal = 80500 * 2 = 161000
    const largeMeat = await postJson(srv.baseUrl, '/api/builder/quote', {
      sizeId: 'large',
      baseId: idOf('base-pan-gold'),
      sauceId: idOf('sauce-smoky-bbq'),
      cheeseId: idOf('cheese-aged-cheddar'),
      vegetableIds: [],
      meatIds: [idOf('meat-pepperoni'), idOf('meat-grilled-chicken')],
      quantity: 2,
    });
    assert.equal(largeMeat.status, 200);
    assert.equal(largeMeat.body.data.pricing.sizeDelta, 26000);
    assert.equal(largeMeat.body.data.pricing.meatSubtotal, 18800);
    assert.equal(largeMeat.body.data.pricing.unitTotal, 80500);
    assert.equal(largeMeat.body.data.pricing.lineTotal, 161000);
    assert.equal(largeMeat.body.data.availability.requiredUnitsPerIngredient, 2); // ceil(1 * 2) = 2

    // 4. Maximum allowed toppings (6 vegetables + 4 meats)
    const maxVegSlugs = [
      'veg-basil',
      'veg-cherry-tomato',
      'veg-bell-peppers',
      'veg-mushrooms',
      'veg-olives',
      'veg-jalapeno',
    ];
    const maxMeatIds = [
      idOf('meat-pepperoni'),
      idOf('meat-grilled-chicken'),
      idOf('meat-peri-chicken'),
      String(extraMeat._id),
    ];
    const maxToppingsQuote = await postJson(srv.baseUrl, '/api/builder/quote', {
      sizeId: 'regular',
      baseId: idOf('base-sourdough'),
      sauceId: idOf('sauce-san-marzano'),
      cheeseId: idOf('cheese-mozzarella'),
      vegetableIds: maxVegSlugs.map(idOf),
      meatIds: maxMeatIds,
      quantity: 1,
    });
    assert.equal(maxToppingsQuote.status, 200);
    assert.equal(maxToppingsQuote.body.data.items.vegetables.length, 6);
    assert.equal(maxToppingsQuote.body.data.items.meats.length, 4);
    assert.equal(Number.isInteger(maxToppingsQuote.body.data.pricing.unitTotal), true);
    assert.equal(
      maxToppingsQuote.body.data.pricing.unitTotal,
      maxToppingsQuote.body.data.pricing.sizeDelta +
        maxToppingsQuote.body.data.pricing.basePrice +
        maxToppingsQuote.body.data.pricing.saucePrice +
        maxToppingsQuote.body.data.pricing.cheesePrice +
        maxToppingsQuote.body.data.pricing.toppingsPrice
    );

    // 5. Read-only invariant: zero DB mutations across all quote calls
    const afterState = await snapshotDbState();
    assert.deepEqual(afterState, beforeState);

    // 6. Existing protected auth endpoint remains untouched
    const authMe = await getJson(srv.baseUrl, '/api/auth/me');
    assert.equal(authMe.status, 401);
    assert.equal(authMe.body.code, 'TOKEN_MISSING');
  } finally {
    if (srv) await srv.close();
    await rs.stop();
  }
});

test('STEP 18 — Invalid selections, tampering, NoSQL/prototype pollution, rate limits & DB error sanitization', async () => {
  const rs = await startIsolatedReplicaSet({});
  const uri = buildLocalRsUri(rs);
  let srv = null;
  let limitedSrv = null;
  let errSrv = null;

  try {
    await runProvisionCatalogSchema({ mode: 'apply', uri, expectedDbName: rs.dbName });
    await runSeedCatalog({ mode: 'apply', uri, expectedDbName: rs.dbName });

    const IngredientModel = rs.connection.model('Ingredient', IngredientBase.schema);
    const PizzaModel = rs.connection.model('Pizza', PizzaBase.schema);
    const UserModel = rs.connection.model('User', UserBase.schema);
    const AuthTokenModel = rs.connection.model('AuthToken', AuthTokenBase.schema);
    const AuthSessionModel = rs.connection.model('AuthSession', AuthSessionBase.schema);

    const inactiveVeg = await IngredientModel.create({
      slug: 'veg-inactive-spinach',
      name: 'Inactive Baby Spinach',
      category: 'vegetable',
      priceAdjustment: 3000,
      availableStock: 50,
      reservedStock: 0,
      lowStockThreshold: 10,
      stockAlertState: 'normal',
      isActive: false,
    });

    const bySlug = new Map((await IngredientModel.find({}).lean()).map((d) => [d.slug, d]));
    const idOf = (slug) => String(bySlug.get(slug)._id);
    const validBase = () => ({
      sizeId: 'regular',
      baseId: idOf('base-sourdough'),
      sauceId: idOf('sauce-san-marzano'),
      cheeseId: idOf('cheese-mozzarella'),
      vegetableIds: [],
      meatIds: [],
      quantity: 1,
    });

    const app = createApp({
      authConfig: loadAuthConfig({ AUTH_ENABLED: 'false' }),
      models: {
        User: UserModel,
        AuthToken: AuthTokenModel,
        AuthSession: AuthSessionModel,
        Pizza: PizzaModel,
        Ingredient: IngredientModel,
      },
      rateLimitConfig: { builderQuoteMax: 500 },
    });
    srv = await startTestServer(app);

    // 1. Validation rejections (HTTP 400 VALIDATION_ERROR)
    const validationBadPayloads = [
      { label: 'missing required fields', body: { sizeId: 'regular' } },
      { label: 'invalid ObjectId', body: { ...validBase(), baseId: 'not-valid-oid' } },
      { label: 'invalid sizeId', body: { ...validBase(), sizeId: 'xlarge' } },
      { label: 'negative quantity', body: { ...validBase(), quantity: -1 } },
      { label: 'zero quantity', body: { ...validBase(), quantity: 0 } },
      { label: 'decimal quantity', body: { ...validBase(), quantity: 1.5 } },
      { label: 'string quantity (no coercion)', body: { ...validBase(), quantity: '2' } },
      { label: 'excessive quantity (>20)', body: { ...validBase(), quantity: 21 } },
      { label: 'invalid array type', body: { ...validBase(), vegetableIds: 'veg-basil' } },
      {
        label: 'duplicate vegetable IDs',
        body: { ...validBase(), vegetableIds: [idOf('veg-basil'), idOf('veg-basil')] },
      },
      {
        label: 'case-variant duplicate ObjectIds',
        body: {
          ...validBase(),
          vegetableIds: [idOf('veg-basil').toLowerCase(), idOf('veg-basil').toUpperCase()],
        },
      },
      {
        label: 'cross-category duplicate ObjectId',
        body: { ...validBase(), vegetableIds: [idOf('cheese-mozzarella')] },
      },
      {
        label: 'excessive vegetables (7 > 6)',
        body: {
          ...validBase(),
          vegetableIds: [
            idOf('veg-basil'),
            idOf('veg-cherry-tomato'),
            idOf('veg-bell-peppers'),
            idOf('veg-mushrooms'),
            idOf('veg-olives'),
            idOf('veg-jalapeno'),
            idOf('veg-red-onion'),
          ],
        },
      },
      {
        label: 'excessive meats (5 > 4)',
        body: {
          ...validBase(),
          meatIds: [
            new mongoose.Types.ObjectId().toHexString(),
            new mongoose.Types.ObjectId().toHexString(),
            new mongoose.Types.ObjectId().toHexString(),
            new mongoose.Types.ObjectId().toHexString(),
            new mongoose.Types.ObjectId().toHexString(),
          ],
        },
      },
      // Price tampering & unexpected properties
      { label: 'forged unitTotal', body: { ...validBase(), unitTotal: 100 } },
      { label: 'forged lineTotal', body: { ...validBase(), lineTotal: 100 } },
      { label: 'forged ingredientPrices', body: { ...validBase(), basePrice: 0 } },
      { label: 'forged priceDelta', body: { ...validBase(), priceDelta: 0 } },
      { label: 'forged recipeMultiplier', body: { ...validBase(), recipeMultiplier: 1 } },
      { label: 'unexpected extra field', body: { ...validBase(), discountCode: 'FREE100' } },
    ];

    for (const tc of validationBadPayloads) {
      const r = await postJson(srv.baseUrl, '/api/builder/quote', tc.body);
      assert.equal(r.status, 400, `Expected 400 for ${tc.label}, got ${r.status}`);
      assert.equal(r.body.code, 'VALIDATION_ERROR', `Expected VALIDATION_ERROR for ${tc.label}`);
    }

    // 2. DB-level invalid selections (HTTP 400 INVALID_INGREDIENT_SELECTION)
    const nonexistent = await postJson(srv.baseUrl, '/api/builder/quote', {
      ...validBase(),
      baseId: new mongoose.Types.ObjectId().toHexString(),
    });
    assert.equal(nonexistent.status, 400);
    assert.equal(nonexistent.body.code, 'INVALID_INGREDIENT_SELECTION');

    const wrongCategory = await postJson(srv.baseUrl, '/api/builder/quote', {
      ...validBase(),
      baseId: idOf('sauce-arrabbiata'), // sauce passed as base
    });
    assert.equal(wrongCategory.status, 400);
    assert.equal(wrongCategory.body.code, 'INVALID_INGREDIENT_SELECTION');

    const inactiveSel = await postJson(srv.baseUrl, '/api/builder/quote', {
      ...validBase(),
      vegetableIds: [String(inactiveVeg._id)],
    });
    assert.equal(inactiveSel.status, 400);
    assert.equal(inactiveSel.body.code, 'INVALID_INGREDIENT_SELECTION');

    // 3. NoSQL injection & prototype pollution payloads (HTTP 400 UNSAFE_PAYLOAD)
    const nosql = await postJson(srv.baseUrl, '/api/builder/quote', {
      ...validBase(),
      baseId: { $ne: null },
    });
    assert.equal(nosql.status, 400);
    assert.equal(nosql.body.code, 'UNSAFE_PAYLOAD');

    const protoRaw = `{"__proto__":{"polluted":true},"sizeId":"regular","baseId":"${idOf('base-sourdough')}","sauceId":"${idOf('sauce-san-marzano')}","cheeseId":"${idOf('cheese-mozzarella')}","vegetableIds":[],"meatIds":[],"quantity":1}`;
    const protoRes = await postJson(srv.baseUrl, '/api/builder/quote', protoRaw);
    assert.equal(protoRes.status, 400);
    assert.equal(protoRes.body.code, 'UNSAFE_PAYLOAD');
    assert.equal(({}).polluted, undefined);

    // 4. Dedicated builderQuoteLimiter enforcement (HTTP 429 RATE_LIMITED)
    const limitedApp = createApp({
      authConfig: loadAuthConfig({ AUTH_ENABLED: 'false' }),
      models: {
        User: UserModel,
        AuthToken: AuthTokenModel,
        AuthSession: AuthSessionModel,
        Pizza: PizzaModel,
        Ingredient: IngredientModel,
      },
      rateLimitConfig: { builderQuoteWindowMs: 60000, builderQuoteMax: 2 },
    });
    limitedSrv = await startTestServer(limitedApp);
    assert.equal((await postJson(limitedSrv.baseUrl, '/api/builder/quote', validBase())).status, 200);
    assert.equal((await postJson(limitedSrv.baseUrl, '/api/builder/quote', validBase())).status, 200);
    const rateLimited = await postJson(limitedSrv.baseUrl, '/api/builder/quote', validBase());
    assert.equal(rateLimited.status, 429);
    assert.equal(rateLimited.body.code, 'RATE_LIMITED');

    // 5. Sanitized DB error (HTTP 500 INTERNAL_SERVER_ERROR, zero credential leak, zero mock fallback)
    const failingIngredientModel = {
      find() {
        throw new Error(
          'Simulated builder DB outage on mongodb+srv://user:HiddenBuilderSecret@cluster.mongodb.net/pizza_rush'
        );
      },
    };
    const errApp = createApp({
      authConfig: loadAuthConfig({ AUTH_ENABLED: 'false' }),
      models: {
        User: UserModel,
        AuthToken: AuthTokenModel,
        AuthSession: AuthSessionModel,
        Pizza: PizzaModel,
        Ingredient: failingIngredientModel,
      },
      rateLimitConfig: { builderQuoteMax: 100 },
    });
    errSrv = await startTestServer(errApp);
    const dbErr = await postJson(errSrv.baseUrl, '/api/builder/quote', validBase());
    assert.equal(dbErr.status, 500);
    assert.equal(dbErr.body.code, 'INTERNAL_SERVER_ERROR');
    assert.equal(JSON.stringify(dbErr.body).includes('HiddenBuilderSecret'), false);
    assert.equal(JSON.stringify(dbErr.body).includes('mongodb+srv'), false);
  } finally {
    if (srv) await srv.close();
    if (limitedSrv) await limitedSrv.close();
    if (errSrv) await errSrv.close();
    await rs.stop();
  }
});

test('STEP 18 — Inventory engine: zero-stock, reserved bottleneck, rounding, boundaries & live consecutive changes', async () => {
  const rs = await startIsolatedReplicaSet({});
  const uri = buildLocalRsUri(rs);
  let srv = null;

  try {
    await runProvisionCatalogSchema({ mode: 'apply', uri, expectedDbName: rs.dbName });
    await runSeedCatalog({ mode: 'apply', uri, expectedDbName: rs.dbName });

    const IngredientModel = rs.connection.model('Ingredient', IngredientBase.schema);
    const PizzaModel = rs.connection.model('Pizza', PizzaBase.schema);
    const StockMovementModel = rs.connection.model('StockMovement', StockMovementBase.schema);
    const UserModel = rs.connection.model('User', UserBase.schema);
    const AuthTokenModel = rs.connection.model('AuthToken', AuthTokenBase.schema);
    const AuthSessionModel = rs.connection.model('AuthSession', AuthSessionBase.schema);

    const app = createApp({
      authConfig: loadAuthConfig({ AUTH_ENABLED: 'false' }),
      models: {
        User: UserModel,
        AuthToken: AuthTokenModel,
        AuthSession: AuthSessionModel,
        Pizza: PizzaModel,
        Ingredient: IngredientModel,
      },
      rateLimitConfig: { builderQuoteMax: 500 },
    });
    srv = await startTestServer(app);

    const bySlug = new Map((await IngredientModel.find({}).lean()).map((d) => [d.slug, d]));
    const idOf = (slug) => String(bySlug.get(slug)._id);

    // 1. Active zero-stock ingredient (meat-smoked-sausage) -> HTTP 409 OUT_OF_STOCK with exact ID
    const zeroStockRes = await postJson(srv.baseUrl, '/api/builder/quote', {
      sizeId: 'regular',
      baseId: idOf('base-sourdough'),
      sauceId: idOf('sauce-san-marzano'),
      cheeseId: idOf('cheese-mozzarella'),
      vegetableIds: [],
      meatIds: [idOf('meat-smoked-sausage')],
      quantity: 1,
    });
    assert.equal(zeroStockRes.status, 409);
    assert.equal(zeroStockRes.body.code, 'OUT_OF_STOCK');
    assert.deepEqual(zeroStockRes.body.errors.unavailableIngredientIds, [idOf('meat-smoked-sausage')]);
    assert.equal(zeroStockRes.body.errors.maxOrderableQuantity, 0);
    assertNoPrivateFields(zeroStockRes.body, '409 OUT_OF_STOCK zero-stock');

    // 2. Active ingredient with stock > 0 but 0 unreserved stock (reservedStock == availableStock)
    await IngredientModel.updateOne(
      { slug: 'veg-olives' },
      { $set: { availableStock: 10, reservedStock: 10, stockAlertState: 'out_of_stock' } }
    );
    const fullyReservedRes = await postJson(srv.baseUrl, '/api/builder/quote', {
      sizeId: 'regular',
      baseId: idOf('base-sourdough'),
      sauceId: idOf('sauce-san-marzano'),
      cheeseId: idOf('cheese-mozzarella'),
      vegetableIds: [idOf('veg-olives')],
      meatIds: [],
      quantity: 1,
    });
    assert.equal(fullyReservedRes.status, 409);
    assert.equal(fullyReservedRes.body.code, 'OUT_OF_STOCK');
    assert.deepEqual(fullyReservedRes.body.errors.unavailableIngredientIds, [idOf('veg-olives')]);

    // 3. Reserved bottleneck & conservative Medium (1.5x -> ceil=2) vs Regular (1x -> 1) rounding
    // Set veg-jalapeno available=10, reserved=9 -> unreserved=1
    await IngredientModel.updateOne(
      { slug: 'veg-jalapeno' },
      { $set: { availableStock: 10, reservedStock: 9, stockAlertState: 'low_stock' } }
    );
    const jalapenoBaseReq = {
      baseId: idOf('base-sourdough'),
      sauceId: idOf('sauce-san-marzano'),
      cheeseId: idOf('cheese-mozzarella'),
      vegetableIds: [idOf('veg-jalapeno')],
      meatIds: [],
      quantity: 1,
    };

    // Regular (1x -> needs 1): exact boundary PASS (200)
    const regBoundary = await postJson(srv.baseUrl, '/api/builder/quote', {
      ...jalapenoBaseReq,
      sizeId: 'regular',
    });
    assert.equal(regBoundary.status, 200);
    assert.equal(regBoundary.body.data.availability.maxOrderableQuantity, 1);

    // Medium (1.5x -> ceil(1.5)=2): needs 2, only 1 unreserved -> 409 OUT_OF_STOCK
    const medRoundingBlock = await postJson(srv.baseUrl, '/api/builder/quote', {
      ...jalapenoBaseReq,
      sizeId: 'medium',
    });
    assert.equal(medRoundingBlock.status, 409);
    assert.equal(medRoundingBlock.body.code, 'OUT_OF_STOCK');
    assert.deepEqual(medRoundingBlock.body.errors.unavailableIngredientIds, [idOf('veg-jalapeno')]);

    // Large (2x -> needs 2): also 409 OUT_OF_STOCK
    const largeBlock = await postJson(srv.baseUrl, '/api/builder/quote', {
      ...jalapenoBaseReq,
      sizeId: 'large',
    });
    assert.equal(largeBlock.status, 409);
    assert.equal(largeBlock.body.code, 'OUT_OF_STOCK');

    // 4. Multi-pizza boundary & consecutive live stock change test
    // Set veg-jalapeno available=10, reserved=6 -> unreserved=4
    // Large (2x -> 2 per pizza): qty=2 needs 4 (exact boundary -> 200), qty=3 needs 6 -> 409
    await IngredientModel.updateOne(
      { slug: 'veg-jalapeno' },
      { $set: { availableStock: 10, reservedStock: 6, stockAlertState: 'low_stock' } }
    );
    const largeQty2 = await postJson(srv.baseUrl, '/api/builder/quote', {
      ...jalapenoBaseReq,
      sizeId: 'large',
      quantity: 2,
    });
    assert.equal(largeQty2.status, 200);
    assert.equal(largeQty2.body.data.availability.maxOrderableQuantity, 2);
    assert.equal(largeQty2.body.data.availability.totalUnitsPerIngredientForQuote, 4);

    const largeQty3 = await postJson(srv.baseUrl, '/api/builder/quote', {
      ...jalapenoBaseReq,
      sizeId: 'large',
      quantity: 3,
    });
    assert.equal(largeQty3.status, 409);
    assert.equal(largeQty3.body.code, 'OUT_OF_STOCK');
    assert.equal(largeQty3.body.errors.maxOrderableQuantity, 2);
    assert.equal(largeQty3.body.errors.requestedQuantity, 3);

    // Consecutive request after live stock drops by 1 (unreserved 4 -> 3): same qty=2 now returns 409!
    await IngredientModel.updateOne(
      { slug: 'veg-jalapeno' },
      { $set: { availableStock: 10, reservedStock: 7, stockAlertState: 'low_stock' } }
    );
    const largeQty2AfterDrop = await postJson(srv.baseUrl, '/api/builder/quote', {
      ...jalapenoBaseReq,
      sizeId: 'large',
      quantity: 2,
    });
    assert.equal(largeQty2AfterDrop.status, 409);
    assert.equal(largeQty2AfterDrop.body.code, 'OUT_OF_STOCK');
    assert.equal(largeQty2AfterDrop.body.errors.maxOrderableQuantity, 1);

    // Stock movements stayed strictly at the 24 initial seed entries (zero mutations by quotes)
    assert.equal(await StockMovementModel.countDocuments({}), 24);
  } finally {
    if (srv) await srv.close();
    await rs.stop();
  }
});
