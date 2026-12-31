import { formatCurrency } from './catalogAssets';

export const ORDER_NUMBER_REGEX = /^PR-\d{8}-[A-Z0-9]{6}$/;
const PHONE_REGEX = /^[+\d\s-]{7,20}$/;
const POSTAL_CODE_REGEX = /^[A-Za-z0-9\s-]{4,20}$/;

export const FULFILLMENT_STAGES = [
  {
    key: 'awaiting_payment',
    label: 'Awaiting Payment',
    description: 'Order created and waiting for verified payment confirmation.',
    icon: '◷',
    tone: 'warning',
  },
  {
    key: 'order_received',
    label: 'Order Received',
    description: 'Payment verified and your order is queued for the stone oven.',
    icon: '✓',
    tone: 'info',
  },
  {
    key: 'in_kitchen',
    label: 'In Kitchen',
    description: 'Our chefs are hand-stretching and stone-baking your order.',
    icon: '♨',
    tone: 'fire',
  },
  {
    key: 'sent_to_delivery',
    label: 'Out for Delivery',
    description: 'Packed hot in thermal boxes and dispatched to your address.',
    icon: '➤',
    tone: 'info',
  },
  {
    key: 'delivered',
    label: 'Delivered',
    description: 'Delivered to your doorstep. Enjoy your meal.',
    icon: '★',
    tone: 'success',
  },
];

export const FULFILLMENT_STATUS_META = {
  awaiting_payment: { label: 'Awaiting Payment', icon: '◷', tone: 'warning' },
  order_received: { label: 'Order Received', icon: '✓', tone: 'info' },
  in_kitchen: { label: 'In Kitchen', icon: '♨', tone: 'fire' },
  sent_to_delivery: { label: 'Out for Delivery', icon: '➤', tone: 'info' },
  delivered: { label: 'Delivered', icon: '★', tone: 'success' },
  cancelled: { label: 'Cancelled', icon: '✕', tone: 'danger' },
};

export const PAYMENT_STATUS_META = {
  pending: { label: 'Payment Pending', icon: '◷', tone: 'warning' },
  authorized: { label: 'Authorized (Uncaptured)', icon: '◐', tone: 'warning' },
  paid: { label: 'Payment Verified', icon: '✓', tone: 'success' },
  failed: { label: 'Payment Failed', icon: '✕', tone: 'danger' },
  refunded: { label: 'Refunded', icon: '↺', tone: 'info' },
};

export const RECONCILIATION_META = {
  late_payment_refund_required: {
    title: 'Late Payment — Refund Reconciliation Required',
    tone: 'warning',
    message:
      'Your payment arrived after the order reservation expired. The order remains cancelled and has been flagged for refund reconciliation. Refunds are finalized once verified with the payment provider.',
  },
  duplicate_payment_refund_required: {
    title: 'Duplicate Capture — Reconciliation Pending',
    tone: 'warning',
    message:
      'An additional payment capture was detected for this order and has been flagged for refund reconciliation. Your primary order state is preserved.',
  },
  payment_state_uncertain: {
    title: 'Payment Verification In Progress',
    tone: 'info',
    message:
      'We are confirming your payment status with the provider. Please refresh your order status shortly instead of placing a duplicate order.',
  },
};

export function generateCheckoutIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pr-chk-${crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 12);
  return `pr-chk-${Date.now()}-${rand}`;
}

