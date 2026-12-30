const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const { ensureSrvDnsResolvers } = require('../config/db');

mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const User = require('../models/User');
const AuthToken = require('../models/AuthToken');
const AuthSession = require('../models/AuthSession');
const Pizza = require('../models/Pizza');
const Ingredient = require('../models/Ingredient');
const Order = require('../models/Order');
const Payment = require('../models/Payment');
const Reservation = require('../models/Reservation');
const StockMovement = require('../models/StockMovement');

const EXPECTED_DB_NAME = 'pizza_rush';

function normalizeSchemaIndexes(model) {
  const raw = model.schema.indexes();
  return raw.map(([keys, opts]) => {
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

const MODEL_LIST = [
  { modelName: 'User', model: User },
  { modelName: 'AuthToken', model: AuthToken },
  { modelName: 'AuthSession', model: AuthSession },
  { modelName: 'Pizza', model: Pizza },
  { modelName: 'Ingredient', model: Ingredient },
  { modelName: 'Order', model: Order },
  { modelName: 'Payment', model: Payment },
  { modelName: 'Reservation', model: Reservation },
  { modelName: 'StockMovement', model: StockMovement },
];

const APPROVED_ALL_SCHEMA_SPEC = Object.freeze(
  MODEL_LIST.map(({ modelName, model }) => ({
    modelName,
    collectionName: model.collection.collectionName,
    indexes: normalizeSchemaIndexes(model),
  }))
);

function parseCliArgs(argv) {
  const args = new Set(argv.slice(2));
  const hasDryRun = args.has('--dry-run');
  const hasApply = args.has('--apply');
  if (hasDryRun && hasApply) {
    throw new Error('Cannot specify both --dry-run and --apply.');
  }
  const allowed = new Set(['--dry-run', '--apply', '--spec-only']);
  for (const flag of args) {
    if (!allowed.has(flag)) {
      throw new Error(`Unsupported CLI flag: ${flag}`);
    }
  }
  return {
    mode: args.has('--spec-only') ? 'spec-only' : hasApply ? 'apply' : 'dry-run',
  };
}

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

function redactUri(msg) {
  return String(msg || '').replace(/mongodb(\+srv)?:\/\/[^\s"'`]+/gi, '[REDACTED_MONGODB_URI]');
}

async function runProvisionAllSchema({ mode = 'dry-run', uri = null } = {}) {
  // Architectural invariant check: Reservation must NEVER carry a TTL index.
  const reservationSpec = APPROVED_ALL_SCHEMA_SPEC.find((s) => s.collectionName === 'reservations');
  if (
    reservationSpec &&
    reservationSpec.indexes.some((idx) => idx.options.expireAfterSeconds !== undefined)
  ) {
    throw new Error('Safety violation: Reservation schema must never define a TTL index.');
  }

  if (mode === 'spec-only') {
    const totalAppIndexes = APPROVED_ALL_SCHEMA_SPEC.reduce((sum, s) => sum + s.indexes.length, 0);
    return {
      status: 'PASS',
      mode: 'spec-only',
      appliedWrites: false,
      expectedDatabase: EXPECTED_DB_NAME,
      collectionsCount: APPROVED_ALL_SCHEMA_SPEC.length,
      appIndexesCount: totalAppIndexes,
      defaultIdIndexesCount: APPROVED_ALL_SCHEMA_SPEC.length,
      totalIndexesAfterProvision: totalAppIndexes + APPROVED_ALL_SCHEMA_SPEC.length,
      collections: APPROVED_ALL_SCHEMA_SPEC,
    };
  }

  let targetUri = uri;
  if (!targetUri) {
    const atlasEnvPath = path.resolve(__dirname, '../.env.atlas');
    if (fs.existsSync(atlasEnvPath)) {
      const parsed = dotenv.parse(fs.readFileSync(atlasEnvPath, 'utf8'));
      targetUri = String(parsed.ATLAS_MONGODB_URI || '').trim();
    } else {
      targetUri = String(process.env.ATLAS_MONGODB_URI || '').trim();
    }
  }

  if (!targetUri || targetUri.includes('<')) {
    throw new Error(
      'ATLAS_MONGODB_URI is not configured in server/.env.atlas. Complete pizza_rush_app user creation and save credentials in server/.env.atlas first.'
    );
  }

  if (!targetUri.startsWith('mongodb+srv://')) {
    throw new Error('Dedicated Atlas provisioning requires a mongodb+srv:// URI (no silent local fallback).');
  }

  ensureSrvDnsResolvers(targetUri);

  const conn = await mongoose
    .createConnection(targetUri, {
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000,
      tls: true,
      tlsAllowInvalidCertificates: false,
      autoCreate: false,
      autoIndex: false,
    })
    .asPromise();

  try {
    if (conn.name !== EXPECTED_DB_NAME) {
      throw new Error(`Refusing to operate on database "${conn.name}"; expected "${EXPECTED_DB_NAME}".`);
    }

    const db = conn.db;
    const existingCols = new Set(
      (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
    );

    const plan = [];
    const conflicts = [];
    let existingDocumentsTotal = 0;

    for (const spec of APPROVED_ALL_SCHEMA_SPEC) {
      const colExists = existingCols.has(spec.collectionName);
      const actualIndexes = colExists
        ? await db.collection(spec.collectionName).listIndexes().toArray()
        : [];
      const docCount = colExists ? await db.collection(spec.collectionName).countDocuments({}) : 0;
      existingDocumentsTotal += docCount;
      const actualByName = new Map(actualIndexes.map((idx) => [idx.name, idx]));

      const indexActions = [];
      for (const expIdx of spec.indexes) {
        const found = actualByName.get(expIdx.name);
        if (!found) {
          indexActions.push({ name: expIdx.name, status: 'MISSING' });
        } else {
          const cmp = compareIndex(expIdx, found);
          indexActions.push({ name: expIdx.name, status: cmp });
          if (cmp !== 'EXISTS_AND_MATCHES') {
            conflicts.push(`${spec.collectionName}.${expIdx.name}: ${cmp}`);
          }
        }
      }

      plan.push({
        collectionName: spec.collectionName,
        exists: colExists,
        documentCount: docCount,
        missingIndexes: indexActions.filter((i) => i.status === 'MISSING').map((i) => i.name),
        matchingIndexes: indexActions
          .filter((i) => i.status === 'EXISTS_AND_MATCHES')
          .map((i) => i.name),
      });
    }

    if (conflicts.length > 0) {
      throw new Error(`Aborted due to index conflicts: ${conflicts.join('; ')}`);
    }

    const expectedAppIndexes = APPROVED_ALL_SCHEMA_SPEC.reduce(
      (sum, s) => sum + s.indexes.length,
      0
    );
    const expectedDefaultIdIndexes = APPROVED_ALL_SCHEMA_SPEC.length;

    let appliedWrites = false;
    if (mode === 'apply') {
      for (const spec of APPROVED_ALL_SCHEMA_SPEC) {
        if (!existingCols.has(spec.collectionName)) {
          await db.createCollection(spec.collectionName);
          appliedWrites = true;
        }
        const col = db.collection(spec.collectionName);
        const existingIdxNames = new Set((await col.listIndexes().toArray()).map((i) => i.name));
        for (const expIdx of spec.indexes) {
          if (!existingIdxNames.has(expIdx.name)) {
            await col.createIndex(expIdx.keys, { name: expIdx.name, ...expIdx.options });
            appliedWrites = true;
          }
        }
      }
    }

    return {
      status: 'PASS',
      mode,
      appliedWrites,
      database: conn.name,
      collectionsPlanned: plan.length,
      expectedAppIndexes,
      expectedDefaultIdIndexes,
      totalExpectedIndexes: expectedAppIndexes + expectedDefaultIdIndexes,
      existingDocumentsTotal,
      conflicts: 0,
      plan,
    };
  } finally {
    if (conn.readyState !== 0) {
      await conn.close().catch(() => {});
    }
  }
}

if (require.main === module) {
  const { mode } = parseCliArgs(process.argv);
  runProvisionAllSchema({ mode })
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
    })
    .catch((err) => {
      console.error(redactUri(err.message));
      process.exit(1);
    });
}

module.exports = {
  APPROVED_ALL_SCHEMA_SPEC,
  runProvisionAllSchema,
};
