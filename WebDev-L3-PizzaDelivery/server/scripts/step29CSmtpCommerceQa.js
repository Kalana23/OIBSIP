/**
 * PIZZA RUSH — Phase 05, Step 29C Controlled Isolated Commerce SMTP QA Harness
 *
 * Safeguards:
 * - Default mode is strictly --dry-run using an in-process fake SMTP transport
 *   (0 external network calls, 0 external SMTP auth attempts, 0 real emails sent).
 * - Uses ONLY a disposable local loopback MongoDB replica set (127.0.0.1, temp dir,
 *   auto-cleaned on exit) — NEVER connects to MongoDB Atlas or modifies server/.env.
 * - Uses ONLY an in-process synthetic mock payment gateway — ZERO external Razorpay calls.
 * - Real Gmail SMTP delivery requires ALL THREE explicit flags:
 *     --send-real --approved-recipient <email> --confirm-recipient-approval
 * - Enforces single-recipient allowlist, hard 4-email cap (SMTP-01..SMTP-04),
 *   strict smtp.gmail.com:465 TLS (rejectUnauthorized=true, minVersion=TLSv1.2),
 *   QA-labeled subjects, zero automatic retries on ambiguous SMTP failures, and
 *   strict distinction between SMTP provider acceptance and developer-confirmed inbox arrival.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const nodemailer = require('nodemailer');

mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const UserBase = require('../models/User');
const AuthTokenBase = require('../models/AuthToken');
const AuthSessionBase = require('../models/AuthSession');
const PizzaBase = require('../models/Pizza');
const IngredientBase = require('../models/Ingredient');
const StockMovementBase = require('../models/StockMovement');
const OrderBase = require('../models/Order');
const PaymentBase = require('../models/Payment');
const ReservationBase = require('../models/Reservation');

const { loadEmailConfig, normalizeRecipientAddress, extractEmailAddress } = require('../config/email');
const { loadCommerceConfig } = require('../config/commerce');
const { loadPaymentConfig } = require('../config/payment');
const {
  createEmailService,
  buildSmtpTransportOptions,
  isAmbiguousTransportError,
  sanitizeMailError,
} = require('../services/emailService');
const { createBoundedEmailDispatcher } = require('../utils/emailDispatcher');
const { createCommerceNotificationService } = require('../services/commerceNotificationService');
const { createReservationService } = require('../services/reservationService');
const { createOrderService } = require('../services/orderService');
const { createPaymentService } = require('../services/paymentService');
const { createInventoryService } = require('../services/inventoryService');
const { hashPassword } = require('../utils/password');
const { startIsolatedReplicaSet } = require('../tests/helpers/isolatedReplicaSet');

const DEFAULT_ENV_PATH = path.resolve(__dirname, '../.env');
const EXPECTED_FRONTEND_URL = 'http://localhost:5173';
const MAX_ALLOWED_QA_EMAILS = 4;

const QA_EMAIL_MATRIX = Object.freeze([
  { id: 'SMTP-01', type: 'order_confirmed', label: 'Order & Payment Confirmation' },
  { id: 'SMTP-02', type: 'order_status_in_kitchen', label: 'Order Fulfillment Update (In Kitchen)' },
  { id: 'SMTP-03', type: 'order_refunded', label: 'Processed Full Refund' },
  { id: 'SMTP-04', type: 'low_stock_alert', label: 'Low-Stock Admin Alert' },
]);

function parseCliArgs(argv = process.argv.slice(2)) {
  const args = argv.filter((a) => a !== '--');
  let dryRun = false;
  let sendReal = false;
  let confirmRecipientApproval = false;
  let approvedRecipient = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--send-real') {
      sendReal = true;
    } else if (arg === '--confirm-recipient-approval') {
      confirmRecipientApproval = true;
    } else if (arg === '--approved-recipient' && i + 1 < args.length) {
      approvedRecipient = String(args[i + 1]).trim();
      i += 1;
    } else {
      throw new Error(`Unsupported CLI argument for step29CSmtpCommerceQa: ${arg}`);
    }
  }

  if (dryRun && sendReal) {
    throw new Error('Contradictory arguments: cannot combine --dry-run and --send-real.');
  }

  if (sendReal) {
    if (!approvedRecipient) {
      throw new Error(
        'Safety lock: --send-real requires --approved-recipient <email> explicitly confirmed by the developer.'
      );
    }
    if (!confirmRecipientApproval) {
      throw new Error(
        'Safety lock: --send-real requires --confirm-recipient-approval proving explicit developer recipient approval.'
      );
    }
    const normalized = normalizeRecipientAddress(approvedRecipient, {
      rejectPlaceholderDomains: true,
    });
    if (!normalized) {
      throw new Error(
        'Safety lock: --approved-recipient must be a valid single non-placeholder email address.'
      );
    }
    return {
      mode: 'send-real',
      approvedRecipient: normalized,
      confirmRecipientApproval: true,
    };
  }

  if (confirmRecipientApproval) {
    throw new Error(
      'Safety guard: --confirm-recipient-approval cannot be used without --send-real.'
    );
  }

  const normalizedDryRecipient = approvedRecipient
    ? normalizeRecipientAddress(approvedRecipient, { rejectPlaceholderDomains: false })
    : 'qa-dryrun@pizzarush.local';

  if (!normalizedDryRecipient) {
    throw new Error('Invalid recipient email format for dry-run.');
  }

  return {
    mode: 'dry-run',
    approvedRecipient: normalizedDryRecipient,
    confirmRecipientApproval: false,
  };
}

function loadPrivateGmailSmtpEnv(envPath = DEFAULT_ENV_PATH) {
  if (!fs.existsSync(envPath)) {
    throw new Error('server/.env not found. Failing closed without sending emails.');
  }
  const parsed = dotenv.parse(fs.readFileSync(envPath, 'utf8'));
  const smtpKeys = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'EMAIL_FROM'];
  const picked = {};
  for (const k of smtpKeys) {
    if (parsed[k] !== undefined && String(parsed[k]).trim() !== '') {
      picked[k] = String(parsed[k]).trim();
    }
  }
  return picked;
}

function buildIsolatedEmailConfig({ mode, approvedRecipient, smtpEnv = {} }) {
  const baseEnv = {
    EMAIL_ENABLED: 'true',
    COMMERCE_EMAILS_ENABLED: 'true',
    LOW_STOCK_ALERTS_ENABLED: 'true',
    EMAIL_TRANSPORT: 'smtp',
    FRONTEND_URL: EXPECTED_FRONTEND_URL,
    ADMIN_ALERT_EMAIL: approvedRecipient,
    LOW_STOCK_ALERT_COOLDOWN_HOURS: '6',
    SMTP_HOST: mode === 'send-real' ? smtpEnv.SMTP_HOST || '' : 'smtp.gmail.com',
    SMTP_PORT: mode === 'send-real' ? smtpEnv.SMTP_PORT || '' : '465',
    SMTP_SECURE: mode === 'send-real' ? smtpEnv.SMTP_SECURE || '' : 'true',
    SMTP_USER: mode === 'send-real' ? smtpEnv.SMTP_USER || '' : 'qa-sender@pizzarush.local',
    SMTP_PASS: mode === 'send-real' ? smtpEnv.SMTP_PASS || '' : 'synthetic-local-pass-only',
    EMAIL_FROM:
      mode === 'send-real'
        ? smtpEnv.EMAIL_FROM || ''
        : 'PIZZA RUSH QA <qa-sender@pizzarush.local>',
  };

  const config = loadEmailConfig(baseEnv);
  if (!config.valid || !config.commerceEmailsReady || !config.lowStockAlertsReady) {
    throw new Error(
      `Isolated SMTP QA emailConfig invalid: ${config.validationError || config.lowStockAlertValidationError || 'unknown error'}`
    );
  }

  if (mode === 'send-real') {
    if (config.smtp.host !== 'smtp.gmail.com') {
      throw new Error(
        `Real Gmail SMTP QA requires SMTP_HOST=smtp.gmail.com; got "${config.smtp.host}".`
      );
    }
    if (!config.smtp.secure || config.smtp.port !== 465) {
      throw new Error(
        `Real Gmail SMTP QA requires SMTP_SECURE=true on port 465; got secure=${config.smtp.secure}, port=${config.smtp.port}.`
      );
    }
    if (!config.smtp.tls || config.smtp.tls.rejectUnauthorized !== true) {
      throw new Error('Strict TLS certificate validation (rejectUnauthorized=true) is mandatory.');
    }
  }

  return config;
}

function createGuardedQaTransport({
  underlyingTransport,
  approvedRecipient,
  senderFrom = null,
  maxEmails = MAX_ALLOWED_QA_EMAILS,
  mode = 'dry-run',
}) {
  const normalizedAllowed = String(approvedRecipient || '').trim().toLowerCase();
  if (!normalizedAllowed) {
    throw new Error('Guarded QA transport requires a single approved recipient.');
  }
  if (!Number.isInteger(maxEmails) || maxEmails < 1 || maxEmails > MAX_ALLOWED_QA_EMAILS) {
    throw new Error(`maxEmails must be between 1 and ${MAX_ALLOWED_QA_EMAILS}.`);
  }

  const envelopeFrom = senderFrom ? extractEmailAddress(senderFrom) : null;

  let attemptCount = 0;
  let acceptedCountTotal = 0;
  let rejectedCountTotal = 0;
  let uncertainCountTotal = 0;
  let blockedCount = 0;
  let authAttempts = 0;
  let authVerified = false;
  let authLatencyMs = null;
  const records = [];

  return {
    async verify() {
      if (mode !== 'send-real') {
        return true;
      }
      authAttempts += 1;
      const start = Date.now();
      const ok = await underlyingTransport.verify();
      authLatencyMs = Date.now() - start;
      authVerified = Boolean(ok);
      return ok;
    },
    async sendMail(mailOptions) {
      if (!mailOptions || typeof mailOptions !== 'object') {
        blockedCount += 1;
        throw new Error('QA guardrail rejected empty mailOptions.');
      }

      // Strictly forbid CC, BCC, or additional envelope recipients.
      const hasCc = Array.isArray(mailOptions.cc)
        ? mailOptions.cc.length > 0
        : Boolean(mailOptions.cc && String(mailOptions.cc).trim());
      const hasBcc = Array.isArray(mailOptions.bcc)
        ? mailOptions.bcc.length > 0
        : Boolean(mailOptions.bcc && String(mailOptions.bcc).trim());
      if (hasCc || hasBcc) {
        blockedCount += 1;
        throw new Error('QA recipient guardrail forbids CC and BCC recipients.');
      }

      if (mailOptions.envelope && mailOptions.envelope.to) {
        const envToList = Array.isArray(mailOptions.envelope.to)
          ? mailOptions.envelope.to
          : [mailOptions.envelope.to];
        if (
          envToList.length !== 1 ||
          String(envToList[0] || '').trim().toLowerCase() !== normalizedAllowed
        ) {
          blockedCount += 1;
          throw new Error(
            'QA recipient guardrail blocked extra or unapproved SMTP envelope recipients.'
          );
        }
      }

      if (Array.isArray(mailOptions.to)) {
        blockedCount += 1;
        throw new Error('QA recipient guardrail requires a single string recipient.');
      }

      const rawTo = String(mailOptions.to || '').trim();
      if (rawTo.includes(',') || rawTo.includes(';')) {
        blockedCount += 1;
        throw new Error('QA recipient guardrail blocked multiple comma/semicolon recipients.');
      }

      const target = rawTo.toLowerCase();
      if (target !== normalizedAllowed) {
        blockedCount += 1;
        throw new Error(
          `QA recipient guardrail blocked unapproved address "${target}". Only "${normalizedAllowed}" is permitted.`
        );
      }

      // Enforce hard attempt cap BEFORE transport submission so failed/uncertain attempts count.
      if (attemptCount >= maxEmails) {
        blockedCount += 1;
        throw new Error(
          `QA attempt budget exhausted (${maxEmails} maximum submission attempts). Refusing additional sends.`
        );
      }

      const slotIndex = attemptCount;
      attemptCount += 1;

      const matrixEntry = QA_EMAIL_MATRIX[slotIndex] || {
        id: `SMTP-0${slotIndex + 1}`,
        type: 'unknown',
        label: 'QA Email',
      };
      const rawSubject = String(mailOptions.subject || '');
      const qaTaggedSubject = rawSubject.startsWith('[PIZZA RUSH QA')
        ? rawSubject
        : `[PIZZA RUSH QA — ${matrixEntry.id}] ${rawSubject}`;

      const html = String(mailOptions.html || '');
      const text = String(mailOptions.text || '');

      const trustedLinks = (html.match(/https?:\/\/[^\s"'<>]+/gi) || []).filter((u) =>
        u.startsWith(EXPECTED_FRONTEND_URL)
      );
      const untrustedLinks = (html.match(/https?:\/\/[^\s"'<>]+/gi) || []).filter(
        (u) => !u.startsWith(EXPECTED_FRONTEND_URL)
      );
      const containsCustomerPii =
        matrixEntry.id === 'SMTP-04'
          ? /QA Synthetic Customer|100 QA Sandbox Lane|\+91 9000000001/i.test(`${html}\n${text}`)
          : false;

      const resolvedEnvelopeFrom =
        envelopeFrom || (mailOptions.from ? extractEmailAddress(mailOptions.from) : null);
      const taggedOptions = {
        ...mailOptions,
        to: normalizedAllowed,
        cc: undefined,
        bcc: undefined,
        subject: qaTaggedSubject,
        ...(resolvedEnvelopeFrom
          ? {
              envelope: {
                from: resolvedEnvelopeFrom,
                to: [normalizedAllowed],
              },
            }
          : {}),
      };

      const timestamp = new Date().toISOString();
      try {
        const info = await underlyingTransport.sendMail(taggedOptions);
        const acceptedArr = Array.isArray(info && info.accepted) ? info.accepted : [];
        const rejectedArr = Array.isArray(info && info.rejected) ? info.rejected : [];
        const providerAccepted =
          mode === 'send-real' && acceptedArr.length > 0 && rejectedArr.length === 0;

        if (mode === 'send-real') {
          if (providerAccepted) {
            acceptedCountTotal += 1;
          } else {
            rejectedCountTotal += 1;
          }
        }

        const record = {
          id: matrixEntry.id,
          type: matrixEntry.type,
          label: matrixEntry.label,
          recipient: target,
          envelopeRecipients: [normalizedAllowed],
          subject: qaTaggedSubject,
          templateGenerated: Boolean(html.length > 100 && text.length > 40),
          hasHtml: html.length > 100,
          hasPlainText: text.length > 40,
          trustedLinksCount: trustedLinks.length,
          untrustedLinksCount: untrustedLinks.length,
          containsCustomerPii,
          mode,
          attemptStatus:
            mode === 'send-real'
              ? providerAccepted
                ? 'SMTP_ACCEPTED'
                : 'SMTP_REJECTED'
              : 'DRY_RUN_CAPTURED',
          smtpAuthenticated: mode === 'send-real' ? authVerified : false,
          smtpProviderAccepted: providerAccepted,
          fakeTransportCaptured: mode === 'dry-run',
          deliveryUncertain: false,
          messageId: info && info.messageId ? String(info.messageId) : null,
          acceptedCount: acceptedArr.length,
          rejectedCount: rejectedArr.length,
          errorClassification: null,
          developerInboxArrivalConfirmed:
            mode === 'send-real' ? 'INBOX_CONFIRMATION_PENDING' : 'NOT_APPLICABLE_DRY_RUN',
          timestamp,
        };
        records.push(record);
        return info;
      } catch (err) {
        const uncertain = isAmbiguousTransportError(err);
        if (uncertain) {
          uncertainCountTotal += 1;
        } else {
          rejectedCountTotal += 1;
        }
        records.push({
          id: matrixEntry.id,
          type: matrixEntry.type,
          label: matrixEntry.label,
          recipient: target,
          envelopeRecipients: [normalizedAllowed],
          subject: qaTaggedSubject,
          templateGenerated: Boolean(html.length > 100 && text.length > 40),
          hasHtml: html.length > 100,
          hasPlainText: text.length > 40,
          trustedLinksCount: trustedLinks.length,
          untrustedLinksCount: untrustedLinks.length,
          containsCustomerPii,
          mode,
          attemptStatus: uncertain ? 'DELIVERY_UNCERTAIN' : 'SMTP_REJECTED',
          smtpAuthenticated: mode === 'send-real' ? authVerified : false,
          smtpProviderAccepted: false,
          fakeTransportCaptured: false,
          deliveryUncertain: uncertain,
          messageId: null,
          acceptedCount: 0,
          rejectedCount: uncertain ? 0 : 1,
          errorClassification: sanitizeMailError(err),
          developerInboxArrivalConfirmed: 'NOT_CONFIRMED',
          timestamp,
        });
        throw err;
      }
    },
    getSummary() {
      return {
        mode,
        approvedRecipient: normalizedAllowed,
        maxEmails,
        attemptCount,
        sentCount: attemptCount,
        smtpAcceptedCount: acceptedCountTotal,
        smtpRejectedCount: rejectedCountTotal,
        smtpDeliveryUncertainCount: uncertainCountTotal,
        blockedCount,
        externalAuthAttempts: authAttempts,
        externalAuthVerified: authVerified,
        externalAuthLatencyMs: authLatencyMs,
        externalEmailsSent: mode === 'send-real' ? acceptedCountTotal : 0,
        records: records.slice(),
      };
    },
  };
}

function createSyntheticMockPaymentGateway() {
  let orderSeq = 0;
  let refundSeq = 0;
  const ordersById = new Map();
  const paymentsById = new Map();

  return {
    name: 'razorpay',
    getPublicCheckoutKey() {
      return 'rzp_test_SyntheticQaOnly99';
    },
    async createGatewayOrder({ amount, currency, receipt }) {
      orderSeq += 1;
      const gatewayOrderId = `order_qa_mock_${orderSeq}_${crypto.randomBytes(3).toString('hex')}`;
      const rec = {
        gateway: 'razorpay',
        gatewayOrderId,
        amount,
        amountPaid: 0,
        amountDue: amount,
        currency,
        receipt,
        status: 'created',
        attempts: 0,
      };
      ordersById.set(gatewayOrderId, rec);
      return rec;
    },
    registerCapturedPayment({ gatewayOrderId, gatewayPaymentId, amount, currency = 'INR' }) {
      const ord = ordersById.get(gatewayOrderId);
      if (ord) {
        ord.status = 'paid';
        ord.amountPaid = amount;
        ord.amountDue = 0;
        ord.attempts = 1;
      }
      const pay = {
        gateway: 'razorpay',
        gatewayPaymentId,
        gatewayOrderId,
        amount,
        currency,
        status: 'captured',
        captured: true,
        amountRefunded: 0,
        refundStatus: null,
        errorCode: '',
        errorDescription: '',
      };
      paymentsById.set(gatewayPaymentId, pay);
      return pay;
    },
    verifyCheckoutSignature({ gatewayOrderId, gatewayPaymentId, signature }) {
      return Boolean(gatewayOrderId && gatewayPaymentId && signature === 'synthetic_valid_sig');
    },
    async getPayment(gatewayPaymentId) {
      return paymentsById.get(gatewayPaymentId) || null;
    },
    async getGatewayOrder(gatewayOrderId) {
      return ordersById.get(gatewayOrderId) || null;
    },
    async getGatewayOrderPayments(gatewayOrderId) {
      return Array.from(paymentsById.values()).filter((p) => p.gatewayOrderId === gatewayOrderId);
    },
    async checkAuthoritativePaymentStatus({ gatewayPaymentId }) {
      const payment = paymentsById.get(gatewayPaymentId) || null;
      return {
        status: payment ? payment.status : 'unpaid',
        captured: Boolean(payment && payment.captured),
        payment,
        payments: payment ? [payment] : [],
      };
    },
    async createRefund({ gatewayPaymentId, amount, receipt }) {
      refundSeq += 1;
      const refundId = `rfnd_qa_mock_${refundSeq}_${crypto.randomBytes(3).toString('hex')}`;
      const pay = paymentsById.get(gatewayPaymentId);
      if (pay) {
        pay.amountRefunded = amount;
        pay.refundStatus = 'full';
      }
      return {
        gateway: 'razorpay',
        refundId,
        gatewayPaymentId,
        amount,
        currency: 'INR',
        status: 'processed',
        receipt: receipt || null,
      };
    },
  };
}

async function runControlledSmtpQa({
  mode = 'dry-run',
  approvedRecipient = 'qa-dryrun@pizzarush.local',
  confirmRecipientApproval = false,
  envPath = DEFAULT_ENV_PATH,
  customTransport = null,
} = {}) {
  if (mode === 'send-real' && !confirmRecipientApproval) {
    throw new Error('Safety lock: confirmRecipientApproval=true is required for real SMTP sends.');
  }

  const normalizedRecipient = normalizeRecipientAddress(approvedRecipient, {
    rejectPlaceholderDomains: mode === 'send-real',
  });
  if (!normalizedRecipient) {
    throw new Error('Invalid approvedRecipient for controlled SMTP QA.');
  }

  const smtpEnv = mode === 'send-real' ? loadPrivateGmailSmtpEnv(envPath) : {};
  const emailConfig = buildIsolatedEmailConfig({
    mode,
    approvedRecipient: normalizedRecipient,
    smtpEnv,
  });

  const underlyingTransport =
    customTransport ||
    (mode === 'send-real'
      ? nodemailer.createTransport(buildSmtpTransportOptions(emailConfig))
      : {
          async verify() {
            return true;
          },
          async sendMail(opts) {
            return {
              messageId: `<dryrun-${crypto.randomBytes(6).toString('hex')}@pizzarush.local>`,
              accepted: [opts.to],
              rejected: [],
            };
          },
        });

  const guardedTransport = createGuardedQaTransport({
    underlyingTransport,
    approvedRecipient: normalizedRecipient,
    senderFrom: emailConfig.from,
    maxEmails: MAX_ALLOWED_QA_EMAILS,
    mode,
  });

  if (mode === 'send-real') {
    await guardedTransport.verify();
  }

  const rs = await startIsolatedReplicaSet({
    User: UserBase.schema,
    AuthToken: AuthTokenBase.schema,
    AuthSession: AuthSessionBase.schema,
    Pizza: PizzaBase.schema,
    Ingredient: IngredientBase.schema,
    StockMovement: StockMovementBase.schema,
    Order: OrderBase.schema,
    Payment: PaymentBase.schema,
    Reservation: ReservationBase.schema,
  });

  try {
    const {
      User: UserModel,
      Pizza: PizzaModel,
      Ingredient: IngredientModel,
      StockMovement: StockMovementModel,
      Order: OrderModel,
      Payment: PaymentModel,
      Reservation: ReservationModel,
    } = rs.models;

    // Seed purely synthetic customer & admin (both strictly local, zero Atlas/real customer data)
    const [syntheticCustomer, syntheticAdmin] = await UserModel.create([
      {
        fullName: 'QA Synthetic Customer',
        email: normalizedRecipient,
        passwordHash: await hashPassword('Synthetic!QaPass29C#1'),
        role: 'customer',
        isEmailVerified: true,
        accountStatus: 'active',
      },
      {
        fullName: 'QA Synthetic Admin',
        email: 'qa-admin-isolated@pizzarush.local',
        passwordHash: await hashPassword('Synthetic!QaAdmin29C#2'),
        role: 'admin',
        isEmailVerified: true,
        accountStatus: 'active',
      },
    ]);

    // Seed high-stock order ingredients (so SMTP-01 consumption NEVER crosses lowStockThreshold)
    // plus one dedicated low-stock test ingredient specifically for SMTP-04.
    const [baseIng, sauceIng, cheeseIng, lowStockTargetIng] = await IngredientModel.create([
      {
        name: 'QA Sourdough Base',
        slug: 'qa-sourdough-base',
        category: 'base',
        price: 12000,
        availableStock: 100,
        reservedStock: 0,
        lowStockThreshold: 10,
        isActive: true,
      },
      {
        name: 'QA San Marzano Sauce',
        slug: 'qa-san-marzano-sauce',
        category: 'sauce',
        price: 5000,
        availableStock: 100,
        reservedStock: 0,
        lowStockThreshold: 10,
        isActive: true,
      },
      {
        name: 'QA Fresh Mozzarella',
        slug: 'qa-fresh-mozzarella',
        category: 'cheese',
        price: 8000,
        availableStock: 100,
        reservedStock: 0,
        lowStockThreshold: 10,
        isActive: true,
      },
      {
        name: 'QA Smoked Pepperoni Reserve',
        slug: 'qa-smoked-pepperoni-reserve',
        category: 'meat',
        price: 9500,
        availableStock: 12,
        reservedStock: 0,
        lowStockThreshold: 10,
        isActive: true,
      },
    ]);

    const qaPizza = await PizzaModel.create({
      name: 'QA Inferno Margherita',
      slug: 'qa-inferno-margherita',
      description: 'Synthetic Step 29C QA test pizza (no real order).',
      category: 'classic',
      itemKind: 'pizza',
      basePrice: 34900,
      image: '/images/pizza-margherita.jpg',
      isActive: true,
      featured: false,
      sizes: [
        { id: 'regular', label: 'Regular 10"', priceDelta: 0, recipeMultiplier: 1 },
        { id: 'medium', label: 'Medium 12"', priceDelta: 12000, recipeMultiplier: 1.5 },
        { id: 'large', label: 'Large 14"', priceDelta: 22000, recipeMultiplier: 2 },
      ],
      recipe: [
        { ingredient: baseIng._id, quantity: 1 },
        { ingredient: sauceIng._id, quantity: 1 },
        { ingredient: cheeseIng._id, quantity: 1 },
      ],
    });

    const emailService = createEmailService({
      emailConfig,
      transport: guardedTransport,
    });
    const emailDispatcher = createBoundedEmailDispatcher({ maxConcurrent: 1, maxQueue: 10 });
    const notificationEvents = [];
    const commerceNotificationService = createCommerceNotificationService({
      UserModel,
      IngredientModel,
      emailConfig,
      emailService,
      emailDispatcher,
      onEvent: (evt) => notificationEvents.push(evt),
    });

    const commerceConfig = loadCommerceConfig({
      COMMERCE_WRITES_ENABLED: 'true',
      PAYMENTS_ENABLED: 'true',
    });
    const paymentConfig = loadPaymentConfig({
      PAYMENTS_ENABLED: 'true',
      PAYMENT_MODE: 'test',
      PAYMENT_PROVIDER: 'razorpay',
      RAZORPAY_KEY_ID: 'rzp_test_SyntheticQaOnly99',
      RAZORPAY_KEY_SECRET: 'synthetic_qa_checkout_secret_1234',
      RAZORPAY_WEBHOOK_SECRET: 'synthetic_qa_webhook_secret_5678',
    });
    const mockGateway = createSyntheticMockPaymentGateway();

    const reservationService = createReservationService({
      OrderModel,
      IngredientModel,
      ReservationModel,
      StockMovementModel,
      PaymentModel,
      commerceConfig,
      commerceNotificationService,
    });
    const orderService = createOrderService({
      OrderModel,
      PizzaModel,
      IngredientModel,
      ReservationModel,
      StockMovementModel,
      PaymentModel,
      reservationService,
      commerceConfig,
      commerceNotificationService,
    });
    const paymentService = createPaymentService({
      OrderModel,
      PaymentModel,
      ReservationModel,
      IngredientModel,
      StockMovementModel,
      reservationService,
      paymentConfig,
      gatewayAdapter: mockGateway,
      commerceNotificationService,
    });
    const inventoryService = createInventoryService({
      IngredientModel,
      StockMovementModel,
      UserModel,
      commerceNotificationService,
    });

    // 1. SMTP-01: Synthetic checkout + mock Razorpay payment verification -> Order & Payment Confirmation
    const checkoutRes = await orderService.createPendingOrderWithReservation({
      customerId: syntheticCustomer._id,
      input: {
        items: [
          {
            itemType: 'catalog',
            productId: qaPizza._id.toString(),
            sizeId: 'regular',
            quantity: 1,
          },
        ],
        deliveryAddress: {
          recipientName: 'QA Synthetic Customer',
          phone: '+91 9000000001',
          line1: '100 QA Sandbox Lane',
          city: 'Testville',
          state: 'QA State',
          postalCode: '560001',
          country: 'India',
        },
        deliveryNotes: 'Step 29C synthetic QA order only.',
      },
      headerIdempotencyKey: `qa-29c-order-${Date.now()}`,
    });

    const gwInit = await paymentService.createGatewayOrderForOrder({
      orderId: checkoutRes.order._id,
      customerId: syntheticCustomer._id,
    });
    const gatewayOrderId = gwInit.payment.gatewayOrderId;
    const syntheticPaymentId = `pay_qa_mock_${crypto.randomBytes(4).toString('hex')}`;
    mockGateway.registerCapturedPayment({
      gatewayOrderId,
      gatewayPaymentId: syntheticPaymentId,
      amount: checkoutRes.order.totalAmount,
      currency: 'INR',
    });

    const verifyRes = await paymentService.verifyCheckoutPayment({
      orderId: checkoutRes.order._id,
      customerId: syntheticCustomer._id,
      gatewayOrderId,
      gatewayPaymentId: syntheticPaymentId,
      gatewaySignature: 'synthetic_valid_sig',
    });
    await emailDispatcher.drain();

    // 2. SMTP-02: Synthetic fulfillment update (order_received -> in_kitchen)
    const statusRes = await orderService.transitionOrderFulfillmentStatus({
      orderId: checkoutRes.order._id,
      nextFulfillmentStatus: 'in_kitchen',
      actorId: syntheticAdmin._id,
      note: 'Step 29C synthetic kitchen update.',
    });
    await emailDispatcher.drain();

    // 3. SMTP-03: Synthetic full refund (processed)
    const refundRes = await paymentService.createControlledRefund({
      paymentId: verifyRes.payment._id,
      actorId: syntheticAdmin._id,
      reason: 'Step 29C synthetic QA full refund verification.',
      idempotencyKey: `qa-29c-refund-${Date.now()}`,
    });
    await emailDispatcher.drain();

    // 4. SMTP-04: Synthetic low-stock admin alert (12 -> 8, threshold 10; low_stock, NOT out_of_stock)
    const adjustRes = await inventoryService.adjustIngredientStock(
      lowStockTargetIng._id.toString(),
      {
        direction: 'decrease',
        quantity: 4,
        reason: 'Step 29C synthetic low-stock QA trigger.',
        idempotencyKey: `qa-29c-lowstock-${Date.now()}`,
      },
      { id: syntheticAdmin._id.toString(), role: 'admin' }
    );
    await emailDispatcher.drain();

    const transportSummary = guardedTransport.getSummary();
    const updatedOrder = (statusRes && statusRes.order) || statusRes;
    const adjustedIngredient = (adjustRes && adjustRes.ingredient) || adjustRes;
    const allOk =
      mode === 'send-real'
        ? transportSummary.attemptCount === MAX_ALLOWED_QA_EMAILS &&
          transportSummary.smtpAcceptedCount === MAX_ALLOWED_QA_EMAILS &&
          transportSummary.smtpRejectedCount === 0 &&
          transportSummary.smtpDeliveryUncertainCount === 0
        : transportSummary.attemptCount === MAX_ALLOWED_QA_EMAILS;

    return {
      status: allOk ? 'PASS' : 'FAIL',
      mode,
      isolatedDatabase: rs.dbName,
      liveAtlasWrites: 0,
      externalRazorpayCalls: 0,
      smtpSummary: transportSummary,
      businessVerification: {
        orderNumber: checkoutRes.order.orderNumber,
        orderTotalPaise: checkoutRes.order.totalAmount,
        paymentVerifiedOutcome: verifyRes.status || (verifyRes.payment && verifyRes.payment.verificationStatus) || null,
        fulfillmentStatusUpdatedTo: updatedOrder.fulfillmentStatus,
        refundOutcome: refundRes.status || (refundRes.payment && refundRes.payment.refundStatus) || null,
        lowStockIngredient: adjustedIngredient.name,
        lowStockAvailableAfter: adjustedIngredient.availableStock,
        lowStockAlertStateAfter: adjustedIngredient.stockAlertState,
      },
      notificationEventsCount: notificationEvents.length,
    };
  } finally {
    await rs.stop();
  }
}

if (require.main === module) {
  (async () => {
    const cli = parseCliArgs(process.argv.slice(2));
    const result = await runControlledSmtpQa(cli);
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'PASS') {
      process.exit(1);
    }
  })().catch((err) => {
    console.error(
      JSON.stringify({
        status: 'FAIL',
        externalEmailsSent: 0,
        error: String(err && err.message ? err.message : err),
      })
    );
    process.exit(1);
  });
}

module.exports = {
  MAX_ALLOWED_QA_EMAILS,
  QA_EMAIL_MATRIX,
  parseCliArgs,
  buildIsolatedEmailConfig,
  createGuardedQaTransport,
  runControlledSmtpQa,
};
