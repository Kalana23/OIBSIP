const test = require('node:test');
const assert = require('node:assert/strict');

const {
  MAX_ALLOWED_QA_EMAILS,
  parseCliArgs,
  buildIsolatedEmailConfig,
  createGuardedQaTransport,
  runControlledSmtpQa,
} = require('../scripts/step29CSmtpCommerceQa');

test('STEP 29C SMTP QA Harness — enforces dry-run default, explicit recipient approval, single-recipient allowlist, 4-email cap & strict TLS', async () => {
  // 1. Default is non-sending dry-run
  const defCli = parseCliArgs([]);
  assert.equal(defCli.mode, 'dry-run');
  assert.equal(defCli.confirmRecipientApproval, false);

  // 2. Bare --send-real or missing confirmation is blocked with zero network activity
  assert.throws(() => parseCliArgs(['--send-real']), /--approved-recipient/i);
  assert.throws(
    () => parseCliArgs(['--send-real', '--approved-recipient', 'dev@gmail.com']),
    /--confirm-recipient-approval/i
  );
  assert.throws(
    () => parseCliArgs(['--confirm-recipient-approval']),
    /cannot be used without --send-real/i
  );
  assert.throws(
    () =>
      parseCliArgs([
        '--send-real',
        '--approved-recipient',
        'qa@example.com',
        '--confirm-recipient-approval',
      ]),
    /non-placeholder/i
  );
  assert.throws(
    () =>
      parseCliArgs([
        '--dry-run',
        '--send-real',
        '--approved-recipient',
        'dev@gmail.com',
        '--confirm-recipient-approval',
      ]),
    /cannot combine/i
  );

  // 3. Valid explicit real-send CLI args parse cleanly
  const realCli = parseCliArgs([
    '--send-real',
    '--approved-recipient',
    'Dev.Approved@gmail.com',
    '--confirm-recipient-approval',
  ]);
  assert.equal(realCli.mode, 'send-real');
  assert.equal(realCli.approvedRecipient, 'dev.approved@gmail.com');
  assert.equal(realCli.confirmRecipientApproval, true);

  // 4. Real mode enforces smtp.gmail.com:465 strict TLS
  assert.throws(
    () =>
      buildIsolatedEmailConfig({
        mode: 'send-real',
        approvedRecipient: 'dev@gmail.com',
        smtpEnv: {
          SMTP_HOST: 'smtp.other.test',
          SMTP_PORT: '465',
          SMTP_SECURE: 'true',
          SMTP_USER: 'sender@gmail.com',
          SMTP_PASS: 'apppassword1234',
          EMAIL_FROM: 'PIZZA RUSH <sender@gmail.com>',
        },
      }),
    /smtp\.gmail\.com/i
  );
  assert.throws(
    () =>
      buildIsolatedEmailConfig({
        mode: 'send-real',
        approvedRecipient: 'dev@gmail.com',
        smtpEnv: {
          SMTP_HOST: 'smtp.gmail.com',
          SMTP_PORT: '587',
          SMTP_SECURE: 'false',
          SMTP_USER: 'sender@gmail.com',
          SMTP_PASS: 'apppassword1234',
          EMAIL_FROM: 'PIZZA RUSH <sender@gmail.com>',
        },
      }),
    /port 465/i
  );

  // 5. Guarded transport blocks unapproved recipients and enforces exact 4-email ceiling
  let underlyingCalls = 0;
  const guarded = createGuardedQaTransport({
    underlyingTransport: {
      async verify() {
        return true;
      },
      async sendMail(opts) {
        underlyingCalls += 1;
        return { messageId: `<mock-${underlyingCalls}@local>`, accepted: [opts.to], rejected: [] };
      },
    },
    approvedRecipient: 'approved@gmail.com',
    maxEmails: MAX_ALLOWED_QA_EMAILS,
    mode: 'dry-run',
  });

  await assert.rejects(
    () => guarded.sendMail({ to: 'stranger@gmail.com', subject: 'Test', html: '<p>x</p>', text: 'x' }),
    /blocked unapproved address/i
  );
  await assert.rejects(
    () =>
      guarded.sendMail({
        to: 'approved@gmail.com',
        cc: 'extra@gmail.com',
        subject: 'CC Test',
        html: '<p>x</p>',
        text: 'x',
      }),
    /forbids CC and BCC/i
  );
  await assert.rejects(
    () =>
      guarded.sendMail({
        to: 'approved@gmail.com',
        bcc: 'hidden@gmail.com',
        subject: 'BCC Test',
        html: '<p>x</p>',
        text: 'x',
      }),
    /forbids CC and BCC/i
  );
  await assert.rejects(
    () =>
      guarded.sendMail({
        to: 'approved@gmail.com',
        envelope: { from: 'sender@gmail.com', to: ['approved@gmail.com', 'extra@gmail.com'] },
        subject: 'Envelope Test',
        html: '<p>x</p>',
        text: 'x',
      }),
    /extra or unapproved SMTP envelope/i
  );
  assert.equal(underlyingCalls, 0);

  for (let i = 1; i <= MAX_ALLOWED_QA_EMAILS; i += 1) {
    await guarded.sendMail({
      to: 'approved@gmail.com',
      subject: `Test ${i}`,
      html: `<p>${'x'.repeat(120)}</p>`,
      text: 'y'.repeat(50),
    });
  }
  await assert.rejects(
    () => guarded.sendMail({ to: 'approved@gmail.com', subject: 'Fifth', html: '<p>x</p>', text: 'x' }),
    /attempt budget exhausted/i
  );
  assert.equal(underlyingCalls, MAX_ALLOWED_QA_EMAILS);
  assert.equal(guarded.getSummary().blockedCount, 5);

  // 6. Failed and uncertain submissions count toward the 4-attempt budget (no retry bypass)
  let failCalls = 0;
  const failingGuarded = createGuardedQaTransport({
    underlyingTransport: {
      async verify() {
        return true;
      },
      async sendMail() {
        failCalls += 1;
        const err = new Error(failCalls % 2 === 0 ? 'Connection timed out' : '550 Rejected');
        err.code = failCalls % 2 === 0 ? 'ETIMEDOUT' : 'EENVELOPE';
        throw err;
      },
    },
    approvedRecipient: 'approved@gmail.com',
    maxEmails: MAX_ALLOWED_QA_EMAILS,
    mode: 'send-real',
  });
  for (let i = 1; i <= MAX_ALLOWED_QA_EMAILS; i += 1) {
    await assert.rejects(() =>
      failingGuarded.sendMail({
        to: 'approved@gmail.com',
        subject: `Fail ${i}`,
        html: `<p>${'x'.repeat(120)}</p>`,
        text: 'y'.repeat(50),
      })
    );
  }
  await assert.rejects(
    () =>
      failingGuarded.sendMail({
        to: 'approved@gmail.com',
        subject: 'Fifth After Failures',
        html: '<p>x</p>',
        text: 'x',
      }),
    /attempt budget exhausted/i
  );
  assert.equal(failCalls, MAX_ALLOWED_QA_EMAILS);
  const failSummary = failingGuarded.getSummary();
  assert.equal(failSummary.attemptCount, 4);
  assert.equal(failSummary.smtpAcceptedCount, 0);
  assert.equal(failSummary.smtpRejectedCount, 2);
  assert.equal(failSummary.smtpDeliveryUncertainCount, 2);
});

