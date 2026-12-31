const mongoose = require('mongoose');
const AppError = require('../utils/appError');

/**
 * Fail-closed commerce activation guards (Phase 05, Step 25 Section 20).
 *
 * Ensures ALL commerce mutations remain blocked against the current dedicated live Atlas
 * runtime until explicit Step 29 approval and required commerce index verification, while
 * allowing read-only commerce endpoints and isolated local test environments cleanly.
 */
function createCommerceGuards({ commerceConfig, paymentConfig, OrderModel = null }) {
  function isLiveAtlasTarget() {
    try {
      const dbRef = (OrderModel && OrderModel.db) || mongoose.connection;
      const connHost = String((dbRef && dbRef.host) || '').trim();
      const connName = String((dbRef && dbRef.name) || '').trim();

      if (connHost === '127.0.0.1' || connHost === 'localhost') {
        return false;
      }

      if (/mongodb\.net/i.test(connHost)) {
        return true;
      }

      if (connName === 'pizza_rush') {
        return true;
      }

      return false;
    } catch {
      // Fail closed if target inspection encounters an unexpected error.
      return true;
    }
  }

  function requireCommerceWritesEnabled(_req, _res, next) {
    if (!commerceConfig || !commerceConfig.commerceWritesEnabled) {
      return next(
        new AppError(
          503,
          'Commerce write operations are currently disabled in this environment.',
          { code: 'COMMERCE_WRITES_DISABLED' }
        )
      );
    }

    if (isLiveAtlasTarget() && !commerceConfig.allowLiveAtlasCommerceWrites) {
      return next(
        new AppError(
          503,
          'Commerce write operations are blocked against live Atlas until Step 29 index provisioning approval.',
          { code: 'LIVE_ATLAS_COMMERCE_LOCKED' }
        )
      );
    }

    return next();
  }

  function requirePaymentsEnabled(_req, _res, next) {
    if (!paymentConfig || !paymentConfig.enabled) {
      return next(
        new AppError(503, 'Payment processing is currently disabled.', {
          code: 'PAYMENTS_DISABLED',
        })
      );
    }
    if (!paymentConfig.valid) {
      return next(
        new AppError(
          503,
          paymentConfig.validationError || 'Payment gateway configuration is invalid.',
          { code: 'PAYMENTS_MISCONFIGURED' }
        )
      );
    }
    return next();
  }

  function requireManualSweepEnabled(_req, _res, next) {
    if (!commerceConfig || !commerceConfig.manualSweepEnabled) {
      return next(
        new AppError(
          503,
          'Manual reservation expiration sweep is currently disabled in this environment.',
          { code: 'RESERVATION_SWEEP_DISABLED' }
        )
      );
    }
    return requireCommerceWritesEnabled(_req, _res, next);
  }

  return {
    isLiveAtlasTarget,
    requireCommerceWritesEnabled,
    requirePaymentsEnabled,
    requireManualSweepEnabled,
  };
}

module.exports = {
  createCommerceGuards,
};
