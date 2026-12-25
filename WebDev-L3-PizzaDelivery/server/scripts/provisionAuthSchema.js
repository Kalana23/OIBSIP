const dns = require('node:dns');
const path = require('node:path');
const tls = require('node:tls');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

// Enforce strict non-automatic DDL globally before loading any Mongoose models.
mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const User = require('../models/User');
const AuthToken = require('../models/AuthToken');
const AuthSession = require('../models/AuthSession');
const { redactSensitiveText } = require('../utils/sanitize');

const DEFAULT_TARGET_DATABASE = 'pizza_rush';
const EXPECTED_APP_INDEX_COUNT = 11;
const EXPECTED_DEFAULT_ID_INDEX_COUNT = 3;
const EXPECTED_TOTAL_INDEX_COUNT = EXPECTED_APP_INDEX_COUNT + EXPECTED_DEFAULT_ID_INDEX_COUNT;

const APPROVED_COLLECTION_ALLOWLIST = Object.freeze([
  'users',
  'authtokens',
  'authsessions',
]);

/**
 * Exact approved Phase 03 authentication schema & index specification
 * from docs/PHASE_03_Atlas_Migration_and_Activation_Plan.md (STEP 14A/14B).
 */
const APPROVED_AUTH_SCHEMA_SPEC = Object.freeze([
  Object.freeze({
    modelName: 'User',
    collectionName: 'users',
    model: User,
    ttlField: null,
    indexes: Object.freeze([
      Object.freeze({
        name: 'email_1',
        keys: Object.freeze({ email: 1 }),
        options: Object.freeze({ unique: true }),
      }),
      Object.freeze({
        name: 'role_1_accountStatus_1',
        keys: Object.freeze({ role: 1, accountStatus: 1 }),
        options: Object.freeze({}),
      }),
    ]),
  }),
  Object.freeze({
    modelName: 'AuthToken',
    collectionName: 'authtokens',
    model: AuthToken,
    ttlField: 'expiresAt',
    indexes: Object.freeze([
      Object.freeze({
        name: 'tokenHash_1',
        keys: Object.freeze({ tokenHash: 1 }),
        options: Object.freeze({ unique: true }),
      }),
      Object.freeze({
        name: 'user_1_purpose_1_usedAt_1',
        keys: Object.freeze({ user: 1, purpose: 1, usedAt: 1 }),
        options: Object.freeze({}),
      }),
      Object.freeze({
        name: 'expiresAt_1',
        keys: Object.freeze({ expiresAt: 1 }),
        options: Object.freeze({ expireAfterSeconds: 0 }),
      }),
    ]),
  }),
  Object.freeze({
    modelName: 'AuthSession',
    collectionName: 'authsessions',
    model: AuthSession,
    ttlField: 'cleanupAt',
    indexes: Object.freeze([
      Object.freeze({
        name: 'sessionId_1',
        keys: Object.freeze({ sessionId: 1 }),
        options: Object.freeze({ unique: true }),
      }),
      Object.freeze({
        name: 'familyId_1',
        keys: Object.freeze({ familyId: 1 }),
        options: Object.freeze({}),
      }),
      Object.freeze({
        name: 'currentRefreshTokenHash_1',
        keys: Object.freeze({ currentRefreshTokenHash: 1 }),
        options: Object.freeze({
          unique: true,
          partialFilterExpression: Object.freeze({
            currentRefreshTokenHash: Object.freeze({ $type: 'string' }),
          }),
        }),
      }),
      Object.freeze({
        name: 'consumedRefreshTokenHashes_1',
        keys: Object.freeze({ consumedRefreshTokenHashes: 1 }),
        options: Object.freeze({}),
      }),
      Object.freeze({
        name: 'user_1_revokedAt_1_expiresAt_1',
        keys: Object.freeze({ user: 1, revokedAt: 1, expiresAt: 1 }),
        options: Object.freeze({}),
      }),
      Object.freeze({
        name: 'cleanupAt_1',
        keys: Object.freeze({ cleanupAt: 1 }),
        options: Object.freeze({ expireAfterSeconds: 0 }),
      }),
    ]),
  }),
]);

