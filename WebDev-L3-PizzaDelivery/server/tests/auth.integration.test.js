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
const { hashPassword, verifyPassword, SCRYPT_PARAMS } = require('../utils/password');
const { startIsolatedReplicaSet } = require('./helpers/isolatedReplicaSet');

function createInMemoryMailTransport() {
  const sent = [];
  return {
    sent,
    async sendMail(mailOptions) {
      sent.push(mailOptions);
      return { messageId: `in-memory-${sent.length}@pizzarush.test` };
    },
  };
}

const TEST_JWT_SECRET = crypto.randomBytes(48).toString('hex');
const TEST_AUTH_CONFIG = loadAuthConfig({
  AUTH_ENABLED: 'true',
  JWT_ACCESS_SECRET: TEST_JWT_SECRET,
  JWT_ACCESS_EXPIRES_IN: '15m',
  JWT_ISSUER: 'pizza-rush',
  JWT_AUDIENCE: 'pizza-rush-api',
});

let envHandle = null;
let httpServer = null;
let baseUrl = '';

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

test.before(async () => {
  envHandle = await startIsolatedReplicaSet({
    User: UserBase.schema,
    AuthToken: AuthTokenBase.schema,
    AuthSession: AuthSessionBase.schema,
  });

  const app = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailTransport: createInMemoryMailTransport(),
    rateLimitConfig: {
      registerMax: 50,
      loginMax: 50,
    },
    pingDb: async () => ({
      ok: true,
      status: 'connected',
      latencyMs: 1,
      databaseName: envHandle.dbName,
    }),
    mountExtraRoutes(expressApp, { authMiddleware }) {
      expressApp.get(
        '/api/test/customer-resource',
        authMiddleware.authenticate,
        authMiddleware.authorizeRoles('customer', 'admin'),
        (req, res) => {
          res.status(200).json({
            success: true,
            resource: 'customer-resource',
            role: req.user.role,
          });
        }
      );

      expressApp.get(
        '/api/test/admin-resource',
        authMiddleware.authenticate,
        authMiddleware.authorizeRoles('admin'),
        (req, res) => {
          res.status(200).json({
            success: true,
            resource: 'admin-resource',
            role: req.user.role,
          });
        }
      );
    },
  });

  const started = await startEphemeralServer(app);
  httpServer = started.server;
  baseUrl = started.url;
});

test.after(async () => {
  await stopEphemeralServer(httpServer);
  if (envHandle) {
    await envHandle.stop();
  }
});

test('Isolation & fail-closed config: global mongoose stays disconnected; disabled/invalid auth fails closed with 503', async () => {
  assert.equal(mongoose.connection.readyState, 0);

  // Disabled auth config (default AUTH_ENABLED=false)
  const disabledConfig = loadAuthConfig({ AUTH_ENABLED: 'false' });
  assert.equal(disabledConfig.enabled, false);
  const disabledApp = createApp({
    models: envHandle.models,
    authConfig: disabledConfig,
    pingDb: async () => ({ ok: true, status: 'connected', latencyMs: 1 }),
  });
  const disabledSrv = await startEphemeralServer(disabledApp);
  try {
    const health = await requestJson(`${disabledSrv.url}/api/health`);
    assert.equal(health.status, 200);

    const reg = await requestJson(`${disabledSrv.url}/api/auth/register`, {
      method: 'POST',
      body: { fullName: 'Test User', email: 'disabled@example.test', password: 'StrongPassword!1' },
    });
    assert.equal(reg.status, 503);
    assert.equal(reg.json.code, 'AUTH_DISABLED');
  } finally {
    await stopEphemeralServer(disabledSrv.server);
  }

  // Misconfigured enabled auth config (weak/placeholder secret)
  const invalidConfig = loadAuthConfig({
    AUTH_ENABLED: 'true',
    JWT_ACCESS_SECRET: '<placeholder-secret>',
  });
  assert.equal(invalidConfig.enabled, true);
  assert.equal(invalidConfig.valid, false);
  const invalidApp = createApp({
    models: envHandle.models,
    authConfig: invalidConfig,
    pingDb: async () => ({ ok: true, status: 'connected', latencyMs: 1 }),
  });
  const invalidSrv = await startEphemeralServer(invalidApp);
  try {
    const login = await requestJson(`${invalidSrv.url}/api/auth/login`, {
      method: 'POST',
      body: { email: 'user@example.test', password: 'StrongPassword!1' },
    });
    assert.equal(login.status, 503);
    assert.equal(login.json.code, 'AUTH_MISCONFIGURED');
  } finally {
    await stopEphemeralServer(invalidSrv.server);
  }
});

