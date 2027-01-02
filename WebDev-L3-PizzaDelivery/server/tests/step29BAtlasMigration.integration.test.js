const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const mongoose = require('mongoose');

const { createApp } = require('../app');
const { loadAuthConfig } = require('../config/auth');
const { loadEmailConfig } = require('../config/email');
const { loadCommerceConfig } = require('../config/commerce');
const { loadPaymentConfig } = require('../config/payment');
const { createCommerceGuards } = require('../middleware/commerceGuards');
const { hashPassword } = require('../utils/password');
const {
  EXPECTED_ATLAS_HOST,
  EXPECTED_ATLAS_DB,
  bindDedicatedAtlasModels,
} = require('../scripts/devAtlasServer');
const {
  APPROVED_ADDITIVE_COMMERCE_INDEXES,
  APPROVED_COMMERCE_SCHEMA_SPEC,
  validateAtlasTlsConfiguration,
  parseCliArgs,
  validateTargetUri,
  runProvisionCommerceSchema,
} = require('../scripts/provisionCommerceSchema');
const { APPROVED_ALL_SCHEMA_SPEC } = require('../scripts/provisionAllSchema');
const {
  startIsolatedReplicaSet,
  assertStrictLocalTestUri,
} = require('./helpers/isolatedReplicaSet');

const VALID_SYNTHETIC_ATLAS_URI = `mongodb+srv://pizza_rush_app:SyntheticPass123@${EXPECTED_ATLAS_HOST}/${EXPECTED_ATLAS_DB}?retryWrites=true&w=majority`;
const ORIGIN = 'http://localhost:5173';

async function seedBaseline40IndexSchema(db) {
  for (const spec of APPROVED_ALL_SCHEMA_SPEC) {
    const existing = await db.listCollections({ name: spec.collectionName }, { nameOnly: true }).toArray();
    if (existing.length === 0) {
      await db.createCollection(spec.collectionName);
    }
    const col = db.collection(spec.collectionName);
    for (const idx of spec.indexes) {
      const fullName = `${spec.collectionName}.${idx.name}`;
      if (APPROVED_ADDITIVE_COMMERCE_INDEXES.has(fullName)) {
        continue; // Intentionally omit the 2 pending Step 29B additive indexes (exact 40-index baseline)
      }
      await col.createIndex(idx.keys, { name: idx.name, ...idx.options });
    }
  }
}

async function countIndexes(db) {
  const cols = await db.listCollections({}, { nameOnly: true }).toArray();
  let total = 0;
  for (const c of cols) {
    const list = await db.collection(c.name).listIndexes().toArray();
    total += list.length;
  }
  return { collectionCount: cols.length, totalIndexes: total };
}

async function httpJson(baseUrl, method, path, { headers = {}, body = null } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Origin: ORIGIN,
      ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, headers: res.headers };
}

