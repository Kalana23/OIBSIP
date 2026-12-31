const AppError = require('../../utils/appError');
const { PaymentGatewayAdapter } = require('./paymentGatewayAdapter');
const { RazorpayGatewayAdapter } = require('./razorpayGatewayAdapter');

/**
 * PaymentGatewayFactory — resolves the configured provider adapter.
 * Strictly prohibits mock/stub/fake provider names in runtime configuration.
 * Keeps Stripe interface-compatible (throws 501 if ever selected without adapter).
 */
function createPaymentGatewayAdapter({ paymentConfig, httpClient = null } = {}) {
  if (!paymentConfig) {
    throw new AppError(503, 'Payment configuration is missing.', {
      code: 'PAYMENTS_MISCONFIGURED',
    });
  }

  const provider = String(paymentConfig.provider || '').trim().toLowerCase();
  if (provider === 'razorpay') {
    return new RazorpayGatewayAdapter({ paymentConfig, httpClient });
  }

  if (provider === 'stripe') {
    return new PaymentGatewayAdapter('stripe');
  }

  throw new AppError(
    503,
    `Unsupported payment provider "${provider}". Mock providers are forbidden at runtime.`,
    { code: 'UNSUPPORTED_PAYMENT_PROVIDER' }
  );
}

module.exports = {
  createPaymentGatewayAdapter,
};
