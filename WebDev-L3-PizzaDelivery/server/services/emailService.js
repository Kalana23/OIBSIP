const nodemailer = require('nodemailer');
const AppError = require('../utils/appError');
const { buildVerificationEmail } = require('../templates/verifyEmail.template');
const { buildSmtpTestEmail } = require('../templates/smtpTestEmail.template');
const { buildPasswordResetEmail } = require('../templates/resetPassword.template');
const { buildPasswordChangedEmail } = require('../templates/passwordChanged.template');
const { redactSensitiveText } = require('../utils/sanitize');

function sanitizeMailError(error, secrets = []) {
  let msg = error && error.message ? String(error.message) : 'Email delivery error';
  msg = redactSensitiveText(msg).replace(/#token=[^\s"'`]+/gi, '#token=[REDACTED]');

  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.trim().length >= 4) {
      msg = msg.split(secret).join('[REDACTED_SECRET]');
    }
  }
  return msg;
}

function buildSmtpTransportOptions(emailConfig) {
  return {
    host: emailConfig.smtp.host,
    port: emailConfig.smtp.port,
    secure: emailConfig.smtp.secure,
    // When using STARTTLS (secure: false, e.g. port 587), require TLS upgrade and never downgrade.
    requireTLS: !emailConfig.smtp.secure,
    auth: {
      user: emailConfig.smtp.user,
      pass: emailConfig.smtp.pass,
    },
    connectionTimeout: emailConfig.smtp.connectionTimeoutMs,
    greetingTimeout: emailConfig.smtp.greetingTimeoutMs,
    socketTimeout: emailConfig.smtp.socketTimeoutMs,
    // Strictly enforce TLS certificate verification; never set rejectUnauthorized: false.
    tls: {
      rejectUnauthorized: true,
      minVersion: emailConfig.smtp.tls.minVersion || 'TLSv1.2',
    },
  };
}

