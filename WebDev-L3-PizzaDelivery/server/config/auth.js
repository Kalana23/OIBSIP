const MIN_SECRET_LENGTH = 32;
const PLACEHOLDER_PATTERNS = [/<.*>/, /change[-_]?me/i, /your[-_]?secret/i, /^secret$/i, /placeholder/i];
const COOKIE_NAME_REGEX = /^[A-Za-z0-9_-]{3,64}$/;
const ALLOWED_SAMESITE = new Set(['strict', 'lax']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function parseBoolean(value, defaultValue = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return defaultValue;
}

function parseBoundedInt(value, defaultValue, min, max) {
  if (value === undefined || value === null || value === '') return defaultValue;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return null;
  }
  return parsed;
}

function isPlaceholderSecret(secret) {
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(secret));
}

function parseAllowedOrigins(rawOrigins) {
  const source = typeof rawOrigins === 'string' && rawOrigins.trim() ? rawOrigins : 'http://localhost:5173';
  const items = source
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (items.length === 0) return null;

  const normalized = [];
  for (const item of items) {
    if (item === '*' || item.includes('*')) {
      return null;
    }
    try {
      const parsed = new URL(item);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      normalized.push(parsed.origin);
    } catch {
      return null;
    }
  }

  return Object.freeze(Array.from(new Set(normalized)));
}

function areAllOriginsLoopbackHttp(origins) {
  if (!Array.isArray(origins) || origins.length === 0) return false;
  return origins.every((origin) => {
    try {
      const parsed = new URL(origin);
      return parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
    } catch {
      return false;
    }
  });
}

function validateAuthConfig(config) {
  if (!config.corsAllowedOrigins) {
    return {
      ...config,
      valid: false,
      validationError: 'CORS_ALLOWED_ORIGINS must contain exact valid http:// or https:// origins without wildcards.',
    };
  }

  if (config.sessionAbsoluteDays === null) {
    return {
      ...config,
      valid: false,
      validationError: 'SESSION_ABSOLUTE_DAYS must be an integer between 1 and 30.',
    };
  }

  if (config.sessionIdleHours === null) {
    return {
      ...config,
      valid: false,
      validationError: 'SESSION_IDLE_HOURS must be an integer between 1 and 168.',
    };
  }

  if (config.sessionIdleMs > config.sessionAbsoluteMs) {
    return {
      ...config,
      valid: false,
      validationError: 'SESSION_IDLE_HOURS cannot exceed SESSION_ABSOLUTE_DAYS.',
    };
  }

  if (!COOKIE_NAME_REGEX.test(config.refreshCookieName)) {
    return {
      ...config,
      valid: false,
      validationError: 'REFRESH_COOKIE_NAME contains invalid characters.',
    };
  }

  if (!ALLOWED_SAMESITE.has(config.refreshCookieSameSite)) {
    return {
      ...config,
      valid: false,
      validationError: 'REFRESH_COOKIE_SAMESITE must be "strict" or "lax".',
    };
  }

  // Non-secure cookies are strictly forbidden in production and outside loopback HTTP dev.
  if (config.cookieAllowInsecureHttp) {
    if (config.nodeEnv === 'production' || !areAllOriginsLoopbackHttp(config.corsAllowedOrigins)) {
      return {
        ...config,
        refreshCookieSecure: true,
        valid: false,
        validationError:
          'COOKIE_ALLOW_INSECURE_HTTP is only permitted in non-production loopback HTTP development.',
      };
    }
  }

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
  const nodeEnv = (env.NODE_ENV || 'development').trim().toLowerCase();
  const sessionAbsoluteDays = parseBoundedInt(env.SESSION_ABSOLUTE_DAYS, 7, 1, 30);
  const sessionIdleHours = parseBoundedInt(env.SESSION_IDLE_HOURS, 24, 1, 168);
  const cookieAllowInsecureHttp = parseBoolean(env.COOKIE_ALLOW_INSECURE_HTTP, false);
  const corsAllowedOrigins = parseAllowedOrigins(env.CORS_ALLOWED_ORIGINS || env.FRONTEND_URL);

  const rawConfig = {
    nodeEnv,
    enabled: parseBoolean(env.AUTH_ENABLED, false),
    jwtAccessSecret: env.JWT_ACCESS_SECRET || '',
    jwtAccessExpiresIn: (env.JWT_ACCESS_EXPIRES_IN || '15m').trim(),
    jwtIssuer: (env.JWT_ISSUER || 'pizza-rush').trim(),
    jwtAudience: (env.JWT_AUDIENCE || 'pizza-rush-api').trim(),
    sessionAbsoluteDays,
    sessionIdleHours,
    sessionAbsoluteMs: sessionAbsoluteDays !== null ? sessionAbsoluteDays * 24 * 60 * 60 * 1000 : null,
    sessionIdleMs: sessionIdleHours !== null ? sessionIdleHours * 60 * 60 * 1000 : null,
    refreshCookieName: (env.REFRESH_COOKIE_NAME || 'pizza_rush_rt').trim(),
    refreshCookieSameSite: (env.REFRESH_COOKIE_SAMESITE || 'strict').trim().toLowerCase(),
    refreshCookiePath: '/api/auth',
    cookieAllowInsecureHttp,
    refreshCookieSecure: !cookieAllowInsecureHttp,
    corsAllowedOrigins,
  };

  return Object.freeze(validateAuthConfig(rawConfig));
}

module.exports = {
  loadAuthConfig,
  validateAuthConfig,
  parseAllowedOrigins,
  MIN_SECRET_LENGTH,
};
