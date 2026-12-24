const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const mongoose = require('mongoose');

mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const UserBase = require('../models/User');
const AuthTokenBase = require('../models/AuthToken');
const AuthSessionBase = require('../models/AuthSession');
const { createApp } = require('../app');
const { loadAuthConfig } = require('../config/auth');
const { loadEmailConfig } = require('../config/email');
const { createEmailService } = require('../services/emailService');
const { hashPassword } = require('../utils/password');
const { generateRawToken, hashToken } = require('../utils/token');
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
  EMAIL_VERIFICATION_EXPIRES_MINUTES: '60',
  EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS: '60',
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
        throw new Error('Simulated SMTP transport outage');
      }
      sent.push(mailOptions);
      return { messageId: `mem-${sent.length}@pizzarush.test` };
    },
  };
}

function extractTokenFromEmail(mail) {
  const match = mail.text.match(/http:\/\/localhost:5173\/verify-email#token=([a-f0-9]+)/i);
  assert.ok(match && match[1], 'Verification email must contain trusted frontend URL fragment token');
  return decodeURIComponent(match[1]);
}

async function startEphemeralServer(app) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}`,
      });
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
let mainServer = null;
let mainUrl = '';

test.before(async () => {
  envHandle = await startIsolatedReplicaSet({
    User: UserBase.schema,
    AuthToken: AuthTokenBase.schema,
    AuthSession: AuthSessionBase.schema,
  });

  mainTransport = createInMemoryMailTransport();
  const app = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailConfig: TEST_EMAIL_CONFIG,
    emailTransport: mainTransport,
    rateLimitConfig: {
      registerMax: 100,
      loginMax: 100,
      verifyMax: 100,
      resendMax: 100,
    },
  });

  const started = await startEphemeralServer(app);
  mainServer = started.server;
  mainUrl = started.url;
});

test.after(async () => {
  await stopEphemeralServer(mainServer);
  if (envHandle) {
    await envHandle.stop();
  }
});

test('Email service production safety: never fakes SMTP success when disabled or misconfigured', async () => {
  assert.equal(mongoose.connection.readyState, 0);

  const disabledEmailCfg = loadEmailConfig({ EMAIL_ENABLED: 'false' });
  const disabledService = createEmailService({ emailConfig: disabledEmailCfg });
  await assert.rejects(
    () =>
      disabledService.sendVerificationEmail({
        to: 'nobody@example.test',
        fullName: 'Test',
        rawToken: generateRawToken(),
      }),
    (err) => err && err.statusCode === 503 && err.code === 'EMAIL_DISABLED'
  );

  const badSmtpCfg = loadEmailConfig({
    EMAIL_ENABLED: 'true',
    EMAIL_TRANSPORT: 'smtp',
    SMTP_HOST: '<smtp-provider-host>',
    SMTP_USER: '<smtp-username>',
    SMTP_PASS: '<smtp-password>',
  });
  assert.equal(badSmtpCfg.valid, false);
  const badService = createEmailService({ emailConfig: badSmtpCfg });
  await assert.rejects(
    () =>
      badService.sendVerificationEmail({
        to: 'nobody@example.test',
        fullName: 'Test',
        rawToken: generateRawToken(),
      }),
    (err) => err && err.statusCode === 503 && err.code === 'EMAIL_MISCONFIGURED'
  );
});

test('End-to-end registration, hashed token, escaped template, password-bound verification, and post-verification login', async () => {
  const { User, AuthToken } = envHandle.models;
  const email = 'ananya.sharma@example.test';
  const password = 'PizzaVerify!2026';

  const beforeSentCount = mainTransport.sent.length;
  const regRes = await requestJson(`${mainUrl}/api/auth/register`, {
    method: 'POST',
    headers: { Host: 'evil-spoofed-host.example.com' },
    body: {
      fullName: 'Ananya <script>alert(1)</script>',
      email,
      password,
    },
  });

  assert.equal(regRes.status, 202);
  assert.equal(regRes.json.success, true);
  assert.equal(mainTransport.sent.length, beforeSentCount + 1);

  const sentMail = mainTransport.sent[mainTransport.sent.length - 1];
  const rawToken = extractTokenFromEmail(sentMail);

  // Raw token must never appear in API response or stored DB tokenHash
  assert.equal(regRes.text.includes(rawToken), false);
  assert.equal(sentMail.subject, 'Verify your PIZZA RUSH account');
  assert.ok(sentMail.html.includes('PIZZA RUSH'));
  assert.ok(sentMail.html.includes('Hot. Fast. Delivered.'));
  assert.ok(sentMail.html.includes('Verify Email Address'));
  assert.ok(sentMail.html.includes('60 minutes'));
  // Trusted FRONTEND_URL used; spoofed Host header ignored; HTML escaped; no password leaked
  assert.ok(sentMail.html.includes('http://localhost:5173/verify-email#token='));
  assert.equal(sentMail.html.includes('evil-spoofed-host.example.com'), false);
  assert.equal(sentMail.html.includes('<script>alert(1)</script>'), false);
  assert.ok(sentMail.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal(sentMail.html.includes(password), false);
  assert.equal(sentMail.text.includes(password), false);

  // Verify DB state: unverified user + SHA-256 hashed AuthToken only
  const userDoc = await User.findOne({ email });
  assert.ok(userDoc);
  assert.equal(userDoc.isEmailVerified, false);

  const tokenDoc = await AuthToken.findOne({ user: userDoc._id }).select('+tokenHash');
  assert.ok(tokenDoc);
  assert.equal(tokenDoc.purpose, 'email_verification');
  assert.equal(tokenDoc.tokenHash, hashToken(rawToken));
  assert.notEqual(tokenDoc.tokenHash, rawToken);
  assert.equal(tokenDoc.usedAt, null);

  // Duplicate registration must NOT alter existing credentials or send new email
  const dupReg = await requestJson(`${mainUrl}/api/auth/register`, {
    method: 'POST',
    body: {
      fullName: 'Attacker Overwrite',
      email,
      password: 'AttackerPassword!999',
    },
  });
  assert.equal(dupReg.status, 202);
  assert.equal(dupReg.json.message, regRes.json.message);
  assert.equal(mainTransport.sent.length, beforeSentCount + 1);

  // Login rejected BEFORE verification
  const preVerifyLogin = await requestJson(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(preVerifyLogin.status, 403);
  assert.equal(preVerifyLogin.json.code, 'EMAIL_NOT_VERIFIED');

  // Incorrect password cannot activate account and does NOT consume token (anti pre-hijacking)
  const wrongPassVerify = await requestJson(`${mainUrl}/api/auth/verify-email`, {
    method: 'POST',
    body: { token: rawToken, password: 'AttackerPassword!999' },
  });
  assert.equal(wrongPassVerify.status, 401);
  assert.equal(wrongPassVerify.json.code, 'INVALID_CREDENTIALS');
  assert.equal((await User.findById(userDoc._id)).isEmailVerified, false);
  assert.equal((await AuthToken.findById(tokenDoc._id)).usedAt, null);

  // Valid token + original registration password activates account (and issues NO JWT)
  const okVerify = await requestJson(`${mainUrl}/api/auth/verify-email`, {
    method: 'POST',
    body: { token: rawToken, password },
  });
  assert.equal(okVerify.status, 200);
  assert.equal(okVerify.json.success, true);
  assert.equal(okVerify.text.includes('accessToken'), false);

  const verifiedUser = await User.findById(userDoc._id);
  assert.equal(verifiedUser.isEmailVerified, true);
  assert.ok(verifiedUser.emailVerifiedAt instanceof Date);
  assert.ok((await AuthToken.findById(tokenDoc._id)).usedAt instanceof Date);

  // Token replay rejected
  const replayVerify = await requestJson(`${mainUrl}/api/auth/verify-email`, {
    method: 'POST',
    body: { token: rawToken, password },
  });
  assert.equal(replayVerify.status, 400);
  assert.equal(replayVerify.json.code, 'INVALID_VERIFICATION_TOKEN');

  // Login succeeds AFTER verification
  const postVerifyLogin = await requestJson(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(postVerifyLogin.status, 200);
  assert.ok(postVerifyLogin.json.data.accessToken);
});

test('Token validation edge cases: expired token, invalid token, wrong-purpose token, and inactive account', async () => {
  const { User, AuthToken } = envHandle.models;
  const passHash = await hashPassword('EdgeCase!2026');

  const unverifiedUser = await User.create({
    fullName: 'Edge User',
    email: 'edge.user@example.test',
    passwordHash: passHash,
    role: 'customer',
    isEmailVerified: false,
    accountStatus: 'active',
  });

  // 1. Expired token rejected explicitly even before TTL deletion
  const expiredRaw = generateRawToken();
  await AuthToken.create({
    user: unverifiedUser._id,
    tokenHash: hashToken(expiredRaw),
    purpose: 'email_verification',
    expiresAt: new Date(Date.now() - 500),
  });
  const expRes = await requestJson(`${mainUrl}/api/auth/verify-email`, {
    method: 'POST',
    body: { token: expiredRaw, password: 'EdgeCase!2026' },
  });
  assert.equal(expRes.status, 400);
  assert.equal(expRes.json.code, 'INVALID_VERIFICATION_TOKEN');

  // 2. Invalid/unknown token rejected
  const invalidRes = await requestJson(`${mainUrl}/api/auth/verify-email`, {
    method: 'POST',
    body: { token: generateRawToken(), password: 'EdgeCase!2026' },
  });
  assert.equal(invalidRes.status, 400);
  assert.equal(invalidRes.json.code, 'INVALID_VERIFICATION_TOKEN');

  // 3. Wrong-purpose token (password_reset) rejected
  const wrongPurposeRaw = generateRawToken();
  await AuthToken.create({
    user: unverifiedUser._id,
    tokenHash: hashToken(wrongPurposeRaw),
    purpose: 'password_reset',
    expiresAt: new Date(Date.now() + 3600_000),
  });
  const wrongPurposeRes = await requestJson(`${mainUrl}/api/auth/verify-email`, {
    method: 'POST',
    body: { token: wrongPurposeRaw, password: 'EdgeCase!2026' },
  });
  assert.equal(wrongPurposeRes.status, 400);
  assert.equal(wrongPurposeRes.json.code, 'INVALID_VERIFICATION_TOKEN');

  // 4. Suspended account rejected on verify-email
  const suspendedUser = await User.create({
    fullName: 'Suspended Verify',
    email: 'suspended.verify@example.test',
    passwordHash: passHash,
    role: 'customer',
    isEmailVerified: false,
    accountStatus: 'suspended',
  });
  const suspRaw = generateRawToken();
  await AuthToken.create({
    user: suspendedUser._id,
    tokenHash: hashToken(suspRaw),
    purpose: 'email_verification',
    expiresAt: new Date(Date.now() + 3600_000),
  });
  const suspRes = await requestJson(`${mainUrl}/api/auth/verify-email`, {
    method: 'POST',
    body: { token: suspRaw, password: 'EdgeCase!2026' },
  });
  assert.equal(suspRes.status, 403);
  assert.equal(suspRes.json.code, 'ACCOUNT_INACTIVE');
});

test('Resend verification: cooldown enforcement, previous token invalidation, anti-enumeration, and concurrent resend safety', async () => {
  const { User, AuthToken } = envHandle.models;

  // Use a short 2-second cooldown app instance so we can verify both inside-cooldown and post-cooldown behavior
  const shortTransport = createInMemoryMailTransport();
  const shortCooldownCfg = loadEmailConfig({
    EMAIL_ENABLED: 'false',
    FRONTEND_URL: 'http://localhost:5173',
    EMAIL_VERIFICATION_EXPIRES_MINUTES: '60',
    EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS: '2',
  });
  const shortApp = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailConfig: shortCooldownCfg,
    emailTransport: shortTransport,
    rateLimitConfig: { registerMax: 50, resendMax: 50, verifyMax: 50, loginMax: 50 },
  });
  const shortSrv = await startEphemeralServer(shortApp);

  try {
    const email = 'resend.tester@example.test';
    const password = 'ResendPass!2026';

    await requestJson(`${shortSrv.url}/api/auth/register`, {
      method: 'POST',
      body: { fullName: 'Resend Tester', email, password },
    });
    assert.equal(shortTransport.sent.length, 1);
    const firstToken = extractTokenFromEmail(shortTransport.sent[0]);

    // 1. Immediate resend during 2s cooldown sends NO email and keeps first token active
    const duringCooldown = await requestJson(`${shortSrv.url}/api/auth/resend-verification`, {
      method: 'POST',
      body: { email, password },
    });
    assert.equal(duringCooldown.status, 202);
    assert.equal(shortTransport.sent.length, 1);

    // 2. Anti-enumeration: unknown email, wrong password, verified user, and suspended user all return identical generic 202 and send 0 emails
    const unknownResend = await requestJson(`${shortSrv.url}/api/auth/resend-verification`, {
      method: 'POST',
      body: { email: 'does.not.exist@example.test', password },
    });
    const wrongPassResend = await requestJson(`${shortSrv.url}/api/auth/resend-verification`, {
      method: 'POST',
      body: { email, password: 'WrongPassword!1' },
    });
    const verifiedResend = await requestJson(`${shortSrv.url}/api/auth/resend-verification`, {
      method: 'POST',
      body: { email: 'ananya.sharma@example.test', password: 'PizzaVerify!2026' },
    });
    const suspendedResend = await requestJson(`${shortSrv.url}/api/auth/resend-verification`, {
      method: 'POST',
      body: { email: 'suspended.verify@example.test', password: 'EdgeCase!2026' },
    });
    for (const resp of [unknownResend, wrongPassResend, verifiedResend, suspendedResend]) {
      assert.equal(resp.status, 202);
      assert.equal(resp.json.message, duringCooldown.json.message);
    }
    assert.equal(shortTransport.sent.length, 1);

    // 3. After cooldown expires, 3 concurrent resends must issue at most 1 new token and leave strictly 1 active unused token
    await sleep(2200);
    const concurrentResends = await Promise.all([
      requestJson(`${shortSrv.url}/api/auth/resend-verification`, {
        method: 'POST',
        body: { email, password },
      }),
      requestJson(`${shortSrv.url}/api/auth/resend-verification`, {
        method: 'POST',
        body: { email, password },
      }),
      requestJson(`${shortSrv.url}/api/auth/resend-verification`, {
        method: 'POST',
        body: { email, password },
      }),
    ]);
    for (const r of concurrentResends) {
      assert.equal(r.status, 202);
    }
    assert.equal(shortTransport.sent.length, 2, 'Concurrent resends must send exactly 1 new email');

    const resendUser = await User.findOne({ email });
    const activeTokens = await AuthToken.find({
      user: resendUser._id,
      purpose: 'email_verification',
      usedAt: null,
    });
    assert.equal(activeTokens.length, 1, 'Exactly one unused verification token may remain active');

    // Previous token was invalidated by resend
    const oldTokenAttempt = await requestJson(`${shortSrv.url}/api/auth/verify-email`, {
      method: 'POST',
      body: { token: firstToken, password },
    });
    assert.equal(oldTokenAttempt.status, 400);
    assert.equal(oldTokenAttempt.json.code, 'INVALID_VERIFICATION_TOKEN');

    // Concurrent verify-email attempts with the new token: exactly 1 succeeds (200), 1 fails
    const secondToken = extractTokenFromEmail(shortTransport.sent[1]);
    const concurrentVerifies = await Promise.all([
      requestJson(`${shortSrv.url}/api/auth/verify-email`, {
        method: 'POST',
        body: { token: secondToken, password },
      }),
      requestJson(`${shortSrv.url}/api/auth/verify-email`, {
        method: 'POST',
        body: { token: secondToken, password },
      }),
    ]);
    const statuses = concurrentVerifies.map((r) => r.status).sort();
    assert.equal(statuses[0], 200);
    assert.ok(statuses[1] === 400 || statuses[1] === 409);
    assert.equal((await User.findById(resendUser._id)).isEmailVerified, true);
  } finally {
    await stopEphemeralServer(shortSrv.server);
  }
});

test('Failure resilience: failed email delivery keeps account unverified for resend; transaction rollback preserves consistency; rate limits enforced', async () => {
  const { User, AuthToken } = envHandle.models;

  // 1. Failed email delivery leaves account unverified and resendable
  const flakyTransport = createInMemoryMailTransport({ shouldFail: true });
  const shortCfg = loadEmailConfig({
    EMAIL_ENABLED: 'false',
    FRONTEND_URL: 'http://localhost:5173',
    EMAIL_VERIFICATION_EXPIRES_MINUTES: '60',
    EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS: '1',
  });
  const flakyApp = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailConfig: shortCfg,
    emailTransport: flakyTransport,
    rateLimitConfig: { registerMax: 50, resendMax: 50, verifyMax: 50, loginMax: 50 },
  });
  const flakySrv = await startEphemeralServer(flakyApp);
  try {
    const email = 'flaky.mail@example.test';
    const password = 'FlakyMail!2026';

    const regRes = await requestJson(`${flakySrv.url}/api/auth/register`, {
      method: 'POST',
      body: { fullName: 'Flaky Mail User', email, password },
    });
    assert.equal(regRes.status, 202);
    assert.equal(flakyTransport.sent.length, 0);

    const saved = await User.findOne({ email });
    assert.ok(saved);
    assert.equal(saved.isEmailVerified, false);

    // Recover transport, wait 1.2s cooldown, resend succeeds and allows verification
    flakyTransport.setShouldFail(false);
    await sleep(1200);
    const resendRes = await requestJson(`${flakySrv.url}/api/auth/resend-verification`, {
      method: 'POST',
      body: { email, password },
    });
    assert.equal(resendRes.status, 202);
    assert.equal(flakyTransport.sent.length, 1);

    const recoveredToken = extractTokenFromEmail(flakyTransport.sent[0]);
    const verifyRes = await requestJson(`${flakySrv.url}/api/auth/verify-email`, {
      method: 'POST',
      body: { token: recoveredToken, password },
    });
    assert.equal(verifyRes.status, 200);
    assert.equal((await User.findById(saved._id)).isEmailVerified, true);
  } finally {
    await stopEphemeralServer(flakySrv.server);
  }

  // 2. Transaction rollback: deliberate error before AuthToken creation rolls back User and sends 0 emails
  const rollbackTransport = createInMemoryMailTransport();
  const rollbackApp = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailConfig: TEST_EMAIL_CONFIG,
    emailTransport: rollbackTransport,
    testHooks: {
      async beforeRegistrationTokenCreate() {
        throw new Error('DELIBERATE_REGISTRATION_TX_FAILURE');
      },
    },
  });
  const rollbackSrv = await startEphemeralServer(rollbackApp);
  try {
    const rollbackEmail = 'rollback.user@example.test';
    const res = await requestJson(`${rollbackSrv.url}/api/auth/register`, {
      method: 'POST',
      body: { fullName: 'Rollback User', email: rollbackEmail, password: 'Rollback!2026' },
    });
    assert.equal(res.status, 500);
    assert.equal(await User.findOne({ email: rollbackEmail }), null);
    assert.equal(rollbackTransport.sent.length, 0);
  } finally {
    await stopEphemeralServer(rollbackSrv.server);
  }

  // 3. Per-IP rate limits enforced on /verify-email and /resend-verification
  const rlTransport = createInMemoryMailTransport();
  const rlApp = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailConfig: TEST_EMAIL_CONFIG,
    emailTransport: rlTransport,
    rateLimitConfig: {
      verifyWindowMs: 60_000,
      verifyMax: 2,
      resendWindowMs: 60_000,
      resendMax: 2,
    },
  });
  const rlSrv = await startEphemeralServer(rlApp);
  try {
    for (let i = 0; i < 2; i += 1) {
      const r = await requestJson(`${rlSrv.url}/api/auth/verify-email`, {
        method: 'POST',
        body: { token: generateRawToken(), password: 'WrongPassword!1' },
      });
      assert.equal(r.status, 400);
    }
    const verifyBlocked = await requestJson(`${rlSrv.url}/api/auth/verify-email`, {
      method: 'POST',
      body: { token: generateRawToken(), password: 'WrongPassword!1' },
    });
    assert.equal(verifyBlocked.status, 429);
    assert.equal(verifyBlocked.json.code, 'RATE_LIMITED');

    for (let i = 0; i < 2; i += 1) {
      const r = await requestJson(`${rlSrv.url}/api/auth/resend-verification`, {
        method: 'POST',
        body: { email: 'nobody@example.test', password: 'WrongPassword!1' },
      });
      assert.equal(r.status, 202);
    }
    const resendBlocked = await requestJson(`${rlSrv.url}/api/auth/resend-verification`, {
      method: 'POST',
      body: { email: 'nobody@example.test', password: 'WrongPassword!1' },
    });
    assert.equal(resendBlocked.status, 429);
    assert.equal(resendBlocked.json.code, 'RATE_LIMITED');
  } finally {
    await stopEphemeralServer(rlSrv.server);
  }
});