// ---------------------------------------------------------------------------
// 1. Static CLI, Target Host/DB, Explicit Approval, TLS & Index Removal Guards
// ---------------------------------------------------------------------------
test('STEP 29B Guards — rejects wrong host, wrong DB, missing confirmation, invalid TLS & unauthorized index removal with zero writes', async () => {
  // Default remains read-only dry-run
  assert.equal(parseCliArgs([]).mode, 'dry-run');
  assert.equal(parseCliArgs(['--atlas-dry-run']).atlasDryRun, true);

  // Missing explicit apply approval (bare --atlas-apply stays locked)
  assert.throws(() => parseCliArgs(['--atlas-apply']), /confirm-atlas-apply/i);
  assert.throws(() => parseCliArgs(['--confirm-atlas-apply']), /cannot be used without --atlas-apply/i);
  assert.throws(
    () =>
      validateTargetUri({
        uri: VALID_SYNTHETIC_ATLAS_URI,
        mode: 'apply',
        atlasApply: true,
        confirmAtlasApply: false,
      }),
    /confirmAtlasApply=true/i
  );

  // Valid guarded CLI flags parse cleanly
  const validCli = parseCliArgs(['--atlas-apply', '--confirm-atlas-apply']);
  assert.equal(validCli.mode, 'apply');
  assert.equal(validCli.atlasApply, true);
  assert.equal(validCli.confirmAtlasApply, true);

  // Contradictory combinations rejected
  assert.throws(
    () => parseCliArgs(['--atlas-apply', '--confirm-atlas-apply', '--atlas-dry-run']),
    /cannot combine/i
  );
  assert.throws(
    () => parseCliArgs(['--atlas-apply', '--confirm-atlas-apply', '--uri', VALID_SYNTHETIC_ATLAS_URI]),
    /cannot accept --uri/i
  );

  // Incorrect cluster hostname rejected
  assert.throws(
    () =>
      validateTargetUri({
        uri: `mongodb+srv://u:p@cluster0.wronghost.mongodb.net/${EXPECTED_ATLAS_DB}`,
        mode: 'apply',
        atlasApply: true,
        confirmAtlasApply: true,
      }),
    /unexpected target/i
  );
  assert.throws(
    () =>
      validateTargetUri({
        uri: `mongodb://127.0.0.1:27018/${EXPECTED_ATLAS_DB}`,
        mode: 'apply',
        atlasApply: true,
        confirmAtlasApply: true,
      }),
    /unexpected target/i
  );

  // Incorrect database name rejected
  assert.throws(
    () =>
      validateTargetUri({
        uri: `mongodb+srv://u:p@${EXPECTED_ATLAS_HOST}/pizza_rush_other`,
        mode: 'apply',
        atlasApply: true,
        confirmAtlasApply: true,
      }),
    /unexpected target/i
  );
  assert.throws(
    () =>
      validateTargetUri({
        uri: VALID_SYNTHETIC_ATLAS_URI,
        mode: 'apply',
        atlasApply: true,
        confirmAtlasApply: true,
        expectedDbName: 'wrong_db',
      }),
    /Database target mismatch/i
  );

  // Invalid TLS configurations rejected (URI parameters & programmatic options)
  for (const badParam of [
    'tls=false',
    'ssl=false',
    'tlsInsecure=true',
    'tlsAllowInvalidCertificates=true',
    'tlsAllowInvalidHostnames=true',
    'sslValidate=false',
  ]) {
    assert.throws(
      () =>
        validateTargetUri({
          uri: `${VALID_SYNTHETIC_ATLAS_URI}&${badParam}`,
          mode: 'apply',
          atlasApply: true,
          confirmAtlasApply: true,
        }),
      /invalid TLS configuration/i
    );
  }
  assert.throws(() => validateAtlasTlsConfiguration({ tlsOptions: { tls: false } }), /invalid TLS/i);
  assert.throws(
    () => validateAtlasTlsConfiguration({ tlsOptions: { tlsAllowInvalidCertificates: true } }),
    /invalid TLS/i
  );
  assert.throws(
    () => validateAtlasTlsConfiguration({ tlsOptions: { tlsAllowInvalidHostnames: true } }),
    /invalid TLS/i
  );

  // Attempted unauthorized index removal / sync rejected (CLI + programmatic)
  for (const flag of ['--drop', '--drop-indexes', '--remove-index', '--sync-indexes', '--force']) {
    assert.throws(() => parseCliArgs([flag]), /unauthorized index removal or sync/i);
  }
  await assert.rejects(
    () => runProvisionCommerceSchema({ mode: 'apply', dropIndexes: true }),
    /unauthorized index removal/i
  );
  await assert.rejects(
    () => runProvisionCommerceSchema({ mode: 'apply', syncIndexes: true }),
    /unauthorized index removal/i
  );
  await assert.rejects(
    () => runProvisionCommerceSchema({ mode: 'apply', removeIndexes: ['orderNumber_1'] }),
    /unauthorized index removal/i
  );
  await assert.rejects(
    () =>
      runProvisionCommerceSchema({
        mode: 'apply',
        atlasApply: true,
        confirmAtlasApply: false,
        uri: VALID_SYNTHETIC_ATLAS_URI,
      }),
    /confirmAtlasApply=true/i
  );
  await assert.rejects(
    () =>
      runProvisionCommerceSchema({
        mode: 'apply',
        atlasApply: true,
        confirmAtlasApply: true,
        uri: VALID_SYNTHETIC_ATLAS_URI,
        tlsOptions: { tlsAllowInvalidCertificates: true },
      }),
    /invalid TLS configuration/i
  );

  // Valid Atlas target passes validation cleanly
  const validTarget = validateTargetUri({
    uri: VALID_SYNTHETIC_ATLAS_URI,
    mode: 'apply',
    atlasApply: true,
    confirmAtlasApply: true,
  });
  assert.equal(validTarget.targetType, 'dedicated-atlas-apply');
  assert.equal(validTarget.dbName, EXPECTED_ATLAS_DB);
});

