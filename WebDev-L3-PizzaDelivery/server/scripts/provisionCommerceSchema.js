/**
 * PIZZA RUSH — Guarded Phase 05 Commerce Schema Provisioning CLI (Steps 23 & 29B)
 *
 * Strictly manages the 2 additive Phase 05 indexes (target: 40 -> 42 total Atlas indexes):
 *   1. orders.customer_1_checkoutIdempotencyKey_1 (unique, partialFilterExpression string)
 *   2. payments.verificationStatus_1_reconciliationStatus_1_createdAt_-1
 *
 * Safeguards:
 * - Dry-run by default (--dry-run / --atlas-dry-run / --spec-only).
 * - Local loopback --apply allowed for isolated tests only.
 * - Live Atlas --atlas-apply requires explicit --confirm-atlas-apply confirmation,
 *   exact PizzaRushCluster / pizza_rush identity, strict authorized TLS, all 9 existing
 *   collections present, exact 2-index allowlist, zero unrelated pending schema changes,
 *   zero conflicts, zero incompatible duplicate documents, and Reservation NO-TTL invariant.
 * - Never creates/drops collections on Atlas, never drops/renames/modifies existing indexes,
 *   and never uses syncIndexes().
 */

const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const { ensureSrvDnsResolvers } = require('../config/db');

mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const Order = require('../models/Order');
const Payment = require('../models/Payment');
const Reservation = require('../models/Reservation');
const {
  EXPECTED_ATLAS_HOST,
  EXPECTED_ATLAS_DB,
  sanitizeErrorText,
} = require('./provisionCatalogSchema');
const { APPROVED_ALL_SCHEMA_SPEC } = require('./provisionAllSchema');

const APPROVED_COMMERCE_MODELS = Object.freeze([
  { modelName: 'Order', model: Order },
  { modelName: 'Payment', model: Payment },
  { modelName: 'Reservation', model: Reservation },
]);

const REQUIRED_ALL_COLLECTIONS = Object.freeze([
  'users',
  'authtokens',
  'authsessions',
  'pizzas',
  'ingredients',
  'orders',
  'payments',
  'reservations',
  'stockmovements',
]);

const COMMERCE_COLLECTION_NAMES = Object.freeze(new Set(['orders', 'payments', 'reservations']));

const APPROVED_ADDITIVE_COMMERCE_INDEXES = Object.freeze(
  new Set([
    'orders.customer_1_checkoutIdempotencyKey_1',
    'payments.verificationStatus_1_reconciliationStatus_1_createdAt_-1',
  ])
);

const FORBIDDEN_INDEX_REMOVAL_FLAGS = Object.freeze(
  new Set([
    '--drop',
    '--drop-index',
    '--drop-indexes',
    '--remove-index',
    '--remove-indexes',
    '--sync-indexes',
    '--replace-indexes',
    '--force',
  ])
);

function normalizeSchemaIndexes(model) {
  return model.schema.indexes().map(([keys, opts]) => {
    const cleanOpts = {};
    if (opts.unique) cleanOpts.unique = true;
    if (opts.sparse) cleanOpts.sparse = true;
    if (opts.expireAfterSeconds !== undefined) {
      cleanOpts.expireAfterSeconds = opts.expireAfterSeconds;
    }
    if (opts.partialFilterExpression) {
      cleanOpts.partialFilterExpression = opts.partialFilterExpression;
    }
    const defaultName = Object.entries(keys)
      .map(([k, v]) => `${k}_${v}`)
      .join('_');
    return {
      name: opts.name || defaultName,
      keys,
      options: cleanOpts,
    };
  });
}

const APPROVED_COMMERCE_SCHEMA_SPEC = Object.freeze(
  APPROVED_COMMERCE_MODELS.map(({ modelName, model }) => ({
    modelName,
    collectionName: model.collection.collectionName,
    indexes: normalizeSchemaIndexes(model),
  }))
);

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

