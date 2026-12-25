const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const mongoose = require('mongoose');

mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const UserBase = require('../models/User');
const AuthTokenBase = require('../models/AuthToken');
const AuthSessionBase = require('../models/AuthSession');
const { runProvisionAuthSchema } = require('../scripts/provisionAuthSchema');
const {
  APPROVED_TEST_EMAIL,
  parseCliArgs,
  validateApprovedTestMailbox,
  stripTerminalEscapeSequences,
  isValidRawHexToken,
  extractTokenInput,
  promptHiddenLine,
  createGuardedEmailService,
  cleanupScopedTestRecords,
  runLiveAuthEmailQa,
} = require('../scripts/liveAuthEmailQa');
const {
  startIsolatedReplicaSet,
  assertStrictLocalTestUri,
} = require('./helpers/isolatedReplicaSet');

const SAFE_TEST_ENV = Object.freeze({
  NODE_ENV: 'development',
  AUTH_ENABLED: 'false',
  EMAIL_ENABLED: 'false',
  COOKIE_ALLOW_INSECURE_HTTP: 'false',
  EMAIL_TRANSPORT: 'smtp',
  SMTP_HOST: 'smtp.gmail.com',
  SMTP_PORT: '465',
  SMTP_SECURE: 'true',
  SMTP_USER: 'pizzarush.notifications@gmail.com',
  SMTP_PASS: 'test-only-in-memory-app-pass',
  EMAIL_FROM: 'PIZZA RUSH <pizzarush.notifications@gmail.com>',
  FRONTEND_URL: 'http://localhost:5173',
});

function buildLocalRsUri(rs) {
  const uri = `mongodb://127.0.0.1:${rs.port}/${rs.dbName}?replicaSet=${rs.replicaSetName}&directConnection=true`;
  assertStrictLocalTestUri(uri, rs.port, rs.dbName);
  return uri;
}

function createInMemoryTransport() {
  const sent = [];
  return {
    sent,
    async verify() {
      return true;
    },
    async sendMail(mailOptions) {
      sent.push(mailOptions);
      return {
        messageId: `<qa14c-${sent.length}@pizzarush.test>`,
        accepted: [mailOptions.to],
        rejected: [],
      };
    },
  };
}

