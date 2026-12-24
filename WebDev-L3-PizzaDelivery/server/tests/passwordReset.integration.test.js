const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const UserBase = require('../models/User');
const AuthTokenBase = require('../models/AuthToken');
const AuthSessionBase = require('../models/AuthSession');
const { createApp } = require('../app');
const { loadAuthConfig } = require('../config/auth');
const { loadEmailConfig } = require('../config/email');
const { createBoundedEmailDispatcher } = require('../utils/emailDispatcher');
const { hashPassword } = require('../utils/password');
const { generateRawToken, hashToken } = require('../utils/token');
const { PASSWORD_RESET_SUBJECT } = require('../templates/resetPassword.template');
const { PASSWORD_CHANGED_SUBJECT } = require('../templates/passwordChanged.template');
const { startIsolatedReplicaSet } = require('./helpers/isolatedReplicaSet');

const TEST_JWT_SECRET = crypto.randomBytes(48).toString('hex');
const TEST_AUTH_CONFIG = loadAuthConfig({
  AUTH_ENABLED: 'true',
  JWT_ACCESS_SECRET: TEST_JWT_SECRET,
  JWT_ACCESS_EXPIRES_IN: '15m',
  JWT_ISSUER: 'pizza-rush',
  JWT_AUDIENCE: 'pizza-rush-api',
});

const TEST_EMAIL_CONFIG = loadEmailConfig({
  EMAIL_ENABLED: 'false',
  EMAIL_TRANSPORT: 'smtp',
  EMAIL_FROM: 'PIZZA RUSH <no-reply@pizzarush.test>',
  FRONTEND_URL: 'http://localhost:5173',
  PASSWORD_RESET_EXPIRES_MINUTES: '15',
  PASSWORD_RESET_COOLDOWN_SECONDS: '60',
});

function createInMemoryMailTransport(options = {}) {
  const sent = [];
  let shouldFail = Boolean(options.shouldFail);
  return {
    sent,
    setShouldFail(flag) {
      shouldFail = Boolean(flag);
    },
    async sendMail(mailOptions) {
      if (shouldFail) {
        throw new Error('Simulated SMTP delivery failure during password reset test');
      }
      sent.push(mailOptions);
      return { messageId: `reset-mem-${sent.length}@pizzarush.test` };
    },
  };
}

function extractResetToken(mail) {
  const match = mail.text.match(/http:\/\/localhost:5173\/reset-password#token=([a-f0-9]+)/i);
  assert.ok(match && match[1], 'Reset email must include trusted FRONTEND_URL fragment token');
  return decodeURIComponent(match[1]);
}

async function startEphemeralServer(app) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function stopEphemeralServer(server) {
  if (!server) return;
  await new Promise((resolve) => server.close(resolve));
}

async function requestJson(url, options = {}) {
  const headers = {
    Origin: 'http://localhost:5173',
    'X-CSRF-Protection': '1',
    ...(options.headers || {}),
  };
  let body = options.body;
  if (body !== undefined && typeof body !== 'string') {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    body = JSON.stringify(body);
  }

  const res = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, text };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let envHandle = null;
let mainTransport = null;
let mainDispatcher = null;
let mainServer = null;
let mainUrl = '';

test.before(async () => {
  envHandle = await startIsolatedReplicaSet({
    User: UserBase.schema,
    AuthToken: AuthTokenBase.schema,
    AuthSession: AuthSessionBase.schema,
  });

  mainTransport = createInMemoryMailTransport();
  mainDispatcher = createBoundedEmailDispatcher();

  const app = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailConfig: TEST_EMAIL_CONFIG,
    emailTransport: mainTransport,
    emailDispatcher: mainDispatcher,
    rateLimitConfig: {
      registerMax: 100,
      loginMax: 100,
      verifyMax: 100,
      resendMax: 100,
      forgotPasswordMax: 100,
      resetPasswordMax: 100,
    },
  });

  const started = await startEphemeralServer(app);
  mainServer = started.server;
  mainUrl = started.url;
});

