const { escapeHtml } = require('./verifyEmail.template');

function stripControlChars(value) {
  const str = String(value || '');
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 31 || code === 127) {
      out += ' ';
    } else {
      out += str[i];
    }
  }
  return out;
}

function sanitizeHeaderText(value, maxLen = 180) {
  return stripControlChars(value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizePlainText(value, maxLen = 400) {
  return stripControlChars(value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function formatInrFromPaise(paise, currency = 'INR') {
  const safeCurrency = sanitizeHeaderText(currency || 'INR', 8).toUpperCase() || 'INR';
  const amountNum = Number(paise);
  if (!Number.isFinite(amountNum) || amountNum < 0) {
    return safeCurrency === 'INR' ? '₹0.00' : `${safeCurrency} 0.00`;
  }
  const major = amountNum / 100;
  const formatted = major.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return safeCurrency === 'INR' ? `₹${formatted}` : `${safeCurrency} ${formatted}`;
}

function formatEmailTimestamp(value) {
  if (!value) return 'Recorded by PIZZA RUSH';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return 'Recorded by PIZZA RUSH';
  return `${d.toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}

function hasControlChars(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code === 0 || code === 10 || code === 13) return true;
  }
  return false;
}

function buildSafeAppUrl(baseUrl, relativePath = '/') {
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) return null;
  if (hasControlChars(baseUrl) || hasControlChars(String(relativePath || ''))) {
    return null;
  }
  try {
    const parsedBase = new URL(baseUrl.trim());
    if (parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:') {
      return null;
    }
    const cleanRel = String(relativePath || '/').startsWith('/')
      ? String(relativePath || '/')
      : `/${String(relativePath || '')}`;
    const full = new URL(cleanRel, parsedBase.origin);
    if (full.origin !== parsedBase.origin) {
      return null;
    }
    return full.toString();
  } catch {
    return null;
  }
}

const BADGE_STYLES = Object.freeze({
  confirmed: { bg: '#ECFDF5', border: '#A7F3D0', text: '#065F46' },
  fire: { bg: '#FFF7ED', border: '#FED7AA', text: '#9A3412' },
  info: { bg: '#EFF6FF', border: '#BFDBFE', text: '#1E40AF' },
  warning: { bg: '#FFFBEB', border: '#FDE68A', text: '#92400E' },
  danger: { bg: '#FEF2F2', border: '#FECACA', text: '#991B1B' },
});

/**
 * Shared Cinematic Inferno transactional email HTML shell.
 * - Conservative inline-styled table layout for broad email-client readability.
 * - Readable with images disabled (zero external images, zero tracking pixels, zero JS).
 * - High-contrast light card framed by warm charcoal + ember-red + gold brand accents.
 */
function renderCommerceEmailLayout({
  subject,
  preheader = '',
  badgeText = '',
  badgeTone = 'fire',
  heading,
  intro = '',
  bodyHtml = '',
  ctaLabel = '',
  ctaUrl = null,
  footerNote = 'This is an automated transactional update from PIZZA RUSH.',
}) {
  const safeSubject = escapeHtml(sanitizeHeaderText(subject, 180));
  const safePreheader = escapeHtml(sanitizePlainText(preheader, 160));
  const safeHeading = escapeHtml(sanitizePlainText(heading, 180));
  const safeIntro = intro ? escapeHtml(sanitizePlainText(intro, 400)) : '';
  const safeFooter = escapeHtml(sanitizePlainText(footerNote, 300));
  const badgeStyle = BADGE_STYLES[badgeTone] || BADGE_STYLES.fire;
  const safeBadge = badgeText ? escapeHtml(sanitizePlainText(badgeText, 80)) : '';
  const safeCtaUrl = ctaUrl ? escapeHtml(ctaUrl) : '';
  const safeCtaLabel = ctaLabel ? escapeHtml(sanitizePlainText(ctaLabel, 80)) : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeSubject}</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F1EC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1C1917;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${safePreheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F1EC;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#FFFFFF;border-radius:14px;overflow:hidden;border:1px solid #E7E0D8;">
          <tr>
            <td style="background-color:#D71920;height:4px;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="background-color:#141110;padding:26px 28px;text-align:center;">
              <div style="font-size:24px;font-weight:800;letter-spacing:2px;color:#FFF5E6;line-height:1.2;">PIZZA RUSH</div>
              <div style="margin-top:6px;font-size:12px;font-weight:600;letter-spacing:1.4px;text-transform:uppercase;color:#FFB547;">Hot. Fast. Delivered.</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 26px;">
              ${
                safeBadge
                  ? `<div style="margin-bottom:14px;"><span style="display:inline-block;padding:5px 12px;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:0.4px;background-color:${badgeStyle.bg};border:1px solid ${badgeStyle.border};color:${badgeStyle.text};">${safeBadge}</span></div>`
                  : ''
              }
              <h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:#111827;font-weight:700;">${safeHeading}</h1>
              ${
                safeIntro
                  ? `<p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#374151;">${safeIntro}</p>`
                  : ''
              }
              ${bodyHtml}
              ${
                safeCtaUrl && safeCtaLabel
                  ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px 0 12px;">
                      <tr>
                        <td align="center" style="border-radius:8px;background-color:#D71920;">
                          <a href="${safeCtaUrl}" style="display:inline-block;padding:13px 24px;font-size:14px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:8px;">${safeCtaLabel}</a>
                        </td>
                      </tr>
                    </table>
                    <p style="margin:0 0 18px;font-size:12px;line-height:1.5;color:#6B7280;word-break:break-all;">
                      Direct link: <a href="${safeCtaUrl}" style="color:#991B1B;text-decoration:underline;">${safeCtaUrl}</a>
                    </p>`
                  : ''
              }
              <hr style="border:none;border-top:1px solid #E7E0D8;margin:22px 0 14px;" />
              <p style="margin:0;font-size:12px;line-height:1.6;color:#6B7280;">${safeFooter}</p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#1C1917;padding:16px 26px;text-align:center;font-size:12px;color:#D6D3D1;">
              &copy; PIZZA RUSH &bull; Hot. Fast. Delivered.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

module.exports = {
  escapeHtml,
  sanitizeHeaderText,
  sanitizePlainText,
  formatInrFromPaise,
  formatEmailTimestamp,
  buildSafeAppUrl,
  renderCommerceEmailLayout,
};
