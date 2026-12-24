const test = require('node:test');
const assert = require('node:assert/strict');
const { loadEmailConfig, isValidSenderAddress } = require('../config/email');
const { buildSmtpTransportOptions, sanitizeMailError } = require('../services/emailService');
const { SMTP_TEST_EMAIL_SUBJECT } = require('../templates/smtpTestEmail.template');
const {
  parseCliArgs,
  resolveRestrictedRecipient,
  runSmtpSmokeTest,
} = require('../scripts/smtpSmokeTest');

function validBaseEnv(overrides = {}) {
  return {
    EMAIL_ENABLED: 'false',
    EMAIL_TRANSPORT: 'smtp',
    SMTP_HOST: 'smtp.gmail.com',
    SMTP_PORT: '465',
    SMTP_SECURE: 'true',
    SMTP_USER: 'pizzarush.notifications@gmail.com',
    SMTP_PASS: 'fictional-app-password-secret-1234',
    EMAIL_FROM: 'PIZZA RUSH <pizzarush.notifications@gmail.com>',
    FRONTEND_URL: 'http://localhost:5173',
    ...overrides,
  };
}

test('SMTP config validation: accepts RFC 5322 sender and rejects missing credentials or invalid configuration', () => {
  assert.equal(isValidSenderAddress('PIZZA RUSH <pizzarush.notifications@gmail.com>'), true);
  assert.equal(isValidSenderAddress('pizzarush.notifications@gmail.com'), true);
  assert.equal(isValidSenderAddress('PIZZA RUSH <no-reply@example.com>'), false);
  assert.equal(isValidSenderAddress('<your-email>'), false);
  assert.equal(isValidSenderAddress('not-an-email'), false);

  const okCfg = loadEmailConfig({ ...validBaseEnv(), EMAIL_ENABLED: 'true' });
  assert.equal(okCfg.valid, true);
  assert.equal(okCfg.smtp.host, 'smtp.gmail.com');
  assert.equal(okCfg.smtp.port, 465);
  assert.equal(okCfg.smtp.secure, true);

  // Missing credentials fail closed
  for (const field of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS']) {
    const missingCfg = loadEmailConfig({ ...validBaseEnv(), EMAIL_ENABLED: 'true', [field]: '' });
    assert.equal(missingCfg.valid, false, `Expected invalid config when ${field} is missing`);
  }

  // Placeholders, invalid port, invalid transport, and bad sender fail closed
  assert.equal(
    loadEmailConfig({ ...validBaseEnv(), EMAIL_ENABLED: 'true', SMTP_PASS: '<smtp-password>' }).valid,
    false
  );
  assert.equal(
    loadEmailConfig({ ...validBaseEnv(), EMAIL_ENABLED: 'true', SMTP_PORT: '99999' }).valid,
    false
  );
  assert.equal(
    loadEmailConfig({ ...validBaseEnv(), EMAIL_ENABLED: 'true', EMAIL_TRANSPORT: 'console' }).valid,
    false
  );
  assert.equal(
    loadEmailConfig({ ...validBaseEnv(), EMAIL_ENABLED: 'true', EMAIL_FROM: 'invalid-from' }).valid,
    false
  );
});

test('TLS enforcement & bounded timeouts: strict certificate verification and requireTLS for STARTTLS', () => {
  // Implicit TLS (465)
  const smtpsCfg = loadEmailConfig({ ...validBaseEnv(), EMAIL_ENABLED: 'true', SMTP_PORT: '465', SMTP_SECURE: 'true' });
  const smtpsOpts = buildSmtpTransportOptions(smtpsCfg);
  assert.equal(smtpsOpts.secure, true);
  assert.equal(smtpsOpts.requireTLS, false);
  assert.equal(smtpsOpts.tls.rejectUnauthorized, true);
  assert.equal(smtpsOpts.tls.minVersion, 'TLSv1.2');
  assert.ok(smtpsOpts.connectionTimeout > 0 && smtpsOpts.connectionTimeout <= 15000);
  assert.ok(smtpsOpts.greetingTimeout > 0 && smtpsOpts.greetingTimeout <= 15000);
  assert.ok(smtpsOpts.socketTimeout > 0 && smtpsOpts.socketTimeout <= 20000);

  // STARTTLS (587) must enforce requireTLS: true so plaintext downgrade is impossible
  const starttlsCfg = loadEmailConfig({
    ...validBaseEnv(),
    EMAIL_ENABLED: 'true',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
  });
  const starttlsOpts = buildSmtpTransportOptions(starttlsCfg);
  assert.equal(starttlsOpts.secure, false);
  assert.equal(starttlsOpts.requireTLS, true);
  assert.equal(starttlsOpts.tls.rejectUnauthorized, true);
  assert.equal(starttlsOpts.tls.minVersion, 'TLSv1.2');
});