test('STEP 29C Isolated Dry-Run — generates exact 4 synthetic QA emails (SMTP-01..SMTP-04) on disposable replica set with 0 external calls', async () => {
  const result = await runControlledSmtpQa({
    mode: 'dry-run',
    approvedRecipient: 'qa-dryrun@pizzarush.local',
    confirmRecipientApproval: false,
  });

  assert.equal(result.status, 'PASS');
  assert.equal(result.mode, 'dry-run');
  assert.equal(result.liveAtlasWrites, 0);
  assert.equal(result.externalRazorpayCalls, 0);
  assert.equal(result.smtpSummary.externalAuthAttempts, 0);
  assert.equal(result.smtpSummary.externalEmailsSent, 0);
  assert.equal(result.smtpSummary.sentCount, 4);
  assert.equal(result.smtpSummary.blockedCount, 0);
  assert.deepEqual(
    result.smtpSummary.records.map((r) => r.id),
    ['SMTP-01', 'SMTP-02', 'SMTP-03', 'SMTP-04']
  );

  for (const rec of result.smtpSummary.records) {
    assert.equal(rec.recipient, 'qa-dryrun@pizzarush.local');
    assert.equal(rec.templateGenerated, true);
    assert.equal(rec.hasHtml, true);
    assert.equal(rec.hasPlainText, true);
    assert.equal(rec.untrustedLinksCount, 0);
    assert.equal(rec.containsCustomerPii, false);
    assert.deepEqual(rec.envelopeRecipients, ['qa-dryrun@pizzarush.local']);
    assert.ok(rec.subject.startsWith(`[PIZZA RUSH QA — ${rec.id}]`));
    assert.equal(rec.smtpProviderAccepted, false);
    assert.equal(rec.fakeTransportCaptured, true);
  }

  assert.equal(result.businessVerification.paymentVerifiedOutcome, 'VERIFIED');
  assert.equal(result.businessVerification.fulfillmentStatusUpdatedTo, 'in_kitchen');
  assert.equal(result.businessVerification.refundOutcome, 'REFUNDED');
  assert.equal(result.businessVerification.lowStockAlertStateAfter, 'low_stock');
  assert.equal(result.businessVerification.lowStockAvailableAfter, 8);
});