function sanitizeErrorText(input, extraSecrets = []) {
  let text = redactSensitiveText(String(input || 'Unknown provisioning error'));
  text = text
    .replace(/[a-z0-9.-]+\.mongodb\.net/gi, '[REDACTED_ATLAS_HOST]')
    .replace(/([a-z0-9_.-]+):([^@\s/"'`]+)@/gi, '[REDACTED_CREDENTIALS]@');

  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.trim().length >= 4) {
      text = text.split(secret).join('[REDACTED_SECRET]');
    }
  }
  return text;
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

function defaultMongoIndexName(keysObj) {
  return Object.entries(keysObj)
    .map(([field, dir]) => `${field}_${dir}`)
    .join('_');
}

function keysEqualInOrder(a, b) {
  const entriesA = Object.entries(a || {});
  const entriesB = Object.entries(b || {});
  if (entriesA.length !== entriesB.length) {
    return false;
  }
  return entriesA.every(
    ([keyA, valA], idx) => keyA === entriesB[idx][0] && valA === entriesB[idx][1]
  );
}

function normalizeIndexOptions(opts = {}) {
  const normalized = {
    unique: Boolean(opts.unique),
    sparse: Boolean(opts.sparse),
    expireAfterSeconds:
      opts.expireAfterSeconds !== undefined ? opts.expireAfterSeconds : null,
    partialFilterExpression: opts.partialFilterExpression || null,
  };
  return normalized;
}

function optionsMatch(expectedOpts, actualOpts) {
  const exp = normalizeIndexOptions(expectedOpts);
  const act = normalizeIndexOptions(actualOpts);
  return {
    matches:
      exp.unique === act.unique &&
      exp.sparse === act.sparse &&
      exp.expireAfterSeconds === act.expireAfterSeconds &&
      stableJson(exp.partialFilterExpression) === stableJson(act.partialFilterExpression),
    diffs: {
      unique: exp.unique === act.unique,
      sparse: exp.sparse === act.sparse,
      expireAfterSeconds: exp.expireAfterSeconds === act.expireAfterSeconds,
      partialFilterExpression:
        stableJson(exp.partialFilterExpression) === stableJson(act.partialFilterExpression),
    },
  };
}

function parseCliArgs(argv = []) {
  let sawDryRun = false;
  let sawApply = false;

  for (const rawArg of argv) {
    if (rawArg === '--') {
      continue;
    }
    if (rawArg === '--dry-run') {
      sawDryRun = true;
    } else if (rawArg === '--apply') {
      sawApply = true;
    } else {
      throw new Error(
        `Unsupported argument "${rawArg}". Allowed flags: --dry-run (default) or --apply.`
      );
    }
  }

  if (sawDryRun && sawApply) {
    throw new Error(
      'Contradictory arguments: --dry-run and --apply cannot be combined.'
    );
  }

  return {
    mode: sawApply ? 'apply' : 'dry-run',
    apply: sawApply,
    dryRun: !sawApply,
  };
}

function validateSchemasAgainstApprovedSpec() {
  const mismatches = [];

  for (const spec of APPROVED_AUTH_SCHEMA_SPEC) {
    if (!APPROVED_COLLECTION_ALLOWLIST.includes(spec.collectionName)) {
      mismatches.push(
        `Collection "${spec.collectionName}" is not in APPROVED_COLLECTION_ALLOWLIST.`
      );
      continue;
    }

    const actualCollectionName = spec.model.collection.collectionName;
    if (actualCollectionName !== spec.collectionName) {
      mismatches.push(
        `Model ${spec.modelName} resolved collection "${actualCollectionName}", expected "${spec.collectionName}".`
      );
    }

    const schemaIndexes = spec.model.schema.indexes().map(([keys, opts]) => ({
      name: (opts && opts.name) || defaultMongoIndexName(keys),
      keys,
      options: opts || {},
    }));

    if (schemaIndexes.length !== spec.indexes.length) {
      mismatches.push(
        `Model ${spec.modelName} defines ${schemaIndexes.length} indexes, expected ${spec.indexes.length}.`
      );
    }

    for (const expectedIdx of spec.indexes) {
      const matched = schemaIndexes.find((si) => si.name === expectedIdx.name);
      if (!matched) {
        mismatches.push(
          `Model ${spec.modelName} is missing approved index "${expectedIdx.name}".`
        );
        continue;
      }
      if (!keysEqualInOrder(matched.keys, expectedIdx.keys)) {
        mismatches.push(
          `Model ${spec.modelName} index "${expectedIdx.name}" key order mismatch.`
        );
      }
      const optCheck = optionsMatch(expectedIdx.options, matched.options);
      if (!optCheck.matches) {
        mismatches.push(
          `Model ${spec.modelName} index "${expectedIdx.name}" options mismatch (${JSON.stringify(
            optCheck.diffs
          )}).`
        );
      }
    }
  }

  return {
    valid: mismatches.length === 0,
    mismatches,
  };
}

function classifyExistingIndex(expectedIndexSpec, existingIndexes = []) {
  const byName = existingIndexes.find((idx) => idx.name === expectedIndexSpec.name);
  const byKeys = existingIndexes.find((idx) => keysEqualInOrder(idx.key, expectedIndexSpec.keys));

  if (byName && !keysEqualInOrder(byName.key, expectedIndexSpec.keys)) {
    return {
      status: 'NAME_CONFLICT',
      reason: `Existing index "${byName.name}" uses different key specification.`,
      existingName: byName.name,
    };
  }

  if (!byName && byKeys) {
    return {
      status: 'NAME_CONFLICT',
      reason: `Matching keys already exist under different index name "${byKeys.name}".`,
      existingName: byKeys.name,
    };
  }

  if (!byName && !byKeys) {
    return {
      status: 'MISSING',
      reason: null,
      existingName: null,
    };
  }

  const optCheck = optionsMatch(expectedIndexSpec.options, byName);
  if (!optCheck.matches) {
    return {
      status: 'OPTIONS_MISMATCH',
      reason: `Existing index "${byName.name}" has mismatched options.`,
      diffs: optCheck.diffs,
      existingName: byName.name,
    };
  }

  return {
    status: 'EXISTS_AND_MATCHES',
    reason: null,
    existingName: byName.name,
  };
}

function validateUriTlsSecurity(uri) {
  if (typeof uri !== 'string' || !uri.trim()) {
    return { valid: false, reason: 'MONGODB_URI is not configured.' };
  }

  const trimmed = uri.trim();
  if (!trimmed.startsWith('mongodb://') && !trimmed.startsWith('mongodb+srv://')) {
    return {
      valid: false,
      reason: 'Invalid MONGODB_URI format. Expected mongodb:// or mongodb+srv://.',
    };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Malformed MONGODB_URI.' };
  }

  const lowerParams = new Map();
  for (const [k, v] of parsed.searchParams.entries()) {
    lowerParams.set(k.toLowerCase(), String(v).trim().toLowerCase());
  }

  const insecureFlags = [
    ['tlsallowinvalidcertificates', 'true'],
    ['tlsallowinvalidhostnames', 'true'],
    ['tlsinsecure', 'true'],
    ['sslvalidate', 'false'],
  ];

  for (const [flag, badVal] of insecureFlags) {
    if (lowerParams.get(flag) === badVal) {
      return {
        valid: false,
        reason: `Unsafe TLS option "${flag}=${badVal}" is strictly prohibited.`,
      };
    }
  }

  const isSrv = trimmed.startsWith('mongodb+srv://');
  if (isSrv && (lowerParams.get('tls') === 'false' || lowerParams.get('ssl') === 'false')) {
    return {
      valid: false,
      reason: 'Disabling TLS on a mongodb+srv:// connection is strictly prohibited.',
    };
  }

  const uriDbName = parsed.pathname.replace(/^\//, '').trim();

  return {
    valid: true,
    isSrv,
    hostname: parsed.hostname,
    uriDbName,
  };
}

function ensureSrvDnsResolvers(uri, env = process.env) {
  if (!uri.startsWith('mongodb+srv://')) {
    return;
  }
  const currentServers = dns.getServers();
  const isLoopbackOnly =
    currentServers.length === 0 ||
    currentServers.every((ip) => ip === '127.0.0.1' || ip === '::1');

  if (isLoopbackOnly) {
    const fallbackServers = (env.DNS_SERVERS || '1.1.1.1,8.8.8.8')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    dns.setServers(fallbackServers);
  }
}

function probeShardTls(shard, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = tls.connect(
      {
        host: shard.name,
        port: shard.port,
        servername: shard.name,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        timeout: timeoutMs,
      },
      () => {
        const res = {
          ok: Boolean(socket.authorized),
          authorized: Boolean(socket.authorized),
          protocol: socket.getProtocol(),
          latencyMs: Date.now() - start,
          certError: !socket.authorized,
        };
        socket.end();
        resolve(res);
      }
    );
    socket.on('timeout', () => {
      socket.destroy();
      resolve({ ok: false, transient: true, error: 'TLS handshake timed out.' });
    });
    socket.on('error', (err) => {
      socket.destroy();
      const code = err && err.code ? String(err.code) : '';
      const isCertError =
        code.includes('CERT') ||
        code.includes('TLS') ||
        code.includes('SSL') ||
        code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
        code === 'SELF_SIGNED_CERT_IN_CHAIN';
      resolve({
        ok: false,
        certError: isCertError,
        transient: !isCertError,
        error: sanitizeErrorText(err.message),
      });
    });
  });
}

async function verifyAtlasTlsHandshake(hostname) {
  const records = await dns.promises.resolveSrv(`_mongodb._tcp.${hostname}`);
  if (!records || records.length === 0) {
    return { ok: false, error: 'No SRV records returned for Atlas hostname.' };
  }

  let lastResult = { ok: false, error: 'TLS handshake failed across all Atlas SRV shards.' };
  for (const shard of records) {
    const res = await probeShardTls(shard, 10000);
    if (res.ok && res.authorized) {
      return res;
    }
    if (res.certError) {
      // Never retry or bypass certificate verification failures.
      return res;
    }
    lastResult = res;
  }

  return lastResult;
}

function readSafetyFlags(env = process.env) {
  const parseBool = (val) => String(val || 'false').trim().toLowerCase() === 'true';
  return {
    AUTH_ENABLED: parseBool(env.AUTH_ENABLED),
    EMAIL_ENABLED: parseBool(env.EMAIL_ENABLED),
    COOKIE_ALLOW_INSECURE_HTTP: parseBool(env.COOKIE_ALLOW_INSECURE_HTTP),
    autoCreate: Boolean(mongoose.get('autoCreate')),
    autoIndex: Boolean(mongoose.get('autoIndex')),
  };
}

function buildCreateIndexOptions(indexSpec) {
  const opts = { name: indexSpec.name };
  if (indexSpec.options.unique) {
    opts.unique = true;
  }
  if (indexSpec.options.sparse) {
    opts.sparse = true;
  }
  if (indexSpec.options.expireAfterSeconds !== undefined) {
    opts.expireAfterSeconds = indexSpec.options.expireAfterSeconds;
  }
  if (indexSpec.options.partialFilterExpression) {
    opts.partialFilterExpression = indexSpec.options.partialFilterExpression;
  }
  return opts;
}

async function inspectDatabaseState(db) {
  const allColInfos = await db.listCollections({}, { nameOnly: false }).toArray();
  const collectionMap = new Map();

  for (const col of allColInfos) {
    const collection = db.collection(col.name);
    const documentCount = await collection.countDocuments();
    const rawIndexes = await collection.listIndexes().toArray();
    collectionMap.set(col.name, {
      name: col.name,
      documentCount,
      indexes: rawIndexes.map((idx) => ({
        name: idx.name,
        key: idx.key,
        unique: Boolean(idx.unique),
        sparse: Boolean(idx.sparse),
        expireAfterSeconds:
          idx.expireAfterSeconds !== undefined ? idx.expireAfterSeconds : undefined,
        partialFilterExpression: idx.partialFilterExpression || undefined,
      })),
    });
  }

  const now = new Date();
  const plan = [];
  const conflicts = [];
  const unexpectedDocumentBlockers = [];
  let ttlAtRiskDocuments = 0;

  for (const spec of APPROVED_AUTH_SCHEMA_SPEC) {
    const existingCol = collectionMap.get(spec.collectionName) || null;
    const documentCount = existingCol ? existingCol.documentCount : 0;

    if (documentCount > 0) {
      unexpectedDocumentBlockers.push({
        collection: spec.collectionName,
        documentCount,
        reason: `Collection "${spec.collectionName}" unexpectedly contains ${documentCount} existing document(s). Aborting to prevent unapproved schema mutations.`,
      });

      if (spec.ttlField) {
        const atRisk = await db
          .collection(spec.collectionName)
          .countDocuments({ [spec.ttlField]: { $lte: now } });
        ttlAtRiskDocuments += atRisk;
      }
    }

    const existingIndexes = existingCol ? existingCol.indexes : [];
    const hasDefaultIdIndex = existingIndexes.some((idx) => idx.name === '_id_');

    const indexPlans = spec.indexes.map((expectedIdx) => {
      const classification = classifyExistingIndex(expectedIdx, existingIndexes);
      if (
        classification.status === 'NAME_CONFLICT' ||
        classification.status === 'OPTIONS_MISMATCH'
      ) {
        conflicts.push({
          collection: spec.collectionName,
          indexName: expectedIdx.name,
          status: classification.status,
          reason: classification.reason,
          existingName: classification.existingName,
          diffs: classification.diffs || null,
        });
      }

      return {
        name: expectedIdx.name,
        keys: expectedIdx.keys,
        options: normalizeIndexOptions(expectedIdx.options),
        classification: classification.status,
        action:
          classification.status === 'MISSING'
            ? 'CREATE'
            : classification.status === 'EXISTS_AND_MATCHES'
            ? 'SKIP'
            : 'ABORT_CONFLICT',
      };
    });

    plan.push({
      modelName: spec.modelName,
      collection: spec.collectionName,
      collectionExists: Boolean(existingCol),
      collectionAction: existingCol ? 'SKIP' : 'CREATE',
      documentCount,
      hasDefaultIdIndex,
      indexes: indexPlans,
    });
  }

  const nonAuthCollections = allColInfos
    .map((c) => c.name)
    .filter((name) => !APPROVED_COLLECTION_ALLOWLIST.includes(name));

  return {
    existingCollectionsCount: allColInfos.length,
    nonAuthCollections,
    plan,
    conflicts,
    unexpectedDocumentBlockers,
    ttlAtRiskDocuments,
  };
}

async function runProvisionAuthSchema({
  argv = [],
  env = process.env,
  uri = undefined,
  allowedDatabaseName = DEFAULT_TARGET_DATABASE,
  requireSafeFlags = true,
  requireTlsHandshake = true,
  beforeIndexCreateHook = null,
} = {}) {
  const extraSecrets = [
    uri,
    env.MONGODB_URI,
    env.JWT_ACCESS_SECRET,
    env.SMTP_PASS,
  ].filter(Boolean);

  for (const candidateUri of [uri, env.MONGODB_URI]) {
    if (typeof candidateUri === 'string' && candidateUri.includes('://')) {
      try {
        const parsedSecretUrl = new URL(candidateUri.trim());
        if (parsedSecretUrl.password) {
          extraSecrets.push(parsedSecretUrl.password);
          try {
            extraSecrets.push(decodeURIComponent(parsedSecretUrl.password));
          } catch {
            // Ignore malformed percent encoding
          }
        }
      } catch {
        // Ignore unparseable URI here; handled by validateUriTlsSecurity
      }
    }
  }

  let parsedArgs;
  try {
    parsedArgs = parseCliArgs(argv);
  } catch (error) {
    return {
      status: 'FAIL',
      mode: 'invalid',
      appliedWrites: false,
      error: sanitizeErrorText(error.message, extraSecrets),
    };
  }

  // 1. Validate live Mongoose schemas against the exact approved migration plan.
  const schemaCheck = validateSchemasAgainstApprovedSpec();
  if (!schemaCheck.valid) {
    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: false,
      error: `Mongoose schemas differ from approved migration plan: ${schemaCheck.mismatches.join(' | ')}`,
      schemaMismatches: schemaCheck.mismatches,
    };
  }

  // 2. Verify safety flags (AUTH_ENABLED, EMAIL_ENABLED, COOKIE_ALLOW_INSECURE_HTTP, autoCreate, autoIndex).
  const safetyFlags = readSafetyFlags(env);
  if (safetyFlags.autoCreate || safetyFlags.autoIndex) {
    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: false,
      safetyFlags,
      error: 'Unsafe Mongoose settings detected: autoCreate and autoIndex must both be false.',
    };
  }

  if (
    requireSafeFlags &&
    (safetyFlags.AUTH_ENABLED ||
      safetyFlags.EMAIL_ENABLED ||
      safetyFlags.COOKIE_ALLOW_INSECURE_HTTP)
  ) {
    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: false,
      safetyFlags,
      error:
        'Unsafe runtime flags detected: AUTH_ENABLED, EMAIL_ENABLED, and COOKIE_ALLOW_INSECURE_HTTP must all be false during schema provisioning.',
    };
  }

  // 3. Validate URI syntax and TLS rules.
  const targetUri = (uri !== undefined ? String(uri) : env.MONGODB_URI || '').trim();
  const uriCheck = validateUriTlsSecurity(targetUri);
  if (!uriCheck.valid) {
    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: false,
      safetyFlags,
      error: sanitizeErrorText(uriCheck.reason, extraSecrets),
    };
  }

  if (uriCheck.uriDbName && uriCheck.uriDbName !== allowedDatabaseName) {
    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: false,
      safetyFlags,
      error: `Target database guard rejected URI database "${uriCheck.uriDbName}". Only "${allowedDatabaseName}" is permitted.`,
    };
  }

  ensureSrvDnsResolvers(targetUri, env);

  // 4. Verify TLS certificate handshake when using mongodb+srv:// (Atlas).
  let tlsInfo = { checked: false, authorized: null, protocol: null };
  if (uriCheck.isSrv && requireTlsHandshake) {
    try {
      const handshake = await verifyAtlasTlsHandshake(uriCheck.hostname);
      tlsInfo = {
        checked: true,
        authorized: Boolean(handshake.authorized),
        protocol: handshake.protocol || null,
        latencyMs: handshake.latencyMs || null,
      };
      if (!handshake.ok || !handshake.authorized) {
        return {
          status: 'FAIL',
          mode: parsedArgs.mode,
          appliedWrites: false,
          safetyFlags,
          tls: tlsInfo,
          error: sanitizeErrorText(
            handshake.error || 'TLS certificate verification failed.',
            extraSecrets
          ),
        };
      }
    } catch (error) {
      return {
        status: 'FAIL',
        mode: parsedArgs.mode,
        appliedWrites: false,
        safetyFlags,
        error: sanitizeErrorText(error.message, extraSecrets),
      };
    }
  }

  // 5. Connect with isolated Mongoose connection (autoCreate=false, autoIndex=false).
  let connection = null;
  let writesPerformed = false;
  const appliedOperations = {
    collectionsCreated: [],
    collectionsSkipped: [],
    indexesCreated: [],
    indexesSkipped: [],
  };

  try {
    connection = await mongoose
      .createConnection(targetUri, {
        serverSelectionTimeoutMS: 12000,
        connectTimeoutMS: 12000,
        socketTimeoutMS: 45000,
        maxPoolSize: 4,
        autoCreate: false,
        autoIndex: false,
      })
      .asPromise();

    const db = connection.db;
    const connectedDbName = db.databaseName;

    // Strict target database guard.
    if (connectedDbName !== allowedDatabaseName) {
      return {
        status: 'FAIL',
        mode: parsedArgs.mode,
        appliedWrites: false,
        safetyFlags,
        tls: tlsInfo,
        error: `Connected database "${connectedDbName}" does not match allowed target database "${allowedDatabaseName}". Aborting.`,
      };
    }

    // Ping & replica-set topology check.
    const pingStart = Date.now();
    await db.admin().command({ ping: 1 });
    const pingLatencyMs = Date.now() - pingStart;

    const hello = await db.admin().command({ hello: 1 });
    const isReplicaSet = Boolean(hello.setName);
    const isSharded = hello.msg === 'isdbgrid';
    const topology = isSharded ? 'sharded' : isReplicaSet ? 'replicaSet' : 'standalone';
    const transactionsSupported = isReplicaSet || isSharded;

    if (!transactionsSupported) {
      return {
        status: 'FAIL',
        mode: parsedArgs.mode,
        appliedWrites: false,
        safetyFlags,
        tls: tlsInfo,
        preflight: {
          database: connectedDbName,
          pingLatencyMs,
          topology,
          transactionsSupported,
        },
        error: `Unsafe topology "${topology}": replica-set or sharded topology is required for authentication transactions.`,
      };
    }

    // Read-only permissions check (redacting username).
    let permissions = { checked: false, roles: [], privilegeCount: 0 };
    try {
      const connStatus = await db.admin().command({
        connectionStatus: 1,
        showPrivileges: true,
      });
      const roles = (connStatus.authInfo && connStatus.authInfo.authenticatedUserRoles) || [];
      const privs =
        (connStatus.authInfo && connStatus.authInfo.authenticatedUserPrivileges) || [];
      permissions = {
        checked: true,
        roles: roles.map((r) => ({ role: r.role, db: r.db })),
        privilegeCount: privs.length,
      };
    } catch {
      permissions = { checked: false, roles: [], privilegeCount: 0 };
    }

    // Inspect current database state & validate preconditions.
    const preState = await inspectDatabaseState(db);

    const preflightSummary = {
      database: connectedDbName,
      pingOk: true,
      pingLatencyMs,
      topology,
      transactionsSupported,
      tls: tlsInfo,
      permissions,
      existingCollectionsCount: preState.existingCollectionsCount,
      nonAuthCollections: preState.nonAuthCollections,
      unexpectedDocumentsCount: preState.unexpectedDocumentBlockers.reduce(
        (sum, b) => sum + b.documentCount,
        0
      ),
      ttlAtRiskDocuments: preState.ttlAtRiskDocuments,
      conflictsCount: preState.conflicts.length,
    };

    // Abort on unexpected documents or index conflicts in BOTH --dry-run and --apply modes!
    if (preState.unexpectedDocumentBlockers.length > 0) {
      return {
        status: 'FAIL',
        mode: parsedArgs.mode,
        appliedWrites: false,
        safetyFlags,
        preflight: preflightSummary,
        plan: preState.plan,
        blockers: preState.unexpectedDocumentBlockers,
        error: preState.unexpectedDocumentBlockers.map((b) => b.reason).join(' | '),
      };
    }

    if (preState.conflicts.length > 0) {
      return {
        status: 'FAIL',
        mode: parsedArgs.mode,
        appliedWrites: false,
        safetyFlags,
        preflight: preflightSummary,
        plan: preState.plan,
        conflicts: preState.conflicts,
        error: `Schema conflict detected (${preState.conflicts.length}): ${preState.conflicts
          .map((c) => `${c.collection}.${c.indexName} [${c.status}]`)
          .join(', ')}`,
      };
    }

    const plannedCollectionsToCreate = preState.plan
      .filter((p) => p.collectionAction === 'CREATE')
      .map((p) => p.collection);
    const plannedIndexesToCreate = preState.plan.flatMap((p) =>
      p.indexes
        .filter((i) => i.action === 'CREATE')
        .map((i) => `${p.collection}.${i.name}`)
    );

    // DRY-RUN MODE: stop here without performing ANY write operation.
    if (parsedArgs.dryRun) {
      return {
        status: 'PASS',
        mode: 'dry-run',
        appliedWrites: false,
        safetyFlags,
        preflight: preflightSummary,
        plan: preState.plan,
        summary: {
          approvedCollections: APPROVED_COLLECTION_ALLOWLIST.length,
          approvedAppIndexes: EXPECTED_APP_INDEX_COUNT,
          expectedDefaultIdIndexes: EXPECTED_DEFAULT_ID_INDEX_COUNT,
          expectedTotalIndexesAfterApply: EXPECTED_TOTAL_INDEX_COUNT,
          collectionsToCreate: plannedCollectionsToCreate,
          indexesToCreate: plannedIndexesToCreate,
          collectionsSkipped: preState.plan
            .filter((p) => p.collectionAction === 'SKIP')
            .map((p) => p.collection),
          indexesSkipped: preState.plan.flatMap((p) =>
            p.indexes
              .filter((i) => i.action === 'SKIP')
              .map((i) => `${p.collection}.${i.name}`)
          ),
        },
      };
    }

    // APPLY MODE: strictly additive, idempotent creation inside APPROVED_COLLECTION_ALLOWLIST.
    for (const spec of APPROVED_AUTH_SCHEMA_SPEC) {
      if (!APPROVED_COLLECTION_ALLOWLIST.includes(spec.collectionName)) {
        throw new Error(`Refused non-allowlisted collection "${spec.collectionName}".`);
      }

      const existingColInfo = await db
        .listCollections({ name: spec.collectionName }, { nameOnly: true })
        .toArray();

      if (existingColInfo.length === 0) {
        await db.createCollection(spec.collectionName);
        writesPerformed = true;
        appliedOperations.collectionsCreated.push(spec.collectionName);
      } else {
        appliedOperations.collectionsSkipped.push(spec.collectionName);
      }

      const collection = db.collection(spec.collectionName);
      const currentIndexes = await collection.listIndexes().toArray();

      for (const expectedIdx of spec.indexes) {
        const classification = classifyExistingIndex(expectedIdx, currentIndexes);
        if (classification.status === 'EXISTS_AND_MATCHES') {
          appliedOperations.indexesSkipped.push(`${spec.collectionName}.${expectedIdx.name}`);
          continue;
        }
        if (classification.status !== 'MISSING') {
          throw new Error(
            `Aborting apply: conflict on ${spec.collectionName}.${expectedIdx.name} (${classification.status}).`
          );
        }

        if (typeof beforeIndexCreateHook === 'function') {
          await beforeIndexCreateHook(spec.collectionName, expectedIdx.name);
        }

        await collection.createIndex(expectedIdx.keys, buildCreateIndexOptions(expectedIdx));
        writesPerformed = true;
        appliedOperations.indexesCreated.push(`${spec.collectionName}.${expectedIdx.name}`);
      }
    }

    // Post-provisioning verification: confirm 3 collections, 11 app indexes + 3 _id_ = 14 total.
    const postState = await inspectDatabaseState(db);
    const verifiedCollections = postState.plan.filter((p) => p.collectionExists).length;
    const verifiedAppIndexes = postState.plan.reduce(
      (sum, p) =>
        sum + p.indexes.filter((i) => i.classification === 'EXISTS_AND_MATCHES').length,
      0
    );
    const verifiedDefaultIdIndexes = postState.plan.filter((p) => p.hasDefaultIdIndex).length;
    const totalVerifiedIndexes = verifiedAppIndexes + verifiedDefaultIdIndexes;

    const postVerified =
      verifiedCollections === APPROVED_COLLECTION_ALLOWLIST.length &&
      verifiedAppIndexes === EXPECTED_APP_INDEX_COUNT &&
      verifiedDefaultIdIndexes === EXPECTED_DEFAULT_ID_INDEX_COUNT &&
      totalVerifiedIndexes === EXPECTED_TOTAL_INDEX_COUNT &&
      postState.conflicts.length === 0 &&
      postState.unexpectedDocumentBlockers.length === 0;

    if (!postVerified) {
      return {
        status: 'FAIL',
        mode: 'apply',
        appliedWrites: writesPerformed,
        safetyFlags,
        preflight: preflightSummary,
        appliedOperations,
        postVerification: {
          verified: false,
          verifiedCollections,
          verifiedAppIndexes,
          verifiedDefaultIdIndexes,
          totalVerifiedIndexes,
        },
        error: 'Post-provisioning verification did not match expected 3 collections and 14 total indexes.',
      };
    }

    return {
      status: 'PASS',
      mode: 'apply',
      appliedWrites: writesPerformed,
      safetyFlags,
      preflight: preflightSummary,
      appliedOperations,
      postVerification: {
        verified: true,
        verifiedCollections,
        verifiedAppIndexes,
        verifiedDefaultIdIndexes,
        totalVerifiedIndexes,
        plan: postState.plan,
      },
    };
  } catch (error) {
    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: writesPerformed,
      safetyFlags,
      appliedOperations,
      error: sanitizeErrorText(error.message, extraSecrets),
    };
  } finally {
    if (connection && connection.readyState !== 0) {
      try {
        await connection.close();
      } catch {
        // Ignore cleanup close error
      }
    }
  }
}

async function main() {
  dotenv.config({ path: path.resolve(__dirname, '../.env') });

  const result = await runProvisionAuthSchema({
    argv: process.argv.slice(2),
    env: process.env,
    allowedDatabaseName: DEFAULT_TARGET_DATABASE,
    requireSafeFlags: true,
    requireTlsHandshake: true,
  });

  console.log(JSON.stringify(result, null, 2));
  process.exit(result.status === 'PASS' ? 0 : 1);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(
      JSON.stringify(
        {
          status: 'FAIL',
          appliedWrites: false,
          error: sanitizeErrorText(err && err.message ? err.message : 'Fatal error'),
        },
        null,
        2
      )
    );
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_TARGET_DATABASE,
  APPROVED_COLLECTION_ALLOWLIST,
  APPROVED_AUTH_SCHEMA_SPEC,
  EXPECTED_APP_INDEX_COUNT,
  EXPECTED_DEFAULT_ID_INDEX_COUNT,
  EXPECTED_TOTAL_INDEX_COUNT,
  parseCliArgs,
  validateSchemasAgainstApprovedSpec,
  classifyExistingIndex,
  validateUriTlsSecurity,
  sanitizeErrorText,
  runProvisionAuthSchema,
};
