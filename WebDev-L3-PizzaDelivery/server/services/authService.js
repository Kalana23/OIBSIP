const crypto = require('node:crypto');
const AppError = require('../utils/appError');
const { hashPassword, verifyPassword, verifyDummyPassword } = require('../utils/password');
const { generateRawToken, hashToken } = require('../utils/token');
const { signAccessToken, verifyAccessToken } = require('../utils/jwt');
const { sanitizeUser } = require('../utils/sanitize');
const { createBoundedEmailDispatcher } = require('../utils/emailDispatcher');

const GENERIC_REGISTRATION_MESSAGE =
  'Registration request received. If your email is eligible, please verify your email address before signing in.';

const GENERIC_RESEND_MESSAGE =
  'If your account is eligible for email verification, a new verification email has been sent.';

const GENERIC_FORGOT_PASSWORD_MESSAGE =
  'If an active, verified account matches that email address, password reset instructions have been sent.';

const EMAIL_VERIFICATION_PURPOSE = 'email_verification';
const PASSWORD_RESET_PURPOSE = 'password_reset';
const DEFAULT_PASSWORD_RESET_MAX_PER_HOUR = 5;
const RAW_REFRESH_TOKEN_REGEX = /^[a-f0-9]{64}$/i;

function getCredentialVersion(user) {
  return typeof user.credentialVersion === 'number' && Number.isInteger(user.credentialVersion)
    ? user.credentialVersion
    : 0;
}

function credentialVersionFilter(expectedVersion) {
  if (expectedVersion === 0) {
    return { $in: [0, null] };
  }
  return expectedVersion;
}

