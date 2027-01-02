const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEMO_CUSTOMER_EMAIL,
  DEMO_ADMIN_EMAIL,
  startDemoServer,
} = require('../scripts/devDemoServer');

const ORIGIN = 'http://localhost:5173';

async function jsonFetch(baseUrl, method, path, { headers = {}, body = null } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Origin: ORIGIN,
      ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, json };
}

test('Educational Demo Server (npm run dev:demo) — boots isolated local RS, seeds catalog, runs simulated checkout + capture + mailbox capture with 0 external calls', async () => {
  const demo = await startDemoServer({ port: 0, quiet: true });
  const baseUrl = `http://127.0.0.1:${demo.port}`;

  try {
    // 1. Demo info clearly labels mock payments & zero Atlas connectivity
    const info = await jsonFetch(baseUrl, 'GET', '/api/demo/info');
    assert.equal(info.status, 200);
    assert.equal(info.json.liveAtlasConnected, false);
    assert.match(info.json.paymentGateway, /SIMULATED_MOCK_ONLY/i);

    // 2. Public catalog returns exact 8 active seeded products
    const catalog = await jsonFetch(baseUrl, 'GET', '/api/pizzas');
    assert.equal(catalog.status, 200);
    assert.equal(catalog.json.data.items.length, 8);
    const firstPizza = catalog.json.data.items.find((p) => p.itemKind === 'pizza');
    assert.ok(firstPizza);

    // 3. Demo customer & admin sign in cleanly
    const custLogin = await jsonFetch(baseUrl, 'POST', '/api/auth/login', {
      headers: { 'X-CSRF-Protection': '1' },
      body: { email: DEMO_CUSTOMER_EMAIL, password: 'DemoCustomer!2027' },
    });
    assert.equal(custLogin.status, 200);
    const custToken = custLogin.json.data.accessToken;

    const adminLogin = await jsonFetch(baseUrl, 'POST', '/api/auth/login', {
      headers: { 'X-CSRF-Protection': '1' },
      body: { email: DEMO_ADMIN_EMAIL, password: 'DemoAdmin!2027' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.data.accessToken;

    // 4. Customer places order -> simulates mock capture -> verifies payment
    const checkout = await jsonFetch(baseUrl, 'POST', '/api/orders/checkout', {
      headers: {
        Authorization: `Bearer ${custToken}`,
        'X-CSRF-Protection': '1',
        'Idempotency-Key': `demo-e2e-${Date.now()}`,
      },
      body: {
        items: [
          {
            itemType: 'catalog',
            productId: firstPizza.id,
            sizeId: 'regular',
            quantity: 1,
          },
        ],
        deliveryAddress: {
          recipientName: 'Demo Customer',
          phone: '+91 9000000001',
          line1: '10 Demo Street',
          city: 'Demo City',
          state: 'Demo State',
          postalCode: '560001',
          country: 'India',
        },
      },
    });
    assert.equal(checkout.status, 201);
    const orderId = checkout.json.order.id;
    const gatewayOrderId = checkout.json.paymentInit.gatewayOrderId;

    const sim = await jsonFetch(baseUrl, 'POST', '/api/demo/simulate-capture', {
      headers: { 'X-CSRF-Protection': '1' },
      body: { gatewayOrderId },
    });
    assert.equal(sim.status, 200);
    assert.equal(sim.json.simulated, true);

    const verify = await jsonFetch(baseUrl, 'POST', '/api/payments/verify', {
      headers: {
        Authorization: `Bearer ${custToken}`,
        'X-CSRF-Protection': '1',
      },
      body: {
        orderId,
        gatewayOrderId: sim.json.data.gatewayOrderId,
        gatewayPaymentId: sim.json.data.gatewayPaymentId,
        gatewaySignature: sim.json.data.gatewaySignature,
      },
    });
    assert.equal(verify.status, 200);
    assert.equal(verify.json.order.paymentStatus, 'paid');
    assert.equal(verify.json.order.fulfillmentStatus, 'order_received');

    // 5. Admin advances order to in_kitchen & local /dev/mailbox captures synthetic emails
    const statusUpdate = await jsonFetch(baseUrl, 'PATCH', `/api/admin/orders/${orderId}/status`, {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'X-CSRF-Protection': '1',
      },
      body: { fulfillmentStatus: 'in_kitchen', note: 'Demo kitchen firing.' },
    });
    assert.equal(statusUpdate.status, 200);
    assert.equal(statusUpdate.json.order.fulfillmentStatus, 'in_kitchen');

    // Allow async post-commit email capture to settle
    await new Promise((r) => setTimeout(r, 150));
    const mailbox = await jsonFetch(baseUrl, 'GET', '/dev/mailbox');
    assert.equal(mailbox.status, 200);
    assert.ok(mailbox.json.count >= 2);
  } finally {
    await demo.stop();
  }
});