// ---------------------------------------------------------------------------
// 2. Database-Level Guard Rejection Matrix (Isolated Replica Set — Zero Writes)
// ---------------------------------------------------------------------------
test('STEP 29B Isolated Replica Set — blocks missing collection, unexpected index, conflicting index, Reservation TTL, unrelated drift & duplicate orders with zero writes', async () => {
  const rs = await startIsolatedReplicaSet({});
  const uri = `mongodb://127.0.0.1:${rs.port}/${rs.dbName}?replicaSet=${rs.replicaSetName}&directConnection=true`;
  assertStrictLocalTestUri(uri, rs.port, rs.dbName);

  try {
    const db = rs.connection.db;
    await seedBaseline40IndexSchema(db);
    assert.deepEqual(await countIndexes(db), { collectionCount: 9, totalIndexes: 40 });

    // A. Unexpected proposed index outside 2-index allowlist -> FAIL, appliedWrites=false
    const unexpectedSpec = APPROVED_COMMERCE_SCHEMA_SPEC.map((spec) =>
      spec.collectionName === 'orders'
        ? {
            ...spec,
            indexes: [
              ...spec.indexes,
              { name: 'unexpected_extra_idx', keys: { currency: 1 }, options: {} },
            ],
          }
        : spec
    );
    const unexpectedRes = await runProvisionCommerceSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
      strictAtlasPolicy: true,
      schemaSpec: unexpectedSpec,
    });
    assert.equal(unexpectedRes.status, 'FAIL');
    assert.equal(unexpectedRes.appliedWrites, false);
    assert.ok(unexpectedRes.conflicts.some((c) => /outside approved 2-index allowlist/i.test(c)));
    assert.equal((await countIndexes(db)).totalIndexes, 40);

    // B. Conflicting existing index (same name, mismatched options) -> FAIL, appliedWrites=false
    await db
      .collection('orders')
      .createIndex(
        { customer: 1, checkoutIdempotencyKey: 1 },
        { name: 'customer_1_checkoutIdempotencyKey_1' } // Missing unique + partialFilterExpression
      );
    const conflictNameRes = await runProvisionCommerceSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
      strictAtlasPolicy: true,
    });
    assert.equal(conflictNameRes.status, 'FAIL');
    assert.equal(conflictNameRes.appliedWrites, false);
    assert.ok(conflictNameRes.conflicts.some((c) => /OPTIONS_OR_KEY_MISMATCH/i.test(c)));
    await db.collection('orders').dropIndex('customer_1_checkoutIdempotencyKey_1');

    // C. Conflicting existing index (different name, same keys) -> FAIL, appliedWrites=false
    await db
      .collection('orders')
      .createIndex(
        { customer: 1, checkoutIdempotencyKey: 1 },
        { name: 'legacy_conflicting_idem_idx' }
      );
    const conflictKeyRes = await runProvisionCommerceSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
      strictAtlasPolicy: true,
    });
    assert.equal(conflictKeyRes.status, 'FAIL');
    assert.equal(conflictKeyRes.appliedWrites, false);
    assert.ok(conflictKeyRes.conflicts.some((c) => /already uses the same key pattern/i.test(c)));
    await db.collection('orders').dropIndex('legacy_conflicting_idem_idx');

    // D. Reservation TTL detection -> FAIL, reservationHasTtl=true, appliedWrites=false
    await db
      .collection('reservations')
      .createIndex({ expiresAt: 1 }, { name: 'forbidden_ttl_idx', expireAfterSeconds: 60 });
    const ttlRes = await runProvisionCommerceSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
      strictAtlasPolicy: true,
    });
    assert.equal(ttlRes.status, 'FAIL');
    assert.equal(ttlRes.appliedWrites, false);
    assert.equal(ttlRes.reservationHasTtl, true);
    assert.ok(ttlRes.conflicts.some((c) => /forbidden TTL index/i.test(c)));
    await db.collection('reservations').dropIndex('forbidden_ttl_idx');

    // E. Incompatible duplicate documents in orders -> FAIL, appliedWrites=false
    const dupCustomerId = new mongoose.Types.ObjectId();
    const insertRes = await db.collection('orders').insertMany([
      { customer: dupCustomerId, checkoutIdempotencyKey: 'dup-idem-key-0001' },
      { customer: dupCustomerId, checkoutIdempotencyKey: 'dup-idem-key-0001' },
    ]);
    const dupRes = await runProvisionCommerceSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
      strictAtlasPolicy: true,
    });
    assert.equal(dupRes.status, 'FAIL');
    assert.equal(dupRes.appliedWrites, false);
    assert.equal(dupRes.duplicateOrdersIdempotencyGroups, 1);
    assert.ok(dupRes.conflicts.some((c) => /incompatible duplicate/i.test(c)));
    await db
      .collection('orders')
      .deleteMany({ _id: { $in: Object.values(insertRes.insertedIds) } });

    // F. Unrelated pending schema change on non-commerce collection -> FAIL, appliedWrites=false
    await db.collection('pizzas').dropIndex('slug_1');
    const unrelatedDriftRes = await runProvisionCommerceSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
      strictAtlasPolicy: true,
    });
    assert.equal(unrelatedDriftRes.status, 'FAIL');
    assert.equal(unrelatedDriftRes.appliedWrites, false);
    assert.ok(
      unrelatedDriftRes.conflicts.some((c) => /Unrelated pending schema change.*pizzas\.slug_1/i.test(c))
    );
    await db
      .collection('pizzas')
      .createIndex(
        { slug: 1 },
        { name: 'slug_1', unique: true, partialFilterExpression: { slug: { $type: 'string' } } }
      );

    // G. Missing collection -> FAIL, appliedWrites=false, never creates collection
    await db.collection('payments').drop();
    const missingColRes = await runProvisionCommerceSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
      strictAtlasPolicy: true,
    });
    assert.equal(missingColRes.status, 'FAIL');
    assert.equal(missingColRes.appliedWrites, false);
    assert.ok(missingColRes.conflicts.some((c) => /missing.*payments/i.test(c)));
    const colsAfterReject = (await db.listCollections({}, { nameOnly: true }).toArray()).map(
      (c) => c.name
    );
    assert.equal(colsAfterReject.includes('payments'), false);
  } finally {
    await rs.stop();
  }
});

