const path = require('node:path');
const dotenv = require('dotenv');
const { loadEmailConfig } = require('../config/email');
const { createEmailService, sanitizeMailError } = require('../services/emailService');

function parseCliArgs(argv = []) {
  let send = false;
  for (const arg of argv) {
    if (arg === '--send') {
      send = true;
    } else if (arg === '--') {
      continue;
    } else if (arg === '--to' || arg.startsWith('--to=')) {
      throw new Error(
        'Custom recipients are prohibited. SMTP smoke test emails may only be sent to the authenticated SMTP_USER mailbox.'
      );
    } else {
      throw new Error(`Unsupported argument: ${arg}. Allowed flag: --send`);
    }
  }
  return { send };
}

function resolveRestrictedRecipient(emailConfig, requestedRecipient = null) {
  const authenticatedMailbox =
    emailConfig && emailConfig.smtp && emailConfig.smtp.user
      ? emailConfig.smtp.user.trim().toLowerCase()
      : '';

  if (!authenticatedMailbox) {
    throw new Error('Authenticated SMTP_USER mailbox is required.');
  }

  if (requestedRecipient && requestedRecipient.trim().toLowerCase() !== authenticatedMailbox) {
    throw new Error(
      'Recipient restriction violation: test emails may only be sent to the authenticated SMTP mailbox.'
    );
  }

  return authenticatedMailbox;
}

async function runSmtpSmokeTest({ argv = [], env = process.env, transport = null } = {}) {
  const { send } = parseCliArgs(argv);

  // Process-local override ONLY: leaves server/.env and normal backend EMAIL_ENABLED=false unchanged.
  const processLocalEnv = {
    ...env,
    EMAIL_ENABLED: 'true',
  };

  const emailConfig = loadEmailConfig(processLocalEnv);
  if (!emailConfig.valid) {
    return {
      status: 'FAIL',
      mode: send ? 'verify-and-send' : 'verify-only',
      emailSent: false,
      error: emailConfig.validationError || 'Invalid SMTP configuration.',
    };
  }

  const emailService = createEmailService({ emailConfig, transport });

  try {
    const verifyResult = await emailService.verifyTransport();

    const baseResult = {
      status: 'PASS',
      mode: send ? 'verify-and-send' : 'verify-only',
      smtp: {
        host: emailConfig.smtp.host,
        port: emailConfig.smtp.port,
        secure: emailConfig.smtp.secure,
        tlsRejectUnauthorized: emailConfig.smtp.tls.rejectUnauthorized,
        tlsMinVersion: emailConfig.smtp.tls.minVersion,
        sender: emailConfig.from,
      },
      verify: {
        ok: verifyResult.verified,
        latencyMs: verifyResult.latencyMs,
      },
      emailSent: false,
    };

    if (!send) {
      return baseResult;
    }

    const recipient = resolveRestrictedRecipient(emailConfig);
    const sendResult = await emailService.sendSmtpTestEmail({ to: recipient });

    return {
      ...baseResult,
      emailSent: sendResult.sent,
      delivery: {
        recipient,
        messageId: sendResult.messageId,
        acceptedCount: sendResult.accepted.length,
        rejectedCount: sendResult.rejected.length,
        sentAtIso: sendResult.sentAtIso,
        note: 'Confirm message arrival manually in the authenticated mailbox.',
      },
    };
  } catch (error) {
    const secrets = emailConfig.smtp && emailConfig.smtp.pass ? [emailConfig.smtp.pass] : [];
    return {
      status: 'FAIL',
      mode: send ? 'verify-and-send' : 'verify-only',
      smtp: {
        host: emailConfig.smtp.host,
        port: emailConfig.smtp.port,
        secure: emailConfig.smtp.secure,
        tlsRejectUnauthorized: emailConfig.smtp.tls.rejectUnauthorized,
        tlsMinVersion: emailConfig.smtp.tls.minVersion,
      },
      emailSent: false,
      error: sanitizeMailError(error, secrets),
    };
  }
}

if (require.main === module) {
  dotenv.config({ path: path.resolve(__dirname, '../.env') });

  runSmtpSmokeTest({ argv: process.argv.slice(2), env: process.env })
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      process.exit(result.status === 'PASS' ? 0 : 1);
    })
    .catch((error) => {
      console.error(
        JSON.stringify(
          {
            status: 'FAIL',
            emailSent: false,
            error: sanitizeMailError(error, process.env.SMTP_PASS ? [process.env.SMTP_PASS] : []),
          },
          null,
          2
        )
      );
      process.exit(1);
    });
}

module.exports = {
  parseCliArgs,
  resolveRestrictedRecipient,
  runSmtpSmokeTest,
};
