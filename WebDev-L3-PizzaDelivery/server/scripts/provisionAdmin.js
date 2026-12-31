/**
 * PIZZA RUSH — Dedicated Secure Administrator Provisioning CLI (Phase 04, Step 21)
 *
 * Security invariants:
 * - CLI maintenance utility ONLY (never exposed as a public HTTP endpoint).
 * - Dry-run by default (--dry-run / --atlas-dry-run).
 * - Explicit apply modes: --apply (isolated local loopback only) or --atlas-apply
 *   (dedicated PizzaRushCluster / pizza_rush from server/.env.atlas with strict TLS).
 * - Passwords are NEVER accepted via CLI flags, env vars, or source defaults — collected
 *   exclusively via a private masked interactive terminal prompt (or programmatic test hook).
 * - Uses canonical OWASP scrypt password hashing (server/utils/password.js).
 * - Strictly forbids promoting any existing customer account to admin.
 * - Strictly prevents duplicate administrator accounts on retry (idempotent skip for same email;
 *   fails closed if a different admin already exists).
 * - Dispatches zero emails; preserves customer email-verification security completely.
 */

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const { ensureSrvDnsResolvers } = require('../config/db');
const { hashPassword } = require('../utils/password');
const UserBase = require('../models/User');
const {
  EXPECTED_ATLAS_HOST,
  EXPECTED_ATLAS_DB,
  sanitizeErrorText,
} = require('./provisionCatalogSchema');

mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const FORBIDDEN_SECRET_FLAGS = new Set([
  '--password',
  '-p',
  '--pass',
  '--passwd',
  '--secret',
  '--hash',
  '--password-hash',
  '--force',
  '--bypass',
  '--promote',
]);
const FORBIDDEN_LOCAL_DB_NAMES = new Set(['pizza_rush', 'admin', 'local', 'config']);

function maskEmail(email) {
  const norm = String(email || '').trim().toLowerCase();
  const atIdx = norm.indexOf('@');
  if (atIdx <= 1) return '***';
  return `${norm[0]}***${norm.slice(atIdx)}`;
}

function validateAdminInput({ fullName, email, password, confirmPassword }) {
  const cleanName = String(fullName || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const rawPass = String(password || '');
  const rawConfirm = confirmPassword !== undefined ? String(confirmPassword) : rawPass;

  if (cleanName.length < 2 || cleanName.length > 100) {
    throw new Error('Admin full name must be between 2 and 100 characters.');
  }
  if (!EMAIL_REGEX.test(cleanEmail) || cleanEmail.length > 254) {
    throw new Error('Admin email must be a valid email address.');
  }
  if (rawPass.length < 12 || rawPass.length > 128) {
    throw new Error('Administrator password must be between 12 and 128 characters long.');
  }
  if (
    !/[A-Z]/.test(rawPass) ||
    !/[a-z]/.test(rawPass) ||
    !/[0-9]/.test(rawPass) ||
    !/[^A-Za-z0-9]/.test(rawPass)
  ) {
    throw new Error(
      'Administrator password must include uppercase, lowercase, numeric, and special characters.'
    );
  }
  if (rawPass !== rawConfirm) {
    throw new Error('Administrator password confirmation does not match.');
  }

  return { fullName: cleanName, email: cleanEmail, password: rawPass };
}

function parseCliArgs(argv = process.argv.slice(2)) {
  const args = argv.filter((arg) => arg !== '--');
  let hasDryRun = false;
  let hasApply = false;
  let atlasDryRun = false;
  let atlasApply = false;
  let uri = null;
  let expectedDbName = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const flagName = arg.split('=')[0].toLowerCase();
    if (FORBIDDEN_SECRET_FLAGS.has(flagName)) {
      throw new Error(
        `Safety guard: flag "${flagName}" is strictly forbidden. Passwords must be entered privately via interactive masked prompt and customer promotion/force flags are prohibited.`
      );
    }
    if (arg === '--dry-run') {
      hasDryRun = true;
    } else if (arg === '--apply') {
      hasApply = true;
    } else if (arg === '--atlas-dry-run') {
      atlasDryRun = true;
    } else if (arg === '--atlas-apply') {
      atlasApply = true;
    } else if (arg === '--uri' && i + 1 < args.length) {
      uri = String(args[i + 1]).trim();
      i += 1;
    } else if (arg === '--db' && i + 1 < args.length) {
      expectedDbName = String(args[i + 1]).trim();
      i += 1;
    } else {
      throw new Error(`Unsupported CLI argument: ${arg}`);
    }
  }

  if (hasDryRun && hasApply) {
    throw new Error('Contradictory arguments: cannot combine --dry-run and --apply.');
  }
  if (atlasDryRun && (hasApply || atlasApply)) {
    throw new Error('Safety guard: --atlas-dry-run is strictly read-only.');
  }
  if (hasDryRun && atlasApply) {
    throw new Error('Contradictory arguments: cannot combine --dry-run and --atlas-apply.');
  }
  if (hasApply && atlasApply) {
    throw new Error('Contradictory arguments: cannot combine local --apply and --atlas-apply.');
  }
  if ((atlasDryRun || atlasApply) && uri) {
    throw new Error(
      'Safety guard: Atlas modes must read ATLAS_MONGODB_URI privately from server/.env.atlas and cannot accept --uri on CLI.'
    );
  }

  return {
    mode: atlasApply || hasApply ? 'apply' : 'dry-run',
    atlasDryRun,
    atlasApply,
    uri,
    expectedDbName,
  };
}

