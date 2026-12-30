function createCatalogController({ catalogService }) {
  async function listPizzas(req, res, next) {
    try {
      const data = await catalogService.listPublicPizzas(req.validatedQuery || {});
      return res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function getPizzaById(req, res, next) {
    try {
      const { id } = req.validatedParams;
      const data = await catalogService.getPublicPizzaById(id);
      return res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function listIngredients(_req, res, next) {
    try {
      const data = await catalogService.listPublicIngredients();
      return res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  function getCatalogMeta(_req, res, next) {
    try {
      const data = catalogService.getCatalogMeta();
      return res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  return {
    listPizzas,
    getPizzaById,
    listIngredients,
    getCatalogMeta,
  };
}

module.exports = {
  createCatalogController,
};
