/**
 * PIZZA RUSH — Isolated Educational Demonstration Server (Local Loopback Only)
 *
 * Clearly labeled offline/isolated demo profile for internship evaluations when external
 * Razorpay Test Mode is regionally unavailable:
 * - Spins up a disposable local loopback MongoDB replica set (127.0.0.1, ephemeral port,
 *   temporary directory automatically cleaned up on SIGINT/SIGTERM).
 * - Seeds all 25 canonical ingredients, 9 catalog products (8 active / 1 inactive),
 *   24 initial stock movements, and 2 synthetic demo accounts (customer + admin).
 * - Uses an in-process MOCK payment gateway (NEVER contacts api.razorpay.com and NEVER
 *   processes real money). Mock payments are explicitly labeled as simulated.
 * - Uses an in-process fake SMTP capture mailbox exposed at GET /dev/mailbox (NEVER sends
 *   real external emails).
 * - NEVER connects to MongoDB Atlas and NEVER modifies server/.env or server/.env.atlas.
 */

const crypto = require('node:crypto');
const http = require('node:http');
const mongoose = require('mongoose');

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

const { createApp } = require('../app');
const { loadAuthConfig } = require('../config/auth');
const { loadEmailConfig } = require('../config/email');
const { loadCommerceConfig } = require('../config/commerce');
const { loadPaymentConfig } = require('../config/payment');
const { createEmailService } = require('../services/emailService');
const { createBoundedEmailDispatcher } = require('../utils/emailDispatcher');
const { hashPassword } = require('../utils/password');
const { runSeedCatalog } = require('./seedCatalog');
const { startIsolatedReplicaSet } = require('../tests/helpers/isolatedReplicaSet');

const DEMO_PORT = Number(process.env.DEMO_PORT || 5000);
const DEMO_FRONTEND_URL = 'http://localhost:5173';
const DEMO_CUSTOMER_EMAIL = 'demo.customer@pizzarush.local';
const DEMO_CUSTOMER_PASSWORD = 'DemoCustomer!2027';
const DEMO_ADMIN_EMAIL = 'demo.admin@pizzarush.local';
const DEMO_ADMIN_PASSWORD = 'DemoAdmin!2027';
const DEMO_MOCK_SIGNATURE = crypto
  .createHash('sha256')
  .update('pizza-rush-educational-demo-mock-signature-v1')
  .digest('hex');

