const express = require('express');
const {
  registerSchema,
  loginSchema,
  verifyEmailSchema,
  resendVerificationSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} = require('../validators/authValidators');
const { rejectNoSqlInjection, validateBody } = require('../middleware/validateRequest');
const { setNoStoreHeaders } = require('../middleware/csrfProtection');

function createAuthRouter({ authController, authMiddleware, rateLimiters, csrfProtection }) {
  const router = express.Router();

  router.use(setNoStoreHeaders);
  router.use(authMiddleware.requireAuthEnabled);

  router.post(
    '/register',
    rateLimiters.registerLimiter,
    rejectNoSqlInjection,
    validateBody(registerSchema),
    authController.register
  );

  router.post(
    '/verify-email',
    rateLimiters.verifyLimiter,
    rejectNoSqlInjection,
    validateBody(verifyEmailSchema),
    authController.verifyEmail
  );

  router.post(
    '/resend-verification',
    rateLimiters.resendLimiter,
    rejectNoSqlInjection,
    validateBody(resendVerificationSchema),
    authController.resendVerification
  );

  router.post(
    '/forgot-password',
    rateLimiters.forgotPasswordLimiter,
    rejectNoSqlInjection,
    validateBody(forgotPasswordSchema),
    authController.forgotPassword
  );

  router.post(
    '/reset-password',
    rateLimiters.resetPasswordLimiter,
    rejectNoSqlInjection,
    validateBody(resetPasswordSchema),
    authController.resetPassword
  );

  router.post(
    '/login',
    csrfProtection,
    rateLimiters.loginLimiter,
    rejectNoSqlInjection,
    validateBody(loginSchema),
    authController.login
  );

  router.post(
    '/refresh',
    csrfProtection,
    rateLimiters.refreshLimiter,
    authController.refresh
  );

  router.post(
    '/logout',
    csrfProtection,
    rateLimiters.logoutLimiter,
    authController.logout
  );

  router.post(
    '/logout-all',
    csrfProtection,
    rateLimiters.logoutLimiter,
    authMiddleware.authenticate,
    authController.logoutAll
  );

  router.get('/me', authMiddleware.authenticate, authController.me);

  return router;
}

module.exports = {
  createAuthRouter,
};
