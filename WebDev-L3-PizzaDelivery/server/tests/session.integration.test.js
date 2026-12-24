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
const { redactSensitiveText } = require('../utils/sanitize');
const { startIsolatedReplicaSet } = require('./helpers/isolatedReplicaSet');

const TEST_JWT_SECRET = crypto.randomBytes(48).toString('hex');
const TRUSTED_ORIGIN = 'http://localhost:5173';
const COOKIE_NAME = 'pizza_rush_rt';

const TEST_AUTH_CONFIG = loadAuthConfig({
  NODE_ENV: 'test',
  AUTH_ENABLED: 'true',
  JWT_ACCESS_SECRET: TEST_JWT_SECRET,
  JWT_ACCESS_EXPIRES_IN: '15m',
  JWT_ISSUER: 'pizza-rush',
  JWT_AUDIENCE: 'pizza-rush-api',
  SESSION_ABSOLUTE_DAYS: '7',
  SESSION_IDLE_HOURS: '24',
  REFRESH_COOKIE_NAME: COOKIE_NAME,
  REFRESH_COOKIE_SAMESITE: 'strict',
  COOKIE_ALLOW_INSECURE_HTTP: 'false',
  CORS_ALLOWED_ORIGINS: TRUSTED_ORIGIN,
});

const TEST_EMAIL_CONFIG = loadEmailConfig({
  EMAIL_ENABLED: 'false',
  FRONTEND_URL: TRUSTED_ORIGIN,
  PASSWORD_RESET_EXPIRES_MINUTES: '15',
  PASSWORD_RESET_COOLDOWN_SECONDS: '60',
});