function validateAdminTargetUri({
  uri,
  expectedDbName = null,
  atlasDryRun = false,
  atlasApply = false,
}) {
  const trimmed = String(uri || '').trim();
  if (!trimmed || trimmed.includes('<')) {
    throw new Error('Target MongoDB URI is missing or contains placeholders. Failing closed.');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Target MongoDB URI is not a valid URL. Failing closed.');
  }

  const dbName = parsed.pathname.replace(/^\/+/, '').split('/')[0];
  if (!dbName) {
    throw new Error('Target URI must explicitly specify a database name. Failing closed.');
  }

  const isSrv = trimmed.startsWith('mongodb+srv://');

  if (atlasDryRun || atlasApply) {
    if (!isSrv || parsed.hostname !== EXPECTED_ATLAS_HOST || dbName !== EXPECTED_ATLAS_DB) {
      throw new Error(
        `Safety guard: refusing Atlas admin provisioning on unexpected target (expected dedicated PizzaRushCluster / ${EXPECTED_ATLAS_DB}).`
      );
    }
    if (expectedDbName && expectedDbName !== EXPECTED_ATLAS_DB) {
      throw new Error(
        `Database target mismatch: expected "${EXPECTED_ATLAS_DB}", got "${expectedDbName}".`
      );
    }
    return {
      uri: trimmed,
      dbName,
      targetType: atlasApply ? 'dedicated-atlas-apply' : 'dedicated-atlas-readonly',
    };
  }

  if (isSrv) {
    throw new Error(
      'Safety guard: mongodb+srv:// Atlas targets require explicit --atlas-dry-run or --atlas-apply mode.'
    );
  }

  const isLoopback =
    parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1';
  if (!isLoopback) {
    throw new Error(`Safety guard: refusing non-loopback host "${parsed.hostname}".`);
  }
  if (FORBIDDEN_LOCAL_DB_NAMES.has(dbName)) {
    throw new Error(`Safety guard: refusing reserved or live database name "${dbName}" on loopback.`);
  }
  if (expectedDbName && dbName !== expectedDbName) {
    throw new Error(`Database target mismatch: URI specifies "${dbName}", expected "${expectedDbName}".`);
  }

  return { uri: trimmed, dbName, targetType: 'local-loopback' };
}

