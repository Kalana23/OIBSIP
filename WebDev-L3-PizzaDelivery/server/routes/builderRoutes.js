const express = require('express');
const { validateBody, validateQuery } = require('../middleware/validateRequest');
const { emptyQuerySchema } = require('../validators/catalogValidators');
const { builderQuoteBodySchema } = require('../validators/builderValidators');

function createBuilderRouter({ builderController, builderQuoteLimiter }) {
  const router = express.Router();

  if (builderQuoteLimiter) {
    router.use(builderQuoteLimiter);
  }

  router.post(
    '/quote',
    validateQuery(emptyQuerySchema),
    validateBody(builderQuoteBodySchema),
    builderController.quoteCustomPizza
  );

  return router;
}

module.exports = {
  createBuilderRouter,
};