function createInMemoryMailTransport() {
  const sent = [];
  return {
    sent,
    async sendMail(mailOptions) {
      sent.push(mailOptions);
      return { messageId: `sess-mem-${sent.length}@pizzarush.test` };
    },
  };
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

function getSetCookieHeaders(headers) {
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function extractRefreshCookie(setCookieList, cookieName = COOKIE_NAME) {
  const raw = setCookieList.find((c) => c.startsWith(`${cookieName}=`));
  if (!raw) return null;
  const firstSegment = raw.split(';')[0];
  const value = firstSegment.slice(cookieName.length + 1);
  return { raw, value, cookieHeader: `${cookieName}=${value}` };
}

async function requestApi(url, options = {}) {
  const headers = { ...(options.headers || {}) };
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
  const setCookies = getSetCookieHeaders(res.headers);
  return { status: res.status, headers: res.headers, setCookies, json, text };
}

function trustedHeaders(extra = {}) {
  return {
    Origin: TRUSTED_ORIGIN,
    'X-CSRF-Protection': '1',
    ...extra,
  };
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
      refreshMax: 100,
      logoutMax: 100,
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

test('Configuration safeguards, AUTH_ENABLED=false, cookie policy, and secret/token redaction', async () => {
  assert.equal(mongoose.connection.readyState, 0);

  // Production must reject COOKIE_ALLOW_INSECURE_HTTP=true; wildcard CORS must be rejected
  assert.equal(
    loadAuthConfig({
      NODE_ENV: 'production',
      AUTH_ENABLED: 'true',
      JWT_ACCESS_SECRET: TEST_JWT_SECRET,
      COOKIE_ALLOW_INSECURE_HTTP: 'true',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
    }).valid,
    false
  );
  assert.equal(
    loadAuthConfig({
      NODE_ENV: 'development',
      AUTH_ENABLED: 'true',
      JWT_ACCESS_SECRET: TEST_JWT_SECRET,
      COOKIE_ALLOW_INSECURE_HTTP: 'true',
      CORS_ALLOWED_ORIGINS: 'https://pizzarush.example.com',
    }).valid,
    false
  );
  assert.equal(
    loadAuthConfig({
      NODE_ENV: 'development',
      AUTH_ENABLED: 'true',
      JWT_ACCESS_SECRET: TEST_JWT_SECRET,
      CORS_ALLOWED_ORIGINS: '*',
    }).valid,
    false
  );

  // Explicit loopback HTTP dev config permits non-secure cookie only when explicitly requested
  const loopbackDevCfg = loadAuthConfig({
    NODE_ENV: 'development',
    AUTH_ENABLED: 'true',
    JWT_ACCESS_SECRET: TEST_JWT_SECRET,
    COOKIE_ALLOW_INSECURE_HTTP: 'true',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
  });
  assert.equal(loopbackDevCfg.valid, true);
  assert.equal(loopbackDevCfg.refreshCookieSecure, false);

  // Secret & token redaction strips refresh cookie values and 64-char raw hex tokens
  const fakeRawToken = generateRawToken();
  const redacted = redactSensitiveText(`Cookie: pizza_rush_rt=${fakeRawToken} raw=${fakeRawToken}`);
  assert.equal(redacted.includes(fakeRawToken), false);

  // AUTH_ENABLED=false fails closed with 503 + Cache-Control: no-store on session endpoints
  const disabledApp = createApp({
    models: envHandle.models,
    authConfig: loadAuthConfig({ AUTH_ENABLED: 'false' }),
    emailConfig: TEST_EMAIL_CONFIG,
    emailTransport: createInMemoryMailTransport(),
  });
  const srv = await startEphemeralServer(disabledApp);
  try {
    for (const ep of ['/api/auth/login', '/api/auth/refresh', '/api/auth/logout', '/api/auth/logout-all']) {
      const r = await requestApi(`${srv.url}${ep}`, {
        method: 'POST',
        headers: trustedHeaders(),
        body: {},
      });
      assert.equal(r.status, 503);
      assert.equal(r.json.code, 'AUTH_DISABLED');
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }
  } finally {
    await stopEphemeralServer(srv.server);
  }
});

test('Login session creation, secure cookie attributes, multiple independent sessions, rotation, and reuse family revocation', async () => {
  const { User, AuthSession } = envHandle.models;
  const email = 'session.user@example.test';
  const password = 'SessionPass!2026';

  const user = await User.create({
    fullName: 'Session Tester',
    email,
    passwordHash: await hashPassword(password),
    role: 'customer',
    isEmailVerified: true,
    emailVerifiedAt: new Date(),
    accountStatus: 'active',
  });

  // 1. Login Device A -> creates AuthSession, sets HttpOnly/Secure/SameSite=Strict/Path=/api/auth host-only cookie, no refresh token in JSON
  const loginA = await requestApi(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    headers: trustedHeaders({ 'User-Agent': 'PizzaRush-DeviceA/1.0' }),
    body: { email, password },
  });
  assert.equal(loginA.status, 200);
  assert.equal(loginA.headers.get('cache-control'), 'no-store');
  assert.equal(loginA.json.data.refreshToken, undefined);

  const cookieA1 = extractRefreshCookie(loginA.setCookies);
  assert.ok(cookieA1 && cookieA1.value.length === 64);
  assert.equal(loginA.text.includes(cookieA1.value), false, 'Raw refresh token must never appear in JSON body');
  assert.match(cookieA1.raw, /HttpOnly/i);
  assert.match(cookieA1.raw, /Secure/i);
  assert.match(cookieA1.raw, /SameSite=Strict/i);
  assert.match(cookieA1.raw, /Path=\/api\/auth/i);
  assert.match(cookieA1.raw, /Max-Age=/i);
  assert.equal(/Domain=/i.test(cookieA1.raw), false, 'Cookie must be host-only (no Domain attribute)');

  const accessA1 = loginA.json.data.accessToken;
  const decodedA1 = jwt.decode(accessA1);
  assert.equal(decodedA1.cv, 0);
  assert.ok(decodedA1.sid);

  // Stored AuthSession holds SHA-256 hash only (never plaintext)
  const sessA = await AuthSession.findOne({ sessionId: decodedA1.sid }).select(
    '+currentRefreshTokenHash +consumedRefreshTokenHashes'
  );
  assert.ok(sessA);
  assert.equal(sessA.currentRefreshTokenHash, hashToken(cookieA1.value));
  assert.notEqual(sessA.currentRefreshTokenHash, cookieA1.value);
  assert.equal('currentRefreshTokenHash' in sessA.toJSON(), false);
  const originalAbsoluteExpiry = sessA.expiresAt.getTime();

  // 2. Login Device B -> independent session with distinct sid & familyId
  const loginB = await requestApi(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    headers: trustedHeaders({ 'User-Agent': 'PizzaRush-DeviceB/1.0' }),
    body: { email, password },
  });
  assert.equal(loginB.status, 200);
  const accessB = loginB.json.data.accessToken;
  const cookieB = extractRefreshCookie(loginB.setCookies);
  assert.notEqual(jwt.decode(accessB).sid, decodedA1.sid);

  // 3. Refresh Device A -> rotates token, issues new access JWT, preserves original absolute expiresAt
  const refreshA = await requestApi(`${mainUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: trustedHeaders({ Cookie: cookieA1.cookieHeader }),
  });
  assert.equal(refreshA.status, 200);
  assert.equal(refreshA.headers.get('cache-control'), 'no-store');
  const accessA2 = refreshA.json.data.accessToken;
  const cookieA2 = extractRefreshCookie(refreshA.setCookies);
  assert.ok(cookieA2 && cookieA2.value !== cookieA1.value);
  assert.equal(refreshA.text.includes(cookieA2.value), false);
  assert.equal(jwt.decode(accessA2).sid, decodedA1.sid);

  const sessAAfterRotate = await AuthSession.findOne({ sessionId: decodedA1.sid }).select(
    '+currentRefreshTokenHash +consumedRefreshTokenHashes'
  );
  assert.equal(sessAAfterRotate.rotationCount, 1);
  assert.equal(sessAAfterRotate.expiresAt.getTime(), originalAbsoluteExpiry);
  assert.equal(sessAAfterRotate.currentRefreshTokenHash, hashToken(cookieA2.value));
  assert.ok(sessAAfterRotate.consumedRefreshTokenHashes.includes(hashToken(cookieA1.value)));

  // 4. Token reuse detection: replaying cookieA1 revokes ENTIRE Device A family & commits before 401
  const replayRes = await requestApi(`${mainUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: trustedHeaders({ Cookie: cookieA1.cookieHeader }),
  });
  assert.equal(replayRes.status, 401);
  assert.equal(replayRes.json.code, 'TOKEN_REUSE_DETECTED');

  const sessARevoked = await AuthSession.findOne({ sessionId: decodedA1.sid }).select(
    '+currentRefreshTokenHash'
  );
  assert.ok(sessARevoked.revokedAt instanceof Date);
  assert.equal(sessARevoked.revocationReason, 'token_reuse');
  assert.equal(sessARevoked.currentRefreshTokenHash, undefined);

  // Both accessA2 and cookieA2 of the compromised family are now rejected
  assert.equal(
    (await requestApi(`${mainUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${accessA2}` } })).status,
    401
  );
  assert.equal(
    (await requestApi(`${mainUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: trustedHeaders({ Cookie: cookieA2.cookieHeader }),
    })).status,
    401
  );

  // Device B independent session remains completely unaffected
  assert.equal(
    (await requestApi(`${mainUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${accessB}` } })).status,
    200
  );
  const refreshB = await requestApi(`${mainUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: trustedHeaders({ Cookie: cookieB.cookieHeader }),
  });
  assert.equal(refreshB.status, 200);
});

test('Logout, expired-access logout, idempotency, logout-all, cross-account isolation, and password-reset revocation', async () => {
  const { User, AuthToken, AuthSession } = envHandle.models;

  const userA = await User.create({
    fullName: 'Logout User A',
    email: 'logout.a@example.test',
    passwordHash: await hashPassword('LogoutA!2026'),
    role: 'customer',
    isEmailVerified: true,
    accountStatus: 'active',
  });
  const userB = await User.create({
    fullName: 'Logout User B',
    email: 'logout.b@example.test',
    passwordHash: await hashPassword('LogoutB!2026'),
    role: 'customer',
    isEmailVerified: true,
    accountStatus: 'active',
  });

  // User A logs in on 2 devices; User B logs in on 1 device
  const aDev1 = await requestApi(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    headers: trustedHeaders(),
    body: { email: userA.email, password: 'LogoutA!2026' },
  });
  const aDev2 = await requestApi(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    headers: trustedHeaders(),
    body: { email: userA.email, password: 'LogoutA!2026' },
  });
  const bDev1 = await requestApi(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    headers: trustedHeaders(),
    body: { email: userB.email, password: 'LogoutB!2026' },
  });

  const a1Token = aDev1.json.data.accessToken;
  const a1Cookie = extractRefreshCookie(aDev1.setCookies);
  const a2Token = aDev2.json.data.accessToken;
  const a2Cookie = extractRefreshCookie(aDev2.setCookies);
  const b1Token = bDev1.json.data.accessToken;
  const b1Cookie = extractRefreshCookie(bDev1.setCookies);

  // 1. Cross-account mixing rejected (User A Bearer + User B refresh cookie -> 403)
  const crossMix = await requestApi(`${mainUrl}/api/auth/logout`, {
    method: 'POST',
    headers: trustedHeaders({
      Authorization: `Bearer ${a1Token}`,
      Cookie: b1Cookie.cookieHeader,
    }),
  });
  assert.equal(crossMix.status, 403);
  assert.equal(crossMix.json.code, 'SESSION_OWNERSHIP_MISMATCH');

  // 2. Logout with EXPIRED access JWT + valid refresh cookie succeeds and revokes ONLY aDev1
  const expiredA1Jwt = jwt.sign(
    { type: 'access', cv: 0, sid: jwt.decode(a1Token).sid },
    TEST_JWT_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: '-5s',
      issuer: 'pizza-rush',
      audience: 'pizza-rush-api',
      subject: String(userA._id),
    }
  );
  const logoutA1 = await requestApi(`${mainUrl}/api/auth/logout`, {
    method: 'POST',
    headers: trustedHeaders({
      Authorization: `Bearer ${expiredA1Jwt}`,
      Cookie: a1Cookie.cookieHeader,
    }),
  });
  assert.equal(logoutA1.status, 200);
  const clearedA1 = extractRefreshCookie(logoutA1.setCookies);
  assert.ok(clearedA1 && clearedA1.value === '');
  assert.match(clearedA1.raw, /HttpOnly/i);
  assert.match(clearedA1.raw, /Secure/i);
  assert.match(clearedA1.raw, /SameSite=Strict/i);
  assert.match(clearedA1.raw, /Path=\/api\/auth/i);

  // Repeated logout is idempotent (200)
  const repeatLogout = await requestApi(`${mainUrl}/api/auth/logout`, {
    method: 'POST',
    headers: trustedHeaders({ Cookie: a1Cookie.cookieHeader }),
  });
  assert.equal(repeatLogout.status, 200);

  // Revoked aDev1 access & refresh tokens are rejected; aDev2 still works!
  assert.equal(
    (await requestApi(`${mainUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${a1Token}` } })).status,
    401
  );
  assert.equal(
    (await requestApi(`${mainUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: trustedHeaders({ Cookie: a1Cookie.cookieHeader }),
    })).status,
    401
  );
  assert.equal(
    (await requestApi(`${mainUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${a2Token}` } })).status,
    200
  );

  // 3. Logout-all revokes all User A sessions, increments credentialVersion, leaves User B untouched
  const aDev3 = await requestApi(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    headers: trustedHeaders(),
    body: { email: userA.email, password: 'LogoutA!2026' },
  });
  const a3Token = aDev3.json.data.accessToken;
  const a3Cookie = extractRefreshCookie(aDev3.setCookies);

  const logoutAllRes = await requestApi(`${mainUrl}/api/auth/logout-all`, {
    method: 'POST',
    headers: trustedHeaders({
      Authorization: `Bearer ${a2Token}`,
      Cookie: a2Cookie.cookieHeader,
    }),
  });
  assert.equal(logoutAllRes.status, 200);
  assert.equal((await User.findById(userA._id)).credentialVersion, 1);

  for (const tok of [a2Token, a3Token]) {
    assert.equal(
      (await requestApi(`${mainUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${tok}` } })).status,
      401
    );
  }
  for (const ck of [a2Cookie, a3Cookie]) {
    assert.equal(
      (await requestApi(`${mainUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: trustedHeaders({ Cookie: ck.cookieHeader }),
      })).status,
      401
    );
  }

  // User B session must remain completely unaffected
  assert.equal(
    (await requestApi(`${mainUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${b1Token}` } })).status,
    200
  );

  // 4. Password reset revokes both active access JWT AND active refresh cookie for User B
  const resetRaw = generateRawToken();
  await AuthToken.create({
    user: userB._id,
    tokenHash: hashToken(resetRaw),
    purpose: 'password_reset',
    expiresAt: new Date(Date.now() + 900_000),
  });
  const resetRes = await requestApi(`${mainUrl}/api/auth/reset-password`, {
    method: 'POST',
    headers: trustedHeaders(),
    body: { token: resetRaw, newPassword: 'LogoutBNew!2026' },
  });
  await mainDispatcher.drain();
  assert.equal(resetRes.status, 200);

  assert.equal(
    (await requestApi(`${mainUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${b1Token}` } })).status,
    401
  );
  assert.equal(
    (await requestApi(`${mainUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: trustedHeaders({ Cookie: b1Cookie.cookieHeader }),
    })).status,
    401
  );
  const bSessAfterReset = await AuthSession.findOne({ sessionId: jwt.decode(b1Token).sid });
  assert.equal(bSessAfterReset.revocationReason, 'password_reset');
});

test('Expiration (idle, absolute, legacy JWT), invalid tokens, disabled/unverified accounts, CSRF/CORS, and NoSQL', async () => {
  const { User, AuthSession } = envHandle.models;

  const expUser = await User.create({
    fullName: 'Expiry Tester',
    email: 'expiry.tester@example.test',
    passwordHash: await hashPassword('ExpiryPass!2026'),
    role: 'customer',
    isEmailVerified: true,
    accountStatus: 'active',
  });

  const login1 = await requestApi(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    headers: trustedHeaders(),
    body: { email: expUser.email, password: 'ExpiryPass!2026' },
  });
  const tok1 = login1.json.data.accessToken;
  const ck1 = extractRefreshCookie(login1.setCookies);
  const sid1 = jwt.decode(tok1).sid;

  // 1. Legacy JWT missing sid rejected (401 TOKEN_INVALID)
  const legacyNoSid = jwt.sign({ type: 'access', cv: 0 }, TEST_JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '15m',
    issuer: 'pizza-rush',
    audience: 'pizza-rush-api',
    subject: String(expUser._id),
  });
  const legacyRes = await requestApi(`${mainUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${legacyNoSid}` },
  });
  assert.equal(legacyRes.status, 401);
  assert.equal(legacyRes.json.code, 'TOKEN_INVALID');

  // 2. Idle session expiration enforced explicitly on both /me and /refresh
  await AuthSession.updateOne({ sessionId: sid1 }, { $set: { idleExpiresAt: new Date(Date.now() - 1000) } });
  assert.equal(
    (await requestApi(`${mainUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${tok1}` } })).status,
    401
  );
  const idleRefresh = await requestApi(`${mainUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: trustedHeaders({ Cookie: ck1.cookieHeader }),
  });
  assert.equal(idleRefresh.status, 401);
  assert.equal(idleRefresh.json.code, 'SESSION_EXPIRED');

  // 3. Absolute session expiration enforced explicitly
  const login2 = await requestApi(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    headers: trustedHeaders(),
    body: { email: expUser.email, password: 'ExpiryPass!2026' },
  });
  const ck2 = extractRefreshCookie(login2.setCookies);
  const sid2 = jwt.decode(login2.json.data.accessToken).sid;
  await AuthSession.updateOne(
    { sessionId: sid2 },
    { $set: { expiresAt: new Date(Date.now() - 1000), idleExpiresAt: new Date(Date.now() + 60_000) } }
  );
  const absRefresh = await requestApi(`${mainUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: trustedHeaders({ Cookie: ck2.cookieHeader }),
  });
  assert.equal(absRefresh.status, 401);
  assert.equal(absRefresh.json.code, 'SESSION_EXPIRED');

  // 4. Invalid / malformed refresh cookie rejected
  const malformedRefresh = await requestApi(`${mainUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: trustedHeaders({ Cookie: `${COOKIE_NAME}=not-a-valid-hex-token` }),
  });
  assert.equal(malformedRefresh.status, 401);
  assert.equal(malformedRefresh.json.code, 'REFRESH_TOKEN_INVALID');

  // 5. Suspended account rejected on /refresh and session revoked
  const login3 = await requestApi(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    headers: trustedHeaders(),
    body: { email: expUser.email, password: 'ExpiryPass!2026' },
  });
  const ck3 = extractRefreshCookie(login3.setCookies);
  await User.updateOne({ _id: expUser._id }, { $set: { accountStatus: 'suspended' } });
  const suspRefresh = await requestApi(`${mainUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: trustedHeaders({ Cookie: ck3.cookieHeader }),
  });
  assert.equal(suspRefresh.status, 403);
  assert.equal(suspRefresh.json.code, 'ACCOUNT_INACTIVE');

  // 6. CSRF & CORS protection: missing Origin, null Origin, untrusted Origin, missing X-CSRF-Protection
  const noOrigin = await requestApi(`${mainUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: { 'X-CSRF-Protection': '1', Cookie: ck3.cookieHeader },
  });
  assert.equal(noOrigin.status, 403);
  assert.equal(noOrigin.json.code, 'CSRF_ORIGIN_REQUIRED');

  const nullOrigin = await requestApi(`${mainUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: { Origin: 'null', 'X-CSRF-Protection': '1', Cookie: ck3.cookieHeader },
  });
  assert.equal(nullOrigin.status, 403);
  assert.equal(nullOrigin.json.code, 'CSRF_ORIGIN_REJECTED');

  const evilOrigin = await requestApi(`${mainUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: { Origin: 'https://evil.example.com', 'X-CSRF-Protection': '1', Cookie: ck3.cookieHeader },
  });
  assert.equal(evilOrigin.status, 403);
  assert.equal(evilOrigin.headers.get('access-control-allow-origin'), null);

  const noCsrfHeader = await requestApi(`${mainUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: { Origin: TRUSTED_ORIGIN, Cookie: ck3.cookieHeader },
  });
  assert.equal(noCsrfHeader.status, 403);
  assert.equal(noCsrfHeader.json.code, 'CSRF_HEADER_REQUIRED');

  // 7. NoSQL injection rejected on /refresh body/query
  const nosqlRefresh = await requestApi(`${mainUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: trustedHeaders(),
    body: { $ne: 1 },
  });
  assert.equal(nosqlRefresh.status, 400);
  assert.equal(nosqlRefresh.json.code, 'UNSAFE_PAYLOAD');
});

