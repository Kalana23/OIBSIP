/**
 * PIZZA RUSH — Phase 05 Commerce & Reservation Configuration
 *
 * Enforces approved Gate P5-1 developer decisions and fail-closed defaults:
 * - PAYMENTS_ENABLED=false
 * - RESERVATION_SWEEPER_ENABLED=false
 * - D-02: taxAmount = 0, deliveryFeeAmount = 0
 * - D-03: minimumOrderAmount = 100 INR paise
 * - D-04: reservationHoldMinutes = 15
 * - D-07: lowStockAlertCooldownHours = 6 (EMAIL_ENABLED=false default)
 */

function parseBoolean(value, defaultValue = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return defaultValue;
  const norm = value.trim().toLowerCase();
  if (norm === 'true') return true;
  if (norm === 'false') return false;
  return defaultValue;
}

function parseBoundedInt(value, defaultValue, min, max) {
  if (value === undefined || value === null || value === '') return defaultValue;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return defaultValue;
  return n;
}

const DEFAULT_COMMERCE_POLICY = Object.freeze({
  currency: 'INR',
  taxAmountPaise: 0,
  deliveryFeePaise: 0,
  minimumOrderAmountPaise: 100,
  reservationHoldMinutes: 15,
  lowStockAlertCooldownHours: 6,
  maxCartLines: 25,
  maxLineQuantity: 20,
  maxTotalItemsPerOrder: 50,
  maxSafeOrderTotalPaise: 100_000_000, // ₹10,00,000 safety ceiling
  defaultSweepBatchSize: 25,
  maxSweepBatchSize: 100,
});

function loadCommerceConfig(env = process.env) {
  const reservationHoldMinutes = parseBoundedInt(
    env.RESERVATION_HOLD_MINUTES,
    DEFAULT_COMMERCE_POLICY.reservationHoldMinutes,
    1,
    60
  );

  return Object.freeze({
    paymentsEnabled: parseBoolean(env.PAYMENTS_ENABLED, false),
    commerceWritesEnabled: parseBoolean(env.COMMERCE_WRITES_ENABLED, false),
    manualSweepEnabled: parseBoolean(env.RESERVATION_MANUAL_SWEEP_ENABLED, false),
    reservationSweeperEnabled: parseBoolean(env.RESERVATION_SWEEPER_ENABLED, false),
    currency: DEFAULT_COMMERCE_POLICY.currency,
    taxAmountPaise: DEFAULT_COMMERCE_POLICY.taxAmountPaise,
    deliveryFeePaise: DEFAULT_COMMERCE_POLICY.deliveryFeePaise,
    minimumOrderAmountPaise: DEFAULT_COMMERCE_POLICY.minimumOrderAmountPaise,
    reservationHoldMinutes,
    reservationHoldMs: reservationHoldMinutes * 60 * 1000,
    lowStockAlertCooldownHours: DEFAULT_COMMERCE_POLICY.lowStockAlertCooldownHours,
    maxCartLines: DEFAULT_COMMERCE_POLICY.maxCartLines,
    maxLineQuantity: DEFAULT_COMMERCE_POLICY.maxLineQuantity,
    maxTotalItemsPerOrder: DEFAULT_COMMERCE_POLICY.maxTotalItemsPerOrder,
    maxSafeOrderTotalPaise: DEFAULT_COMMERCE_POLICY.maxSafeOrderTotalPaise,
    defaultSweepBatchSize: DEFAULT_COMMERCE_POLICY.defaultSweepBatchSize,
    maxSweepBatchSize: DEFAULT_COMMERCE_POLICY.maxSweepBatchSize,
  });
}

module.exports = {
  DEFAULT_COMMERCE_POLICY,
  loadCommerceConfig,
};