test.after(async () => {
  if (mainDispatcher) {
    await mainDispatcher.drain();
  }
  await stopEphemeralServer(mainServer);
  if (envHandle) {
    await envHandle.stop();
  }
});

test('Disabled authentication safeguard: forgot-password and reset-password fail closed with 503 when AUTH_ENABLED=false', async () => {
  assert.equal(mongoose.connection.readyState, 0);

  const disabledApp = createApp({
    models: envHandle.models,
    authConfig: loadAuthConfig({ AUTH_ENABLED: 'false' }),
    emailConfig: TEST_EMAIL_CONFIG,
    emailTransport: createInMemoryMailTransport(),
  });
  const srv = await startEphemeralServer(disabledApp);
  try {
    const forgot = await requestJson(`${srv.url}/api/auth/forgot-password`, {
      method: 'POST',
      body: { email: 'user@example.test' },
    });
    const reset = await requestJson(`${srv.url}/api/auth/reset-password`, {
      method: 'POST',
      body: { token: generateRawToken(), newPassword: 'NewStrongPassword!1' },
    });
    assert.equal(forgot.status, 503);
    assert.equal(forgot.json.code, 'AUTH_DISABLED');
    assert.equal(reset.status, 503);
    assert.equal(reset.json.code, 'AUTH_DISABLED');
  } finally {
    await stopEphemeralServer(srv.server);
  }
});