test('Concurrency (double-rotation, refresh/logout race), transaction rollback, and session rate limits', async () => {
  const { User, AuthSession } = envHandle.models;

  const raceUser = await User.create({
    fullName: 'Race Session User',
    email: 'race.session@example.test',
    passwordHash: await hashPassword('RaceSess!2026'),
    role: 'customer',
    isEmailVerified: true,
    accountStatus: 'active',
  });

  // 1. Concurrent token rotation with the same refresh token -> at most 1 succeeds, family revoked on reuse
  const loginConc = await requestApi(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    headers: trustedHeaders(),
    body: { email: raceUser.email, password: 'RaceSess!2026' },
  });
  const concCookie = extractRefreshCookie(loginConc.setCookies);
  const concSid = jwt.decode(loginConc.json.data.accessToken).sid;

  const [r1, r2] = await Promise.all([
    requestApi(`${mainUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: trustedHeaders({ Cookie: concCookie.cookieHeader }),
    }),
    requestApi(`${mainUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: trustedHeaders({ Cookie: concCookie.cookieHeader }),
    }),
  ]);
  const concStatuses = [r1.status, r2.status].sort();
  assert.equal(concStatuses[0], 200, 'At most one concurrent refresh may succeed');
  assert.equal(concStatuses[1], 401, 'Second concurrent refresh must fail');

  const concSessAfter = await AuthSession.findOne({ sessionId: concSid });
  assert.ok(concSessAfter.revokedAt instanceof Date, 'Double-rotation race must revoke the session family');
  assert.equal(concSessAfter.revocationReason, 'token_reuse');

  // 2. Concurrent refresh + logout race -> session must end cleanly revoked (no session resurrection)
  const loginRL = await requestApi(`${mainUrl}/api/auth/login`, {
    method: 'POST',
    headers: trustedHeaders(),
    body: { email: raceUser.email, password: 'RaceSess!2026' },
  });
  const rlTok = loginRL.json.data.accessToken;
  const rlCookie = extractRefreshCookie(loginRL.setCookies);
  const rlSid = jwt.decode(rlTok).sid;

  await Promise.all([
    requestApi(`${mainUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: trustedHeaders({ Cookie: rlCookie.cookieHeader }),
    }),
    requestApi(`${mainUrl}/api/auth/logout`, {
      method: 'POST',
      headers: trustedHeaders({ Authorization: `Bearer ${rlTok}`, Cookie: rlCookie.cookieHeader }),
    }),
  ]);

  const afterRaceDoc = await AuthSession.findOne({ sessionId: rlSid }).select('+currentRefreshTokenHash');
  assert.ok(afterRaceDoc.revokedAt instanceof Date, 'Session must remain revoked after refresh/logout race');
  assert.equal(afterRaceDoc.currentRefreshTokenHash, undefined);

  // 3. Transaction rollback on login & refresh preserves clean DB state
  const rbApp = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailConfig: TEST_EMAIL_CONFIG,
    emailTransport: createInMemoryMailTransport(),
    testHooks: {
      async beforeLoginSessionCreate() {
        throw new Error('DELIBERATE_LOGIN_SESSION_ROLLBACK');
      },
      async beforeRefreshCommit() {
        throw new Error('DELIBERATE_REFRESH_ROLLBACK');
      },
    },
  });
  const rbSrv = await startEphemeralServer(rbApp);
  try {
    const countBefore = await AuthSession.countDocuments({ user: raceUser._id });
    const failedLogin = await requestApi(`${rbSrv.url}/api/auth/login`, {
      method: 'POST',
      headers: trustedHeaders(),
      body: { email: raceUser.email, password: 'RaceSess!2026' },
    });
    assert.equal(failedLogin.status, 500);
    assert.equal(await AuthSession.countDocuments({ user: raceUser._id }), countBefore);

    // Valid session created via mainUrl; failed refresh via rbSrv rolls back rotationCount & hash
    const validLogin = await requestApi(`${mainUrl}/api/auth/login`, {
      method: 'POST',
      headers: trustedHeaders(),
      body: { email: raceUser.email, password: 'RaceSess!2026' },
    });
    const validCk = extractRefreshCookie(validLogin.setCookies);
    const validSid = jwt.decode(validLogin.json.data.accessToken).sid;

    const failedRefresh = await requestApi(`${rbSrv.url}/api/auth/refresh`, {
      method: 'POST',
      headers: trustedHeaders({ Cookie: validCk.cookieHeader }),
    });
    assert.equal(failedRefresh.status, 500);

    const unchangedSess = await AuthSession.findOne({ sessionId: validSid }).select(
      '+currentRefreshTokenHash +consumedRefreshTokenHashes'
    );
    assert.equal(unchangedSess.rotationCount, 0);
    assert.equal(unchangedSess.currentRefreshTokenHash, hashToken(validCk.value));
    assert.equal(unchangedSess.consumedRefreshTokenHashes.length, 0);
  } finally {
    await stopEphemeralServer(rbSrv.server);
  }

  // 4. Rate limiting on /refresh and /logout (429 RATE_LIMITED)
  const limApp = createApp({
    models: envHandle.models,
    authConfig: TEST_AUTH_CONFIG,
    emailConfig: TEST_EMAIL_CONFIG,
    emailTransport: createInMemoryMailTransport(),
    rateLimitConfig: {
      refreshWindowMs: 60_000,
      refreshMax: 2,
      logoutWindowMs: 60_000,
      logoutMax: 2,
    },
  });
  const limSrv = await startEphemeralServer(limApp);
  try {
    for (let i = 0; i < 2; i += 1) {
      assert.equal(
        (await requestApi(`${limSrv.url}/api/auth/refresh`, { method: 'POST', headers: trustedHeaders() })).status,
        401
      );
    }
    const refreshBlocked = await requestApi(`${limSrv.url}/api/auth/refresh`, {
      method: 'POST',
      headers: trustedHeaders(),
    });
    assert.equal(refreshBlocked.status, 429);
    assert.equal(refreshBlocked.json.code, 'RATE_LIMITED');

    for (let i = 0; i < 2; i += 1) {
      assert.equal(
        (await requestApi(`${limSrv.url}/api/auth/logout`, { method: 'POST', headers: trustedHeaders() })).status,
        200
      );
    }
    const logoutBlocked = await requestApi(`${limSrv.url}/api/auth/logout`, {
      method: 'POST',
      headers: trustedHeaders(),
    });
    assert.equal(logoutBlocked.status, 429);
    assert.equal(logoutBlocked.json.code, 'RATE_LIMITED');
  } finally {
    await stopEphemeralServer(limSrv.server);
  }
});
