const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const nodemailer = require('nodemailer');

// Preserve strict non-automatic DDL globally.
mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const UserBase = require('../models/User');
const AuthTokenBase = require('../models/AuthToken');
const AuthSessionBase = require('../models/AuthSession');
const PizzaBase = require('../models/Pizza');
const IngredientBase = require('../models/Ingredient');
const StockMovementBase = require('../models/StockMovement');
const { createApp } = require('../app');
const { loadAuthConfig } = require('../config/auth');
const { loadEmailConfig } = require('../config/email');
const { buildSmtpTransportOptions, createEmailService } = require('../services/emailService');
const { createBoundedEmailDispatcher } = require('../utils/emailDispatcher');
const { APPROVED_AUTH_SCHEMA_SPEC } = require('./provisionAuthSchema');

const DEFAULT_MAX_GMAIL_EMAILS = 1;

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

function createGuardedRealGmailTransport({
  emailConfig,
  approvedRecipient = process.env.DEV_GMAIL_ALLOWED_RECIPIENT || '',
  maxEmails = DEFAULT_MAX_GMAIL_EMAILS,
}) {
  const allowedEmail = String(approvedRecipient || '').trim().toLowerCase();
  if (!allowedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(allowedEmail)) {
    throw new Error(
      'DEV_GMAIL_ALLOWED_RECIPIENT env var with a valid approved recipient email is required for --real-gmail mode.'
    );
  }

  const parsedLimit = Number(maxEmails);
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 5) {
    throw new Error('DEV_GMAIL_MAX_EMAILS must be an integer between 1 and 5.');
  }

  const realTransporter = nodemailer.createTransport(buildSmtpTransportOptions(emailConfig));
  let emailsSent = 0;
  let lastDelivery = null;

  return {
    getStatus() {
      return {
        mode: 'real-gmail-smtp',
        host: emailConfig.smtp.host,
        port: emailConfig.smtp.port,
        secure: emailConfig.smtp.secure,
        tlsRejectUnauthorized: true,
        sender: emailConfig.from,
        approvedRecipient: allowedEmail,
        emailsSent,
        maxEmails: parsedLimit,
        remainingQuota: Math.max(0, parsedLimit - emailsSent),
        lastDelivery,
      };
    },
    async verify() {
      return realTransporter.verify();
    },
    async sendMail(mailOptions) {
      const target = String((mailOptions && mailOptions.to) || '').trim().toLowerCase();
      if (target !== allowedEmail) {
        throw new Error(
          `Real Gmail dev guardrail blocked recipient "${target}". Only "${allowedEmail}" is approved.`
        );
      }
      if (emailsSent >= parsedLimit) {
        throw new Error(
          `Real Gmail dev guardrail reached the approved single-test limit (${parsedLimit} email).`
        );
      }

      const info = await realTransporter.sendMail(mailOptions);
      emailsSent += 1;
      lastDelivery = {
        subject: String((mailOptions && mailOptions.subject) || ''),
        to: allowedEmail,
        sentAt: new Date().toISOString(),
        messageId: info && info.messageId ? String(info.messageId) : null,
        acceptedCount: Array.isArray(info && info.accepted) ? info.accepted.length : 0,
        rejectedCount: Array.isArray(info && info.rejected) ? info.rejected.length : 0,
      };
      console.log(
        `[DEV-GMAIL] Real SMTP email accepted (${emailsSent}/${parsedLimit}) -> ${allowedEmail} | subject="${lastDelivery.subject}" | messageId=${lastDelivery.messageId || 'n/a'}`
      );
      return info;
    },
  };
}