function loadPrivateAtlasUri(atlasEnvPath = path.resolve(__dirname, '../.env.atlas')) {
  if (!fs.existsSync(atlasEnvPath)) {
    throw new Error('server/.env.atlas not found. Failing closed without local fallback.');
  }
  const parsed = dotenv.parse(fs.readFileSync(atlasEnvPath, 'utf8'));
  const rawUri = String(parsed.ATLAS_MONGODB_URI || '').trim();
  if (!rawUri || rawUri.includes('<')) {
    throw new Error('ATLAS_MONGODB_URI in server/.env.atlas is missing or contains placeholders.');
  }
  return rawUri;
}

function askVisibleLine(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function askMaskedPassword(promptText) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(
        new Error(
          'Interactive TTY terminal is required for private masked password entry. Refusing non-interactive password input.'
        )
      );
      return;
    }

    process.stdout.write(promptText);
    const stdin = process.stdin;
    const wasRaw = Boolean(stdin.isRaw);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let buffer = '';

    function finish(err, value) {
      stdin.removeListener('data', onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      process.stdout.write('\n');
      if (err) reject(err);
      else resolve(value);
    }

    function onData(chunk) {
      for (const ch of chunk) {
        if (ch === '\u0003') {
          finish(new Error('Administrator provisioning cancelled by operator.'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          finish(null, buffer);
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1);
            process.stdout.write('\b \b');
          }
          continue;
        }
        buffer += ch;
        process.stdout.write('*');
      }
    }

    stdin.on('data', onData);
  });
}

async function promptPrivateAdminInput() {
  const fullName = await askVisibleLine('Administrator Full Name: ');
  const email = await askVisibleLine('Administrator Email Address (separate from customer account): ');
  const password = await askMaskedPassword('Administrator Password (min 12 chars, strong, hidden): ');
  const confirmPassword = await askMaskedPassword('Confirm Administrator Password (hidden): ');
  return { fullName, email, password, confirmPassword };
}

