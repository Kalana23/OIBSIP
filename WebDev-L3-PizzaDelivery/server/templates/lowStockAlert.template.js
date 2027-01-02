const {
  escapeHtml,
  sanitizeHeaderText,
  sanitizePlainText,
  formatEmailTimestamp,
  buildSafeAppUrl,
  renderCommerceEmailLayout,
} = require('./commerceEmailLayout');

/**
 * Low-Stock & Out-of-Stock Administrator Inventory Alert Template (Decision D-07).
 * Strictly excludes customer PII, order owner info, customer addresses, payment references,
 * and raw internal database IDs.
 */
function buildLowStockAlertEmail({
  ingredient,
  triggeredAt = null,
  frontendUrl,
  unitLabel = 'units',
}) {
  if (!ingredient || !ingredient.name) {
    throw new Error('Authoritative ingredient snapshot is required for low-stock alert email.');
  }

  const alertState = ingredient.stockAlertState;
  if (alertState !== 'low_stock' && alertState !== 'out_of_stock') {
    throw new Error(`Low-stock alert email cannot be rendered for state "${alertState}".`);
  }

  const isOut = alertState === 'out_of_stock';
  const safeName = sanitizeHeaderText(ingredient.name, 100);
  const safeCategory = sanitizePlainText(ingredient.category || 'ingredient', 40);
  const availableStock = Math.max(0, Number(ingredient.availableStock) || 0);
  const reservedStock = Math.max(0, Number(ingredient.reservedStock) || 0);
  const unreservedStock = Math.max(0, availableStock - reservedStock);
  const lowStockThreshold = Math.max(0, Number(ingredient.lowStockThreshold) || 0);
  const safeUnit = sanitizePlainText(unitLabel || 'units', 24);
  const timestampText = formatEmailTimestamp(triggeredAt || new Date());

  const adminUrl = buildSafeAppUrl(frontendUrl, '/admin');

  const subject = isOut
    ? sanitizeHeaderText(`PIZZA RUSH Urgent Inventory Alert — ${safeName}`)
    : sanitizeHeaderText(`PIZZA RUSH Inventory Alert — ${safeName}`);

  const stateLabel = isOut ? 'OUT OF STOCK' : 'LOW STOCK';

  const bodyHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:${isOut ? '#FEF2F2' : '#FFFBEB'};border:1px solid ${isOut ? '#FECACA' : '#FDE68A'};border-radius:10px;padding:14px 16px;margin-bottom:16px;">
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Ingredient</td>
        <td style="font-size:14px;font-weight:700;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(safeName)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Category</td>
        <td style="font-size:13.5px;color:#111827;text-align:right;padding:4px 0;text-transform:capitalize;">${escapeHtml(safeCategory)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Alert State</td>
        <td style="font-size:13.5px;font-weight:800;color:${isOut ? '#991B1B' : '#92400E'};text-align:right;padding:4px 0;">${escapeHtml(stateLabel)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Available Stock (On Hand)</td>
        <td style="font-size:13.5px;font-weight:700;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(String(availableStock))} ${escapeHtml(safeUnit)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Reserved Stock (Active Holds)</td>
        <td style="font-size:13.5px;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(String(reservedStock))} ${escapeHtml(safeUnit)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Unreserved Stock (Orderable)</td>
        <td style="font-size:14px;font-weight:800;color:${isOut ? '#991B1B' : '#92400E'};text-align:right;padding:4px 0;">${escapeHtml(String(unreservedStock))} ${escapeHtml(safeUnit)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Configured Low-Stock Threshold</td>
        <td style="font-size:13.5px;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(String(lowStockThreshold))} ${escapeHtml(safeUnit)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Recorded At</td>
        <td style="font-size:13px;color:#374151;text-align:right;padding:4px 0;">${escapeHtml(timestampText)}</td>
      </tr>
    </table>
    <p style="margin:0;font-size:14px;line-height:1.6;color:#374151;">
      ${
        isOut
          ? 'Unreserved stock has reached zero. New orders requiring this ingredient will be blocked until inventory is restocked in the Admin Dashboard.'
          : 'Unreserved stock is at or below the configured threshold. Review inventory levels and schedule a restock via the Admin Dashboard.'
      }
    </p>
  `;

  const html = renderCommerceEmailLayout({
    subject,
    preheader: `${stateLabel}: ${safeName} (${unreservedStock} ${safeUnit} unreserved, threshold ${lowStockThreshold}).`,
    badgeText: isOut ? 'Urgent: Out of Stock' : 'Low-Stock Warning',
    badgeTone: isOut ? 'danger' : 'warning',
    heading: isOut
      ? `Urgent: ${safeName} is out of stock`
      : `Low-stock alert for ${safeName}`,
    intro:
      'An authoritative committed inventory update left this active ingredient at or below its restock threshold.',
    bodyHtml,
    ctaLabel: 'Open Admin Inventory Dashboard',
    ctaUrl: adminUrl,
    footerNote:
      'Administrator inventory alert subject to a 6-hour per-ingredient cooldown (Decision D-07).',
  });

  const text = [
    'PIZZA RUSH — Hot. Fast. Delivered.',
    '',
    isOut
      ? `URGENT INVENTORY ALERT: ${safeName} is OUT OF STOCK`
      : `INVENTORY ALERT: ${safeName} is LOW STOCK`,
    '',
    `Ingredient: ${safeName}`,
    `Category: ${safeCategory}`,
    `Alert State: ${stateLabel}`,
    `Available Stock: ${availableStock} ${safeUnit}`,
    `Reserved Stock: ${reservedStock} ${safeUnit}`,
    `Unreserved Stock: ${unreservedStock} ${safeUnit}`,
    `Low-Stock Threshold: ${lowStockThreshold} ${safeUnit}`,
    `Recorded At: ${timestampText}`,
    '',
    isOut
      ? 'Unreserved stock has reached zero. Restock this ingredient in the Admin Dashboard.'
      : 'Unreserved stock is at or below threshold. Review and restock in the Admin Dashboard.',
    ...(adminUrl ? ['', `Admin Dashboard: ${adminUrl}`] : []),
  ].join('\n');

  return { subject, html, text };
}

module.exports = {
  buildLowStockAlertEmail,
};
