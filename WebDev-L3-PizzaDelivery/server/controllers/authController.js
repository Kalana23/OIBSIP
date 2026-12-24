function createAuthController({ authService }) {
  async function register(req, res, next) {
    try {
      const result = await authService.registerUser(req.validatedBody);
      return res.status(202).json({
        success: true,
        message: result.message,
      });
    } catch (error) {
      return next(error);
    }
  }

  async function verifyEmail(req, res, next) {
    try {
      const result = await authService.verifyEmail(req.validatedBody);
      return res.status(200).json({
        success: true,
        message: result.message,
      });
    } catch (error) {
      return next(error);
    }
  }

  async function resendVerification(req, res, next) {
    try {
      const result = await authService.resendVerification(req.validatedBody);
      return res.status(202).json({
        success: true,
        message: result.message,
      });
    } catch (error) {
      return next(error);
    }
  }

  async function forgotPassword(req, res, next) {
    try {
      const result = await authService.requestPasswordReset(req.validatedBody);
      return res.status(202).json({
        success: true,
        message: result.message,
      });
    } catch (error) {
      return next(error);
    }
  }

  async function resetPassword(req, res, next) {
    try {
      const result = await authService.resetPassword(req.validatedBody);
      return res.status(200).json({
        success: true,
        message: result.message,
      });
    } catch (error) {
      return next(error);
    }
  }

  async function login(req, res, next) {
    try {
      const result = await authService.loginUser(req.validatedBody);
      return res.status(200).json({
        success: true,
        message: 'Login successful.',
        data: result,
      });
    } catch (error) {
      return next(error);
    }
  }

  function me(req, res) {
    return res.status(200).json({
      success: true,
      data: {
        user: req.user,
      },
    });
  }

  return {
    register,
    verifyEmail,
    resendVerification,
    forgotPassword,
    resetPassword,
    login,
    me,
  };
}

module.exports = {
  createAuthController,
};
