const test = require('node:test');
const assert = require('node:assert/strict');
const {
  EXPECTED_ATLAS_HOST,
  EXPECTED_ATLAS_DB,
  EXPECTED_FRONTEND_URL,
  parseCliFlags,
  validateAtlasUri,
  loadCloudGmailEmailConfig,
  createGuardedAtlasGmailTransport,
} = require('../scripts/devAtlasServer');
const { loadEmailConfig } = require('../config/email');
const { createEmailService } = require('../services/emailService');

test('Dedicated Atlas profile: blocks local fallback, wrong clusters, wrong DBs, and invalid flags', () => {
  assert.throws(() => validateAtlasUri(''), /missing or still contains placeholders/i);
  assert.throws(
    () =>
      validateAtlasUri(
        'mongodb+srv://pizza_rush_app:<URL_ENCODED_PASSWORD>@pizzarushcluster.9hsb7kf.mongodb.net/pizza_rush'
      ),
    /placeholders/i
  );
  assert.throws(
    () => validateAtlasUri('mongodb://127.0.0.1:27028/pizza_rush_local_dev'),
    /local fallback is strictly forbidden/i
  );
  assert.throws(
    () => validateAtlasUri('mongodb+srv://user:pass@localhost/pizza_rush'),
    /loopback\/local/i
  );
  assert.throws(
    () => validateAtlasUri('mongodb+srv://user:pass@cluster0.n9nr7w0.mongodb.net/pizza_rush'),
    /unexpected host/i
  );
  assert.throws(
    () => validateAtlasUri(`mongodb+srv://user:pass@${EXPECTED_ATLAS_HOST}/other_db`),
    /requires database "pizza_rush"/i
  );

  const validUri = `mongodb+srv://pizza_rush_app:SyntheticPass123@${EXPECTED_ATLAS_HOST}/${EXPECTED_ATLAS_DB}?retryWrites=true&w=majority`;
  assert.equal(validateAtlasUri(validUri), validUri);

  assert.deepEqual(parseCliFlags(['node', 'devAtlasServer.js']), {
    realGmail: false,
    verifyOnly: false,
  });
  assert.deepEqual(parseCliFlags(['node', 'devAtlasServer.js', '--real-gmail', '--verify-only']), {
    realGmail: true,
    verifyOnly: true,
  });
  assert.throws(() => parseCliFlags(['node', 'devAtlasServer.js', '--unsafe']), /Unsupported CLI flag/i);
});

test('Dedicated Atlas Gmail config: enforces smtp.gmail.com:465 strict TLS, fails closed on missing/insecure config', () => {
  // Missing credentials fail closed
  assert.throws(
    () =>
      loadCloudGmailEmailConfig({
        atlasParsedEnv: {
          SMTP_HOST: 'smtp.gmail.com',
          SMTP_PORT: '465',
          SMTP_SECURE: 'true',
        },
        fallbackEnvPath: null,
      }),
    /invalid/i
  );

  // Non-Gmail host rejected
  assert.throws(
    () =>
      loadCloudGmailEmailConfig({
        atlasParsedEnv: {
          SMTP_HOST: 'smtp.example.com',
          SMTP_PORT: '465',
          SMTP_SECURE: 'true',
          SMTP_USER: 'sender@example.com',
          SMTP_PASS: 'synthetic-app-pass-16',
          EMAIL_FROM: 'PIZZA RUSH <sender@example.com>',
          FRONTEND_URL: EXPECTED_FRONTEND_URL,
        },
        fallbackEnvPath: null,
      }),
    /SMTP_HOST=smtp\.gmail\.com/i
  );

  // Insecure non-465 port rejected
  assert.throws(
    () =>
      loadCloudGmailEmailConfig({
        atlasParsedEnv: {
          SMTP_HOST: 'smtp.gmail.com',
          SMTP_PORT: '587',
          SMTP_SECURE: 'false',
          SMTP_USER: 'pizzarush.notifications@gmail.com',
          SMTP_PASS: 'synthetic-app-pass-16',
          EMAIL_FROM: 'PIZZA RUSH <pizzarush.notifications@gmail.com>',
          FRONTEND_URL: EXPECTED_FRONTEND_URL,
        },
        fallbackEnvPath: null,
      }),
    /SMTP_SECURE=true on port 465/i
  );

  // Valid strict Gmail config accepted with rejectUnauthorized=true and http://localhost:5173
  const cfg = loadCloudGmailEmailConfig({
    atlasParsedEnv: {
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
      SMTP_USER: 'pizzarush.notifications@gmail.com',
      SMTP_PASS: 'synthetic-app-pass-16',
      EMAIL_FROM: 'PIZZA RUSH <pizzarush.notifications@gmail.com>',
      FRONTEND_URL: EXPECTED_FRONTEND_URL,
    },
    fallbackEnvPath: null,
  });

  assert.equal(cfg.enabled, true);
  assert.equal(cfg.valid, true);
  assert.equal(cfg.smtp.host, 'smtp.gmail.com');
  assert.equal(cfg.smtp.port, 465);
  assert.equal(cfg.smtp.secure, true);
  assert.equal(cfg.smtp.tls.rejectUnauthorized, true);
  assert.equal(cfg.frontendUrl, EXPECTED_FRONTEND_URL);
});

