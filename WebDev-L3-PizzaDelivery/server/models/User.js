const mongoose = require('mongoose');

const { Schema } = mongoose;

const USER_ROLES = Object.freeze(['customer', 'admin']);
const ACCOUNT_STATUSES = Object.freeze(['active', 'suspended', 'deactivated']);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const userSchema = new Schema(
  {
    fullName: {
      type: String,
      required: [true, 'Full name is required.'],
      trim: true,
      minlength: [2, 'Full name must be at least 2 characters.'],
      maxlength: [100, 'Full name cannot exceed 100 characters.'],
    },
    email: {
      type: String,
      required: [true, 'Email address is required.'],
      trim: true,
      lowercase: true,
      maxlength: [254, 'Email address cannot exceed 254 characters.'],
      match: [EMAIL_REGEX, 'Please provide a valid email address.'],
    },
    passwordHash: {
      type: String,
      required: [true, 'Password hash is required.'],
      minlength: [20, 'Password hash must be a valid cryptographic hash.'],
      select: false,
    },
    role: {
      type: String,
      required: [true, 'User role is required.'],
      enum: {
        values: USER_ROLES,
        message: 'Role must be either customer or admin.',
      },
      default: 'customer',
    },
    isEmailVerified: {
      type: Boolean,
      required: true,
      default: false,
    },
    emailVerifiedAt: {
      type: Date,
      default: null,
    },
    accountStatus: {
      type: String,
      required: [true, 'Account status is required.'],
      enum: {
        values: ACCOUNT_STATUSES,
        message: 'Invalid account status.',
      },
      default: 'active',
    },
    // Monotonically incremented on password resets/credential changes to invalidate prior JWTs.
    credentialVersion: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Credential version cannot be negative.'],
      validate: {
        validator(value) {
          return typeof value === 'number' && Number.isInteger(value) && value >= 0;
        },
        message: 'Credential version must be a non-negative integer.',
      },
    },
    passwordChangedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    strict: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.passwordHash;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        delete ret.passwordHash;
        delete ret.__v;
        return ret;
      },
    },
  }
);

userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ role: 1, accountStatus: 1 });

const User = mongoose.models.User || mongoose.model('User', userSchema);
User.ROLES = USER_ROLES;
User.ACCOUNT_STATUSES = ACCOUNT_STATUSES;

module.exports = User;
