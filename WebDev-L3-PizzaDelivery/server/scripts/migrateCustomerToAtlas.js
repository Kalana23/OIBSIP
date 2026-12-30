const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const User = require('../models/User');
const { ensureSrvDnsResolvers } = require('../config/db');
const { validateScryptParams } = require('../utils/password');
const { APPROVED_ALL_SCHEMA_SPEC } = require('./provisionAllSchema');

mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const EXPECTED_ATLAS_HOST = 'pizzarushcluster.9hsb7kf.mongodb.net';
const EXPECTED_ATLAS_DB = 'pizza_rush';

const LOCAL_RS_NAME = 'pizzaRushLocalDevRS';
const LOCAL_DB_NAME = 'pizza_rush_local_dev';
const LOCAL_MONGO_PORT = Number(process.env.DEV_AUTH_MONGO_PORT || 27028);
const LOCAL_DATA_DIR = path.resolve(__dirname, '../.local-dev-db/mongod-data');

const ALLOWED_USER_FIELDS = new Set([
  '_id',
  'fullName',
  'email',
  'passwordHash',
  'role',
  'isEmailVerified',
  'emailVerifiedAt',
  'accountStatus',
  'credentialVersion',
  'passwordChangedAt',
  'createdAt',
  'updatedAt',
  '__v',
]);

function redactSecrets(text) {
  return String(text || '').replace(/mongodb(\+srv)?:\/\/[^\s"'`]+/gi, '[REDACTED_MONGODB_URI]');
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  let mode = 'dry-run';
  let hasDryRun = false;
  let hasApply = false;
  let email = String(process.env.MIGRATE_CUSTOMER_EMAIL || '').trim().toLowerCase();

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--dry-run') {
      hasDryRun = true;
      mode = 'dry-run';
    } else if (arg === '--apply') {
      hasApply = true;
      mode = 'apply';
    } else if (arg === '--email' && i + 1 < args.length) {
      email = String(args[i + 1]).trim().toLowerCase();
      i += 1;
    } else {
      throw new Error(`Unsupported CLI argument: ${arg}`);
    }
  }

  if (hasDryRun && hasApply) {
    throw new Error('Cannot specify both --dry-run and --apply.');
  }

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(
      'Target customer email is required. Pass --email <customer-email> or set MIGRATE_CUSTOMER_EMAIL.'
    );
  }

  return { mode, email };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isTcpPortOpen(port) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => {
      sock.destroy();
      resolve(false);
    });
  });
}

function findLocalMongodExecutable() {
  if (process.env.MONGOD_PATH && fs.existsSync(process.env.MONGOD_PATH)) {
    return process.env.MONGOD_PATH;
  }
  const roots = [
    path.join('C:', 'Program Files', 'MongoDB', 'Server'),
    path.join('C:', 'Program Files (x86)', 'MongoDB', 'Server'),
  ];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const versions = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
      .reverse();
    for (const ver of versions) {
      const candidate = path.join(root, ver, 'bin', 'mongod.exe');
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  throw new Error('Local mongod executable not found.');
}

async function ensureLocalSourceReplicaSet() {
  if (!fs.existsSync(LOCAL_DATA_DIR)) {
    throw new Error('Local persistent database directory does not exist; aborting without creating empty DB.');
  }

  let spawnedProcess = null;
  const alreadyUp = await isTcpPortOpen(LOCAL_MONGO_PORT);

  if (!alreadyUp) {
    const mongodPath = findLocalMongodExecutable();
    spawnedProcess = spawn(
      mongodPath,
      [
        '--replSet',
        LOCAL_RS_NAME,
        '--bind_ip',
        '127.0.0.1',
        '--port',
        String(LOCAL_MONGO_PORT),
        '--dbpath',
        LOCAL_DATA_DIR,
      ],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      }
    );

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (await isTcpPortOpen(LOCAL_MONGO_PORT)) break;
      await sleep(200);
    }
    if (!(await isTcpPortOpen(LOCAL_MONGO_PORT))) {
      if (spawnedProcess && spawnedProcess.exitCode === null) spawnedProcess.kill('SIGTERM');
      throw new Error(`Timed out starting existing local MongoDB on 127.0.0.1:${LOCAL_MONGO_PORT}.`);
    }
  }

  const localUri = `mongodb://127.0.0.1:${LOCAL_MONGO_PORT}/${LOCAL_DB_NAME}?replicaSet=${LOCAL_RS_NAME}&directConnection=true`;
  const conn = await mongoose
    .createConnection(localUri, {
      serverSelectionTimeoutMS: 10000,
      autoCreate: false,
      autoIndex: false,
    })
    .asPromise();

  // Wait briefly for primary readiness if freshly started
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const hello = await conn.db.admin().command({ hello: 1 });
    if (hello.isWritablePrimary) break;
    await sleep(200);
  }

  return { localConn: conn, spawnedProcess, wasAlreadyRunning: alreadyUp };
}

