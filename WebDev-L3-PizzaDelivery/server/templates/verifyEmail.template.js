function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildVerificationEmail({ fullName, verificationUrl, expiresMinutes = 60 }) {
  const safeName = escapeHtml(fullName || 'Pizza Lover');
  const safeUrl = escapeHtml(verificationUrl);
  const safeExpiry = escapeHtml(String(expiresMinutes));
  const subject = 'Verify your PIZZA RUSH account';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${subject}</title>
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
              <h2 style="margin:0 0 14px;font-size:20px;color:#111827;">Welcome to PIZZA RUSH, ${safeName}!</h2>
              <p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#374151;">
                Thanks for creating your PIZZA RUSH account. Before you can sign in and start customizing your pizzas, please verify your email address.
              </p>
              <table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px 0;">
                <tr>
                  <td align="center" style="border-radius:8px;background-color:#c81e1e;">
                    <a href="${safeUrl}" style="display:inline-block;padding:14px 28px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">
                      Verify Email Address
                    </a>
                  </td>
                </tr>
              </table>
              <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#4b5563;">
                For your security, you will be asked to confirm your registration password on the verification page. This verification link will expire in <strong>${safeExpiry} minutes</strong> and can only be used once.
              </p>
              <p style="margin:0 0 8px;font-size:13px;color:#6b7280;">
                If the button above does not work, copy and paste the link below into your browser:
              </p>
              <p style="margin:0 0 22px;font-size:12px;line-height:1.5;word-break:break-all;color:#991b1b;background-color:#fef2f2;padding:10px 12px;border-radius:6px;">
                ${safeUrl}
              </p>
              <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0;" />
              <p style="margin:0;font-size:12px;line-height:1.5;color:#6b7280;">
                Did not sign up for PIZZA RUSH? You can safely ignore this email—no account will be activated without your verification and password confirmation.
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
    `Welcome to PIZZA RUSH, ${fullName || 'Pizza Lover'}!`,
    '',
    'Please verify your email address to activate your account:',
    verificationUrl,
    '',
    `This link expires in ${expiresMinutes} minutes and can only be used once.`,
    'For your security, you will be asked to confirm your registration password on the verification page.',
    '',
    'If you did not create a PIZZA RUSH account, you can safely ignore this email.',
  ].join('\n');

  return {
    subject,
    html,
    text,
  };
}

module.exports = {
  buildVerificationEmail,
  escapeHtml,
};
