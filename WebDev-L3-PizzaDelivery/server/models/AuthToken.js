const mongoose = require('mongoose');

const { Schema } = mongoose;

const TOKEN_PURPOSES = Object.freeze([
  'email_verification',
  'password_reset',
  'refresh_token',
]);

// Store only cryptographic digests (e.g., SHA-256 hex = 64 chars); never plaintext tokens.
const HEX_HASH_REGEX = /^[a-f0-9]{64,128}$/i;

const authTokenSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required.'],
    },
    tokenHash: {
      type: String,
      required: [true, 'Hashed token is required.'],
      trim: true,
      match: [HEX_HASH_REGEX, 'Token must be stored as a valid cryptographic hex hash.'],
      select: false,
    },
    purpose: {
      type: String,
      required: [true, 'Token purpose is required.'],
      enum: {
        values: TOKEN_PURPOSES,
        message: 'Invalid authentication token purpose.',
      },
    },
    expiresAt: {
      type: Date,
      required: [true, 'Token expiration date is required.'],
    },
    usedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    strict: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.tokenHash;
        delete ret.__v;
        return ret;
      },
    },
  }
);

authTokenSchema.index({ tokenHash: 1 }, { unique: true });
authTokenSchema.index({ user: 1, purpose: 1, usedAt: 1 });
authTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const AuthToken = mongoose.models.AuthToken || mongoose.model('AuthToken', authTokenSchema);
AuthToken.PURPOSES = TOKEN_PURPOSES;

module.exports = AuthToken;
