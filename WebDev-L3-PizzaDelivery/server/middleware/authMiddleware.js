const AppError = require('../utils/appError');
const { verifyAccessToken } = require('../utils/jwt');
const { sanitizeUser } = require('../utils/sanitize');

function createAuthMiddleware({ UserModel, AuthSessionModel, authConfig }) {
  function requireAuthEnabled(_req, _res, next) {
    if (!authConfig || !authConfig.enabled) {
      return next(
        new AppError(503, 'Authentication service is currently disabled.', {
          code: 'AUTH_DISABLED',
        })
      );
    }

    if (!authConfig.valid) {
      return next(
        new AppError(503, 'Authentication service is temporarily unavailable.', {
          code: 'AUTH_MISCONFIGURED',
        })
      );
    }

    return next();
  }

  async function authenticate(req, _res, next) {
    try {
      if (!authConfig || !authConfig.enabled) {
        return next(
          new AppError(503, 'Authentication service is currently disabled.', {
            code: 'AUTH_DISABLED',
          })
        );
      }

      if (!authConfig.valid) {
        return next(
          new AppError(503, 'Authentication service is temporarily unavailable.', {
            code: 'AUTH_MISCONFIGURED',
          })
        );
      }

      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string') {
        return next(
          new AppError(401, 'Authentication token is required.', {
            code: 'TOKEN_MISSING',
          })
        );
      }

      const parts = authHeader.trim().split(/\s+/);
      if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1]) {
        return next(
          new AppError(401, 'Invalid authorization header format.', {
            code: 'TOKEN_INVALID',
          })
        );
      }

      const payload = verifyAccessToken(parts[1], authConfig);

      // Always load live user account & role from database (never trust client or stale claims).
      const user = await UserModel.findById(payload.sub);
      if (!user) {
        return next(
          new AppError(401, 'Invalid authentication token.', {
            code: 'TOKEN_INVALID',
          })
        );
      }

      if (user.accountStatus !== 'active') {
        return next(
          new AppError(403, 'Your account is not active. Please contact support.', {
            code: 'ACCOUNT_INACTIVE',
          })
        );
      }

      if (!user.isEmailVerified) {
        return next(
          new AppError(403, 'Email verification is required to access this resource.', {
            code: 'EMAIL_NOT_VERIFIED',
          })
        );
      }

      const currentCredentialVersion =
        typeof user.credentialVersion === 'number' && Number.isInteger(user.credentialVersion)
          ? user.credentialVersion
          : 0;

      if (payload.cv !== currentCredentialVersion) {
        return next(
          new AppError(401, 'Authentication session is no longer valid. Please sign in again.', {
            code: 'TOKEN_REVOKED',
          })
        );
      }

      // Validate active server-side session bound to sid, user, credentialVersion, and explicit expirations.
      const now = new Date();
      const session = await AuthSessionModel.findOne({
        sessionId: payload.sid,
        user: user._id,
      });

      if (!session || session.revokedAt !== null) {
        return next(
          new AppError(401, 'Authentication session has been revoked. Please sign in again.', {
            code: 'SESSION_REVOKED',
          })
        );
      }

      if (session.credentialVersion !== currentCredentialVersion) {
        return next(
          new AppError(401, 'Authentication session is no longer valid. Please sign in again.', {
            code: 'TOKEN_REVOKED',
          })
        );
      }

      if (session.expiresAt <= now || session.idleExpiresAt <= now) {
        return next(
          new AppError(401, 'Authentication session has expired. Please sign in again.', {
            code: 'SESSION_EXPIRED',
          })
        );
      }

      req.user = sanitizeUser(user);
      req.authSession = {
        sessionId: session.sessionId,
        familyId: session.familyId,
        credentialVersion: currentCredentialVersion,
      };
      return next();
    } catch (error) {
      return next(error);
    }
  }

  function authorizeRoles(...allowedRoles) {
    const allowedSet = new Set(allowedRoles);

    return (req, _res, next) => {
      if (!req.user) {
        return next(
          new AppError(401, 'Authentication required.', {
            code: 'UNAUTHENTICATED',
          })
        );
      }

      if (!allowedSet.has(req.user.role)) {
        return next(
          new AppError(403, 'You do not have permission to access this resource.', {
            code: 'FORBIDDEN',
          })
        );
      }

      return next();
    };
  }

  return {
    requireAuthEnabled,
    authenticate,
    authorizeRoles,
  };
}

module.exports = {
  createAuthMiddleware,
};
