const test = require('node:test');
const assert = require('node:assert/strict');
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
const { hashPassword, verifyPassword } = require('../utils/password');
const {
  EXPECTED_ATLAS_HOST,
  EXPECTED_ATLAS_DB,
  APPROVED_ADDITIVE_ATLAS_INDEXES,
  parseCliArgs: parseProvCli,
  validateTargetUri: validateProvUri,
  runProvisionCatalogSchema,
} = require('../scripts/provisionCatalogSchema');
const {
  parseCliArgs: parseSeedCli,
  validateSeedTargetUri,
  runSeedCatalog,
} = require('../scripts/seedCatalog');
const {
  maskEmail,
  validateAdminInput,
  parseCliArgs: parseAdminCli,
  validateAdminTargetUri,
  runProvisionAdmin,
} = require('../scripts/provisionAdmin');
const {
  startIsolatedReplicaSet,
  assertStrictLocalTestUri,
} = require('./helpers/isolatedReplicaSet');

function buildLocalRsUri(rs) {
  const uri = `mongodb://127.0.0.1:${rs.port}/${rs.dbName}?replicaSet=${rs.replicaSetName}&directConnection=true`;
  assertStrictLocalTestUri(uri, rs.port, rs.dbName);
  return uri;
}

test('STEP 21 Safety Guards — CLI flags, wrong-target rejection, and forbidden secret/force flags across all 3 scripts', () => {
  // 1. provisionCatalogSchema.js CLI & target guards
  assert.equal(parseProvCli([]).mode, 'dry-run');
  assert.equal(parseProvCli(['--atlas-dry-run']).atlasDryRun, true);
  assert.equal(parseProvCli(['--atlas-apply']).atlasApply, true);
  assert.equal(parseProvCli(['--atlas-apply']).mode, 'apply');
  assert.throws(() => parseProvCli(['--atlas-dry-run', '--atlas-apply']), /Contradictory/);
  assert.throws(() => parseProvCli(['--dry-run', '--atlas-apply']), /Contradictory/);
  assert.throws(() => parseProvCli(['--apply', '--atlas-apply']), /Contradictory/);
  assert.throws(() => parseProvCli(['--atlas-apply', '--uri', 'mongodb+srv://x/y']), /cannot accept --uri/);
  assert.throws(() => parseProvCli(['--force']), /Unsupported/);
  assert.throws(() => parseProvCli(['--bypass']), /Unsupported/);

  const validAtlasUri = `mongodb+srv://pizza_rush_app:SyntheticSecret@${EXPECTED_ATLAS_HOST}/${EXPECTED_ATLAS_DB}`;
  const okProvAtlas = validateProvUri({ uri: validAtlasUri, mode: 'apply', atlasApply: true });
  assert.equal(okProvAtlas.targetType, 'dedicated-atlas-apply');
  assert.equal(okProvAtlas.dbName, EXPECTED_ATLAS_DB);

  assert.throws(
    () =>
      validateProvUri({
        uri: 'mongodb+srv://u:p@cluster0.wronghost.mongodb.net/pizza_rush',
        mode: 'apply',
        atlasApply: true,
      }),
    /unexpected target/i
  );
  assert.throws(
    () =>
      validateProvUri({
        uri: `mongodb+srv://u:p@${EXPECTED_ATLAS_HOST}/other_db`,
        mode: 'apply',
        atlasApply: true,
      }),
    /unexpected target/i
  );
  assert.throws(
    () =>
      validateProvUri({
        uri: 'mongodb://127.0.0.1:27017/pizza_rush',
        mode: 'apply',
        atlasApply: true,
      }),
    /unexpected target/i
  );

  // 2. seedCatalog.js CLI & target guards
  assert.equal(parseSeedCli(['--atlas-dry-run']).atlasDryRun, true);
  assert.equal(parseSeedCli(['--atlas-dry-run']).mode, 'dry-run');
  assert.equal(parseSeedCli(['--atlas-apply']).atlasApply, true);
  assert.equal(parseSeedCli(['--atlas-apply']).mode, 'apply');
  assert.throws(() => parseSeedCli(['--atlas-dry-run', '--atlas-apply']), /Contradictory/);
  assert.throws(() => parseSeedCli(['--atlas-apply', '--uri', validAtlasUri]), /cannot accept --uri/);
  assert.throws(() => parseSeedCli(['--force']), /Unsupported/);

  const okSeedAtlas = validateSeedTargetUri({ uri: validAtlasUri, atlasApply: true });
  assert.equal(okSeedAtlas.targetType, 'dedicated-atlas-apply');
  assert.throws(
    () =>
      validateSeedTargetUri({
        uri: 'mongodb+srv://u:p@cluster0.other.mongodb.net/pizza_rush',
        atlasApply: true,
      }),
    /unexpected target/i
  );
  assert.throws(
    () =>
      validateSeedTargetUri({
        uri: `mongodb+srv://u:p@${EXPECTED_ATLAS_HOST}/pizza_rush_local_dev`,
        atlasDryRun: true,
      }),
    /unexpected target/i
  );

  // 3. provisionAdmin.js CLI, password-flag & target guards
  assert.equal(parseAdminCli([]).mode, 'dry-run');
  assert.equal(parseAdminCli(['--atlas-dry-run']).atlasDryRun, true);
  assert.equal(parseAdminCli(['--atlas-apply']).atlasApply, true);
  assert.throws(() => parseAdminCli(['--password', 'Secret!123456']), /strictly forbidden/i);
  assert.throws(() => parseAdminCli(['-p', 'Secret!123456']), /strictly forbidden/i);
  assert.throws(() => parseAdminCli(['--promote']), /strictly forbidden/i);
  assert.throws(() => parseAdminCli(['--force']), /strictly forbidden/i);
  assert.throws(() => parseAdminCli(['--atlas-dry-run', '--atlas-apply']), /strictly read-only/i);
  assert.throws(() => parseAdminCli(['--atlas-apply', '--uri', validAtlasUri]), /cannot accept --uri/i);

  const okAdminAtlas = validateAdminTargetUri({ uri: validAtlasUri, atlasApply: true });
  assert.equal(okAdminAtlas.targetType, 'dedicated-atlas-apply');
  assert.throws(
    () =>
      validateAdminTargetUri({
        uri: 'mongodb+srv://u:p@cluster0.other.mongodb.net/pizza_rush',
        atlasApply: true,
      }),
    /unexpected target/i
  );
  assert.throws(
    () =>
      validateAdminTargetUri({
        uri: validAtlasUri,
        atlasDryRun: false,
        atlasApply: false,
      }),
    /require explicit --atlas-dry-run or --atlas-apply/i
  );

  // Weak password validation & email masking
  assert.throws(
    () =>
      validateAdminInput({
        fullName: 'Ops Admin',
        email: 'ops@pizzarush.local',
        password: 'short',
        confirmPassword: 'short',
      }),
    /between 12 and 128/i
  );
  assert.equal(maskEmail('operator.admin@example.com'), 'o***@example.com');
  assert.equal(APPROVED_ADDITIVE_ATLAS_INDEXES.size, 4);
});

