function createAdminCatalogController({ adminCatalogService }) {
  async function listPizzas(req, res, next) {
    try {
      const data = await adminCatalogService.listAdminPizzas(req.validatedQuery || {});
      return res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function createPizza(req, res, next) {
    try {
      const data = await adminCatalogService.createAdminPizza(req.validatedBody);
      return res.status(201).json({
        success: true,
        message: 'Catalog product created successfully.',
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function updatePizza(req, res, next) {
    try {
      const { id } = req.validatedParams;
      const data = await adminCatalogService.updateAdminPizza(id, req.validatedBody);
      return res.status(200).json({
        success: true,
        message: 'Catalog product updated successfully.',
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function deactivatePizza(req, res, next) {
    try {
      const { id } = req.validatedParams;
      const data = await adminCatalogService.softDeactivateAdminPizza(id);
      return res.status(200).json({
        success: true,
        message: data.alreadyInactive
          ? 'Catalog product was already inactive.'
          : 'Catalog product deactivated successfully.',
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  return {
    listPizzas,
    createPizza,
    updatePizza,
    deactivatePizza,
  };
}

module.exports = {
  createAdminCatalogController,
};