function compareIndex(expected, actual) {
  const expKeys = JSON.stringify(Object.entries(expected.keys));
  const actKeys = JSON.stringify(Object.entries(actual.key || {}));
  if (expKeys !== actKeys) return 'OPTIONS_OR_KEY_MISMATCH';
  if (Boolean(expected.options.unique) !== Boolean(actual.unique)) return 'OPTIONS_OR_KEY_MISMATCH';
  if (Boolean(expected.options.sparse) !== Boolean(actual.sparse)) return 'OPTIONS_OR_KEY_MISMATCH';
  if (expected.options.expireAfterSeconds !== actual.expireAfterSeconds) {
    return 'OPTIONS_OR_KEY_MISMATCH';
  }
  if (
    stableJson(expected.options.partialFilterExpression || null) !==
    stableJson(actual.partialFilterExpression || null)
  ) {
    return 'OPTIONS_OR_KEY_MISMATCH';
  }
  return 'EXISTS_AND_MATCHES';
}

function validateAtlasTlsConfiguration({ uri = null, tlsOptions = null } = {}) {
  if (uri) {
    let parsed;
    try {
      parsed = new URL(uri);
    } catch {
      throw new Error('Target MongoDB URI is not a valid URL. Failing closed.');
    }
    for (const [rawKey, rawVal] of parsed.searchParams.entries()) {
      const key = String(rawKey).trim().toLowerCase();
      const val = String(rawVal).trim().toLowerCase();
      if ((key === 'tls' || key === 'ssl') && val === 'false') {
        throw new Error(
          'Safety violation: invalid TLS configuration — URI disables TLS/SSL. Failing closed.'
        );
      }
      if (
        (key === 'tlsinsecure' ||
          key === 'tlsallowinvalidcertificates' ||
          key === 'tlsallowinvalidhostnames') &&
        val === 'true'
      ) {
        throw new Error(
          `Safety violation: invalid TLS configuration — URI sets insecure parameter "${rawKey}=${rawVal}". Failing closed.`
        );
      }
      if (key === 'sslvalidate' && val === 'false') {
        throw new Error(
          'Safety violation: invalid TLS configuration — URI disables SSL certificate validation. Failing closed.'
        );
      }
    }
  }

  const effective = {
    tls: true,
    tlsAllowInvalidCertificates: false,
    tlsAllowInvalidHostnames: false,
    ...(tlsOptions && typeof tlsOptions === 'object' ? tlsOptions : {}),
  };

  if (
    effective.tls !== true ||
    effective.tlsAllowInvalidCertificates !== false ||
    effective.tlsAllowInvalidHostnames !== false ||
    effective.tlsInsecure === true ||
    effective.rejectUnauthorized === false
  ) {
    throw new Error(
      'Safety violation: invalid TLS configuration — strict authorized TLS (tls=true, certificate and hostname validation enabled) is mandatory.'
    );
  }

  return {
    tls: true,
    tlsAllowInvalidCertificates: false,
    tlsAllowInvalidHostnames: false,
  };
}

