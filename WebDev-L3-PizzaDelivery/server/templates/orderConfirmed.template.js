const {
  escapeHtml,
  sanitizeHeaderText,
  sanitizePlainText,
  formatInrFromPaise,
  formatEmailTimestamp,
  buildSafeAppUrl,
  renderCommerceEmailLayout,
} = require('./commerceEmailLayout');

function renderOrderItemsHtml(items = [], currency = 'INR') {
  const rows = items
    .map((item) => {
      const name = escapeHtml(sanitizePlainText(item.nameSnapshot || 'Pizza Rush Item', 140));
      const qty = Math.max(1, Number(item.quantity) || 1);
      const sizeText = item.sizeLabel
        ? `<div style="font-size:12px;color:#6B7280;margin-top:2px;">Size: ${escapeHtml(sanitizePlainText(item.sizeLabel, 60))}</div>`
        : '';
      const customList =
        Array.isArray(item.customSelections) && item.customSelections.length > 0
          ? `<div style="font-size:12px;color:#6B7280;margin-top:2px;">Customizations: ${escapeHtml(
              item.customSelections
                .map((sel) => sanitizePlainText(sel.nameSnapshot, 60))
                .filter(Boolean)
                .join(', ')
            )}</div>`
          : '';
      const lineTotal = escapeHtml(formatInrFromPaise(item.lineTotalSnapshot, currency));

      return `<tr>
        <td style="padding:10px 0;border-bottom:1px solid #F0EAE3;vertical-align:top;font-size:14px;color:#111827;">
          <div style="font-weight:600;">${qty}&times; ${name}</div>
          ${sizeText}
          ${customList}
        </td>
        <td style="padding:10px 0 10px 12px;border-bottom:1px solid #F0EAE3;vertical-align:top;text-align:right;white-space:nowrap;font-size:14px;font-weight:700;color:#111827;">
          ${lineTotal}
        </td>
      </tr>`;
    })
    .join('');

  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin:12px 0;">
    ${rows}
  </table>`;
}

function formatDeliveryAddressLines(address) {
  if (!address || typeof address !== 'object') return [];
  const lines = [];
  if (address.recipientName) lines.push(sanitizePlainText(address.recipientName, 100));
  const street = [sanitizePlainText(address.line1, 200), sanitizePlainText(address.line2, 200)]
    .filter(Boolean)
    .join(', ');
  if (street) lines.push(street);
  const locality = [
    sanitizePlainText(address.city, 100),
    sanitizePlainText(address.state, 100),
    sanitizePlainText(address.postalCode, 20),
  ]
    .filter(Boolean)
    .join(', ');
  if (locality) lines.push(locality);
  if (address.country) lines.push(sanitizePlainText(address.country, 80));
  return lines;
}

function buildOrderConfirmedEmail({
  customerName,
  order,
  frontendUrl,
  confirmedAt = null,
}) {
  if (!order || !order.orderNumber) {
    throw new Error('Order snapshot with orderNumber is required for order confirmation email.');
  }

  const orderNumber = sanitizeHeaderText(order.orderNumber, 40);
  const safeCustomerName = sanitizePlainText(customerName || order.deliveryAddress?.recipientName || 'Customer', 100);
  const currency = sanitizeHeaderText(order.currency || 'INR', 8).toUpperCase() || 'INR';
  const items = Array.isArray(order.items) ? order.items : [];
  const subtotalText = formatInrFromPaise(order.subtotalAmount, currency);
  const taxText = formatInrFromPaise(order.taxAmount, currency);
  const deliveryFeeText = formatInrFromPaise(order.deliveryFeeAmount, currency);
  const totalText = formatInrFromPaise(order.totalAmount, currency);
  const timestampText = formatEmailTimestamp(confirmedAt || order.updatedAt || order.createdAt);
  const addressLines = formatDeliveryAddressLines(order.deliveryAddress);

  const trackUrl = buildSafeAppUrl(
    frontendUrl,
    `/track-order?orderNumber=${encodeURIComponent(orderNumber)}`
  );

  const subject = sanitizeHeaderText(`Your PIZZA RUSH order is confirmed — ${orderNumber}`);

  const addressHtml =
    addressLines.length > 0
      ? `<div style="margin-top:18px;padding:14px 16px;background-color:#FAF8F5;border:1px solid #ECE5DC;border-radius:10px;">
          <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:#78716C;margin-bottom:6px;">Delivery Destination</div>
          <div style="font-size:13.5px;line-height:1.55;color:#1F2937;">
            ${addressLines.map((line) => escapeHtml(line)).join('<br />')}
          </div>
        </div>`
      : '';

  const bodyHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#FAF8F5;border:1px solid #ECE5DC;border-radius:10px;padding:14px 16px;margin-bottom:18px;">
      <tr>
        <td style="font-size:13px;color:#57534E;padding:3px 0;">Order Number</td>
        <td style="font-size:13.5px;font-weight:700;color:#111827;text-align:right;padding:3px 0;">${escapeHtml(orderNumber)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:3px 0;">Payment Status</td>
        <td style="font-size:13.5px;font-weight:700;color:#065F46;text-align:right;padding:3px 0;">Verified &amp; Paid (${escapeHtml(currency)})</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:3px 0;">Order Stage</td>
        <td style="font-size:13.5px;font-weight:700;color:#111827;text-align:right;padding:3px 0;">Order Received</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:3px 0;">Confirmed At</td>
        <td style="font-size:13px;color:#374151;text-align:right;padding:3px 0;">${escapeHtml(timestampText)}</td>
      </tr>
    </table>

    <div style="font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:#78716C;margin-bottom:4px;">Order Items</div>
    ${renderOrderItemsHtml(items, currency)}

    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:8px;">
      <tr>
        <td style="font-size:13.5px;color:#57534E;padding:4px 0;">Subtotal</td>
        <td style="font-size:13.5px;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(subtotalText)}</td>
      </tr>
      <tr>
        <td style="font-size:13.5px;color:#57534E;padding:4px 0;">Tax</td>
        <td style="font-size:13.5px;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(taxText)}</td>
      </tr>
      <tr>
        <td style="font-size:13.5px;color:#57534E;padding:4px 0;">Delivery Fee</td>
        <td style="font-size:13.5px;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(deliveryFeeText)}</td>
      </tr>
      <tr>
        <td style="font-size:16px;font-weight:800;color:#111827;padding:10px 0 0;border-top:2px solid #E7E0D8;">Total Paid (${escapeHtml(currency)})</td>
        <td style="font-size:16px;font-weight:800;color:#B91C1C;text-align:right;padding:10px 0 0;border-top:2px solid #E7E0D8;">${escapeHtml(totalText)}</td>
      </tr>
    </table>

    ${addressHtml}
  `;

  const html = renderCommerceEmailLayout({
    subject,
    preheader: `Payment confirmed for order ${orderNumber} (${totalText}).`,
    badgeText: 'Order & Payment Confirmed',
    badgeTone: 'confirmed',
    heading: `Thank you for your order, ${safeCustomerName}!`,
    intro: `We have verified your payment and received order ${orderNumber}. Our kitchen queue has your order snapshot ready.`,
    bodyHtml,
    ctaLabel: 'Track Your Order',
    ctaUrl: trackUrl,
    footerNote:
      'Keep your order number handy to check live kitchen and delivery progress in your PIZZA RUSH account.',
  });

  const itemTextLines = items.map((item) => {
    const qty = Math.max(1, Number(item.quantity) || 1);
    const name = sanitizePlainText(item.nameSnapshot || 'Pizza Rush Item', 140);
    const size = item.sizeLabel ? ` (${sanitizePlainText(item.sizeLabel, 60)})` : '';
    const custom =
      Array.isArray(item.customSelections) && item.customSelections.length > 0
        ? ` [${item.customSelections.map((s) => sanitizePlainText(s.nameSnapshot, 60)).filter(Boolean).join(', ')}]`
        : '';
    return `- ${qty}x ${name}${size}${custom}: ${formatInrFromPaise(item.lineTotalSnapshot, currency)}`;
  });

  const text = [
    'PIZZA RUSH — Hot. Fast. Delivered.',
    '',
    `Thank you for your order, ${safeCustomerName}!`,
    `Your payment has been verified and order ${orderNumber} is confirmed.`,
    '',
    `Order Number: ${orderNumber}`,
    `Payment Status: Verified & Paid (${currency})`,
    'Order Stage: Order Received',
    `Confirmed At: ${timestampText}`,
    '',
    'Order Items:',
    ...itemTextLines,
    '',
    `Subtotal: ${subtotalText}`,
    `Tax: ${taxText}`,
    `Delivery Fee: ${deliveryFeeText}`,
    `Total Paid (${currency}): ${totalText}`,
    ...(addressLines.length > 0 ? ['', 'Delivery Destination:', ...addressLines] : []),
    ...(trackUrl ? ['', `Track your order: ${trackUrl}`] : []),
  ].join('\n');

  return { subject, html, text };
}

module.exports = {
  buildOrderConfirmedEmail,
};