test('STEP 21 Isolated Replica Set — 36->40 additive indexes, transactional seed idempotency, admin edits preserved & customer untouched', async () => {
  const rs = await startIsolatedReplicaSet({
    User: UserBase.schema,
    AuthToken: AuthTokenBase.schema,
    AuthSession: AuthSessionBase.schema,
  });

  try {
    const uri = buildLocalRsUri(rs);
    const db = rs.connection.db;

    // Simulate the exact 36-index live Atlas pre-Step-21 state:
    // Create orders, payments & the 4 catalog/inventory collections with ONLY their pre-Step-16/23 baseline indexes.
    for (const colName of ['orders', 'payments', 'pizzas', 'ingredients', 'stockmovements', 'reservations']) {
      await db.createCollection(colName);
    }
    await db.collection('orders').createIndex({ orderNumber: 1 }, { name: 'orderNumber_1', unique: true, sparse: true });
    await db.collection('orders').createIndex({ customer: 1, createdAt: -1 }, { name: 'customer_1_createdAt_-1' });
    await db.collection('orders').createIndex({ fulfillmentStatus: 1, paymentStatus: 1, createdAt: -1 }, { name: 'fulfillmentStatus_1_paymentStatus_1_createdAt_-1' });
    await db.collection('payments').createIndex({ gateway: 1, gatewayOrderId: 1 }, { name: 'gateway_1_gatewayOrderId_1', unique: true });
    await db.collection('payments').createIndex({ gateway: 1, gatewayPaymentId: 1 }, { name: 'gateway_1_gatewayPaymentId_1', unique: true, partialFilterExpression: { gatewayPaymentId: { $type: 'string' } } });
    await db.collection('payments').createIndex({ order: 1, createdAt: -1 }, { name: 'order_1_createdAt_-1' });
    await db.collection('pizzas').createIndex({ name: 1 }, { name: 'name_1', unique: true });
    await db.collection('pizzas').createIndex({ isActive: 1, basePrice: 1 }, { name: 'isActive_1_basePrice_1' });
    await db.collection('ingredients').createIndex({ name: 1, category: 1 }, { name: 'name_1_category_1', unique: true });
    await db.collection('ingredients').createIndex({ category: 1, isActive: 1 }, { name: 'category_1_isActive_1' });
    await db.collection('ingredients').createIndex({ stockAlertState: 1, isActive: 1 }, { name: 'stockAlertState_1_isActive_1' });
    await db.collection('stockmovements').createIndex({ idempotencyKey: 1 }, { name: 'idempotencyKey_1', unique: true });
    await db.collection('stockmovements').createIndex({ ingredient: 1, createdAt: -1 }, { name: 'ingredient_1_createdAt_-1' });
    await db.collection('stockmovements').createIndex({ order: 1, movementType: 1 }, { name: 'order_1_movementType_1' });
    await db.collection('reservations').createIndex({ order: 1 }, { name: 'order_1', unique: true });
    await db.collection('reservations').createIndex({ status: 1, expiresAt: 1 }, { name: 'status_1_expiresAt_1' });

    // Seed one pre-existing verified customer & session (simulating live Atlas preserved customer)
    const custHash = await hashPassword('CustomerKeep!2026');
    const existingCustomer = await rs.models.User.create({
      fullName: 'Preserved Customer',
      email: 'preserved.customer@pizzarush.local',
      passwordHash: custHash,
      role: 'customer',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      accountStatus: 'active',
      credentialVersion: 0,
    });

    // 1. Dry-run sees 36 indexes & exactly 4 missing additive indexes; performs ZERO writes
    const provDry = await runProvisionCatalogSchema({
      mode: 'dry-run',
      uri,
      expectedDbName: rs.dbName,
    });
    assert.equal(provDry.status, 'PASS');
    assert.equal(provDry.appliedWrites, false);
    assert.equal(provDry.databaseTotalsBefore.collectionCount, 9);
    assert.equal(provDry.databaseTotalsBefore.totalIndexes, 36);
    assert.equal(provDry.reservationHasTtl, false);

    // 2. Seed MUST fail closed if the 4 additive indexes have not been provisioned yet
    await assert.rejects(
      () => runSeedCatalog({ mode: 'apply', uri, expectedDbName: rs.dbName }),
      /Missing required catalog indexes/i
    );

    // 3. Apply the 4 additive indexes -> moves 36 -> 40 indexes
    const provApply = await runProvisionCatalogSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
    });
    assert.equal(provApply.status, 'PASS');
    assert.equal(provApply.appliedWrites, true);
    assert.equal(provApply.createdIndexes.length, 4);
    assert.equal(provApply.databaseTotalsBefore.totalIndexes, 36);
    assert.equal(provApply.databaseTotalsAfter.totalIndexes, 40);
    assert.equal(provApply.reservationHasTtl, false);

    // 4. Re-run apply -> idempotent (0 writes, 40 indexes)
    const provIdem = await runProvisionCatalogSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
    });
    assert.equal(provIdem.status, 'PASS');
    assert.equal(provIdem.appliedWrites, false);
    assert.equal(provIdem.createdIndexes.length, 0);
    assert.equal(provIdem.databaseTotalsAfter.totalIndexes, 40);

    // 5. Seed dry-run -> 0 writes, plans 25 ingredients, 9 products, 24 stock movements
    const seedDry = await runSeedCatalog({ mode: 'dry-run', uri, expectedDbName: rs.dbName });
    assert.equal(seedDry.status, 'PASS');
    assert.equal(seedDry.appliedWrites, false);
    assert.equal(seedDry.plan.ingredientsToCreate, 25);
    assert.equal(seedDry.plan.productsToCreate, 9);
    assert.equal(seedDry.plan.stockMovementsToCreate, 24);

    // 6. Seed apply -> transactional insert of exact canonical dataset
    const seedApply = await runSeedCatalog({ mode: 'apply', uri, expectedDbName: rs.dbName });
    assert.equal(seedApply.status, 'PASS');
    assert.equal(seedApply.appliedWrites, true);
    assert.equal(seedApply.countsAfter.ingredients, 25);
    assert.equal(seedApply.countsAfter.products, 9);
    assert.equal(seedApply.countsAfter.activeProducts, 8);
    assert.equal(seedApply.countsAfter.inactiveProducts, 1);
    assert.equal(seedApply.countsAfter.seedStockMovements, 24);

    // Verify category counts, zero-stock ingredient, no orphan recipes, reserved<=available
    const ingredients = await db.collection('ingredients').find({}).toArray();
    const catCounts = ingredients.reduce((acc, i) => {
      acc[i.category] = (acc[i.category] || 0) + 1;
      return acc;
    }, {});
    assert.deepEqual(catCounts, { base: 5, sauce: 5, cheese: 4, vegetable: 7, meat: 4 });
    assert.equal(ingredients.filter((i) => i.availableStock === 0).length, 1);
    assert.equal(ingredients.every((i) => i.reservedStock <= i.availableStock), true);

    const ingIdSet = new Set(ingredients.map((i) => String(i._id)));
    const products = await db.collection('pizzas').find({}).toArray();
    for (const p of products) {
      for (const r of p.recipe || []) {
        assert.equal(ingIdSet.has(String(r.ingredient)), true);
      }
    }

    // 7. Simulate an admin edit to a product price & ingredient stock, then re-run seed:
    // Must be idempotent (0 writes) and NEVER overwrite admin edits!
    const samplePizza = products.find((p) => p.isActive);
    const sampleIng = ingredients.find((i) => i.availableStock > 0);
    await db.collection('pizzas').updateOne({ _id: samplePizza._id }, { $set: { basePrice: 77700 } });
    await db.collection('ingredients').updateOne({ _id: sampleIng._id }, { $set: { availableStock: 999 } });

    const seedReplay = await runSeedCatalog({ mode: 'apply', uri, expectedDbName: rs.dbName });
    assert.equal(seedReplay.status, 'PASS');
    assert.equal(seedReplay.appliedWrites, false);
    assert.equal(seedReplay.results.ingredientsCreated, 0);
    assert.equal(seedReplay.results.productsCreated, 0);
    assert.equal(seedReplay.results.stockMovementsCreated, 0);

    const editedPizzaAfter = await db.collection('pizzas').findOne({ _id: samplePizza._id });
    const editedIngAfter = await db.collection('ingredients').findOne({ _id: sampleIng._id });
    assert.equal(editedPizzaAfter.basePrice, 77700);
    assert.equal(editedIngAfter.availableStock, 999);

    // Confirm existing customer document was completely untouched
    const customerAfter = await rs.models.User.findById(existingCustomer._id).lean();
    assert.equal(customerAfter.role, 'customer');
    assert.equal(customerAfter.email, 'preserved.customer@pizzarush.local');
  } finally {
    await rs.stop();
  }
});