function createEmailService({ emailConfig, transport = null }) {
  let cachedTransporter = null;

  function getSecretList() {
    return emailConfig && emailConfig.smtp && emailConfig.smtp.pass ? [emailConfig.smtp.pass] : [];
  }

  function getTransporter() {
    // Dependency-injected transport (used exclusively in isolated automated tests).
    if (transport) {
      return transport;
    }

    // Never fake successful SMTP delivery in production when email is disabled or misconfigured.
    if (!emailConfig || !emailConfig.enabled) {
      throw new AppError(503, 'Email delivery is currently disabled.', {
        code: 'EMAIL_DISABLED',
      });
    }

    if (!emailConfig.valid) {
      throw new AppError(503, 'Email delivery configuration is invalid.', {
        code: 'EMAIL_MISCONFIGURED',
      });
    }

    if (!cachedTransporter) {
      cachedTransporter = nodemailer.createTransport(buildSmtpTransportOptions(emailConfig));
    }

    return cachedTransporter;
  }

  function buildVerificationLink(rawToken) {
    // Carry token in URL fragment (#token=...) so proxies and servers never log it in access logs.
    return `${emailConfig.frontendUrl}/verify-email#token=${encodeURIComponent(rawToken)}`;
  }

  function buildPasswordResetLink(rawToken) {
    // Carry token in URL fragment (#token=...) using trusted configured FRONTEND_URL only.
    return `${emailConfig.frontendUrl}/reset-password#token=${encodeURIComponent(rawToken)}`;
  }

  async function verifyTransport() {
    const transporter = getTransporter();
    const start = Date.now();
    try {
      await transporter.verify();
      return {
        verified: true,
        latencyMs: Date.now() - start,
      };
    } catch (error) {
      const safeMsg = sanitizeMailError(error, getSecretList());
      throw new AppError(502, `SMTP verification failed: ${safeMsg}`, {
        code: 'SMTP_VERIFY_FAILED',
      });
    }
  }

  async function sendVerificationEmail({ to, fullName, rawToken }) {
    const transporter = getTransporter();
    const verificationUrl = buildVerificationLink(rawToken);
    const { subject, html, text } = buildVerificationEmail({
      fullName,
      verificationUrl,
      expiresMinutes: emailConfig.verificationExpiresMinutes,
    });

    try {
      const info = await transporter.sendMail({
        from: emailConfig.from,
        to,
        subject,
        html,
        text,
      });
      return {
        sent: true,
        messageId: info && info.messageId ? String(info.messageId) : null,
      };
    } catch (error) {
      const safeMsg = sanitizeMailError(error, getSecretList());
      console.error(`[EMAIL] Verification email delivery failed: ${safeMsg}`);
      throw new AppError(502, 'Unable to deliver verification email at this time.', {
        code: 'EMAIL_DELIVERY_FAILED',
      });
    }
  }

  async function sendPasswordResetEmail({ to, fullName, rawToken }) {
    const transporter = getTransporter();
    const resetUrl = buildPasswordResetLink(rawToken);
    const { subject, html, text } = buildPasswordResetEmail({
      fullName,
      resetUrl,
      expiresMinutes: emailConfig.passwordResetExpiresMinutes,
    });

    try {
      const info = await transporter.sendMail({
        from: emailConfig.from,
        to,
        subject,
        html,
        text,
      });
      return {
        sent: true,
        messageId: info && info.messageId ? String(info.messageId) : null,
      };
    } catch (error) {
      const safeMsg = sanitizeMailError(error, getSecretList());
      console.error(`[EMAIL] Password reset email delivery failed: ${safeMsg}`);
      throw new AppError(502, 'Unable to deliver password reset email at this time.', {
        code: 'EMAIL_DELIVERY_FAILED',
      });
    }
  }

  async function sendPasswordChangedEmail({ to, fullName, changedAtIso }) {
    const transporter = getTransporter();
    const { subject, html, text } = buildPasswordChangedEmail({
      fullName,
      changedAtIso,
    });

    try {
      const info = await transporter.sendMail({
        from: emailConfig.from,
        to,
        subject,
        html,
        text,
      });
      return {
        sent: true,
        messageId: info && info.messageId ? String(info.messageId) : null,
      };
    } catch (error) {
      const safeMsg = sanitizeMailError(error, getSecretList());
      console.error(`[EMAIL] Password changed notification failed: ${safeMsg}`);
      throw new AppError(502, 'Unable to deliver security notification at this time.', {
        code: 'EMAIL_DELIVERY_FAILED',
      });
    }
  }

  async function sendSmtpTestEmail({ to }) {
    const transporter = getTransporter();
    const sentAtIso = new Date().toISOString();
    const { subject, html, text } = buildSmtpTestEmail({
      smtpHost: emailConfig.smtp.host,
      smtpPort: emailConfig.smtp.port,
      secure: emailConfig.smtp.secure,
      sentAtIso,
    });

    try {
      const info = await transporter.sendMail({
        from: emailConfig.from,
        to,
        subject,
        html,
        text,
      });
      return {
        sent: true,
        messageId: info && info.messageId ? String(info.messageId) : null,
        accepted: Array.isArray(info && info.accepted) ? info.accepted : [],
        rejected: Array.isArray(info && info.rejected) ? info.rejected : [],
        sentAtIso,
      };
    } catch (error) {
      const safeMsg = sanitizeMailError(error, getSecretList());
      throw new AppError(502, `SMTP test email delivery failed: ${safeMsg}`, {
        code: 'EMAIL_DELIVERY_FAILED',
      });
    }
  }

  return {
    sendVerificationEmail,
    sendPasswordResetEmail,
    sendPasswordChangedEmail,
    sendSmtpTestEmail,
    verifyTransport,
    buildVerificationLink,
    buildPasswordResetLink,
  };
}

module.exports = {
  createEmailService,
  buildSmtpTransportOptions,
  sanitizeMailError,
};