function parseCliArgs(argv = process.argv.slice(2)) {
  const args = argv.filter((arg) => arg !== '--');
  let hasDryRun = false;
  let hasApply = false;
  let hasSpecOnly = false;
  let atlasDryRun = false;
  let atlasApply = false;
  let confirmAtlasApply = false;
  let uri = null;
  let expectedDbName = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (FORBIDDEN_INDEX_REMOVAL_FLAGS.has(arg)) {
      throw new Error(
        `Safety violation: unauthorized index removal or sync flag "${arg}" is strictly forbidden.`
      );
    }
    if (arg === '--dry-run') {
      hasDryRun = true;
    } else if (arg === '--apply') {
      hasApply = true;
    } else if (arg === '--spec-only') {
      hasSpecOnly = true;
    } else if (arg === '--atlas-dry-run') {
      atlasDryRun = true;
    } else if (arg === '--atlas-apply') {
      atlasApply = true;
    } else if (arg === '--confirm-atlas-apply') {
      confirmAtlasApply = true;
    } else if (arg === '--uri' && i + 1 < args.length) {
      uri = String(args[i + 1]).trim();
      i += 1;
    } else if (arg === '--db' && i + 1 < args.length) {
      expectedDbName = String(args[i + 1]).trim();
      i += 1;
    } else {
      throw new Error(`Unsupported CLI argument: ${arg}`);
    }
  }

  if (atlasApply && !confirmAtlasApply) {
    throw new Error(
      'Safety guard: bare --atlas-apply is locked (locked during Step 23); live Atlas provisioning requires explicit --atlas-apply --confirm-atlas-apply confirmation.'
    );
  }
  if (confirmAtlasApply && !atlasApply) {
    throw new Error('Safety guard: --confirm-atlas-apply cannot be used without --atlas-apply.');
  }
  if (hasDryRun && hasApply) {
    throw new Error('Contradictory arguments: cannot combine --dry-run and --apply.');
  }
  if (atlasDryRun && hasApply) {
    throw new Error(
      'Safety guard: --atlas-dry-run is strictly read-only and cannot be combined with --apply.'
    );
  }
  if (atlasDryRun && atlasApply) {
    throw new Error('Contradictory arguments: cannot combine --atlas-dry-run and --atlas-apply.');
  }
  if (hasDryRun && atlasApply) {
    throw new Error('Contradictory arguments: cannot combine --dry-run and --atlas-apply.');
  }
  if (hasApply && atlasApply) {
    throw new Error('Contradictory arguments: cannot combine local --apply and --atlas-apply.');
  }
  if (hasSpecOnly && (hasApply || atlasDryRun || atlasApply)) {
    throw new Error('Contradictory arguments: --spec-only cannot be combined with target flags.');
  }
  if ((atlasDryRun || atlasApply) && uri) {
    throw new Error(
      'Safety guard: Atlas modes must read ATLAS_MONGODB_URI privately from server/.env.atlas and cannot accept --uri on CLI.'
    );
  }

  const mode = hasSpecOnly ? 'spec-only' : atlasApply || hasApply ? 'apply' : 'dry-run';
  return { mode, atlasDryRun, atlasApply, confirmAtlasApply, uri, expectedDbName };
}

function assertReservationNoTtlInvariant(specList = APPROVED_COMMERCE_SCHEMA_SPEC) {
  const resSpec = specList.find((s) => s.collectionName === 'reservations');
  if (!resSpec) {
    throw new Error('Safety violation: reservations specification missing.');
  }
  if (resSpec.indexes.some((idx) => idx.options.expireAfterSeconds !== undefined)) {
    throw new Error('Safety violation: Reservation schema must never define a TTL index.');
  }
}

