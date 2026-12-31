/**
 * PIZZA RUSH — Guarded Phase 05 Commerce Schema Provisioning CLI (Step 23)
 *
 * Strictly manages the 2 additive Phase 05 indexes (target: 40 -> 42 total Atlas indexes):
 *   1. orders.customer_1_checkoutIdempotencyKey_1 (unique, partialFilterExpression string)
 *   2. payments.verificationStatus_1_reconciliationStatus_1_createdAt_-1
 *
 * Safeguards:
 * - Dry-run by default (--dry-run / --atlas-dry-run / --spec-only).
 * - Local loopback --apply allowed for isolated tests only.
 * - Live Atlas --atlas-apply is strictly gated and blocked until Step 29 explicit approval.
 * - Never drops collections or indexes; never uses syncIndexes; verifies Reservation NO-TTL.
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

const APPROVED_COMMERCE_MODELS = Object.freeze([
  { modelName: 'Order', model: Order },
  { modelName: 'Payment', model: Payment },
  { modelName: 'Reservation', model: Reservation },
]);

const APPROVED_ADDITIVE_COMMERCE_INDEXES = Object.freeze(
  new Set([
    'orders.customer_1_checkoutIdempotencyKey_1',
    'payments.verificationStatus_1_reconciliationStatus_1_createdAt_-1',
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

function parseCliArgs(argv = process.argv.slice(2)) {
  const args = argv.filter((arg) => arg !== '--');
  let hasDryRun = false;
  let hasApply = false;
  let hasSpecOnly = false;
  let atlasDryRun = false;
  let uri = null;
  let expectedDbName = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--dry-run') {
      hasDryRun = true;
    } else if (arg === '--apply') {
      hasApply = true;
    } else if (arg === '--spec-only') {
      hasSpecOnly = true;
    } else if (arg === '--atlas-dry-run') {
      atlasDryRun = true;
    } else if (arg === '--atlas-apply') {
      throw new Error(
        'Safety guard: --atlas-apply is locked during Step 23. Live Atlas index provisioning requires explicit Step 29 approval.'
      );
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

  if (hasDryRun && hasApply) {
    throw new Error('Contradictory arguments: cannot combine --dry-run and --apply.');
  }
  if (atlasDryRun && hasApply) {
    throw new Error('Safety guard: --atlas-dry-run is strictly read-only and cannot be combined with --apply.');
  }
  if (hasSpecOnly && (hasApply || atlasDryRun)) {
    throw new Error('Contradictory arguments: --spec-only cannot be combined with target flags.');
  }
  if (atlasDryRun && uri) {
    throw new Error(
      'Safety guard: --atlas-dry-run must read ATLAS_MONGODB_URI privately from server/.env.atlas and cannot accept --uri on CLI.'
    );
  }

  const mode = hasSpecOnly ? 'spec-only' : hasApply ? 'apply' : 'dry-run';
  return { mode, atlasDryRun, uri, expectedDbName };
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

function validateTargetUri({ uri, mode, atlasDryRun = false, expectedDbName = null }) {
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
    if (mode !== 'dry-run') {
      throw new Error('Atlas dry-run mode is strictly read-only.');
    }
    if (!isSrv || parsed.hostname !== EXPECTED_ATLAS_HOST || dbFromUri !== EXPECTED_ATLAS_DB) {
      throw new Error(
        `Refusing Atlas dry-run on unexpected target (expected dedicated PizzaRushCluster / ${EXPECTED_ATLAS_DB}).`
      );
    }
    return { uri: trimmed, dbName: dbFromUri, targetType: 'dedicated-atlas-readonly' };
  }

  if (isSrv || !isLoopback) {
    throw new Error(
      'Refusing non-local or Atlas URI without explicit read-only --atlas-dry-run mode. Live Atlas writes are blocked in Step 23.'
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

async function runProvisionCommerceSchema({
  mode = 'dry-run',
  atlasDryRun = false,
  uri = null,
  expectedDbName = null,
  atlasEnvPath = path.resolve(__dirname, '../.env.atlas'),
} = {}) {
  assertReservationNoTtlInvariant();

  const expectedAppIndexes = APPROVED_COMMERCE_SCHEMA_SPEC.reduce(
    (sum, s) => sum + s.indexes.length,
    0
  );
  const expectedDefaultIdIndexes = APPROVED_COMMERCE_SCHEMA_SPEC.length;

  if (mode === 'spec-only') {
    return {
      status: 'PASS',
      mode: 'spec-only',
      appliedWrites: false,
      collectionsCount: APPROVED_COMMERCE_SCHEMA_SPEC.length,
      expectedAppIndexes,
      expectedDefaultIdIndexes,
      totalExpectedIndexes: expectedAppIndexes + expectedDefaultIdIndexes,
      approvedAdditiveIndexes: Array.from(APPROVED_ADDITIVE_COMMERCE_INDEXES),
      reservationHasTtl: false,
      collections: APPROVED_COMMERCE_SCHEMA_SPEC,
    };
  }

  let resolvedUri = uri || '';
  if (atlasDryRun) {
    resolvedUri = resolvedUri || loadPrivateAtlasUri(atlasEnvPath);
  } else {
    resolvedUri = resolvedUri || process.env.COMMERCE_MONGODB_URI || '';
  }

  const target = validateTargetUri({
    uri: resolvedUri,
    mode,
    atlasDryRun,
    expectedDbName,
  });

  if (atlasDryRun) {
    ensureSrvDnsResolvers(target.uri);
  }

  const conn = await mongoose
    .createConnection(target.uri, {
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000,
      autoCreate: false,
      autoIndex: false,
      ...(atlasDryRun ? { tls: true, tlsAllowInvalidCertificates: false } : {}),
    })
    .asPromise();

  try {
    if (conn.name !== target.dbName) {
      throw new Error(`Connected to unexpected database "${conn.name}"; expected "${target.dbName}".`);
    }

    const db = conn.db;
    const beforeTotals = await countAllDatabaseIndexes(db);
    const existingCols = new Set(
      (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
    );

    const plan = [];
    const conflicts = [];
    let reservationHasTtl = false;

    for (const spec of APPROVED_COMMERCE_SCHEMA_SPEC) {
      const colExists = existingCols.has(spec.collectionName);
      const actualIndexes = colExists
        ? await db.collection(spec.collectionName).listIndexes().toArray()
        : [];
      const docCount = colExists ? await db.collection(spec.collectionName).countDocuments({}) : 0;

      if (spec.collectionName === 'reservations') {
        if (actualIndexes.some((idx) => idx.expireAfterSeconds !== undefined)) {
          reservationHasTtl = true;
          conflicts.push('reservations: forbidden TTL index detected on existing collection');
        }
      }

      const actualByName = new Map(actualIndexes.map((idx) => [idx.name, idx]));
      const missingIndexes = [];
      const matchingIndexes = [];

      for (const expIdx of spec.indexes) {
        const found = actualByName.get(expIdx.name);
        if (!found) {
          missingIndexes.push(expIdx.name);
        } else {
          const cmp = compareIndex(expIdx, found);
          if (cmp === 'EXISTS_AND_MATCHES') {
            matchingIndexes.push(expIdx.name);
          } else {
            conflicts.push(`${spec.collectionName}.${expIdx.name}: ${cmp}`);
          }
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
        databaseTotalsBefore: beforeTotals,
        conflicts,
        plan,
      };
    }

    let appliedWrites = false;
    const createdCollections = [];
    const createdIndexes = [];
    const skippedIndexes = [];

    if (mode === 'apply') {
      if (atlasDryRun || target.targetType !== 'local-loopback') {
        throw new Error('Safety violation: refusing apply mode on non-local target in Step 23.');
      }

      for (const spec of APPROVED_COMMERCE_SCHEMA_SPEC) {
        if (!existingCols.has(spec.collectionName)) {
          await db.createCollection(spec.collectionName);
          createdCollections.push(spec.collectionName);
          appliedWrites = true;
        }
        const col = db.collection(spec.collectionName);
        const existingIdxNames = new Set((await col.listIndexes().toArray()).map((i) => i.name));
        for (const expIdx of spec.indexes) {
          const fullName = `${spec.collectionName}.${expIdx.name}`;
          if (!existingIdxNames.has(expIdx.name)) {
            await col.createIndex(expIdx.keys, { name: expIdx.name, ...expIdx.options });
            createdIndexes.push(fullName);
            appliedWrites = true;
          } else {
            skippedIndexes.push(fullName);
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
  APPROVED_ADDITIVE_COMMERCE_INDEXES,
  APPROVED_COMMERCE_SCHEMA_SPEC,
  parseCliArgs,
  validateTargetUri,
  runProvisionCommerceSchema,
};
