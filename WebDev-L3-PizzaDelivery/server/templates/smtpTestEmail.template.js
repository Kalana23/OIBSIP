const { escapeHtml } = require('./verifyEmail.template');

const SMTP_TEST_EMAIL_SUBJECT = 'PIZZA RUSH — SMTP Delivery Test';

function buildSmtpTestEmail({ smtpHost, smtpPort, secure, sentAtIso }) {
  const safeHost = escapeHtml(smtpHost || 'smtp');
  const safePort = escapeHtml(String(smtpPort || ''));
  const safeMode = escapeHtml(secure ? 'Implicit TLS (SMTPS)' : 'STARTTLS (Required)');
  const safeTimestamp = escapeHtml(sentAtIso || new Date().toISOString());

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(SMTP_TEST_EMAIL_SUBJECT)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f8f5f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2937;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8f5f2;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background-color:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #ece7e1;">
          <tr>
            <td style="background-color:#c81e1e;padding:28px 32px;text-align:center;">
              <h1 style="margin:0;font-size:26px;letter-spacing:1.5px;color:#ffffff;">PIZZA RUSH</h1>
              <p style="margin:6px 0 0;font-size:13px;letter-spacing:0.6px;color:#fde8e8;">Hot. Fast. Delivered.</p>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <h2 style="margin:0 0 14px;font-size:20px;color:#111827;">SMTP Delivery Test Confirmed</h2>
              <p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#374151;">
                This message confirms that the PIZZA RUSH backend SMTP transport authenticated over TLS and delivered a test email to the configured notification mailbox.
              </p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="8" style="background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;font-size:13px;color:#374151;margin-bottom:20px;">
                <tr>
                  <td style="font-weight:600;width:150px;">SMTP Host</td>
                  <td>${safeHost}:${safePort}</td>
                </tr>
                <tr>
                  <td style="font-weight:600;">Transport Security</td>
                  <td>${safeMode} (TLS certificate verified)</td>
                </tr>
                <tr>
                  <td style="font-weight:600;">Sent At (UTC)</td>
                  <td>${safeTimestamp}</td>
                </tr>
              </table>
              <p style="margin:0;font-size:12px;line-height:1.5;color:#6b7280;">
                This is a manual developer smoke test message. No account verification tokens, passwords, or customer credentials are included in this email.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#f9fafb;padding:16px 32px;text-align:center;font-size:12px;color:#9ca3af;">
              &copy; PIZZA RUSH &bull; Hot. Fast. Delivered.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    'PIZZA RUSH — Hot. Fast. Delivered.',
    '',
    'SMTP Delivery Test Confirmed',
    '',
    'This message confirms that the PIZZA RUSH backend SMTP transport authenticated over TLS and delivered a test email to the configured notification mailbox.',
    '',
    `SMTP Host: ${smtpHost}:${smtpPort}`,
    `Transport Security: ${secure ? 'Implicit TLS (SMTPS)' : 'STARTTLS (Required)'} (TLS certificate verified)`,
    `Sent At (UTC): ${sentAtIso || new Date().toISOString()}`,
    '',
    'This is a manual developer smoke test message. No account verification tokens, passwords, or customer credentials are included.',
  ].join('\n');

  return {
    subject: SMTP_TEST_EMAIL_SUBJECT,
    html,
    text,
  };
}

module.exports = {
  buildSmtpTestEmail,
  SMTP_TEST_EMAIL_SUBJECT,
};