function createAuthService({
  UserModel,
  AuthTokenModel,
  AuthSessionModel,
  authConfig,
  emailConfig,
  emailService,
  emailDispatcher = createBoundedEmailDispatcher(),
  passwordResetMaxPerHour = DEFAULT_PASSWORD_RESET_MAX_PER_HOUR,
  testHooks = null,
}) {
  const verificationExpiresMinutes =
    (emailConfig && emailConfig.verificationExpiresMinutes) || 60;
  const resendCooldownMs =
    ((emailConfig && emailConfig.resendCooldownSeconds) || 60) * 1000;
  const passwordResetExpiresMinutes =
    (emailConfig && emailConfig.passwordResetExpiresMinutes) || 15;
  const passwordResetCooldownMs =
    ((emailConfig && emailConfig.passwordResetCooldownSeconds) || 60) * 1000;
  const absoluteSessionMs =
    (authConfig && authConfig.sessionAbsoluteMs) || 7 * 24 * 60 * 60 * 1000;
  const idleSessionMs =
    (authConfig && authConfig.sessionIdleMs) || 24 * 60 * 60 * 1000;

  async function commitFamilyRevocation(familyId, reason) {
    const txSession = await UserModel.db.startSession();
    try {
      await txSession.withTransaction(async () => {
        const txNow = new Date();
        await AuthSessionModel.updateMany(
          { familyId },
          {
            $set: {
              revokedAt: txNow,
              revocationReason: reason,
            },
            $unset: { currentRefreshTokenHash: '' },
          },
          { session: txSession }
        );
      });
    } finally {
      await txSession.endSession();
    }
  }

  async function registerUser({ fullName, email, password }) {
    const normalizedEmail = email.trim().toLowerCase();
    const cleanName = fullName.trim();

    const existingUser = await UserModel.findOne({ email: normalizedEmail }).select('_id');
    if (existingUser) {
      await verifyDummyPassword(password);
      return {
        message: GENERIC_REGISTRATION_MESSAGE,
      };
    }

    const passwordHash = await hashPassword(password);
    const rawToken = generateRawToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + verificationExpiresMinutes * 60 * 1000);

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
              credentialVersion: 0,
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
      if (error && error.code === 11000) {
        return {
          message: GENERIC_REGISTRATION_MESSAGE,
        };
      }
      throw error;
    } finally {
      await session.endSession();
    }

    if (committedUser && emailService) {
      try {
        await emailService.sendVerificationEmail({
          to: normalizedEmail,
          fullName: committedUser.fullName,
          rawToken,
        });
      } catch (_deliveryError) {
        // Account remains unverified and eligible for secure resend.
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
              expiresAt: new Date(txNow.getTime() + verificationExpiresMinutes * 60 * 1000),
            },
          ],
          { session }
        );

        shouldSendEmail = true;
      });
    } finally {
      await session.endSession();
    }

    if (shouldSendEmail && emailService) {
      try {
        await emailService.sendVerificationEmail({
          to: normalizedEmail,
          fullName: user.fullName,
          rawToken,
        });
      } catch (_deliveryError) {
        // Return generic response.
      }
    }

    return {
      message: GENERIC_RESEND_MESSAGE,
    };
  }

  async function requestPasswordReset({ email }) {
    const normalizedEmail = email.trim().toLowerCase();

    const user = await UserModel.findOne({ email: normalizedEmail });
    if (!user || user.accountStatus !== 'active' || !user.isEmailVerified) {
      hashToken(generateRawToken());
      return {
        message: GENERIC_FORGOT_PASSWORD_MESSAGE,
      };
    }

    const rawToken = generateRawToken();
    const tokenHash = hashToken(rawToken);
    let shouldSendEmail = false;

    const session = await UserModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        shouldSendEmail = false;
        const txNow = new Date();

        const lockedUser = await UserModel.findOneAndUpdate(
          {
            _id: user._id,
            accountStatus: 'active',
            isEmailVerified: true,
          },
          { $set: { updatedAt: txNow } },
          { returnDocument: 'after', session }
        );

        if (!lockedUser) {
          return;
        }

        const latestResetToken = await AuthTokenModel.findOne({
          user: user._id,
          purpose: PASSWORD_RESET_PURPOSE,
        })
          .sort({ createdAt: -1 })
          .session(session);

        if (
          latestResetToken &&
          txNow.getTime() - latestResetToken.createdAt.getTime() < passwordResetCooldownMs
        ) {
          return;
        }

        const oneHourAgo = new Date(txNow.getTime() - 60 * 60 * 1000);
        const recentCount = await AuthTokenModel.countDocuments({
          user: user._id,
          purpose: PASSWORD_RESET_PURPOSE,
          createdAt: { $gte: oneHourAgo },
        }).session(session);

        if (recentCount >= passwordResetMaxPerHour) {
          return;
        }

        await AuthTokenModel.updateMany(
          {
            user: user._id,
            purpose: PASSWORD_RESET_PURPOSE,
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
              purpose: PASSWORD_RESET_PURPOSE,
              expiresAt: new Date(txNow.getTime() + passwordResetExpiresMinutes * 60 * 1000),
            },
          ],
          { session }
        );

        shouldSendEmail = true;
      });
    } finally {
      await session.endSession();
    }

    if (shouldSendEmail && emailService) {
      emailDispatcher.dispatch('password_reset_email', () =>
        emailService.sendPasswordResetEmail({
          to: normalizedEmail,
          fullName: user.fullName,
          rawToken,
        })
      );
    }

    return {
      message: GENERIC_FORGOT_PASSWORD_MESSAGE,
    };
  }

  async function resetPassword({ token, newPassword }) {
    const now = new Date();
    const tokenHash = hashToken(token);

    const tokenDoc = await AuthTokenModel.findOne({
      tokenHash,
      purpose: PASSWORD_RESET_PURPOSE,
    });

    if (!tokenDoc || tokenDoc.usedAt !== null || tokenDoc.expiresAt <= now) {
      await verifyDummyPassword(newPassword);
      throw new AppError(400, 'Invalid or expired password reset token.', {
        code: 'INVALID_RESET_TOKEN',
      });
    }

    const user = await UserModel.findById(tokenDoc.user).select('+passwordHash');
    if (!user) {
      await verifyDummyPassword(newPassword);
      throw new AppError(400, 'Invalid or expired password reset token.', {
        code: 'INVALID_RESET_TOKEN',
      });
    }

    if (user.accountStatus !== 'active') {
      throw new AppError(403, 'Your account is not active. Please contact support.', {
        code: 'ACCOUNT_INACTIVE',
      });
    }

    if (!user.isEmailVerified) {
      throw new AppError(403, 'Email verification is required before resetting your password.', {
        code: 'EMAIL_NOT_VERIFIED',
      });
    }

    const expectedPasswordHash = user.passwordHash;
    const expectedCredentialVersion = getCredentialVersion(user);
    const newPasswordHash = await hashPassword(newPassword);

    let changedAtIso = null;
    const session = await UserModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        const txNow = new Date();

        const consumedToken = await AuthTokenModel.findOneAndUpdate(
          {
            _id: tokenDoc._id,
            tokenHash,
            purpose: PASSWORD_RESET_PURPOSE,
            usedAt: null,
            expiresAt: { $gt: txNow },
          },
          { $set: { usedAt: txNow } },
          { returnDocument: 'after', session }
        );

        if (!consumedToken) {
          throw new AppError(400, 'Invalid or expired password reset token.', {
            code: 'INVALID_RESET_TOKEN',
          });
        }

        if (testHooks && typeof testHooks.beforePasswordResetCommit === 'function') {
          await testHooks.beforePasswordResetCommit({ user, consumedToken, session });
        }

        const updatedUser = await UserModel.findOneAndUpdate(
          {
            _id: user._id,
            accountStatus: 'active',
            isEmailVerified: true,
            passwordHash: expectedPasswordHash,
            credentialVersion: credentialVersionFilter(expectedCredentialVersion),
          },
          {
            $set: {
              passwordHash: newPasswordHash,
              passwordChangedAt: txNow,
              credentialVersion: expectedCredentialVersion + 1,
            },
          },
          { returnDocument: 'after', session }
        );

        if (!updatedUser) {
          throw new AppError(409, 'Account state changed during password reset. Please try again.', {
            code: 'ACCOUNT_STATE_CHANGED',
          });
        }

        // Invalidate all remaining unused password reset tokens for this account.
        await AuthTokenModel.updateMany(
          {
            user: user._id,
            purpose: PASSWORD_RESET_PURPOSE,
            usedAt: null,
            _id: { $ne: consumedToken._id },
          },
          { $set: { usedAt: txNow } },
          { session }
        );

        // Revoke all active AuthSessions and refresh tokens atomically with password reset.
        await AuthSessionModel.updateMany(
          {
            user: user._id,
            revokedAt: null,
          },
          {
            $set: {
              revokedAt: txNow,
              revocationReason: 'password_reset',
            },
            $unset: { currentRefreshTokenHash: '' },
          },
          { session }
        );

        changedAtIso = txNow.toISOString();
      });
    } finally {
      await session.endSession();
    }

    if (changedAtIso && emailService) {
      emailDispatcher.dispatch('password_changed_notification', () =>
        emailService.sendPasswordChangedEmail({
          to: user.email,
          fullName: user.fullName,
          changedAtIso,
        })
      );
    }

    return {
      message: 'Password has been reset successfully. Please sign in with your new password.',
    };
  }

  async function loginUser({ email, password, deviceMetadata = {} }) {
    const normalizedEmail = email.trim().toLowerCase();

    const user = await UserModel.findOne({ email: normalizedEmail }).select('+passwordHash');
    if (!user) {
      await verifyDummyPassword(password);
      throw new AppError(401, 'Invalid email or password.', {
        code: 'INVALID_CREDENTIALS',
      });
    }

    const validatedPasswordHash = user.passwordHash;
    const validatedCredentialVersion = getCredentialVersion(user);

    const isMatch = await verifyPassword(password, validatedPasswordHash);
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

    if (testHooks && typeof testHooks.afterLoginPasswordVerified === 'function') {
      await testHooks.afterLoginPasswordVerified({ user });
    }

    const sessionId = crypto.randomUUID();
    const familyId = crypto.randomUUID();
    const rawRefreshToken = generateRawToken();
    const refreshTokenHash = hashToken(rawRefreshToken);

    let persistedUser = null;
    let cookieMaxAgeMs = idleSessionMs;

    const txSession = await UserModel.db.startSession();
    try {
      await txSession.withTransaction(async () => {
        const txNow = new Date();

        // Atomically verify credentials & write-lock User to prevent session creation
        // using credentials invalidated by a concurrent password reset or logout-all.
        const stillValidUser = await UserModel.findOneAndUpdate(
          {
            _id: user._id,
            passwordHash: validatedPasswordHash,
            credentialVersion: credentialVersionFilter(validatedCredentialVersion),
            accountStatus: 'active',
            isEmailVerified: true,
          },
          { $set: { updatedAt: txNow } },
          { returnDocument: 'after', session: txSession }
        );

        if (!stillValidUser) {
          throw new AppError(401, 'Invalid email or password.', {
            code: 'INVALID_CREDENTIALS',
          });
        }

        const expiresAt = new Date(txNow.getTime() + absoluteSessionMs);
        const idleExpiresAt = new Date(Math.min(txNow.getTime() + idleSessionMs, expiresAt.getTime()));
        cookieMaxAgeMs = Math.max(0, idleExpiresAt.getTime() - txNow.getTime());

        if (testHooks && typeof testHooks.beforeLoginSessionCreate === 'function') {
          await testHooks.beforeLoginSessionCreate({ user: stillValidUser, session: txSession });
        }

        await AuthSessionModel.create(
          [
            {
              user: stillValidUser._id,
              sessionId,
              familyId,
              credentialVersion: validatedCredentialVersion,
              currentRefreshTokenHash: refreshTokenHash,
              consumedRefreshTokenHashes: [],
              rotationCount: 0,
              lastActivityAt: txNow,
              expiresAt,
              idleExpiresAt,
              cleanupAt: expiresAt,
              deviceMetadata: {
                userAgent: deviceMetadata.userAgent || '',
                ipHash: deviceMetadata.ipHash || '',
              },
            },
          ],
          { session: txSession }
        );

        persistedUser = stillValidUser;
      });
    } finally {
      await txSession.endSession();
    }

    const accessToken = signAccessToken(persistedUser._id, authConfig, {
      credentialVersion: validatedCredentialVersion,
      sessionId,
    });

    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: authConfig.jwtAccessExpiresIn,
      user: sanitizeUser(persistedUser),
      // Delivered ONLY via HttpOnly cookie by the controller; never serialized in JSON body.
      refreshToken: rawRefreshToken,
      cookieMaxAgeMs,
    };
  }

  async function refreshSession({ rawRefreshToken, deviceMetadata = {} }) {
    if (typeof rawRefreshToken !== 'string' || !RAW_REFRESH_TOKEN_REGEX.test(rawRefreshToken.trim())) {
      throw new AppError(401, 'Invalid or missing refresh token.', {
        code: 'REFRESH_TOKEN_INVALID',
      });
    }

    const presentedHash = hashToken(rawRefreshToken);
    const now = new Date();

    const sessionDoc = await AuthSessionModel.findOne({
      $or: [
        { currentRefreshTokenHash: presentedHash },
        { consumedRefreshTokenHashes: presentedHash },
      ],
    }).select('+currentRefreshTokenHash +consumedRefreshTokenHashes');

    if (!sessionDoc) {
      throw new AppError(401, 'Invalid or expired refresh token.', {
        code: 'REFRESH_TOKEN_INVALID',
      });
    }

    // Strict token reuse detection: commit entire family revocation BEFORE throwing 401.
    const isReusedToken =
      Array.isArray(sessionDoc.consumedRefreshTokenHashes) &&
      sessionDoc.consumedRefreshTokenHashes.includes(presentedHash);

    if (isReusedToken) {
      await commitFamilyRevocation(sessionDoc.familyId, 'token_reuse');
      throw new AppError(401, 'Refresh token reuse detected. Session has been revoked.', {
        code: 'TOKEN_REUSE_DETECTED',
      });
    }

    if (sessionDoc.revokedAt !== null) {
      throw new AppError(401, 'Session has been revoked. Please sign in again.', {
        code: 'SESSION_REVOKED',
      });
    }

    if (sessionDoc.expiresAt <= now || sessionDoc.idleExpiresAt <= now) {
      throw new AppError(401, 'Session has expired. Please sign in again.', {
        code: 'SESSION_EXPIRED',
      });
    }

    const user = await UserModel.findById(sessionDoc.user);
    if (!user) {
      await commitFamilyRevocation(sessionDoc.familyId, 'account_inactive');
      throw new AppError(401, 'Invalid session.', {
        code: 'SESSION_REVOKED',
      });
    }

    if (user.accountStatus !== 'active') {
      await commitFamilyRevocation(sessionDoc.familyId, 'account_inactive');
      throw new AppError(403, 'Your account is not active. Please contact support.', {
        code: 'ACCOUNT_INACTIVE',
      });
    }

    if (!user.isEmailVerified) {
      await commitFamilyRevocation(sessionDoc.familyId, 'account_inactive');
      throw new AppError(403, 'Email verification is required.', {
        code: 'EMAIL_NOT_VERIFIED',
      });
    }

    const currentCv = getCredentialVersion(user);
    if (sessionDoc.credentialVersion !== currentCv) {
      await commitFamilyRevocation(sessionDoc.familyId, 'password_reset');
      throw new AppError(401, 'Session credentials are no longer valid. Please sign in again.', {
        code: 'TOKEN_REVOKED',
      });
    }

    const newRawRefreshToken = generateRawToken();
    const newRefreshTokenHash = hashToken(newRawRefreshToken);
    let rotated = null;
    let latestUser = null;
    let cookieMaxAgeMs = 0;

    const txSession = await UserModel.db.startSession();
    try {
      await txSession.withTransaction(async () => {
        rotated = null;
        const txNow = new Date();

        // Serialize against concurrent logout-all and password reset by write-locking User.
        const lockedUser = await UserModel.findOneAndUpdate(
          {
            _id: user._id,
            accountStatus: 'active',
            isEmailVerified: true,
            credentialVersion: credentialVersionFilter(currentCv),
          },
          { $set: { updatedAt: txNow } },
          { returnDocument: 'after', session: txSession }
        );

        if (!lockedUser) {
          throw new AppError(401, 'Session is no longer valid. Please sign in again.', {
            code: 'SESSION_REVOKED',
          });
        }

        if (testHooks && typeof testHooks.beforeRefreshCommit === 'function') {
          await testHooks.beforeRefreshCommit({ sessionDoc, user: lockedUser, session: txSession });
        }

        // Strictly preserve original absolute expiresAt; extend idleExpiresAt capped at expiresAt.
        const nextIdleExpiresAt = new Date(
          Math.min(txNow.getTime() + idleSessionMs, sessionDoc.expiresAt.getTime())
        );
        cookieMaxAgeMs = Math.max(0, nextIdleExpiresAt.getTime() - txNow.getTime());

        const updateFields = {
          currentRefreshTokenHash: newRefreshTokenHash,
          lastActivityAt: txNow,
          idleExpiresAt: nextIdleExpiresAt,
        };
        if (deviceMetadata.userAgent || deviceMetadata.ipHash) {
          updateFields.deviceMetadata = {
            userAgent: deviceMetadata.userAgent || (sessionDoc.deviceMetadata && sessionDoc.deviceMetadata.userAgent) || '',
            ipHash: deviceMetadata.ipHash || (sessionDoc.deviceMetadata && sessionDoc.deviceMetadata.ipHash) || '',
          };
        }

        rotated = await AuthSessionModel.findOneAndUpdate(
          {
            _id: sessionDoc._id,
            currentRefreshTokenHash: presentedHash,
            revokedAt: null,
            credentialVersion: currentCv,
            expiresAt: { $gt: txNow },
            idleExpiresAt: { $gt: txNow },
          },
          {
            $set: updateFields,
            $push: { consumedRefreshTokenHashes: presentedHash },
            $inc: { rotationCount: 1 },
          },
          { returnDocument: 'after', session: txSession }
        );

        latestUser = lockedUser;
      });
    } finally {
      await txSession.endSession();
    }

    // If atomic match failed (concurrent refresh or concurrent logout/reset), inspect committed state.
    if (!rotated) {
      const refreshedDoc = await AuthSessionModel.findById(sessionDoc._id).select(
        '+currentRefreshTokenHash +consumedRefreshTokenHashes'
      );

      if (
        refreshedDoc &&
        Array.isArray(refreshedDoc.consumedRefreshTokenHashes) &&
        refreshedDoc.consumedRefreshTokenHashes.includes(presentedHash)
      ) {
        // Concurrent double-rotation of the same token -> revoke entire family and commit before 401.
        await commitFamilyRevocation(sessionDoc.familyId, 'token_reuse');
        throw new AppError(401, 'Refresh token reuse detected. Session has been revoked.', {
          code: 'TOKEN_REUSE_DETECTED',
        });
      }

      throw new AppError(401, 'Session has been revoked or expired. Please sign in again.', {
        code: 'SESSION_REVOKED',
      });
    }

    const accessToken = signAccessToken(latestUser._id, authConfig, {
      credentialVersion: currentCv,
      sessionId: rotated.sessionId,
    });

    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: authConfig.jwtAccessExpiresIn,
      user: sanitizeUser(latestUser),
      refreshToken: newRawRefreshToken,
      cookieMaxAgeMs,
    };
  }

  async function logoutCurrentSession({ authorizationHeader, rawRefreshToken }) {
    let bearerPayload = null;

    if (typeof authorizationHeader === 'string' && authorizationHeader.trim().length > 0) {
      const parts = authorizationHeader.trim().split(/\s+/);
      if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1]) {
        throw new AppError(401, 'Invalid authorization header format.', {
          code: 'TOKEN_INVALID',
        });
      }

      try {
        bearerPayload = verifyAccessToken(parts[1], authConfig, { ignoreExpiration: false });
      } catch (err) {
        if (err && err.code === 'TOKEN_EXPIRED') {
          // Allow logout when access token is expired ONLY if a valid matching refresh cookie is also present.
          if (!rawRefreshToken) {
            throw err;
          }
          bearerPayload = verifyAccessToken(parts[1], authConfig, { ignoreExpiration: true });
          bearerPayload._wasExpired = true;
        } else {
          throw err;
        }
      }
    }

    let cookieSession = null;
    if (typeof rawRefreshToken === 'string' && rawRefreshToken.trim().length > 0) {
      if (!RAW_REFRESH_TOKEN_REGEX.test(rawRefreshToken.trim())) {
        if (!bearerPayload || bearerPayload._wasExpired) {
          throw new AppError(401, 'Invalid refresh token.', {
            code: 'REFRESH_TOKEN_INVALID',
          });
        }
      } else {
        const presentedHash = hashToken(rawRefreshToken);
        cookieSession = await AuthSessionModel.findOne({
          $or: [
            { currentRefreshTokenHash: presentedHash },
            { consumedRefreshTokenHashes: presentedHash },
          ],
        });
      }
    }

    // If access token was expired and cookie did not resolve to a session, reject proof of ownership.
    if (bearerPayload && bearerPayload._wasExpired && !cookieSession) {
      throw new AppError(401, 'Valid refresh session is required when access token is expired.', {
        code: 'SESSION_OWNERSHIP_REQUIRED',
      });
    }

    // Prevent mixing credentials belonging to different sessions or accounts.
    if (bearerPayload && cookieSession) {
      if (
        String(cookieSession.user) !== String(bearerPayload.sub) ||
        cookieSession.sessionId !== bearerPayload.sid
      ) {
        throw new AppError(403, 'Session ownership mismatch.', {
          code: 'SESSION_OWNERSHIP_MISMATCH',
        });
      }
    }

    let targetSession = cookieSession;
    if (!targetSession && bearerPayload && !bearerPayload._wasExpired) {
      targetSession = await AuthSessionModel.findOne({
        sessionId: bearerPayload.sid,
        user: bearerPayload.sub,
      });
    }

    // Idempotent logout when already logged out / cookie absent / session already revoked.
    if (!targetSession) {
      return {
        message: 'Logged out successfully.',
        revoked: false,
      };
    }

    const txSession = await UserModel.db.startSession();
    try {
      await txSession.withTransaction(async () => {
        const txNow = new Date();
        await AuthSessionModel.updateMany(
          {
            familyId: targetSession.familyId,
            user: targetSession.user,
            revokedAt: null,
          },
          {
            $set: {
              revokedAt: txNow,
              revocationReason: 'logout',
            },
            $unset: { currentRefreshTokenHash: '' },
          },
          { session: txSession }
        );
      });
    } finally {
      await txSession.endSession();
    }

    return {
      message: 'Logged out successfully.',
      revoked: true,
    };
  }

  async function logoutAllDevices({ userId }) {
    const txSession = await UserModel.db.startSession();
    try {
      await txSession.withTransaction(async () => {
        const txNow = new Date();

        // Atomically increment credentialVersion ONLY for the authenticated user to globally
        // invalidate all active access JWTs and block stale concurrent login/refresh races.
        const updatedUser = await UserModel.findOneAndUpdate(
          {
            _id: userId,
            accountStatus: 'active',
            isEmailVerified: true,
          },
          {
            $inc: { credentialVersion: 1 },
            $set: { updatedAt: txNow },
          },
          { returnDocument: 'after', session: txSession }
        );

        if (!updatedUser) {
          throw new AppError(401, 'Unable to revoke sessions for this account.', {
            code: 'ACCOUNT_INACTIVE',
          });
        }

        await AuthSessionModel.updateMany(
          {
            user: userId,
            revokedAt: null,
          },
          {
            $set: {
              revokedAt: txNow,
              revocationReason: 'logout_all',
            },
            $unset: { currentRefreshTokenHash: '' },
          },
          { session: txSession }
        );
      });
    } finally {
      await txSession.endSession();
    }

    return {
      message: 'Logged out from all devices successfully.',
    };
  }

  return {
    registerUser,
    verifyEmail,
    resendVerification,
    requestPasswordReset,
    resetPassword,
    loginUser,
    refreshSession,
    logoutCurrentSession,
    logoutAllDevices,
  };
}

module.exports = {
  createAuthService,
  GENERIC_REGISTRATION_MESSAGE,
  GENERIC_RESEND_MESSAGE,
  GENERIC_FORGOT_PASSWORD_MESSAGE,
};
