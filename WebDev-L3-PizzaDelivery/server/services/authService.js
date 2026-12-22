const AppError = require('../utils/appError');
const { hashPassword, verifyPassword, verifyDummyPassword } = require('../utils/password');
const { generateRawToken, hashToken } = require('../utils/token');
const { signAccessToken } = require('../utils/jwt');
const { sanitizeUser } = require('../utils/sanitize');

const GENERIC_REGISTRATION_MESSAGE =
  'Registration request received. If your email is eligible, please verify your email address before signing in.';

const GENERIC_RESEND_MESSAGE =
  'If your account is eligible for email verification, a new verification email has been sent.';

const EMAIL_VERIFICATION_PURPOSE = 'email_verification';

function createAuthService({
  UserModel,
  AuthTokenModel,
  authConfig,
  emailConfig,
  emailService,
  testHooks = null,
}) {
  const expiresMinutes = (emailConfig && emailConfig.verificationExpiresMinutes) || 60;
  const resendCooldownMs =
    ((emailConfig && emailConfig.resendCooldownSeconds) || 60) * 1000;

  async function registerUser({ fullName, email, password }) {
    const normalizedEmail = email.trim().toLowerCase();
    const cleanName = fullName.trim();

    const existingUser = await UserModel.findOne({ email: normalizedEmail }).select('_id');
    if (existingUser) {
      // Constant-time mitigation; never modify existing credentials or leak existence.
      await verifyDummyPassword(password);
      return {
        message: GENERIC_REGISTRATION_MESSAGE,
      };
    }

    // Perform CPU/memory-hard hashing outside any MongoDB transaction.
    const passwordHash = await hashPassword(password);
    const rawToken = generateRawToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + expiresMinutes * 60 * 1000);

    let committedUser = null;
    const session = await UserModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        const [createdUser] = await UserModel.create(
          [
            {
              fullName: cleanName,
              email: normalizedEmail,
              passwordHash,
              role: 'customer',
              isEmailVerified: false,
              accountStatus: 'active',
            },
          ],
          { session }
        );

        if (testHooks && typeof testHooks.beforeRegistrationTokenCreate === 'function') {
          await testHooks.beforeRegistrationTokenCreate({ user: createdUser, session });
        }

        await AuthTokenModel.create(
          [
            {
              user: createdUser._id,
              tokenHash,
              purpose: EMAIL_VERIFICATION_PURPOSE,
              expiresAt,
            },
          ],
          { session }
        );

        committedUser = createdUser;
      });
    } catch (error) {
      // Concurrent duplicate registration: return generic response without altering existing account.
      if (error && error.code === 11000) {
        return {
          message: GENERIC_REGISTRATION_MESSAGE,
        };
      }
      throw error;
    } finally {
      await session.endSession();
    }

    // Deliver verification email strictly outside the retriable database transaction.
    if (committedUser && emailService) {
      try {
        await emailService.sendVerificationEmail({
          to: normalizedEmail,
          fullName: committedUser.fullName,
          rawToken,
        });
      } catch (_deliveryError) {
        // Account remains unverified and eligible for secure resend; error already sanitized/logged.
      }
    }

    return {
      message: GENERIC_REGISTRATION_MESSAGE,
    };
  }

  async function verifyEmail({ token, password }) {
    const now = new Date();
    const tokenHash = hashToken(token);

    const tokenDoc = await AuthTokenModel.findOne({
      tokenHash,
      purpose: EMAIL_VERIFICATION_PURPOSE,
    });

    if (!tokenDoc || tokenDoc.usedAt !== null || tokenDoc.expiresAt <= now) {
      await verifyDummyPassword(password);
      throw new AppError(400, 'Invalid or expired verification token.', {
        code: 'INVALID_VERIFICATION_TOKEN',
      });
    }

    const user = await UserModel.findById(tokenDoc.user).select('+passwordHash');
    if (!user) {
      await verifyDummyPassword(password);
      throw new AppError(400, 'Invalid or expired verification token.', {
        code: 'INVALID_VERIFICATION_TOKEN',
      });
    }

    if (user.accountStatus !== 'active') {
      throw new AppError(403, 'Your account is not active. Please contact support.', {
        code: 'ACCOUNT_INACTIVE',
      });
    }

    if (user.isEmailVerified) {
      throw new AppError(400, 'Invalid or expired verification token.', {
        code: 'INVALID_VERIFICATION_TOKEN',
      });
    }

    // Require proof of original registration password to prevent account pre-hijacking.
    const passwordMatches = await verifyPassword(password, user.passwordHash);
    if (!passwordMatches) {
      throw new AppError(401, 'Invalid email verification credentials.', {
        code: 'INVALID_CREDENTIALS',
      });
    }

    const verifiedPasswordHash = user.passwordHash;
    const session = await UserModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        const txNow = new Date();

        const consumedToken = await AuthTokenModel.findOneAndUpdate(
          {
            _id: tokenDoc._id,
            tokenHash,
            purpose: EMAIL_VERIFICATION_PURPOSE,
            usedAt: null,
            expiresAt: { $gt: txNow },
          },
          { $set: { usedAt: txNow } },
          { returnDocument: 'after', session }
        );

        if (!consumedToken) {
          throw new AppError(400, 'Invalid or expired verification token.', {
            code: 'INVALID_VERIFICATION_TOKEN',
          });
        }

        // Ensure account status, verification status, and passwordHash did not change mid-flight.
        const activatedUser = await UserModel.findOneAndUpdate(
          {
            _id: user._id,
            passwordHash: verifiedPasswordHash,
            accountStatus: 'active',
            isEmailVerified: false,
          },
          {
            $set: {
              isEmailVerified: true,
              emailVerifiedAt: txNow,
            },
          },
          { returnDocument: 'after', session }
        );

        if (!activatedUser) {
          throw new AppError(409, 'Account state changed during verification. Please try again.', {
            code: 'ACCOUNT_STATE_CHANGED',
          });
        }

        // Invalidate any other unused verification tokens for this user.
        await AuthTokenModel.updateMany(
          {
            user: user._id,
            purpose: EMAIL_VERIFICATION_PURPOSE,
            usedAt: null,
            _id: { $ne: consumedToken._id },
          },
          { $set: { usedAt: txNow } },
          { session }
        );
      });
    } finally {
      await session.endSession();
    }

    // Do not issue a JWT automatically; customer must sign in normally.
    return {
      message: 'Email verified successfully. You may now sign in.',
    };
  }

  async function resendVerification({ email, password }) {
    const normalizedEmail = email.trim().toLowerCase();

    const user = await UserModel.findOne({ email: normalizedEmail }).select('+passwordHash');
    if (!user) {
      await verifyDummyPassword(password);
      return {
        message: GENERIC_RESEND_MESSAGE,
      };
    }

    const passwordMatches = await verifyPassword(password, user.passwordHash);
    if (!passwordMatches) {
      return {
        message: GENERIC_RESEND_MESSAGE,
      };
    }

    if (user.accountStatus !== 'active' || user.isEmailVerified) {
      return {
        message: GENERIC_RESEND_MESSAGE,
      };
    }

    const verifiedPasswordHash = user.passwordHash;
    const rawToken = generateRawToken();
    const tokenHash = hashToken(rawToken);
    let shouldSendEmail = false;

    const session = await UserModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        shouldSendEmail = false;
        const txNow = new Date();

        // Write-lock the User document inside the transaction to serialize concurrent resends
        // and guarantee account & password state have not changed.
        const lockedUser = await UserModel.findOneAndUpdate(
          {
            _id: user._id,
            passwordHash: verifiedPasswordHash,
            accountStatus: 'active',
            isEmailVerified: false,
          },
          { $set: { updatedAt: txNow } },
          { returnDocument: 'after', session }
        );

        if (!lockedUser) {
          return;
        }

        const latestToken = await AuthTokenModel.findOne({
          user: user._id,
          purpose: EMAIL_VERIFICATION_PURPOSE,
        })
          .sort({ createdAt: -1 })
          .session(session);

        if (latestToken && txNow.getTime() - latestToken.createdAt.getTime() < resendCooldownMs) {
          return;
        }

        // Atomically invalidate all previous unused verification tokens before issuing a new one.
        await AuthTokenModel.updateMany(
          {
            user: user._id,
            purpose: EMAIL_VERIFICATION_PURPOSE,
            usedAt: null,
          },
          { $set: { usedAt: txNow } },
          { session }
        );

        await AuthTokenModel.create(
          [
            {
              user: user._id,
              tokenHash,
              purpose: EMAIL_VERIFICATION_PURPOSE,
              expiresAt: new Date(txNow.getTime() + expiresMinutes * 60 * 1000),
            },
          ],
          { session }
        );

        shouldSendEmail = true;
      });
    } finally {
      await session.endSession();
    }

    // Send email outside the retriable database transaction.
    if (shouldSendEmail && emailService) {
      try {
        await emailService.sendVerificationEmail({
          to: normalizedEmail,
          fullName: user.fullName,
          rawToken,
        });
      } catch (_deliveryError) {
        // Sanitized error already logged; return generic response.
      }
    }

    return {
      message: GENERIC_RESEND_MESSAGE,
    };
  }

  async function loginUser({ email, password }) {
    const normalizedEmail = email.trim().toLowerCase();

    const user = await UserModel.findOne({ email: normalizedEmail }).select('+passwordHash');
    if (!user) {
      await verifyDummyPassword(password);
      throw new AppError(401, 'Invalid email or password.', {
        code: 'INVALID_CREDENTIALS',
      });
    }

    const isMatch = await verifyPassword(password, user.passwordHash);
    if (!isMatch) {
      throw new AppError(401, 'Invalid email or password.', {
        code: 'INVALID_CREDENTIALS',
      });
    }

    if (user.accountStatus !== 'active') {
      throw new AppError(403, 'Your account is not active. Please contact support.', {
        code: 'ACCOUNT_INACTIVE',
      });
    }

    if (!user.isEmailVerified) {
      throw new AppError(403, 'Please verify your email address before signing in.', {
        code: 'EMAIL_NOT_VERIFIED',
      });
    }

    const accessToken = signAccessToken(user._id, authConfig);

    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: authConfig.jwtAccessExpiresIn,
      user: sanitizeUser(user),
    };
  }

  return {
    registerUser,
    verifyEmail,
    resendVerification,
    loginUser,
  };
}

module.exports = {
  createAuthService,
  GENERIC_REGISTRATION_MESSAGE,
  GENERIC_RESEND_MESSAGE,
};
