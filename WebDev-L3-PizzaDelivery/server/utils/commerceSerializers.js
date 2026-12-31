/**
 * Sanitized customer and admin response serializers for Phase 05 commerce APIs.
 * Never expose password hashes, tokens, webhook signatures, raw payloads,
 * checkout fingerprints, idempotency internals, or payment instrument secrets.
 */

function serializeOrderItem(item) {
  return {
    itemType: item.itemType,
    itemKindSnapshot: item.itemKindSnapshot || null,
    pizzaId: item.pizza ? String(item.pizza) : null,
    nameSnapshot: item.nameSnapshot,
    sizeId: item.sizeId || null,
    sizeLabel: item.sizeLabel || null,
    sizePriceDeltaSnapshot: item.sizePriceDeltaSnapshot || 0,
    recipeMultiplierSnapshot: item.recipeMultiplierSnapshot || 1,
    basePriceSnapshot: item.basePriceSnapshot,
    customSelections: Array.isArray(item.customSelections)
      ? item.customSelections.map((sel) => ({
          ingredientId: sel.ingredient ? String(sel.ingredient) : null,
          nameSnapshot: sel.nameSnapshot,
          categorySnapshot: sel.categorySnapshot,
          unitPriceSnapshot: sel.unitPriceSnapshot,
          quantity: sel.quantity,
        }))
      : [],
    quantity: item.quantity,
    unitTotalSnapshot: item.unitTotalSnapshot,
    lineTotalSnapshot: item.lineTotalSnapshot,
  };
}

function serializeDeliveryAddress(addr) {
  if (!addr || typeof addr !== 'object') return null;
  return {
    recipientName: addr.recipientName,
    phone: addr.phone,
    line1: addr.line1,
    line2: addr.line2 || '',
    city: addr.city,
    state: addr.state,
    postalCode: addr.postalCode,
    country: addr.country || 'India',
  };
}

function serializeStatusHistory(history = []) {
  return Array.isArray(history)
    ? history.map((entry) => ({
        fulfillmentStatus: entry.fulfillmentStatus,
        paymentStatus: entry.paymentStatus,
        note: entry.note || '',
        changedAt: entry.changedAt || null,
      }))
    : [];
}

function serializeOrder(order) {
  if (!order) return null;
  return {
    id: String(order._id),
    orderNumber: order.orderNumber || null,
    customerId: order.customer ? String(order.customer) : null,
    items: Array.isArray(order.items) ? order.items.map(serializeOrderItem) : [],
    itemsCount: Array.isArray(order.items)
      ? order.items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)
      : 0,
    deliveryAddress: serializeDeliveryAddress(order.deliveryAddress),
    deliveryNotes: order.deliveryNotes || '',
    subtotalAmount: order.subtotalAmount,
    taxAmount: order.taxAmount,
    deliveryFeeAmount: order.deliveryFeeAmount,
    totalAmount: order.totalAmount,
    currency: order.currency,
    paymentStatus: order.paymentStatus,
    fulfillmentStatus: order.fulfillmentStatus,
    paymentExpiresAt: order.paymentExpiresAt || null,
    cancelledAt: order.cancelledAt || null,
    cancellationReason: order.cancellationReason || '',
    reconciliationStatus: order.reconciliationStatus || 'none',
    statusHistory: serializeStatusHistory(order.statusHistory),
    createdAt: order.createdAt || null,
    updatedAt: order.updatedAt || null,
  };
}

function serializeOrderTracking(order) {
  if (!order) return null;
  return {
    orderNumber: order.orderNumber,
    paymentStatus: order.paymentStatus,
    fulfillmentStatus: order.fulfillmentStatus,
    reconciliationStatus: order.reconciliationStatus || 'none',
    statusHistory: serializeStatusHistory(order.statusHistory),
    itemsSummary: Array.isArray(order.items)
      ? order.items.map((item) => ({
          itemType: item.itemType,
          name: item.nameSnapshot,
          sizeLabel: item.sizeLabel || null,
          quantity: item.quantity,
          lineTotal: item.lineTotalSnapshot,
        }))
      : [],
    updatedAt: order.updatedAt || null,
  };
}

function serializeCustomerPaymentSummary(payment) {
  if (!payment) return null;
  return {
    id: String(payment._id),
    orderId: payment.order ? String(payment.order) : null,
    gateway: payment.gateway,
    gatewayOrderId:
      typeof payment.gatewayOrderId === 'string' &&
      !payment.gatewayOrderId.startsWith('pending_attempt:')
        ? payment.gatewayOrderId
        : null,
    gatewayPaymentId: payment.gatewayPaymentId || null,
    amount: payment.amount,
    currency: payment.currency,
    verificationStatus: payment.verificationStatus,
    refundStatus: payment.refundStatus || 'none',
    refundAmount: payment.refundAmount || 0,
    reconciliationStatus: payment.reconciliationStatus || 'none',
    verifiedAt: payment.verifiedAt || null,
    failedAt: payment.failedAt || null,
    refundedAt: payment.refundedAt || null,
    createdAt: payment.createdAt || null,
  };
}