function validateTargetUri({
  uri,
  mode,
  atlasDryRun = false,
  atlasApply = false,
  confirmAtlasApply = false,
  expectedDbName = null,
  tlsOptions = null,
}) {
  const trimmed = String(uri || '').trim();
  if (!trimmed || trimmed.includes('<')) {
    throw new Error('Target MongoDB URI is missing or contains placeholders. Failing closed.');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Target MongoDB URI is not a valid URL. Failing closed.');
  }

  const dbFromUri = parsed.pathname.replace(/^\/+/, '').split('/')[0];
  if (!dbFromUri) {
    throw new Error('Target MongoDB URI must explicitly specify a database name. Failing closed.');
  }

  const isSrv = trimmed.startsWith('mongodb+srv://');
  const isLoopback =
    parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1';

  if (atlasDryRun) {
    if (mode !== 'dry-run' || atlasApply) {
      throw new Error('Atlas dry-run mode is strictly read-only.');
    }
    if (!isSrv || parsed.hostname !== EXPECTED_ATLAS_HOST || dbFromUri !== EXPECTED_ATLAS_DB) {
      throw new Error(
        `Refusing Atlas dry-run on unexpected target (expected dedicated PizzaRushCluster / ${EXPECTED_ATLAS_DB}).`
      );
    }
    validateAtlasTlsConfiguration({ uri: trimmed, tlsOptions });
    return { uri: trimmed, dbName: dbFromUri, targetType: 'dedicated-atlas-readonly' };
  }

  if (atlasApply) {
    if (!confirmAtlasApply) {
      throw new Error(
        'Safety guard: explicit confirmAtlasApply=true approval is required for live Atlas index provisioning.'
      );
    }
    if (mode !== 'apply') {
      throw new Error('Invalid mode for --atlas-apply. Failing closed.');
    }
    if (!isSrv || parsed.hostname !== EXPECTED_ATLAS_HOST || dbFromUri !== EXPECTED_ATLAS_DB) {
      throw new Error(
        `Refusing Atlas apply on unexpected target (expected dedicated PizzaRushCluster / ${EXPECTED_ATLAS_DB}).`
      );
    }
    if (expectedDbName && expectedDbName !== EXPECTED_ATLAS_DB) {
      throw new Error(
        `Database target mismatch: expected "${EXPECTED_ATLAS_DB}", got "${expectedDbName}".`
      );
    }
    validateAtlasTlsConfiguration({ uri: trimmed, tlsOptions });
    return { uri: trimmed, dbName: dbFromUri, targetType: 'dedicated-atlas-apply' };
  }

  if (isSrv || !isLoopback) {
    throw new Error(
      'Refusing non-local or Atlas URI without explicit guarded Atlas mode (--atlas-dry-run or --atlas-apply --confirm-atlas-apply).'
    );
  }

  if (dbFromUri === EXPECTED_ATLAS_DB) {
    throw new Error(
      `Refusing to target database "${EXPECTED_ATLAS_DB}" on local host. Use an isolated local test DB.`
    );
  }

  if (expectedDbName && dbFromUri !== expectedDbName) {
    throw new Error(
      `Database target mismatch: URI specifies "${dbFromUri}", expected "${expectedDbName}".`
    );
  }

  return { uri: trimmed, dbName: dbFromUri, targetType: 'local-loopback' };
}

function loadPrivateAtlasUri(atlasEnvPath = path.resolve(__dirname, '../.env.atlas')) {
  if (!fs.existsSync(atlasEnvPath)) {
    throw new Error('server/.env.atlas not found. Failing closed without local fallback.');
  }
  const parsed = dotenv.parse(fs.readFileSync(atlasEnvPath, 'utf8'));
  const rawUri = String(parsed.ATLAS_MONGODB_URI || '').trim();
  if (!rawUri || rawUri.includes('<')) {
    throw new Error('ATLAS_MONGODB_URI in server/.env.atlas is missing or contains placeholders.');
  }
  return rawUri;
}

async function countAllDatabaseIndexes(db) {
  const cols = await db.listCollections({}, { nameOnly: true }).toArray();
  let total = 0;
  for (const c of cols) {
    const idxList = await db.collection(c.name).listIndexes().toArray();
    total += idxList.length;
  }
  return { collectionCount: cols.length, totalIndexes: total };
}

