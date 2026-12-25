const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const mongoose = require('mongoose');

mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const {
  APPROVED_COLLECTION_ALLOWLIST,
  APPROVED_AUTH_SCHEMA_SPEC,
  EXPECTED_APP_INDEX_COUNT,
  EXPECTED_TOTAL_INDEX_COUNT,
  parseCliArgs,
  validateSchemasAgainstApprovedSpec,
  validateUriTlsSecurity,
  sanitizeErrorText,
  runProvisionAuthSchema,
} = require('../scripts/provisionAuthSchema');
const {
  startIsolatedReplicaSet,
  assertStrictLocalTestUri,
} = require('./helpers/isolatedReplicaSet');

const SAFE_TEST_ENV = Object.freeze({
  NODE_ENV: 'test',
  AUTH_ENABLED: 'false',
  EMAIL_ENABLED: 'false',
  COOKIE_ALLOW_INSECURE_HTTP: 'false',
});

function buildLocalRsUri(rs) {
  const uri = `mongodb://127.0.0.1:${rs.port}/${rs.dbName}?replicaSet=${rs.replicaSetName}&directConnection=true`;
  assertStrictLocalTestUri(uri, rs.port, rs.dbName);
  return uri;
}

test('STEP 14B — CLI argument validation, schema spec parity, TLS rules & secret redaction', () => {
  // Default mode is --dry-run
  assert.deepEqual(parseCliArgs([]), { mode: 'dry-run', apply: false, dryRun: true });
  assert.deepEqual(parseCliArgs(['--dry-run']), { mode: 'dry-run', apply: false, dryRun: true });
  assert.deepEqual(parseCliArgs(['--', '--apply']), { mode: 'apply', apply: true, dryRun: false });

  // Contradictory & unknown arguments rejected
  assert.throws(() => parseCliArgs(['--dry-run', '--apply']), /Contradictory arguments/);
  assert.throws(() => parseCliArgs(['--force']), /Unsupported argument/);
  assert.throws(() => parseCliArgs(['--drop']), /Unsupported argument/);
  assert.throws(() => parseCliArgs(['pizza_rush']), /Unsupported argument/);

  // Mongoose schemas match approved 3-collection / 11-app-index migration plan exactly
  const specCheck = validateSchemasAgainstApprovedSpec();
  assert.equal(specCheck.valid, true, `Schema mismatches: ${specCheck.mismatches.join('; ')}`);
  assert.equal(APPROVED_COLLECTION_ALLOWLIST.length, 3);
  assert.equal(
    APPROVED_AUTH_SCHEMA_SPEC.reduce((sum, s) => sum + s.indexes.length, 0),
    EXPECTED_APP_INDEX_COUNT
  );

  // TLS security checks reject insecure URI flags
  assert.equal(
    validateUriTlsSecurity('mongodb+srv://u:p@cluster.mongodb.net/pizza_rush?tlsAllowInvalidCertificates=true')
      .valid,
    false
  );
  assert.equal(
    validateUriTlsSecurity('mongodb+srv://u:p@cluster.mongodb.net/pizza_rush?tlsInsecure=true').valid,
    false
  );
  assert.equal(
    validateUriTlsSecurity('mongodb+srv://u:p@cluster.mongodb.net/pizza_rush?sslValidate=false').valid,
    false
  );
  assert.equal(
    validateUriTlsSecurity('mongodb+srv://u:p@cluster.mongodb.net/pizza_rush?tls=false').valid,
    false
  );

  // Secret redaction removes URIs, credentials, Atlas hosts, and custom secrets
  const fakePass = 'S3cr3tPassw0rd99!';
  const rawErr = `Failed connecting to mongodb+srv://app_user:${fakePass}@cluster0.abcde.mongodb.net/pizza_rush (host cluster0.abcde.mongodb.net, pass ${fakePass})`;
  const sanitized = sanitizeErrorText(rawErr, [fakePass]);
  assert.equal(sanitized.includes(fakePass), false);
  assert.equal(sanitized.includes('cluster0.abcde.mongodb.net'), false);
  assert.equal(sanitized.includes('app_user'), false);

  // CLI returns non-zero exit code on invalid flags
  const scriptPath = path.resolve(__dirname, '../scripts/provisionAuthSchema.js');
  let cliExitedNonZero = false;
  try {
    execFileSync(process.execPath, [scriptPath, '--invalid-flag'], {
      stdio: 'pipe',
      env: { ...process.env, ...SAFE_TEST_ENV },
    });
  } catch (err) {
    cliExitedNonZero = err.status !== 0;
    const output = (err.stdout || '').toString();
    assert.match(output, /"status":\s*"FAIL"/);
    assert.match(output, /Unsupported argument/);
  }
  assert.equal(cliExitedNonZero, true);
});