test('Password hashing utility: upgraded OWASP scrypt, legacy hash compatibility, parameter bounds, and bounded concurrency', async () => {
  const plain = 'PizzaRush!2026';
  const hash1 = await hashPassword(plain);
  const hash2 = await hashPassword(plain);

  assert.ok(hash1.startsWith(`$scrypt$N=${SCRYPT_PARAMS.N},r=${SCRYPT_PARAMS.r},p=${SCRYPT_PARAMS.p}$`));
  assert.notEqual(hash1, plain);
  assert.notEqual(hash1, hash2);
  assert.equal(await verifyPassword(plain, hash1), true);
  assert.equal(await verifyPassword('WrongPassword!2026', hash1), false);
  assert.equal(await verifyPassword(plain, 'malformed-hash'), false);

  // Backwards compatibility: existing N=16384,r=8,p=1 hashes continue to verify cleanly
  const legacySalt = crypto.randomBytes(16).toString('hex');
  const legacyDerived = crypto
    .scryptSync('LegacyCustomer!2026', legacySalt, 64, { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 })
    .toString('hex');
  const legacyHash = `$scrypt$N=16384,r=8,p=1$${legacySalt}$${legacyDerived}`;
  assert.equal(await verifyPassword('LegacyCustomer!2026', legacyHash), true);
  assert.equal(await verifyPassword('WrongLegacy!2026', legacyHash), false);

  // Reject out-of-bounds / non-power-of-two scrypt parameters (DoS defense)
  const oversizedHash = `$scrypt$N=1048576,r=8,p=1$${legacySalt}$${legacyDerived}`;
  const nonPow2Hash = `$scrypt$N=20000,r=8,p=1$${legacySalt}$${legacyDerived}`;
  assert.equal(await verifyPassword('LegacyCustomer!2026', oversizedHash), false);
  assert.equal(await verifyPassword('LegacyCustomer!2026', nonPow2Hash), false);

  // Bounded concurrency: 6 concurrent hashes queue cleanly and all verify
  const concurrentHashes = await Promise.all(
    Array.from({ length: 6 }, (_, i) => hashPassword(`ConcurrentPass!${i}`))
  );
  assert.equal(concurrentHashes.length, 6);
  assert.equal(await verifyPassword('ConcurrentPass!5', concurrentHashes[5]), true);
});

test('Registration: succeeds with scrypt hash, customer defaults, no token; rejects bad input, admin injection, and duplicates safely', async () => {
  const { User } = envHandle.models;

  // 1. Successful registration
  const regOk = await requestJson(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    body: {
      fullName: '  Rohan Verma  ',
      email: '  Rohan.Verma@Example.TEST  ',
      password: 'StrongPassword!1',
    },
  });
  assert.equal(regOk.status, 202);
  assert.equal(regOk.json.success, true);
  assert.equal(regOk.json.data, undefined);
  assert.equal(regOk.text.includes('accessToken'), false);

  const savedUser = await User.findOne({ email: 'rohan.verma@example.test' }).select('+passwordHash');
  assert.ok(savedUser);
  assert.equal(savedUser.fullName, 'Rohan Verma');
  assert.equal(savedUser.role, 'customer');
  assert.equal(savedUser.isEmailVerified, false);
  assert.equal(savedUser.accountStatus, 'active');
  assert.ok(savedUser.passwordHash.startsWith('$scrypt$'));
  assert.notEqual(savedUser.passwordHash, 'StrongPassword!1');
  assert.equal(await verifyPassword('StrongPassword!1', savedUser.passwordHash), true);

  // 2. Duplicate email returns identical generic response (anti-enumeration) and creates no duplicate
  const regDup = await requestJson(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    body: {
      fullName: 'Rohan Duplicate',
      email: 'rohan.verma@example.test',
      password: 'AnotherStrongPassword!2',
    },
  });
  assert.equal(regDup.status, 202);
  assert.equal(regDup.json.message, regOk.json.message);
  assert.equal(await User.countDocuments({ email: 'rohan.verma@example.test' }), 1);

  // 3. Invalid registration input rejected (weak password, invalid email, short name)
  const regBad = await requestJson(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    body: {
      fullName: 'A',
      email: 'not-an-email',
      password: 'weak',
    },
  });
  assert.equal(regBad.status, 400);
  assert.equal(regBad.json.code, 'VALIDATION_ERROR');
  assert.ok(Array.isArray(regBad.json.errors) && regBad.json.errors.length >= 3);

  // 4. Admin role injection / mass assignment rejected
  const regPrivEsc = await requestJson(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    body: {
      fullName: 'Attacker User',
      email: 'attacker@example.test',
      password: 'StrongPassword!1',
      role: 'admin',
      isEmailVerified: true,
    },
  });
  assert.equal(regPrivEsc.status, 400);
  assert.equal(regPrivEsc.json.code, 'VALIDATION_ERROR');
  assert.equal(await User.findOne({ email: 'attacker@example.test' }), null);
});