test('End-to-end forgot-password, reset-password, JWT session invalidation, legacy JWT rejection, and security notification', async () => {
  const { User, AuthToken } = envHandle.models;
  const email = 'meera.kapoor@example.test';
  const oldPassword = 'OldPassword!2026';
  const newPassword = 'NewPassword!2026';

  const user = await User.create({
    fullName: 'Meera <b>Kapoor</b>',
    email,
    passwordHash: await hashPassword(oldPassword),
    role: 'admin',
    isEmailVerified: true,
    emailVerifiedAt: new Date(),
    accountStatus: 'active',
  });
  assert.equal(user.credentialVersion, 0);

  // 1. Login before reset -> obtain valid JWT bound to credentialVersion 0
  const preLogin = await requestJson(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    body: { email, password: oldPassword },
  });
  assert.equal(preLogin.status, 200);
  const oldJwt = preLogin.json.data.accessToken;
  const decodedPre = jwt.decode(oldJwt);
  assert.equal(decodedPre.cv, 0);

  const meBefore = await requestJson(`${mainUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${oldJwt}` },
  });
  assert.equal(meBefore.status, 200);

  // Legacy JWT missing required cv claim must be rejected
  const legacyJwt = jwt.sign({ type: 'access' }, TEST_JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '15m',
    issuer: 'pizza-rush',
    audience: 'pizza-rush-api',
    subject: String(user._id),
  });
  const legacyRes = await requestJson(`${mainUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${legacyJwt}` },
  });
  assert.equal(legacyRes.status, 401);
  assert.equal(legacyRes.json.code, 'TOKEN_INVALID');

  // 2. Request password reset (spoofing Host header to verify trusted FRONTEND_URL is used)
  const sentBefore = mainTransport.sent.length;
  const forgotRes = await requestJson(`${mainUrl}/api/auth/forgot-password`, {
    method: 'POST',
    headers: { Host: 'attacker-host.example.com' },
    body: { email: '  MEERA.KAPOOR@EXAMPLE.TEST  ' },
  });
  assert.equal(forgotRes.status, 202);
  assert.equal(forgotRes.json.success, true);

  await mainDispatcher.drain();
  assert.equal(mainTransport.sent.length, sentBefore + 1);

  const resetMail = mainTransport.sent[mainTransport.sent.length - 1];
  const rawToken = extractResetToken(resetMail);

  // Raw token never exposed in API response or stored DB record
  assert.equal(forgotRes.text.includes(rawToken), false);
  assert.equal(resetMail.subject, PASSWORD_RESET_SUBJECT);
  assert.ok(resetMail.html.includes('PIZZA RUSH'));
  assert.ok(resetMail.html.includes('Hot. Fast. Delivered.'));
  assert.ok(resetMail.html.includes('15 minutes'));
  assert.ok(resetMail.html.includes('&lt;b&gt;Kapoor&lt;/b&gt;'));
  assert.equal(resetMail.html.includes('<b>Kapoor</b>'), false);
  assert.equal(resetMail.html.includes('attacker-host.example.com'), false);
  assert.equal(resetMail.html.includes(oldPassword), false);

  const tokenDoc = await AuthToken.findOne({ user: user._id, purpose: 'password_reset' }).select('+tokenHash');
  assert.ok(tokenDoc);
  assert.equal(tokenDoc.tokenHash, hashToken(rawToken));
  assert.notEqual(tokenDoc.tokenHash, rawToken);
  assert.equal(tokenDoc.usedAt, null);

  // 3. Reject weak newPassword before consuming token
  const weakReset = await requestJson(`${mainUrl}/api/auth/reset-password`, {
    method: 'POST',
    body: { token: rawToken, newPassword: 'weak' },
  });
  assert.equal(weakReset.status, 400);
  assert.equal(weakReset.json.code, 'VALIDATION_ERROR');
  assert.equal((await AuthToken.findById(tokenDoc._id)).usedAt, null);

  // 4. Reset password with valid token + strong newPassword -> HTTP 200, NO JWT issued
  const resetRes = await requestJson(`${mainUrl}/api/auth/reset-password`, {
    method: 'POST',
    body: { token: rawToken, newPassword },
  });
  assert.equal(resetRes.status, 200);
  assert.equal(resetRes.json.success, true);
  assert.equal(resetRes.text.includes('accessToken'), false);

  await mainDispatcher.drain();

  // Verify security notification sent AFTER successful reset with zero passwords/tokens
  assert.equal(mainTransport.sent.length, sentBefore + 2);
  const notifMail = mainTransport.sent[mainTransport.sent.length - 1];
  assert.equal(notifMail.to, email);
  assert.equal(notifMail.subject, PASSWORD_CHANGED_SUBJECT);
  assert.ok(notifMail.html.includes('PIZZA RUSH'));
  assert.equal(notifMail.html.includes(newPassword), false);
  assert.equal(notifMail.html.includes(oldPassword), false);
  assert.equal(notifMail.html.includes(rawToken), false);

  // Verify DB state: credentialVersion incremented, role & verification preserved, token consumed
  const updatedUser = await User.findById(user._id);
  assert.equal(updatedUser.credentialVersion, 1);
  assert.equal(updatedUser.role, 'admin');
  assert.equal(updatedUser.isEmailVerified, true);
  assert.ok(updatedUser.passwordChangedAt instanceof Date);
  assert.ok((await AuthToken.findById(tokenDoc._id)).usedAt instanceof Date);

  // 5. Previous JWT (cv: 0) is immediately rejected on protected route
  const meAfterOldJwt = await requestJson(`${mainUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${oldJwt}` },
  });
  assert.equal(meAfterOldJwt.status, 401);
  assert.equal(meAfterOldJwt.json.code, 'TOKEN_REVOKED');

  // 6. Token replay rejected
  const replayRes = await requestJson(`${mainUrl}/api/auth/reset-password`, {
    method: 'POST',
    body: { token: rawToken, newPassword: 'AnotherStrong!2026' },
  });
  assert.equal(replayRes.status, 400);
  assert.equal(replayRes.json.code, 'INVALID_RESET_TOKEN');

  // 7. Old password rejected; new password succeeds with cv: 1
  const oldPassLogin = await requestJson(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    body: { email, password: oldPassword },
  });
  assert.equal(oldPassLogin.status, 401);

  const newPassLogin = await requestJson(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    body: { email, password: newPassword },
  });
  assert.equal(newPassLogin.status, 200);
  const newJwt = newPassLogin.json.data.accessToken;
  assert.equal(jwt.decode(newJwt).cv, 1);

  const meAfterNewJwt = await requestJson(`${mainUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${newJwt}` },
  });
  assert.equal(meAfterNewJwt.status, 200);
  assert.equal(meAfterNewJwt.json.data.user.role, 'admin');
});