function serializeAdminPayment(payment, orderNumberById = new Map()) {
  if (!payment) return null;
  const orderIdStr = payment.order ? String(payment.order) : null;
  const isPendingRef =
    typeof payment.gatewayOrderId === 'string' &&
    payment.gatewayOrderId.startsWith('pending_attempt:');
  const isPendingRefundRef =
    typeof payment.refundId === 'string' && payment.refundId.startsWith('pending_refund:');

  return {
    id: String(payment._id),
    orderId: orderIdStr,
    orderNumber: orderIdStr ? orderNumberById.get(orderIdStr) || null : null,
    gateway: payment.gateway,
    gatewayOrderId: isPendingRef ? null : payment.gatewayOrderId,
    gatewayOrderPending: isPendingRef,
    gatewayPaymentId: payment.gatewayPaymentId || null,
    amount: payment.amount,
    currency: payment.currency,
    verificationStatus: payment.verificationStatus,
    refundStatus: payment.refundStatus || 'none',
    refundId: isPendingRefundRef ? null : payment.refundId || null,
    refundPendingClaim: isPendingRefundRef,
    refundAmount: payment.refundAmount || 0,
    reconciliationStatus: payment.reconciliationStatus || 'none',
    failureCode: payment.failureCode || '',
    failureReason: payment.failureReason || '',
    secondaryCapturedPayments: Array.isArray(payment.secondaryCapturedPaymentIds)
      ? payment.secondaryCapturedPaymentIds.map((entry) => ({
          paymentId: entry.paymentId,
          amount: entry.amount,
          currency: entry.currency,
          detectedAt: entry.detectedAt || null,
          source: entry.source || 'webhook',
          refundStatus: entry.refundStatus || 'none',
          refundId: entry.refundId || null,
          refundAmount: entry.refundAmount || 0,
          refundedAt: entry.refundedAt || null,
        }))
      : [],
    secondaryCaptureOverflowCount: payment.secondaryCaptureOverflowCount || 0,
    verifiedAt: payment.verifiedAt || null,
    failedAt: payment.failedAt || null,
    refundedAt: payment.refundedAt || null,
    createdAt: payment.createdAt || null,
    updatedAt: payment.updatedAt || null,
  };
}

function serializeReservationSummary(
  reservation,
  { ingredientNameById = new Map(), orderNumberById = new Map(), now = new Date() } = {}
) {
  if (!reservation) return null;
  const orderIdStr = reservation.order ? String(reservation.order) : null;
  const expiresAtMs = reservation.expiresAt ? new Date(reservation.expiresAt).getTime() : null;
  return {
    id: String(reservation._id),
    orderId: orderIdStr,
    orderNumber: orderIdStr ? orderNumberById.get(orderIdStr) || null : null,
    status: reservation.status,
    expiresAt: reservation.expiresAt || null,
    isExpired:
      reservation.status === 'active' && expiresAtMs !== null && now.getTime() >= expiresAtMs,
    consumedAt: reservation.consumedAt || null,
    releasedAt: reservation.releasedAt || null,
    releaseReason: reservation.releaseReason || '',
    items: Array.isArray(reservation.items)
      ? reservation.items.map((item) => {
          const ingId = item.ingredient ? String(item.ingredient) : null;
          return {
            ingredientId: ingId,
            ingredientName: ingId ? ingredientNameById.get(ingId) || null : null,
            quantity: item.quantity,
          };
        })
      : [],
    createdAt: reservation.createdAt || null,
    updatedAt: reservation.updatedAt || null,
  };
}

function serializeOrderStockMovement(movement, ingredientNameById = new Map()) {
  const ingId = movement.ingredient ? String(movement.ingredient) : null;
  return {
    id: String(movement._id),
    ingredientId: ingId,
    ingredientName: ingId ? ingredientNameById.get(ingId) || null : null,
    movementType: movement.movementType,
    quantity: movement.quantity,
    reason: movement.reason || '',
    createdAt: movement.createdAt || null,
  };
}

module.exports = {
  serializeOrder,
  serializeOrderTracking,
  serializeCustomerPaymentSummary,
  serializeAdminPayment,
  serializeReservationSummary,
  serializeOrderStockMovement,
};
