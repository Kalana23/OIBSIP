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

function createAuthRouter({ authController, authMiddleware, rateLimiters }) {
  const router = express.Router();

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
    rateLimiters.loginLimiter,
    rejectNoSqlInjection,
    validateBody(loginSchema),
    authController.login
  );

  router.get('/me', authMiddleware.authenticate, authController.me);

  return router;
}

module.exports = {
  createAuthRouter,
};