async function checkOrdersIdempotencyDuplicates(db) {
  const duplicates = await db
    .collection('orders')
    .aggregate([
      { $match: { checkoutIdempotencyKey: { $type: 'string' } } },
      {
        $group: {
          _id: { customer: '$customer', checkoutIdempotencyKey: '$checkoutIdempotencyKey' },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $limit: 5 },
    ])
    .toArray();
  return duplicates.length;
}

async function runProvisionCommerceSchema({
  mode = 'dry-run',
  atlasDryRun = false,
  atlasApply = false,
  confirmAtlasApply = false,
  uri = null,
  expectedDbName = null,
  atlasEnvPath = path.resolve(__dirname, '../.env.atlas'),
  tlsOptions = null,
  strictAtlasPolicy = false,
  schemaSpec = APPROVED_COMMERCE_SCHEMA_SPEC,
  allSchemaSpec = APPROVED_ALL_SCHEMA_SPEC,
  dropIndexes = false,
  removeIndexes = null,
  syncIndexes = false,
  replaceIndexes = false,
} = {}) {
  if (
    dropIndexes ||
    syncIndexes ||
    replaceIndexes ||
    (Array.isArray(removeIndexes) && removeIndexes.length > 0) ||
    Boolean(removeIndexes && !Array.isArray(removeIndexes))
  ) {
    throw new Error(
      'Safety violation: unauthorized index removal, replacement, or syncIndexes() is strictly forbidden.'
    );
  }

  assertReservationNoTtlInvariant(schemaSpec);

  const expectedAppIndexes = schemaSpec.reduce((sum, s) => sum + s.indexes.length, 0);
  const expectedDefaultIdIndexes = schemaSpec.length;

  if (mode === 'spec-only') {
    return {
      status: 'PASS',
      mode: 'spec-only',
      appliedWrites: false,
      collectionsCount: schemaSpec.length,
      expectedAppIndexes,
      expectedDefaultIdIndexes,
      totalExpectedIndexes: expectedAppIndexes + expectedDefaultIdIndexes,
      approvedAdditiveIndexes: Array.from(APPROVED_ADDITIVE_COMMERCE_INDEXES),
      reservationHasTtl: false,
      collections: schemaSpec,
    };
  }

  const isAtlas = Boolean(atlasDryRun || atlasApply);
  if (isAtlas || tlsOptions !== null) {
    validateAtlasTlsConfiguration({ tlsOptions });
  }

  let resolvedUri = uri || '';
  if (isAtlas) {
    resolvedUri = resolvedUri || loadPrivateAtlasUri(atlasEnvPath);
  } else {
    resolvedUri = resolvedUri || process.env.COMMERCE_MONGODB_URI || '';
  }

  const target = validateTargetUri({
    uri: resolvedUri,
    mode,
    atlasDryRun,
    atlasApply,
    confirmAtlasApply,
    expectedDbName,
    tlsOptions,
  });

  const enforceStrictAtlasGuards =
    target.targetType === 'dedicated-atlas-apply' || Boolean(strictAtlasPolicy);

  if (isAtlas) {
    ensureSrvDnsResolvers(target.uri);
  }

  const validatedTls = isAtlas
    ? validateAtlasTlsConfiguration({ uri: target.uri, tlsOptions })
    : {};

  const conn = await mongoose
    .createConnection(target.uri, {
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000,
      autoCreate: false,
      autoIndex: false,
      ...validatedTls,
    })
    .asPromise();

  try {
    if (conn.name !== target.dbName) {
      throw new Error(`Connected to unexpected database "${conn.name}"; expected "${target.dbName}".`);
    }

    const db = conn.db;
    await db.admin().command({ ping: 1 });

    if (target.targetType === 'dedicated-atlas-apply') {
      const connStatus = await db.admin().command({ connectionStatus: 1, showPrivileges: false });
      const roles =
        (connStatus && connStatus.authInfo && connStatus.authInfo.authenticatedUserRoles) || [];
      const scopedOk =
        roles.length === 1 && roles[0].role === 'readWrite' && roles[0].db === EXPECTED_ATLAS_DB;
      if (!scopedOk) {
        throw new Error(
          'Atlas database user does not match required least-privilege role readWrite@pizza_rush. Failing closed.'
        );
      }
    }

    const beforeTotals = await countAllDatabaseIndexes(db);
    const existingCols = new Set(
      (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
    );

    const plan = [];
    const conflicts = [];
    let reservationHasTtl = false;
    let duplicateOrdersIdempotencyGroups = 0;

    if (enforceStrictAtlasGuards) {
      const missingCoreCols = REQUIRED_ALL_COLLECTIONS.filter((c) => !existingCols.has(c));
      if (missingCoreCols.length > 0) {
        conflicts.push(
          `Expected all 9 provisioned collections before additive commerce indexing; missing: ${missingCoreCols.join(', ')}`
        );
      }

      // Confirm zero unrelated pending or conflicting schema changes across the 6 non-commerce collections.
      for (const nonCommerceSpec of allSchemaSpec) {
        if (COMMERCE_COLLECTION_NAMES.has(nonCommerceSpec.collectionName)) continue;
        if (!existingCols.has(nonCommerceSpec.collectionName)) continue;
        const actualOtherIndexes = await db
          .collection(nonCommerceSpec.collectionName)
          .listIndexes()
          .toArray();
        const actualOtherByName = new Map(actualOtherIndexes.map((idx) => [idx.name, idx]));
        for (const expIdx of nonCommerceSpec.indexes) {
          const found = actualOtherByName.get(expIdx.name);
          if (!found) {
            conflicts.push(
              `Unrelated pending schema change detected: ${nonCommerceSpec.collectionName}.${expIdx.name} is missing.`
            );
          } else if (compareIndex(expIdx, found) !== 'EXISTS_AND_MATCHES') {
            conflicts.push(
              `Unrelated schema conflict detected on ${nonCommerceSpec.collectionName}.${expIdx.name}.`
            );
          }
        }
      }
    }

    const preExistingIndexNamesByCollection = new Map();

    for (const spec of schemaSpec) {
      const colExists = existingCols.has(spec.collectionName);
      if (enforceStrictAtlasGuards && !colExists) {
        conflicts.push(
          `Required commerce collection "${spec.collectionName}" is missing; refusing collection creation during additive index migration.`
        );
      }

      const actualIndexes = colExists
        ? await db.collection(spec.collectionName).listIndexes().toArray()
        : [];
      preExistingIndexNamesByCollection.set(
        spec.collectionName,
        new Set(actualIndexes.map((idx) => idx.name))
      );
      const docCount = colExists ? await db.collection(spec.collectionName).countDocuments({}) : 0;

      if (spec.collectionName === 'reservations') {
        if (actualIndexes.some((idx) => idx.expireAfterSeconds !== undefined)) {
          reservationHasTtl = true;
          conflicts.push('reservations: forbidden TTL index detected on existing collection');
        }
      }

      const actualByName = new Map(actualIndexes.map((idx) => [idx.name, idx]));
      const actualByKeySig = new Map(
        actualIndexes.map((idx) => [JSON.stringify(Object.entries(idx.key || {})), idx])
      );
      const missingIndexes = [];
      const matchingIndexes = [];

      for (const expIdx of spec.indexes) {
        const fullName = `${spec.collectionName}.${expIdx.name}`;
        const found = actualByName.get(expIdx.name);
        if (!found) {
          const keySig = JSON.stringify(Object.entries(expIdx.keys));
          const sameKeyOtherName = actualByKeySig.get(keySig);
          if (sameKeyOtherName) {
            conflicts.push(
              `${fullName}: conflicting existing index "${sameKeyOtherName.name}" already uses the same key pattern.`
            );
          } else if (
            enforceStrictAtlasGuards &&
            !APPROVED_ADDITIVE_COMMERCE_INDEXES.has(fullName)
          ) {
            conflicts.push(
              `Unexpected proposed index outside approved 2-index allowlist: ${fullName}`
            );
          } else {
            missingIndexes.push(expIdx.name);
          }
        } else {
          const cmp = compareIndex(expIdx, found);
          if (cmp === 'EXISTS_AND_MATCHES') {
            matchingIndexes.push(expIdx.name);
          } else {
            conflicts.push(`${fullName}: ${cmp}`);
          }
        }
      }

      if (
        colExists &&
        spec.collectionName === 'orders' &&
        missingIndexes.includes('customer_1_checkoutIdempotencyKey_1')
      ) {
        duplicateOrdersIdempotencyGroups = await checkOrdersIdempotencyDuplicates(db);
        if (duplicateOrdersIdempotencyGroups > 0) {
          conflicts.push(
            `orders.customer_1_checkoutIdempotencyKey_1: found ${duplicateOrdersIdempotencyGroups} incompatible duplicate (customer, checkoutIdempotencyKey) document group(s).`
          );
        }
      }

      plan.push({
        collectionName: spec.collectionName,
        exists: colExists,
        documentCount: docCount,
        missingIndexes,
        matchingIndexes,
      });
    }

    if (conflicts.length > 0) {
      return {
        status: 'FAIL',
        mode,
        targetType: target.targetType,
        database: conn.name,
        appliedWrites: false,
        reservationHasTtl,
        duplicateOrdersIdempotencyGroups,
        databaseTotalsBefore: beforeTotals,
        databaseTotalsAfter: beforeTotals,
        conflicts,
        plan,
      };
    }

    let appliedWrites = false;
    const createdCollections = [];
    const createdIndexes = [];
    const skippedIndexes = [];

    if (mode === 'apply') {
      if (
        atlasDryRun ||
        (target.targetType !== 'local-loopback' && target.targetType !== 'dedicated-atlas-apply')
      ) {
        throw new Error('Safety violation: refusing apply mode on unauthorized target.');
      }

      for (const spec of schemaSpec) {
        if (!existingCols.has(spec.collectionName)) {
          if (enforceStrictAtlasGuards) {
            throw new Error(
              `Refusing to create collection "${spec.collectionName}" during additive index step.`
            );
          }
          await db.createCollection(spec.collectionName);
          createdCollections.push(spec.collectionName);
          appliedWrites = true;
        }
        const col = db.collection(spec.collectionName);
        const existingIdxNames = new Set((await col.listIndexes().toArray()).map((i) => i.name));
        for (const expIdx of spec.indexes) {
          const fullName = `${spec.collectionName}.${expIdx.name}`;
          if (!existingIdxNames.has(expIdx.name)) {
            if (enforceStrictAtlasGuards && !APPROVED_ADDITIVE_COMMERCE_INDEXES.has(fullName)) {
              throw new Error(`Refusing unapproved live Atlas index creation: ${fullName}`);
            }
            await col.createIndex(expIdx.keys, { name: expIdx.name, ...expIdx.options });
            createdIndexes.push(fullName);
            appliedWrites = true;
          } else {
            skippedIndexes.push(fullName);
          }
        }

        // Verify zero pre-existing indexes were dropped or removed.
        const postIdxNames = new Set((await col.listIndexes().toArray()).map((i) => i.name));
        for (const priorName of preExistingIndexNamesByCollection.get(spec.collectionName) || []) {
          if (!postIdxNames.has(priorName)) {
            throw new Error(
              `Safety violation: pre-existing index "${spec.collectionName}.${priorName}" disappeared.`
            );
          }
        }
      }
    }

    const afterTotals = await countAllDatabaseIndexes(db);

    return {
      status: 'PASS',
      mode,
      targetType: target.targetType,
      database: conn.name,
      appliedWrites,
      collectionsChecked: plan.length,
      expectedAppIndexes,
      expectedDefaultIdIndexes,
      totalExpectedIndexes: expectedAppIndexes + expectedDefaultIdIndexes,
      approvedAdditiveIndexes: Array.from(APPROVED_ADDITIVE_COMMERCE_INDEXES),
      duplicateOrdersIdempotencyGroups,
      databaseTotalsBefore: beforeTotals,
      databaseTotalsAfter: afterTotals,
      reservationHasTtl: false,
      createdCollections,
      createdIndexes,
      skippedIndexes,
      conflicts: [],
      plan,
    };
  } finally {
    if (conn.readyState !== 0) {
      await conn.close().catch(() => {});
    }
  }
}

if (require.main === module) {
  (async () => {
    const cli = parseCliArgs(process.argv.slice(2));
    const result = await runProvisionCommerceSchema(cli);
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'PASS') {
      process.exit(1);
    }
  })().catch((err) => {
    console.error(
      JSON.stringify({
        status: 'FAIL',
        appliedWrites: false,
        error: sanitizeErrorText(err.message),
      })
    );
    process.exit(1);
  });
}

module.exports = {
  EXPECTED_ATLAS_HOST,
  EXPECTED_ATLAS_DB,
  REQUIRED_ALL_COLLECTIONS,
  APPROVED_ADDITIVE_COMMERCE_INDEXES,
  APPROVED_COMMERCE_SCHEMA_SPEC,
  FORBIDDEN_INDEX_REMOVAL_FLAGS,
  validateAtlasTlsConfiguration,
  parseCliArgs,
  validateTargetUri,
  runProvisionCommerceSchema,
};
