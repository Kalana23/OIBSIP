const {
  escapeHtml,
  sanitizeHeaderText,
  sanitizePlainText,
  formatInrFromPaise,
  formatEmailTimestamp,
  buildSafeAppUrl,
  renderCommerceEmailLayout,
} = require('./commerceEmailLayout');

const FULFILLMENT_EMAIL_STAGE_META = Object.freeze({
  in_kitchen: {
    subjectPrefix: 'Your pizza is being prepared!',
    badgeText: 'In Kitchen',
    badgeTone: 'fire',
    heading: 'Your order is now in the kitchen',
    intro:
      'Our kitchen team has started hand-stretching and stone-baking your order. We will let you know as soon as it is dispatched.',
    stepIndex: 1,
  },
  sent_to_delivery: {
    subjectPrefix: 'Your PIZZA RUSH order is on its way!',
    badgeText: 'Out for Delivery',
    badgeTone: 'info',
    heading: 'Your order is out for delivery',
    intro:
      'Your order has left the kitchen and has been dispatched toward your delivery address.',
    stepIndex: 2,
  },
  delivered: {
    subjectPrefix: 'Your PIZZA RUSH order has been delivered',
    badgeText: 'Delivered',
    badgeTone: 'confirmed',
    heading: 'Your PIZZA RUSH order has been delivered',
    intro:
      'Your order has reached its delivered status. We hope you enjoy your meal!',
    stepIndex: 3,
  },
});

const PROGRESS_LABELS = Object.freeze([
  'Order Received',
  'In Kitchen',
  'Out for Delivery',
  'Delivered',
]);

function renderStageProgressHtml(activeIndex) {
  const cells = PROGRESS_LABELS.map((label, idx) => {
    const isCompleted = idx < activeIndex;
    const isCurrent = idx === activeIndex;
    const bg = isCurrent ? '#D71920' : isCompleted ? '#065F46' : '#F3F4F6';
    const color = isCurrent || isCompleted ? '#FFFFFF' : '#6B7280';
    const marker = isCompleted ? '&#10003; ' : isCurrent ? '&#9679; ' : '';
    return `<td style="padding:8px 6px;text-align:center;font-size:11.5px;font-weight:700;background-color:${bg};color:${color};border-radius:6px;">${marker}${escapeHtml(label)}</td>`;
  }).join('<td style="width:6px;"></td>');

  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:14px 0 18px;">
    <tr>${cells}</tr>
  </table>`;
}

function buildOrderStatusEmail({
  customerName,
  order,
  fulfillmentStatus,
  changedAt = null,
  frontendUrl,
}) {
  const meta = FULFILLMENT_EMAIL_STAGE_META[fulfillmentStatus];
  if (!meta) {
    throw new Error(`Unsupported fulfillment email stage "${fulfillmentStatus}".`);
  }
  if (!order || !order.orderNumber) {
    throw new Error('Order snapshot with orderNumber is required for order status email.');
  }

  const orderNumber = sanitizeHeaderText(order.orderNumber, 40);
  const safeCustomerName = sanitizePlainText(
    customerName || order.deliveryAddress?.recipientName || 'Customer',
    100
  );
  const currency = sanitizeHeaderText(order.currency || 'INR', 8).toUpperCase() || 'INR';
  const totalText = formatInrFromPaise(order.totalAmount, currency);
  const itemCount = Array.isArray(order.items)
    ? order.items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)
    : 0;
  const timestampText = formatEmailTimestamp(changedAt || order.updatedAt);

  const trackUrl = buildSafeAppUrl(
    frontendUrl,
    `/track-order?orderNumber=${encodeURIComponent(orderNumber)}`
  );

  const subject = sanitizeHeaderText(`${meta.subjectPrefix} — ${orderNumber}`);

  const bodyHtml = `
    ${renderStageProgressHtml(meta.stepIndex)}
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#FAF8F5;border:1px solid #ECE5DC;border-radius:10px;padding:14px 16px;">
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Order Number</td>
        <td style="font-size:13.5px;font-weight:700;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(orderNumber)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Current Status</td>
        <td style="font-size:13.5px;font-weight:700;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(meta.badgeText)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Items &amp; Paid Total</td>
        <td style="font-size:13.5px;color:#111827;text-align:right;padding:4px 0;">${escapeHtml(String(itemCount))} item(s) &bull; ${escapeHtml(totalText)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#57534E;padding:4px 0;">Updated At</td>
        <td style="font-size:13px;color:#374151;text-align:right;padding:4px 0;">${escapeHtml(timestampText)}</td>
      </tr>
    </table>
  `;

  const html = renderCommerceEmailLayout({
    subject,
    preheader: `Order ${orderNumber} status updated to ${meta.badgeText}.`,
    badgeText: meta.badgeText,
    badgeTone: meta.badgeTone,
    heading: `${meta.heading}, ${safeCustomerName}`,
    intro: meta.intro,
    bodyHtml,
    ctaLabel: 'View Live Order Tracking',
    ctaUrl: trackUrl,
    footerNote:
      'Status updates reflect verified kitchen and delivery milestones recorded by PIZZA RUSH.',
  });

  const text = [
    'PIZZA RUSH — Hot. Fast. Delivered.',
    '',
    `${meta.heading}, ${safeCustomerName}`,
    meta.intro,
    '',
    `Order Number: ${orderNumber}`,
    `Current Status: ${meta.badgeText}`,
    `Items: ${itemCount} item(s)`,
    `Total Paid (${currency}): ${totalText}`,
    `Updated At: ${timestampText}`,
    ...(trackUrl ? ['', `Track your order: ${trackUrl}`] : []),
  ].join('\n');

  return { subject, html, text };
}

module.exports = {
  FULFILLMENT_EMAIL_STAGE_META,
  buildOrderStatusEmail,
};
