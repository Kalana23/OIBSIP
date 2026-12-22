const nodemailer = require('nodemailer');
const AppError = require('../utils/appError');
const { buildVerificationEmail } = require('../templates/verifyEmail.template');
const { redactSensitiveText } = require('../utils/sanitize');

function sanitizeMailError(error) {
  const raw = error && error.message ? String(error.message) : 'Email delivery error';
  return redactSensitiveText(raw).replace(/#token=[^\s"'`]+/gi, '#token=[REDACTED]');
}

function createEmailService({ emailConfig, transport = null }) {
  let cachedTransporter = null;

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
      cachedTransporter = nodemailer.createTransport({
        host: emailConfig.smtp.host,
        port: emailConfig.smtp.port,
        secure: emailConfig.smtp.secure,
        auth: {
          user: emailConfig.smtp.user,
          pass: emailConfig.smtp.pass,
        },
        connectionTimeout: emailConfig.smtp.connectionTimeoutMs,
        greetingTimeout: emailConfig.smtp.greetingTimeoutMs,
        socketTimeout: emailConfig.smtp.socketTimeoutMs,
        // Strictly validate TLS certificates; never disable certificate verification.
        tls: {
          rejectUnauthorized: true,
          minVersion: 'TLSv1.2',
        },
      });
    }

    return cachedTransporter;
  }

  function buildVerificationLink(rawToken) {
    // Carry token in URL fragment (#token=...) so proxies and servers never log it in access logs.
    return `${emailConfig.frontendUrl}/verify-email#token=${encodeURIComponent(rawToken)}`;
  }

  async function sendVerificationEmail({ to, fullName, rawToken }) {
    const transporter = getTransporter();
    const verificationUrl = buildVerificationLink(rawToken);
    const { subject, html, text } = buildVerificationEmail({
      fullName,
      verificationUrl,
      expiresMinutes: emailConfig.verificationExpiresMinutes,
    });

    const mailOptions = {
      from: emailConfig.from,
      to,
      subject,
      html,
      text,
    };

    try {
      const info = await transporter.sendMail(mailOptions);
      return {
        sent: true,
        messageId: info && info.messageId ? String(info.messageId) : null,
      };
    } catch (error) {
      const safeMsg = sanitizeMailError(error);
      console.error(`[EMAIL] Verification email delivery failed: ${safeMsg}`);
      throw new AppError(502, 'Unable to deliver verification email at this time.', {
        code: 'EMAIL_DELIVERY_FAILED',
      });
    }
  }

  return {
    sendVerificationEmail,
    buildVerificationLink,
  };
}

module.exports = {
  createEmailService,
  sanitizeMailError,
};