test('STEP 14B — Isolated dry-run performs zero writes, apply provisions exact 14 indexes, repeated apply is idempotent', async () => {
  const rs = await startIsolatedReplicaSet({});
  try {
    const uri = buildLocalRsUri(rs);

    // 1. Default dry-run (no args) performs zero writes
    const defaultDryRun = await runProvisionAuthSchema({
      argv: [],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });
    assert.equal(defaultDryRun.status, 'PASS');
    assert.equal(defaultDryRun.mode, 'dry-run');
    assert.equal(defaultDryRun.appliedWrites, false);
    assert.deepEqual(defaultDryRun.summary.collectionsToCreate, [
      'users',
      'authtokens',
      'authsessions',
    ]);
    assert.equal(defaultDryRun.summary.indexesToCreate.length, EXPECTED_APP_INDEX_COUNT);
    assert.equal(defaultDryRun.summary.expectedTotalIndexesAfterApply, EXPECTED_TOTAL_INDEX_COUNT);
    assert.equal(defaultDryRun.preflight.unexpectedDocumentsCount, 0);
    assert.equal(defaultDryRun.preflight.conflictsCount, 0);
    assert.equal(defaultDryRun.preflight.ttlAtRiskDocuments, 0);

    // Confirm database still has 0 collections
    const colsAfterDryRun = await rs.connection.db.listCollections().toArray();
    assert.equal(colsAfterDryRun.length, 0);

    // 2. Explicit --apply provisions exact 3 collections + 11 app indexes + 3 _id_ = 14 total
    const applyResult = await runProvisionAuthSchema({
      argv: ['--apply'],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });
    assert.equal(applyResult.status, 'PASS', applyResult.error);
    assert.equal(applyResult.mode, 'apply');
    assert.equal(applyResult.appliedWrites, true);
    assert.deepEqual(applyResult.appliedOperations.collectionsCreated, [
      'users',
      'authtokens',
      'authsessions',
    ]);
    assert.equal(applyResult.appliedOperations.indexesCreated.length, EXPECTED_APP_INDEX_COUNT);
    assert.equal(applyResult.postVerification.verified, true);
    assert.equal(applyResult.postVerification.verifiedCollections, 3);
    assert.equal(applyResult.postVerification.verifiedAppIndexes, 11);
    assert.equal(applyResult.postVerification.verifiedDefaultIdIndexes, 3);
    assert.equal(applyResult.postVerification.totalVerifiedIndexes, 14);

    // Directly inspect live collections & index options on the isolated replica set
    const colsAfterApply = (await rs.connection.db.listCollections().toArray())
      .map((c) => c.name)
      .sort();
    assert.deepEqual(colsAfterApply, ['authsessions', 'authtokens', 'users']);

    const userIndexes = await rs.connection.db.collection('users').listIndexes().toArray();
    assert.equal(userIndexes.length, 3);
    const emailIdx = userIndexes.find((i) => i.name === 'email_1');
    assert.equal(emailIdx.unique, true);
    assert.deepEqual(emailIdx.key, { email: 1 });
    const roleIdx = userIndexes.find((i) => i.name === 'role_1_accountStatus_1');
    assert.deepEqual(Object.entries(roleIdx.key), [
      ['role', 1],
      ['accountStatus', 1],
    ]);

    const tokenIndexes = await rs.connection.db.collection('authtokens').listIndexes().toArray();
    assert.equal(tokenIndexes.length, 4);
    assert.equal(tokenIndexes.find((i) => i.name === 'tokenHash_1').unique, true);
    assert.equal(tokenIndexes.find((i) => i.name === 'expiresAt_1').expireAfterSeconds, 0);

    const sessionIndexes = await rs.connection.db
      .collection('authsessions')
      .listIndexes()
      .toArray();
    assert.equal(sessionIndexes.length, 7);
    const rtIdx = sessionIndexes.find((i) => i.name === 'currentRefreshTokenHash_1');
    assert.equal(rtIdx.unique, true);
    assert.deepEqual(rtIdx.partialFilterExpression, {
      currentRefreshTokenHash: { $type: 'string' },
    });
    assert.equal(sessionIndexes.find((i) => i.name === 'cleanupAt_1').expireAfterSeconds, 0);

    // 3. Repeated --apply is strictly idempotent (zero writes performed)
    const repeatApply = await runProvisionAuthSchema({
      argv: ['--apply'],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });
    assert.equal(repeatApply.status, 'PASS');
    assert.equal(repeatApply.appliedWrites, false);
    assert.deepEqual(repeatApply.appliedOperations.collectionsCreated, []);
    assert.deepEqual(repeatApply.appliedOperations.indexesCreated, []);
    assert.equal(repeatApply.appliedOperations.collectionsSkipped.length, 3);
    assert.equal(repeatApply.appliedOperations.indexesSkipped.length, 11);
    assert.equal(repeatApply.postVerification.totalVerifiedIndexes, 14);

    // 4. Subsequent --dry-run reports 0 collections/indexes to create
    const postDryRun = await runProvisionAuthSchema({
      argv: ['--dry-run'],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });
    assert.equal(postDryRun.status, 'PASS');
    assert.deepEqual(postDryRun.summary.collectionsToCreate, []);
    assert.deepEqual(postDryRun.summary.indexesToCreate, []);
    assert.equal(postDryRun.summary.collectionsSkipped.length, 3);
    assert.equal(postDryRun.summary.indexesSkipped.length, 11);
  } finally {
    await rs.stop();
  }
});

