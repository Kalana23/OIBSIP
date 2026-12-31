function sanitizeUser(user) {
  if (!user) return null;

  return {
    id: String(user._id || user.id),
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    isEmailVerified: Boolean(user.isEmailVerified),
    accountStatus: user.accountStatus,
    createdAt: user.createdAt || null,
    updatedAt: user.updatedAt || null,
  };
}

function redactSensitiveText(input) {
  if (typeof input !== 'string') return '';
  return input
    .replace(/mongodb(\+srv)?:\/\/[^\s"'`]+/gi, '[REDACTED_MONGODB_URI]')
    .replace(/Bearer\s+[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/gi, 'Bearer [REDACTED_JWT]')
    .replace(/Basic\s+[A-Za-z0-9+/=]+/gi, 'Basic [REDACTED_BASIC_AUTH]')
    .replace(/eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/g, '[REDACTED_JWT]')
    .replace(/\$scrypt\$[^\s"'`]+/g, '[REDACTED_HASH]')
    .replace(/\b(rzp_test_|rzp_live_|sk_test_|sk_live_|whsec_)[A-Za-z0-9_-]+/g, '[REDACTED_PAYMENT_SECRET]')
    .replace(/(pizza_rush_rt|refreshToken)=[^;\s"'`]+/gi, '$1=[REDACTED_COOKIE]')
    .replace(/\b[a-f0-9]{64}\b/gi, '[REDACTED_HEX_TOKEN]');
}

module.exports = {
  sanitizeUser,
  redactSensitiveText,
};
