const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const mongoose = require('mongoose');

// Preserve strict non-automatic DDL globally.
mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const UserBase = require('../models/User');
const AuthTokenBase = require('../models/AuthToken');
const AuthSessionBase = require('../models/AuthSession');
const { createApp } = require('../app');
const { loadAuthConfig } = require('../config/auth');
const { loadEmailConfig } = require('../config/email');
const { createEmailService } = require('../services/emailService');
const { createBoundedEmailDispatcher } = require('../utils/emailDispatcher');
const { APPROVED_AUTH_SCHEMA_SPEC } = require('./provisionAuthSchema');

const LOCAL_RS_NAME = 'pizzaRushLocalDevRS';
const LOCAL_DB_NAME = 'pizza_rush_local_dev';
const LOCAL_MONGO_PORT = Number(process.env.DEV_AUTH_MONGO_PORT || 27028);
const LOCAL_HTTP_PORT = Number(process.env.DEV_AUTH_PORT || 5000);
const DATA_ROOT = path.resolve(__dirname, '../.local-dev-db');
const MONGO_DATA_DIR = path.join(DATA_ROOT, 'mongod-data');
const SECRET_FILE = path.join(DATA_ROOT, 'jwt.secret');
const INBOX_FILE = path.join(DATA_ROOT, 'captured-emails.json');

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
  throw new Error('Local mongod executable not found. Cannot start isolated local dev replica set.');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isTcpPortOpen(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => {
      s.destroy();
      resolve(false);
    });
  });
}

async function waitForTcpPort(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isTcpPortOpen(port)) return;
    await sleep(200);
  }
  throw new Error(`Timed out waiting for local dev mongod on 127.0.0.1:${port}.`);
}

function getOrCreateLocalJwtSecret() {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  if (fs.existsSync(SECRET_FILE)) {
    const existing = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (existing.length >= 64) return existing;
  }
  const generated = crypto.randomBytes(64).toString('hex');
  fs.writeFileSync(SECRET_FILE, generated, { encoding: 'utf8', mode: 0o600 });
  return generated;
}

function createLocalEmailCaptureTransport() {
  const messages = [];
  if (fs.existsSync(INBOX_FILE)) {
    try {
      const loaded = JSON.parse(fs.readFileSync(INBOX_FILE, 'utf8'));
      if (Array.isArray(loaded)) {
        messages.push(...loaded.slice(-50));
      }
    } catch {
      // Start fresh if malformed
    }
  }

  function persist() {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
    fs.writeFileSync(INBOX_FILE, JSON.stringify(messages.slice(-50), null, 2), 'utf8');
  }

  function extractActionUrl(text) {
    const match = String(text || '').match(/https?:\/\/[^\s]+#token=[^\s]+/i);
    return match ? match[0] : null;
  }

  return {
    getMessages() {
      return messages.slice().reverse();
    },
    clearMessages() {
      messages.length = 0;
      persist();
    },
    async verify() {
      return true;
    },
    async sendMail(mailOptions) {
      const entry = {
        id: `local-${Date.now()}-${messages.length + 1}`,
        to: mailOptions.to,
        from: mailOptions.from,
        subject: mailOptions.subject,
        actionUrl: extractActionUrl(mailOptions.text),
        createdAt: new Date().toISOString(),
      };
      messages.push(entry);
      persist();
      console.log(`[DEV-MAIL] Captured "${entry.subject}" for ${entry.to} (zero real email sent).`);
      return {
        messageId: `<${entry.id}@pizzarush.local>`,
        accepted: [mailOptions.to],
        rejected: [],
      };
    },
  };
}

async function ensureLocalPersistentReplicaSet() {
  fs.mkdirSync(MONGO_DATA_DIR, { recursive: true });

  let mongodProcess = null;
  const alreadyRunning = await isTcpPortOpen(LOCAL_MONGO_PORT);

  if (!alreadyRunning) {
    const mongodPath = findLocalMongodExecutable();
    mongodProcess = spawn(
      mongodPath,
      [
        '--replSet',
        LOCAL_RS_NAME,
        '--bind_ip',
        '127.0.0.1',
        '--port',
        String(LOCAL_MONGO_PORT),
        '--dbpath',
        MONGO_DATA_DIR,
      ],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      }
    );
    await waitForTcpPort(LOCAL_MONGO_PORT, 15000);
  }

  const directUri = `mongodb://127.0.0.1:${LOCAL_MONGO_PORT}/${LOCAL_DB_NAME}?directConnection=true`;
  const initConn = await mongoose
    .createConnection(directUri, {
      serverSelectionTimeoutMS: 10000,
      autoCreate: false,
      autoIndex: false,
    })
    .asPromise();

  try {
    try {
      await initConn.db.admin().command({ replSetGetStatus: 1 });
    } catch {
      await initConn.db.admin().command({
        replSetInitiate: {
          _id: LOCAL_RS_NAME,
          members: [{ _id: 0, host: `127.0.0.1:${LOCAL_MONGO_PORT}` }],
        },
      });
    }

    const deadline = Date.now() + 15000;
    let isPrimary = false;
    while (Date.now() < deadline) {
      const hello = await initConn.db.admin().command({ hello: 1 });
      if (hello.isWritablePrimary && hello.setName === LOCAL_RS_NAME) {
        isPrimary = true;
        break;
      }
      await sleep(200);
    }
    if (!isPrimary) {
      throw new Error('Local dev replica set failed to elect a writable primary.');
    }
  } finally {
    await initConn.close();
  }

  const rsUri = `mongodb://127.0.0.1:${LOCAL_MONGO_PORT}/${LOCAL_DB_NAME}?replicaSet=${LOCAL_RS_NAME}&directConnection=true`;
  return { rsUri, mongodProcess };
}