test('Dedicated Atlas email templates & disabled-mode fail-closed behavior (zero real emails)', async () => {
  // 1. Default dev:atlas keeps EMAIL_ENABLED=false -> fails closed on send attempt
  const disabledCfg = loadEmailConfig({
    EMAIL_ENABLED: 'false',
    FRONTEND_URL: EXPECTED_FRONTEND_URL,
  });
  const disabledSvc = createEmailService({ emailConfig: disabledCfg, transport: null });
  await assert.rejects(
    () =>
      disabledSvc.sendVerificationEmail({
        to: 'customer@example.invalid',
        fullName: 'Test Customer',
        rawToken: 'a'.repeat(64),
      }),
    (err) => err && err.statusCode === 503 && err.code === 'EMAIL_DISABLED'
  );

  // 2. Captured transport verifies exact http://localhost:5173 fragment links & branding
  const captured = [];
  const enabledCfg = loadCloudGmailEmailConfig({
    atlasParsedEnv: {
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
      SMTP_USER: 'pizzarush.notifications@gmail.com',
      SMTP_PASS: 'synthetic-app-pass-16',
      EMAIL_FROM: 'PIZZA RUSH <pizzarush.notifications@gmail.com>',
      FRONTEND_URL: EXPECTED_FRONTEND_URL,
    },
    fallbackEnvPath: null,
  });
  const mockSvc = createEmailService({
    emailConfig: enabledCfg,
    transport: {
      async verify() {
        return true;
      },
      async sendMail(mail) {
        captured.push(mail);
        return { messageId: '<mock-atlas-gmail@local>' };
      },
    },
  });

  const syntheticToken = 'b'.repeat(64);
  await mockSvc.sendVerificationEmail({
    to: 'customer@example.invalid',
    fullName: 'Test Customer',
    rawToken: syntheticToken,
  });
  await mockSvc.sendPasswordResetEmail({
    to: 'customer@example.invalid',
    fullName: 'Test Customer',
    rawToken: syntheticToken,
  });

  assert.equal(captured.length, 2);
  assert.ok(captured[0].text.includes(`${EXPECTED_FRONTEND_URL}/verify-email#token=${syntheticToken}`));
  assert.ok(captured[0].html.includes('PIZZA RUSH'));
  assert.ok(captured[1].text.includes(`${EXPECTED_FRONTEND_URL}/reset-password#token=${syntheticToken}`));
  assert.ok(captured[1].html.includes('PIZZA RUSH'));

  // 3. Guarded transport enforces exact recipient allowlist & 2-email QA cap
  let sentCalls = 0;
  const guarded = createGuardedAtlasGmailTransport({
    transporter: {
      async verify() {
        return true;
      },
      async sendMail(opts) {
        sentCalls += 1;
        return { messageId: `<mock-${sentCalls}@local>`, accepted: [opts.to], rejected: [] };
      },
    },
    emailConfig: enabledCfg,
    allowedRecipient: 'pizzarush.notifications+atlasqa@gmail.com',
    maxEmails: 2,
  });

  await assert.rejects(
    () => guarded.sendMail({ to: 'other@example.com', subject: 'Blocked' }),
    /blocked unapproved recipient/i
  );
  await guarded.sendMail({ to: 'pizzarush.notifications+atlasqa@gmail.com', subject: 'Verify' });
  await guarded.sendMail({ to: 'pizzarush.notifications+atlasqa@gmail.com', subject: 'Reset' });
  await assert.rejects(
    () =>
      guarded.sendMail({
        to: 'pizzarush.notifications+atlasqa@gmail.com',
        subject: '3rd email blocked',
      }),
    /reached approved message limit/i
  );
  const status = guarded.getStatus();
  assert.equal(status.emailsSent, 2);
  assert.equal(status.remainingQuota, 0);
  assert.equal(status.blockedAttempts, 2);
});