// ---------------------------------------------------------------------------
// 3. Partial Migration Recovery & Already-Existing Exact Approved Indexes Idempotency
// ---------------------------------------------------------------------------
test('STEP 29B Isolated Replica Set — supports partial migration recovery (41->42) and exact idempotency (42->42)', async () => {
  const rs = await startIsolatedReplicaSet({});
  const uri = `mongodb://127.0.0.1:${rs.port}/${rs.dbName}?replicaSet=${rs.replicaSetName}&directConnection=true`;
  assertStrictLocalTestUri(uri, rs.port, rs.dbName);

  try {
    const db = rs.connection.db;
    await seedBaseline40IndexSchema(db);

    // Pre-create ONLY index #1 (simulating an interrupted partial migration at 41 indexes)
    await db.collection('orders').createIndex(
      { customer: 1, checkoutIdempotencyKey: 1 },
      {
        name: 'customer_1_checkoutIdempotencyKey_1',
        unique: true,
        partialFilterExpression: { checkoutIdempotencyKey: { $type: 'string' } },
      }
    );
    assert.deepEqual(await countIndexes(db), { collectionCount: 9, totalIndexes: 41 });

    // Dry-run sees only index #2 missing, zero writes
    const partialDry = await runProvisionCommerceSchema({
      mode: 'dry-run',
      uri,
      expectedDbName: rs.dbName,
      strictAtlasPolicy: true,
    });
    assert.equal(partialDry.status, 'PASS');
    assert.equal(partialDry.appliedWrites, false);
    assert.deepEqual(partialDry.conflicts, []);
    const ordersPlan = partialDry.plan.find((p) => p.collectionName === 'orders');
    const paymentsPlan = partialDry.plan.find((p) => p.collectionName === 'payments');
    assert.deepEqual(ordersPlan.missingIndexes, []);
    assert.deepEqual(paymentsPlan.missingIndexes, [
      'verificationStatus_1_reconciliationStatus_1_createdAt_-1',
    ]);

    // Apply recovers cleanly by creating ONLY the remaining index #2 (41 -> 42)
    const recoverApply = await runProvisionCommerceSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
      strictAtlasPolicy: true,
    });
    assert.equal(recoverApply.status, 'PASS');
    assert.equal(recoverApply.appliedWrites, true);
    assert.deepEqual(recoverApply.createdCollections, []);
    assert.deepEqual(recoverApply.createdIndexes, [
      'payments.verificationStatus_1_reconciliationStatus_1_createdAt_-1',
    ]);
    assert.equal(recoverApply.databaseTotalsBefore.totalIndexes, 41);
    assert.equal(recoverApply.databaseTotalsAfter.totalIndexes, 42);
    assert.equal(recoverApply.reservationHasTtl, false);

    // Re-running apply when both exact approved indexes already exist is a 0-write no-op (42 -> 42)
    const replayApply = await runProvisionCommerceSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
      strictAtlasPolicy: true,
    });
    assert.equal(replayApply.status, 'PASS');
    assert.equal(replayApply.appliedWrites, false);
    assert.deepEqual(replayApply.createdIndexes, []);
    assert.equal(replayApply.databaseTotalsBefore.totalIndexes, 42);
    assert.equal(replayApply.databaseTotalsAfter.totalIndexes, 42);
    assert.equal(replayApply.reservationHasTtl, false);
  } finally {
    await rs.stop();
  }
});

