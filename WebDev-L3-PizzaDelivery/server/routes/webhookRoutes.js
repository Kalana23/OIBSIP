const express = require('express');

/**
 * Raw-body webhook router mounted BEFORE global express.json() and rejectNoSqlInjection.
 * Enforces strict raw Buffer parsing (application/json), bounded payload size, and dedicated rate limiting.
 */
function createWebhookRouter({ webhookController, paymentWebhookLimiter, maxBytes = 65536 }) {
  const router = express.Router();

  router.post(
    '/payments/razorpay',
    paymentWebhookLimiter,
    express.raw({
      type: (req) => {
        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        return contentType.includes('application/json');
      },
      limit: maxBytes,
    }),
    webhookController.handleRazorpayWebhook
  );

  return router;
}

module.exports = {
  createWebhookRouter,
};