function validateScryptHashFormat(storedHash) {
  if (typeof storedHash !== 'string') {
    return { valid: false, reason: 'Password hash is not a string.' };
  }
  const parts = storedHash.split('$');
  if (parts.length !== 5 || parts[1] !== 'scrypt') {
    return { valid: false, reason: 'Password hash does not use expected $scrypt$ encoding.' };
  }
  const params = {};
  for (const segment of parts[2].split(',')) {
    const [k, v] = segment.split('=');
    if (!k || v === undefined) {
      return { valid: false, reason: 'Malformed scrypt parameter segment.' };
    }
    params[k] = Number(v);
  }
  const saltHex = parts[3];
  const derivedHex = parts[4];
  if (
    !saltHex ||
    saltHex.length < 16 ||
    !/^[a-f0-9]+$/i.test(saltHex) ||
    !derivedHex ||
    derivedHex.length % 2 !== 0 ||
    !/^[a-f0-9]+$/i.test(derivedHex)
  ) {
    return { valid: false, reason: 'Malformed scrypt salt or derived key hex encoding.' };
  }
  const keylen = Buffer.from(derivedHex, 'hex').length;
  const ok = validateScryptParams({ N: params.N, r: params.r, p: params.p, keylen });
  return {
    valid: ok,
    algorithm: 'scrypt',
    params: { N: params.N, r: params.r, p: params.p, keylen },
    reason: ok ? null : 'scrypt parameters outside supported OWASP bounds.',
  };
}

function constantTimeHashEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function datesEqual(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return new Date(a).getTime() === new Date(b).getTime();
}

function compareMigratedDocs(sourceDoc, targetDoc) {
  const diffs = [];
  if (String(sourceDoc._id) !== String(targetDoc._id)) diffs.push('_id');
  if (sourceDoc.fullName !== targetDoc.fullName) diffs.push('fullName');
  if (sourceDoc.email !== targetDoc.email) diffs.push('email');
  if (!constantTimeHashEqual(sourceDoc.passwordHash, targetDoc.passwordHash)) {
    diffs.push('passwordHash');
  }
  if (sourceDoc.role !== targetDoc.role) diffs.push('role');
  if (sourceDoc.isEmailVerified !== targetDoc.isEmailVerified) diffs.push('isEmailVerified');
  if (!datesEqual(sourceDoc.emailVerifiedAt, targetDoc.emailVerifiedAt)) {
    diffs.push('emailVerifiedAt');
  }
  if (sourceDoc.accountStatus !== targetDoc.accountStatus) diffs.push('accountStatus');
  if ((sourceDoc.credentialVersion ?? 0) !== (targetDoc.credentialVersion ?? 0)) {
    diffs.push('credentialVersion');
  }
  if (!datesEqual(sourceDoc.passwordChangedAt, targetDoc.passwordChangedAt)) {
    diffs.push('passwordChangedAt');
  }
  if (!datesEqual(sourceDoc.createdAt, targetDoc.createdAt)) diffs.push('createdAt');
  if (!datesEqual(sourceDoc.updatedAt, targetDoc.updatedAt)) diffs.push('updatedAt');
  return diffs;
}