async function runProvisionAdmin({
  mode = 'dry-run',
  atlasDryRun = false,
  atlasApply = false,
  uri = null,
  expectedDbName = null,
  atlasEnvPath = path.resolve(__dirname, '../.env.atlas'),
  credentialProvider = null,
} = {}) {
  const isAtlas = Boolean(atlasDryRun || atlasApply);
  let resolvedUri = uri || '';
  if (isAtlas) {
    resolvedUri = resolvedUri || loadPrivateAtlasUri(atlasEnvPath);
  } else {
    resolvedUri = resolvedUri || process.env.ADMIN_PROVISION_URI || '';
  }

  const target = validateAdminTargetUri({
    uri: resolvedUri,
    expectedDbName,
    atlasDryRun,
    atlasApply,
  });

  if (isAtlas) {
    ensureSrvDnsResolvers(target.uri);
  }

  const conn = await mongoose
    .createConnection(target.uri, {
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000,
      autoCreate: false,
      autoIndex: false,
      ...(isAtlas ? { tls: true, tlsAllowInvalidCertificates: false } : {}),
    })
    .asPromise();

  try {
    if (conn.name !== target.dbName) {
      throw new Error(`Connected to unexpected database "${conn.name}"; expected "${target.dbName}".`);
    }

    const db = conn.db;
    const cols = new Set(
      (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
    );
    if (!cols.has('users')) {
      throw new Error('Required collection "users" does not exist. Provision auth schema first.');
    }

    const UserModel = conn.model('User', UserBase.schema);
    const [existingAdminsCount, existingCustomersCount] = await Promise.all([
      UserModel.countDocuments({ role: 'admin' }),
      UserModel.countDocuments({ role: 'customer' }),
    ]);

    if (mode === 'dry-run') {
      return {
        status: 'PASS',
        mode: 'dry-run',
        targetType: target.targetType,
        database: conn.name,
        appliedWrites: false,
        emailsSent: 0,
        existingRoleCounts: {
          admin: existingAdminsCount,
          customer: existingCustomersCount,
        },
        safeguards: {
          customerPromotionBlocked: true,
          duplicateAdminBlocked: true,
          maskedPasswordPromptRequired: true,
          emailDispatchDisabled: true,
        },
      };
    }

    if (
      atlasDryRun ||
      (target.targetType !== 'local-loopback' &&
        target.targetType !== 'dedicated-atlas-apply')
    ) {
      throw new Error('Safety violation: refusing apply mode on unauthorized target.');
    }

    const provider =
      typeof credentialProvider === 'function' ? credentialProvider : promptPrivateAdminInput;
    const rawCreds = await provider();
    const validated = validateAdminInput(rawCreds);

    // Check existing account with this exact email
    const existingByEmail = await UserModel.findOne({ email: validated.email }).lean();
    if (existingByEmail) {
      if (existingByEmail.role !== 'admin') {
        throw new Error(
          'CUSTOMER_PROMOTION_FORBIDDEN: An account with this email already exists as a customer. Promoting an existing customer account to administrator is strictly prohibited.'
        );
      }
      // Idempotent retry for the same already-provisioned admin account (zero mutations)
      return {
        status: 'PASS',
        mode: 'apply',
        targetType: target.targetType,
        database: conn.name,
        appliedWrites: false,
        alreadyExists: true,
        emailsSent: 0,
        adminSummary: {
          maskedEmail: maskEmail(existingByEmail.email),
          role: existingByEmail.role,
          accountStatus: existingByEmail.accountStatus,
          isEmailVerified: Boolean(existingByEmail.isEmailVerified),
        },
        existingRoleCounts: {
          admin: existingAdminsCount,
          customer: existingCustomersCount,
        },
      };
    }

    // Single dedicated administrator guard
    if (existingAdminsCount > 0) {
      throw new Error(
        `ADMIN_ALREADY_EXISTS: Found ${existingAdminsCount} existing administrator account(s). Refusing to create a duplicate administrator.`
      );
    }

    const passwordHash = await hashPassword(validated.password);
    const verifiedNow = new Date();

    const created = await UserModel.create({
      fullName: validated.fullName,
      email: validated.email,
      passwordHash,
      role: 'admin',
      isEmailVerified: true,
      emailVerifiedAt: verifiedNow,
      accountStatus: 'active',
      credentialVersion: 0,
    });

    const [adminsAfter, customersAfter] = await Promise.all([
      UserModel.countDocuments({ role: 'admin' }),
      UserModel.countDocuments({ role: 'customer' }),
    ]);

    return {
      status: 'PASS',
      mode: 'apply',
      targetType: target.targetType,
      database: conn.name,
      appliedWrites: true,
      alreadyExists: false,
      emailsSent: 0,
      verificationProcedure: 'trusted-admin-cli-bootstrap-verification',
      adminSummary: {
        maskedEmail: maskEmail(created.email),
        role: created.role,
        accountStatus: created.accountStatus,
        isEmailVerified: Boolean(created.isEmailVerified),
        credentialVersion: created.credentialVersion,
      },
      roleCountsAfter: {
        admin: adminsAfter,
        customer: customersAfter,
      },
    };
  } finally {
    if (conn.readyState !== 0) {
      await conn.close().catch(() => {});
    }
  }
}

if (require.main === module) {
  (async () => {
    const cli = parseCliArgs(process.argv.slice(2));
    const result = await runProvisionAdmin(cli);
    console.log(JSON.stringify(result, null, 2));
  })().catch((err) => {
    console.error(
      JSON.stringify({
        status: 'FAIL',
        appliedWrites: false,
        emailsSent: 0,
        error: sanitizeErrorText(err.message),
      })
    );
    process.exit(1);
  });
}

module.exports = {
  maskEmail,
  validateAdminInput,
  parseCliArgs,
  validateAdminTargetUri,
  runProvisionAdmin,
};