test('STEP 14C — Write approval guard, CLI restrictions, recipient lock & 3-email budget', async () => {
  // Default mode is read-only preflight
  assert.deepEqual(parseCliArgs([]), {
    mode: 'preflight',
    executeLive: false,
    preflightOnly: true,
    confirmedMailbox: null,
  });
  assert.deepEqual(parseCliArgs(['--preflight']), {
    mode: 'preflight',
    executeLive: false,
    preflightOnly: true,
    confirmedMailbox: null,
  });

  // Explicit --execute-live requires --confirm-mailbox
  assert.throws(() => parseCliArgs(['--execute-live']), /Explicit mailbox ownership confirmation/);
  assert.throws(
    () => parseCliArgs([`--confirm-mailbox=${APPROVED_TEST_EMAIL}`]),
    /may only be provided together with --execute-live/
  );
  assert.throws(
    () => parseCliArgs(['--preflight', '--execute-live', `--confirm-mailbox=${APPROVED_TEST_EMAIL}`]),
    /Contradictory arguments/
  );
  // Passing secrets/tokens via CLI arguments is strictly forbidden
  assert.throws(() => parseCliArgs(['--token=abc123']), /strictly prohibited/);
  assert.throws(() => parseCliArgs(['--password=Secret123!']), /strictly prohibited/);
  assert.throws(() => parseCliArgs(['--unknown']), /Unsupported argument/);

  // Approved mailbox validation enforces exact test address AND ownership by SMTP_USER
  assert.equal(
    validateApprovedTestMailbox(APPROVED_TEST_EMAIL, 'pizzarush.notifications@gmail.com').valid,
    true
  );
  assert.equal(
    validateApprovedTestMailbox('real.customer@gmail.com', 'pizzarush.notifications@gmail.com')
      .valid,
    false
  );
  assert.equal(
    validateApprovedTestMailbox(APPROVED_TEST_EMAIL, 'other.account@gmail.com').valid,
    false
  );

  // Fragment extraction helper parses both full URLs and raw tokens
  assert.equal(
    extractTokenInput('http://localhost:5173/verify-email#token=abcdef0123456789abcdef'),
    'abcdef0123456789abcdef'
  );
  assert.equal(extractTokenInput('  rawtoken0123456789  '), 'rawtoken0123456789');

  // Guarded email service enforces exact recipient & strict 1+1+1 email budget
  const fakeBase = {
    verifyTransport: async () => ({ verified: true, latencyMs: 1 }),
    buildVerificationLink: (t) => `http://localhost:5173/verify-email#token=${t}`,
    buildPasswordResetLink: (t) => `http://localhost:5173/reset-password#token=${t}`,
    sendVerificationEmail: async () => ({ sent: true, messageId: 'm1' }),
    sendPasswordResetEmail: async () => ({ sent: true, messageId: 'm2' }),
    sendPasswordChangedEmail: async () => ({ sent: true, messageId: 'm3' }),
  };
  const guarded = createGuardedEmailService(fakeBase, {
    allowedRecipient: APPROVED_TEST_EMAIL,
  });

  await assert.rejects(
    () => guarded.sendVerificationEmail({ to: 'unapproved@example.com' }),
    /Recipient restriction violation/
  );
  await guarded.sendVerificationEmail({ to: APPROVED_TEST_EMAIL });
  await assert.rejects(
    () => guarded.sendVerificationEmail({ to: APPROVED_TEST_EMAIL }),
    /Email budget exceeded/
  );
  await guarded.sendPasswordResetEmail({ to: APPROVED_TEST_EMAIL });
  await assert.rejects(
    () => guarded.sendPasswordResetEmail({ to: APPROVED_TEST_EMAIL }),
    /Email budget exceeded/
  );
  await guarded.sendPasswordChangedEmail({ to: APPROVED_TEST_EMAIL });
  await assert.rejects(
    () => guarded.sendPasswordChangedEmail({ to: APPROVED_TEST_EMAIL }),
    /Email budget exceeded/
  );
  assert.deepEqual(guarded.getCounts(), {
    verification: 1,
    passwordReset: 1,
    passwordChanged: 1,
    total: 3,
  });

  // CLI exits non-zero when --execute-live lacks --confirm-mailbox
  const scriptPath = path.resolve(__dirname, '../scripts/liveAuthEmailQa.js');
  let exitedNonZero = false;
  try {
    execFileSync(process.execPath, [scriptPath, '--execute-live'], {
      stdio: 'pipe',
      env: { ...process.env, ...SAFE_TEST_ENV },
    });
  } catch (err) {
    exitedNonZero = err.status !== 0;
    const out = (err.stdout || '').toString();
    assert.match(out, /"status":\s*"FAIL"/);
    assert.match(out, /Explicit mailbox ownership confirmation/);
  }
  assert.equal(exitedNonZero, true);
});