function loadAtlasUri() {
  const atlasEnvPath = path.resolve(__dirname, '../.env.atlas');
  if (!fs.existsSync(atlasEnvPath)) {
    throw new Error('server/.env.atlas not found.');
  }
  const parsed = dotenv.parse(fs.readFileSync(atlasEnvPath, 'utf8'));
  const uri = String(parsed.ATLAS_MONGODB_URI || '').trim();
  if (!uri || !uri.startsWith('mongodb+srv://') || uri.includes('<')) {
    throw new Error('Valid ATLAS_MONGODB_URI (mongodb+srv://) is required in server/.env.atlas.');
  }
  const url = new URL(uri);
  if (url.hostname !== EXPECTED_ATLAS_HOST) {
    throw new Error(
      `Refusing to migrate to unexpected Atlas host "${url.hostname}"; expected "${EXPECTED_ATLAS_HOST}".`
    );
  }
  return uri;
}

async function runCustomerMigration({ mode = 'dry-run', email } = {}) {
  const normalizedEmail = String(email || process.env.MIGRATE_CUSTOMER_EMAIL || '')
    .trim()
    .toLowerCase();
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error(
      'A valid target customer email is required via --email or MIGRATE_CUSTOMER_EMAIL.'
    );
  }
  const atlasUri = loadAtlasUri();
  ensureSrvDnsResolvers(atlasUri);

  let localHandle = null;
  let atlasConn = null;

  try {
    // 1. Connect to existing local persistent MongoDB replica set (never wiping data)
    localHandle = await ensureLocalSourceReplicaSet();
    const localDb = localHandle.localConn.db;
    const localUsersCol = localDb.collection('users');

    const localTotalUsers = await localUsersCol.countDocuments({});
    const matchingSourceDocs = await localUsersCol.find({ email: normalizedEmail }).toArray();

    if (matchingSourceDocs.length !== 1) {
      throw new Error(
        `Expected exactly 1 source account for the specified target email, found ${matchingSourceDocs.length}.`
      );
    }

    const sourceDoc = matchingSourceDocs[0];

    // Check unknown / incompatible fields
    const unknownFields = Object.keys(sourceDoc).filter((k) => !ALLOWED_USER_FIELDS.has(k));
    if (unknownFields.length > 0) {
      throw new Error(`Source user document contains unexpected fields: ${unknownFields.join(', ')}`);
    }

    // Validate required business eligibility criteria
    if (sourceDoc.role !== 'customer') {
      throw new Error(`Refusing migration: source role is "${sourceDoc.role}", expected "customer".`);
    }
    if (sourceDoc.accountStatus !== 'active') {
      throw new Error(
        `Refusing migration: source accountStatus is "${sourceDoc.accountStatus}", expected "active".`
      );
    }
    if (sourceDoc.isEmailVerified !== true || !sourceDoc.emailVerifiedAt) {
      throw new Error('Refusing migration: source account email verification is not complete.');
    }

    // Validate existing scrypt passwordHash internally without printing it
    const scryptCheck = validateScryptHashFormat(sourceDoc.passwordHash);
    if (!scryptCheck.valid) {
      throw new Error(`Refusing migration: invalid source passwordHash (${scryptCheck.reason}).`);
    }

    // Validate source document against Mongoose User schema (strict validation)
    const LocalUserValidator = localHandle.localConn.model('UserMigrationCheck', User.schema, 'users');
    const validationDoc = new LocalUserValidator(sourceDoc);
    await validationDoc.validate();

    // Audit source dependencies (sessions & tokens are intentionally excluded from migration)
    const sourceLocalCollections = new Set(
      (await localDb.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
    );
    const excludedAuthTokensCount = sourceLocalCollections.has('authtokens')
      ? await localDb.collection('authtokens').countDocuments({ user: sourceDoc._id })
      : 0;
    const excludedAuthSessionsCount = sourceLocalCollections.has('authsessions')
      ? await localDb.collection('authsessions').countDocuments({ user: sourceDoc._id })
      : 0;
    const sourceOrdersCount = sourceLocalCollections.has('orders')
      ? await localDb.collection('orders').countDocuments({ customer: sourceDoc._id })
      : 0;

    if (sourceOrdersCount > 0) {
      throw new Error(
        `Refusing migration: found ${sourceOrdersCount} local order document(s) linked to this customer; order migration is out of Stage 2 scope.`
      );
    }

    // 2. Connect to dedicated Atlas PizzaRushCluster (strict TLS, zero local fallback)
    atlasConn = await mongoose
      .createConnection(atlasUri, {
        serverSelectionTimeoutMS: 10000,
        connectTimeoutMS: 10000,
        tls: true,
        tlsAllowInvalidCertificates: false,
        autoCreate: false,
        autoIndex: false,
      })
      .asPromise();

    if (atlasConn.name !== EXPECTED_ATLAS_DB) {
      throw new Error(
        `Connected to unexpected Atlas database "${atlasConn.name}"; expected "${EXPECTED_ATLAS_DB}".`
      );
    }

    const atlasDb = atlasConn.db;
    const connStatus = await atlasDb.admin().command({ connectionStatus: 1, showPrivileges: false });
    const roles = (connStatus && connStatus.authInfo && connStatus.authInfo.authenticatedUserRoles) || [];
    const scopedOk =
      roles.length === 1 && roles[0].role === 'readWrite' && roles[0].db === EXPECTED_ATLAS_DB;
    if (!scopedOk) {
      throw new Error('Target Atlas database user does not match scoped readWrite@pizza_rush.');
    }

    // Verify all 9 expected collections exist on Atlas
    const atlasCols = (await atlasDb.listCollections({}, { nameOnly: true }).toArray())
      .map((c) => c.name)
      .sort();
    const expectedCols = APPROVED_ALL_SCHEMA_SPEC.map((s) => s.collectionName).sort();
    const missingCols = expectedCols.filter((c) => !atlasCols.includes(c));
    if (missingCols.length > 0) {
      throw new Error(`Target Atlas database missing required collections: ${missingCols.join(', ')}`);
    }

    const atlasUsersCol = atlasDb.collection('users');
    const existingByEmail = await atlasUsersCol.findOne({ email: sourceDoc.email });
    const existingById = await atlasUsersCol.findOne({ _id: sourceDoc._id });

    let migrationState = 'READY_TO_INSERT';
    let conflictDetails = [];

    if (existingByEmail || existingById) {
      const targetMatch = existingByEmail || existingById;
      if (
        existingByEmail &&
        existingById &&
        String(existingByEmail._id) !== String(existingById._id)
      ) {
        throw new Error('Conflict: target Atlas users collection has separate documents matching email and _id.');
      }
      const diffs = compareMigratedDocs(sourceDoc, targetMatch);
      if (diffs.length > 0) {
        conflictDetails = diffs;
        throw new Error(
          `Conflict: existing target Atlas user differs on field(s): ${diffs.join(', ')}. Aborting without overwrite.`
        );
      }
      migrationState = 'ALREADY_MIGRATED_IDENTICAL';
    }

    // Construct exact preserved document for single-document transactional insert
    const docToInsert = {
      _id: sourceDoc._id,
      fullName: sourceDoc.fullName,
      email: sourceDoc.email,
      passwordHash: sourceDoc.passwordHash,
      role: sourceDoc.role,
      isEmailVerified: sourceDoc.isEmailVerified,
      emailVerifiedAt: sourceDoc.emailVerifiedAt,
      accountStatus: sourceDoc.accountStatus,
      credentialVersion:
        typeof sourceDoc.credentialVersion === 'number' ? sourceDoc.credentialVersion : 0,
      passwordChangedAt: sourceDoc.passwordChangedAt ?? null,
      createdAt: sourceDoc.createdAt,
      updatedAt: sourceDoc.updatedAt,
      __v: typeof sourceDoc.__v === 'number' ? sourceDoc.__v : 0,
    };

    let appliedWrites = false;
    let transactionCommitted = false;

    if (mode === 'apply' && migrationState === 'READY_TO_INSERT') {
      const txSession = await atlasConn.startSession();
      try {
        await txSession.withTransaction(async () => {
          const insertResult = await atlasUsersCol.insertOne(docToInsert, { session: txSession });
          if (!insertResult.acknowledged || String(insertResult.insertedId) !== String(sourceDoc._id)) {
            throw new Error('Transactional insert did not acknowledge expected ObjectId.');
          }
        });
        appliedWrites = true;
        transactionCommitted = true;
        migrationState = 'MIGRATED_COMMITTED';
      } finally {
        await txSession.endSession();
      }
    }

    // 3. Post-check read-only verification across Atlas & local
    const atlasTargetAfter = await atlasUsersCol.findOne({ _id: sourceDoc._id });
    const atlasEmailCount = await atlasUsersCol.countDocuments({ email: sourceDoc.email });
    const passwordHashMatchesSource = atlasTargetAfter
      ? constantTimeHashEqual(sourceDoc.passwordHash, atlasTargetAfter.passwordHash)
      : null;

    const atlasCollectionCounts = {};
    let atlasTotalIndexes = 0;
    for (const colName of expectedCols) {
      atlasCollectionCounts[colName] = await atlasDb.collection(colName).countDocuments({});
      const idxs = await atlasDb.collection(colName).listIndexes().toArray();
      atlasTotalIndexes += idxs.length;
    }

    const localTotalUsersAfter = await localUsersCol.countDocuments({});

    return {
      status: 'PASS',
      mode,
      appliedWrites,
      transactionCommitted,
      migrationState,
      conflictDetails,
      source: {
        database: LOCAL_DB_NAME,
        localServerWasAlreadyRunning: localHandle.wasAlreadyRunning,
        totalUsersBefore: localTotalUsers,
        totalUsersAfter: localTotalUsersAfter,
        localPreservedUntouched: localTotalUsers === localTotalUsersAfter,
        matchedCustomerCount: matchingSourceDocs.length,
        customerObjectId: String(sourceDoc._id),
        email: sourceDoc.email,
        fullName: sourceDoc.fullName,
        role: sourceDoc.role,
        accountStatus: sourceDoc.accountStatus,
        isEmailVerified: sourceDoc.isEmailVerified,
        emailVerifiedAt: sourceDoc.emailVerifiedAt,
        credentialVersion: docToInsert.credentialVersion,
        createdAt: sourceDoc.createdAt,
        updatedAt: sourceDoc.updatedAt,
        passwordHashValidated: scryptCheck.valid,
        passwordHashAlgorithm: scryptCheck.algorithm,
        passwordHashParams: scryptCheck.params,
        excludedDependencies: {
          authTokensExcluded: excludedAuthTokensCount,
          authSessionsExcluded: excludedAuthSessionsCount,
          ordersFound: sourceOrdersCount,
          otherLocalUsersExcluded: localTotalUsers - 1,
        },
      },
      target: {
        clusterHost: EXPECTED_ATLAS_HOST,
        database: atlasConn.name,
        scopedReadWritePizzaRushOnly: scopedOk,
        collectionsCount: atlasCols.length,
        totalIndexes: atlasTotalIndexes,
        collectionDocumentCounts: atlasCollectionCounts,
        migratedUserPresent: Boolean(atlasTargetAfter),
        duplicateEmailCount: atlasEmailCount,
        preservedObjectIdMatches: atlasTargetAfter
          ? String(atlasTargetAfter._id) === String(sourceDoc._id)
          : null,
        preservedEmailVerified: atlasTargetAfter ? atlasTargetAfter.isEmailVerified : null,
        preservedRole: atlasTargetAfter ? atlasTargetAfter.role : null,
        preservedAccountStatus: atlasTargetAfter ? atlasTargetAfter.accountStatus : null,
        preservedCredentialVersion: atlasTargetAfter ? atlasTargetAfter.credentialVersion : null,
        preservedTimestampsMatch: atlasTargetAfter
          ? datesEqual(sourceDoc.createdAt, atlasTargetAfter.createdAt) &&
            datesEqual(sourceDoc.updatedAt, atlasTargetAfter.updatedAt) &&
            datesEqual(sourceDoc.emailVerifiedAt, atlasTargetAfter.emailVerifiedAt)
          : null,
        passwordHashMatchesSource,
      },
    };
  } finally {
    if (atlasConn && atlasConn.readyState !== 0) {
      await atlasConn.close().catch(() => {});
    }
    if (localHandle) {
      if (localHandle.localConn && localHandle.localConn.readyState !== 0) {
        await localHandle.localConn.close().catch(() => {});
      }
      if (localHandle.spawnedProcess && localHandle.spawnedProcess.exitCode === null) {
        localHandle.spawnedProcess.kill('SIGTERM');
      }
    }
  }
}

if (require.main === module) {
  const { mode, email } = parseCliArgs(process.argv);
  runCustomerMigration({ mode, email })
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
    })
    .catch((err) => {
      console.error(redactSecrets(err.message));
      process.exit(1);
    });
}

module.exports = {
  parseCliArgs,
  runCustomerMigration,
};
