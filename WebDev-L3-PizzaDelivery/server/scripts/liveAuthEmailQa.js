const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const readline = require('node:readline');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

// Strict non-automatic DDL globally before loading models.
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
const { hashToken } = require('../utils/token');
const {
  DEFAULT_TARGET_DATABASE,
  APPROVED_COLLECTION_ALLOWLIST,
  APPROVED_AUTH_SCHEMA_SPEC,
  EXPECTED_APP_INDEX_COUNT,
  EXPECTED_DEFAULT_ID_INDEX_COUNT,
  EXPECTED_TOTAL_INDEX_COUNT,
  validateSchemasAgainstApprovedSpec,
  classifyExistingIndex,
  validateUriTlsSecurity,
  sanitizeErrorText,
} = require('./provisionAuthSchema');
const dns = require('node:dns');
const tls = require('node:tls');

const APPROVED_TEST_EMAIL = 'pizzarush.notifications+qa14c@gmail.com';
const TEST_FULL_NAME = 'Pizza Rush QA14C Customer';
const TRUSTED_ORIGIN = 'http://localhost:5173';
const COOKIE_NAME = 'pizza_rush_rt';

function parseCliArgs(argv = []) {
  let sawPreflight = false;
  let sawExecuteLive = false;
  let confirmedMailbox = null;

  for (const arg of argv) {
    if (arg === '--') {
      continue;
    }
    if (arg === '--preflight') {
      sawPreflight = true;
    } else if (arg === '--execute-live') {
      sawExecuteLive = true;
    } else if (arg.startsWith('--confirm-mailbox=')) {
      confirmedMailbox = arg.slice('--confirm-mailbox='.length).trim().toLowerCase();
    } else if (
      arg.startsWith('--token') ||
      arg.startsWith('--password') ||
      arg.startsWith('--secret')
    ) {
      throw new Error(
        'Passing tokens, passwords, or secrets via command-line arguments is strictly prohibited.'
      );
    } else {
      throw new Error(
        `Unsupported argument "${arg}". Allowed flags: --preflight (default), --execute-live, --confirm-mailbox=<approved-email>.`
      );
    }
  }

  if (sawPreflight && sawExecuteLive) {
    throw new Error(
      'Contradictory arguments: --preflight and --execute-live cannot be combined.'
    );
  }

  if (sawExecuteLive && !confirmedMailbox) {
    throw new Error(
      `Explicit mailbox ownership confirmation is required for live execution. Pass --confirm-mailbox=${APPROVED_TEST_EMAIL}.`
    );
  }

  if (confirmedMailbox && !sawExecuteLive) {
    throw new Error('--confirm-mailbox may only be provided together with --execute-live.');
  }

  return {
    mode: sawExecuteLive ? 'execute-live' : 'preflight',
    executeLive: sawExecuteLive,
    preflightOnly: !sawExecuteLive,
    confirmedMailbox,
  };
}

function normalizeGmailBase(email) {
  if (typeof email !== 'string') return '';
  const trimmed = email.trim().toLowerCase();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0) return '';
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  const baseLocal = local.includes('+') ? local.slice(0, local.indexOf('+')) : local;
  return `${baseLocal}@${domain}`;
}

function validateApprovedTestMailbox(candidateEmail, smtpUser, expectedApprovedEmail = APPROVED_TEST_EMAIL) {
  const normalizedCandidate = String(candidateEmail || '').trim().toLowerCase();
  const normalizedExpected = String(expectedApprovedEmail || '').trim().toLowerCase();
  const normalizedSmtpUser = String(smtpUser || '').trim().toLowerCase();

  if (!normalizedCandidate || normalizedCandidate !== normalizedExpected) {
    return {
      valid: false,
      reason: `Unapproved test mailbox "${normalizedCandidate || '(empty)'}". Only "${normalizedExpected}" is permitted.`,
    };
  }

  if (!normalizedSmtpUser) {
    return {
      valid: false,
      reason: 'Authenticated SMTP_USER mailbox is required to verify test mailbox ownership.',
    };
  }

  if (normalizeGmailBase(normalizedCandidate) !== normalizeGmailBase(normalizedSmtpUser)) {
    return {
      valid: false,
      reason: `Test mailbox "${normalizedCandidate}" does not belong to the authenticated SMTP_USER base mailbox.`,
    };
  }

  return {
    valid: true,
    email: normalizedCandidate,
  };
}

function generateTemporaryPassword(prefix = 'Qa14c') {
  return `${prefix}!A9#${crypto.randomBytes(12).toString('hex')}z`;
}

const RAW_HEX_TOKEN_REGEX = /^[a-f0-9]{64}$/i;