test('Error sanitization & secret protection: SMTP password, tokens, and URIs are redacted from output', async () => {
  const secretPass = 'SuperSecretAppPass!9988';
  const rawErr = new Error(
    `Auth failed with ${secretPass} for mongodb+srv://u:p@host/db and #token=abcdef123456`
  );
  const sanitized = sanitizeMailError(rawErr, [secretPass]);
  assert.equal(sanitized.includes(secretPass), false);
  assert.equal(sanitized.includes('mongodb+srv://'), false);
  assert.equal(sanitized.includes('abcdef123456'), false);

  // Failing transport through runSmtpSmokeTest must never leak SMTP_PASS in JSON result
  const failingTransport = {
    async verify() {
      throw new Error(`535 Authentication failed for password ${secretPass}`);
    },
    async sendMail() {
      throw new Error('Should never send when verify fails');
    },
  };

  const failRes = await runSmtpSmokeTest({
    argv: [],
    env: validBaseEnv({ SMTP_PASS: secretPass }),
    transport: failingTransport,
  });
  assert.equal(failRes.status, 'FAIL');
  assert.equal(failRes.emailSent, false);
  assert.equal(JSON.stringify(failRes).includes(secretPass), false);
});

test('Smoke test CLI & recipient restrictions: verify-only never sends; --send restricts to authenticated mailbox only', async () => {
  // Reject arbitrary recipient flags or unknown flags
  assert.throws(() => parseCliArgs(['--to', 'external@example.com']), /Custom recipients are prohibited/);
  assert.throws(() => parseCliArgs(['--to=external@example.com']), /Custom recipients are prohibited/);
  assert.throws(() => parseCliArgs(['--unknown-flag']), /Unsupported argument/);

  const okCfg = loadEmailConfig({ ...validBaseEnv(), EMAIL_ENABLED: 'true' });
  assert.equal(resolveRestrictedRecipient(okCfg), 'pizzarush.notifications@gmail.com');
  assert.throws(
    () => resolveRestrictedRecipient(okCfg, 'other.person@gmail.com'),
    /Recipient restriction violation/
  );

  let verifyCalls = 0;
  const sentMails = [];
  const mockTransport = {
    async verify() {
      verifyCalls += 1;
      return true;
    },
    async sendMail(mail) {
      sentMails.push(mail);
      return {
        messageId: '<mock-msg-1@pizzarush.test>',
        accepted: [mail.to],
        rejected: [],
      };
    },
  };

  // 1. Default mode (no --send): calls verify() ONLY and sends ZERO emails
  const verifyOnlyRes = await runSmtpSmokeTest({
    argv: [],
    env: validBaseEnv(),
    transport: mockTransport,
  });
  assert.equal(verifyOnlyRes.status, 'PASS');
  assert.equal(verifyOnlyRes.mode, 'verify-only');
  assert.equal(verifyOnlyRes.emailSent, false);
  assert.equal(verifyCalls, 1);
  assert.equal(sentMails.length, 0);
  assert.equal(JSON.stringify(verifyOnlyRes).includes('fictional-app-password-secret-1234'), false);

  // 2. Explicit --send mode (mocked): sends exactly 1 branded email to authenticated mailbox with no verification tokens
  const sendRes = await runSmtpSmokeTest({
    argv: ['--send'],
    env: validBaseEnv(),
    transport: mockTransport,
  });
  assert.equal(sendRes.status, 'PASS');
  assert.equal(sendRes.mode, 'verify-and-send');
  assert.equal(sendRes.emailSent, true);
  assert.equal(sentMails.length, 1);
  assert.equal(sentMails[0].to, 'pizzarush.notifications@gmail.com');
  assert.equal(sentMails[0].subject, SMTP_TEST_EMAIL_SUBJECT);
  assert.ok(sentMails[0].html.includes('PIZZA RUSH'));
  assert.ok(sentMails[0].html.includes('Hot. Fast. Delivered.'));
  assert.ok(sentMails[0].text.includes('PIZZA RUSH'));
  assert.equal(sentMails[0].html.includes('#token='), false);
  assert.equal(sentMails[0].text.includes('#token='), false);
  assert.equal(JSON.stringify(sendRes).includes('fictional-app-password-secret-1234'), false);
});
