const mongoose = require('mongoose');

const { Schema } = mongoose;

const HEX_HASH_REGEX = /^[a-f0-9]{64,128}$/i;

const REVOCATION_REASONS = Object.freeze([
  'logout',
  'logout_all',
  'password_reset',
  'token_reuse',
  'account_inactive',
  'admin_revoked',
]);

function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

const deviceMetadataSchema = new Schema(
  {
    userAgent: {
      type: String,
      trim: true,
      maxlength: [256, 'User agent metadata cannot exceed 256 characters.'],
      default: '',
    },
    ipHash: {
      type: String,
      trim: true,
      maxlength: [64, 'IP hash cannot exceed 64 characters.'],
      default: '',
    },
  },
  { _id: false }
);

const authSessionSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required.'],
    },
    sessionId: {
      type: String,
      required: [true, 'Unique session ID is required.'],
      trim: true,
      minlength: [16, 'Session ID must be at least 16 characters.'],
      maxlength: [128, 'Session ID cannot exceed 128 characters.'],
    },
    familyId: {
      type: String,
      required: [true, 'Token family ID is required.'],
      trim: true,
      minlength: [16, 'Family ID must be at least 16 characters.'],
      maxlength: [128, 'Family ID cannot exceed 128 characters.'],
    },
    credentialVersion: {
      type: Number,
      required: [true, 'Credential version is required.'],
      min: [0, 'Credential version cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Credential version must be a non-negative integer.',
      },
    },
    // Store only SHA-256 hash of the active refresh token; unset upon revocation.
    currentRefreshTokenHash: {
      type: String,
      trim: true,
      match: [HEX_HASH_REGEX, 'Refresh token must be stored as a cryptographic hex hash.'],
      select: false,
    },
    // Retained for the full absolute session lifetime to detect replay/reuse of rotated tokens.
    consumedRefreshTokenHashes: {
      type: [
        {
          type: String,
          trim: true,
          match: [HEX_HASH_REGEX, 'Consumed token hash must be a valid hex hash.'],
        },
      ],
      default: [],
      select: false,
    },
    rotationCount: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Rotation count cannot be negative.'],
      validate: {
        validator: isNonNegativeInteger,
        message: 'Rotation count must be a non-negative integer.',
      },
    },
    lastActivityAt: {
      type: Date,
      required: [true, 'Last activity timestamp is required.'],
      default: Date.now,
    },
    // Absolute session expiration (never extended on refresh).
    expiresAt: {
      type: Date,
      required: [true, 'Absolute session expiration is required.'],
    },
    // Sliding idle expiration (extended on refresh, capped at expiresAt).
    idleExpiresAt: {
      type: Date,
      required: [true, 'Idle session expiration is required.'],
    },
    // MongoDB TTL cleanup target (set to absolute expiresAt so consumed hashes persist for full session lifetime).
    cleanupAt: {
      type: Date,
      required: [true, 'Session cleanup timestamp is required.'],
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    revocationReason: {
      type: String,
      enum: {
        values: [...REVOCATION_REASONS, null],
        message: 'Invalid session revocation reason.',
      },
      default: null,
    },
    deviceMetadata: {
      type: deviceMetadataSchema,
      default: () => ({ userAgent: '', ipHash: '' }),
    },
  },
  {
    timestamps: true,
    strict: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.currentRefreshTokenHash;
        delete ret.consumedRefreshTokenHashes;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        delete ret.currentRefreshTokenHash;
        delete ret.consumedRefreshTokenHashes;
        delete ret.__v;
        return ret;
      },
    },
  }
);

authSessionSchema.index({ sessionId: 1 }, { unique: true });
authSessionSchema.index({ familyId: 1 });
authSessionSchema.index(
  { currentRefreshTokenHash: 1 },
  {
    unique: true,
    partialFilterExpression: { currentRefreshTokenHash: { $type: 'string' } },
  }
);
authSessionSchema.index({ consumedRefreshTokenHashes: 1 });
authSessionSchema.index({ user: 1, revokedAt: 1, expiresAt: 1 });
authSessionSchema.index({ cleanupAt: 1 }, { expireAfterSeconds: 0 });

const AuthSession =
  mongoose.models.AuthSession || mongoose.model('AuthSession', authSessionSchema);
AuthSession.REVOCATION_REASONS = REVOCATION_REASONS;

module.exports = AuthSession;
