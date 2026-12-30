const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const mongoose = require('mongoose');

// Strict isolation guard: never load dotenv or auto-create DDL.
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
const { runProvisionCatalogSchema } = require('../scripts/provisionCatalogSchema');
const { runSeedCatalog } = require('../scripts/seedCatalog');
const {
  PUBLIC_MAX_DISPLAY_QUANTITY,
  computeRequiredIngredientQuantity,
} = require('../utils/inventoryAvailability');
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

async function getJson(baseUrl, pathWithQuery) {
  const res = await fetch(`${baseUrl}${pathWithQuery}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  const body = await res.json();
  return { status: res.status, headers: res.headers, body };
}

function assertNoForbiddenPrivateFields(obj, contextLabel) {
  const forbidden = new Set([
    'availableStock',
    'reservedStock',
    'lowStockThreshold',
    'lastLowStockAlertAt',
    '__v',
    'passwordHash',
    'idempotencyKey',
  ]);

  function walk(val, pathStr) {
    if (val === null || typeof val !== 'object') return;
    if (Array.isArray(val)) {
      val.forEach((item, idx) => walk(item, `${pathStr}[${idx}]`));
      return;
    }
    for (const key of Object.keys(val)) {
      assert.equal(
        forbidden.has(key),
        false,
        `${contextLabel} leaked forbidden internal field "${pathStr}.${key}"`
      );
      walk(val[key], `${pathStr}.${key}`);
    }
  }
  walk(obj, contextLabel);
}

test('STEP 17 — Empty DB responses, metadata endpoint, DB error handling, and auth preservation', async () => {
  const rs = await startIsolatedReplicaSet({});
  const uri = buildLocalRsUri(rs);
  let srv = null;
  let errorSrv = null;

  try {
    const prov = await runProvisionCatalogSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
    });
    assert.equal(prov.status, 'PASS');

    const PizzaModel = rs.connection.model('Pizza', PizzaBase.schema);
    const IngredientModel = rs.connection.model('Ingredient', IngredientBase.schema);
    const UserModel = rs.connection.model('User', UserBase.schema);
    const AuthTokenModel = rs.connection.model('AuthToken', AuthTokenBase.schema);
    const AuthSessionModel = rs.connection.model('AuthSession', AuthSessionBase.schema);

    // Public catalog endpoints must work even when AUTH_ENABLED=false, while auth stays fail-closed
    const disabledAuthConfig = loadAuthConfig({ AUTH_ENABLED: 'false' });
    const app = createApp({
      authConfig: disabledAuthConfig,
      models: {
        User: UserModel,
        AuthToken: AuthTokenModel,
        AuthSession: AuthSessionModel,
        Pizza: PizzaModel,
        Ingredient: IngredientModel,
      },
      rateLimitConfig: { catalogReadMax: 500 },
    });
    srv = await startTestServer(app);

    // 1. Empty database returns valid empty collections — NEVER mock data
    const emptyPizzas = await getJson(srv.baseUrl, '/api/pizzas');
    assert.equal(emptyPizzas.status, 200);
    assert.equal(emptyPizzas.body.success, true);
    assert.deepEqual(emptyPizzas.body.data.items, []);
    assert.equal(emptyPizzas.body.data.pagination.totalItems, 0);
    assert.equal(emptyPizzas.body.data.pagination.totalPages, 0);

    const emptyIngredients = await getJson(srv.baseUrl, '/api/ingredients');
    assert.equal(emptyIngredients.status, 200);
    assert.equal(emptyIngredients.body.data.totalActiveIngredients, 0);
    assert.deepEqual(emptyIngredients.body.data.ingredientsByCategory, {
      base: [],
      sauce: [],
      cheese: [],
      vegetable: [],
      meat: [],
    });

    // 2. GET /api/catalog/meta returns authoritative server-owned metadata
    const meta = await getJson(srv.baseUrl, '/api/catalog/meta');
    assert.equal(meta.status, 200);
    assert.equal(meta.body.success, true);
    assert.equal(meta.body.data.currency, 'INR');
    assert.equal(meta.body.data.categories.length, 8);
    assert.deepEqual(meta.body.data.itemKinds, ['pizza', 'side', 'drink', 'dessert']);
    assert.deepEqual(meta.body.data.ingredientCategories, [
      'base',
      'sauce',
      'cheese',
      'vegetable',
      'meat',
    ]);
    assert.deepEqual(meta.body.data.heatLevels, ['None', 'Mild', 'Medium', 'Hot', 'Extra Hot']);
    assert.deepEqual(meta.body.data.sortOptions, ['featured', 'price_asc', 'price_desc', 'name']);
    assert.deepEqual(meta.body.data.builderLimits, {
      base: { min: 1, max: 1 },
      sauce: { min: 1, max: 1 },
      cheese: { min: 1, max: 1 },
      vegetable: { min: 0, max: 6 },
      meat: { min: 0, max: 4 },
    });
    assert.deepEqual(
      meta.body.data.sizeTiers.map((s) => ({
        id: s.id,
        priceDelta: s.priceDelta,
        recipeMultiplier: s.recipeMultiplier,
      })),
      [
        { id: 'regular', priceDelta: 0, recipeMultiplier: 1 },
        { id: 'medium', priceDelta: 14000, recipeMultiplier: 1.5 },
        { id: 'large', priceDelta: 26000, recipeMultiplier: 2 },
      ]
    );
    assert.equal(meta.body.data.availabilityPolicy.untrackedNonPizzaMaxQuantity, null);

    // 3. Existing auth fail-closed protection remains completely intact
    const authMe = await getJson(srv.baseUrl, '/api/auth/me');
    assert.equal(authMe.status, 503);
    assert.equal(authMe.body.code, 'AUTH_DISABLED');

    // 4. Database failure returns sanitized HTTP 500 without leaking URI or falling back to mock data
    const brokenPizzaModel = {
      find() {
        throw new Error('Simulated DB outage on mongodb+srv://user:TopSecretPass@cluster.mongodb.net/pizza_rush');
      },
      findOne() {
        throw new Error('Simulated DB outage on findOne');
      },
    };
    const errorApp = createApp({
      authConfig: disabledAuthConfig,
      models: {
        User: UserModel,
        AuthToken: AuthTokenModel,
        AuthSession: AuthSessionModel,
        Pizza: brokenPizzaModel,
        Ingredient: IngredientModel,
      },
      rateLimitConfig: { catalogReadMax: 500 },
    });
    errorSrv = await startTestServer(errorApp);

    const errResp = await getJson(errorSrv.baseUrl, '/api/pizzas');
    assert.equal(errResp.status, 500);
    assert.equal(errResp.body.success, false);
    assert.equal(errResp.body.code, 'INTERNAL_SERVER_ERROR');
    assert.equal(JSON.stringify(errResp.body).includes('TopSecretPass'), false);
    assert.equal(JSON.stringify(errResp.body).includes('mongodb+srv'), false);
  } finally {
    if (srv) await srv.close();
    if (errorSrv) await errorSrv.close();
    await rs.stop();
  }
});

test('STEP 17 — Seeded catalog listing, filtering, sorting, pagination, validation, NoSQL guard & zero mutations', async () => {
  const rs = await startIsolatedReplicaSet({});
  const uri = buildLocalRsUri(rs);
  let srv = null;

  try {
    await runProvisionCatalogSchema({ mode: 'apply', uri, expectedDbName: rs.dbName });
    const seedRes = await runSeedCatalog({ mode: 'apply', uri, expectedDbName: rs.dbName });
    assert.equal(seedRes.status, 'PASS');

    const PizzaModel = rs.connection.model('Pizza', PizzaBase.schema);
    const IngredientModel = rs.connection.model('Ingredient', IngredientBase.schema);
    const StockMovementModel = rs.connection.model('StockMovement', StockMovementBase.schema);
    const UserModel = rs.connection.model('User', UserBase.schema);
    const AuthTokenModel = rs.connection.model('AuthToken', AuthTokenBase.schema);
    const AuthSessionModel = rs.connection.model('AuthSession', AuthSessionBase.schema);

    const enabledAuthConfig = loadAuthConfig({
      NODE_ENV: 'test',
      AUTH_ENABLED: 'true',
      JWT_ACCESS_SECRET: 'a'.repeat(64),
      COOKIE_ALLOW_INSECURE_HTTP: 'true',
    });

    const app = createApp({
      authConfig: enabledAuthConfig,
      models: {
        User: UserModel,
        AuthToken: AuthTokenModel,
        AuthSession: AuthSessionModel,
        Pizza: PizzaModel,
        Ingredient: IngredientModel,
      },
      rateLimitConfig: { catalogReadMax: 500 },
    });
    srv = await startTestServer(app);

    // Snapshot DB counts & total stock before GET requests to prove zero mutations
    const beforeCounts = {
      pizzas: await PizzaModel.countDocuments({}),
      ingredients: await IngredientModel.countDocuments({}),
      movements: await StockMovementModel.countDocuments({}),
      totalStock: (await IngredientModel.find({}).lean()).reduce((s, i) => s + i.availableStock, 0),
    };

    // 1. Default listing: 8 active products (6 pizzas + 1 side + 1 drink); inactive dessert excluded
    const allRes = await getJson(srv.baseUrl, '/api/pizzas');
    assert.equal(allRes.status, 200);
    assert.equal(allRes.body.data.items.length, 8);
    assert.equal(allRes.body.data.pagination.totalItems, 8);
    assert.equal(
      allRes.body.data.items.some((p) => p.slug === 'molten-dark-chocolate-cake'),
      false,
      'Inactive dessert must never appear in public catalog'
    );
    assertNoForbiddenPrivateFields(allRes.body, 'GET /api/pizzas');

    // Verify integer pricing & canonical itemKind / derived isPizza
    for (const item of allRes.body.data.items) {
      assert.equal(Number.isInteger(item.basePrice), true);
      assert.equal(item.currency, 'INR');
      assert.equal(item.isPizza, item.itemKind === 'pizza');
      if (item.isPizza) {
        assert.equal(item.sizeOptions.length, 3);
        for (const opt of item.sizeOptions) {
          assert.equal(Number.isInteger(opt.priceDelta), true);
          assert.equal(Number.isInteger(opt.price), true);
          assert.equal(opt.price, item.basePrice + opt.priceDelta);
        }
      } else {
        assert.deepEqual(item.sizeOptions, []);
      }
    }

    // 2. Category filters across all 8 canonical categories
    const expectedByCategory = {
      classic: 1,
      chicken: 1,
      'meat-lovers': 2,
      vegetarian: 1,
      spicy: 1,
      sides: 1,
      drinks: 1,
      desserts: 0, // seeded dessert is inactive
    };
    for (const [cat, expectedCount] of Object.entries(expectedByCategory)) {
      const r = await getJson(srv.baseUrl, `/api/pizzas?category=${cat}`);
      assert.equal(r.status, 200);
      assert.equal(r.body.data.items.length, expectedCount, `Category "${cat}" count mismatch`);
      assert.ok(r.body.data.items.every((p) => p.category === cat));
    }

    // 3. Search (including safely escaped regex metacharacters)
    const periSearch = await getJson(srv.baseUrl, '/api/pizzas?search=Peri-Peri');
    assert.equal(periSearch.status, 200);
    assert.equal(periSearch.body.data.items.length, 1);
    assert.equal(periSearch.body.data.items[0].slug, 'peri-peri-ember-chicken');

    const regexEscapeSearch = await getJson(
      srv.baseUrl,
      `/api/pizzas?search=${encodeURIComponent('.*+?(foo)[bar]')}`
    );
    assert.equal(regexEscapeSearch.status, 200);
    assert.equal(regexEscapeSearch.body.data.items.length, 0);

    // 4. Featured & heatLevel filters
    const featTrue = await getJson(srv.baseUrl, '/api/pizzas?featured=true');
    assert.equal(featTrue.status, 200);
    assert.equal(featTrue.body.data.items.length, 6);
    assert.ok(featTrue.body.data.items.every((p) => p.featured === true));

    const featFalse = await getJson(srv.baseUrl, '/api/pizzas?featured=false');
    assert.equal(featFalse.status, 200);
    assert.equal(featFalse.body.data.items.length, 2);

    const extraHot = await getJson(srv.baseUrl, '/api/pizzas?heatLevel=Extra%20Hot');
    assert.equal(extraHot.status, 200);
    assert.equal(extraHot.body.data.items.length, 1);
    assert.equal(extraHot.body.data.items[0].slug, 'crimson-diavola-blaze');

    // 5. Sorting & stable pagination (zero overlaps across pages)
    const priceAsc = await getJson(srv.baseUrl, '/api/pizzas?sort=price_asc');
    const ascPrices = priceAsc.body.data.items.map((p) => p.basePrice);
    assert.deepEqual(ascPrices, [...ascPrices].sort((a, b) => a - b));

    const priceDesc = await getJson(srv.baseUrl, '/api/pizzas?sort=price_desc');
    const descPrices = priceDesc.body.data.items.map((p) => p.basePrice);
    assert.deepEqual(descPrices, [...descPrices].sort((a, b) => b - a));

    const nameSort = await getJson(srv.baseUrl, '/api/pizzas?sort=name');
    const names = nameSort.body.data.items.map((p) => p.name);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));

    const page1 = await getJson(srv.baseUrl, '/api/pizzas?sort=name&page=1&limit=3');
    const page2 = await getJson(srv.baseUrl, '/api/pizzas?sort=name&page=2&limit=3');
    const page3 = await getJson(srv.baseUrl, '/api/pizzas?sort=name&page=3&limit=3');
    assert.equal(page1.body.data.items.length, 3);
    assert.equal(page1.body.data.pagination.hasNextPage, true);
    assert.equal(page1.body.data.pagination.hasPrevPage, false);
    assert.equal(page2.body.data.items.length, 3);
    assert.equal(page2.body.data.pagination.hasNextPage, true);
    assert.equal(page2.body.data.pagination.hasPrevPage, true);
    assert.equal(page3.body.data.items.length, 2);
    assert.equal(page3.body.data.pagination.hasNextPage, false);
    const pagedIds = [
      ...page1.body.data.items,
      ...page2.body.data.items,
      ...page3.body.data.items,
    ].map((p) => p.id);
    assert.equal(new Set(pagedIds).size, 8);

    // 6. Strict query validation, repeated params & NoSQL injection rejections
    const badQueries = [
      '/api/pizzas?category=seafood',
      '/api/pizzas?category=spicy&category=classic',
      '/api/pizzas?featured=yes',
      '/api/pizzas?includeUnavailable=1',
      '/api/pizzas?sort=random',
      '/api/pizzas?heatLevel=Nuclear',
      '/api/pizzas?page=0',
      '/api/pizzas?page=1&page=2',
      '/api/pizzas?limit=99',
      `/api/pizzas?search=${'a'.repeat(81)}`,
      '/api/pizzas?isActive=false',
      '/api/ingredients?unexpected=1',
      '/api/catalog/meta?unexpected=1',
    ];
    for (const q of badQueries) {
      const r = await getJson(srv.baseUrl, q);
      assert.equal(r.status, 400, `Expected 400 for query ${q}, got ${r.status}`);
      assert.equal(r.body.code, 'VALIDATION_ERROR');
    }

    const nosql1 = await getJson(srv.baseUrl, '/api/pizzas?category[$ne]=classic');
    assert.equal(nosql1.status, 400);
    assert.equal(nosql1.body.code, 'UNSAFE_PAYLOAD');

    const nosql2 = await getJson(srv.baseUrl, '/api/pizzas?search[$regex]=.*');
    assert.equal(nosql2.status, 400);
    assert.equal(nosql2.body.code, 'UNSAFE_PAYLOAD');

    // 7. Existing auth endpoint stays protected when AUTH_ENABLED=true
    const unauthMe = await getJson(srv.baseUrl, '/api/auth/me');
    assert.equal(unauthMe.status, 401);
    assert.equal(unauthMe.body.code, 'TOKEN_MISSING');

    // 8. Confirm ZERO database mutations occurred across all GET requests
    const afterCounts = {
      pizzas: await PizzaModel.countDocuments({}),
      ingredients: await IngredientModel.countDocuments({}),
      movements: await StockMovementModel.countDocuments({}),
      totalStock: (await IngredientModel.find({}).lean()).reduce((s, i) => s + i.availableStock, 0),
    };
    assert.deepEqual(afterCounts, beforeCounts);
  } finally {
    if (srv) await srv.close();
    await rs.stop();
  }
});

test('STEP 17 — Product details, ingredient grouping, reserved stock bottleneck, rounding, missing recipe & non-pizza policy', async () => {
  const rs = await startIsolatedReplicaSet({});
  const uri = buildLocalRsUri(rs);
  let srv = null;

  try {
    await runProvisionCatalogSchema({ mode: 'apply', uri, expectedDbName: rs.dbName });
    await runSeedCatalog({ mode: 'apply', uri, expectedDbName: rs.dbName });

    const PizzaModel = rs.connection.model('Pizza', PizzaBase.schema);
    const IngredientModel = rs.connection.model('Ingredient', IngredientBase.schema);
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
      rateLimitConfig: { catalogReadMax: 500 },
    });
    srv = await startTestServer(app);

    // 1. Conservative ceiling rounding helper verification
    assert.equal(computeRequiredIngredientQuantity(1, 1), 1);
    assert.equal(computeRequiredIngredientQuantity(1, 1.5), 2);
    assert.equal(computeRequiredIngredientQuantity(1, 2), 2);
    assert.equal(computeRequiredIngredientQuantity(2, 1.5), 3);
    assert.equal(computeRequiredIngredientQuantity(2, 2), 4);

    // 2. GET /api/ingredients: grouped by 5 categories, active zero-stock represented, inactive excluded, bounded qty
    const inactiveIng = await IngredientModel.create({
      slug: 'veg-hidden-inactive',
      name: 'Hidden Inactive Herb',
      category: 'vegetable',
      priceAdjustment: 2500,
      availableStock: 50,
      reservedStock: 0,
      lowStockThreshold: 10,
      stockAlertState: 'normal',
      isActive: false,
    });

    const ingResp = await getJson(srv.baseUrl, '/api/ingredients');
    assert.equal(ingResp.status, 200);
    assert.equal(ingResp.body.data.totalActiveIngredients, 25);
    assert.deepEqual(ingResp.body.data.countsByCategory, {
      base: 5,
      sauce: 5,
      cheese: 4,
      vegetable: 7,
      meat: 4,
    });
    assertNoForbiddenPrivateFields(ingResp.body, 'GET /api/ingredients');

    const allReturnedIngs = Object.values(ingResp.body.data.ingredientsByCategory).flat();
    assert.equal(
      allReturnedIngs.some((i) => i.id === String(inactiveIng._id)),
      false,
      'Inactive ingredient must be excluded from public GET /api/ingredients'
    );

    const sausage = ingResp.body.data.ingredientsByCategory.meat.find(
      (i) => i.slug === 'meat-smoked-sausage'
    );
    assert.ok(sausage);
    assert.equal(sausage.isAvailable, false);
    assert.equal(sausage.stockAlertState, 'out_of_stock');
    assert.equal(sausage.availableQuantity, 0);

    const mozzarella = ingResp.body.data.ingredientsByCategory.cheese.find(
      (i) => i.slug === 'cheese-mozzarella'
    );
    assert.ok(mozzarella);
    assert.equal(mozzarella.isAvailable, true);
    assert.equal(mozzarella.stockAlertState, 'normal');
    assert.equal(mozzarella.availableQuantity, PUBLIC_MAX_DISPLAY_QUANTITY);

    // 3. GET /api/pizzas/:id validation: malformed -> 400, missing -> 404, inactive -> 404
    const badIdResp = await getJson(srv.baseUrl, '/api/pizzas/not-an-objectid');
    assert.equal(badIdResp.status, 400);
    assert.equal(badIdResp.body.code, 'VALIDATION_ERROR');

    const missingIdResp = await getJson(
      srv.baseUrl,
      `/api/pizzas/${new mongoose.Types.ObjectId().toHexString()}`
    );
    assert.equal(missingIdResp.status, 404);
    assert.equal(missingIdResp.body.code, 'PRODUCT_NOT_FOUND');

    const inactiveDessert = await PizzaModel.findOne({ slug: 'molten-dark-chocolate-cake' }).lean();
    const inactiveDetailResp = await getJson(srv.baseUrl, `/api/pizzas/${inactiveDessert._id}`);
    assert.equal(inactiveDetailResp.status, 404);
    assert.equal(inactiveDetailResp.body.code, 'PRODUCT_NOT_FOUND');

    // 4. Non-pizza policies: recipe-less drink (untracked -> maxOrderableQuantity: null) vs recipe-backed side
    const drinkDoc = await PizzaModel.findOne({ slug: 'sparkling-blood-orange-cooler' }).lean();
    const drinkDetail = await getJson(srv.baseUrl, `/api/pizzas/${drinkDoc._id}`);
    assert.equal(drinkDetail.status, 200);
    assert.equal(drinkDetail.body.data.itemKind, 'drink');
    assert.equal(drinkDetail.body.data.isPizza, false);
    assert.equal(drinkDetail.body.data.inventoryTracked, false);
    assert.equal(drinkDetail.body.data.isAvailable, true);
    assert.equal(drinkDetail.body.data.maxOrderableQuantity, null);
    assert.deepEqual(drinkDetail.body.data.sizeOptions, []);
    assert.deepEqual(drinkDetail.body.data.recipe, []);

    const sideDoc = await PizzaModel.findOne({ slug: 'roasted-garlic-herb-bread' }).lean();
    const sideDetail = await getJson(srv.baseUrl, `/api/pizzas/${sideDoc._id}`);
    assert.equal(sideDetail.status, 200);
    assert.equal(sideDetail.body.data.itemKind, 'side');
    assert.equal(sideDetail.body.data.isPizza, false);
    assert.equal(sideDetail.body.data.inventoryTracked, true);
    assert.equal(sideDetail.body.data.isAvailable, true);
    assert.equal(sideDetail.body.data.maxOrderableQuantity, 85); // min(base 120, garlic-alfredo 85)
    assert.deepEqual(sideDetail.body.data.sizeOptions, []);
    assert.equal(sideDetail.body.data.recipe.length, 2);

    // 5. Reserved stock bottleneck & size-specific rounding on Inferno Cupped Pepperoni
    // Inferno recipe includes meat-pepperoni qty=2, veg-jalapeno qty=1.
    // Set meat-pepperoni available=15, reserved=10 -> unreserved=5:
    //   Regular (1x): needs 2 -> floor(5/2) = 2
    //   Medium (1.5x): needs ceil(2*1.5) = 3 -> floor(5/3) = 1
    //   Large (2x): needs ceil(2*2) = 4 -> floor(5/4) = 1
    // Set veg-jalapeno available=10, reserved=9 -> unreserved=1:
    //   Regular (1x): needs 1 -> floor(1/1) = 1 (becomes bottleneck for regular!)
    //   Medium (1.5x): needs ceil(1*1.5) = 2 -> floor(1/2) = 0 (medium unavailable!)
    //   Large (2x): needs ceil(1*2) = 2 -> floor(1/2) = 0 (large unavailable!)
    await IngredientModel.updateOne(
      { slug: 'meat-pepperoni' },
      { $set: { availableStock: 15, reservedStock: 10, stockAlertState: 'low_stock' } }
    );
    await IngredientModel.updateOne(
      { slug: 'veg-jalapeno' },
      { $set: { availableStock: 10, reservedStock: 9, stockAlertState: 'low_stock' } }
    );

    const infernoDoc = await PizzaModel.findOne({ slug: 'inferno-cupped-pepperoni' }).lean();
    const infernoDetail = await getJson(srv.baseUrl, `/api/pizzas/${infernoDoc._id}`);
    assert.equal(infernoDetail.status, 200);
    assertNoForbiddenPrivateFields(infernoDetail.body, 'GET /api/pizzas/:id');
    assert.equal(infernoDetail.body.data.isAvailable, true);
    assert.equal(infernoDetail.body.data.maxOrderableQuantity, 1);

    const sizeMap = new Map(infernoDetail.body.data.sizeOptions.map((s) => [s.id, s]));
    assert.equal(sizeMap.get('regular').isAvailable, true);
    assert.equal(sizeMap.get('regular').maxOrderableQuantity, 1);
    assert.equal(sizeMap.get('regular').price, 49900);
    assert.equal(sizeMap.get('medium').isAvailable, false);
    assert.equal(sizeMap.get('medium').maxOrderableQuantity, 0);
    assert.equal(sizeMap.get('medium').price, 63900);
    assert.equal(sizeMap.get('large').isAvailable, false);
    assert.equal(sizeMap.get('large').maxOrderableQuantity, 0);
    assert.equal(sizeMap.get('large').price, 75900);

    // 6. Full out-of-stock via reservedStock == availableStock -> includeUnavailable=false hides it
    await IngredientModel.updateOne(
      { slug: 'veg-jalapeno' },
      { $set: { availableStock: 10, reservedStock: 10, stockAlertState: 'out_of_stock' } }
    );
    const infernoOos = await getJson(srv.baseUrl, `/api/pizzas/${infernoDoc._id}`);
    assert.equal(infernoOos.body.data.isAvailable, false);
    assert.equal(infernoOos.body.data.maxOrderableQuantity, 0);

    const onlyAvailable = await getJson(srv.baseUrl, '/api/pizzas?includeUnavailable=false');
    assert.equal(onlyAvailable.status, 200);
    assert.equal(
      onlyAvailable.body.data.items.some((p) => p.slug === 'inferno-cupped-pepperoni'),
      false,
      'Out-of-stock pizza must be excluded when includeUnavailable=false'
    );

    // 7. Missing recipe ingredient reference fails closed as unavailable
    const brokenRefPizza = await PizzaModel.create({
      slug: 'dangling-ref-pizza',
      name: 'Dangling Ref Pizza',
      description: 'References a missing ingredient ObjectId to test fail-closed availability.',
      image: 'hero-pizza.jpg',
      itemKind: 'pizza',
      category: 'classic',
      recipe: [{ ingredient: new mongoose.Types.ObjectId(), quantity: 1 }],
      basePrice: 39900,
      isActive: true,
    });
    const brokenDetail = await getJson(srv.baseUrl, `/api/pizzas/${brokenRefPizza._id}`);
    assert.equal(brokenDetail.status, 200);
    assert.equal(brokenDetail.body.data.isAvailable, false);
    assert.equal(brokenDetail.body.data.maxOrderableQuantity, 0);
    assert.equal(brokenDetail.body.data.recipe[0].isAvailable, false);
    assert.equal(brokenDetail.body.data.recipe[0].stockAlertState, 'out_of_stock');
  } finally {
    if (srv) await srv.close();
    await rs.stop();
  }
});