test('Anti-enumeration, inactive/unverified exclusions, token edge cases, and NoSQL injection prevention', async () => {
  const { User, AuthToken } = envHandle.models;
  const passHash = await hashPassword('GuardCheck!2026');

  const unverified = await User.create({
    fullName: 'Unverified Reset',
    email: 'unverified.reset@example.test',
    passwordHash: passHash,
    isEmailVerified: false,
    accountStatus: 'active',
  });
  const suspended = await User.create({
    fullName: 'Suspended Reset',
    email: 'suspended.reset@example.test',
    passwordHash: passHash,
    isEmailVerified: true,
    accountStatus: 'suspended',
  });
  const deactivated = await User.create({
    fullName: 'Deactivated Reset',
    email: 'deactivated.reset@example.test',
    passwordHash: passHash,
    isEmailVerified: true,
    accountStatus: 'deactivated',
  });

  const sentBefore = mainTransport.sent.length;
  const responses = await Promise.all([
    requestJson(`${mainUrl}/api/auth/forgot-password`, {
      method: 'POST',
      body: { email: 'nonexistent.user@example.test' },
    }),
    requestJson(`${mainUrl}/api/auth/forgot-password`, {
      method: 'POST',
      body: { email: unverified.email },
    }),
    requestJson(`${mainUrl}/api/auth/forgot-password`, {
      method: 'POST',
      body: { email: suspended.email },
    }),
    requestJson(`${mainUrl}/api/auth/forgot-password`, {
      method: 'POST',
      body: { email: deactivated.email },
    }),
  ]);
  await mainDispatcher.drain();

  for (const r of responses) {
    assert.equal(r.status, 202);
    assert.equal(r.json.message, responses[0].json.message);
  }
  assert.equal(mainTransport.sent.length, sentBefore, 'No emails may be sent for unknown/unverified/inactive accounts');

  // Expired reset token, invalid token, and wrong-purpose token rejected
  const activeUser = await User.findOne({ email: 'meera.kapoor@example.test' });
  const expiredRaw = generateRawToken();
  await AuthToken.create({
    user: activeUser._id,
    tokenHash: hashToken(expiredRaw),
    purpose: 'password_reset',
    expiresAt: new Date(Date.now() - 500),
  });
  const wrongPurposeRaw = generateRawToken();
  await AuthToken.create({
    user: activeUser._id,
    tokenHash: hashToken(wrongPurposeRaw),
    purpose: 'email_verification',
    expiresAt: new Date(Date.now() + 900_000),
  });

  for (const badToken of [expiredRaw, generateRawToken(), wrongPurposeRaw]) {
    const res = await requestJson(`${mainUrl}/api/auth/reset-password`, {
      method: 'POST',
      body: { token: badToken, newPassword: 'ValidResetPass!1' },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.code, 'INVALID_RESET_TOKEN');
  }

  // NoSQL injection payloads rejected
  const nosqlForgot = await requestJson(`${mainUrl}/api/auth/forgot-password`, {
    method: 'POST',
    body: { email: { $ne: '' } },
  });
  const nosqlReset = await requestJson(`${mainUrl}/api/auth/reset-password`, {
    method: 'POST',
    body: { token: { $gt: '' }, newPassword: 'ValidResetPass!1' },
  });
  assert.equal(nosqlForgot.status, 400);
  assert.equal(nosqlForgot.json.code, 'UNSAFE_PAYLOAD');
  assert.equal(nosqlReset.status, 400);
  assert.equal(nosqlReset.json.code, 'UNSAFE_PAYLOAD');
});

test('Cooldown, token replacement, concurrent requests/consumption, and per-IP/per-account rate limits', async () => {
  const { User, AuthToken } = envHandle.models;

  const shortTransport = createInMemoryMailTransport();
  const shortDispatcher = createBoundedEmailDispatcher();
  const shortEmailCfg = loadEmailConfig({
    EMAIL_ENABLED: 'false',
    FRONTEND_URL: 'http://localhost:5173',
    PASSWORD_RESET_EXPIRES_MINUTES: '15',
    PASSWORD_RESET_COOLDOWN_SECONDS: '2',
  });
  const shortApp = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailConfig: shortEmailCfg,
    emailTransport: shortTransport,
    emailDispatcher: shortDispatcher,
    passwordResetMaxPerHour: 2,
    rateLimitConfig: { forgotPasswordMax: 50, resetPasswordMax: 50 },
  });
  const shortSrv = await startEphemeralServer(shortApp);

  try {
    const email = 'concurrent.reset@example.test';
    const user = await User.create({
      fullName: 'Concurrent Reset User',
      email,
      passwordHash: await hashPassword('InitialPass!2026'),
      role: 'customer',
      isEmailVerified: true,
      accountStatus: 'active',
    });

    // 1. 3 concurrent forgot-password requests -> strictly 1 email sent and 1 active token created
    const concurrentForgot = await Promise.all([
      requestJson(`${shortSrv.url}/api/auth/forgot-password`, { method: 'POST', body: { email } }),
      requestJson(`${shortSrv.url}/api/auth/forgot-password`, { method: 'POST', body: { email } }),
      requestJson(`${shortSrv.url}/api/auth/forgot-password`, { method: 'POST', body: { email } }),
    ]);
    await shortDispatcher.drain();
    for (const r of concurrentForgot) assert.equal(r.status, 202);
    assert.equal(shortTransport.sent.length, 1);
    const firstToken = extractResetToken(shortTransport.sent[0]);

    // Immediate request during 2s cooldown suppressed (account stays active, never locked)
    const duringCooldown = await requestJson(`${shortSrv.url}/api/auth/forgot-password`, {
      method: 'POST',
      body: { email },
    });
    await shortDispatcher.drain();
    assert.equal(duringCooldown.status, 202);
    assert.equal(shortTransport.sent.length, 1);
    assert.equal((await User.findById(user._id)).accountStatus, 'active');

    // 2. After cooldown expires, replacement token issued and first token invalidated
    await sleep(2200);
    const secondForgot = await requestJson(`${shortSrv.url}/api/auth/forgot-password`, {
      method: 'POST',
      body: { email },
    });
    await shortDispatcher.drain();
    assert.equal(secondForgot.status, 202);
    assert.equal(shortTransport.sent.length, 2);
    const secondToken = extractResetToken(shortTransport.sent[1]);

    // Per-account hourly cap (max 2) suppresses 3rd issuance even after cooldown without locking account
    await sleep(2200);
    const cappedForgot = await requestJson(`${shortSrv.url}/api/auth/forgot-password`, {
      method: 'POST',
      body: { email },
    });
    await shortDispatcher.drain();
    assert.equal(cappedForgot.status, 202);
    assert.equal(shortTransport.sent.length, 2);
    assert.equal((await User.findById(user._id)).accountStatus, 'active');

    // Verify old token invalidated
    const oldTokenAttempt = await requestJson(`${shortSrv.url}/api/auth/reset-password`, {
      method: 'POST',
      body: { token: firstToken, newPassword: 'ReplacedPass!2026' },
    });
    assert.equal(oldTokenAttempt.status, 400);
    assert.equal(oldTokenAttempt.json.code, 'INVALID_RESET_TOKEN');

    // 3. 2 concurrent reset-password attempts with secondToken -> strictly 1 succeeds, 1 fails
    const concurrentConsume = await Promise.all([
      requestJson(`${shortSrv.url}/api/auth/reset-password`, {
        method: 'POST',
        body: { token: secondToken, newPassword: 'FinalConcurrent!1' },
      }),
      requestJson(`${shortSrv.url}/api/auth/reset-password`, {
        method: 'POST',
        body: { token: secondToken, newPassword: 'FinalConcurrent!2' },
      }),
    ]);
    await shortDispatcher.drain();
    const statuses = concurrentConsume.map((r) => r.status).sort();
    assert.equal(statuses[0], 200);
    assert.ok(statuses[1] === 400 || statuses[1] === 409);

    const finalUser = await User.findById(user._id);
    assert.equal(finalUser.credentialVersion, 1);
    const remainingUnused = await AuthToken.countDocuments({
      user: user._id,
      purpose: 'password_reset',
      usedAt: null,
    });
    assert.equal(remainingUnused, 0);
  } finally {
    await shortDispatcher.drain();
    await stopEphemeralServer(shortSrv.server);
  }

  // 4. Per-IP rate limiting on /forgot-password and /reset-password
  const rlDispatcher = createBoundedEmailDispatcher();
  const rlApp = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailConfig: TEST_EMAIL_CONFIG,
    emailTransport: createInMemoryMailTransport(),
    emailDispatcher: rlDispatcher,
    rateLimitConfig: {
      forgotPasswordWindowMs: 60_000,
      forgotPasswordMax: 2,
      resetPasswordWindowMs: 60_000,
      resetPasswordMax: 2,
    },
  });
  const rlSrv = await startEphemeralServer(rlApp);
  try {
    for (let i = 0; i < 2; i += 1) {
      assert.equal(
        (await requestJson(`${rlSrv.url}/api/auth/forgot-password`, { method: 'POST', body: { email: 'x@example.test' } })).status,
        202
      );
    }
    const forgotBlocked = await requestJson(`${rlSrv.url}/api/auth/forgot-password`, {
      method: 'POST',
      body: { email: 'x@example.test' },
    });
    assert.equal(forgotBlocked.status, 429);
    assert.equal(forgotBlocked.json.code, 'RATE_LIMITED');

    for (let i = 0; i < 2; i += 1) {
      assert.equal(
        (await requestJson(`${rlSrv.url}/api/auth/reset-password`, {
          method: 'POST',
          body: { token: generateRawToken(), newPassword: 'RateLimitPass!1' },
        })).status,
        400
      );
    }
    const resetBlocked = await requestJson(`${rlSrv.url}/api/auth/reset-password`, {
      method: 'POST',
      body: { token: generateRawToken(), newPassword: 'RateLimitPass!1' },
    });
    assert.equal(resetBlocked.status, 429);
    assert.equal(resetBlocked.json.code, 'RATE_LIMITED');
  } finally {
    await rlDispatcher.drain();
    await stopEphemeralServer(rlSrv.server);
  }
});

