const { escapeHtml } = require('./verifyEmail.template');

const PASSWORD_RESET_SUBJECT = 'Reset your PIZZA RUSH password';

function buildPasswordResetEmail({ fullName, resetUrl, expiresMinutes = 15 }) {
  const safeName = escapeHtml(fullName || 'Pizza Lover');
  const safeUrl = escapeHtml(resetUrl);
  const safeExpiry = escapeHtml(String(expiresMinutes));

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(PASSWORD_RESET_SUBJECT)}</title>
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
              <h2 style="margin:0 0 14px;font-size:20px;color:#111827;">Hello, ${safeName}</h2>
              <p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#374151;">
                We received a request to reset the password for your PIZZA RUSH account. Use the button below to choose a new password.
              </p>
              <table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px 0;">
                <tr>
                  <td align="center" style="border-radius:8px;background-color:#c81e1e;">
                    <a href="${safeUrl}" style="display:inline-block;padding:14px 28px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">
                      Reset Password
                    </a>
                  </td>
                </tr>
              </table>
              <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#4b5563;">
                This password reset link will expire in <strong>${safeExpiry} minutes</strong> and can only be used once. Completing a password reset will sign out all existing sessions.
              </p>
              <p style="margin:0 0 8px;font-size:13px;color:#6b7280;">
                If the button above does not work, copy and paste this link into your browser:
              </p>
              <p style="margin:0 0 22px;font-size:12px;line-height:1.5;word-break:break-all;color:#991b1b;background-color:#fef2f2;padding:10px 12px;border-radius:6px;">
                ${safeUrl}
              </p>
              <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0;" />
              <p style="margin:0;font-size:12px;line-height:1.5;color:#6b7280;">
                <strong>Security Warning:</strong> If you did not request a password reset, please ignore this email and do not share this link with anyone. Your password will remain unchanged unless you complete the reset form.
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
    `Hello, ${fullName || 'Pizza Lover'}`,
    '',
    'We received a request to reset the password for your PIZZA RUSH account.',
    'Reset your password using the link below:',
    resetUrl,
    '',
    `This link expires in ${expiresMinutes} minutes and can only be used once.`,
    'Completing a password reset will invalidate all existing active sessions.',
    '',
    'Security Warning: If you did not request a password reset, please ignore this email and do not share this link. Your password will remain unchanged.',
  ].join('\n');

  return {
    subject: PASSWORD_RESET_SUBJECT,
    html,
    text,
  };
}

module.exports = {
  buildPasswordResetEmail,
  PASSWORD_RESET_SUBJECT,
};
