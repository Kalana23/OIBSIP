const MIN_SECRET_LENGTH = 32;
const PLACEHOLDER_PATTERNS = [/<.*>/, /change[-_]?me/i, /your[-_]?secret/i, /^secret$/i, /placeholder/i];

function parseBoolean(value, defaultValue = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return defaultValue;
}

function isPlaceholderSecret(secret) {
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(secret));
}

function validateAuthConfig(config) {
  if (!config.enabled) {
    return {
      ...config,
      valid: true,
      validationError: null,
    };
  }

  const secret = typeof config.jwtAccessSecret === 'string' ? config.jwtAccessSecret.trim() : '';
  if (!secret || secret.length < MIN_SECRET_LENGTH || isPlaceholderSecret(secret)) {
    return {
      ...config,
      valid: false,
      validationError: `JWT_ACCESS_SECRET must be a cryptographically random string of at least ${MIN_SECRET_LENGTH} characters.`,
    };
  }

  if (!config.jwtIssuer || typeof config.jwtIssuer !== 'string') {
    return {
      ...config,
      valid: false,
      validationError: 'JWT_ISSUER is required when authentication is enabled.',
    };
  }

  if (!config.jwtAudience || typeof config.jwtAudience !== 'string') {
    return {
      ...config,
      valid: false,
      validationError: 'JWT_AUDIENCE is required when authentication is enabled.',
    };
  }

  if (!config.jwtAccessExpiresIn || typeof config.jwtAccessExpiresIn !== 'string') {
    return {
      ...config,
      valid: false,
      validationError: 'JWT_ACCESS_EXPIRES_IN is required when authentication is enabled.',
    };
  }

  return {
    ...config,
    jwtAccessSecret: secret,
    valid: true,
    validationError: null,
  };
}

function loadAuthConfig(env = process.env) {
  const rawConfig = {
    enabled: parseBoolean(env.AUTH_ENABLED, false),
    jwtAccessSecret: env.JWT_ACCESS_SECRET || '',
    jwtAccessExpiresIn: (env.JWT_ACCESS_EXPIRES_IN || '15m').trim(),
    jwtIssuer: (env.JWT_ISSUER || 'pizza-rush').trim(),
    jwtAudience: (env.JWT_AUDIENCE || 'pizza-rush-api').trim(),
  };

  return Object.freeze(validateAuthConfig(rawConfig));
}

module.exports = {
  loadAuthConfig,
  validateAuthConfig,
  MIN_SECRET_LENGTH,
};
