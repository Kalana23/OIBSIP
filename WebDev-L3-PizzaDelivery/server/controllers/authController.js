const {
  parseCookieHeader,
  setRefreshCookie,
  clearRefreshCookie,
  extractSanitizedDeviceMetadata,
} = require('../utils/cookies');

function createAuthController({ authService, authConfig }) {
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
      const deviceMetadata = extractSanitizedDeviceMetadata(req);
      const result = await authService.loginUser({
        ...req.validatedBody,
        deviceMetadata,
      });

      // Deliver refresh token strictly via HttpOnly cookie; never return it in JSON.
      setRefreshCookie(res, result.refreshToken, authConfig, result.cookieMaxAgeMs);

      return res.status(200).json({
        success: true,
        message: 'Login successful.',
        data: {
          accessToken: result.accessToken,
          tokenType: result.tokenType,
          expiresIn: result.expiresIn,
          user: result.user,
        },
      });
    } catch (error) {
      return next(error);
    }
  }

  async function refresh(req, res, next) {
    try {
      const cookies = parseCookieHeader(req.headers.cookie);
      const rawRefreshToken = cookies[authConfig.refreshCookieName] || '';
      const deviceMetadata = extractSanitizedDeviceMetadata(req);

      const result = await authService.refreshSession({
        rawRefreshToken,
        deviceMetadata,
      });

      setRefreshCookie(res, result.refreshToken, authConfig, result.cookieMaxAgeMs);

      return res.status(200).json({
        success: true,
        message: 'Session refreshed successfully.',
        data: {
          accessToken: result.accessToken,
          tokenType: result.tokenType,
          expiresIn: result.expiresIn,
          user: result.user,
        },
      });
    } catch (error) {
      if (error && (error.statusCode === 401 || error.statusCode === 403)) {
        clearRefreshCookie(res, authConfig);
      }
      return next(error);
    }
  }

  async function logout(req, res, next) {
    try {
      const cookies = parseCookieHeader(req.headers.cookie);
      const rawRefreshToken = cookies[authConfig.refreshCookieName] || '';

      const result = await authService.logoutCurrentSession({
        authorizationHeader: req.headers.authorization || '',
        rawRefreshToken,
      });

      clearRefreshCookie(res, authConfig);

      return res.status(200).json({
        success: true,
        message: result.message,
      });
    } catch (error) {
      return next(error);
    }
  }

  async function logoutAll(req, res, next) {
    try {
      const result = await authService.logoutAllDevices({
        userId: req.user.id,
      });

      clearRefreshCookie(res, authConfig);

      return res.status(200).json({
        success: true,
        message: result.message,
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
    refresh,
    logout,
    logoutAll,
    me,
  };
}

module.exports = {
  createAuthController,
};