test('STEP 14B — Partial provisioning interruption recovers cleanly on re-run', async () => {
  const rs = await startIsolatedReplicaSet({});
  try {
    const uri = buildLocalRsUri(rs);

    // Simulate transient network failure right before creating authsessions.sessionId_1
    const interrupted = await runProvisionAuthSchema({
      argv: ['--apply'],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
      beforeIndexCreateHook(colName, idxName) {
        if (colName === 'authsessions' && idxName === 'sessionId_1') {
          throw new Error('Simulated transient MongoDB Atlas network interruption');
        }
      },
    });

    assert.equal(interrupted.status, 'FAIL');
    assert.equal(interrupted.appliedWrites, true);
    assert.match(interrupted.error, /Simulated transient/);
    assert.equal(interrupted.appliedOperations.indexesCreated.length, 5);

    // Re-running --apply recovers cleanly, skipping the first 5 indexes and creating the remaining 6
    const recovered = await runProvisionAuthSchema({
      argv: ['--apply'],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });

    assert.equal(recovered.status, 'PASS', recovered.error);
    assert.equal(recovered.appliedWrites, true);
    assert.equal(recovered.appliedOperations.collectionsCreated.length, 0);
    assert.equal(recovered.appliedOperations.collectionsSkipped.length, 3);
    assert.equal(recovered.appliedOperations.indexesSkipped.length, 5);
    assert.equal(recovered.appliedOperations.indexesCreated.length, 6);
    assert.equal(recovered.postVerification.verified, true);
    assert.equal(recovered.postVerification.totalVerifiedIndexes, 14);
  } finally {
    await rs.stop();
  }
});