// ---------------------------------------------------------------------------
// 4. FINDING-01 Regression — Dedicated Connection Model Binding & Commerce Read Routes
// ---------------------------------------------------------------------------
test('STEP 29B FINDING-01 — bindDedicatedAtlasModels binds all 9 models to dedicated connection while global mongoose stays disconnected and write lock holds', async () => {
  // Confirm default global mongoose connection is disconnected so fallback would fail/hang
  assert.equal(mongoose.connection.readyState, 0);

  const rs = await startIsolatedReplicaSet({});
  let server = null;

  try {
    const db = rs.connection.db;
    await seedBaseline40IndexSchema(db);
    // Also create the 2 approved commerce indexes in the isolated replica set
    await db.collection('orders').createIndex(
      { customer: 1, checkoutIdempotencyKey: 1 },
      {
        name: 'customer_1_checkoutIdempotencyKey_1',
        unique: true,
        partialFilterExpression: { checkoutIdempotencyKey: { $type: 'string' } },
      }
    );
    await db
      .collection('payments')
      .createIndex(
        { verificationStatus: 1, reconciliationStatus: 1, createdAt: -1 },
        { name: 'verificationStatus_1_reconciliationStatus_1_createdAt_-1' }
      );

    // Bind ALL 9 models via the exact helper used by devAtlasServer.js
    const boundModels = bindDedicatedAtlasModels(rs.connection);
    const expectedCollectionMap = {
      User: 'users',
      AuthToken: 'authtokens',
      AuthSession: 'authsessions',
      Pizza: 'pizzas',
      Ingredient: 'ingredients',
      StockMovement: 'stockmovements',
      Order: 'orders',
      Payment: 'payments',
      Reservation: 'reservations',
    };
    assert.deepEqual(Object.keys(boundModels).sort(), Object.keys(expectedCollectionMap).sort());
    for (const [modelName, colName] of Object.entries(expectedCollectionMap)) {
      assert.equal(boundModels[modelName].db, rs.connection, `${modelName} must use dedicated connection`);
      assert.equal(
        boundModels[modelName].collection.collectionName,
        colName,
        `${modelName} must preserve collection name "${colName}"`
      );
    }

    // Confirm autoCreate=false and autoIndex=false remain preserved globally
    assert.equal(mongoose.get('autoCreate'), false);
    assert.equal(mongoose.get('autoIndex'), false);

    // Seed 1 synthetic customer & 1 synthetic admin strictly on the dedicated isolated connection
    const customerPassword = 'Customer!Pass29B#99';
    const adminPassword = 'Admin!Pass29B#99';
    await boundModels.User.create([
      {
        fullName: 'Step29B Customer',
        email: 'step29b.customer@example.test',
        passwordHash: await hashPassword(customerPassword),
        role: 'customer',
        isEmailVerified: true,
        accountStatus: 'active',
      },
      {
        fullName: 'Step29B Admin',
        email: 'step29b.admin@example.test',
        passwordHash: await hashPassword(adminPassword),
        role: 'admin',
        isEmailVerified: true,
        accountStatus: 'active',
      },
    ]);

    const jwtSecret = crypto.randomBytes(64).toString('hex');
    const authConfig = loadAuthConfig({
      NODE_ENV: 'development',
      AUTH_ENABLED: 'true',
      JWT_ACCESS_SECRET: jwtSecret,
      JWT_ACCESS_EXPIRES_IN: '15m',
      JWT_ISSUER: 'pizza-rush',
      JWT_AUDIENCE: 'pizza-rush-api',
      SESSION_ABSOLUTE_DAYS: '7',
      SESSION_IDLE_HOURS: '24',
      REFRESH_COOKIE_NAME: 'pizza_rush_rt',
      REFRESH_COOKIE_SAMESITE: 'strict',
      COOKIE_ALLOW_INSECURE_HTTP: 'true',
      CORS_ALLOWED_ORIGINS: ORIGIN,
    });
    const emailConfig = loadEmailConfig({ EMAIL_ENABLED: 'false', FRONTEND_URL: ORIGIN });
    const commerceConfig = loadCommerceConfig({ COMMERCE_WRITES_ENABLED: 'false' });
    const paymentConfig = loadPaymentConfig({ PAYMENTS_ENABLED: 'false', PAYMENT_MODE: 'test' });

    const app = createApp({
      authConfig,
      emailConfig,
      commerceConfig,
      paymentConfig,
      models: boundModels,
    });

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Login both synthetic accounts on the isolated server
    const custLogin = await httpJson(baseUrl, 'POST', '/api/auth/login', {
      headers: { 'X-CSRF-Protection': '1' },
      body: { email: 'step29b.customer@example.test', password: customerPassword },
    });
    assert.equal(custLogin.status, 200);
    const custToken = custLogin.json.data.accessToken;

    const adminLogin = await httpJson(baseUrl, 'POST', '/api/auth/login', {
      headers: { 'X-CSRF-Protection': '1' },
      body: { email: 'step29b.admin@example.test', password: adminPassword },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.data.accessToken;

    // Verify all 5 read-only commerce routes execute against the dedicated connection
    const customerOrders = await httpJson(baseUrl, 'GET', '/api/orders', {
      headers: { Authorization: `Bearer ${custToken}` },
    });
    assert.equal(customerOrders.status, 200);
    assert.equal(customerOrders.json.success, true);
    assert.deepEqual(customerOrders.json.items, []);

    for (const adminPath of [
      '/api/admin/commerce/overview',
      '/api/admin/orders',
      '/api/admin/payments',
      '/api/admin/reservations',
    ]) {
      const resp = await httpJson(baseUrl, 'GET', adminPath, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(resp.status, 200, `Expected 200 for ${adminPath}, got ${resp.status}`);
      assert.equal(resp.json.success, true);
    }

    // RBAC preserved: customer blocked from admin commerce overview (403) & unauth blocked (401)
    const forbidden = await httpJson(baseUrl, 'GET', '/api/admin/commerce/overview', {
      headers: { Authorization: `Bearer ${custToken}` },
    });
    assert.equal(forbidden.status, 403);
    const unauth = await httpJson(baseUrl, 'GET', '/api/orders');
    assert.equal(unauth.status, 401);

    // Fail-closed payment & commerce write locks preserved
    const blockedCheckout = await httpJson(baseUrl, 'POST', '/api/orders/checkout', {
      headers: {
        Authorization: `Bearer ${custToken}`,
        'X-CSRF-Protection': '1',
      },
      body: {},
    });
    assert.equal(blockedCheckout.status, 503);
    assert.equal(blockedCheckout.json.code, 'PAYMENTS_DISABLED');

    const fakeOrderId = new mongoose.Types.ObjectId().toString();
    const blockedAdminWrite = await httpJson(
      baseUrl,
      'PATCH',
      `/api/admin/orders/${fakeOrderId}/status`,
      {
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'X-CSRF-Protection': '1',
        },
        body: { fulfillmentStatus: 'in_kitchen' },
      }
    );
    assert.equal(blockedAdminWrite.status, 503);
    assert.equal(blockedAdminWrite.json.code, 'COMMERCE_WRITES_DISABLED');

    // Verify commerceGuards also locks live Atlas target via bound OrderModel.db even if writes flag were true
    const atlasGuards = createCommerceGuards({
      commerceConfig: loadCommerceConfig({
        COMMERCE_WRITES_ENABLED: 'true',
        ALLOW_LIVE_ATLAS_COMMERCE_WRITES: 'false',
      }),
      paymentConfig,
      OrderModel: {
        db: { host: EXPECTED_ATLAS_HOST, name: EXPECTED_ATLAS_DB },
      },
    });
    assert.equal(atlasGuards.isLiveAtlasTarget(), true);
    let capturedErr = null;
    atlasGuards.requireCommerceWritesEnabled({}, {}, (err) => {
      capturedErr = err;
    });
    assert.ok(capturedErr);
    assert.equal(capturedErr.statusCode, 503);
    assert.equal(capturedErr.code, 'LIVE_ATLAS_COMMERCE_LOCKED');

    // Global mongoose connection remained disconnected throughout
    assert.equal(mongoose.connection.readyState, 0);
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await rs.stop();
  }
});
