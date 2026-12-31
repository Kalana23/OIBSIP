function createWebhookController({ webhookService }) {
  async function handleRazorpayWebhook(req, res, next) {
    try {
      const signatureHeader = req.get('x-razorpay-signature') || '';
      const eventIdHeader = req.get('x-razorpay-event-id') || null;
      const rawBodyBuffer = Buffer.isBuffer(req.body) ? req.body : null;

      const result = await webhookService.processRazorpayWebhook({
        rawBodyBuffer,
        signatureHeader,
        eventIdHeader,
      });

      return res.status(200).json({
        success: true,
        acknowledged: true,
        status: result.status,
      });
    } catch (err) {
      return next(err);
    }
  }

  return {
    handleRazorpayWebhook,
  };
}

module.exports = {
  createWebhookController,
};