export function formatOrderDateTime(isoValue) {
  if (!isoValue) return '—';
  const d = new Date(isoValue);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function buildCanonicalCheckoutItems(cartItems = []) {
  return cartItems.map((item) => {
    const qty = Math.max(1, Math.min(20, Math.floor(Number(item.quantity) || 1)));
    if (item.itemType === 'custom' && item.customSelections) {
      return {
        itemType: 'custom',
        sizeId: String(item.customSelections.sizeId || item.sizeId || 'regular').toLowerCase(),
        baseId: String(item.customSelections.baseId || '').trim(),
        sauceId: String(item.customSelections.sauceId || '').trim(),
        cheeseId: String(item.customSelections.cheeseId || '').trim(),
        vegetableIds: Array.isArray(item.customSelections.vegetableIds)
          ? item.customSelections.vegetableIds.map((id) => String(id).trim())
          : [],
        meatIds: Array.isArray(item.customSelections.meatIds)
          ? item.customSelections.meatIds.map((id) => String(id).trim())
          : [],
        quantity: qty,
      };
    }

    const isPizza = Boolean(item.sizeId);
    return {
      itemType: 'catalog',
      productId: String(item.productId || '').trim(),
      sizeId: isPizza ? String(item.sizeId).toLowerCase() : null,
      quantity: qty,
    };
  });
}

export function validateDeliveryAddressForm(form) {
  const errors = {};
  const recipientName = String(form.recipientName || '').trim();
  const phone = String(form.phone || '').trim();
  const line1 = String(form.line1 || '').trim();
  const line2 = String(form.line2 || '').trim();
  const city = String(form.city || '').trim();
  const state = String(form.state || '').trim();
  const postalCode = String(form.postalCode || '').trim();
  const deliveryNotes = String(form.deliveryNotes || '').trim();

  if (recipientName.length < 2 || recipientName.length > 100) {
    errors.recipientName = 'Enter the recipient full name (2–100 characters).';
  }
  if (!PHONE_REGEX.test(phone)) {
    errors.phone = 'Enter a valid phone number (7–20 digits, spaces, + or -).';
  }
  if (line1.length < 5 || line1.length > 200) {
    errors.line1 = 'Enter street address line 1 (5–200 characters).';
  }
  if (line2.length > 200) {
    errors.line2 = 'Address line 2 cannot exceed 200 characters.';
  }
  if (city.length < 2 || city.length > 100) {
    errors.city = 'Enter a valid city name (2–100 characters).';
  }
  if (state.length < 2 || state.length > 100) {
    errors.state = 'Enter a valid state or union territory (2–100 characters).';
  }
  if (!POSTAL_CODE_REGEX.test(postalCode)) {
    errors.postalCode = 'Enter a valid postal code (4–20 characters).';
  }
  if (deliveryNotes.length > 300) {
    errors.deliveryNotes = 'Delivery notes cannot exceed 300 characters.';
  }

  return errors;
}

export function computeCheckoutIntentSignature(cartItems, addressForm) {
  const canonicalItems = buildCanonicalCheckoutItems(cartItems);
  const normalizedAddr = {
    recipientName: String(addressForm.recipientName || '').trim(),
    phone: String(addressForm.phone || '').trim(),
    line1: String(addressForm.line1 || '').trim(),
    line2: String(addressForm.line2 || '').trim(),
    city: String(addressForm.city || '').trim(),
    state: String(addressForm.state || '').trim(),
    postalCode: String(addressForm.postalCode || '').trim(),
    country: 'India',
    deliveryNotes: String(addressForm.deliveryNotes || '').trim(),
  };
  return JSON.stringify({ items: canonicalItems, address: normalizedAddr });
}

export function isServiceUnavailableCommerceError(error) {
  if (!error) return false;
  const code = error.code || '';
  return (
    error.status === 503 &&
    (code === 'PAYMENTS_DISABLED' ||
      code === 'PAYMENTS_MISCONFIGURED' ||
      code === 'COMMERCE_WRITES_DISABLED' ||
      code === 'LIVE_ATLAS_COMMERCE_LOCKED' ||
      code === 'PAYMENT_PROVIDER_UNAVAILABLE')
  );
}

export function mapCheckoutErrorToNotice(error) {
  if (!error) return null;
  const code = error.code || 'UNKNOWN_ERROR';
  const payload = error.payload || null;
  const details = error.details || (payload && (payload.errors || payload.details)) || null;

  if (isServiceUnavailableCommerceError(error)) {
    return {
      variant: 'warning',
      code,
      title: 'Online Ordering Temporarily Unavailable',
      message:
        'Online ordering is temporarily unavailable. Your cart has been preserved so you can check back soon.',
      details: null,
      recoverableOrder: null,
    };
  }

  if (code === 'PRICE_CHANGED') {
    const serverPricing = details && details.serverPricing ? details.serverPricing : null;
    const updatedTotal =
      serverPricing && typeof serverPricing.totalAmount === 'number'
        ? formatCurrency(serverPricing.totalAmount, serverPricing.currency || 'INR')
        : null;
    return {
      variant: 'warning',
      code,
      title: 'Menu Prices Updated Since You Added Items',
      message: updatedTotal
        ? `The server calculated an updated authoritative total of ${updatedTotal}. Review the updated pricing below and explicitly confirm to continue.`
        : 'Server-verified menu prices have changed since your cart quote was generated. Review the updated total before confirming.',
      serverPricing,
      recoverableOrder: null,
    };
  }

  if (code === 'OUT_OF_STOCK') {
    return {
      variant: 'error',
      code,
      title: 'Some Items Are Currently Out of Stock',
      message:
        'One or more required ingredients no longer have enough stock for your cart quantities. Return to your cart to adjust quantities or swap items.',
      unavailableIngredientIds:
        details && Array.isArray(details.unavailableIngredientIds)
          ? details.unavailableIngredientIds
          : [],
      recoverableOrder: null,
    };
  }

  if (code === 'RESERVATION_EXPIRED_LATE_PAYMENT') {
    return {
      variant: 'warning',
      code,
      title: 'Payment Received After Reservation Expired',
      message:
        'Your payment was captured after the 15-minute reservation window expired. Your order remains cancelled and has been flagged for refund reconciliation. Please do not place a duplicate payment.',
      recoverableOrder: payload && payload.order ? payload.order : null,
    };
  }

  if (
    code === 'PROVIDER_TIMEOUT' ||
    code === 'PROVIDER_NETWORK_ERROR' ||
    code === 'PAYMENT_PERSISTENCE_RECONCILIATION_REQUIRED' ||
    code === 'PAYMENT_ATTEMPT_RECONCILIATION_REQUIRED' ||
    code === 'PAYMENT_ATTEMPT_IN_PROGRESS' ||
    code === 'PAYMENT_STATE_UNCERTAIN'
  ) {
    return {
      variant: 'warning',
      code,
      title: 'Payment Status Pending Confirmation',
      message:
        'We could not immediately confirm payment initialization with the gateway. Your order reference has been preserved—check its status before attempting another order.',
      recoverableOrder: payload && payload.order ? payload.order : null,
    };
  }

  if (code === 'IDEMPOTENCY_CONFLICT' || code === 'IDEMPOTENCY_KEY_MISMATCH') {
    return {
      variant: 'warning',
      code,
      title: 'Checkout Request Changed',
      message:
        'Your cart or delivery details changed relative to an earlier checkout attempt. Review your order history or start a fresh checkout submission.',
      recoverableOrder: null,
    };
  }

  if (code === 'INVALID_PAYMENT_SIGNATURE' || code === 'PAYMENT_NOT_CAPTURED') {
    return {
      variant: 'error',
      code,
      title: 'Payment Could Not Be Verified',
      message:
        code === 'PAYMENT_NOT_CAPTURED'
          ? 'Your payment is authorized but not yet captured by the payment provider. Refresh your order status shortly instead of retrying immediately.'
          : 'Payment verification signature could not be confirmed by the server. Your cart has been preserved.',
      recoverableOrder: null,
    };
  }

  if (error.status === 429 || code === 'RATE_LIMITED') {
    return {
      variant: 'warning',
      code: 'RATE_LIMITED',
      title: 'Too Many Requests',
      message: 'Please wait a moment before trying again.',
      recoverableOrder: null,
    };
  }

  return {
    variant: 'error',
    code,
    title: 'Checkout Notice',
    message:
      error.message ||
      'Unable to complete your request right now. Your cart has been preserved.',
    recoverableOrder: payload && payload.order ? payload.order : null,
  };
}
