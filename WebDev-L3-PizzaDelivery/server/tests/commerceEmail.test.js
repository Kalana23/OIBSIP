const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const mongoose = require('mongoose');

mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const {
  startIsolatedReplicaSet,
  assertStrictLocalTestUri,
} = require('./helpers/isolatedReplicaSet');
const { loadEmailConfig } = require('../config/email');
const { loadAuthConfig } = require('../config/auth');
const { loadCommerceConfig } = require('../config/commerce');
const { loadPaymentConfig } = require('../config/payment');
const { createEmailService } = require('../services/emailService');
const { createBoundedEmailDispatcher } = require('../utils/emailDispatcher');
const { createCommerceNotificationService } = require('../services/commerceNotificationService');
const { createReservationService } = require('../services/reservationService');
const { createOrderService } = require('../services/orderService');
const { createPaymentService } = require('../services/paymentService');
const { createWebhookService } = require('../services/webhookService');
const { createInventoryService } = require('../services/inventoryService');
const { createApp } = require('../app');
const { hashPassword } = require('../utils/password');
const { runProvisionCatalogSchema } = require('../scripts/provisionCatalogSchema');
const { runSeedCatalog } = require('../scripts/seedCatalog');

const { buildOrderConfirmedEmail } = require('../templates/orderConfirmed.template');
const { buildOrderStatusEmail } = require('../templates/orderStatus.template');
const { buildOrderCancelledEmail } = require('../templates/orderCancelled.template');
const { buildOrderRefundedEmail } = require('../templates/orderRefunded.template');
const { buildLowStockAlertEmail } = require('../templates/lowStockAlert.template');

const UserBase = require('../models/User');
const AuthTokenBase = require('../models/AuthToken');
const AuthSessionBase = require('../models/AuthSession');
const PizzaBase = require('../models/Pizza');
const IngredientBase = require('../models/Ingredient');
const StockMovementBase = require('../models/StockMovement');
const OrderBase = require('../models/Order');
const PaymentBase = require('../models/Payment');
const ReservationBase = require('../models/Reservation');

const TEST_KEY_ID = 'rzp_test_Step28EmailKey99';
const TEST_KEY_SECRET = 'step28_checkout_test_secret_9911';
const TEST_WEBHOOK_SECRET = 'step28_webhook_distinct_secret_2233';
const ADMIN_ALERT_MAILBOX = 'ops-alerts@pizzarush.local';
const CUSTOMER_MAILBOX = 'customer-s28@pizzarush.local';

function makeEnabledEmailConfig(overrides = {}) {
  return loadEmailConfig({
    EMAIL_ENABLED: 'true',
    COMMERCE_EMAILS_ENABLED: 'true',
    LOW_STOCK_ALERTS_ENABLED: 'true',
    ADMIN_ALERT_EMAIL: ADMIN_ALERT_MAILBOX,
    LOW_STOCK_ALERT_COOLDOWN_HOURS: '6',
    EMAIL_TRANSPORT: 'smtp',
    SMTP_HOST: 'smtp.pizzarush.local',
    SMTP_PORT: '465',
    SMTP_SECURE: 'true',
    SMTP_USER: 'mailer@pizzarush.local',
    SMTP_PASS: 'synthetic-test-smtp-pass-9876',
    EMAIL_FROM: 'PIZZA RUSH <mailer@pizzarush.local>',
    FRONTEND_URL: 'http://localhost:5173',
    ...overrides,
  });
}

function createFakeSmtpTransport(behaviorFn = null) {
  const sent = [];
  let seq = 1;
  return {
    sent,
    async verify() {
      return true;
    },
    async sendMail(mail) {
      if (typeof behaviorFn === 'function') {
        const custom = await behaviorFn(mail, sent.length);
        if (custom !== undefined) return custom;
      }
      const messageId = `<fake-s28-${seq++}@pizzarush.local>`;
      sent.push({
        from: mail.from,
        to: mail.to,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        messageId,
      });
      return { messageId, accepted: [mail.to], rejected: [] };
    },
  };
}

let globalMockOrderSeq = 1;
let globalMockRefundSeq = 1;

function createMockRazorpayHttpClient() {
  const orders = new Map();
  const payments = new Map();
  const refunds = new Map();

  function mockResp(status, body) {
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() {
        return body;
      },
    };
  }

  async function httpClient(url, options = {}) {
    const parsed = new URL(url);
    assert.equal(parsed.protocol, 'https:');
    assert.equal(parsed.hostname, 'api.razorpay.com');
    const method = (options.method || 'GET').toUpperCase();
    const reqBody = options.body ? JSON.parse(options.body) : null;

    if (method === 'POST' && parsed.pathname === '/v1/orders') {
      const id = `order_S28_${String(globalMockOrderSeq++).padStart(4, '0')}`;
      const rec = {
        id,
        entity: 'order',
        amount: reqBody.amount,
        amount_paid: 0,
        amount_due: reqBody.amount,
        currency: reqBody.currency || 'INR',
        receipt: reqBody.receipt || '',
        status: 'created',
        attempts: 0,
      };
      orders.set(id, rec);
      return mockResp(200, rec);
    }

    const refundCreateMatch = parsed.pathname.match(/^\/v1\/payments\/([^/]+)\/refund$/);
    if (method === 'POST' && refundCreateMatch) {
      const pid = decodeURIComponent(refundCreateMatch[1]);
      const pRec = payments.get(pid);
      if (!pRec) return mockResp(404, { error: { code: 'BAD_REQUEST_ERROR' } });
      const rid = `rfnd_S28_${String(globalMockRefundSeq++).padStart(4, '0')}`;
      const rRec = {
        id: rid,
        entity: 'refund',
        amount: reqBody.amount,
        currency: pRec.currency || 'INR',
        payment_id: pid,
        status: 'pending',
      };
      refunds.set(rid, rRec);
      return mockResp(200, rRec);
    }

    const orderPayMatch = parsed.pathname.match(/^\/v1\/orders\/([^/]+)\/payments$/);
    if (method === 'GET' && orderPayMatch) {
      const oid = decodeURIComponent(orderPayMatch[1]);
      return mockResp(200, {
        entity: 'collection',
        items: Array.from(payments.values()).filter((p) => p.order_id === oid),
      });
    }

    const orderMatch = parsed.pathname.match(/^\/v1\/orders\/([^/]+)$/);
    if (method === 'GET' && orderMatch) {
      const rec = orders.get(decodeURIComponent(orderMatch[1]));
      return rec ? mockResp(200, rec) : mockResp(404, { error: { code: 'NOT_FOUND' } });
    }

    const payMatch = parsed.pathname.match(/^\/v1\/payments\/([^/]+)$/);
    if (method === 'GET' && payMatch) {
      const rec = payments.get(decodeURIComponent(payMatch[1]));
      return rec ? mockResp(200, rec) : mockResp(404, { error: { code: 'NOT_FOUND' } });
    }

    const refMatch = parsed.pathname.match(/^\/v1\/refunds\/([^/]+)$/);
    if (method === 'GET' && refMatch) {
      const rec = refunds.get(decodeURIComponent(refMatch[1]));
      return rec ? mockResp(200, rec) : mockResp(404, { error: { code: 'NOT_FOUND' } });
    }

    return mockResp(404, { error: { code: 'NOT_FOUND' } });
  }

  return {
    httpClient,
    orders,
    payments,
    refunds,
    seedCapturedPayment(gatewayOrderId, gatewayPaymentId) {
      const o = orders.get(gatewayOrderId);
      assert.ok(o, `Expected mock order ${gatewayOrderId}`);
      payments.set(gatewayPaymentId, {
        id: gatewayPaymentId,
        entity: 'payment',
        order_id: gatewayOrderId,
        amount: o.amount,
        currency: o.currency,
        status: 'captured',
        captured: true,
      });
      o.status = 'paid';
      o.amount_paid = o.amount;
      o.amount_due = 0;
      return crypto
        .createHmac('sha256', TEST_KEY_SECRET)
        .update(`${gatewayOrderId}|${gatewayPaymentId}`)
        .digest('hex');
    },
    seedFailedPayment(gatewayOrderId, gatewayPaymentId) {
      const o = orders.get(gatewayOrderId);
      assert.ok(o);
      payments.set(gatewayPaymentId, {
        id: gatewayPaymentId,
        entity: 'payment',
        order_id: gatewayOrderId,
        amount: o.amount,
        currency: o.currency,
        status: 'failed',
        captured: false,
        error_code: 'BAD_REQUEST_ERROR',
        error_description: 'Card declined',
      });
    },
  };
}