test('Login: blocks unverified/suspended/deactivated/invalid credentials; issues minimal 15m JWT for verified active user', async () => {
  const { User } = envHandle.models;

  // 1. Unverified account login rejected (no token issued)
  const unverifiedLogin = await requestJson(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    body: {
      email: 'rohan.verma@example.test',
      password: 'StrongPassword!1',
    },
  });
  assert.equal(unverifiedLogin.status, 403);
  assert.equal(unverifiedLogin.json.code, 'EMAIL_NOT_VERIFIED');
  assert.equal(unverifiedLogin.text.includes('accessToken'), false);

  // 2. Verify customer in isolated test DB fixture and login
  await User.updateOne(
    { email: 'rohan.verma@example.test' },
    { $set: { isEmailVerified: true, emailVerifiedAt: new Date() } }
  );

  const verifiedLogin = await requestJson(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    body: {
      email: '  ROHAN.VERMA@EXAMPLE.TEST  ',
      password: 'StrongPassword!1',
    },
  });
  assert.equal(verifiedLogin.status, 200);
  assert.equal(verifiedLogin.json.success, true);
  assert.equal(verifiedLogin.json.data.tokenType, 'Bearer');
  assert.equal(verifiedLogin.json.data.expiresIn, '15m');
  assert.equal(verifiedLogin.json.data.user.email, 'rohan.verma@example.test');
  assert.equal(verifiedLogin.json.data.user.role, 'customer');
  assert.equal('passwordHash' in verifiedLogin.json.data.user, false);

  // Inspect JWT claims: minimal payload, 15m lifetime, correct iss/aud/sub/alg, no secrets
  const decodedComplete = jwt.decode(verifiedLogin.json.data.accessToken, { complete: true });
  assert.equal(decodedComplete.header.alg, 'HS256');
  assert.equal(decodedComplete.payload.iss, 'pizza-rush');
  assert.equal(decodedComplete.payload.aud, 'pizza-rush-api');
  assert.equal(decodedComplete.payload.type, 'access');
  assert.equal(decodedComplete.payload.sub, verifiedLogin.json.data.user.id);
  assert.equal(decodedComplete.payload.exp - decodedComplete.payload.iat, 900);
  assert.equal(decodedComplete.payload.password, undefined);
  assert.equal(decodedComplete.payload.passwordHash, undefined);
  assert.equal(decodedComplete.payload.email, undefined);

  // 3. Incorrect password and unknown email return identical generic 401 message
  const wrongPass = await requestJson(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    body: {
      email: 'rohan.verma@example.test',
      password: 'WrongPassword!9',
    },
  });
  const unknownEmail = await requestJson(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    body: {
      email: 'nobody@example.test',
      password: 'StrongPassword!1',
    },
  });
  assert.equal(wrongPass.status, 401);
  assert.equal(unknownEmail.status, 401);
  assert.equal(wrongPass.json.message, unknownEmail.json.message);

  // 4. Suspended and deactivated accounts rejected
  const passHash = await hashPassword('StatusTest!1');
  await User.create({
    fullName: 'Suspended User',
    email: 'suspended@example.test',
    passwordHash: passHash,
    role: 'customer',
    isEmailVerified: true,
    accountStatus: 'suspended',
  });
  await User.create({
    fullName: 'Deactivated User',
    email: 'deactivated@example.test',
    passwordHash: passHash,
    role: 'customer',
    isEmailVerified: true,
    accountStatus: 'deactivated',
  });

  const suspLogin = await requestJson(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    body: { email: 'suspended@example.test', password: 'StatusTest!1' },
  });
  const deactLogin = await requestJson(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    body: { email: 'deactivated@example.test', password: 'StatusTest!1' },
  });
  assert.equal(suspLogin.status, 403);
  assert.equal(suspLogin.json.code, 'ACCOUNT_INACTIVE');
  assert.equal(deactLogin.status, 403);
  assert.equal(deactLogin.json.code, 'ACCOUNT_INACTIVE');
});