function createDemoMockGateway() {
  let orderSeq = 0;
  let refundSeq = 0;
  const ordersById = new Map();
  const paymentsById = new Map();

  return {
    name: 'razorpay',
    getPublicCheckoutKey() {
      return 'rzp_test_DemoMockOnly2027';
    },
    async createGatewayOrder({ amount, currency, receipt }) {
      orderSeq += 1;
      const gatewayOrderId = `order_demo_mock_${orderSeq}_${crypto.randomBytes(3).toString('hex')}`;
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
    simulateCapture(gatewayOrderId) {
      const ord = ordersById.get(gatewayOrderId);
      if (!ord) return null;
      const gatewayPaymentId = `pay_demo_mock_${crypto.randomBytes(4).toString('hex')}`;
      ord.status = 'paid';
      ord.amountPaid = ord.amount;
      ord.amountDue = 0;
      ord.attempts = 1;
      const pay = {
        gateway: 'razorpay',
        gatewayPaymentId,
        gatewayOrderId,
        amount: ord.amount,
        currency: ord.currency,
        status: 'captured',
        captured: true,
        amountRefunded: 0,
        refundStatus: null,
        errorCode: '',
        errorDescription: '',
      };
      paymentsById.set(gatewayPaymentId, pay);
      return {
        gatewayOrderId,
        gatewayPaymentId,
        gatewaySignature: DEMO_MOCK_SIGNATURE,
      };
    },
    verifyCheckoutSignature({ gatewayOrderId, gatewayPaymentId, signature }) {
      return Boolean(gatewayOrderId && gatewayPaymentId && signature === DEMO_MOCK_SIGNATURE);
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
    async checkAuthoritativePaymentStatus({ gatewayPaymentId, gatewayOrderId }) {
      if (gatewayPaymentId) {
        const payment = paymentsById.get(gatewayPaymentId) || null;
        return {
          status: payment ? payment.status : 'unpaid',
          captured: Boolean(payment && payment.captured),
          payment,
          payments: payment ? [payment] : [],
        };
      }
      const list = Array.from(paymentsById.values()).filter(
        (p) => p.gatewayOrderId === gatewayOrderId
      );
      const cap = list.find((p) => p.captured);
      return {
        status: cap ? 'captured' : 'unpaid',
        captured: Boolean(cap),
        payment: cap || null,
        payments: list,
      };
    },
    async createRefund({ gatewayPaymentId, amount, receipt }) {
      refundSeq += 1;
      const refundId = `rfnd_demo_mock_${refundSeq}_${crypto.randomBytes(3).toString('hex')}`;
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

async function startDemoServer(options = {}) {
  const port = options.port !== undefined ? Number(options.port) : DEMO_PORT;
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

  const uri = `mongodb://127.0.0.1:${rs.port}/${rs.dbName}?replicaSet=${rs.replicaSetName}&directConnection=true`;
  await runSeedCatalog({ mode: 'apply', uri, expectedDbName: rs.dbName });

  await rs.models.User.create([
    {
      fullName: 'Demo Customer',
      email: DEMO_CUSTOMER_EMAIL,
      passwordHash: await hashPassword(DEMO_CUSTOMER_PASSWORD),
      role: 'customer',
      isEmailVerified: true,
      accountStatus: 'active',
    },
    {
      fullName: 'Demo Administrator',
      email: DEMO_ADMIN_EMAIL,
      passwordHash: await hashPassword(DEMO_ADMIN_PASSWORD),
      role: 'admin',
      isEmailVerified: true,
      accountStatus: 'active',
    },
  ]);

  const capturedEmails = [];
  const fakeTransport = {
    async verify() {
      return true;
    },
    async sendMail(mailOptions) {
      const id = `<demo-${crypto.randomBytes(6).toString('hex')}@pizzarush.local>`;
      capturedEmails.unshift({
        messageId: id,
        to: mailOptions.to,
        subject: mailOptions.subject,
        sentAt: new Date().toISOString(),
        text: mailOptions.text,
      });
      if (capturedEmails.length > 50) capturedEmails.length = 50;
      return { messageId: id, accepted: [mailOptions.to], rejected: [] };
    },
  };

  const authConfig = loadAuthConfig({
    NODE_ENV: 'development',
    AUTH_ENABLED: 'true',
    JWT_ACCESS_SECRET: crypto.randomBytes(64).toString('hex'),
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_ISSUER: 'pizza-rush',
    JWT_AUDIENCE: 'pizza-rush-api',
    SESSION_ABSOLUTE_DAYS: '7',
    SESSION_IDLE_HOURS: '24',
    REFRESH_COOKIE_NAME: 'pizza_rush_rt',
    REFRESH_COOKIE_SAMESITE: 'strict',
    COOKIE_ALLOW_INSECURE_HTTP: 'true',
    CORS_ALLOWED_ORIGINS: `${DEMO_FRONTEND_URL},http://127.0.0.1:5173`,
  });
  const emailConfig = loadEmailConfig({
    EMAIL_ENABLED: 'true',
    COMMERCE_EMAILS_ENABLED: 'true',
    LOW_STOCK_ALERTS_ENABLED: 'true',
    ADMIN_ALERT_EMAIL: DEMO_ADMIN_EMAIL,
    EMAIL_TRANSPORT: 'smtp',
    SMTP_HOST: 'localhost',
    SMTP_PORT: '465',
    SMTP_SECURE: 'true',
    SMTP_USER: 'demo-capture@pizzarush.local',
    SMTP_PASS: 'demo-local-only-not-used',
    EMAIL_FROM: 'PIZZA RUSH Demo <demo-capture@pizzarush.local>',
    FRONTEND_URL: DEMO_FRONTEND_URL,
  });
  const commerceConfig = loadCommerceConfig({
    COMMERCE_WRITES_ENABLED: 'true',
    PAYMENTS_ENABLED: 'true',
    RESERVATION_MANUAL_SWEEP_ENABLED: 'true',
  });
  const paymentConfig = loadPaymentConfig({
    PAYMENTS_ENABLED: 'true',
    PAYMENT_MODE: 'test',
    PAYMENT_PROVIDER: 'razorpay',
    RAZORPAY_KEY_ID: 'rzp_test_DemoMockOnly2027',
    RAZORPAY_KEY_SECRET: 'demo_local_checkout_secret_only',
    RAZORPAY_WEBHOOK_SECRET: 'demo_local_webhook_secret_only',
  });

  const demoGateway = createDemoMockGateway();
  const emailService = createEmailService({ emailConfig, transport: fakeTransport });
  const emailDispatcher = createBoundedEmailDispatcher();

  const app = createApp({
    authConfig,
    emailConfig,
    commerceConfig,
    paymentConfig,
    models: rs.models,
    emailService,
    emailDispatcher,
    paymentGatewayAdapter: demoGateway,
    pingDb: async () => ({
      ok: true,
      status: 'connected',
      latencyMs: 1,
      databaseName: rs.dbName,
      mode: 'isolated-educational-demo-mock-payments',
    }),
    mountExtraRoutes(expressApp) {
      expressApp.get('/api/demo/info', (_req, res) => {
        res.status(200).json({
          success: true,
          mode: 'isolated-educational-demo',
          paymentGateway: 'SIMULATED_MOCK_ONLY (no real Razorpay transactions)',
          emailTransport: 'LOCAL_CAPTURE_ONLY (/dev/mailbox)',
          database: rs.dbName,
          liveAtlasConnected: false,
        });
      });
      expressApp.post('/api/demo/simulate-capture', (req, res) => {
        const gatewayOrderId = String((req.body && req.body.gatewayOrderId) || '').trim();
        const simulated = demoGateway.simulateCapture(gatewayOrderId);
        if (!simulated) {
          return res.status(404).json({
            success: false,
            message: 'Simulated demo gateway order not found.',
          });
        }
        return res.status(200).json({
          success: true,
          simulated: true,
          note: 'Educational local demo simulation only — NOT a real Razorpay transaction.',
          data: simulated,
        });
      });
      expressApp.get('/dev/mailbox', (_req, res) => {
        res.status(200).json({
          success: true,
          mode: 'local-demo-capture-only',
          count: capturedEmails.length,
          emails: capturedEmails,
        });
      });
    },
  });

  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  const actualPort = server.address().port;

  if (!options.quiet) {
    console.log('===============================================================');
    console.log('[DEMO-MODE] PIZZA RUSH — ISOLATED EDUCATIONAL DEMO SERVER');
    console.log(`[DEMO-MODE] API URL:       http://localhost:${actualPort} (127.0.0.1 only)`);
    console.log(`[DEMO-MODE] Database:      ${rs.dbName} (disposable local RS, 0 Atlas writes)`);
    console.log('[DEMO-MODE] Payments:      SIMULATED IN-PROCESS MOCK (NOT real Razorpay)');
    console.log(`[DEMO-MODE] Email Capture: http://localhost:${actualPort}/dev/mailbox (0 real SMTP sends)`);
    console.log(`[DEMO-MODE] Demo Customer: ${DEMO_CUSTOMER_EMAIL} / ${DEMO_CUSTOMER_PASSWORD}`);
    console.log(`[DEMO-MODE] Demo Admin:    ${DEMO_ADMIN_EMAIL} / ${DEMO_ADMIN_PASSWORD}`);
    console.log('===============================================================');
  }

  let shuttingDown = false;
  async function stop() {
    if (shuttingDown) return;
    shuttingDown = true;
    await new Promise((resolve) => server.close(resolve));
    await emailDispatcher.drain().catch(() => {});
    await rs.stop();
  }

  if (require.main === module) {
    const onSignal = () => {
      stop()
        .catch(() => {})
        .finally(() => process.exit(0));
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
  }

  return { server, port: actualPort, rs, stop, demoGateway, capturedEmails };
}

if (require.main === module) {
  startDemoServer().catch((err) => {
    console.error(`[DEMO-MODE] Failed to start: ${err && err.message ? err.message : err}`);
    process.exit(1);
  });
}

module.exports = {
  DEMO_CUSTOMER_EMAIL,
  DEMO_ADMIN_EMAIL,
  startDemoServer,
};