async function startLocalDevAuthServer(options = {}) {
  const realGmailMode = Boolean(
    options.realGmail || process.argv.includes('--real-gmail')
  );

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
  const PizzaModel = connection.model('Pizza', PizzaBase.schema);
  const IngredientModel = connection.model('Ingredient', IngredientBase.schema);
  const StockMovementModel = connection.model('StockMovement', StockMovementBase.schema);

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

  let emailConfig;
  let captureTransport = null;
  let guardedGmailTransport = null;
  let smtpVerifyLatencyMs = null;

  if (realGmailMode) {
    // Read existing SMTP config from server/.env strictly process-locally without modifying .env
    const envPath = path.resolve(__dirname, '../.env');
    if (!fs.existsSync(envPath)) {
      throw new Error('server/.env not found; required for existing Gmail SMTP credentials.');
    }
    const parsedEnv = dotenv.parse(fs.readFileSync(envPath, 'utf8'));
    emailConfig = loadEmailConfig({
      ...parsedEnv,
      EMAIL_ENABLED: 'true',
      EMAIL_TRANSPORT: 'smtp',
      FRONTEND_URL: 'http://localhost:5173',
      EMAIL_VERIFICATION_EXPIRES_MINUTES: parsedEnv.EMAIL_VERIFICATION_EXPIRES_MINUTES || '60',
      EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS:
        parsedEnv.EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS || '60',
      PASSWORD_RESET_EXPIRES_MINUTES: parsedEnv.PASSWORD_RESET_EXPIRES_MINUTES || '15',
      PASSWORD_RESET_COOLDOWN_SECONDS: parsedEnv.PASSWORD_RESET_COOLDOWN_SECONDS || '60',
    });

    if (!emailConfig.valid) {
      throw new Error(`Real Gmail SMTP config invalid: ${emailConfig.validationError}`);
    }
    if (emailConfig.smtp.host !== 'smtp.gmail.com' || !emailConfig.smtp.secure) {
      throw new Error('Real Gmail mode requires smtp.gmail.com with secure TLS (port 465).');
    }

    guardedGmailTransport = createGuardedRealGmailTransport({
      emailConfig,
      approvedRecipient: process.env.DEV_GMAIL_ALLOWED_RECIPIENT || '',
      maxEmails: Number(process.env.DEV_GMAIL_MAX_EMAILS || DEFAULT_MAX_GMAIL_EMAILS),
    });

    const verifyStart = Date.now();
    await guardedGmailTransport.verify();
    smtpVerifyLatencyMs = Date.now() - verifyStart;
  } else {
    emailConfig = loadEmailConfig({
      EMAIL_ENABLED: 'false',
      FRONTEND_URL: 'http://localhost:5173',
      EMAIL_VERIFICATION_EXPIRES_MINUTES: '60',
      EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS: '5',
      PASSWORD_RESET_EXPIRES_MINUTES: '15',
      PASSWORD_RESET_COOLDOWN_SECONDS: '5',
    });
    captureTransport = createLocalEmailCaptureTransport();
  }

  const emailService = createEmailService({
    emailConfig,
    transport: realGmailMode ? guardedGmailTransport : captureTransport,
  });
  const emailDispatcher = createBoundedEmailDispatcher();

  const app = createApp({
    authConfig,
    emailConfig,
    models: {
      User: UserModel,
      AuthToken: AuthTokenModel,
      AuthSession: AuthSessionModel,
      Pizza: PizzaModel,
      Ingredient: IngredientModel,
      StockMovement: StockMovementModel,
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

      // Guarded real-Gmail status endpoint (sanitized telemetry only, zero tokens/secrets)
      if (realGmailMode && guardedGmailTransport) {
        expressApp.get('/api/dev/gmail-status', (_req, res) => {
          res.setHeader('Cache-Control', 'no-store');
          res.status(200).json({
            success: true,
            data: {
              ...guardedGmailTransport.getStatus(),
              smtpVerifiedAtStartup: true,
              smtpVerifyLatencyMs,
            },
          });
        });
      }

      // Strictly local-dev email capture viewer (disabled in --real-gmail mode & never in server.js)
      if (!realGmailMode && captureTransport) {
        expressApp.get('/api/dev/inbox', (_req, res) => {
          res.setHeader('Cache-Control', 'no-store');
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

        // Human-friendly loopback-only browser mailbox UI for local auth testing
        expressApp.get('/dev/mailbox', (_req, res) => {
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('Content-Type', 'text/html; charset=utf-8');

          const escapeHtml = (str) =>
            String(str || '')
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;')
              .replace(/'/g, '&#39;');

          const messages = captureTransport.getMessages();
          const latestByRecipient = new Set();

          const cardsHtml =
            messages.length === 0
              ? '<div class="empty">No captured local emails yet. Register or request a password reset on <a href="http://localhost:5173/register">http://localhost:5173/register</a>.</div>'
              : messages
                  .map((msg) => {
                    const key = `${String(msg.to || '').toLowerCase()}::${String(msg.subject || '').toLowerCase()}`;
                    const isLatestForKey = !latestByRecipient.has(key);
                    latestByRecipient.add(key);

                    const isVerify = /verify/i.test(msg.subject || '');
                    const isReset = /reset/i.test(msg.subject || '');
                    const ctaLabel = isVerify
                      ? 'Open Verification Link'
                      : isReset
                        ? 'Open Password Reset Link'
                        : 'Open Action Link';

                    const statusBadge = msg.actionUrl
                      ? isLatestForKey
                        ? '<span class="badge badge-latest">Latest Active Link</span>'
                        : '<span class="badge badge-old">Superseded (Older)</span>'
                      : '<span class="badge badge-info">Notification</span>';

                    const actionHtml = msg.actionUrl
                      ? `<a class="btn ${isLatestForKey ? 'btn-primary' : 'btn-muted'}" href="${escapeHtml(msg.actionUrl)}">${ctaLabel} &rarr;</a>`
                      : '<span class="note">Informational email (no action token).</span>';

                    return `<article class="card">
                    <div class="card-top">
                      <div>
                        <div class="subject">${escapeHtml(msg.subject)}</div>
                        <div class="meta">To: <strong>${escapeHtml(msg.to)}</strong> &bull; ${escapeHtml(msg.createdAt)}</div>
                      </div>
                      ${statusBadge}
                    </div>
                    <div class="card-actions">${actionHtml}</div>
                  </article>`;
                  })
                  .join('');

          res.status(200).send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>PIZZA RUSH — Local Development Mailbox</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; background: #080808; color: #fff5e6; line-height: 1.5; }
    .wrap { max-width: 820px; margin: 0 auto; padding: 36px 20px 64px; }
    .eyebrow { color: #ff6500; font-size: 12px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; }
    h1 { margin: 6px 0 10px; font-size: 28px; }
    .sub { color: #b0a89f; font-size: 14px; margin-bottom: 24px; }
    .bar { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 24px; }
    .card { background: #141414; border: 1px solid rgba(255,245,230,0.12); border-radius: 14px; padding: 18px 20px; margin-bottom: 14px; }
    .card-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
    .subject { font-size: 17px; font-weight: 700; color: #fff5e6; }
    .meta { font-size: 13px; color: #b0a89f; margin-top: 4px; }
    .card-actions { margin-top: 14px; padding-top: 12px; border-top: 1px solid rgba(255,245,230,0.08); }
    .btn { display: inline-block; padding: 9px 18px; border-radius: 999px; text-decoration: none; font-weight: 700; font-size: 13px; }
    .btn-primary { background: linear-gradient(135deg,#d71920,#ff6500); color: #fff; }
    .btn-muted { background: #222; color: #b0a89f; border: 1px solid rgba(255,245,230,0.16); }
    .btn-ghost { background: transparent; color: #ffb547; border: 1px solid rgba(255,181,71,0.35); }
    .badge { padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; }
    .badge-latest { background: rgba(34,197,94,0.15); color: #6ee7b7; border: 1px solid rgba(34,197,94,0.4); }
    .badge-old { background: rgba(255,181,71,0.12); color: #ffb547; border: 1px solid rgba(255,181,71,0.35); }
    .badge-info { background: rgba(59,130,246,0.14); color: #93c5fd; border: 1px solid rgba(59,130,246,0.35); }
    .note { font-size: 13px; color: #b0a89f; }
    .empty { padding: 28px; text-align: center; background: #141414; border: 1px dashed rgba(255,245,230,0.2); border-radius: 14px; color: #b0a89f; }
    a { color: #ffb547; }
  </style>
</head>
<body>
  <main class="wrap">
    <div class="eyebrow">PIZZA RUSH &bull; Local Dev Mode (Zero Real Emails Sent)</div>
    <h1>Local Email Verification Mailbox</h1>
    <p class="sub">Emails triggered in <code>npm run dev:auth</code> mode are safely captured here instead of being sent via Gmail SMTP. Click the <strong>Latest Active Link</strong> for your account to open the verification or password-reset screen on <code>http://localhost:5173</code>.</p>
    <div class="bar">
      <a class="btn btn-ghost" href="/dev/mailbox">Refresh Mailbox</a>
      <a class="btn btn-muted" href="http://localhost:5173/register">Register</a>
      <a class="btn btn-muted" href="http://localhost:5173/login">Sign In</a>
      <a class="btn btn-muted" href="http://localhost:5173/">Customer Website</a>
    </div>
    ${cardsHtml}
  </main>
</body>
</html>`);
        });
      }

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
  console.log(`[DEV-AUTH] URL:       http://localhost:${LOCAL_HTTP_PORT} (loopback 127.0.0.1 only)`);
  console.log(`[DEV-AUTH] Database:  127.0.0.1:${LOCAL_MONGO_PORT}/${LOCAL_DB_NAME} (persistent local RS)`);
  console.log('[DEV-AUTH] Atlas:     NOT CONNECTED (zero live Atlas writes)');
  if (realGmailMode && guardedGmailTransport) {
    const st = guardedGmailTransport.getStatus();
    console.log(`[DEV-AUTH] Email:     REAL GMAIL SMTP (${st.host}:${st.port}, TLS verified in ${smtpVerifyLatencyMs}ms)`);
    console.log(`[DEV-AUTH] Guardrail: Recipient=${st.approvedRecipient} | MaxEmails=${st.maxEmails}`);
  } else {
    console.log(`[DEV-AUTH] Mailbox:   http://localhost:${LOCAL_HTTP_PORT}/dev/mailbox (JSON: /api/dev/inbox)`);
  }
  console.log('[DEV-AUTH] Safety:    server/.env untouched (AUTH_ENABLED=false, EMAIL_ENABLED=false preserved)');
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
