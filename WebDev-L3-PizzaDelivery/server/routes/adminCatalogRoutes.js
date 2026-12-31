const express = require('express');
const { setNoStoreHeaders } = require('../middleware/csrfProtection');
const { validateBody, validateQuery, validateParams } = require('../middleware/validateRequest');
const { emptyQuerySchema } = require('../validators/catalogValidators');
const {
  idParamSchema,
  adminListPizzasQuerySchema,
  createAdminPizzaBodySchema,
  updateAdminPizzaBodySchema,
  adminListIngredientsQuerySchema,
  createAdminIngredientBodySchema,
  updateAdminIngredientBodySchema,
  restockInventoryBodySchema,
  adjustInventoryBodySchema,
  listStockMovementsQuerySchema,
} = require('../validators/adminCatalogValidators');

function createAdminCatalogRouter({
  adminCatalogController,
  inventoryController,
  authMiddleware,
  csrfProtection,
  rateLimiters,
}) {
  const router = express.Router();

  // Enforce no-store headers, live authentication, and strict admin RBAC across all admin endpoints.
  router.use(setNoStoreHeaders);
  router.use(authMiddleware.authenticate);
  router.use(authMiddleware.authorizeRoles('admin'));

  const readLimiter = rateLimiters && rateLimiters.adminReadLimiter;
  const writeLimiter = rateLimiters && rateLimiters.adminWriteLimiter;
  const withReadLimit = readLimiter ? [readLimiter] : [];
  const withWriteLimit = writeLimiter ? [writeLimiter] : [];

  // --- Pizza Catalog Management (4 endpoints) ---
  router.get(
    '/pizzas',
    ...withReadLimit,
    validateQuery(adminListPizzasQuerySchema),
    adminCatalogController.listPizzas
  );

  router.post(
    '/pizzas',
    ...withWriteLimit,
    csrfProtection,
    validateQuery(emptyQuerySchema),
    validateBody(createAdminPizzaBodySchema),
    adminCatalogController.createPizza
  );

  router.patch(
    '/pizzas/:id',
    ...withWriteLimit,
    csrfProtection,
    validateParams(idParamSchema),
    validateQuery(emptyQuerySchema),
    validateBody(updateAdminPizzaBodySchema),
    adminCatalogController.updatePizza
  );

  router.delete(
    '/pizzas/:id',
    ...withWriteLimit,
    csrfProtection,
    validateParams(idParamSchema),
    validateQuery(emptyQuerySchema),
    adminCatalogController.deactivatePizza
  );

  // --- Ingredient Management (3 endpoints) ---
  router.get(
    '/ingredients',
    ...withReadLimit,
    validateQuery(adminListIngredientsQuerySchema),
    inventoryController.listIngredients
  );

  router.post(
    '/ingredients',
    ...withWriteLimit,
    csrfProtection,
    validateQuery(emptyQuerySchema),
    validateBody(createAdminIngredientBodySchema),
    inventoryController.createIngredient
  );

  router.patch(
    '/ingredients/:id',
    ...withWriteLimit,
    csrfProtection,
    validateParams(idParamSchema),
    validateQuery(emptyQuerySchema),
    validateBody(updateAdminIngredientBodySchema),
    inventoryController.updateIngredient
  );

  // --- Atomic Inventory Operations & Immutable Ledger (3 endpoints) ---
  router.post(
    '/inventory/:id/restock',
    ...withWriteLimit,
    csrfProtection,
    validateParams(idParamSchema),
    validateQuery(emptyQuerySchema),
    validateBody(restockInventoryBodySchema),
    inventoryController.restockIngredient
  );

  router.post(
    '/inventory/:id/adjust',
    ...withWriteLimit,
    csrfProtection,
    validateParams(idParamSchema),
    validateQuery(emptyQuerySchema),
    validateBody(adjustInventoryBodySchema),
    inventoryController.adjustIngredient
  );

  router.get(
    '/stock-movements',
    ...withReadLimit,
    validateQuery(listStockMovementsQuerySchema),
    inventoryController.listStockMovements
  );

  return router;
}

module.exports = {
  createAdminCatalogRouter,
};