test('STEP 14B — Guardrails reject wrong DB, unsafe flags, unexpected documents, and index conflicts', async () => {
  const rs = await startIsolatedReplicaSet({});
  try {
    const uri = buildLocalRsUri(rs);

    // 1. Wrong target database rejected before any write
    const wrongDbUri = `mongodb://127.0.0.1:${rs.port}/wrong_db_target?replicaSet=${rs.replicaSetName}&directConnection=true`;
    const wrongDbRes = await runProvisionAuthSchema({
      argv: ['--apply'],
      env: SAFE_TEST_ENV,
      uri: wrongDbUri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });
    assert.equal(wrongDbRes.status, 'FAIL');
    assert.equal(wrongDbRes.appliedWrites, false);
    assert.match(wrongDbRes.error, /Target database guard rejected/);

    // 2. Unsafe runtime flags rejected
    const unsafeFlagRes = await runProvisionAuthSchema({
      argv: ['--dry-run'],
      env: { ...SAFE_TEST_ENV, AUTH_ENABLED: 'true' },
      uri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });
    assert.equal(unsafeFlagRes.status, 'FAIL');
    assert.equal(unsafeFlagRes.appliedWrites, false);
    assert.match(unsafeFlagRes.error, /Unsafe runtime flags/);

    // 3. Unexpected existing document & TTL risk detection aborts cleanly without writes
    await rs.connection.db.createCollection('authtokens');
    await rs.connection.db.collection('authtokens').insertOne({
      tokenHash: 'a'.repeat(64),
      purpose: 'email_verification',
      expiresAt: new Date(Date.now() - 60_000),
    });

    const unexpectedDocRes = await runProvisionAuthSchema({
      argv: ['--apply'],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });
    assert.equal(unexpectedDocRes.status, 'FAIL');
    assert.equal(unexpectedDocRes.appliedWrites, false);
    assert.equal(unexpectedDocRes.preflight.unexpectedDocumentsCount, 1);
    assert.equal(unexpectedDocRes.preflight.ttlAtRiskDocuments, 1);
    assert.match(unexpectedDocRes.error, /unexpectedly contains 1 existing document/);

    // Clean up test document (only inside isolated temp DB) to test index conflicts next
    await rs.connection.db.collection('authtokens').deleteMany({});

    // 4. OPTIONS_MISMATCH conflict (non-unique email_1) aborts without dropping existing index
    await rs.connection.db.createCollection('users');
    await rs.connection.db.collection('users').createIndex({ email: 1 }, { name: 'email_1' });

    const optConflictRes = await runProvisionAuthSchema({
      argv: ['--apply'],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });
    assert.equal(optConflictRes.status, 'FAIL');
    assert.equal(optConflictRes.appliedWrites, false);
    assert.equal(optConflictRes.conflicts[0].status, 'OPTIONS_MISMATCH');
    assert.equal(optConflictRes.conflicts[0].indexName, 'email_1');

    // Confirm conflicting index was NOT dropped
    const stillPresentOpt = await rs.connection.db.collection('users').listIndexes().toArray();
    assert.equal(stillPresentOpt.some((i) => i.name === 'email_1'), true);

    // 5. NAME_CONFLICT (same keys under different name) aborts without dropping existing index
    await rs.connection.db.collection('users').dropIndex('email_1');
    await rs.connection.db
      .collection('users')
      .createIndex({ email: 1 }, { name: 'custom_email_conflict', unique: true });

    const nameConflictRes = await runProvisionAuthSchema({
      argv: ['--apply'],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });
    assert.equal(nameConflictRes.status, 'FAIL');
    assert.equal(nameConflictRes.appliedWrites, false);
    assert.equal(nameConflictRes.conflicts[0].status, 'NAME_CONFLICT');

    // Confirm conflicting index was NOT dropped
    const stillPresentName = await rs.connection.db.collection('users').listIndexes().toArray();
    assert.equal(stillPresentName.some((i) => i.name === 'custom_email_conflict'), true);

    // 6. Failure redaction: bad URI credentials never leak into returned error
    const leakedPass = 'TopSecretAtlasPass88!';
    const badAuthUri = `mongodb://bad_user:${leakedPass}@127.0.0.1:1/${rs.dbName}?serverSelectionTimeoutMS=500`;
    const failRes = await runProvisionAuthSchema({
      argv: ['--dry-run'],
      env: SAFE_TEST_ENV,
      uri: badAuthUri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });
    assert.equal(failRes.status, 'FAIL');
    assert.equal(JSON.stringify(failRes).includes(leakedPass), false);
    assert.equal(JSON.stringify(failRes).includes('bad_user'), false);
  } finally {
    await rs.stop();
  }
});