test('STEP 21 Isolated Replica Set — Secure Admin Provisioning CLI (dry-run, customer promotion blocked, scrypt hash, idempotent retry, single-admin guard)', async () => {
  const rs = await startIsolatedReplicaSet({
    User: UserBase.schema,
  });

  try {
    const uri = buildLocalRsUri(rs);

    // Pre-existing customer
    const custHash = await hashPassword('ExistingCust!2026');
    await rs.models.User.create({
      fullName: 'Existing Customer',
      email: 'customer.existing@pizzarush.local',
      passwordHash: custHash,
      role: 'customer',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      accountStatus: 'active',
      credentialVersion: 0,
    });

    // 1. Dry-run performs 0 writes
    const dryRes = await runProvisionAdmin({ mode: 'dry-run', uri, expectedDbName: rs.dbName });
    assert.equal(dryRes.status, 'PASS');
    assert.equal(dryRes.appliedWrites, false);
    assert.equal(dryRes.emailsSent, 0);
    assert.equal(dryRes.existingRoleCounts.admin, 0);
    assert.equal(dryRes.existingRoleCounts.customer, 1);

    // 2. Attempting to promote existing customer fails closed
    await assert.rejects(
      () =>
        runProvisionAdmin({
          mode: 'apply',
          uri,
          expectedDbName: rs.dbName,
          credentialProvider: async () => ({
            fullName: 'Attempted Promotion',
            email: 'customer.existing@pizzarush.local',
            password: 'AdminStrongPass!2026',
            confirmPassword: 'AdminStrongPass!2026',
          }),
        }),
      /CUSTOMER_PROMOTION_FORBIDDEN/
    );
    const custStillCust = await rs.models.User.findOne({ email: 'customer.existing@pizzarush.local' }).lean();
    assert.equal(custStillCust.role, 'customer');

    // 3. Provision one separate verified administrator
    const createRes = await runProvisionAdmin({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
      credentialProvider: async () => ({
        fullName: 'Pizza Rush Ops Admin',
        email: 'admin.ops@pizzarush.local',
        password: 'AdminStrongPass!2026',
        confirmPassword: 'AdminStrongPass!2026',
      }),
    });
    assert.equal(createRes.status, 'PASS');
    assert.equal(createRes.appliedWrites, true);
    assert.equal(createRes.alreadyExists, false);
    assert.equal(createRes.emailsSent, 0);
    assert.equal(createRes.adminSummary.role, 'admin');
    assert.equal(createRes.adminSummary.accountStatus, 'active');
    assert.equal(createRes.adminSummary.isEmailVerified, true);
    assert.equal(createRes.adminSummary.maskedEmail, 'a***@pizzarush.local');
    assert.equal(createRes.roleCountsAfter.admin, 1);
    assert.equal(createRes.roleCountsAfter.customer, 1);

    // Verify canonical OWASP scrypt password hash works cleanly
    const adminDoc = await rs.models.User.findOne({ email: 'admin.ops@pizzarush.local' })
      .select('+passwordHash')
      .lean();
    assert.ok(adminDoc.passwordHash.startsWith('$scrypt$N=32768,r=8,p=3$'));
    assert.equal(await verifyPassword('AdminStrongPass!2026', adminDoc.passwordHash), true);
    assert.equal(await verifyPassword('WrongPassword!2026', adminDoc.passwordHash), false);

    // 4. Retry with same admin email -> idempotent no-op
    const retryRes = await runProvisionAdmin({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
      credentialProvider: async () => ({
        fullName: 'Pizza Rush Ops Admin',
        email: 'admin.ops@pizzarush.local',
        password: 'DifferentPassword!2026',
        confirmPassword: 'DifferentPassword!2026',
      }),
    });
    assert.equal(retryRes.status, 'PASS');
    assert.equal(retryRes.appliedWrites, false);
    assert.equal(retryRes.alreadyExists, true);
    const adminDocAfterRetry = await rs.models.User.findOne({ email: 'admin.ops@pizzarush.local' })
      .select('+passwordHash')
      .lean();
    assert.equal(adminDocAfterRetry.passwordHash, adminDoc.passwordHash);

    // 5. Attempting to create a second distinct admin fails closed
    await assert.rejects(
      () =>
        runProvisionAdmin({
          mode: 'apply',
          uri,
          expectedDbName: rs.dbName,
          credentialProvider: async () => ({
            fullName: 'Second Admin',
            email: 'second.admin@pizzarush.local',
            password: 'AdminStrongPass!2026',
            confirmPassword: 'AdminStrongPass!2026',
          }),
        }),
      /ADMIN_ALREADY_EXISTS/
    );
  } finally {
    await rs.stop();
  }
});
