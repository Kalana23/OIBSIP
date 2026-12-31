function createInventoryController({ inventoryService }) {
  async function listIngredients(req, res, next) {
    try {
      const data = await inventoryService.listAdminIngredients(req.validatedQuery || {});
      return res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function createIngredient(req, res, next) {
    try {
      const data = await inventoryService.createAdminIngredient(req.validatedBody, req.user);
      return res.status(201).json({
        success: true,
        message: 'Ingredient created successfully.',
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function updateIngredient(req, res, next) {
    try {
      const { id } = req.validatedParams;
      const data = await inventoryService.updateAdminIngredient(id, req.validatedBody);
      return res.status(200).json({
        success: true,
        message: 'Ingredient updated successfully.',
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function restockIngredient(req, res, next) {
    try {
      const { id } = req.validatedParams;
      const data = await inventoryService.restockIngredient(id, req.validatedBody, req.user);
      return res.status(200).json({
        success: true,
        message: data.idempotentReplay
          ? 'Restock request already processed for this idempotency key.'
          : 'Ingredient stock restocked successfully.',
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function adjustIngredient(req, res, next) {
    try {
      const { id } = req.validatedParams;
      const data = await inventoryService.adjustIngredientStock(id, req.validatedBody, req.user);
      return res.status(200).json({
        success: true,
        message: data.idempotentReplay
          ? 'Stock adjustment already processed for this idempotency key.'
          : 'Ingredient stock adjusted successfully.',
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function listStockMovements(req, res, next) {
    try {
      const data = await inventoryService.listStockMovements(req.validatedQuery || {});
      return res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  return {
    listIngredients,
    createIngredient,
    updateIngredient,
    restockIngredient,
    adjustIngredient,
    listStockMovements,
  };
}

module.exports = {
  createInventoryController,
};
