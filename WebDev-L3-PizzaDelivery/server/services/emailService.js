const nodemailer = require('nodemailer');
const AppError = require('../utils/appError');
const { normalizeRecipientAddress } = require('../config/email');
const { buildVerificationEmail } = require('../templates/verifyEmail.template');
const { buildSmtpTestEmail } = require('../templates/smtpTestEmail.template');
const { buildPasswordResetEmail } = require('../templates/resetPassword.template');
const { buildPasswordChangedEmail } = require('../templates/passwordChanged.template');
const { buildOrderConfirmedEmail } = require('../templates/orderConfirmed.template');
const { buildOrderStatusEmail } = require('../templates/orderStatus.template');
const { buildOrderCancelledEmail } = require('../templates/orderCancelled.template');
const { buildOrderRefundedEmail } = require('../templates/orderRefunded.template');
const { buildLowStockAlertEmail } = require('../templates/lowStockAlert.template');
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

function isAmbiguousTransportError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '').toLowerCase();
  return (
    code === 'ETIMEDOUT' ||
    code === 'ESOCKET' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('socket closed') ||
    msg.includes('connection reset')
  );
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

  function assertCommerceEmailsAllowed() {
    if (!emailConfig || !emailConfig.enabled) {
      throw new AppError(503, 'Global email delivery is disabled.', {
        code: 'EMAIL_DISABLED',
      });
    }
    if (!emailConfig.valid) {
      throw new AppError(503, 'Email delivery configuration is invalid.', {
        code: 'EMAIL_MISCONFIGURED',
      });
    }
    if (!emailConfig.commerceEmailsEnabled) {
      throw new AppError(503, 'Commerce transactional emails are disabled.', {
        code: 'COMMERCE_EMAILS_DISABLED',
      });
    }
  }

  function assertLowStockAlertsAllowed() {
    if (!emailConfig || !emailConfig.enabled) {
      throw new AppError(503, 'Global email delivery is disabled.', {
        code: 'EMAIL_DISABLED',
      });
    }
    if (!emailConfig.valid) {
      throw new AppError(503, 'Email delivery configuration is invalid.', {
        code: 'EMAIL_MISCONFIGURED',
      });
    }
    if (!emailConfig.lowStockAlertsEnabled) {
      throw new AppError(503, 'Low-stock administrator alerts are disabled.', {
        code: 'LOW_STOCK_ALERTS_DISABLED',
      });
    }
    if (!emailConfig.adminAlertEmail || emailConfig.lowStockAlertValidationError) {
      throw new AppError(
        503,
        emailConfig.lowStockAlertValidationError ||
          'Valid ADMIN_ALERT_EMAIL is required for low-stock alerts.',
        { code: 'LOW_STOCK_ALERT_MISCONFIGURED' }
      );
    }
  }

  async function deliverCommerceMail({ to, subject, html, text, logLabel }) {
    const safeTo = normalizeRecipientAddress(to);
    if (!safeTo) {
      throw new AppError(400, 'Invalid email recipient address.', {
        code: 'INVALID_EMAIL_RECIPIENT',
      });
    }

    const transporter = getTransporter();
    try {
      const info = await transporter.sendMail({
        from: emailConfig.from,
        to: safeTo,
        subject,
        html,
        text,
      });
      return {
        status: 'transport_accepted',
        sent: true,
        messageId: info && info.messageId ? String(info.messageId) : null,
      };
    } catch (error) {
      const safeMsg = sanitizeMailError(error, getSecretList());
      const ambiguous = isAmbiguousTransportError(error);
      const outcomeCode = ambiguous ? 'EMAIL_DELIVERY_UNCERTAIN' : 'EMAIL_DELIVERY_FAILED';
      console.error(
        `[EMAIL] ${logLabel} ${ambiguous ? 'delivery outcome uncertain' : 'delivery failed'}: ${safeMsg}`
      );
      throw new AppError(502, `Unable to confirm ${logLabel} delivery at this time.`, {
        code: outcomeCode,
        details: { ambiguousOutcome: ambiguous },
      });
    }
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

  // -------------------------------------------------------------------------
  // Existing Phase 03 Authentication & SMTP Test Methods (Preserved Identically)
  // -------------------------------------------------------------------------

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

  // -------------------------------------------------------------------------
  // Phase 05 Step 28 Opt-In Commerce & Low-Stock Email Methods
  // -------------------------------------------------------------------------

  async function sendOrderConfirmedEmail({ to, customerName, order, confirmedAt = null }) {
    assertCommerceEmailsAllowed();
    const { subject, html, text } = buildOrderConfirmedEmail({
      customerName,
      order,
      confirmedAt,
      frontendUrl: emailConfig.frontendUrl,
    });
    return deliverCommerceMail({
      to,
      subject,
      html,
      text,
      logLabel: 'order confirmation email',
    });
  }

  async function sendOrderStatusEmail({
    to,
    customerName,
    order,
    fulfillmentStatus,
    changedAt = null,
  }) {
    assertCommerceEmailsAllowed();
    const { subject, html, text } = buildOrderStatusEmail({
      customerName,
      order,
      fulfillmentStatus,
      changedAt,
      frontendUrl: emailConfig.frontendUrl,
    });
    return deliverCommerceMail({
      to,
      subject,
      html,
      text,
      logLabel: `order status (${fulfillmentStatus}) email`,
    });
  }

  async function sendOrderCancelledEmail({
    to,
    customerName,
    order,
    cancellationCode = '',
    cancelledAt = null,
  }) {
    assertCommerceEmailsAllowed();
    const { subject, html, text } = buildOrderCancelledEmail({
      customerName,
      order,
      cancellationCode,
      cancelledAt,
      frontendUrl: emailConfig.frontendUrl,
    });
    return deliverCommerceMail({
      to,
      subject,
      html,
      text,
      logLabel: 'order cancellation email',
    });
  }

  async function sendOrderRefundedEmail({
    to,
    customerName,
    order,
    payment,
    refundedAt = null,
  }) {
    assertCommerceEmailsAllowed();
    const { subject, html, text } = buildOrderRefundedEmail({
      customerName,
      order,
      payment,
      refundedAt,
      frontendUrl: emailConfig.frontendUrl,
    });
    return deliverCommerceMail({
      to,
      subject,
      html,
      text,
      logLabel: 'processed refund email',
    });
  }

  /**
   * Sends low-stock / out-of-stock administrator alert exclusively to the validated
   * server-configured ADMIN_ALERT_EMAIL (never accepts caller-supplied recipients).
   */
  async function sendLowStockAlertEmail({ ingredient, triggeredAt = null }) {
    assertLowStockAlertsAllowed();
    const { subject, html, text } = buildLowStockAlertEmail({
      ingredient,
      triggeredAt,
      frontendUrl: emailConfig.frontendUrl,
    });
    return deliverCommerceMail({
      to: emailConfig.adminAlertEmail,
      subject,
      html,
      text,
      logLabel: 'low-stock admin alert',
    });
  }

  return {
    sendVerificationEmail,
    sendPasswordResetEmail,
    sendPasswordChangedEmail,
    sendSmtpTestEmail,
    sendOrderConfirmedEmail,
    sendOrderStatusEmail,
    sendOrderCancelledEmail,
    sendOrderRefundedEmail,
    sendLowStockAlertEmail,
    verifyTransport,
    buildVerificationLink,
    buildPasswordResetLink,
  };
}

module.exports = {
  createEmailService,
  buildSmtpTransportOptions,
  sanitizeMailError,
  isAmbiguousTransportError,
};
