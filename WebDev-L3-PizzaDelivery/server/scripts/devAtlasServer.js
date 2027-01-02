const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const nodemailer = require('nodemailer');

// Strictly preserve non-automatic DDL globally (never auto-create collections or indexes).
mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const UserBase = require('../models/User');
const AuthTokenBase = require('../models/AuthToken');
const AuthSessionBase = require('../models/AuthSession');
const PizzaBase = require('../models/Pizza');
const IngredientBase = require('../models/Ingredient');
const StockMovementBase = require('../models/StockMovement');
const OrderBase = require('../models/Order');
const PaymentBase = require('../models/Payment');
const ReservationBase = require('../models/Reservation');
const { createApp } = require('../app');
const { ensureSrvDnsResolvers } = require('../config/db');
const { loadAuthConfig } = require('../config/auth');
const { loadEmailConfig } = require('../config/email');
const { buildSmtpTransportOptions, createEmailService } = require('../services/emailService');
const { createBoundedEmailDispatcher } = require('../utils/emailDispatcher');
const { APPROVED_ALL_SCHEMA_SPEC } = require('./provisionAllSchema');

const EXPECTED_ATLAS_HOST = 'pizzarushcluster.9hsb7kf.mongodb.net';
const EXPECTED_ATLAS_DB = 'pizza_rush';
const EXPECTED_FRONTEND_URL = 'http://localhost:5173';
const ATLAS_HTTP_PORT = Number(process.env.ATLAS_DEV_PORT || 5000);
const ATLAS_ENV_PATH = path.resolve(__dirname, '../.env.atlas');
const DEFAULT_ENV_PATH = path.resolve(__dirname, '../.env');
const ATLAS_JWT_SECRET_PATH = path.resolve(__dirname, '../.env.atlas.jwt');

const SMTP_ONLY_KEYS = Object.freeze([
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'SMTP_USER',
  'SMTP_PASS',
  'EMAIL_FROM',
  'FRONTEND_URL',
  'EMAIL_VERIFICATION_EXPIRES_MINUTES',
  'EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS',
  'PASSWORD_RESET_EXPIRES_MINUTES',
  'PASSWORD_RESET_COOLDOWN_SECONDS',
  'SMTP_CONNECTION_TIMEOUT_MS',
  'SMTP_GREETING_TIMEOUT_MS',
  'SMTP_SOCKET_TIMEOUT_MS',
]);

