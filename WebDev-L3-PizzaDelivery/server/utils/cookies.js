const crypto = require('node:crypto');

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function parseCookieHeader(cookieHeader) {
  const cookies = Object.create(null);
  if (typeof cookieHeader !== 'string' || cookieHeader.trim().length === 0) {
    return cookies;
  }

  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = pair.slice(0, eqIndex).trim();
    if (!key || FORBIDDEN_KEYS.has(key)) continue;

    let rawVal = pair.slice(eqIndex + 1).trim();
    if (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) {
      rawVal = rawVal.slice(1, -1);
    }
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }

  return cookies;
}

function buildRefreshCookieOptions(authConfig, maxAgeMs) {
  const safeMaxAgeMs = Math.max(0, Number(maxAgeMs) || 0);
  // Host-only cookie: intentionally omits "domain".
  return {
    httpOnly: true,
    secure: Boolean(authConfig.refreshCookieSecure),
    sameSite: authConfig.refreshCookieSameSite || 'strict',
    path: authConfig.refreshCookiePath || '/api/auth',
    maxAge: safeMaxAgeMs,
    expires: new Date(Date.now() + safeMaxAgeMs),
  };
}

function buildClearCookieOptions(authConfig) {
  return {
    httpOnly: true,
    secure: Boolean(authConfig.refreshCookieSecure),
    sameSite: authConfig.refreshCookieSameSite || 'strict',
    path: authConfig.refreshCookiePath || '/api/auth',
  };
}

function setRefreshCookie(res, rawRefreshToken, authConfig, maxAgeMs) {
  res.cookie(
    authConfig.refreshCookieName,
    rawRefreshToken,
    buildRefreshCookieOptions(authConfig, maxAgeMs)
  );
}

function clearRefreshCookie(res, authConfig) {
  res.clearCookie(authConfig.refreshCookieName, buildClearCookieOptions(authConfig));
}

function extractSanitizedDeviceMetadata(req) {
  const rawUa = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '';
  const userAgent = rawUa.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 256);
  const rawIp = typeof req.ip === 'string' ? req.ip : '';
  const ipHash = rawIp ? crypto.createHash('sha256').update(rawIp).digest('hex') : '';
  return { userAgent, ipHash };
}

module.exports = {
  parseCookieHeader,
  buildRefreshCookieOptions,
  buildClearCookieOptions,
  setRefreshCookie,
  clearRefreshCookie,
  extractSanitizedDeviceMetadata,
};
