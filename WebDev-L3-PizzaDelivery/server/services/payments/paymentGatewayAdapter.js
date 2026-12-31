const AppError = require('../../utils/appError');

/**
 * Provider-independent PaymentGatewayAdapter contract.
 * Implemented by RazorpayGatewayAdapter and kept interface-compatible for future Stripe integration.
 */
class PaymentGatewayAdapter {
  constructor(providerName) {
    if (!providerName || typeof providerName !== 'string') {
      throw new Error('PaymentGatewayAdapter requires a providerName.');
    }
    this.providerName = providerName;
  }

  getPublicCheckoutKey() {
    throw new AppError(501, `${this.providerName}: getPublicCheckoutKey not implemented.`, {
      code: 'PROVIDER_METHOD_NOT_IMPLEMENTED',
    });
  }

  async createGatewayOrder(_params) {
    throw new AppError(501, `${this.providerName}: createGatewayOrder not implemented.`, {
      code: 'PROVIDER_METHOD_NOT_IMPLEMENTED',
    });
  }

  async getGatewayOrder(_gatewayOrderId) {
    throw new AppError(501, `${this.providerName}: getGatewayOrder not implemented.`, {
      code: 'PROVIDER_METHOD_NOT_IMPLEMENTED',
    });
  }

  async findGatewayOrdersByReceipt(_receipt) {
    throw new AppError(501, `${this.providerName}: findGatewayOrdersByReceipt not implemented.`, {
      code: 'PROVIDER_METHOD_NOT_IMPLEMENTED',
    });
  }

  async getGatewayOrderPayments(_gatewayOrderId) {
    throw new AppError(501, `${this.providerName}: getGatewayOrderPayments not implemented.`, {
      code: 'PROVIDER_METHOD_NOT_IMPLEMENTED',
    });
  }

  async getPayment(_gatewayPaymentId) {
    throw new AppError(501, `${this.providerName}: getPayment not implemented.`, {
      code: 'PROVIDER_METHOD_NOT_IMPLEMENTED',
    });
  }

  verifyCheckoutSignature(_params) {
    throw new AppError(501, `${this.providerName}: verifyCheckoutSignature not implemented.`, {
      code: 'PROVIDER_METHOD_NOT_IMPLEMENTED',
    });
  }

  verifyWebhookSignature(_params) {
    throw new AppError(501, `${this.providerName}: verifyWebhookSignature not implemented.`, {
      code: 'PROVIDER_METHOD_NOT_IMPLEMENTED',
    });
  }

  async checkAuthoritativePaymentStatus(_params) {
    throw new AppError(501, `${this.providerName}: checkAuthoritativePaymentStatus not implemented.`, {
      code: 'PROVIDER_METHOD_NOT_IMPLEMENTED',
    });
  }

  async createRefund(_params) {
    throw new AppError(501, `${this.providerName}: createRefund not implemented.`, {
      code: 'PROVIDER_METHOD_NOT_IMPLEMENTED',
    });
  }

  async getRefund(_refundId) {
    throw new AppError(501, `${this.providerName}: getRefund not implemented.`, {
      code: 'PROVIDER_METHOD_NOT_IMPLEMENTED',
    });
  }
}

module.exports = {
  PaymentGatewayAdapter,
};
