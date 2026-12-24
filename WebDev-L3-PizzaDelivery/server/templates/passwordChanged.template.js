const { escapeHtml } = require('./verifyEmail.template');

const PASSWORD_CHANGED_SUBJECT = 'Your PIZZA RUSH password has been changed';

function buildPasswordChangedEmail({ fullName, changedAtIso }) {
  const safeName = escapeHtml(fullName || 'Pizza Lover');
  const safeTimestamp = escapeHtml(changedAtIso || new Date().toISOString());

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(PASSWORD_CHANGED_SUBJECT)}</title>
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
              <h2 style="margin:0 0 14px;font-size:20px;color:#111827;">Security Notice: Password Changed</h2>
              <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#374151;">
                Hello ${safeName}, this email confirms that the password for your PIZZA RUSH account was successfully changed.
              </p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="10" style="background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;font-size:13px;color:#374151;margin-bottom:20px;">
                <tr>
                  <td style="font-weight:600;width:140px;">Changed At (UTC)</td>
                  <td>${safeTimestamp}</td>
                </tr>
                <tr>
                  <td style="font-weight:600;">Active Sessions</td>
                  <td>All previous sign-in sessions have been invalidated.</td>
                </tr>
              </table>
              <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#4b5563;">
                If you made this change, no further action is needed—you can now sign in with your new password.
              </p>
              <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0;" />
              <p style="margin:0;font-size:12px;line-height:1.5;color:#991b1b;">
                <strong>Did not make this change?</strong> Immediately request a new password reset and contact PIZZA RUSH support to secure your account.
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
    'Security Notice: Password Changed',
    '',
    `Hello ${fullName || 'Pizza Lover'},`,
    'This email confirms that the password for your PIZZA RUSH account was successfully changed.',
    `Changed At (UTC): ${changedAtIso || new Date().toISOString()}`,
    'All previous sign-in sessions have been invalidated.',
    '',
    'If you made this change, you can now sign in with your new password.',
    'If you did not make this change, immediately reset your password and contact PIZZA RUSH support.',
  ].join('\n');

  return {
    subject: PASSWORD_CHANGED_SUBJECT,
    html,
    text,
  };
}

module.exports = {
  buildPasswordChangedEmail,
  PASSWORD_CHANGED_SUBJECT,
};