async function ensureLocalAuthSchema(connection) {
  const db = connection.db;
  const existingCols = new Set(
    (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
  );

  for (const spec of APPROVED_AUTH_SCHEMA_SPEC) {
    if (!existingCols.has(spec.collectionName)) {
      await db.createCollection(spec.collectionName);
    }
    const col = db.collection(spec.collectionName);
    const existingIndexes = new Set(
      (await col.listIndexes().toArray()).map((idx) => idx.name)
    );
    for (const idx of spec.indexes) {
      if (!existingIndexes.has(idx.name)) {
        const opts = { name: idx.name };
        if (idx.options.unique) opts.unique = true;
        if (idx.options.expireAfterSeconds !== undefined) {
          opts.expireAfterSeconds = idx.options.expireAfterSeconds;
        }
        if (idx.options.partialFilterExpression) {
          opts.partialFilterExpression = idx.options.partialFilterExpression;
        }
        await col.createIndex(idx.keys, opts);
      }
    }
  }
}

async function startLocalDevAuthServer() {
  const { rsUri, mongodProcess } = await ensureLocalPersistentReplicaSet();

  const connection = await mongoose
    .createConnection(rsUri, {
      serverSelectionTimeoutMS: 10000,
      autoCreate: false,
      autoIndex: false,
    })
    .asPromise();

  await ensureLocalAuthSchema(connection);

  const UserModel = connection.model('User', UserBase.schema);
  const AuthTokenModel = connection.model('AuthToken', AuthTokenBase.schema);
  const AuthSessionModel = connection.model('AuthSession', AuthSessionBase.schema);

  const jwtSecret = getOrCreateLocalJwtSecret();
  const authConfig = loadAuthConfig({
    NODE_ENV: 'development',
    AUTH_ENABLED: 'true',
    JWT_ACCESS_SECRET: jwtSecret,
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_ISSUER: 'pizza-rush',
    JWT_AUDIENCE: 'pizza-rush-api',
    SESSION_ABSOLUTE_DAYS: '7',
    SESSION_IDLE_HOURS: '24',
    REFRESH_COOKIE_NAME: 'pizza_rush_rt',
    REFRESH_COOKIE_SAMESITE: 'strict',
    // Explicitly scoped loopback HTTP dev override ONLY; server/.env & production stay Secure=true.
    COOKIE_ALLOW_INSECURE_HTTP: 'true',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173,http://127.0.0.1:5173',
  });

  if (!authConfig.valid) {
    throw new Error(`Local dev auth config invalid: ${authConfig.validationError}`);
  }

  const emailConfig = loadEmailConfig({
    EMAIL_ENABLED: 'false',
    FRONTEND_URL: 'http://localhost:5173',
    EMAIL_VERIFICATION_EXPIRES_MINUTES: '60',
    EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS: '5',
    PASSWORD_RESET_EXPIRES_MINUTES: '15',
    PASSWORD_RESET_COOLDOWN_SECONDS: '5',
  });

  const captureTransport = createLocalEmailCaptureTransport();
  const emailService = createEmailService({
    emailConfig,
    transport: captureTransport,
  });
  const emailDispatcher = createBoundedEmailDispatcher();

  const app = createApp({
    authConfig,
    emailConfig,
    models: {
      User: UserModel,
      AuthToken: AuthTokenModel,
      AuthSession: AuthSessionModel,
    },
    emailService,
    emailDispatcher,
    pingDb: async () => {
      const start = Date.now();
      try {
        await connection.db.admin().command({ ping: 1 });
        return { ok: true, status: 'connected', latencyMs: Date.now() - start };
      } catch {
        return { ok: false, status: 'disconnected' };
      }
    },
    mountExtraRoutes(expressApp, { authMiddleware }) {
      // Protected admin verification probe
      expressApp.get(
        '/api/admin/status',
        authMiddleware.authenticate,
        authMiddleware.authorizeRoles('admin'),
        (req, res) => {
          res.status(200).json({
            success: true,
            message: 'Administrator access verified.',
            data: { adminEmail: req.user.email, role: req.user.role },
          });
        }
      );

      // Strictly local-dev email capture viewer (never exists in normal server.js)
      expressApp.get('/api/dev/inbox', (_req, res) => {
        res.status(200).json({
          success: true,
          mode: 'local-dev-email-capture',
          data: { messages: captureTransport.getMessages() },
        });
      });

      expressApp.delete('/api/dev/inbox', (_req, res) => {
        captureTransport.clearMessages();
        res.status(200).json({ success: true, message: 'Captured local dev inbox cleared.' });
      });

      // Strictly local-dev helper to promote an already-verified test account to admin for QA
      expressApp.post('/api/dev/promote-test-admin', async (req, res, next) => {
        try {
          const email = String((req.body && req.body.email) || '').trim().toLowerCase();
          if (!email) {
            return res.status(400).json({ success: false, message: 'Email is required.' });
          }
          const updated = await UserModel.findOneAndUpdate(
            { email, isEmailVerified: true, accountStatus: 'active' },
            { $set: { role: 'admin' } },
            { returnDocument: 'after' }
          );
          if (!updated) {
            return res.status(404).json({
              success: false,
              message: 'Verified active user not found in local dev database.',
            });
          }
          return res.status(200).json({
            success: true,
            message: 'Local dev test user promoted to admin.',
            data: { email: updated.email, role: updated.role },
          });
        } catch (err) {
          return next(err);
        }
      });
    },
  });

  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(LOCAL_HTTP_PORT, '127.0.0.1', resolve);
  });

  console.log('===============================================================');
  console.log('[DEV-AUTH] PIZZA RUSH Local Development Authentication Server');
  console.log(`[DEV-AUTH] URL:       http://localhost:${LOCAL_HTTP_PORT}`);
  console.log(`[DEV-AUTH] Database:  127.0.0.1:${LOCAL_MONGO_PORT}/${LOCAL_DB_NAME} (persistent local RS)`);
  console.log('[DEV-AUTH] Atlas:     NOT CONNECTED (zero live Atlas writes)');
  console.log('[DEV-AUTH] Email:     Local capture inbox -> GET /api/dev/inbox (zero real emails)');
  console.log('[DEV-AUTH] Safety:    server/.env untouched (AUTH_ENABLED=false preserved)');
  console.log('===============================================================');

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    await new Promise((resolve) => server.close(resolve));
    await emailDispatcher.drain().catch(() => {});
    if (connection.readyState !== 0) {
      await connection.close().catch(() => {});
    }
    if (mongodProcess && mongodProcess.exitCode === null) {
      mongodProcess.kill('SIGTERM');
    }
    process.exit(0);
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  startLocalDevAuthServer().catch((err) => {
    console.error('[DEV-AUTH] Startup failed:', err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = {
  LOCAL_DB_NAME,
  LOCAL_RS_NAME,
  startLocalDevAuthServer,
};
