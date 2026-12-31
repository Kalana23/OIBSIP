const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const { ensureSrvDnsResolvers } = require('../config/db');

// Preserve strict non-automatic DDL globally.
mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const Pizza = require('../models/Pizza');
const Ingredient = require('../models/Ingredient');
const StockMovement = require('../models/StockMovement');
const Reservation = require('../models/Reservation');

const APPROVED_CATALOG_MODELS = Object.freeze([
  { modelName: 'Pizza', model: Pizza },
  { modelName: 'Ingredient', model: Ingredient },
  { modelName: 'StockMovement', model: StockMovement },
  { modelName: 'Reservation', model: Reservation },
]);

const EXPECTED_ATLAS_HOST = 'pizzarushcluster.9hsb7kf.mongodb.net';
const EXPECTED_ATLAS_DB = 'pizza_rush';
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

// Strictly allowlisted 4 additive catalog indexes for live Atlas Step 21 activation.
const APPROVED_ADDITIVE_ATLAS_INDEXES = Object.freeze(
  new Set([
    'pizzas.category_1_isActive_1',
    'pizzas.featured_1_isActive_1',
    'pizzas.slug_1',
    'ingredients.slug_1',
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

const APPROVED_CATALOG_SCHEMA_SPEC = Object.freeze(
  APPROVED_CATALOG_MODELS.map(({ modelName, model }) => ({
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

function sanitizeErrorText(text) {
  return String(text || '')
    .replace(/mongodb(\+srv)?:\/\/[^\s"'`]+/gi, '[REDACTED_MONGODB_URI]')
    .replace(/[a-z0-9-]+\.[a-z0-9]+\.mongodb\.net/gi, '[REDACTED_ATLAS_HOST]');
}

function parseCliArgs(argv = process.argv.slice(2)) {
  const args = argv.filter((arg) => arg !== '--');
  let hasDryRun = false;
  let hasApply = false;
  let hasSpecOnly = false;
  let atlasDryRun = false;
  let atlasApply = false;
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
      atlasApply = true;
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
    throw new Error(
      'Safety guard: --atlas-dry-run is strictly read-only and cannot be combined with --apply.'
    );
  }
  if (atlasDryRun && atlasApply) {
    throw new Error(
      'Contradictory arguments: cannot combine --atlas-dry-run and --atlas-apply.'
    );
  }
  if (hasDryRun && atlasApply) {
    throw new Error('Contradictory arguments: cannot combine --dry-run and --atlas-apply.');
  }
  if (hasApply && atlasApply) {
    throw new Error('Contradictory arguments: cannot combine local --apply and --atlas-apply.');
  }
  if (hasSpecOnly && (hasApply || atlasDryRun || atlasApply)) {
    throw new Error(
      'Contradictory arguments: --spec-only cannot be combined with database target flags.'
    );
  }
  if ((atlasDryRun || atlasApply) && uri) {
    throw new Error(
      'Safety guard: Atlas modes must read ATLAS_MONGODB_URI privately from server/.env.atlas and cannot accept --uri on CLI.'
    );
  }

  const mode = hasSpecOnly
    ? 'spec-only'
    : atlasApply || hasApply
      ? 'apply'
      : 'dry-run';

  return { mode, atlasDryRun, atlasApply, uri, expectedDbName };
}

function assertReservationNoTtlInvariant(specList = APPROVED_CATALOG_SCHEMA_SPEC) {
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
  expectedDbName = null,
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
      throw new Error('Atlas dry-run mode is strictly read-only (--atlas-dry-run only).');
    }
    if (!isSrv || parsed.hostname !== EXPECTED_ATLAS_HOST || dbFromUri !== EXPECTED_ATLAS_DB) {
      throw new Error(
        `Refusing Atlas dry-run on unexpected target (expected dedicated PizzaRushCluster / ${EXPECTED_ATLAS_DB}).`
      );
    }
    return { uri: trimmed, dbName: dbFromUri, targetType: 'dedicated-atlas-readonly' };
  }

  if (atlasApply) {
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
    return { uri: trimmed, dbName: dbFromUri, targetType: 'dedicated-atlas-apply' };
  }

  // Non-atlas mode: strictly loopback-only; refuse Atlas SRV or remote hosts.
  if (isSrv || !isLoopback) {
    throw new Error(
      'Refusing non-local or Atlas URI without explicit Atlas mode (--atlas-dry-run or --atlas-apply). Live Atlas writes are blocked.'
    );
  }

  if (dbFromUri === EXPECTED_ATLAS_DB) {
    throw new Error(
      `Refusing to target database "${EXPECTED_ATLAS_DB}" on local host. Use an isolated test DB or explicit approved local DB.`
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

async function runProvisionCatalogSchema({
  mode = 'dry-run',
  atlasDryRun = false,
  atlasApply = false,
  uri = null,
  expectedDbName = null,
  atlasEnvPath = path.resolve(__dirname, '../.env.atlas'),
} = {}) {
  assertReservationNoTtlInvariant();

  const expectedAppIndexes = APPROVED_CATALOG_SCHEMA_SPEC.reduce(
    (sum, s) => sum + s.indexes.length,
    0
  );
  const expectedDefaultIdIndexes = APPROVED_CATALOG_SCHEMA_SPEC.length;

  if (mode === 'spec-only') {
    return {
      status: 'PASS',
      mode: 'spec-only',
      appliedWrites: false,
      collectionsCount: APPROVED_CATALOG_SCHEMA_SPEC.length,
      expectedAppIndexes,
      expectedDefaultIdIndexes,
      totalExpectedIndexes: expectedAppIndexes + expectedDefaultIdIndexes,
      reservationHasTtl: false,
      collections: APPROVED_CATALOG_SCHEMA_SPEC,
    };
  }

  const isAtlas = Boolean(atlasDryRun || atlasApply);
  let resolvedUri = uri || '';
  if (isAtlas) {
    resolvedUri = resolvedUri || loadPrivateAtlasUri(atlasEnvPath);
  } else {
    resolvedUri = resolvedUri || process.env.CATALOG_MONGODB_URI || '';
  }

  const target = validateTargetUri({
    uri: resolvedUri,
    mode,
    atlasDryRun,
    atlasApply,
    expectedDbName,
  });

  if (isAtlas) {
    ensureSrvDnsResolvers(target.uri);
  }

  const conn = await mongoose
    .createConnection(target.uri, {
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000,
      autoCreate: false,
      autoIndex: false,
      ...(isAtlas ? { tls: true, tlsAllowInvalidCertificates: false } : {}),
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

    if (target.targetType === 'dedicated-atlas-apply') {
      const missingCoreCols = REQUIRED_ALL_COLLECTIONS.filter((c) => !existingCols.has(c));
      if (missingCoreCols.length > 0) {
        conflicts.push(
          `Expected all 9 provisioned collections on Atlas before additive catalog indexing; missing: ${missingCoreCols.join(', ')}`
        );
      }
    }

    for (const spec of APPROVED_CATALOG_SCHEMA_SPEC) {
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
          const fullName = `${spec.collectionName}.${expIdx.name}`;
          if (
            target.targetType === 'dedicated-atlas-apply' &&
            !APPROVED_ADDITIVE_ATLAS_INDEXES.has(fullName)
          ) {
            conflicts.push(
              `Unexpected missing baseline index on live Atlas (${fullName}); refusing automatic creation outside approved 4 additive indexes.`
            );
          } else {
            missingIndexes.push(expIdx.name);
          }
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
      if (
        atlasDryRun ||
        (target.targetType !== 'local-loopback' &&
          target.targetType !== 'dedicated-atlas-apply')
      ) {
        throw new Error('Safety violation: refusing apply mode on unauthorized target.');
      }

      for (const spec of APPROVED_CATALOG_SCHEMA_SPEC) {
        if (!existingCols.has(spec.collectionName)) {
          if (target.targetType === 'dedicated-atlas-apply') {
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
            if (
              target.targetType === 'dedicated-atlas-apply' &&
              !APPROVED_ADDITIVE_ATLAS_INDEXES.has(fullName)
            ) {
              throw new Error(`Refusing unapproved live Atlas index creation: ${fullName}`);
            }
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
    const result = await runProvisionCatalogSchema(cli);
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
  APPROVED_ADDITIVE_ATLAS_INDEXES,
  APPROVED_CATALOG_SCHEMA_SPEC,
  parseCliArgs,
  validateTargetUri,
  sanitizeErrorText,
  runProvisionCatalogSchema,
};
