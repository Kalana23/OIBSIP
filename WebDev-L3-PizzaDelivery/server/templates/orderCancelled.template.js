const {
  escapeHtml,
  sanitizeHeaderText,
  sanitizePlainText,
  formatInrFromPaise,
  formatEmailTimestamp,
  buildSafeAppUrl,
  renderCommerceEmailLayout,
} = require('./commerceEmailLayout');

function describeSafeCancellationReason(reasonCode) {
  const norm = String(reasonCode || '').trim().toLowerCase();
  if (norm === 'customer_cancelled' || norm.includes('customer')) {
    return {
      label: 'Cancelled at your request',
      detail:
        'This unpaid order was cancelled at your request and its held items were released. No payment was captured for this order.',
    };
  }
  if (norm === 'expired_unpaid_timeout' || norm.includes('expired')) {
    return {
      label: 'Payment hold expired',
      detail:
        'The 15-minute checkout payment window elapsed before payment confirmation completed, so this unpaid order was cancelled and its reserved inventory was released.',
    };
  }
  if (norm === 'payment_failed_confirmed' || norm.includes('failed')) {
    return {
      label: 'Payment was not completed',
      detail:
        'The payment provider confirmed that payment did not succeed, so this order was cancelled and no confirmed charge was recorded by PIZZA RUSH.',
    };
  }
  return {
    label: 'Order cancelled',
    detail:
      'This order has been cancelled and will not enter kitchen preparation. Cancellation alone does not constitute a processed refund.',
  };
}

function buildOrderCancelledEmail({
  customerName,
  order,
  cancellationCode = '',
  cancelledAt = null,
  frontendUrl,
}) {
  if (!order || !order.orderNumber) {
    throw new Error('Order snapshot with orderNumber is required for cancellation email.');
  }

  const orderNumber = sanitizeHeaderText(order.orderNumber, 40);
  const safeCustomerName = sanitizePlainText(
    customerName || order.deliveryAddress?.recipientName || 'Customer',
    100
  );
  const currency = sanitizeHeaderText(order.currency || 'INR', 8).toUpperCase() || 'INR';
  const totalText = formatInrFromPaise(order.totalAmount, currency);
  const timestampText = formatEmailTimestamp(cancelledAt || order.cancelledAt || order.updatedAt);
  const safeReason = describeSafeCancellationReason(cancellationCode || order.cancellationReason);

  const menuUrl = buildSafeAppUrl(frontendUrl, '/menu');
  const subject = sanitizeHeaderText(`Your PIZZA RUSH order has been cancelled — ${orderNumber}`);

  const bodyHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#FAF8F5;border:1px solid #ECE5DC;border-radius:10px;padding:14px 16px;margin-bottom:16px;">
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Order Number</td>
        <td style="font-size:13.5px;font-weight:700;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(orderNumber)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Order Status</td>
        <td style="font-size:13.5px;font-weight:700;color:#991B1B;text-align:right;padding:4px 0;">Cancelled</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Reason</td>
        <td style="font-size:13.5px;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(safeReason.label)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Order Amount</td>
        <td style="font-size:13.5px;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(totalText)} (${escapeHtml(currency)})</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Cancelled At</td>
        <td style="font-size:13px;color:#374151;text-align:right;padding:4px 0;">${escapeHtml(timestampText)}</td>
      </tr>
    </table>
    <p style="margin:0;font-size:14px;line-height:1.6;color:#374151;">
      ${escapeHtml(safeReason.detail)}
    </p>
  `;

  const html = renderCommerceEmailLayout({
    subject,
    preheader: `Order ${orderNumber} has been cancelled (${safeReason.label}).`,
    badgeText: 'Order Cancelled',
    badgeTone: 'danger',
    heading: `Order ${orderNumber} was cancelled`,
    intro: `Hello ${safeCustomerName}, we are confirming that your PIZZA RUSH order ${orderNumber} has been cancelled.`,
    bodyHtml,
    ctaLabel: 'Browse Menu',
    ctaUrl: menuUrl,
    footerNote:
      'If a separate verified refund is ever processed for an order, PIZZA RUSH sends a dedicated refund confirmation email once finalized by the payment provider.',
  });

  const text = [
    'PIZZA RUSH — Hot. Fast. Delivered.',
    '',
    `Hello ${safeCustomerName},`,
    `Your PIZZA RUSH order ${orderNumber} has been cancelled.`,
    '',
    `Order Number: ${orderNumber}`,
    'Order Status: Cancelled',
    `Reason: ${safeReason.label}`,
    `Order Amount: ${totalText} (${currency})`,
    `Cancelled At: ${timestampText}`,
    '',
    safeReason.detail,
    ...(menuUrl ? ['', `Browse the menu anytime: ${menuUrl}`] : []),
  ].join('\n');

  return { subject, html, text };
}

module.exports = {
  describeSafeCancellationReason,
  buildOrderCancelledEmail,
};