test('STEP 14C — Isolated E2E Stages A-E, secret redaction, scoped cleanup & schema preservation', async () => {
  const rs = await startIsolatedReplicaSet({});
  try {
    const uri = buildLocalRsUri(rs);

    // First provision exact Step 14B schema (3 collections, 14 indexes)
    const provRes = await runProvisionAuthSchema({
      argv: ['--apply'],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });
    assert.equal(provRes.status, 'PASS', provRes.error);

    // 1. Default preflight mode performs ZERO writes and sends ZERO emails
    const preflightTransport = createInMemoryTransport();
    const preflightRes = await runLiveAuthEmailQa({
      argv: [],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireNormalSafeFlags: true,
      requireTlsHandshake: false,
      emailTransport: preflightTransport,
    });
    assert.equal(preflightRes.status, 'PASS', preflightRes.error);
    assert.equal(preflightRes.mode, 'preflight');
    assert.equal(preflightRes.appliedWrites, false);
    assert.equal(preflightRes.emailsSent, 0);
    assert.equal(preflightTransport.sent.length, 0);
    assert.equal(preflightRes.preflight.verifiedCollections, 3);
    assert.equal(preflightRes.preflight.totalVerifiedIndexes, 14);

    // 2. Execute full controlled E2E Stages A through E with in-memory transport + simulated private prompts
    const e2eTransport = createInMemoryTransport();
    const capturedRawTokens = [];

    const promptProvider = {
      async requestVerificationToken() {
        const verifyMail = e2eTransport.sent.find((m) =>
          String(m.subject || '').includes('Verify your PIZZA RUSH account')
        );
        assert.ok(verifyMail, 'Verification email must exist in in-memory transport');
        assert.equal(verifyMail.to, APPROVED_TEST_EMAIL);
        const token = extractTokenInput(verifyMail.text);
        capturedRawTokens.push(token);
        return token;
      },
      async requestPasswordResetToken() {
        const resetMail = e2eTransport.sent.find((m) =>
          String(m.subject || '').includes('Reset your PIZZA RUSH password')
        );
        assert.ok(resetMail, 'Password reset email must exist in in-memory transport');
        assert.equal(resetMail.to, APPROVED_TEST_EMAIL);
        const token = extractTokenInput(resetMail.text);
        capturedRawTokens.push(token);
        return token;
      },
      async confirmPasswordChangedNotification() {
        const notifMail = e2eTransport.sent.find((m) =>
          String(m.subject || '').includes('Your PIZZA RUSH password has been changed')
        );
        assert.ok(notifMail, 'Password changed notification must exist in in-memory transport');
        assert.equal(notifMail.to, APPROVED_TEST_EMAIL);
        return true;
      },
    };

    const liveRes = await runLiveAuthEmailQa({
      argv: ['--execute-live', `--confirm-mailbox=${APPROVED_TEST_EMAIL}`],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireNormalSafeFlags: true,
      requireTlsHandshake: false,
      emailTransport: e2eTransport,
      promptProvider,
    });

    assert.equal(liveRes.status, 'PASS', liveRes.error);
    assert.equal(liveRes.mode, 'execute-live');
    assert.equal(liveRes.appliedWrites, true);
    assert.equal(liveRes.emailsSent, 3);
    assert.deepEqual(liveRes.emailCounts, {
      verification: 1,
      passwordReset: 1,
      passwordChanged: 1,
      total: 3,
    });
    assert.equal(e2eTransport.sent.length, 3);
    assert.equal(liveRes.scenarios.length, 25);
    assert.equal(
      liveRes.scenarios.every((s) => s.status === 'PASS'),
      true
    );

    // Scoped cleanup deleted exact test records and preserved all 3 collections & 14 indexes
    assert.equal(liveRes.cleanup.verified, true);
    assert.equal(liveRes.cleanup.deleted.users, 1);
    assert.ok(liveRes.cleanup.deleted.authtokens >= 2);
    assert.ok(liveRes.cleanup.deleted.authsessions >= 3);
    assert.equal(liveRes.postCleanupSchema.verifiedCollections, 3);
    assert.equal(liveRes.postCleanupSchema.totalVerifiedIndexes, 14);
    assert.equal(liveRes.postCleanupSchema.totalDocuments, 0);

    // Secret redaction check: output JSON must NEVER contain raw tokens, JWTs, scrypt hashes, or SMTP pass
    const serialized = JSON.stringify(liveRes);
    for (const rawTok of capturedRawTokens) {
      assert.equal(serialized.includes(rawTok), false, 'Raw token leaked into output');
    }
    assert.equal(serialized.includes('eyJ'), false, 'JWT leaked into output');
    assert.equal(serialized.includes('$scrypt$'), false, 'Password hash leaked into output');
    assert.equal(serialized.includes(SAFE_TEST_ENV.SMTP_PASS), false, 'SMTP pass leaked');
  } finally {
    await rs.stop();
  }
});

