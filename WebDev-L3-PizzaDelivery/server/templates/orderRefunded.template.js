const {
  escapeHtml,
  sanitizeHeaderText,
  sanitizePlainText,
  formatInrFromPaise,
  formatEmailTimestamp,
  buildSafeAppUrl,
  renderCommerceEmailLayout,
} = require('./commerceEmailLayout');

function buildOrderRefundedEmail({
  customerName,
  order,
  payment,
  refundedAt = null,
  frontendUrl,
}) {
  if (!order || !order.orderNumber) {
    throw new Error('Order snapshot with orderNumber is required for processed refund email.');
  }
  if (!payment || payment.refundStatus !== 'processed' || payment.verificationStatus !== 'refunded') {
    throw new Error('Processed refund email requires a confirmed processed primary refund.');
  }

  const orderNumber = sanitizeHeaderText(order.orderNumber, 40);
  const safeCustomerName = sanitizePlainText(
    customerName || order.deliveryAddress?.recipientName || 'Customer',
    100
  );
  const currency = sanitizeHeaderText(payment.currency || order.currency || 'INR', 8).toUpperCase() || 'INR';
  const refundAmount = Number.isInteger(payment.refundAmount) ? payment.refundAmount : payment.amount;
  const refundAmountText = formatInrFromPaise(refundAmount, currency);
  const timestampText = formatEmailTimestamp(refundedAt || payment.refundedAt || payment.updatedAt);

  const safeRefundRef =
    typeof payment.refundId === 'string' &&
    payment.refundId.trim() &&
    !payment.refundId.startsWith('pending_refund:')
      ? sanitizePlainText(payment.refundId, 80)
      : null;

  const accountUrl = buildSafeAppUrl(frontendUrl, '/account');
  const subject = sanitizeHeaderText(`Your PIZZA RUSH refund has been processed — ${orderNumber}`);

  const bodyHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#FAF8F5;border:1px solid #ECE5DC;border-radius:10px;padding:14px 16px;margin-bottom:16px;">
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Order Number</td>
        <td style="font-size:13.5px;font-weight:700;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(orderNumber)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Refund Status</td>
        <td style="font-size:13.5px;font-weight:700;color:#1E40AF;text-align:right;padding:4px 0;">Processed</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Refunded Amount</td>
        <td style="font-size:15px;font-weight:800;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(refundAmountText)} (${escapeHtml(currency)})</td>
      </tr>
      ${
        safeRefundRef
          ? `<tr>
              <td style="font-size:13px;color:#57534E;padding:4px 0;">Refund Reference</td>
              <td style="font-size:13px;font-family:monospace;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(safeRefundRef)}</td>
            </tr>`
          : ''
      }
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Processed At</td>
        <td style="font-size:13px;color:#374151;text-align:right;padding:4px 0;">${escapeHtml(timestampText)}</td>
      </tr>
    </table>
    <p style="margin:0;font-size:14px;line-height:1.6;color:#374151;">
      Your full primary payment refund has been confirmed as processed by the payment provider. Settlement timing to your original payment method depends on your bank or card issuer.
    </p>
  `;

  const html = renderCommerceEmailLayout({
    subject,
    preheader: `Full refund of ${refundAmountText} processed for order ${orderNumber}.`,
    badgeText: 'Refund Processed',
    badgeTone: 'info',
    heading: `Refund confirmed for order ${orderNumber}`,
    intro: `Hello ${safeCustomerName}, your full refund of ${refundAmountText} (${currency}) has been confirmed as processed.`,
    bodyHtml,
    ctaLabel: 'View Order History',
    ctaUrl: accountUrl,
    footerNote:
      'Keep your refund reference for your records. You can review your order receipt anytime inside your PIZZA RUSH account.',
  });

  const text = [
    'PIZZA RUSH — Hot. Fast. Delivered.',
    '',
    `Hello ${safeCustomerName},`,
    `Your full refund for order ${orderNumber} has been processed.`,
    '',
    `Order Number: ${orderNumber}`,
    'Refund Status: Processed',
    `Refunded Amount: ${refundAmountText} (${currency})`,
    ...(safeRefundRef ? [`Refund Reference: ${safeRefundRef}`] : []),
    `Processed At: ${timestampText}`,
    '',
    'Settlement timing to your original payment method depends on your bank or card issuer.',
    ...(accountUrl ? ['', `View your orders: ${accountUrl}`] : []),
  ].join('\n');

  return { subject, html, text };
}

module.exports = {
  buildOrderRefundedEmail,
};