test('Transaction rollback, email failure resilience, and concurrent login vs. password-reset race protection', async () => {
  const { User, AuthToken } = envHandle.models;

  // 1. Transaction rollback preserves passwordHash, credentialVersion, unconsumed token, and sends 0 notifications
  const rbTransport = createInMemoryMailTransport();
  const rbDispatcher = createBoundedEmailDispatcher();
  const rbApp = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailConfig: TEST_EMAIL_CONFIG,
    emailTransport: rbTransport,
    emailDispatcher: rbDispatcher,
    testHooks: {
      async beforePasswordResetCommit() {
        throw new Error('DELIBERATE_PASSWORD_RESET_ROLLBACK');
      },
    },
  });
  const rbSrv = await startEphemeralServer(rbApp);
  try {
    const origHash = await hashPassword('RollbackOrig!2026');
    const rbUser = await User.create({
      fullName: 'Rollback Reset User',
      email: 'rollback.reset@example.test',
      passwordHash: origHash,
      isEmailVerified: true,
      accountStatus: 'active',
    });
    const rbRaw = generateRawToken();
    const rbToken = await AuthToken.create({
      user: rbUser._id,
      tokenHash: hashToken(rbRaw),
      purpose: 'password_reset',
      expiresAt: new Date(Date.now() + 900_000),
    });

    const res = await requestJson(`${rbSrv.url}/api/auth/reset-password`, {
      method: 'POST',
      body: { token: rbRaw, newPassword: 'ShouldRollback!2026' },
    });
    await rbDispatcher.drain();
    assert.equal(res.status, 500);

    const afterUser = await User.findById(rbUser._id).select('+passwordHash');
    assert.equal(afterUser.passwordHash, origHash);
    assert.equal(afterUser.credentialVersion, 0);
    assert.equal((await AuthToken.findById(rbToken._id)).usedAt, null);
    assert.equal(rbTransport.sent.length, 0);
  } finally {
    await rbDispatcher.drain();
    await stopEphemeralServer(rbSrv.server);
  }

  // 2. Email transport failure on forgot-password AND password-changed notification never rolls back reset
  const failTransport = createInMemoryMailTransport({ shouldFail: true });
  const failDispatcher = createBoundedEmailDispatcher();
  const failApp = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailConfig: TEST_EMAIL_CONFIG,
    emailTransport: failTransport,
    emailDispatcher: failDispatcher,
  });
  const failSrv = await startEphemeralServer(failApp);
  try {
    const email = 'mailfail.reset@example.test';
    const u = await User.create({
      fullName: 'Mail Fail User',
      email,
      passwordHash: await hashPassword('MailFailOld!2026'),
      isEmailVerified: true,
      accountStatus: 'active',
    });
    const forgotFail = await requestJson(`${failSrv.url}/api/auth/forgot-password`, {
      method: 'POST',
      body: { email },
    });
    await failDispatcher.drain();
    assert.equal(forgotFail.status, 202);
    assert.equal((await User.findById(u._id)).accountStatus, 'active');

    // Direct token for testing password-changed notification failure without rolling back reset
    const directRaw = generateRawToken();
    await AuthToken.create({
      user: u._id,
      tokenHash: hashToken(directRaw),
      purpose: 'password_reset',
      expiresAt: new Date(Date.now() + 900_000),
    });
    const resetRes = await requestJson(`${failSrv.url}/api/auth/reset-password`, {
      method: 'POST',
      body: { token: directRaw, newPassword: 'MailFailNew!2026' },
    });
    await failDispatcher.drain();
    assert.equal(resetRes.status, 200);
    assert.equal((await User.findById(u._id)).credentialVersion, 1);

    // Confirm new password works despite notification failure
    const loginNew = await requestJson(`${failSrv.url}/api/auth/login`, {
      method: 'POST',
      body: { email, password: 'MailFailNew!2026' },
    });
    assert.equal(loginNew.status, 200);
  } finally {
    await failDispatcher.drain();
    await stopEphemeralServer(failSrv.server);
  }

  // 3. Concurrent login vs. password-reset race protection
  const raceDispatcher = createBoundedEmailDispatcher();
  let raceTokenRaw = null;
  let raceSrvUrl = '';
  const raceApp = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailConfig: TEST_EMAIL_CONFIG,
    emailTransport: createInMemoryMailTransport(),
    emailDispatcher: raceDispatcher,
    testHooks: {
      async afterLoginPasswordVerified() {
        // Simulate password reset completing while login was verifying old password
        if (raceTokenRaw) {
          const r = await requestJson(`${raceSrvUrl}/api/auth/reset-password`, {
            method: 'POST',
            body: { token: raceTokenRaw, newPassword: 'RaceWinnerNew!2026' },
          });
          assert.equal(r.status, 200);
          raceTokenRaw = null;
        }
      },
    },
  });
  const raceSrv = await startEphemeralServer(raceApp);
  raceSrvUrl = raceSrv.url;
  try {
    const raceEmail = 'race.login@example.test';
    const raceUser = await User.create({
      fullName: 'Race Test User',
      email: raceEmail,
      passwordHash: await hashPassword('RaceOldPass!2026'),
      isEmailVerified: true,
      accountStatus: 'active',
    });
    raceTokenRaw = generateRawToken();
    await AuthToken.create({
      user: raceUser._id,
      tokenHash: hashToken(raceTokenRaw),
      purpose: 'password_reset',
      expiresAt: new Date(Date.now() + 900_000),
    });

    // Login with old password must fail (401) because reset incremented credentialVersion mid-flight
    const staleLogin = await requestJson(`${raceSrv.url}/api/auth/login`, {
      method: 'POST',
      body: { email: raceEmail, password: 'RaceOldPass!2026' },
    });
    await raceDispatcher.drain();
    assert.equal(staleLogin.status, 401);
    assert.equal(staleLogin.text.includes('accessToken'), false);
    assert.equal((await User.findById(raceUser._id)).credentialVersion, 1);
  } finally {
    await raceDispatcher.drain();
    await stopEphemeralServer(raceSrv.server);
  }
});