test('JWT verification, protected /api/auth/me, and RBAC (customer vs admin, live DB role & status enforcement)', async () => {
  const { User } = envHandle.models;

  const customerLogin = await requestJson(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    body: { email: 'rohan.verma@example.test', password: 'StrongPassword!1' },
  });
  const customerToken = customerLogin.json.data.accessToken;
  const customerId = customerLogin.json.data.user.id;

  // 1. Valid JWT accesses GET /api/auth/me and excludes sensitive fields
  const meOk = await requestJson(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(meOk.status, 200);
  assert.equal(meOk.json.data.user.id, customerId);
  assert.equal(meOk.json.data.user.email, 'rohan.verma@example.test');
  assert.equal('passwordHash' in meOk.json.data.user, false);
  assert.equal('__v' in meOk.json.data.user, false);

  // 2. Missing token rejected
  const missingToken = await requestJson(`${baseUrl}/api/auth/me`);
  assert.equal(missingToken.status, 401);
  assert.equal(missingToken.json.code, 'TOKEN_MISSING');

  // 3. Expired JWT rejected
  const expiredToken = jwt.sign({ type: 'access' }, TEST_JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '-10s',
    issuer: 'pizza-rush',
    audience: 'pizza-rush-api',
    subject: customerId,
  });
  const expRes = await requestJson(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${expiredToken}` },
  });
  assert.equal(expRes.status, 401);
  assert.equal(expRes.json.code, 'TOKEN_EXPIRED');

  // 4. Invalid signature rejected
  const wrongSigToken = jwt.sign({ type: 'access' }, crypto.randomBytes(48).toString('hex'), {
    algorithm: 'HS256',
    expiresIn: '15m',
    issuer: 'pizza-rush',
    audience: 'pizza-rush-api',
    subject: customerId,
  });
  const sigRes = await requestJson(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${wrongSigToken}` },
  });
  assert.equal(sigRes.status, 401);
  assert.equal(sigRes.json.code, 'TOKEN_INVALID');

  // 5. Incorrect issuer and incorrect audience rejected
  const wrongIssToken = jwt.sign({ type: 'access' }, TEST_JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '15m',
    issuer: 'evil-issuer',
    audience: 'pizza-rush-api',
    subject: customerId,
  });
  const wrongAudToken = jwt.sign({ type: 'access' }, TEST_JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '15m',
    issuer: 'pizza-rush',
    audience: 'wrong-audience',
    subject: customerId,
  });
  assert.equal(
    (await requestJson(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${wrongIssToken}` } })).status,
    401
  );
  assert.equal(
    (await requestJson(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${wrongAudToken}` } })).status,
    401
  );

  // 6. Customer accesses customer resource, denied admin-only resource (even with spoofed header)
  const custRes = await requestJson(`${baseUrl}/api/test/customer-resource`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(custRes.status, 200);
  assert.equal(custRes.json.role, 'customer');

  const custToAdmin = await requestJson(`${baseUrl}/api/test/admin-resource`, {
    headers: {
      Authorization: `Bearer ${customerToken}`,
      'x-role': 'admin',
    },
  });
  assert.equal(custToAdmin.status, 403);
  assert.equal(custToAdmin.json.code, 'FORBIDDEN');

  // 7. Admin authorization using isolated test fixture (no default/hardcoded app admin)
  const adminHash = await hashPassword('AdminFixture!2026');
  const adminFixture = await User.create({
    fullName: 'Isolated Admin Fixture',
    email: 'admin.fixture@example.test',
    passwordHash: adminHash,
    role: 'admin',
    isEmailVerified: true,
    accountStatus: 'active',
  });
  const adminLogin = await requestJson(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    body: { email: 'admin.fixture@example.test', password: 'AdminFixture!2026' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.json.data.accessToken;

  const adminToAdmin = await requestJson(`${baseUrl}/api/test/admin-resource`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminToAdmin.status, 200);
  assert.equal(adminToAdmin.json.role, 'admin');

  // Live DB role enforcement: demoting admin immediately revokes admin access for existing JWT
  await User.updateOne({ _id: adminFixture._id }, { $set: { role: 'customer' } });
  const demotedRes = await requestJson(`${baseUrl}/api/test/admin-resource`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(demotedRes.status, 403);

  // Suspending customer immediately blocks protected route access for existing JWT
  await User.updateOne({ _id: customerId }, { $set: { accountStatus: 'suspended' } });
  const suspendedMe = await requestJson(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(suspendedMe.status, 403);
  assert.equal(suspendedMe.json.code, 'ACCOUNT_INACTIVE');
});

test('Security controls: NoSQL injection rejected, oversized body rejected (413), and login/register rate limiting enforced (429)', async () => {
  // 1. NoSQL injection payload rejected on login & register
  const nosqlLogin = await requestJson(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    body: {
      email: { $ne: '' },
      password: { $gt: '' },
    },
  });
  assert.equal(nosqlLogin.status, 400);
  assert.equal(nosqlLogin.json.code, 'UNSAFE_PAYLOAD');

  const nosqlQuery = await requestJson(`${baseUrl}/api/auth/me?filter[$ne]=1`);
  assert.equal(nosqlQuery.status, 400);
  assert.equal(nosqlQuery.json.code, 'UNSAFE_PAYLOAD');

  // 2. Oversized body (>16kb) rejected with HTTP 413
  const oversized = await requestJson(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    body: {
      fullName: 'A'.repeat(20000),
      email: 'large@example.test',
      password: 'StrongPassword!1',
    },
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.json.code, 'PAYLOAD_TOO_LARGE');

  // 3. Tight rate-limit app verifying HTTP 429 on both /register and /login
  const rlApp = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailTransport: createInMemoryMailTransport(),
    rateLimitConfig: {
      registerWindowMs: 60_000,
      registerMax: 2,
      loginWindowMs: 60_000,
      loginMax: 2,
    },
  });
  const rlSrv = await startEphemeralServer(rlApp);
  try {
    // Registration rate limit (max 2 -> 3rd returns 429)
    for (let i = 1; i <= 2; i += 1) {
      const r = await requestJson(`${rlSrv.url}/api/auth/register`, {
        method: 'POST',
        body: {
          fullName: `Rate User ${i}`,
          email: `rl.reg.${i}@example.test`,
          password: 'StrongPassword!1',
        },
      });
      assert.equal(r.status, 202);
    }
    const regBlocked = await requestJson(`${rlSrv.url}/api/auth/register`, {
      method: 'POST',
      body: {
        fullName: 'Rate User 3',
        email: 'rl.reg.3@example.test',
        password: 'StrongPassword!1',
      },
    });
    assert.equal(regBlocked.status, 429);
    assert.equal(regBlocked.json.code, 'RATE_LIMITED');

    // Login rate limit (max 2 -> 3rd returns 429)
    for (let i = 1; i <= 2; i += 1) {
      const l = await requestJson(`${rlSrv.url}/api/auth/login`, {
        method: 'POST',
        body: {
          email: 'nobody@example.test',
          password: 'WrongPassword!1',
        },
      });
      assert.equal(l.status, 401);
    }
    const loginBlocked = await requestJson(`${rlSrv.url}/api/auth/login`, {
      method: 'POST',
      body: {
        email: 'nobody@example.test',
        password: 'WrongPassword!1',
      },
    });
    assert.equal(loginBlocked.status, 429);
    assert.equal(loginBlocked.json.code, 'RATE_LIMITED');
  } finally {
    await stopEphemeralServer(rlSrv.server);
  }
});
