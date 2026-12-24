const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const AppError = require('./appError');

const JWT_ALGORITHM = 'HS256';

function assertValidAuthConfig(authConfig) {
  if (!authConfig || !authConfig.enabled || !authConfig.valid) {
    throw new AppError(503, 'Authentication service is unavailable.', {
      code: 'AUTH_UNAVAILABLE',
    });
  }
}

function signAccessToken(userId, authConfig, options = {}) {
  assertValidAuthConfig(authConfig);

  const subject = String(userId);
  if (!mongoose.Types.ObjectId.isValid(subject)) {
    throw new AppError(500, 'Unable to issue authentication token.', {
      code: 'TOKEN_ISSUE_ERROR',
    });
  }

  const credentialVersion = options.credentialVersion;
  if (
    typeof credentialVersion !== 'number' ||
    !Number.isInteger(credentialVersion) ||
    credentialVersion < 0
  ) {
    throw new AppError(500, 'Unable to issue authentication token.', {
      code: 'TOKEN_ISSUE_ERROR',
    });
  }

  const sessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : '';
  if (!sessionId || sessionId.length < 16) {
    throw new AppError(500, 'Unable to issue authentication token.', {
      code: 'TOKEN_ISSUE_ERROR',
    });
  }

  // Strictly minimal JWT payload bound to validated credentialVersion (cv) and sessionId (sid):
  // never includes passwords, hashes, email, refresh tokens, or untrusted role claims.
  return jwt.sign(
    {
      type: 'access',
      cv: credentialVersion,
      sid: sessionId,
    },
    authConfig.jwtAccessSecret,
    {
      algorithm: JWT_ALGORITHM,
      expiresIn: authConfig.jwtAccessExpiresIn,
      issuer: authConfig.jwtIssuer,
      audience: authConfig.jwtAudience,
      subject,
      jwtid: crypto.randomUUID(),
    }
  );
}

function verifyAccessToken(token, authConfig, options = {}) {
  assertValidAuthConfig(authConfig);

  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new AppError(401, 'Authentication token is required.', {
      code: 'TOKEN_MISSING',
    });
  }

  try {
    const decoded = jwt.verify(token, authConfig.jwtAccessSecret, {
      algorithms: [JWT_ALGORITHM],
      issuer: authConfig.jwtIssuer,
      audience: authConfig.jwtAudience,
      ignoreExpiration: Boolean(options.ignoreExpiration),
      complete: false,
    });

    // Reject legacy or malformed tokens missing required claims (including integer cv >= 0 and sid).
    if (
      !decoded ||
      typeof decoded !== 'object' ||
      decoded.type !== 'access' ||
      typeof decoded.sub !== 'string' ||
      !mongoose.Types.ObjectId.isValid(decoded.sub) ||
      typeof decoded.cv !== 'number' ||
      !Number.isInteger(decoded.cv) ||
      decoded.cv < 0 ||
      typeof decoded.sid !== 'string' ||
      decoded.sid.trim().length < 16
    ) {
      throw new AppError(401, 'Invalid authentication token.', {
        code: 'TOKEN_INVALID',
      });
    }

    return decoded;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (error && error.name === 'TokenExpiredError') {
      throw new AppError(401, 'Authentication token has expired.', {
        code: 'TOKEN_EXPIRED',
      });
    }
    throw new AppError(401, 'Invalid authentication token.', {
      code: 'TOKEN_INVALID',
    });
  }
}

module.exports = {
  signAccessToken,
  verifyAccessToken,
  JWT_ALGORITHM,
};
