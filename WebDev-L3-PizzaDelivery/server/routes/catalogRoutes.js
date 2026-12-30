const express = require('express');
const { validateQuery, validateParams } = require('../middleware/validateRequest');
const {
  listPizzasQuerySchema,
  pizzaIdParamsSchema,
  emptyQuerySchema,
} = require('../validators/catalogValidators');

function createCatalogRouter({ catalogController, catalogReadLimiter }) {
  const router = express.Router();

  if (catalogReadLimiter) {
    router.use(catalogReadLimiter);
  }

  router.get('/pizzas', validateQuery(listPizzasQuerySchema), catalogController.listPizzas);

  router.get(
    '/pizzas/:id',
    validateParams(pizzaIdParamsSchema),
    validateQuery(emptyQuerySchema),
    catalogController.getPizzaById
  );

  router.get('/ingredients', validateQuery(emptyQuerySchema), catalogController.listIngredients);

  router.get('/catalog/meta', validateQuery(emptyQuerySchema), catalogController.getCatalogMeta);

  return router;
}

module.exports = {
  createCatalogRouter,
};
