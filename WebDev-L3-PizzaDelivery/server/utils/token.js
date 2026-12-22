const crypto = require('node:crypto');

const VERIFICATION_TOKEN_BYTES = 32;

function generateRawToken() {
  return crypto.randomBytes(VERIFICATION_TOKEN_BYTES).toString('hex');
}

function hashToken(rawToken) {
  if (typeof rawToken !== 'string' || rawToken.trim().length === 0) {
    throw new Error('Token must be a non-empty string.');
  }
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

module.exports = {
  generateRawToken,
  hashToken,
  VERIFICATION_TOKEN_BYTES,
};