function stripTerminalEscapeSequences(input) {
  return String(input || '')
    // Strip ANSI CSI sequences including Windows Terminal bracketed-paste markers (\x1b[200~ / \x1b[201~).
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    // Strip remaining ASCII control chars while preserving CR/LF/TAB for whitespace normalization.
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

function isValidRawHexToken(token) {
  return typeof token === 'string' && RAW_HEX_TOKEN_REGEX.test(token.trim());
}

function safeDecodeURIComponent(value, maxPasses = 2) {
  let current = String(value || '');
  for (let i = 0; i < maxPasses; i += 1) {
    try {
      const decoded = decodeURIComponent(current);
      if (decoded === current) break;
      current = decoded;
    } catch {
      break;
    }
  }
  return current;
}

function extractTokenInput(rawInput) {
  const sanitized = stripTerminalEscapeSequences(rawInput);
  const cleaned = sanitized.trim();
  if (!cleaned) {
    return '';
  }

  // Build candidate strings starting with the raw input plus any unwrapped Gmail/Google redirect target (?q=...).
  const candidates = [cleaned];
  const compactForUrl = cleaned.replace(/[\r\n\t]+/g, '').replace(/^[<("'\s]+|[>)"'\s.,;]+$/g, '');
  if (compactForUrl && compactForUrl !== cleaned) {
    candidates.push(compactForUrl);
  }

  const urlMatch = compactForUrl.match(/https?:\/\/[^\s<>"']+/i);
  if (urlMatch) {
    try {
      const parsed = new URL(urlMatch[0]);
      for (const paramName of ['q', 'url', 'u', 'target']) {
        const paramVal = parsed.searchParams.get(paramName);
        if (paramVal) {
          candidates.push(paramVal);
          const decoded = safeDecodeURIComponent(paramVal, 2);
          if (decoded !== paramVal) {
            candidates.push(decoded);
          }
        }
      }
    } catch {
      // Fall through to regex extraction below
    }
  }

  // 1. Prefer exact 64-char hex token after #token=, ?token=, &token=, or percent-encoded %23token%3D (tolerating line wraps).
  for (const candidate of candidates) {
    const decodedCandidate = safeDecodeURIComponent(candidate, 2);
    for (const source of [candidate, decodedCandidate]) {
      const wrappedHexMatch = source.match(/(?:#|\?|&)token=([a-f0-9\s]{64,160})/i);
      if (wrappedHexMatch && wrappedHexMatch[1]) {
        const compactHex = wrappedHexMatch[1].replace(/\s+/g, '');
        if (compactHex.length >= 64 && RAW_HEX_TOKEN_REGEX.test(compactHex.slice(0, 64))) {
          return compactHex.slice(0, 64).toLowerCase();
        }
      }
    }
  }

  // 2. Fallback extraction for non-64-char #token= values (strips enclosing punctuation/delimiters).
  for (const candidate of candidates) {
    const decodedCandidate = safeDecodeURIComponent(candidate, 2);
    for (const source of [candidate, decodedCandidate]) {
      const genericMatch = source.match(/(?:#|\?|&)token=([^&\s<>"')]+)/i);
      if (genericMatch && genericMatch[1]) {
        return genericMatch[1].replace(/[.,;>"')]+$/g, '').trim();
      }
    }
  }

  // 3. Raw token pasted directly (possibly wrapped across lines or enclosed in quotes/angle brackets).
  const strippedDelims = cleaned.replace(/^[<("'\s]+|[>)"'\s.,;]+$/g, '');
  const compactRaw = strippedDelims.replace(/\s+/g, '');
  if (RAW_HEX_TOKEN_REGEX.test(compactRaw)) {
    return compactRaw.toLowerCase();
  }

  return strippedDelims;
}

function createGuardedEmailService(baseEmailService, { allowedRecipient }) {
  const normalizedAllowed = String(allowedRecipient || '').trim().toLowerCase();
  const counts = {
    verification: 0,
    passwordReset: 0,
    passwordChanged: 0,
    total: 0,
  };

  function assertAllowedRecipient(to) {
    const normalizedTo = String(to || '').trim().toLowerCase();
    if (!normalizedTo || normalizedTo !== normalizedAllowed) {
      throw new Error(
        `Recipient restriction violation: blocked email delivery to unapproved recipient.`
      );
    }
  }

  return {
    getCounts() {
      return { ...counts };
    },
    verifyTransport() {
      return baseEmailService.verifyTransport();
    },
    buildVerificationLink(rawToken) {
      return baseEmailService.buildVerificationLink(rawToken);
    },
    buildPasswordResetLink(rawToken) {
      return baseEmailService.buildPasswordResetLink(rawToken);
    },
    async sendVerificationEmail(params) {
      assertAllowedRecipient(params && params.to);
      if (counts.verification >= 1 || counts.total >= 3) {
        throw new Error('Email budget exceeded: at most 1 verification email is permitted.');
      }
      const res = await baseEmailService.sendVerificationEmail(params);
      counts.verification += 1;
      counts.total += 1;
      return res;
    },
    async sendPasswordResetEmail(params) {
      assertAllowedRecipient(params && params.to);
      if (counts.passwordReset >= 1 || counts.total >= 3) {
        throw new Error('Email budget exceeded: at most 1 password reset email is permitted.');
      }
      const res = await baseEmailService.sendPasswordResetEmail(params);
      counts.passwordReset += 1;
      counts.total += 1;
      return res;
    },
    async sendPasswordChangedEmail(params) {
      assertAllowedRecipient(params && params.to);
      if (counts.passwordChanged >= 1 || counts.total >= 3) {
        throw new Error('Email budget exceeded: at most 1 password-changed notification is permitted.');
      }
      const res = await baseEmailService.sendPasswordChangedEmail(params);
      counts.passwordChanged += 1;
      counts.total += 1;
      return res;
    },
    async sendSmtpTestEmail() {
      throw new Error('SMTP test email is disabled inside the Step 14C E2E QA harness.');
    },
  };
}

function promptHiddenLine(questionText, options = {}) {
  const inputStream = options.inputStream || process.stdin;
  const outputStream = options.outputStream || process.stderr;
  const pasteDebounceMs =
    typeof options.pasteDebounceMs === 'number' ? options.pasteDebounceMs : 80;

  return new Promise((resolve, reject) => {
    if (!inputStream.isTTY) {
      const rl = readline.createInterface({
        input: inputStream,
        output: outputStream,
      });
      rl.question(questionText, (answer) => {
        rl.close();
        resolve(stripTerminalEscapeSequences(answer));
      });
      return;
    }

    outputStream.write(questionText);
    const wasRaw = inputStream.isRaw;
    let buffer = '';
    let submitTimer = null;
    let finished = false;

    function clearSubmitTimer() {
      if (submitTimer) {
        clearTimeout(submitTimer);
        submitTimer = null;
      }
    }

    function cleanup() {
      clearSubmitTimer();
      inputStream.removeListener('data', onData);
      if (typeof inputStream.setRawMode === 'function') {
        inputStream.setRawMode(Boolean(wasRaw));
      }
      if (typeof inputStream.pause === 'function') {
        inputStream.pause();
      }
    }

    function finishSubmit() {
      if (finished) return;
      finished = true;
      cleanup();
      outputStream.write('\n');
      resolve(buffer);
    }

    function onData(chunk) {
      if (finished) return;
      const rawStr = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
      if (rawStr.includes('\u0003')) {
        finished = true;
        cleanup();
        outputStream.write('\n');
        reject(new Error('Interactive prompt cancelled by developer (Ctrl+C).'));
        return;
      }

      // Cancel any pending debounce submit if another chunk of a multi-line paste arrives.
      clearSubmitTimer();

      const str = stripTerminalEscapeSequences(rawStr);
      let endedWithNewline = false;

      for (let i = 0; i < str.length; i += 1) {
        const ch = str[i];
        if (ch === '\u0008' || ch === '\u007f') {
          buffer = buffer.slice(0, -1);
          endedWithNewline = false;
          continue;
        }
        if (ch === '\r' || ch === '\n') {
          // Skip lone leading newlines (e.g., stray LF from previous CRLF or empty Enter).
          if (buffer.trim().length === 0) {
            continue;
          }
          // If more printable characters follow in the SAME chunk, preserve as multi-line paste.
          const remaining = str.slice(i + 1).replace(/[\r\n]/g, '');
          if (remaining.length > 0) {
            if (!buffer.endsWith('\n')) {
              buffer += '\n';
            }
            endedWithNewline = false;
          } else {
            endedWithNewline = true;
          }
          continue;
        }
        buffer += ch;
        endedWithNewline = false;
      }

      if (endedWithNewline && buffer.trim().length > 0) {
        if (pasteDebounceMs <= 0) {
          finishSubmit();
        } else {
          submitTimer = setTimeout(finishSubmit, pasteDebounceMs);
        }
      }
    }

    if (typeof inputStream.setRawMode === 'function') {
      inputStream.setRawMode(true);
    }
    if (typeof inputStream.resume === 'function') {
      inputStream.resume();
    }
    inputStream.on('data', onData);
  });
}

function promptYesNo(questionText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    rl.question(questionText, (answer) => {
      rl.close();
      const normalized = String(answer || '').trim().toLowerCase();
      resolve(normalized === 'y' || normalized === 'yes');
    });
  });
}

function createInteractivePromptProvider() {
  return {
    async requestVerificationToken() {
      const raw = await promptHiddenLine(
        '\n[STEP 14C] Check Gmail for "Verify your PIZZA RUSH account".\n' +
          'Paste the verification link or raw token privately (input hidden), then press Enter: '
      );
      return extractTokenInput(raw);
    },
    async requestPasswordResetToken() {
      const raw = await promptHiddenLine(
        '\n[STEP 14C] Check Gmail for "Reset your PIZZA RUSH password".\n' +
          'Paste the password reset link or raw token privately (input hidden), then press Enter: '
      );
      return extractTokenInput(raw);
    },
    async confirmPasswordChangedNotification() {
      return promptYesNo(
        '\n[STEP 14C] Did you receive "Your PIZZA RUSH password has been changed" in Gmail? (yes/no): '
      );
    },
  };
}

function ensureSrvDnsResolvers(uri, env = process.env) {
  if (!uri.startsWith('mongodb+srv://')) return;
  const currentServers = dns.getServers();
  const isLoopbackOnly =
    currentServers.length === 0 ||
    currentServers.every((ip) => ip === '127.0.0.1' || ip === '::1');
  if (isLoopbackOnly) {
    const fallbackServers = (env.DNS_SERVERS || '1.1.1.1,8.8.8.8')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    dns.setServers(fallbackServers);
  }
}

function probeShardTls(shard, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = tls.connect(
      {
        host: shard.name,
        port: shard.port,
        servername: shard.name,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        timeout: timeoutMs,
      },
      () => {
        const res = {
          ok: Boolean(socket.authorized),
          authorized: Boolean(socket.authorized),
          protocol: socket.getProtocol(),
          latencyMs: Date.now() - start,
          certError: !socket.authorized,
        };
        socket.end();
        resolve(res);
      }
    );
    socket.on('timeout', () => {
      socket.destroy();
      resolve({ ok: false, transient: true, error: 'TLS handshake timed out.' });
    });
    socket.on('error', (err) => {
      socket.destroy();
      const code = err && err.code ? String(err.code) : '';
      const isCertError =
        code.includes('CERT') ||
        code.includes('TLS') ||
        code.includes('SSL') ||
        code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
        code === 'SELF_SIGNED_CERT_IN_CHAIN';
      resolve({
        ok: false,
        certError: isCertError,
        transient: !isCertError,
        error: sanitizeErrorText(err.message),
      });
    });
  });
}

async function verifyAtlasTlsHandshake(hostname) {
  const records = await dns.promises.resolveSrv(`_mongodb._tcp.${hostname}`);
  if (!records || records.length === 0) {
    return { ok: false, error: 'No SRV records returned for Atlas hostname.' };
  }
  let lastResult = { ok: false, error: 'TLS handshake failed across all Atlas SRV shards.' };
  for (const shard of records) {
    const res = await probeShardTls(shard, 10000);
    if (res.ok && res.authorized) return res;
    if (res.certError) return res;
    lastResult = res;
  }
  return lastResult;
}

function readNormalSafetyFlags(env = process.env) {
  const parseBool = (val) => String(val || 'false').trim().toLowerCase() === 'true';
  return {
    AUTH_ENABLED: parseBool(env.AUTH_ENABLED),
    EMAIL_ENABLED: parseBool(env.EMAIL_ENABLED),
    COOKIE_ALLOW_INSECURE_HTTP: parseBool(env.COOKIE_ALLOW_INSECURE_HTTP),
    autoCreate: Boolean(mongoose.get('autoCreate')),
    autoIndex: Boolean(mongoose.get('autoIndex')),
  };
}

async function inspectProvisionedAuthState(db) {
  const allCols = await db.listCollections({}, { nameOnly: true }).toArray();
  const existingNames = new Set(allCols.map((c) => c.name));
  const nonAuthCollections = allCols
    .map((c) => c.name)
    .filter((name) => !APPROVED_COLLECTION_ALLOWLIST.includes(name));

  let verifiedCollections = 0;
  let verifiedAppIndexes = 0;
  let verifiedDefaultIdIndexes = 0;
  let totalDocuments = 0;
  const conflicts = [];
  const missingItems = [];

  for (const spec of APPROVED_AUTH_SCHEMA_SPEC) {
    if (!existingNames.has(spec.collectionName)) {
      missingItems.push(`collection:${spec.collectionName}`);
      continue;
    }
    verifiedCollections += 1;

    const col = db.collection(spec.collectionName);
    const count = await col.countDocuments();
    totalDocuments += count;

    const existingIndexes = await col.listIndexes().toArray();
    if (existingIndexes.some((i) => i.name === '_id_')) {
      verifiedDefaultIdIndexes += 1;
    }

    for (const expectedIdx of spec.indexes) {
      const cls = classifyExistingIndex(expectedIdx, existingIndexes);
      if (cls.status === 'EXISTS_AND_MATCHES') {
        verifiedAppIndexes += 1;
      } else if (cls.status === 'MISSING') {
        missingItems.push(`${spec.collectionName}.${expectedIdx.name}`);
      } else {
        conflicts.push({
          collection: spec.collectionName,
          indexName: expectedIdx.name,
          status: cls.status,
          reason: cls.reason,
        });
      }
    }
  }

  return {
    existingCollectionsCount: allCols.length,
    nonAuthCollections,
    verifiedCollections,
    verifiedAppIndexes,
    verifiedDefaultIdIndexes,
    totalVerifiedIndexes: verifiedAppIndexes + verifiedDefaultIdIndexes,
    totalDocuments,
    missingItems,
    conflicts,
    schemaReady:
      verifiedCollections === APPROVED_COLLECTION_ALLOWLIST.length &&
      verifiedAppIndexes === EXPECTED_APP_INDEX_COUNT &&
      verifiedDefaultIdIndexes === EXPECTED_DEFAULT_ID_INDEX_COUNT &&
      verifiedAppIndexes + verifiedDefaultIdIndexes === EXPECTED_TOTAL_INDEX_COUNT &&
      missingItems.length === 0 &&
      conflicts.length === 0,
  };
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

function startEphemeralLoopbackServer(app) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, port: addr.port });
    });
  });
}

function stopEphemeralLoopbackServer(server) {
  if (!server) return Promise.resolve();
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

async function cleanupScopedTestRecords({
  UserModel,
  AuthTokenModel,
  AuthSessionModel,
  trackedUserId,
  expectedEmail,
  expectedFullName = TEST_FULL_NAME,
}) {
  if (!trackedUserId) {
    return {
      attempted: false,
      verified: true,
      deleted: { users: 0, authtokens: 0, authsessions: 0 },
      note: 'No test user record was created during this run.',
    };
  }

  // Strictly verify ownership of the tracked user record before deleting anything.
  const userDoc = await UserModel.findById(trackedUserId).lean();
  if (!userDoc) {
    return {
      attempted: true,
      verified: false,
      aborted: true,
      deleted: { users: 0, authtokens: 0, authsessions: 0 },
      reason: 'Tracked user ID was not found; refusing any broad cleanup.',
    };
  }

  if (
    String(userDoc.email || '').toLowerCase() !== String(expectedEmail || '').toLowerCase() ||
    userDoc.fullName !== expectedFullName
  ) {
    return {
      attempted: true,
      verified: false,
      aborted: true,
      deleted: { users: 0, authtokens: 0, authsessions: 0 },
      reason:
        'Ownership verification failed for tracked user record (email/fullName mismatch); refusing to delete.',
    };
  }

  const tokenDocs = await AuthTokenModel.find({ user: trackedUserId }).select('_id user').lean();
  const sessionDocs = await AuthSessionModel.find({ user: trackedUserId })
    .select('_id user')
    .lean();

  const allTokensOwned = tokenDocs.every((d) => String(d.user) === String(trackedUserId));
  const allSessionsOwned = sessionDocs.every((d) => String(d.user) === String(trackedUserId));
  if (!allTokensOwned || !allSessionsOwned) {
    return {
      attempted: true,
      verified: false,
      aborted: true,
      deleted: { users: 0, authtokens: 0, authsessions: 0 },
      reason: 'Associated token/session ownership verification failed; refusing to delete.',
    };
  }

  const tokenDel = await AuthTokenModel.deleteMany({ user: trackedUserId });
  const sessionDel = await AuthSessionModel.deleteMany({ user: trackedUserId });
  const userDel = await UserModel.deleteOne({
    _id: trackedUserId,
    email: String(expectedEmail).toLowerCase(),
  });

  const remainingUsers = await UserModel.countDocuments({ _id: trackedUserId });
  const remainingTokens = await AuthTokenModel.countDocuments({ user: trackedUserId });
  const remainingSessions = await AuthSessionModel.countDocuments({ user: trackedUserId });

  return {
    attempted: true,
    verified: remainingUsers === 0 && remainingTokens === 0 && remainingSessions === 0,
    aborted: false,
    deleted: {
      users: userDel.deletedCount || 0,
      authtokens: tokenDel.deletedCount || 0,
      authsessions: sessionDel.deletedCount || 0,
    },
    remainingForTestUser: {
      users: remainingUsers,
      authtokens: remainingTokens,
      authsessions: remainingSessions,
    },
  };
}

async function runLiveAuthEmailQa({
  argv = [],
  env = process.env,
  uri = undefined,
  allowedDatabaseName = DEFAULT_TARGET_DATABASE,
  approvedTestEmail = APPROVED_TEST_EMAIL,
  requireNormalSafeFlags = true,
  requireTlsHandshake = true,
  emailTransport = null,
  promptProvider = null,
  failAfterStage = null,
} = {}) {
  const extraSecrets = [
    uri,
    env.MONGODB_URI,
    env.JWT_ACCESS_SECRET,
    env.SMTP_PASS,
  ].filter(Boolean);

  for (const candidateUri of [uri, env.MONGODB_URI]) {
    if (typeof candidateUri === 'string' && candidateUri.includes('://')) {
      try {
        const parsed = new URL(candidateUri.trim());
        if (parsed.password) {
          extraSecrets.push(parsed.password);
          try {
            extraSecrets.push(decodeURIComponent(parsed.password));
          } catch {
            // Ignore malformed percent encoding
          }
        }
      } catch {
        // Handled below
      }
    }
  }

  let parsedArgs;
  try {
    parsedArgs = parseCliArgs(argv);
  } catch (error) {
    return {
      status: 'FAIL',
      mode: 'invalid',
      appliedWrites: false,
      emailsSent: 0,
      error: sanitizeErrorText(error.message, extraSecrets),
    };
  }

  // 1. Validate Mongoose schema parity against approved Step 14B plan.
  const schemaCheck = validateSchemasAgainstApprovedSpec();
  if (!schemaCheck.valid) {
    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: false,
      emailsSent: 0,
      error: `Mongoose schema parity mismatch: ${schemaCheck.mismatches.join(' | ')}`,
    };
  }

  // 2. Verify normal backend environment safeguards remain disabled.
  const normalSafetyFlags = readNormalSafetyFlags(env);
  if (normalSafetyFlags.autoCreate || normalSafetyFlags.autoIndex) {
    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: false,
      emailsSent: 0,
      normalSafetyFlags,
      error: 'Unsafe Mongoose settings: autoCreate and autoIndex must both be false.',
    };
  }

  if (
    requireNormalSafeFlags &&
    (normalSafetyFlags.AUTH_ENABLED ||
      normalSafetyFlags.EMAIL_ENABLED ||
      normalSafetyFlags.COOKIE_ALLOW_INSECURE_HTTP)
  ) {
    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: false,
      emailsSent: 0,
      normalSafetyFlags,
      error:
        'Normal backend safeguards must remain disabled (AUTH_ENABLED=false, EMAIL_ENABLED=false, COOKIE_ALLOW_INSECURE_HTTP=false). Step 14C enables overrides process-locally only.',
    };
  }

  // 3. Validate URI & TLS rules.
  const targetUri = (uri !== undefined ? String(uri) : env.MONGODB_URI || '').trim();
  const uriCheck = validateUriTlsSecurity(targetUri);
  if (!uriCheck.valid) {
    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: false,
      emailsSent: 0,
      normalSafetyFlags,
      error: sanitizeErrorText(uriCheck.reason, extraSecrets),
    };
  }

  if (uriCheck.uriDbName && uriCheck.uriDbName !== allowedDatabaseName) {
    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: false,
      emailsSent: 0,
      normalSafetyFlags,
      error: `Target database guard rejected URI database "${uriCheck.uriDbName}". Only "${allowedDatabaseName}" is permitted.`,
    };
  }

  // 4. Validate process-local SMTP config & approved test mailbox ownership.
  const processLocalEmailConfig = loadEmailConfig({
    ...env,
    EMAIL_ENABLED: 'true',
  });
  if (!emailTransport && !processLocalEmailConfig.valid) {
    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: false,
      emailsSent: 0,
      normalSafetyFlags,
      error: sanitizeErrorText(
        processLocalEmailConfig.validationError || 'Invalid SMTP configuration.',
        extraSecrets
      ),
    };
  }

  const smtpUser = processLocalEmailConfig.smtp.user;
  const targetMailbox = parsedArgs.executeLive ? parsedArgs.confirmedMailbox : approvedTestEmail;
  const mailboxCheck = validateApprovedTestMailbox(targetMailbox, smtpUser, approvedTestEmail);
  if (!mailboxCheck.valid) {
    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: false,
      emailsSent: 0,
      normalSafetyFlags,
      error: mailboxCheck.reason,
    };
  }

  ensureSrvDnsResolvers(targetUri, env);

  // 5. Verify Atlas TLS handshake if SRV.
  let tlsInfo = { checked: false, authorized: null, protocol: null };
  if (uriCheck.isSrv && requireTlsHandshake) {
    const handshake = await verifyAtlasTlsHandshake(uriCheck.hostname);
    tlsInfo = {
      checked: true,
      authorized: Boolean(handshake.authorized),
      protocol: handshake.protocol || null,
      latencyMs: handshake.latencyMs || null,
    };
    if (!handshake.ok || !handshake.authorized) {
      return {
        status: 'FAIL',
        mode: parsedArgs.mode,
        appliedWrites: false,
        emailsSent: 0,
        normalSafetyFlags,
        tls: tlsInfo,
        error: sanitizeErrorText(
          handshake.error || 'Atlas TLS certificate verification failed.',
          extraSecrets
        ),
      };
    }
  }

  let connection = null;
  let loopbackServer = null;
  let trackedUserId = null;
  let cleanupReport = null;
  let guardedEmailService = null;
  let emailDispatcher = null;
  const scenarioResults = [];
  let writesPerformed = false;

  const tempJwtSecret = crypto.randomBytes(64).toString('hex');
  const initialPassword = generateTemporaryPassword('Qa14cInit');
  const newPassword = generateTemporaryPassword('Qa14cNext');
  const wrongPassword = generateTemporaryPassword('Qa14cWrong');
  extraSecrets.push(tempJwtSecret, initialPassword, newPassword, wrongPassword);

  function recordScenario(id, name, status, detail) {
    scenarioResults.push({
      id,
      name,
      status,
      detail: sanitizeErrorText(detail, extraSecrets),
    });
  }

  let UserModel = null;
  let AuthTokenModel = null;
  let AuthSessionModel = null;

  try {
    connection = await mongoose
      .createConnection(targetUri, {
        serverSelectionTimeoutMS: 12000,
        connectTimeoutMS: 12000,
        socketTimeoutMS: 45000,
        maxPoolSize: 6,
        autoCreate: false,
        autoIndex: false,
      })
      .asPromise();

    const db = connection.db;
    if (db.databaseName !== allowedDatabaseName) {
      return {
        status: 'FAIL',
        mode: parsedArgs.mode,
        appliedWrites: false,
        emailsSent: 0,
        normalSafetyFlags,
        error: `Connected database "${db.databaseName}" does not match allowed "${allowedDatabaseName}".`,
      };
    }

    const pingStart = Date.now();
    await db.admin().command({ ping: 1 });
    const pingLatencyMs = Date.now() - pingStart;

    const hello = await db.admin().command({ hello: 1 });
    const isReplicaSet = Boolean(hello.setName);
    const isSharded = hello.msg === 'isdbgrid';
    const topology = isSharded ? 'sharded' : isReplicaSet ? 'replicaSet' : 'standalone';
    if (!isReplicaSet && !isSharded) {
      return {
        status: 'FAIL',
        mode: parsedArgs.mode,
        appliedWrites: false,
        emailsSent: 0,
        normalSafetyFlags,
        error: `Unsafe topology "${topology}": replica set required.`,
      };
    }

    const schemaState = await inspectProvisionedAuthState(db);
    if (!schemaState.schemaReady) {
      return {
        status: 'FAIL',
        mode: parsedArgs.mode,
        appliedWrites: false,
        emailsSent: 0,
        normalSafetyFlags,
        schemaState,
        error: `Auth schema not ready on "${allowedDatabaseName}" (missing: ${schemaState.missingItems.join(', ') || 'none'}; conflicts: ${schemaState.conflicts.length}).`,
      };
    }

    if (schemaState.totalDocuments > 0) {
      return {
        status: 'FAIL',
        mode: parsedArgs.mode,
        appliedWrites: false,
        emailsSent: 0,
        normalSafetyFlags,
        schemaState,
        error: `Unexpected existing documents detected (${schemaState.totalDocuments}) across auth collections. Refusing to proceed.`,
      };
    }

    // Verify SMTP transport connectivity (read-only; sends 0 emails).
    const baseEmailService = createEmailService({
      emailConfig: processLocalEmailConfig,
      transport: emailTransport,
    });
    guardedEmailService = createGuardedEmailService(baseEmailService, {
      allowedRecipient: mailboxCheck.email,
    });

    const smtpVerify = emailTransport
      ? { verified: true, latencyMs: 0, simulated: true }
      : await guardedEmailService.verifyTransport();

    const preflightSummary = {
      database: db.databaseName,
      pingOk: true,
      pingLatencyMs,
      topology,
      transactionsSupported: true,
      tls: tlsInfo,
      verifiedCollections: schemaState.verifiedCollections,
      verifiedAppIndexes: schemaState.verifiedAppIndexes,
      verifiedDefaultIdIndexes: schemaState.verifiedDefaultIdIndexes,
      totalVerifiedIndexes: schemaState.totalVerifiedIndexes,
      unexpectedDocuments: schemaState.totalDocuments,
      nonAuthCollections: schemaState.nonAuthCollections,
      conflicts: schemaState.conflicts.length,
      smtp: {
        host: processLocalEmailConfig.smtp.host || '(injected-test-transport)',
        port: processLocalEmailConfig.smtp.port,
        secure: processLocalEmailConfig.smtp.secure,
        tlsRejectUnauthorized: processLocalEmailConfig.smtp.tls.rejectUnauthorized,
        verifyOk: Boolean(smtpVerify.verified),
        verifyLatencyMs: smtpVerify.latencyMs,
      },
      approvedTestMailbox: mailboxCheck.email,
    };

    // DEFAULT MODE (--preflight): return cleanly with ZERO writes and ZERO emails sent.
    if (parsedArgs.preflightOnly) {
      return {
        status: 'PASS',
        mode: 'preflight',
        appliedWrites: false,
        emailsSent: 0,
        normalSafetyFlags,
        preflight: preflightSummary,
        nextManualCommand: `npm run qa:live-auth -- --execute-live --confirm-mailbox=${approvedTestEmail}`,
      };
    }

    // --- CONTROLLED LIVE E2E EXECUTION (--execute-live + --confirm-mailbox) ---
    UserModel = connection.model('User', UserBase.schema);
    AuthTokenModel = connection.model('AuthToken', AuthTokenBase.schema);
    AuthSessionModel = connection.model('AuthSession', AuthSessionBase.schema);

    // Keep COOKIE_ALLOW_INSECURE_HTTP=false so Secure=true is verified on loopback API tests!
    const tempAuthConfig = loadAuthConfig({
      NODE_ENV: 'development',
      AUTH_ENABLED: 'true',
      JWT_ACCESS_SECRET: tempJwtSecret,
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
    if (!tempAuthConfig.valid) {
      throw new Error(`Process-local auth config invalid: ${tempAuthConfig.validationError}`);
    }

    emailDispatcher = createBoundedEmailDispatcher({ timeoutMs: 20000 });
    const app = createApp({
      authConfig: tempAuthConfig,
      emailConfig: processLocalEmailConfig,
      models: {
        User: UserModel,
        AuthToken: AuthTokenModel,
        AuthSession: AuthSessionModel,
      },
      emailService: guardedEmailService,
      emailDispatcher,
      pingDb: async () => ({ ok: true, status: 'connected', latencyMs: 1 }),
      mountExtraRoutes(expressApp, { authMiddleware }) {
        expressApp.get(
          '/api/qa/admin-only',
          authMiddleware.authenticate,
          authMiddleware.authorizeRoles('admin'),
          (_req, res) => {
            res.status(200).json({ success: true, message: 'Admin area' });
          }
        );
      },
    });

    const started = await startEphemeralLoopbackServer(app);
    loopbackServer = started.server;
    const baseUrl = started.baseUrl;
    const prompts = promptProvider || createInteractivePromptProvider();

    const csrfHeaders = {
      'Content-Type': 'application/json',
      Origin: TRUSTED_ORIGIN,
      'X-CSRF-Protection': '1',
    };

    // === STAGE A: Customer Registration ===
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: TEST_FULL_NAME,
        email: mailboxCheck.email,
        password: initialPassword,
      }),
    });
    const regBody = await regRes.json();
    writesPerformed = true;

    if (regRes.status !== 202 || regBody.success !== true || regBody.data) {
      throw new Error(`Stage A1 failed: expected HTTP 202 generic response, got ${regRes.status}.`);
    }
    recordScenario('A-01', 'Customer registration API response', 'PASS', 'HTTP 202 generic response, no JWT/token exposed.');

    const createdUser = await UserModel.findOne({ email: mailboxCheck.email })
      .select('+passwordHash')
      .lean();
    if (!createdUser) {
      throw new Error('Stage A2 failed: registered customer document not found in users collection.');
    }
    trackedUserId = createdUser._id;

    if (
      createdUser.role !== 'customer' ||
      createdUser.isEmailVerified !== false ||
      createdUser.accountStatus !== 'active' ||
      !String(createdUser.passwordHash || '').startsWith('$scrypt$') ||
      String(createdUser.passwordHash || '').includes(initialPassword)
    ) {
      throw new Error('Stage A2 failed: customer document defaults or scrypt hash invariant violated.');
    }
    recordScenario(
      'A-02',
      'Registered DB user defaults & scrypt password hash',
      'PASS',
      'role=customer, isEmailVerified=false, accountStatus=active, password stored as scrypt hash.'
    );

    const verifTokenCount = await AuthTokenModel.countDocuments({
      user: trackedUserId,
      purpose: 'email_verification',
      usedAt: null,
    });
    if (verifTokenCount !== 1) {
      throw new Error(`Stage A3 failed: expected 1 unused verification token, found ${verifTokenCount}.`);
    }
    recordScenario('A-03', 'Hashed verification token persisted', 'PASS', '1 unused email_verification AuthToken linked to test user.');

    if (failAfterStage === 'A') {
      throw new Error('SIMULATED_FAILURE_AFTER_STAGE_A');
    }

    // === STAGE B: Real Email Verification ===
    if (guardedEmailService.getCounts().verification !== 1) {
      throw new Error('Stage B1 failed: verification email was not sent cleanly via guarded email service.');
    }
    recordScenario('B-01', 'Verification email dispatched to approved inbox only', 'PASS', '1 verification email accepted by SMTP transport.');

    // Login rejected before verification
    const preVerifyLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: csrfHeaders,
      body: JSON.stringify({ email: mailboxCheck.email, password: initialPassword }),
    });
    const preVerifyLoginBody = await preVerifyLoginRes.json();
    if (preVerifyLoginRes.status !== 403 || preVerifyLoginBody.code !== 'EMAIL_NOT_VERIFIED') {
      throw new Error(`Stage B2 failed: expected 403 EMAIL_NOT_VERIFIED before verification, got ${preVerifyLoginRes.status}.`);
    }
    recordScenario('B-02', 'Login rejected before email verification', 'PASS', 'HTTP 403 EMAIL_NOT_VERIFIED.');

    async function acquireVerifiedToken({
      stageCode,
      purpose,
      promptFn,
      allowInteractiveRetry,
    }) {
      const maxAttempts = allowInteractiveRetry ? 3 : 1;
      let lastErrorMsg = '';

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const rawInput = await promptFn();
        const extracted = extractTokenInput(rawInput);
        if (extracted) {
          extraSecrets.push(extracted);
        }

        if (!isValidRawHexToken(extracted)) {
          lastErrorMsg = `Stage ${stageCode} failed: pasted ${purpose} token is malformed (expected 64-character hex token, extracted length ${extracted.length}).`;
        } else {
          const matchedActive = await AuthTokenModel.exists({
            user: trackedUserId,
            purpose,
            tokenHash: hashToken(extracted),
            usedAt: null,
          });
          if (matchedActive) {
            return extracted;
          }
          lastErrorMsg = `Stage ${stageCode} failed: pasted ${purpose} token does not match the active token created for this run (possibly from a stale email or truncated paste).`;
        }

        if (attempt < maxAttempts) {
          process.stderr.write(
            `\n[STEP 14C] ${lastErrorMsg} Please copy the newest link/token and retry (${attempt}/${maxAttempts - 1} retries left).\n`
          );
        }
      }

      throw new Error(lastErrorMsg);
    }

    // Private token entry from real Gmail inbox (strict 64-char hex + active token hash pre-check)
    const verificationToken = await acquireVerifiedToken({
      stageCode: 'B3',
      purpose: 'email_verification',
      promptFn: () => prompts.requestVerificationToken(),
      allowInteractiveRetry: !promptProvider,
    });
    recordScenario('B-03', 'Manual Gmail verification email receipt & private token entry', 'PASS', 'Valid 64-char verification token verified against active hash privately (never logged).');

    // Wrong-password verification rejected (password-bound protection)
    const wrongPassVerifyRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: verificationToken, password: wrongPassword }),
    });
    const wrongPassVerifyBody = await wrongPassVerifyRes.json().catch(() => ({}));
    if (wrongPassVerifyRes.status !== 401) {
      throw new Error(
        `Stage B4 failed: wrong password during verification returned ${wrongPassVerifyRes.status} (${wrongPassVerifyBody.code || 'UNKNOWN'}), expected 401.`
      );
    }
    recordScenario('B-04', 'Password-bound verification rejects wrong password', 'PASS', 'HTTP 401 rejected wrong password; account stayed unverified.');

    // Correct password-bound verification succeeds
    const verifyRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: verificationToken, password: initialPassword }),
    });
    const verifyBody = await verifyRes.json();
    if (verifyRes.status !== 200 || verifyBody.success !== true || verifyBody.data) {
      throw new Error(`Stage B5 failed: email verification returned ${verifyRes.status}.`);
    }
    const verifiedUser = await UserModel.findById(trackedUserId).lean();
    if (!verifiedUser || verifiedUser.isEmailVerified !== true || !verifiedUser.emailVerifiedAt) {
      throw new Error('Stage B5 failed: user document not marked verified in database.');
    }
    recordScenario('B-05', 'Password-bound email verification succeeds', 'PASS', 'HTTP 200 (no JWT issued); isEmailVerified=true in DB.');

    // Verification token replay rejected
    const replayVerifyRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: verificationToken, password: initialPassword }),
    });
    if (replayVerifyRes.status !== 400) {
      throw new Error(`Stage B6 failed: verification token replay returned ${replayVerifyRes.status}, expected 400.`);
    }
    recordScenario('B-06', 'Verification token replay rejected', 'PASS', 'HTTP 400 on second use of consumed token.');

    // === STAGE C: Login and Authorization ===
    const badLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: csrfHeaders,
      body: JSON.stringify({ email: mailboxCheck.email, password: wrongPassword }),
    });
    if (badLoginRes.status !== 401) {
      throw new Error(`Stage C1 failed: invalid credentials returned ${badLoginRes.status}, expected 401.`);
    }
    recordScenario('C-01', 'Invalid credentials rejected', 'PASS', 'HTTP 401 INVALID_CREDENTIALS.');

    const login1Res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: csrfHeaders,
      body: JSON.stringify({ email: mailboxCheck.email, password: initialPassword }),
    });
    const login1Body = await login1Res.json();
    const login1Cookies = getSetCookieHeaders(login1Res.headers);
    const session1Cookie = extractRefreshCookie(login1Cookies, COOKIE_NAME);
    const session1Access = login1Body && login1Body.data ? login1Body.data.accessToken : '';
    extraSecrets.push(session1Access, session1Cookie ? session1Cookie.value : '');

    if (
      login1Res.status !== 200 ||
      !session1Access ||
      login1Body.data.refreshToken !== undefined ||
      login1Res.headers.get('cache-control') !== 'no-store' ||
      !session1Cookie
    ) {
      throw new Error(`Stage C2 failed: login response or headers invalid (HTTP ${login1Res.status}).`);
    }
    recordScenario('C-02', 'Verified customer login & JWT issuance', 'PASS', 'HTTP 200, accessToken issued, refreshToken absent from JSON, Cache-Control: no-store.');

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${session1Access}` },
    });
    const meBody = await meRes.json();
    if (
      meRes.status !== 200 ||
      !meBody.data ||
      !meBody.data.user ||
      meBody.data.user.email !== mailboxCheck.email ||
      meBody.data.user.role !== 'customer' ||
      meBody.data.user.passwordHash !== undefined
    ) {
      throw new Error(`Stage C3 failed: GET /api/auth/me returned unexpected profile (${meRes.status}).`);
    }
    recordScenario('C-03', 'Protected GET /api/auth/me returns sanitized profile', 'PASS', 'HTTP 200 with customer profile and passwordHash excluded.');

    const adminProbeRes = await fetch(`${baseUrl}/api/qa/admin-only`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${session1Access}` },
    });
    if (adminProbeRes.status !== 403) {
      throw new Error(`Stage C4 failed: customer access to admin route returned ${adminProbeRes.status}, expected 403.`);
    }
    recordScenario('C-04', 'Customer denied access to admin-only resource', 'PASS', 'HTTP 403 FORBIDDEN.');

    // === STAGE D: Session Management ===
    const rawCookieAttr = session1Cookie.raw;
    const hasHttpOnly = /;\s*HttpOnly/i.test(rawCookieAttr);
    const hasSecure = /;\s*Secure/i.test(rawCookieAttr);
    const hasSameSiteStrict = /;\s*SameSite=Strict/i.test(rawCookieAttr);
    const hasAuthPath = /;\s*Path=\/api\/auth\b/i.test(rawCookieAttr);
    const isHostOnly = !/;\s*Domain=/i.test(rawCookieAttr);
    if (!hasHttpOnly || !hasSecure || !hasSameSiteStrict || !hasAuthPath || !isHostOnly) {
      throw new Error('Stage D1 failed: refresh cookie missing required security attributes.');
    }
    recordScenario(
      'D-01',
      'Refresh cookie security attributes',
      'PASS',
      'HttpOnly, Secure, SameSite=Strict, Path=/api/auth, host-only verified.'
    );

    // Refresh token rotation
    const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: session1Cookie.cookieHeader },
    });
    const refreshBody = await refreshRes.json();
    const rotatedCookie = extractRefreshCookie(getSetCookieHeaders(refreshRes.headers), COOKIE_NAME);
    const rotatedAccess = refreshBody && refreshBody.data ? refreshBody.data.accessToken : '';
    extraSecrets.push(rotatedAccess, rotatedCookie ? rotatedCookie.value : '');

    if (
      refreshRes.status !== 200 ||
      !rotatedAccess ||
      !rotatedCookie ||
      rotatedCookie.value === session1Cookie.value
    ) {
      throw new Error(`Stage D2 failed: refresh token rotation failed (HTTP ${refreshRes.status}).`);
    }
    recordScenario('D-02', 'Refresh token rotation & access JWT renewal', 'PASS', 'HTTP 200, rotated refresh cookie distinct from previous token.');

    // Independent Session 2
    const login2Res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: csrfHeaders,
      body: JSON.stringify({ email: mailboxCheck.email, password: initialPassword }),
    });
    const login2Body = await login2Res.json();
    const session2Cookie = extractRefreshCookie(getSetCookieHeaders(login2Res.headers), COOKIE_NAME);
    const session2Access = login2Body && login2Body.data ? login2Body.data.accessToken : '';
    extraSecrets.push(session2Access, session2Cookie ? session2Cookie.value : '');

    const activeSessionsCount = await AuthSessionModel.countDocuments({
      user: trackedUserId,
      revokedAt: null,
    });
    if (login2Res.status !== 200 || !session2Access || !session2Cookie || activeSessionsCount !== 2) {
      throw new Error(`Stage D3 failed: expected 2 independent active sessions, found ${activeSessionsCount}.`);
    }
    recordScenario('D-03', 'Multiple independent sessions created', 'PASS', '2 active AuthSession documents verified for test customer.');

    // Logout Session 1 only
    const logout1Res = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        ...csrfHeaders,
        Authorization: `Bearer ${rotatedAccess}`,
        Cookie: rotatedCookie.cookieHeader,
      },
    });
    const s1MeAfterLogout = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${rotatedAccess}` },
    });
    const s1RefreshAfterLogout = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: rotatedCookie.cookieHeader },
    });
    const s2MeAfterS1Logout = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${session2Access}` },
    });
    if (
      logout1Res.status !== 200 ||
      s1MeAfterLogout.status !== 401 ||
      s1RefreshAfterLogout.status !== 401 ||
      s2MeAfterS1Logout.status !== 200
    ) {
      throw new Error('Stage D4 failed: single-session logout isolation invariant failed.');
    }
    recordScenario('D-04', 'Single-session logout isolates other sessions', 'PASS', 'Session 1 /me & /refresh revoked (401); Session 2 remained active (200).');

    // Logout-all invalidates Session 2
    const logoutAllRes = await fetch(`${baseUrl}/api/auth/logout-all`, {
      method: 'POST',
      headers: {
        ...csrfHeaders,
        Authorization: `Bearer ${session2Access}`,
        Cookie: session2Cookie.cookieHeader,
      },
    });
    const s2MeAfterAll = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${session2Access}` },
    });
    const s2RefreshAfterAll = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: session2Cookie.cookieHeader },
    });
    if (
      logoutAllRes.status !== 200 ||
      s2MeAfterAll.status !== 401 ||
      s2RefreshAfterAll.status !== 401
    ) {
      throw new Error('Stage D5 failed: logout-all did not revoke remaining sessions.');
    }
    recordScenario('D-05', 'Logout-all invalidates all remaining sessions', 'PASS', 'HTTP 200; Session 2 /me and /refresh rejected with 401.');

    // === STAGE E: Forgot and Reset Password ===
    // Open an active session prior to password reset to prove global session revocation on reset.
    const preResetLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: csrfHeaders,
      body: JSON.stringify({ email: mailboxCheck.email, password: initialPassword }),
    });
    const preResetBody = await preResetLoginRes.json();
    const preResetCookie = extractRefreshCookie(
      getSetCookieHeaders(preResetLoginRes.headers),
      COOKIE_NAME
    );
    const preResetAccess = preResetBody && preResetBody.data ? preResetBody.data.accessToken : '';
    extraSecrets.push(preResetAccess, preResetCookie ? preResetCookie.value : '');
    if (preResetLoginRes.status !== 200 || !preResetAccess || !preResetCookie) {
      throw new Error('Stage E setup failed: could not establish pre-reset session.');
    }

    const forgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: mailboxCheck.email }),
    });
    const forgotBody = await forgotRes.json();
    await emailDispatcher.drain();

    if (
      forgotRes.status !== 202 ||
      forgotBody.success !== true ||
      forgotBody.data ||
      guardedEmailService.getCounts().passwordReset !== 1
    ) {
      throw new Error(`Stage E1 failed: forgot-password returned ${forgotRes.status} or reset email not sent.`);
    }
    recordScenario('E-01', 'Forgot-password generic response & reset email dispatch', 'PASS', 'HTTP 202 generic response; 1 password reset email accepted by SMTP.');

    const resetToken = await acquireVerifiedToken({
      stageCode: 'E2',
      purpose: 'password_reset',
      promptFn: () => prompts.requestPasswordResetToken(),
      allowInteractiveRetry: !promptProvider,
    });
    recordScenario('E-02', 'Manual Gmail password reset email receipt & private token entry', 'PASS', 'Valid 64-char reset token verified against active hash privately (never logged).');

    const resetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: resetToken, newPassword }),
    });
    const resetBody = await resetRes.json();
    await emailDispatcher.drain();

    if (resetRes.status !== 200 || resetBody.success !== true || resetBody.data) {
      throw new Error(`Stage E3 failed: password reset returned ${resetRes.status}.`);
    }
    recordScenario('E-03', 'Password reset succeeds without automatic login', 'PASS', 'HTTP 200, no JWT issued, password updated atomically.');

    if (guardedEmailService.getCounts().passwordChanged !== 1) {
      throw new Error('Stage E4 failed: password-changed security notification was not dispatched.');
    }
    const notifConfirmed = await prompts.confirmPasswordChangedNotification();
    if (!notifConfirmed) {
      throw new Error('Stage E4 failed: developer did not confirm receipt of password-changed email.');
    }
    recordScenario('E-04', 'Password-changed security notification delivered & confirmed', 'PASS', '1 security notification sent and confirmed in Gmail.');

    // Reset token replay rejected
    const replayResetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: resetToken, newPassword }),
    });
    if (replayResetRes.status !== 400) {
      throw new Error(`Stage E5 failed: reset token replay returned ${replayResetRes.status}, expected 400.`);
    }
    recordScenario('E-05', 'Reset token replay rejected', 'PASS', 'HTTP 400 on second use of consumed reset token.');

    // Pre-reset active session revoked (access JWT + refresh cookie)
    const preResetMeAfter = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${preResetAccess}` },
    });
    const preResetRefreshAfter = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: preResetCookie.cookieHeader },
    });
    if (preResetMeAfter.status !== 401 || preResetRefreshAfter.status !== 401) {
      throw new Error('Stage E6 failed: pre-reset access JWT or refresh cookie was not invalidated.');
    }
    recordScenario('E-06', 'Pre-reset sessions revoked after password reset', 'PASS', 'Old access JWT and old refresh cookie rejected with 401.');

    // Old password rejected, new password accepted
    const oldPassLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: csrfHeaders,
      body: JSON.stringify({ email: mailboxCheck.email, password: initialPassword }),
    });
    const newPassLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: csrfHeaders,
      body: JSON.stringify({ email: mailboxCheck.email, password: newPassword }),
    });
    const newPassBody = await newPassLoginRes.json();
    const newPassAccess = newPassBody && newPassBody.data ? newPassBody.data.accessToken : '';
    extraSecrets.push(newPassAccess);

    const newPassMeRes = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${newPassAccess}` },
    });

    if (
      oldPassLoginRes.status !== 401 ||
      newPassLoginRes.status !== 200 ||
      !newPassAccess ||
      newPassMeRes.status !== 200
    ) {
      throw new Error('Stage E7 failed: post-reset credential transition check failed.');
    }
    recordScenario('E-07', 'Old password rejected & new password accepted', 'PASS', 'Old password HTTP 401; new password login & /me HTTP 200.');

    // Perform scoped cleanup explicitly before final post-cleanup verification
    cleanupReport = await cleanupScopedTestRecords({
      UserModel,
      AuthTokenModel,
      AuthSessionModel,
      trackedUserId,
      expectedEmail: mailboxCheck.email,
      expectedFullName: TEST_FULL_NAME,
    });
    trackedUserId = null; // Prevent double cleanup in finally

    const postCleanupState = await inspectProvisionedAuthState(db);
    if (!cleanupReport.verified || !postCleanupState.schemaReady || postCleanupState.totalDocuments !== 0) {
      throw new Error('Post-cleanup verification failed: schema integrity or document cleanup incomplete.');
    }

    return {
      status: 'PASS',
      mode: 'execute-live',
      appliedWrites: writesPerformed,
      emailsSent: guardedEmailService.getCounts().total,
      emailCounts: guardedEmailService.getCounts(),
      normalSafetyFlags,
      preflight: preflightSummary,
      scenarios: scenarioResults,
      cleanup: cleanupReport,
      postCleanupSchema: {
        verifiedCollections: postCleanupState.verifiedCollections,
        totalVerifiedIndexes: postCleanupState.totalVerifiedIndexes,
        totalDocuments: postCleanupState.totalDocuments,
      },
    };
  } catch (error) {
    // Failure recovery: clean up tracked test records safely if created before error!
    if (trackedUserId && UserModel && AuthTokenModel && AuthSessionModel) {
      try {
        cleanupReport = await cleanupScopedTestRecords({
          UserModel,
          AuthTokenModel,
          AuthSessionModel,
          trackedUserId,
          expectedEmail: mailboxCheck.email,
          expectedFullName: TEST_FULL_NAME,
        });
      } catch (cleanupErr) {
        cleanupReport = {
          attempted: true,
          verified: false,
          error: sanitizeErrorText(cleanupErr.message, extraSecrets),
        };
      }
    }

    return {
      status: 'FAIL',
      mode: parsedArgs.mode,
      appliedWrites: writesPerformed,
      emailsSent: guardedEmailService ? guardedEmailService.getCounts().total : 0,
      emailCounts: guardedEmailService ? guardedEmailService.getCounts() : null,
      normalSafetyFlags,
      scenarios: scenarioResults,
      cleanup: cleanupReport,
      error: sanitizeErrorText(error.message, extraSecrets),
    };
  } finally {
    if (emailDispatcher) {
      try {
        await emailDispatcher.drain();
      } catch {
        // Ignore drain errors on shutdown
      }
    }
    if (loopbackServer) {
      await stopEphemeralLoopbackServer(loopbackServer);
    }
    if (connection && connection.readyState !== 0) {
      try {
        await connection.close();
      } catch {
        // Ignore close errors on shutdown
      }
    }
  }
}

async function main() {
  dotenv.config({ path: path.resolve(__dirname, '../.env') });

  const result = await runLiveAuthEmailQa({
    argv: process.argv.slice(2),
    env: process.env,
    allowedDatabaseName: DEFAULT_TARGET_DATABASE,
    approvedTestEmail: APPROVED_TEST_EMAIL,
    requireNormalSafeFlags: true,
    requireTlsHandshake: true,
  });

  console.log(JSON.stringify(result, null, 2));
  process.exit(result.status === 'PASS' ? 0 : 1);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(
      JSON.stringify(
        {
          status: 'FAIL',
          appliedWrites: false,
          emailsSent: 0,
          error: sanitizeErrorText(err && err.message ? err.message : 'Fatal QA harness error'),
        },
        null,
        2
      )
    );
    process.exit(1);
  });
}

module.exports = {
  APPROVED_TEST_EMAIL,
  TEST_FULL_NAME,
  parseCliArgs,
  validateApprovedTestMailbox,
  stripTerminalEscapeSequences,
  isValidRawHexToken,
  extractTokenInput,
  promptHiddenLine,
  createGuardedEmailService,
  cleanupScopedTestRecords,
  runLiveAuthEmailQa,
};