test('STEP 14C — Guardrails, failure-recovery cleanup, and strict ownership-checked deletion', async () => {
  const rs = await startIsolatedReplicaSet({});
  try {
    const uri = buildLocalRsUri(rs);

    // 1. Unprovisioned DB rejected cleanly
    const unprovRes = await runLiveAuthEmailQa({
      argv: ['--preflight'],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireNormalSafeFlags: true,
      requireTlsHandshake: false,
      emailTransport: createInMemoryTransport(),
    });
    assert.equal(unprovRes.status, 'FAIL');
    assert.match(unprovRes.error, /Auth schema not ready/);

    // Provision exact Step 14B schema
    const provRes = await runProvisionAuthSchema({
      argv: ['--apply'],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });
    assert.equal(provRes.status, 'PASS');

    // 2. Wrong database rejected
    const wrongDbUri = `mongodb://127.0.0.1:${rs.port}/wrong_target_db?replicaSet=${rs.replicaSetName}&directConnection=true`;
    const wrongDbRes = await runLiveAuthEmailQa({
      argv: ['--preflight'],
      env: SAFE_TEST_ENV,
      uri: wrongDbUri,
      allowedDatabaseName: rs.dbName,
      requireNormalSafeFlags: true,
      requireTlsHandshake: false,
      emailTransport: createInMemoryTransport(),
    });
    assert.equal(wrongDbRes.status, 'FAIL');
    assert.match(wrongDbRes.error, /Target database guard rejected/);

    // 3. Failure recovery: simulated crash right after Stage A still cleans up tracked user & tokens cleanly
    const crashTransport = createInMemoryTransport();
    const crashRes = await runLiveAuthEmailQa({
      argv: ['--execute-live', `--confirm-mailbox=${APPROVED_TEST_EMAIL}`],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireNormalSafeFlags: true,
      requireTlsHandshake: false,
      emailTransport: crashTransport,
      failAfterStage: 'A',
    });
    assert.equal(crashRes.status, 'FAIL');
    assert.match(crashRes.error, /SIMULATED_FAILURE_AFTER_STAGE_A/);
    assert.equal(crashRes.cleanup.attempted, true);
    assert.equal(crashRes.cleanup.verified, true);
    assert.equal(crashRes.cleanup.deleted.users, 1);
    assert.equal(crashRes.cleanup.deleted.authtokens, 1);
    assert.equal(await rs.connection.db.collection('users').countDocuments(), 0);
    assert.equal(await rs.connection.db.collection('authtokens').countDocuments(), 0);

    // 4. Unexpected pre-existing document blocks execution AND ownership-mismatched cleanup refuses deletion
    const UserModel = rs.connection.model('User', UserBase.schema);
    const AuthTokenModel = rs.connection.model('AuthToken', AuthTokenBase.schema);
    const AuthSessionModel = rs.connection.model('AuthSession', AuthSessionBase.schema);

    const unrelatedUser = await UserModel.create({
      fullName: 'Unrelated Existing Account',
      email: 'unrelated.user@example.com',
      passwordHash: '$scrypt$16384$8$1$aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa$' + 'b'.repeat(128),
      role: 'customer',
      isEmailVerified: true,
      accountStatus: 'active',
    });

    const unexpectedRes = await runLiveAuthEmailQa({
      argv: ['--execute-live', `--confirm-mailbox=${APPROVED_TEST_EMAIL}`],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireNormalSafeFlags: true,
      requireTlsHandshake: false,
      emailTransport: createInMemoryTransport(),
    });
    assert.equal(unexpectedRes.status, 'FAIL');
    assert.equal(unexpectedRes.appliedWrites, false);
    assert.equal(unexpectedRes.emailsSent, 0);
    assert.match(unexpectedRes.error, /Unexpected existing documents detected/);

    // Ownership verification refuses to delete unrelated user even if its ID were passed
    const refusedCleanup = await cleanupScopedTestRecords({
      UserModel,
      AuthTokenModel,
      AuthSessionModel,
      trackedUserId: unrelatedUser._id,
      expectedEmail: APPROVED_TEST_EMAIL,
    });
    assert.equal(refusedCleanup.aborted, true);
    assert.equal(refusedCleanup.verified, false);
    assert.equal(refusedCleanup.deleted.users, 0);
    assert.equal(await UserModel.countDocuments({ _id: unrelatedUser._id }), 1);
  } finally {
    await rs.stop();
  }
});

