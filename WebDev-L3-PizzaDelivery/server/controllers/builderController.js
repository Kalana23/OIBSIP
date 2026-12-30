function createBuilderController({ builderService }) {
  async function quoteCustomPizza(req, res, next) {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const data = await builderService.quoteCustomPizza(req.validatedBody);
      return res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      return next(err);
    }
  }

  return {
    quoteCustomPizza,
  };
}

module.exports = {
  createBuilderController,
};