function redactSecrets(text) {
  return String(text || '').replace(/mongodb(\+srv)?:\/\/[^\s"'`]+/gi, '[REDACTED_MONGODB_URI]');
}

function isLoopbackHost(hostname) {
  const lower = String(hostname || '').toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1';
}

function parseCliFlags(argv = process.argv) {
  const allowed = new Set(['--real-gmail', '--verify-only']);
  const flags = argv.slice(2);
  for (const flag of flags) {
    if (!allowed.has(flag)) {
      throw new Error(`Unsupported CLI flag for devAtlasServer: ${flag}`);
    }
  }
  return {
    realGmail: flags.includes('--real-gmail'),
    verifyOnly: flags.includes('--verify-only'),
  };
}

function validateAtlasUri(rawUri) {
  const uri = String(rawUri || '').trim();
  if (!uri || uri.includes('<')) {
    throw new Error(
      'ATLAS_MONGODB_URI is missing or still contains placeholders in server/.env.atlas. Failing closed.'
    );
  }

  if (!uri.startsWith('mongodb+srv://')) {
    throw new Error(
      'Dedicated Atlas Cloud Mode requires a mongodb+srv:// URI (local fallback is strictly forbidden).'
    );
  }

  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('ATLAS_MONGODB_URI is not a valid URL. Failing closed.');
  }

  if (isLoopbackHost(parsed.hostname)) {
    throw new Error(
      'Dedicated Atlas Cloud Mode refuses loopback/local MongoDB hosts. Failing closed.'
    );
  }

  if (parsed.hostname !== EXPECTED_ATLAS_HOST) {
    throw new Error(
      `Dedicated Atlas Cloud Mode refuses unexpected host "${parsed.hostname}"; expected "${EXPECTED_ATLAS_HOST}".`
    );
  }

  const dbFromPath = parsed.pathname.replace(/^\/+/, '').split('/')[0];
  if (dbFromPath !== EXPECTED_ATLAS_DB) {
    throw new Error(
      `Dedicated Atlas Cloud Mode requires database "${EXPECTED_ATLAS_DB}" in URI; got "${dbFromPath || '(empty)'}".`
    );
  }

  return uri;
}

function loadAtlasEnvConfig(atlasEnvPath = ATLAS_ENV_PATH) {
  if (!fs.existsSync(atlasEnvPath)) {
    throw new Error(
      'server/.env.atlas was not found. Dedicated Atlas Cloud Mode fails closed without falling back to local MongoDB.'
    );
  }

  const parsed = dotenv.parse(fs.readFileSync(atlasEnvPath, 'utf8'));
  const uri = validateAtlasUri(parsed.ATLAS_MONGODB_URI);
  const configuredDb = String(parsed.ATLAS_DATABASE_NAME || EXPECTED_ATLAS_DB).trim();
  if (configuredDb !== EXPECTED_ATLAS_DB) {
    throw new Error(
      `ATLAS_DATABASE_NAME must be "${EXPECTED_ATLAS_DB}"; received "${configuredDb}".`
    );
  }

  if (parsed.DNS_SERVERS && !process.env.DNS_SERVERS) {
    process.env.DNS_SERVERS = String(parsed.DNS_SERVERS).trim();
  }

  return {
    uri,
    parsedEnv: parsed,
  };
}

/**
 * Loads Gmail SMTP settings for opt-in `npm run dev:atlas:gmail` strictly server-side.
 * Prefers values defined in `server/.env.atlas` and safely reads ONLY SMTP/email keys
 * from Git-ignored `server/.env` as a non-DB fallback—never reading MONGODB_URI,
 * AUTH_ENABLED, or EMAIL_ENABLED from `server/.env`. Fails closed if missing or insecure.
 */
function loadCloudGmailEmailConfig({ atlasParsedEnv = {}, fallbackEnvPath = DEFAULT_ENV_PATH } = {}) {
  const merged = {};

  if (fallbackEnvPath && fs.existsSync(fallbackEnvPath)) {
    const baseParsed = dotenv.parse(fs.readFileSync(fallbackEnvPath, 'utf8'));
    for (const key of SMTP_ONLY_KEYS) {
      if (baseParsed[key] !== undefined && String(baseParsed[key]).trim() !== '') {
        merged[key] = String(baseParsed[key]).trim();
      }
    }
  }

  // Values in server/.env.atlas override fallback SMTP values if non-placeholder.
  for (const key of SMTP_ONLY_KEYS) {
    const candidate = atlasParsedEnv[key];
    if (
      candidate !== undefined &&
      String(candidate).trim() !== '' &&
      !String(candidate).includes('<')
    ) {
      merged[key] = String(candidate).trim();
    }
  }

  const emailConfig = loadEmailConfig({
    ...merged,
    EMAIL_ENABLED: 'true',
    EMAIL_TRANSPORT: 'smtp',
    FRONTEND_URL: merged.FRONTEND_URL || EXPECTED_FRONTEND_URL,
    EMAIL_VERIFICATION_EXPIRES_MINUTES: merged.EMAIL_VERIFICATION_EXPIRES_MINUTES || '60',
    EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS:
      merged.EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS || '60',
    PASSWORD_RESET_EXPIRES_MINUTES: merged.PASSWORD_RESET_EXPIRES_MINUTES || '15',
    PASSWORD_RESET_COOLDOWN_SECONDS: merged.PASSWORD_RESET_COOLDOWN_SECONDS || '60',
  });

  if (!emailConfig.valid) {
    throw new Error(
      `Dedicated Atlas Gmail SMTP configuration is invalid: ${emailConfig.validationError}`
    );
  }

  if (emailConfig.smtp.host !== 'smtp.gmail.com') {
    throw new Error(
      `Dedicated Atlas Gmail profile requires SMTP_HOST=smtp.gmail.com; got "${emailConfig.smtp.host}".`
    );
  }

  if (!emailConfig.smtp.secure || emailConfig.smtp.port !== 465) {
    throw new Error(
      `Dedicated Atlas Gmail profile requires SMTP_SECURE=true on port 465 (strict TLS); got port=${emailConfig.smtp.port}, secure=${emailConfig.smtp.secure}.`
    );
  }

  if (!emailConfig.smtp.tls || emailConfig.smtp.tls.rejectUnauthorized !== true) {
    throw new Error('Strict TLS certificate verification (rejectUnauthorized=true) is mandatory.');
  }

  return emailConfig;
}

function createGuardedAtlasGmailTransport({
  transporter,
  emailConfig,
  allowedRecipient = null,
  maxEmails = null,
}) {
  const normalizedAllowed = allowedRecipient
    ? String(allowedRecipient).trim().toLowerCase()
    : null;
  const parsedMax =
    maxEmails !== null && maxEmails !== undefined && String(maxEmails).trim() !== ''
      ? Number(maxEmails)
      : null;

  if (parsedMax !== null && (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 10)) {
    throw new Error('ATLAS_GMAIL_MAX_EMAILS must be an integer between 1 and 10.');
  }

  let emailsSent = 0;
  let blockedAttempts = 0;
  const deliveries = [];

  return {
    getStatus() {
      return {
        mode: 'dedicated-atlas-cloud-gmail',
        host: emailConfig.smtp.host,
        port: emailConfig.smtp.port,
        secure: emailConfig.smtp.secure,
        tlsRejectUnauthorized: emailConfig.smtp.tls.rejectUnauthorized,
        sender: emailConfig.from,
        frontendUrl: emailConfig.frontendUrl,
        allowedRecipient: normalizedAllowed,
        maxEmails: parsedMax,
        emailsSent,
        remainingQuota: parsedMax !== null ? Math.max(0, parsedMax - emailsSent) : null,
        blockedAttempts,
        deliveries: deliveries.slice(),
      };
    },
    async verify() {
      return transporter.verify();
    },
    async sendMail(mailOptions) {
      const target = String((mailOptions && mailOptions.to) || '').trim().toLowerCase();
      if (normalizedAllowed && target !== normalizedAllowed) {
        blockedAttempts += 1;
        throw new Error(
          `Atlas Gmail guardrail blocked unapproved recipient "${target}". Only "${normalizedAllowed}" is allowed.`
        );
      }
      if (parsedMax !== null && emailsSent >= parsedMax) {
        blockedAttempts += 1;
        throw new Error(
          `Atlas Gmail guardrail reached approved message limit (${parsedMax} email(s) max).`
        );
      }

      const info = await transporter.sendMail(mailOptions);
      emailsSent += 1;
      const record = {
        index: emailsSent,
        subject: String((mailOptions && mailOptions.subject) || ''),
        to: target,
        sentAt: new Date().toISOString(),
        messageId: info && info.messageId ? String(info.messageId) : null,
        acceptedCount: Array.isArray(info && info.accepted) ? info.accepted.length : 0,
        rejectedCount: Array.isArray(info && info.rejected) ? info.rejected.length : 0,
      };
      deliveries.push(record);
      console.log(
        `[ATLAS-GMAIL] Real SMTP accepted (${emailsSent}/${parsedMax ?? 'unbounded'}) -> ${target} | subject="${record.subject}" | messageId=${record.messageId || 'n/a'}`
      );
      return info;
    },
  };
}

function getOrCreateAtlasJwtSecret(parsedEnv) {
  const fromEnvAtlas = String(parsedEnv.ATLAS_JWT_ACCESS_SECRET || '').trim();
  if (fromEnvAtlas.length >= 64 && !fromEnvAtlas.includes('<')) {
    return fromEnvAtlas;
  }

  if (fs.existsSync(ATLAS_JWT_SECRET_PATH)) {
    const existing = fs.readFileSync(ATLAS_JWT_SECRET_PATH, 'utf8').trim();
    if (existing.length >= 64) {
      return existing;
    }
  }

  // Dedicated cloud-only cryptographic signing key (completely isolated from local .local-dev-db/jwt.secret).
  const generated = crypto.randomBytes(64).toString('hex');
  fs.writeFileSync(ATLAS_JWT_SECRET_PATH, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
  return generated;
}

function bindDedicatedAtlasModels(connection) {
  if (!connection || typeof connection.model !== 'function') {
    throw new Error('A valid dedicated Mongoose connection is required to bind Atlas models.');
  }

  return {
    User: connection.model('User', UserBase.schema, UserBase.collection.collectionName),
    AuthToken: connection.model(
      'AuthToken',
      AuthTokenBase.schema,
      AuthTokenBase.collection.collectionName
    ),
    AuthSession: connection.model(
      'AuthSession',
      AuthSessionBase.schema,
      AuthSessionBase.collection.collectionName
    ),
    Pizza: connection.model('Pizza', PizzaBase.schema, PizzaBase.collection.collectionName),
    Ingredient: connection.model(
      'Ingredient',
      IngredientBase.schema,
      IngredientBase.collection.collectionName
    ),
    StockMovement: connection.model(
      'StockMovement',
      StockMovementBase.schema,
      StockMovementBase.collection.collectionName
    ),
    Order: connection.model('Order', OrderBase.schema, OrderBase.collection.collectionName),
    Payment: connection.model('Payment', PaymentBase.schema, PaymentBase.collection.collectionName),
    Reservation: connection.model(
      'Reservation',
      ReservationBase.schema,
      ReservationBase.collection.collectionName
    ),
  };
}

async function startDedicatedAtlasServer(options = {}) {
  const cli = parseCliFlags();
  const realGmailMode = options.realGmail !== undefined ? Boolean(options.realGmail) : cli.realGmail;
  const verifyOnly = options.verifyOnly !== undefined ? Boolean(options.verifyOnly) : cli.verifyOnly;

  const { uri, parsedEnv } = loadAtlasEnvConfig();

  // Safe application-scoped SRV DNS resolution (no Windows-wide DNS edits).
  ensureSrvDnsResolvers(uri);

  let connection = null;
  let pingLatencyMs = null;
  let existingCollectionsCount = 0;

  try {
    connection = await mongoose
      .createConnection(uri, {
        serverSelectionTimeoutMS: 10000,
        connectTimeoutMS: 10000,
        socketTimeoutMS: 45000,
        maxPoolSize: 10,
        tls: true,
        tlsAllowInvalidCertificates: false,
        autoCreate: false,
        autoIndex: false,
      })
      .asPromise();

    if (connection.name !== EXPECTED_ATLAS_DB) {
      throw new Error(
        `Connected to unexpected Atlas database "${connection.name}"; expected "${EXPECTED_ATLAS_DB}".`
      );
    }

    // Fail-closed verification: verify authenticated ping, least-privilege role, and 9 provisioned collections.
    const pingStart = Date.now();
    await connection.db.admin().command({ ping: 1 });
    pingLatencyMs = Date.now() - pingStart;

    const connStatus = await connection.db
      .admin()
      .command({ connectionStatus: 1, showPrivileges: false });
    const roles = (connStatus && connStatus.authInfo && connStatus.authInfo.authenticatedUserRoles) || [];
    const scopedOk =
      roles.length === 1 && roles[0].role === 'readWrite' && roles[0].db === EXPECTED_ATLAS_DB;
    if (!scopedOk) {
      throw new Error(
        'Atlas database user does not match required least-privilege role readWrite@pizza_rush. Failing closed.'
      );
    }

    const existingCols = new Set(
      (await connection.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
    );
    existingCollectionsCount = existingCols.size;
    const missingCols = APPROVED_ALL_SCHEMA_SPEC.map((s) => s.collectionName).filter(
      (name) => !existingCols.has(name)
    );
    if (missingCols.length > 0) {
      throw new Error(
        `Atlas schema incomplete (missing collections: ${missingCols.join(', ')}). Run controlled provisioning first.`
      );
    }
  } catch (err) {
    if (connection && connection.readyState !== 0) {
      await connection.close().catch(() => {});
    }
    throw err;
  }

  const atlasJwtSecret = getOrCreateAtlasJwtSecret(parsedEnv);
  const authConfig = loadAuthConfig({
    NODE_ENV: 'development',
    AUTH_ENABLED: 'true',
    JWT_ACCESS_SECRET: atlasJwtSecret,
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_ISSUER: 'pizza-rush',
    JWT_AUDIENCE: 'pizza-rush-api',
    SESSION_ABSOLUTE_DAYS: '7',
    SESSION_IDLE_HOURS: '24',
    REFRESH_COOKIE_NAME: 'pizza_rush_rt',
    REFRESH_COOKIE_SAMESITE: 'strict',
    // Scoped strictly to non-production loopback HTTP dev testing; server/.env remains untouched.
    COOKIE_ALLOW_INSECURE_HTTP: 'true',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173,http://127.0.0.1:5173',
  });

  if (!authConfig.valid) {
    await connection.close().catch(() => {});
    throw new Error(`Dedicated Atlas auth configuration invalid: ${authConfig.validationError}`);
  }

  let emailConfig;
  let smtpTransporter = null;
  let guardedGmailTransport = null;
  let smtpVerifyLatencyMs = null;

  if (realGmailMode) {
    try {
      emailConfig = loadCloudGmailEmailConfig({ atlasParsedEnv: parsedEnv });
      const rawTransporter = nodemailer.createTransport(buildSmtpTransportOptions(emailConfig));
      guardedGmailTransport = createGuardedAtlasGmailTransport({
        transporter: rawTransporter,
        emailConfig,
        allowedRecipient: process.env.ATLAS_GMAIL_ALLOWED_RECIPIENT || null,
        maxEmails: process.env.ATLAS_GMAIL_MAX_EMAILS || null,
      });
      smtpTransporter = guardedGmailTransport;
      const smtpStart = Date.now();
      await smtpTransporter.verify();
      smtpVerifyLatencyMs = Date.now() - smtpStart;
    } catch (err) {
      await connection.close().catch(() => {});
      throw err;
    }
  } else {
    // Default `npm run dev:atlas` keeps real SMTP email delivery DISABLED (fail-closed).
    emailConfig = loadEmailConfig({
      EMAIL_ENABLED: 'false',
      FRONTEND_URL: EXPECTED_FRONTEND_URL,
      EMAIL_VERIFICATION_EXPIRES_MINUTES: '60',
      EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS: '60',
      PASSWORD_RESET_EXPIRES_MINUTES: '15',
      PASSWORD_RESET_COOLDOWN_SECONDS: '60',
    });
  }

  if (verifyOnly) {
    await connection.close().catch(() => {});
    const summary = {
      status: 'PASS',
      mode: realGmailMode ? 'dedicated-atlas-cloud-gmail-verify-only' : 'dedicated-atlas-cloud-verify-only',
      emailSent: false,
      appliedWrites: false,
      atlas: {
        clusterHost: EXPECTED_ATLAS_HOST,
        database: EXPECTED_ATLAS_DB,
        pingOk: true,
        pingLatencyMs,
        scopedReadWritePizzaRushOnly: true,
        collectionsVerified: existingCollectionsCount,
        fallbackToLocalBlocked: true,
      },
      email: realGmailMode
        ? {
            enabled: true,
            transport: 'smtp',
            host: emailConfig.smtp.host,
            port: emailConfig.smtp.port,
            secure: emailConfig.smtp.secure,
            tlsRejectUnauthorized: emailConfig.smtp.tls.rejectUnauthorized,
            tlsMinVersion: emailConfig.smtp.tls.minVersion,
            sender: emailConfig.from,
            frontendUrl: emailConfig.frontendUrl,
            smtpVerified: true,
            smtpVerifyLatencyMs,
          }
        : {
            enabled: false,
            transport: 'disabled',
            frontendUrl: emailConfig.frontendUrl,
          },
      safety: {
        autoCreate: false,
        autoIndex: false,
        serverEnvUntouched: true,
      },
    };
    console.log(JSON.stringify(summary, null, 2));
    return summary;
  }

  const models = bindDedicatedAtlasModels(connection);

  const emailService = createEmailService({
    emailConfig,
    transport: realGmailMode ? smtpTransporter : null,
  });
  const emailDispatcher = createBoundedEmailDispatcher();

  const app = createApp({
    authConfig,
    emailConfig,
    models,
    emailService,
    emailDispatcher,
    mountExtraRoutes(expressApp) {
      if (realGmailMode && guardedGmailTransport) {
        expressApp.get('/api/atlas/gmail-status', (_req, res) => {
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
    },
    pingDb: async () => {
      if (connection.readyState !== 1 || !connection.db) {
        return {
          ok: false,
          status: 'disconnected',
          mode: 'dedicated-atlas-cloud',
          clusterHost: EXPECTED_ATLAS_HOST,
        };
      }
      const start = Date.now();
      try {
        await connection.db.admin().command({ ping: 1 });
        return {
          ok: true,
          status: 'connected',
          latencyMs: Date.now() - start,
          databaseName: connection.name,
          mode: 'dedicated-atlas-cloud',
          clusterHost: EXPECTED_ATLAS_HOST,
        };
      } catch {
        return {
          ok: false,
          status: 'error',
          mode: 'dedicated-atlas-cloud',
          clusterHost: EXPECTED_ATLAS_HOST,
        };
      }
    },
  });

  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(ATLAS_HTTP_PORT, '127.0.0.1', resolve);
  });

  console.log('===============================================================');
  console.log(
    realGmailMode
      ? '[ATLAS-GMAIL] PIZZA RUSH Dedicated Atlas Cloud + Gmail SMTP Backend'
      : '[ATLAS-CLOUD] PIZZA RUSH Dedicated Atlas Cloud Backend'
  );
  console.log(`[ATLAS-CLOUD] URL:       http://localhost:${ATLAS_HTTP_PORT} (loopback 127.0.0.1 only)`);
  console.log(`[ATLAS-CLOUD] Cluster:   ${EXPECTED_ATLAS_HOST} (M0 AWS Singapore, TLSv1.3)`);
  console.log(`[ATLAS-CLOUD] Database:  ${connection.name} (readWrite@pizza_rush verified)`);
  console.log('[ATLAS-CLOUD] Fallback:  DISABLED (never silently falls back to local MongoDB)');
  console.log('[ATLAS-CLOUD] Auth:      ENABLED (isolated cloud JWT secret, HttpOnly strict cookie)');
  if (realGmailMode) {
    const st = guardedGmailTransport.getStatus();
    console.log(
      `[ATLAS-CLOUD] Email:     GMAIL SMTP ENABLED (${emailConfig.smtp.host}:${emailConfig.smtp.port}, strict TLS verified in ${smtpVerifyLatencyMs}ms)`
    );
    console.log(`[ATLAS-CLOUD] Links:     ${emailConfig.frontendUrl}`);
    if (st.allowedRecipient || st.maxEmails !== null) {
      console.log(
        `[ATLAS-CLOUD] Guardrail: Recipient=${st.allowedRecipient || 'any'} | MaxEmails=${st.maxEmails ?? 'unbounded'}`
      );
    }
  } else {
    console.log('[ATLAS-CLOUD] Email:     DISABLED (no real SMTP sends until explicitly enabled)');
  }
  console.log('[ATLAS-CLOUD] Safety:    server/.env untouched (autoCreate=false, autoIndex=false)');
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
    process.exit(0);
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return { server, connection };
}

if (require.main === module) {
  startDedicatedAtlasServer().catch((err) => {
    console.error(
      `[ATLAS-CLOUD] Startup aborted (fail-closed): ${redactSecrets(err && err.message ? err.message : err)}`
    );
    process.exit(1);
  });
}

module.exports = {
  EXPECTED_ATLAS_HOST,
  EXPECTED_ATLAS_DB,
  EXPECTED_FRONTEND_URL,
  parseCliFlags,
  validateAtlasUri,
  loadCloudGmailEmailConfig,
  createGuardedAtlasGmailTransport,
  bindDedicatedAtlasModels,
  startDedicatedAtlasServer,
};