test('STEP 14C Regression — Gmail redirect links, wrapped URLs, Windows CMD hidden paste, and stale token detection', async () => {
  const syntheticToken = '0123456789abcdef'.repeat(4);
  assert.equal(isValidRawHexToken(syntheticToken), true);
  assert.equal(isValidRawHexToken('too-short'), false);

  // 1. Direct verification URL, Gmail redirect URL (single & double encoded), wrapped CRLF URL, angle-bracketed URL, and bracketed paste
  assert.equal(
    extractTokenInput(`http://localhost:5173/verify-email#token=${syntheticToken}`),
    syntheticToken
  );
  assert.equal(
    extractTokenInput(
      `https://www.google.com/url?q=http://localhost:5173/verify-email%23token%3D${syntheticToken}&source=gmail&ust=1766678900&usg=AOvVaw123`
    ),
    syntheticToken
  );
  assert.equal(
    extractTokenInput(
      `https://www.google.com/url?q=http%3A%2F%2Flocalhost%3A5173%2Fverify-email%2523token%253D${syntheticToken}&source=gmail`
    ),
    syntheticToken
  );
  assert.equal(
    extractTokenInput(
      `http://localhost:5173/verify-email#token=${syntheticToken.slice(0, 32)}\r\n${syntheticToken.slice(32)}`
    ),
    syntheticToken
  );
  assert.equal(
    extractTokenInput(`<http://localhost:5173/verify-email#token=${syntheticToken}>`),
    syntheticToken
  );
  assert.equal(
    extractTokenInput(`"${syntheticToken.slice(0, 20)}\r\n${syntheticToken.slice(20)}"`),
    syntheticToken
  );
  assert.equal(
    extractTokenInput(`\x1b[200~http://localhost:5173/verify-email#token=${syntheticToken}\x1b[201~`),
    syntheticToken
  );
  assert.equal(
    stripTerminalEscapeSequences('\x1b[200~abc\x1b[201~'),
    'abc'
  );

  // 2. Simulated Windows CMD/Terminal raw TTY paste: leading stray LF, bracketed paste, multi-line CRLF burst
  const fakeStdin = new EventEmitter();
  fakeStdin.isTTY = true;
  fakeStdin.isRaw = false;
  fakeStdin.setRawMode = (mode) => {
    fakeStdin.isRaw = mode;
  };
  fakeStdin.resume = () => {};
  fakeStdin.pause = () => {};
  const fakeOutput = { chunks: [], write(s) { this.chunks.push(s); } };

  const hiddenPromise = promptHiddenLine('Paste: ', {
    inputStream: fakeStdin,
    outputStream: fakeOutput,
    pasteDebounceMs: 25,
  });

  // Simulate stray LF from prior prompt, then bracketed multi-line paste burst across 2 chunks + Enter
  fakeStdin.emit('data', Buffer.from('\n', 'utf8'));
  fakeStdin.emit(
    'data',
    Buffer.from(`\x1b[200~http://localhost:5173/verify-email#token=${syntheticToken.slice(0, 32)}\r\n`, 'utf8')
  );
  setTimeout(() => {
    fakeStdin.emit('data', Buffer.from(`${syntheticToken.slice(32)}\x1b[201~\r\n`, 'utf8'));
  }, 5);

  const pastedRaw = await hiddenPromise;
  assert.equal(extractTokenInput(pastedRaw), syntheticToken);
  assert.equal(fakeOutput.chunks.join('').includes(syntheticToken), false, 'Hidden prompt must never echo token');

  // 3. Isolated local MongoDB E2E: Gmail redirect verification link + wrapped bracketed-paste reset link pass B-04 (HTTP 401) through E-07
  const rs = await startIsolatedReplicaSet({});
  try {
    const uri = buildLocalRsUri(rs);
    const provRes = await runProvisionAuthSchema({
      argv: ['--apply'],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireSafeFlags: true,
      requireTlsHandshake: false,
    });
    assert.equal(provRes.status, 'PASS');

    // 3a. Stale/unmatched 64-char hex token fails cleanly at Stage B-03 (NOT misleading HTTP 400 at Stage B-04)
    const staleTransport = createInMemoryTransport();
    const staleRes = await runLiveAuthEmailQa({
      argv: ['--execute-live', `--confirm-mailbox=${APPROVED_TEST_EMAIL}`],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireNormalSafeFlags: true,
      requireTlsHandshake: false,
      emailTransport: staleTransport,
      promptProvider: {
        async requestVerificationToken() {
          return 'f'.repeat(64); // Valid 64-char hex format, but stale/unmatched token
        },
      },
    });
    assert.equal(staleRes.status, 'FAIL');
    assert.match(staleRes.error, /Stage B3 failed.*does not match the active token/);
    assert.equal(staleRes.cleanup.verified, true);
    assert.equal(await rs.connection.db.collection('users').countDocuments(), 0);

    // 3b. Real-world Gmail redirect URL + wrapped bracketed-paste reset URL succeed end-to-end (B-04 gets HTTP 401!)
    const gmailTransport = createInMemoryTransport();
    const gmailRes = await runLiveAuthEmailQa({
      argv: ['--execute-live', `--confirm-mailbox=${APPROVED_TEST_EMAIL}`],
      env: SAFE_TEST_ENV,
      uri,
      allowedDatabaseName: rs.dbName,
      requireNormalSafeFlags: true,
      requireTlsHandshake: false,
      emailTransport: gmailTransport,
      promptProvider: {
        async requestVerificationToken() {
          const verifyMail = gmailTransport.sent.find((m) =>
            String(m.subject || '').includes('Verify your PIZZA RUSH account')
          );
          const rawTok = verifyMail.text.match(/#token=([a-f0-9]{64})/i)[1];
          return `https://www.google.com/url?q=http://localhost:5173/verify-email%23token%3D${rawTok}&source=gmail&ust=1766678900&usg=AOvVaw999`;
        },
        async requestPasswordResetToken() {
          const resetMail = gmailTransport.sent.find((m) =>
            String(m.subject || '').includes('Reset your PIZZA RUSH password')
          );
          const rawTok = resetMail.text.match(/#token=([a-f0-9]{64})/i)[1];
          return `\x1b[200~http://localhost:5173/reset-password#token=${rawTok.slice(0, 32)}\r\n${rawTok.slice(32)}\x1b[201~`;
        },
        async confirmPasswordChangedNotification() {
          return true;
        },
      },
    });
    assert.equal(gmailRes.status, 'PASS', gmailRes.error);
    assert.equal(gmailRes.scenarios.find((s) => s.id === 'B-04').status, 'PASS');
    assert.equal(gmailRes.scenarios.length, 25);
    assert.equal(gmailRes.cleanup.verified, true);
    assert.equal(gmailRes.postCleanupSchema.totalDocuments, 0);
  } finally {
    await rs.stop();
  }
});