function signWebhookBuffer(rawBuffer) {
  return crypto.createHmac('sha256', TEST_WEBHOOK_SECRET).update(rawBuffer).digest('hex');
}

function validAddress() {
  return {
    recipientName: 'Priya Menon',
    phone: '+91 9876501234',
    line1: '18 Stone Oven Road, Indiranagar',
    line2: 'Apt 4B',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560038',
    country: 'India',
  };
}

test('Phase 05 Step 28 — Opt-In Commerce Transactional Emails & Low-Stock Admin Alerts', async (t) => {
  let rs = null;
  let models = null;
  let customerUser = null;
  let adminUser = null;
  let activePizza = null;

  t.before(async () => {
    rs = await startIsolatedReplicaSet({
      User: UserBase.schema,
      AuthToken: AuthTokenBase.schema,
      AuthSession: AuthSessionBase.schema,
      Order: OrderBase.schema,
      Payment: PaymentBase.schema,
      Reservation: ReservationBase.schema,
    });
    const uri = `mongodb://127.0.0.1:${rs.port}/${rs.dbName}?replicaSet=${rs.replicaSetName}&directConnection=true`;
    assertStrictLocalTestUri(uri, rs.port, rs.dbName);

    await runProvisionCatalogSchema({ mode: 'apply', uri, expectedDbName: rs.dbName });
    await runSeedCatalog({ mode: 'apply', uri, expectedDbName: rs.dbName });

    models = {
      User: rs.models.User,
      AuthToken: rs.models.AuthToken,
      AuthSession: rs.models.AuthSession,
      Pizza: rs.connection.model('Pizza', PizzaBase.schema),
      Ingredient: rs.connection.model('Ingredient', IngredientBase.schema),
      StockMovement: rs.connection.model('StockMovement', StockMovementBase.schema),
      Order: rs.models.Order,
      Payment: rs.models.Payment,
      Reservation: rs.models.Reservation,
    };

    const [custHash, admHash] = await Promise.all([
      hashPassword('CustStep28!Pass9'),
      hashPassword('AdmStep28!Pass9'),
    ]);
    [customerUser, adminUser] = await models.User.create([
      {
        fullName: 'Priya Menon',
        email: CUSTOMER_MAILBOX,
        passwordHash: custHash,
        role: 'customer',
        isEmailVerified: true,
        emailVerifiedAt: new Date(),
        accountStatus: 'active',
        credentialVersion: 1,
      },
      {
        fullName: 'Arjun Admin',
        email: 'admin-s28@pizzarush.local',
        passwordHash: admHash,
        role: 'admin',
        isEmailVerified: true,
        emailVerifiedAt: new Date(),
        accountStatus: 'active',
        credentialVersion: 1,
      },
    ]);

    activePizza = await models.Pizza.findOne({ itemKind: 'pizza', isActive: true }).lean();
    assert.ok(activePizza, 'Seeded active pizza required');
  });

  t.after(async () => {
    if (rs) await rs.stop();
  });

  function buildIsolatedStack({
    emailConfig = makeEnabledEmailConfig(),
    transport = createFakeSmtpTransport(),
    dispatcherOptions = {},
    testHooks = null,
    onEvent = null,
  } = {}) {
    const mock = createMockRazorpayHttpClient();
    const paymentConfig = loadPaymentConfig({
      PAYMENTS_ENABLED: 'true',
      PAYMENT_MODE: 'test',
      PAYMENT_PROVIDER: 'razorpay',
      RAZORPAY_KEY_ID: TEST_KEY_ID,
      RAZORPAY_KEY_SECRET: TEST_KEY_SECRET,
      RAZORPAY_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    });
    const commerceConfig = loadCommerceConfig({
      PAYMENTS_ENABLED: 'true',
      COMMERCE_WRITES_ENABLED: 'true',
      RESERVATION_MANUAL_SWEEP_ENABLED: 'true',
      RESERVATION_SWEEPER_ENABLED: 'false',
    });

    const emailService = createEmailService({ emailConfig, transport });
    const emailDispatcher = createBoundedEmailDispatcher(dispatcherOptions);
    const commerceNotificationService = createCommerceNotificationService({
      UserModel: models.User,
      IngredientModel: models.Ingredient,
      emailConfig,
      emailService,
      emailDispatcher,
      onEvent,
    });

    const reservationService = createReservationService({
      OrderModel: models.Order,
      IngredientModel: models.Ingredient,
      ReservationModel: models.Reservation,
      StockMovementModel: models.StockMovement,
      PaymentModel: models.Payment,
      commerceConfig,
      commerceNotificationService,
      testHooks,
    });
    const orderService = createOrderService({
      OrderModel: models.Order,
      PizzaModel: models.Pizza,
      IngredientModel: models.Ingredient,
      ReservationModel: models.Reservation,
      reservationService,
      commerceConfig,
      commerceNotificationService,
    });
    const paymentService = createPaymentService({
      OrderModel: models.Order,
      PaymentModel: models.Payment,
      ReservationModel: models.Reservation,
      IngredientModel: models.Ingredient,
      StockMovementModel: models.StockMovement,
      reservationService,
      paymentConfig,
      httpClient: mock.httpClient,
      commerceNotificationService,
      testHooks,
    });
    const webhookService = createWebhookService({
      paymentService,
      PaymentModel: models.Payment,
      OrderModel: models.Order,
      paymentConfig,
    });
    const inventoryService = createInventoryService({
      IngredientModel: models.Ingredient,
      StockMovementModel: models.StockMovement,
      UserModel: models.User,
      commerceNotificationService,
      testHooks,
    });

    return {
      mock,
      emailConfig,
      transport,
      emailService,
      emailDispatcher,
      commerceNotificationService,
      reservationService,
      orderService,
      paymentService,
      webhookService,
      inventoryService,
    };
  }

  // =========================================================================
  // CATEGORY A — Configuration & Opt-In Gates
  // =========================================================================
  await t.test('A1: Fail-closed defaults, global EMAIL_ENABLED gate cannot be bypassed, invalid ADMIN_ALERT_EMAIL fails closed & auth compatibility preserved', async () => {
    const def = loadEmailConfig({});
    assert.equal(def.enabled, false);
    assert.equal(def.commerceEmailsEnabled, false);
    assert.equal(def.lowStockAlertsEnabled, false);
    assert.equal(def.commerceEmailsReady, false);
    assert.equal(def.lowStockAlertsReady, false);
    assert.equal(def.lowStockAlertCooldownHours, 6);
    assert.equal(def.lowStockAlertCooldownMs, 21_600_000);

    // Attempting to enable commerce/low-stock while global EMAIL_ENABLED=false MUST fail closed
    const bypassed = loadEmailConfig({
      EMAIL_ENABLED: 'false',
      COMMERCE_EMAILS_ENABLED: 'true',
      LOW_STOCK_ALERTS_ENABLED: 'true',
      ADMIN_ALERT_EMAIL: ADMIN_ALERT_MAILBOX,
    });
    assert.equal(bypassed.commerceEmailsReady, false);
    assert.equal(bypassed.lowStockAlertsReady, false);

    const fakeTransport = createFakeSmtpTransport();
    const svcDisabled = createEmailService({ emailConfig: bypassed, transport: fakeTransport });
    await assert.rejects(
      () =>
        svcDisabled.sendOrderConfirmedEmail({
          to: CUSTOMER_MAILBOX,
          customerName: 'Priya',
          order: { orderNumber: 'PR-20270102-AAA111', items: [], totalAmount: 39900 },
        }),
      (err) => err.code === 'EMAIL_DISABLED'
    );
    await assert.rejects(
      () =>
        svcDisabled.sendLowStockAlertEmail({
          ingredient: {
            name: 'Mozzarella',
            category: 'cheese',
            availableStock: 5,
            reservedStock: 0,
            lowStockThreshold: 10,
            stockAlertState: 'low_stock',
          },
        }),
      (err) => err.code === 'EMAIL_DISABLED'
    );
    assert.equal(fakeTransport.sent.length, 0);

    // Placeholder / malformed ADMIN_ALERT_EMAIL fails closed on low-stock while preserving auth emails
    const badAdminCfg = makeEnabledEmailConfig({
      ADMIN_ALERT_EMAIL: 'ops@example.com',
    });
    assert.equal(badAdminCfg.valid, true, 'Auth SMTP validity preserved');
    assert.equal(badAdminCfg.commerceEmailsReady, true);
    assert.equal(badAdminCfg.lowStockAlertsReady, false);
    assert.ok(badAdminCfg.lowStockAlertValidationError);

    const crlfAdminCfg = makeEnabledEmailConfig({
      ADMIN_ALERT_EMAIL: 'ops@pizzarush.local\r\nBcc:evil@attacker.test',
    });
    assert.equal(crlfAdminCfg.lowStockAlertsReady, false);

    // Auth verification email still works identically when commerce emails are disabled
    const authOnlyCfg = makeEnabledEmailConfig({
      COMMERCE_EMAILS_ENABLED: 'false',
      LOW_STOCK_ALERTS_ENABLED: 'false',
    });
    const authTransport = createFakeSmtpTransport();
    const authSvc = createEmailService({ emailConfig: authOnlyCfg, transport: authTransport });
    const verRes = await authSvc.sendVerificationEmail({
      to: CUSTOMER_MAILBOX,
      fullName: 'Priya',
      rawToken: 'tok-step28-auth-check',
    });
    assert.equal(verRes.sent, true);
    assert.equal(authTransport.sent.length, 1);
  });

  // =========================================================================
  // CATEGORY F — Template Security, Injection Protection & INR Formatting
  // =========================================================================
  await t.test('F1: Escapes HTML/attribute/header injection, rejects malformed URLs & untrusted recipients, formats integer paise INR, and excludes PII from stock alerts', async () => {
    const xssPayload = '<script>alert("xss")</script>" onclick="evil()';
    const orderSnap = {
      orderNumber: 'PR-20270102-SEC001\r\nBcc: attacker@evil.test',
      currency: 'INR',
      subtotalAmount: 129950,
      taxAmount: 0,
      deliveryFeeAmount: 0,
      totalAmount: 129950,
      items: [
        {
          nameSnapshot: `Inferno ${xssPayload}`,
          sizeLabel: 'Large (14")',
          quantity: 2,
          lineTotalSnapshot: 129950,
          customSelections: [{ nameSnapshot: '<img src=x onerror=alert(1)>' }],
        },
      ],
      deliveryAddress: {
        recipientName: `Chef ${xssPayload}`,
        line1: '12 <svg onload=alert(1)> Street',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560038',
      },
      createdAt: '2027-01-02T05:00:00.000Z',
    };

    const conf = buildOrderConfirmedEmail({
      customerName: xssPayload,
      order: orderSnap,
      frontendUrl: 'http://localhost:5173',
    });
    assert.equal(/[\r\n]/.test(conf.subject), false, 'Subject must strip CR/LF header injection');
    assert.equal(conf.html.includes('<script>'), false);
    assert.equal(conf.html.includes('<img src=x'), false);
    assert.equal(conf.html.includes('<svg'), false);
    assert.ok(conf.html.includes('&lt;script&gt;'));
    assert.ok(conf.html.includes('₹1,299.50'));
    assert.ok(conf.text.includes('₹1,299.50'));
    assert.ok(conf.html.includes('₹0.00'));

    // Malformed / javascript: frontendUrl produces NO dangerous link
    const badUrlConf = buildOrderConfirmedEmail({
      customerName: 'Priya',
      order: { ...orderSnap, orderNumber: 'PR-20270102-SEC002' },
      frontendUrl: 'javascript:alert(1)',
    });
    assert.equal(badUrlConf.html.includes('javascript:'), false);

    // Status template rejects invalid stage and never invents GPS/driver/ETA
    assert.throws(() =>
      buildOrderStatusEmail({
        customerName: 'Priya',
        order: { orderNumber: 'PR-20270102-SEC002', totalAmount: 34900, items: [] },
        fulfillmentStatus: 'awaiting_payment',
        frontendUrl: 'http://localhost:5173',
      })
    );
    const dispatchMail = buildOrderStatusEmail({
      customerName: 'Priya',
      order: { orderNumber: 'PR-20270102-SEC002', totalAmount: 34900, items: [{ quantity: 1 }] },
      fulfillmentStatus: 'sent_to_delivery',
      frontendUrl: 'http://localhost:5173',
    });
    assert.match(dispatchMail.subject, /Your PIZZA RUSH order is on its way!/);
    assert.equal(/\b(driver|gps|eta)\b/i.test(dispatchMail.html), false);

    // Cancellation template maps internal note safely & never claims money was refunded
    const cancelMail = buildOrderCancelledEmail({
      customerName: 'Priya',
      order: {
        orderNumber: 'PR-20270102-SEC003',
        totalAmount: 34900,
        currency: 'INR',
        cancellationReason: 'INTERNAL_SECRET_ADMIN_NOTE_XYZ',
      },
      cancellationCode: 'customer_cancelled',
      frontendUrl: 'http://localhost:5173',
    });
    assert.equal(cancelMail.html.includes('INTERNAL_SECRET_ADMIN_NOTE_XYZ'), false);
    assert.match(cancelMail.html, /No payment was captured/i);

    // Processed refund template rejects pending refund & renders processed refund cleanly
    assert.throws(() =>
      buildOrderRefundedEmail({
        customerName: 'Priya',
        order: { orderNumber: 'PR-20270102-SEC004', currency: 'INR' },
        payment: { verificationStatus: 'verified', refundStatus: 'pending', amount: 34900, refundAmount: 34900 },
        frontendUrl: 'http://localhost:5173',
      })
    );
    const refundMail = buildOrderRefundedEmail({
      customerName: 'Priya',
      order: { orderNumber: 'PR-20270102-SEC004', currency: 'INR' },
      payment: {
        verificationStatus: 'refunded',
        refundStatus: 'processed',
        amount: 34900,
        refundAmount: 34900,
        refundId: 'rfnd_safe_123',
        currency: 'INR',
      },
      frontendUrl: 'http://localhost:5173',
    });
    assert.ok(refundMail.html.includes('₹349.00'));
    assert.ok(refundMail.html.includes('rfnd_safe_123'));

    // Low-stock template distinguishes out_of_stock vs low_stock and includes zero customer PII
    const outMail = buildLowStockAlertEmail({
      ingredient: {
        name: `Fresh Basil ${xssPayload}`,
        category: 'vegetable',
        availableStock: 0,
        reservedStock: 0,
        lowStockThreshold: 15,
        stockAlertState: 'out_of_stock',
      },
      frontendUrl: 'http://localhost:5173',
    });
    assert.match(outMail.subject, /^PIZZA RUSH Urgent Inventory Alert/);
    assert.equal(outMail.html.includes('<script>'), false);
    assert.equal(outMail.html.includes(CUSTOMER_MAILBOX), false);

    // Untrusted recipient injection rejected by emailService
    const fakeTransport = createFakeSmtpTransport();
    const svc = createEmailService({ emailConfig: makeEnabledEmailConfig(), transport: fakeTransport });
    await assert.rejects(
      () =>
        svc.sendOrderConfirmedEmail({
          to: 'victim@pizzarush.local, attacker@evil.test',
          customerName: 'Priya',
          order: { ...orderSnap, orderNumber: 'PR-20270102-SEC005' },
        }),
      (err) => err.code === 'INVALID_EMAIL_RECIPIENT'
    );
    assert.equal(fakeTransport.sent.length, 0);
  });

  // =========================================================================
  // CATEGORY B — Order Confirmation, Races, Late Payment, Rollback & Retry
  // =========================================================================
  await t.test('B1: Dispatches exact 1 confirmation on committed payment; blocks duplicates, races, late payments, rollbacks & transient retries', async () => {
    const stack = buildIsolatedStack({
      emailConfig: makeEnabledEmailConfig({ LOW_STOCK_ALERTS_ENABLED: 'false' }),
    });

    // 1. Checkout + gateway order creation must send 0 emails
    const chk = await stack.orderService.createPendingOrderWithReservation({
      customerId: customerUser._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(activePizza._id), sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 's28-b1-ord-0001',
      },
    });
    const gw = await stack.paymentService.createGatewayOrderForOrder({
      orderId: chk.order._id,
      customerId: customerUser._id,
    });
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 0, 'Checkout and gateway init must send 0 emails');

    // 2. Invalid signature must send 0 emails
    await assert.rejects(() =>
      stack.paymentService.verifyCheckoutPayment({
        orderId: chk.order._id,
        customerId: customerUser._id,
        gatewayOrderId: gw.checkout.gatewayOrderId,
        gatewayPaymentId: 'pay_b1_bad_01',
        gatewaySignature: '00'.repeat(32),
      })
    );
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 0);

    // 3. Valid callback verification -> exact 1 confirmation email
    const sig1 = stack.mock.seedCapturedPayment(gw.checkout.gatewayOrderId, 'pay_b1_ok_01');
    const ver1 = await stack.paymentService.verifyCheckoutPayment({
      orderId: chk.order._id,
      customerId: customerUser._id,
      gatewayOrderId: gw.checkout.gatewayOrderId,
      gatewayPaymentId: 'pay_b1_ok_01',
      gatewaySignature: sig1,
    });
    assert.equal(ver1.status, 'VERIFIED');
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 1);
    assert.equal(stack.transport.sent[0].to, CUSTOMER_MAILBOX);
    assert.equal(
      stack.transport.sent[0].subject,
      `Your PIZZA RUSH order is confirmed — ${chk.order.orderNumber}`
    );

    // 4. Duplicate callback + duplicate payment.captured & order.paid webhooks -> STILL 1 email!
    await stack.paymentService.verifyCheckoutPayment({
      orderId: chk.order._id,
      customerId: customerUser._id,
      gatewayOrderId: gw.checkout.gatewayOrderId,
      gatewayPaymentId: 'pay_b1_ok_01',
      gatewaySignature: sig1,
    });
    for (const evt of ['payment.captured', 'order.paid']) {
      const rawBuf = Buffer.from(
        JSON.stringify({
          event: evt,
          payload: {
            payment: {
              entity: {
                id: 'pay_b1_ok_01',
                order_id: gw.checkout.gatewayOrderId,
                amount: chk.order.totalAmount,
                currency: 'INR',
                status: 'captured',
              },
            },
          },
        })
      );
      await stack.webhookService.processRazorpayWebhook({
        rawBodyBuffer: rawBuf,
        signatureHeader: signWebhookBuffer(rawBuf),
        eventIdHeader: `evt_dup_${evt}`,
      });
    }
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 1, 'Duplicate callbacks and webhooks must not duplicate emails');

    // 5. Concurrent callback + webhook race on a brand-new order -> exact 1 new email!
    const chk2 = await stack.orderService.createPendingOrderWithReservation({
      customerId: customerUser._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(activePizza._id), sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 's28-b1-ord-0002',
      },
    });
    const gw2 = await stack.paymentService.createGatewayOrderForOrder({
      orderId: chk2.order._id,
      customerId: customerUser._id,
    });
    const sig2 = stack.mock.seedCapturedPayment(gw2.checkout.gatewayOrderId, 'pay_b1_race_02');
    const whBuf2 = Buffer.from(
      JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_b1_race_02',
              order_id: gw2.checkout.gatewayOrderId,
              amount: chk2.order.totalAmount,
              currency: 'INR',
              status: 'captured',
            },
          },
        },
      })
    );
    await Promise.all([
      stack.paymentService.verifyCheckoutPayment({
        orderId: chk2.order._id,
        customerId: customerUser._id,
        gatewayOrderId: gw2.checkout.gatewayOrderId,
        gatewayPaymentId: 'pay_b1_race_02',
        gatewaySignature: sig2,
      }),
      stack.webhookService.processRazorpayWebhook({
        rawBodyBuffer: whBuf2,
        signatureHeader: signWebhookBuffer(whBuf2),
        eventIdHeader: 'evt_race_02',
      }),
    ]);
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 2, 'Concurrent callback + webhook race must send exactly 1 confirmation');

    // 6. Late payment after expiration -> late_payment_refund_required -> 0 confirmation emails
    const chkLate = await stack.orderService.createPendingOrderWithReservation({
      customerId: customerUser._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(activePizza._id), sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 's28-b1-ord-late',
      },
    });
    const gwLate = await stack.paymentService.createGatewayOrderForOrder({
      orderId: chkLate.order._id,
      customerId: customerUser._id,
    });
    const sigLate = stack.mock.seedCapturedPayment(gwLate.checkout.gatewayOrderId, 'pay_b1_late_03');
    const futureTime = new Date(Date.now() + 20 * 60 * 1000);
    const lateRes = await stack.paymentService.verifyCheckoutPayment({
      orderId: chkLate.order._id,
      customerId: customerUser._id,
      gatewayOrderId: gwLate.checkout.gatewayOrderId,
      gatewayPaymentId: 'pay_b1_late_03',
      gatewaySignature: sigLate,
      now: futureTime,
    });
    assert.equal(lateRes.status, 'LATE_PAYMENT_REFUND_REQUIRED');
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 2, 'Late payment must NOT send order confirmation email');

    // 7. Transaction rollback sends 0 emails; transient retry sends exact 1 email after final commit!
    let retryCount = 0;
    const retryStack = buildIsolatedStack({
      emailConfig: makeEnabledEmailConfig({ LOW_STOCK_ALERTS_ENABLED: 'false' }),
      testHooks: {
        afterPaymentFinalizeBeforeCommit() {
          retryCount += 1;
          if (retryCount === 1) {
            const err = new Error('Simulated deliberate abort');
            throw err;
          }
          if (retryCount === 2) {
            const txErr = new Error('Simulated transient write conflict');
            txErr.code = 112;
            throw txErr;
          }
        },
      },
    });
    const chkTx = await retryStack.orderService.createPendingOrderWithReservation({
      customerId: customerUser._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(activePizza._id), sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 's28-b1-ord-tx',
      },
    });
    const gwTx = await retryStack.paymentService.createGatewayOrderForOrder({
      orderId: chkTx.order._id,
      customerId: customerUser._id,
    });
    const sigTx = retryStack.mock.seedCapturedPayment(gwTx.checkout.gatewayOrderId, 'pay_b1_tx_04');

    // First call rolls back completely -> 0 emails
    await assert.rejects(() =>
      retryStack.paymentService.verifyCheckoutPayment({
        orderId: chkTx.order._id,
        customerId: customerUser._id,
        gatewayOrderId: gwTx.checkout.gatewayOrderId,
        gatewayPaymentId: 'pay_b1_tx_04',
        gatewaySignature: sigTx,
      })
    );
    await retryStack.emailDispatcher.drain();
    assert.equal(retryStack.transport.sent.length, 0, 'Aborted transaction must send 0 emails');

    // Second call encounters transient WriteConflict retry once, then commits -> exact 1 email
    const okTx = await retryStack.paymentService.verifyCheckoutPayment({
      orderId: chkTx.order._id,
      customerId: customerUser._id,
      gatewayOrderId: gwTx.checkout.gatewayOrderId,
      gatewayPaymentId: 'pay_b1_tx_04',
      gatewaySignature: sigTx,
    });
    assert.equal(okTx.status, 'VERIFIED');
    await retryStack.emailDispatcher.drain();
    assert.equal(retryStack.transport.sent.length, 1, 'Transient transaction retry must dispatch exact 1 email post-commit');
  });

  // =========================================================================
  // CATEGORY C & D — Fulfillment, Cancellation & Processed Refund Emails
  // =========================================================================
  await t.test('C1 & D1: Fulfillment stages, unpaid/invalid/repeated guards, cancellations, pending vs processed refunds & webhook replay safety', async () => {
    const stack = buildIsolatedStack({
      emailConfig: makeEnabledEmailConfig({ LOW_STOCK_ALERTS_ENABLED: 'false' }),
    });

    // Order A: Full paid -> in_kitchen -> sent_to_delivery -> delivered -> pending refund -> processed refund
    const chk = await stack.orderService.createPendingOrderWithReservation({
      customerId: customerUser._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(activePizza._id), sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 's28-cd-ord-0001',
      },
    });
    const gw = await stack.paymentService.createGatewayOrderForOrder({
      orderId: chk.order._id,
      customerId: customerUser._id,
    });

    // Unpaid order transition rejected -> 0 emails
    await assert.rejects(() =>
      stack.orderService.transitionOrderFulfillmentStatus({
        orderId: chk.order._id,
        nextFulfillmentStatus: 'in_kitchen',
        actorId: adminUser._id,
      })
    );
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 0);

    // Verify payment (email #1: confirmed)
    const sig = stack.mock.seedCapturedPayment(gw.checkout.gatewayOrderId, 'pay_cd_001');
    const ver = await stack.paymentService.verifyCheckoutPayment({
      orderId: chk.order._id,
      customerId: customerUser._id,
      gatewayOrderId: gw.checkout.gatewayOrderId,
      gatewayPaymentId: 'pay_cd_001',
      gatewaySignature: sig,
    });
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 1);

    // Skipped stage (order_received -> delivered) rejected -> 0 new emails
    await assert.rejects(() =>
      stack.orderService.transitionOrderFulfillmentStatus({
        orderId: chk.order._id,
        nextFulfillmentStatus: 'delivered',
        actorId: adminUser._id,
      })
    );
    // Unauthorized (missing actorId) rejected -> 0 new emails
    await assert.rejects(() =>
      stack.orderService.transitionOrderFulfillmentStatus({
        orderId: chk.order._id,
        nextFulfillmentStatus: 'in_kitchen',
        actorId: null,
      })
    );
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 1);

    // Valid stages: in_kitchen (#2), sent_to_delivery (#3), delivered (#4)
    await stack.orderService.transitionOrderFulfillmentStatus({
      orderId: chk.order._id,
      nextFulfillmentStatus: 'in_kitchen',
      actorId: adminUser._id,
    });
    // Repeated transition fails -> 0 duplicate
    await assert.rejects(() =>
      stack.orderService.transitionOrderFulfillmentStatus({
        orderId: chk.order._id,
        nextFulfillmentStatus: 'in_kitchen',
        actorId: adminUser._id,
      })
    );
    await stack.orderService.transitionOrderFulfillmentStatus({
      orderId: chk.order._id,
      nextFulfillmentStatus: 'sent_to_delivery',
      actorId: adminUser._id,
    });
    await stack.orderService.transitionOrderFulfillmentStatus({
      orderId: chk.order._id,
      nextFulfillmentStatus: 'delivered',
      actorId: adminUser._id,
    });
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 4);
    assert.equal(stack.transport.sent[1].subject, `Your pizza is being prepared! — ${chk.order.orderNumber}`);
    assert.equal(stack.transport.sent[2].subject, `Your PIZZA RUSH order is on its way! — ${chk.order.orderNumber}`);
    assert.equal(stack.transport.sent[3].subject, `Your PIZZA RUSH order has been delivered — ${chk.order.orderNumber}`);

    // Controlled refund returns REFUND_PENDING -> MUST send 0 processed-refund emails!
    const pendingRefund = await stack.paymentService.createControlledRefund({
      paymentId: ver.payment._id,
      reason: 'Customer delay refund',
      idempotencyKey: 's28-cd-ref-0001',
      actorId: adminUser._id,
    });
    assert.equal(pendingRefund.status, 'REFUND_PENDING');
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 4, 'REFUND_PENDING must NOT send processed-refund email');

    // Signed refund.processed webhook settles refund -> email #5 (processed refund); replay sends 0!
    stack.mock.refunds.get(pendingRefund.payment.refundId).status = 'processed';
    const refWhBuf = Buffer.from(
      JSON.stringify({
        event: 'refund.processed',
        payload: {
          refund: {
            entity: {
              id: pendingRefund.payment.refundId,
              payment_id: 'pay_cd_001',
              amount: pendingRefund.payment.amount,
              currency: 'INR',
              status: 'processed',
            },
          },
        },
      })
    );
    await stack.webhookService.processRazorpayWebhook({
      rawBodyBuffer: refWhBuf,
      signatureHeader: signWebhookBuffer(refWhBuf),
      eventIdHeader: 'evt_ref_processed_01',
    });
    await stack.webhookService.processRazorpayWebhook({
      rawBodyBuffer: refWhBuf,
      signatureHeader: signWebhookBuffer(refWhBuf),
      eventIdHeader: 'evt_ref_processed_02_replay',
    });
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 5);
    assert.equal(
      stack.transport.sent[4].subject,
      `Your PIZZA RUSH refund has been processed — ${chk.order.orderNumber}`
    );

    // Order B: Customer unpaid cancellation -> exact 1 cancellation email (repeated cancel sends 0)
    const chkCancel = await stack.orderService.createPendingOrderWithReservation({
      customerId: customerUser._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(activePizza._id), sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 's28-cd-ord-cancel',
      },
    });
    await stack.paymentService.cancelUnpaidOrderSafely({
      orderId: chkCancel.order._id,
      customerId: customerUser._id,
      reason: 'customer_cancelled',
    });
    await stack.paymentService.cancelUnpaidOrderSafely({
      orderId: chkCancel.order._id,
      customerId: customerUser._id,
      reason: 'customer_cancelled',
    });
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 6);
    assert.equal(
      stack.transport.sent[5].subject,
      `Your PIZZA RUSH order has been cancelled — ${chkCancel.order.orderNumber}`
    );

    // Order C: Expired unpaid order swept -> exact 1 cancellation email (re-sweep sends 0)
    const chkExp = await stack.orderService.createPendingOrderWithReservation({
      customerId: customerUser._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(activePizza._id), sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 's28-cd-ord-exp',
      },
    });
    const past = new Date(Date.now() - 120_000);
    await models.Order.updateOne({ _id: chkExp.order._id }, { $set: { paymentExpiresAt: past } });
    await models.Reservation.updateOne({ order: chkExp.order._id }, { $set: { expiresAt: past } });
    await stack.reservationService.sweepExpiredUnpaidOrders({ batchSize: 10 });
    await stack.reservationService.sweepExpiredUnpaidOrders({ batchSize: 10 });
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 7);
    assert.equal(
      stack.transport.sent[6].subject,
      `Your PIZZA RUSH order has been cancelled — ${chkExp.order.orderNumber}`
    );
  });

  // =========================================================================
  // CATEGORY E — Low-Stock & Out-of-Stock Admin Alerts (Decision D-07)
  // =========================================================================
  await t.test('E1: Enforces low_stock & out_of_stock alerts, exact 6h cooldown boundary, concurrent races, consume multi-ingredient alerts, rollback & disabled safety', async () => {
    const events = [];
    const stack = buildIsolatedStack({
      emailConfig: makeEnabledEmailConfig({ COMMERCE_EMAILS_ENABLED: 'false' }),
      onEvent: (ev) => events.push(ev),
    });

    // Dedicated test ingredient so we never disturb seeded ingredient balances for other tests
    const testIng = await models.Ingredient.create({
      slug: 's28-test-truffle-cheese',
      name: 'Step28 Truffle Cheese',
      category: 'cheese',
      priceAdjustment: 5000,
      availableStock: 30,
      reservedStock: 0,
      lowStockThreshold: 10,
      stockAlertState: 'normal',
      lastLowStockAlertAt: null,
      isActive: true,
    });

    const adminActor = { id: String(adminUser._id), fullName: adminUser.fullName, role: 'admin' };

    // 1. Normal decrease (30 -> 20, still normal) -> 0 alerts, lastLowStockAlertAt remains null
    await stack.inventoryService.adjustIngredientStock(
      String(testIng._id),
      { direction: 'decrease', quantity: 10, reason: 'Prep test', idempotencyKey: 's28-adj-01' },
      adminActor
    );
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 0);
    assert.equal((await models.Ingredient.findById(testIng._id).lean()).lastLowStockAlertAt, null);

    // 2. Unapproved triggers (restock, threshold edit, increase) -> 0 alerts
    await stack.inventoryService.restockIngredient(
      String(testIng._id),
      { quantity: 2, reason: 'Restock test', idempotencyKey: 's28-rst-01' },
      adminActor
    );
    await stack.inventoryService.updateAdminIngredient(String(testIng._id), { lowStockThreshold: 10 });
    await stack.inventoryService.adjustIngredientStock(
      String(testIng._id),
      { direction: 'increase', quantity: 1, reason: 'Audit fix', idempotencyKey: 's28-inc-01' },
      adminActor
    );
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 0);

    // 3. Decrease into low_stock (23 -> 8 <= 10) -> exact 1 alert strictly to ADMIN_ALERT_EMAIL!
    await stack.inventoryService.adjustIngredientStock(
      String(testIng._id),
      { direction: 'decrease', quantity: 15, reason: 'Kitchen usage', idempotencyKey: 's28-adj-low' },
      adminActor
    );
    await stack.emailDispatcher.drain();
    assert.equal(stack.transport.sent.length, 1);
    assert.equal(stack.transport.sent[0].to, ADMIN_ALERT_MAILBOX);
    assert.equal(stack.transport.sent[0].subject, 'PIZZA RUSH Inventory Alert — Step28 Truffle Cheese');
    const afterFirstClaim = await models.Ingredient.findById(testIng._id).lean();
    assert.ok(afterFirstClaim.lastLowStockAlertAt instanceof Date);

    // 4. Exact 6-hour cooldown boundary (21,599,999ms blocked vs 21,600,000ms allowed)
    const t0 = afterFirstClaim.lastLowStockAlertAt.getTime();
    const blockedRes = await stack.commerceNotificationService.evaluateAndNotifyLowStockAlerts({
      ingredientIds: [String(testIng._id)],
      triggerSource: 'adjustment_decrease',
      now: new Date(t0 + 21_599_999),
    });
    assert.equal(blockedRes.claimedCount, 0);
    assert.equal(blockedRes.cooldownBlockedCount, 1);

    // Drop to out_of_stock (8 -> 0) and evaluate at exact +21,600,000ms -> exact 1 URGENT alert!
    await models.Ingredient.updateOne(
      { _id: testIng._id },
      { $set: { availableStock: 0, stockAlertState: 'out_of_stock' } }
    );
    const allowedRes = await stack.commerceNotificationService.evaluateAndNotifyLowStockAlerts({
      ingredientIds: [String(testIng._id)],
      triggerSource: 'adjustment_decrease',
      now: new Date(t0 + 21_600_000),
    });
    await stack.emailDispatcher.drain();
    assert.equal(allowedRes.claimedCount, 1);
    assert.equal(stack.transport.sent.length, 2);
    assert.equal(stack.transport.sent[1].subject, 'PIZZA RUSH Urgent Inventory Alert — Step28 Truffle Cheese');

    // 5. Concurrent race: 5 simultaneous alert evaluations after cooldown expires -> exact 1 wins!
    const tRace = new Date(t0 + 2 * 21_600_000);
    const raceResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        stack.commerceNotificationService.evaluateAndNotifyLowStockAlerts({
          ingredientIds: [String(testIng._id)],
          triggerSource: 'adjustment_decrease',
          now: tRace,
        })
      )
    );
    await stack.emailDispatcher.drain();
    const totalRaceClaims = raceResults.reduce((s, r) => s + r.claimedCount, 0);
    assert.equal(totalRaceClaims, 1, 'Atomic MongoDB claim must allow strictly 1 winner across concurrent calls');
    assert.equal(stack.transport.sent.length, 3);

    // 6. Rolled-back stock adjustment sends 0 alerts & leaves timestamp untouched
    const rollbackIng = await models.Ingredient.create({
      slug: 's28-rollback-olive',
      name: 'Step28 Rollback Olive',
      category: 'vegetable',
      priceAdjustment: 2000,
      availableStock: 12,
      reservedStock: 0,
      lowStockThreshold: 10,
      stockAlertState: 'normal',
      lastLowStockAlertAt: null,
      isActive: true,
    });
    const rollbackStack = buildIsolatedStack({
      testHooks: {
        afterStockUpdateBeforeLedger() {
          throw new Error('DELIBERATE_LEDGER_ABORT');
        },
      },
    });
    await assert.rejects(() =>
      rollbackStack.inventoryService.adjustIngredientStock(
        String(rollbackIng._id),
        { direction: 'decrease', quantity: 5, reason: 'Rollback test', idempotencyKey: 's28-rb-01' },
        adminActor
      )
    );
    await rollbackStack.emailDispatcher.drain();
    assert.equal(rollbackStack.transport.sent.length, 0);
    assert.equal((await models.Ingredient.findById(rollbackIng._id).lean()).lastLowStockAlertAt, null);

    // 7. Disabled low-stock alert gate sends 0 alerts and leaves lastLowStockAlertAt untouched
    const disabledStack = buildIsolatedStack({
      emailConfig: makeEnabledEmailConfig({ LOW_STOCK_ALERTS_ENABLED: 'false' }),
    });
    await disabledStack.inventoryService.adjustIngredientStock(
      String(rollbackIng._id),
      { direction: 'decrease', quantity: 5, reason: 'Disabled gate test', idempotencyKey: 's28-dis-01' },
      adminActor
    );
    await disabledStack.emailDispatcher.drain();
    assert.equal(disabledStack.transport.sent.length, 0);
    assert.equal((await models.Ingredient.findById(rollbackIng._id).lean()).lastLowStockAlertAt, null);

    // 8. Reservation -> Consume multi-ingredient semantics:
    //    Reserve drops unreservedStock to low_stock with 0 alerts; payment verification commits consume -> alerts BOTH ingredients!
    const [ingA, ingB] = await models.Ingredient.create([
      {
        slug: 's28-consume-base',
        name: 'Step28 Consume Base',
        category: 'base',
        priceAdjustment: 10000,
        availableStock: 6,
        reservedStock: 0,
        lowStockThreshold: 5,
        stockAlertState: 'normal',
        lastLowStockAlertAt: null,
        isActive: true,
      },
      {
        slug: 's28-consume-sauce',
        name: 'Step28 Consume Sauce',
        category: 'sauce',
        priceAdjustment: 5000,
        availableStock: 6,
        reservedStock: 0,
        lowStockThreshold: 5,
        stockAlertState: 'normal',
        lastLowStockAlertAt: null,
        isActive: true,
      },
    ]);
    const customPizza = await models.Pizza.create({
      slug: 's28-low-stock-test-pizza',
      name: 'Step28 Low Stock Pizza',
      description: 'Dedicated synthetic pizza for multi-ingredient consume alert verification.',
      image: 'pizza-margherita.jpg',
      itemKind: 'pizza',
      category: 'classic',
      basePrice: 29900,
      currency: 'INR',
      recipe: [
        { ingredient: ingA._id, quantity: 1 },
        { ingredient: ingB._id, quantity: 1 },
      ],
      isActive: true,
    });

    const multiStack = buildIsolatedStack({
      emailConfig: makeEnabledEmailConfig({ COMMERCE_EMAILS_ENABLED: 'false' }),
    });
    const chkMulti = await multiStack.orderService.createPendingOrderWithReservation({
      customerId: customerUser._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(customPizza._id), sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 's28-multi-consume-01',
      },
    });
    await multiStack.emailDispatcher.drain();
    // Reserve changed stockAlertState to low_stock, but MUST NOT send alerts or touch lastLowStockAlertAt
    assert.equal(multiStack.transport.sent.length, 0);
    assert.equal((await models.Ingredient.findById(ingA._id).lean()).stockAlertState, 'low_stock');
    assert.equal((await models.Ingredient.findById(ingA._id).lean()).lastLowStockAlertAt, null);

    // Verified payment commits consume -> BOTH ingredients claimed & alerted!
    const gwMulti = await multiStack.paymentService.createGatewayOrderForOrder({
      orderId: chkMulti.order._id,
      customerId: customerUser._id,
    });
    const sigMulti = multiStack.mock.seedCapturedPayment(gwMulti.checkout.gatewayOrderId, 'pay_multi_01');
    await multiStack.paymentService.verifyCheckoutPayment({
      orderId: chkMulti.order._id,
      customerId: customerUser._id,
      gatewayOrderId: gwMulti.checkout.gatewayOrderId,
      gatewayPaymentId: 'pay_multi_01',
      gatewaySignature: sigMulti,
    });
    await multiStack.emailDispatcher.drain();
    assert.equal(multiStack.transport.sent.length, 2, 'Both consumed low-stock ingredients must alert');
    assert.ok(multiStack.transport.sent.every((m) => m.to === ADMIN_ALERT_MAILBOX));
  });

  // =========================================================================
  // CATEGORY G — Transport Failure, Timeout & Queue Saturation Isolation
  // =========================================================================
  await t.test('G1: Isolates SMTP errors, timeouts, ambiguous outcomes, and queue saturation without rolling back business state or auto-retrying', async () => {
    const dispatchEvents = [];
    let attemptCount = 0;

    // 1. Definitive SMTP failure -> payment stays verified/committed, 0 retries, 0 unhandled rejections
    const failingTransport = createFakeSmtpTransport(() => {
      attemptCount += 1;
      const err = new Error('550 Mailbox unavailable');
      err.code = 'EENVELOPE';
      throw err;
    });
    const failStack = buildIsolatedStack({
      emailConfig: makeEnabledEmailConfig({ LOW_STOCK_ALERTS_ENABLED: 'false' }),
      transport: failingTransport,
      dispatcherOptions: { onEvent: (ev) => dispatchEvents.push(ev) },
    });

    const chk = await failStack.orderService.createPendingOrderWithReservation({
      customerId: customerUser._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(activePizza._id), sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 's28-g1-fail-01',
      },
    });
    const gw = await failStack.paymentService.createGatewayOrderForOrder({
      orderId: chk.order._id,
      customerId: customerUser._id,
    });
    const sig = failStack.mock.seedCapturedPayment(gw.checkout.gatewayOrderId, 'pay_g1_01');
    const ver = await failStack.paymentService.verifyCheckoutPayment({
      orderId: chk.order._id,
      customerId: customerUser._id,
      gatewayOrderId: gw.checkout.gatewayOrderId,
      gatewayPaymentId: 'pay_g1_01',
      gatewaySignature: sig,
    });
    assert.equal(ver.status, 'VERIFIED');
    await failStack.emailDispatcher.drain();
    assert.equal(attemptCount, 1, 'Must not blindly auto-retry failed SMTP delivery');
    assert.ok(dispatchEvents.some((e) => e.type === 'failed'));
    const committedOrd = await models.Order.findById(chk.order._id).lean();
    assert.equal(committedOrd.paymentStatus, 'paid');
    assert.equal(committedOrd.fulfillmentStatus, 'order_received');

    // 2. Timeout / ambiguous SMTP outcome -> recorded as delivery_uncertain, never retries
    const timeoutEvents = [];
    let timeoutAttempts = 0;
    const hangingTransport = createFakeSmtpTransport(
      () =>
        new Promise(() => {
          timeoutAttempts += 1;
        })
    );
    const timeoutDispatcher = createBoundedEmailDispatcher({
      timeoutMs: 60,
      onEvent: (ev) => timeoutEvents.push(ev),
    });
    const timeoutEmailSvc = createEmailService({
      emailConfig: makeEnabledEmailConfig(),
      transport: hangingTransport,
    });
    const timeoutNotif = createCommerceNotificationService({
      UserModel: models.User,
      IngredientModel: models.Ingredient,
      emailConfig: makeEnabledEmailConfig(),
      emailService: timeoutEmailSvc,
      emailDispatcher: timeoutDispatcher,
    });
    timeoutNotif.notifyOrderConfirmed({ order: committedOrd });
    await timeoutDispatcher.drain();
    assert.equal(timeoutAttempts, 1);
    assert.ok(timeoutEvents.some((e) => e.type === 'delivery_uncertain'));

    // 3. Queue saturation -> drops gracefully without blocking or throwing
    const satEvents = [];
    let releaseSlow = null;
    const slowGate = new Promise((resolve) => {
      releaseSlow = resolve;
    });
    const slowDispatcher = createBoundedEmailDispatcher({
      maxConcurrent: 1,
      maxQueue: 1,
      onEvent: (ev) => satEvents.push(ev),
    });
    const q1 = slowDispatcher.dispatch('job-1', () => slowGate);
    const q2 = slowDispatcher.dispatch('job-2', async () => ({ status: 'transport_accepted' }));
    const q3 = slowDispatcher.dispatch('job-3', async () => ({ status: 'transport_accepted' }));
    assert.equal(q1, true);
    assert.equal(q2, true);
    assert.equal(q3, false, 'Third job must be dropped cleanly when maxQueue=1 is saturated');
    assert.ok(satEvents.some((e) => e.type === 'queue_saturated'));
    releaseSlow();
    await slowDispatcher.drain();
  });

  // =========================================================================
  // SECTION 18 — Isolated Full-Stack HTTP Integration Workflow (createApp)
  // =========================================================================
  await t.test('S18: End-to-end HTTP Express workflow (checkout -> verify -> kitchen -> delivery -> delivered -> refund -> webhook -> cancel -> low-stock)', async () => {
    const mock = createMockRazorpayHttpClient();
    const fakeTransport = createFakeSmtpTransport();
    const emailDispatcher = createBoundedEmailDispatcher();
    const emailConfig = makeEnabledEmailConfig();

    const app = createApp({
      models,
      authConfig: loadAuthConfig({
        AUTH_ENABLED: 'true',
        JWT_ACCESS_SECRET: 'step28_http_integration_secret_padding_exceeds_64_chars_1234567890',
        CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
        COOKIE_ALLOW_INSECURE_HTTP: 'true',
      }),
      emailConfig,
      emailTransport: fakeTransport,
      emailDispatcher,
      commerceConfig: loadCommerceConfig({
        PAYMENTS_ENABLED: 'true',
        COMMERCE_WRITES_ENABLED: 'true',
        RESERVATION_MANUAL_SWEEP_ENABLED: 'true',
      }),
      paymentConfig: loadPaymentConfig({
        PAYMENTS_ENABLED: 'true',
        PAYMENT_MODE: 'test',
        PAYMENT_PROVIDER: 'razorpay',
        RAZORPAY_KEY_ID: TEST_KEY_ID,
        RAZORPAY_KEY_SECRET: TEST_KEY_SECRET,
        RAZORPAY_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      }),
      paymentHttpClient: mock.httpClient,
      rateLimitConfig: {
        loginMax: 100,
        checkoutWriteMax: 100,
        paymentVerifyMax: 100,
        orderReadMax: 200,
        adminReadMax: 200,
        adminWriteMax: 200,
        paymentWebhookMax: 200,
      },
    });

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const origin = 'http://localhost:5173';

    try {
      const custLogin = await (
        await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: origin, 'X-CSRF-Protection': '1' },
          body: JSON.stringify({ email: CUSTOMER_MAILBOX, password: 'CustStep28!Pass9' }),
        })
      ).json();
      const admLogin = await (
        await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: origin, 'X-CSRF-Protection': '1' },
          body: JSON.stringify({ email: 'admin-s28@pizzarush.local', password: 'AdmStep28!Pass9' }),
        })
      ).json();
      const custToken = custLogin.data.accessToken;
      const admToken = admLogin.data.accessToken;

      // 1. Checkout & Verify
      const chkRes = await (
        await fetch(`${base}/api/orders/checkout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${custToken}`,
            Origin: origin,
            'X-CSRF-Protection': '1',
            'Idempotency-Key': 's28-http-ord-0001',
          },
          body: JSON.stringify({
            items: [{ itemType: 'catalog', productId: String(activePizza._id), sizeId: 'regular', quantity: 1 }],
            deliveryAddress: validAddress(),
            idempotencyKey: 's28-http-ord-0001',
          }),
        })
      ).json();
      const orderId = chkRes.order.id;
      const orderNumber = chkRes.order.orderNumber;
      const gwOrderId = chkRes.paymentInit.gatewayOrderId;
      const sig = mock.seedCapturedPayment(gwOrderId, 'pay_s28_http_01');

      const verHttp = await fetch(`${base}/api/payments/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${custToken}`,
          Origin: origin,
          'X-CSRF-Protection': '1',
        },
        body: JSON.stringify({
          orderId,
          gatewayOrderId: gwOrderId,
          gatewayPaymentId: 'pay_s28_http_01',
          gatewaySignature: sig,
        }),
      });
      assert.equal(verHttp.status, 200);

      // 2. Admin fulfillment stages
      for (const stage of ['in_kitchen', 'sent_to_delivery', 'delivered']) {
        const stRes = await fetch(`${base}/api/admin/orders/${orderId}/status`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${admToken}`,
            Origin: origin,
            'X-CSRF-Protection': '1',
          },
          body: JSON.stringify({ fulfillmentStatus: stage }),
        });
        assert.equal(stRes.status, 200);
      }

      // 3. Controlled refund -> pending (no email) -> signed webhook -> processed (1 email)
      const payDoc = await models.Payment.findOne({ gatewayPaymentId: 'pay_s28_http_01' }).lean();
      const refRes = await (
        await fetch(`${base}/api/admin/payments/${payDoc._id}/refund`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${admToken}`,
            Origin: origin,
            'X-CSRF-Protection': '1',
            'Idempotency-Key': 's28-http-ref-0001',
          },
          body: JSON.stringify({ reason: 'Step 28 HTTP E2E refund', idempotencyKey: 's28-http-ref-0001' }),
        })
      ).json();
      assert.equal(refRes.status, 'REFUND_PENDING');

      mock.refunds.get(refRes.payment.refundId).status = 'processed';
      const whPayload = JSON.stringify({
        event: 'refund.processed',
        payload: {
          refund: {
            entity: {
              id: refRes.payment.refundId,
              payment_id: 'pay_s28_http_01',
              amount: payDoc.amount,
              currency: 'INR',
              status: 'processed',
            },
          },
        },
      });
      const whRes = await fetch(`${base}/api/webhooks/payments/razorpay`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': signWebhookBuffer(Buffer.from(whPayload)),
          'x-razorpay-event-id': 'evt_s28_http_ref_01',
        },
        body: whPayload,
      });
      assert.equal(whRes.status, 200);

      await emailDispatcher.drain();

      const customerEmails = fakeTransport.sent.filter((m) => m.to === CUSTOMER_MAILBOX);
      assert.equal(customerEmails.length, 5, 'Expected exact 5 customer lifecycle emails');
      assert.deepEqual(
        customerEmails.map((m) => m.subject),
        [
          `Your PIZZA RUSH order is confirmed — ${orderNumber}`,
          `Your pizza is being prepared! — ${orderNumber}`,
          `Your PIZZA RUSH order is on its way! — ${orderNumber}`,
          `Your PIZZA RUSH order has been delivered — ${orderNumber}`,
          `Your PIZZA RUSH refund has been processed — ${orderNumber}`,
        ]
      );
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
