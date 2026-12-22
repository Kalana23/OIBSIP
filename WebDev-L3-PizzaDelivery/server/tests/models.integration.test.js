const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const mongoose = require('mongoose');

// Strict isolation guard: never load dotenv / server/.env and disable implicit collection/index ops.
mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const UserBase = require('../models/User');
const AuthTokenBase = require('../models/AuthToken');
const IngredientBase = require('../models/Ingredient');
const PizzaBase = require('../models/Pizza');
const OrderBase = require('../models/Order');
const PaymentBase = require('../models/Payment');
const StockMovementBase = require('../models/StockMovement');
const ReservationBase = require('../models/Reservation');

const REPLICA_SET_NAME = 'pizzaRushTestRS';
const TEST_DB_PREFIX = 'pizza_rush_test_';
const TEMP_DIR_PREFIX = 'pizza-rush-rs-test-';

function findLocalMongodExecutable() {
  if (process.env.MONGOD_PATH && fs.existsSync(process.env.MONGOD_PATH)) {
    return process.env.MONGOD_PATH;
  }

  const programFilesRoots = [
    path.join('C:', 'Program Files', 'MongoDB', 'Server'),
    path.join('C:', 'Program Files (x86)', 'MongoDB', 'Server'),
  ];

  for (const root of programFilesRoots) {
    if (!fs.existsSync(root)) continue;
    const versions = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();

    for (const ver of versions) {
      const candidate = path.join(root, ver, 'bin', 'mongod.exe');
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  throw new Error(
    'Isolated test blocker: local mongod executable not found. Refusing to fall back to Atlas or system service.'
  );
}

function getFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = address && typeof address === 'object' ? address.port : null;
      srv.close((closeErr) => {
        if (closeErr) return reject(closeErr);
        if (!port || port === 27017) {
          return reject(new Error('Failed to allocate a non-default localhost port.'));
        }
        return resolve(port);
      });
    });
  });
}

function assertStrictLocalTestUri(uri, expectedPort, expectedDbName) {
  if (typeof uri !== 'string' || !uri.startsWith('mongodb://')) {
    throw new Error('Rejected non-local or SRV URI for isolated integration tests.');
  }
  if (uri.startsWith('mongodb+srv://')) {
    throw new Error('mongodb+srv:// Atlas connections are strictly forbidden in integration tests.');
  }

  const parsed = new URL(uri);
  if (parsed.hostname !== '127.0.0.1') {
    throw new Error(`Rejected non-localhost host "${parsed.hostname}". Only 127.0.0.1 is permitted.`);
  }
  const portNum = Number(parsed.port);
  if (!Number.isInteger(portNum) || portNum === 27017 || portNum !== expectedPort) {
    throw new Error(`Rejected unsafe MongoDB port "${parsed.port}".`);
  }
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName.startsWith(TEST_DB_PREFIX) || dbName !== expectedDbName || dbName === 'pizza_rush') {
    throw new Error(`Rejected unsafe database name "${dbName}".`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForTcpPort(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for temporary mongod on 127.0.0.1:${port}.`));
        } else {
          setTimeout(attempt, 200);
        }
      });
    };
    attempt();
  });
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function buildDeliveryAddress() {
  return {
    recipientName: 'Test Customer',
    phone: '+91 9000000001',
    line1: '101 Fictional Lane',
    line2: 'Suite 4B',
    city: 'Testville',
    state: 'Karnataka',
    postalCode: '560001',
    country: 'India',
  };
}

let mongodProcess = null;
let tempDbPath = null;
let testPort = null;
let testDbName = null;
let testConn = null;
let Models = {};

async function stopTemporaryMongod() {
  if (testConn && testConn.readyState !== 0) {
    try {
      await testConn.close();
    } catch {
      // Proceed to process shutdown
    }
    testConn = null;
  }

  if (mongodProcess && mongodProcess.exitCode === null) {
    const proc = mongodProcess;
    const exitPromise = new Promise((resolve) => proc.once('exit', resolve));

    // Terminate only the temporary child PID spawned by this test suite.
    proc.kill('SIGTERM');
    await Promise.race([exitPromise, sleep(4000)]);

    if (proc.exitCode === null) {
      proc.kill('SIGKILL');
      await Promise.race([exitPromise, sleep(3000)]);
    }
    mongodProcess = null;
  }

  if (tempDbPath) {
    const resolvedTmp = path.resolve(os.tmpdir());
    const resolvedDir = path.resolve(tempDbPath);
    if (
      resolvedDir.startsWith(resolvedTmp) &&
      path.basename(resolvedDir).startsWith(TEMP_DIR_PREFIX) &&
      fs.existsSync(resolvedDir)
    ) {
      fs.rmSync(resolvedDir, { recursive: true, force: true });
    }
    tempDbPath = null;
  }
}

test.before(async () => {
  const mongodPath = findLocalMongodExecutable();
  testPort = await getFreeLocalPort();
  testDbName = `${TEST_DB_PREFIX}${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  tempDbPath = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_DIR_PREFIX));

  const mongodArgs = [
    '--replSet',
    REPLICA_SET_NAME,
    '--bind_ip',
    '127.0.0.1',
    '--port',
    String(testPort),
    '--dbpath',
    tempDbPath,
    '--setParameter',
    'ttlMonitorSleepSecs=1',
  ];

  const mongodStderr = [];
  mongodProcess = spawn(mongodPath, mongodArgs, {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  mongodProcess.stderr.on('data', (chunk) => {
    mongodStderr.push(chunk.toString());
  });

  const earlyExitPromise = new Promise((_, reject) => {
    mongodProcess.once('exit', (code) => {
      reject(
        new Error(
          `Temporary mongod exited early with code ${code}. ${mongodStderr.join('').slice(0, 400)}`
        )
      );
    });
  });

  await Promise.race([waitForTcpPort(testPort, 15000), earlyExitPromise]);

  const directUri = `mongodb://127.0.0.1:${testPort}/${testDbName}?directConnection=true`;
  assertStrictLocalTestUri(directUri, testPort, testDbName);

  // Initialize single-node replica set on the isolated temporary mongod instance.
  const initConn = await mongoose
    .createConnection(directUri, {
      serverSelectionTimeoutMS: 10000,
      autoCreate: false,
      autoIndex: false,
    })
    .asPromise();

  try {
    await initConn.db.admin().command({
      replSetInitiate: {
        _id: REPLICA_SET_NAME,
        members: [{ _id: 0, host: `127.0.0.1:${testPort}` }],
      },
    });

    const deadline = Date.now() + 15000;
    let isPrimary = false;
    while (Date.now() < deadline) {
      const hello = await initConn.db.admin().command({ hello: 1 });
      if (hello.isWritablePrimary && hello.setName === REPLICA_SET_NAME) {
        isPrimary = true;
        break;
      }
      await sleep(250);
    }
    if (!isPrimary) {
      throw new Error('Temporary replica set failed to elect a writable primary within 15s.');
    }
  } finally {
    await initConn.close();
  }

  const rsUri = `mongodb://127.0.0.1:${testPort}/${testDbName}?replicaSet=${REPLICA_SET_NAME}&directConnection=true`;
  assertStrictLocalTestUri(rsUri, testPort, testDbName);

  testConn = await mongoose
    .createConnection(rsUri, {
      serverSelectionTimeoutMS: 10000,
      autoCreate: false,
      autoIndex: false,
    })
    .asPromise();

  // Bind all 8 model schemas strictly onto the isolated test connection.
  Models = {
    User: testConn.model('User', UserBase.schema),
    AuthToken: testConn.model('AuthToken', AuthTokenBase.schema),
    Ingredient: testConn.model('Ingredient', IngredientBase.schema),
    Pizza: testConn.model('Pizza', PizzaBase.schema),
    Order: testConn.model('Order', OrderBase.schema),
    Payment: testConn.model('Payment', PaymentBase.schema),
    StockMovement: testConn.model('StockMovement', StockMovementBase.schema),
    Reservation: testConn.model('Reservation', ReservationBase.schema),
  };

  // Explicitly create collections and indexes only in the isolated test database.
  for (const Model of Object.values(Models)) {
    await Model.createCollection();
    await Model.syncIndexes();
  }
});

test.after(async () => {
  await stopTemporaryMongod();
});

test('Isolation safeguards: rejects non-local/Atlas/default URIs and runs on isolated local replica set', async () => {
  // Verify safeguard rejects Atlas SRV, remote hosts, port 27017, and production DB name
  assert.throws(() =>
    assertStrictLocalTestUri('mongodb+srv://user:pass@cluster0.example.mongodb.net/pizza_rush', testPort, testDbName)
  );
  assert.throws(() =>
    assertStrictLocalTestUri(`mongodb://192.168.1.5:${testPort}/${testDbName}`, testPort, testDbName)
  );
  assert.throws(() =>
    assertStrictLocalTestUri(`mongodb://127.0.0.1:27017/${testDbName}`, testPort, testDbName)
  );
  assert.throws(() =>
    assertStrictLocalTestUri(`mongodb://127.0.0.1:${testPort}/pizza_rush`, testPort, testDbName)
  );

  // Global mongoose default connection must remain disconnected
  assert.equal(mongoose.connection.readyState, 0);

  // Isolated connection must be primary of temporary local replica set
  const hello = await testConn.db.admin().command({ hello: 1 });
  assert.equal(hello.isWritablePrimary, true);
  assert.equal(hello.setName, REPLICA_SET_NAME);
  assert.equal(testConn.name, testDbName);
  assert.ok(testConn.name.startsWith(TEST_DB_PREFIX));
  assert.notEqual(testPort, 27017);
});

test('CRUD & relationships: Create, Read, Update, Delete across all 8 models with security field checks', async () => {
  const { User, AuthToken, Ingredient, Pizza, Order, Payment, StockMovement, Reservation } = Models;

  // 1. User CRUD + passwordHash protection
  const createdUser = await User.create({
    fullName: 'Fictional Tester',
    email: '  Fictional.Tester@Example.TEST  ',
    passwordHash: '$2b$12$fictionalhashvalueforintegrationtesting1234567890',
  });
  assert.equal(createdUser.email, 'fictional.tester@example.test');
  assert.equal(createdUser.role, 'customer');

  const queriedUser = await User.findById(createdUser._id);
  assert.equal(queriedUser.passwordHash, undefined);
  assert.equal('passwordHash' in queriedUser.toJSON(), false);

  const userWithHash = await User.findById(createdUser._id).select('+passwordHash');
  assert.ok(userWithHash.passwordHash);

  const updatedUser = await User.findByIdAndUpdate(
    createdUser._id,
    { isEmailVerified: true, emailVerifiedAt: new Date() },
    { returnDocument: 'after', runValidators: true }
  );
  assert.equal(updatedUser.isEmailVerified, true);

  // 2. AuthToken CRUD + tokenHash protection + User populate
  const createdToken = await AuthToken.create({
    user: createdUser._id,
    tokenHash: sha256Hex('fictional-email-verify-token'),
    purpose: 'email_verification',
    expiresAt: new Date(Date.now() + 3600_000),
  });
  const queriedToken = await AuthToken.findById(createdToken._id).populate('user');
  assert.equal(queriedToken.tokenHash, undefined);
  assert.equal(String(queriedToken.user._id), String(createdUser._id));

  const updatedToken = await AuthToken.findByIdAndUpdate(
    createdToken._id,
    { usedAt: new Date() },
    { returnDocument: 'after' }
  );
  assert.ok(updatedToken.usedAt instanceof Date);

  // 3. Ingredient CRUD
  const baseIng = await Ingredient.create({
    name: 'Hand-Tossed Classic',
    category: 'base',
    priceAdjustment: 0,
    availableStock: 40,
    reservedStock: 5,
    lowStockThreshold: 10,
  });
  const cheeseIng = await Ingredient.create({
    name: 'Fresh Mozzarella',
    category: 'cheese',
    priceAdjustment: 5000,
    availableStock: 30,
    reservedStock: 0,
    lowStockThreshold: 10,
  });
  const updatedIng = await Ingredient.findByIdAndUpdate(
    baseIng._id,
    { availableStock: 45 },
    { returnDocument: 'after', runValidators: true }
  );
  assert.equal(updatedIng.availableStock, 45);
  assert.equal(updatedIng.unreservedStock, 40);

  // 4. Pizza CRUD + recipe Ingredient populate
  const createdPizza = await Pizza.create({
    name: 'Fictional Margherita',
    description: 'Hand-tossed dough with mozzarella for test coverage.',
    image: '/images/test-margherita.jpg',
    recipe: [
      { ingredient: baseIng._id, quantity: 1 },
      { ingredient: cheeseIng._id, quantity: 2 },
    ],
    basePrice: 29900,
  });
  const queriedPizza = await Pizza.findById(createdPizza._id).populate('recipe.ingredient');
  assert.equal(queriedPizza.recipe.length, 2);
  assert.equal(queriedPizza.recipe[0].ingredient.name, 'Hand-Tossed Classic');

  const updatedPizza = await Pizza.findByIdAndUpdate(
    createdPizza._id,
    { basePrice: 31900 },
    { returnDocument: 'after', runValidators: true }
  );
  assert.equal(updatedPizza.basePrice, 31900);

  // 5. Order CRUD + snapshots + paid fulfillment transitions
  const createdOrder = await Order.create({
    orderNumber: 'PR-TEST-0001',
    customer: createdUser._id,
    items: [
      {
        itemType: 'catalog',
        pizza: createdPizza._id,
        nameSnapshot: createdPizza.name,
        basePriceSnapshot: 31900,
        customSelections: [
          {
            ingredient: cheeseIng._id,
            nameSnapshot: cheeseIng.name,
            categorySnapshot: cheeseIng.category,
            unitPriceSnapshot: 5000,
            quantity: 1,
          },
        ],
        quantity: 2,
        unitTotalSnapshot: 36900,
        lineTotalSnapshot: 73800,
      },
    ],
    deliveryAddress: buildDeliveryAddress(),
    subtotalAmount: 73800,
    taxAmount: 3690,
    deliveryFeeAmount: 4000,
    totalAmount: 81490,
  });
  assert.equal(createdOrder.paymentStatus, 'pending');
  assert.equal(createdOrder.fulfillmentStatus, 'awaiting_payment');

  createdOrder.paymentStatus = 'paid';
  createdOrder.fulfillmentStatus = 'order_received';
  createdOrder.statusHistory.push({
    fulfillmentStatus: 'order_received',
    paymentStatus: 'paid',
    changedBy: createdUser._id,
    note: 'Payment verified in test',
  });
  await createdOrder.save();

  const queriedOrder = await Order.findById(createdOrder._id)
    .populate('customer')
    .populate('items.pizza');
  assert.equal(queriedOrder.fulfillmentStatus, 'order_received');
  assert.equal(queriedOrder.customer.email, 'fictional.tester@example.test');
  assert.equal(queriedOrder.items[0].pizza.name, 'Fictional Margherita');

  // 6. Payment CRUD + Order populate
  const createdPayment = await Payment.create({
    order: createdOrder._id,
    gateway: 'razorpay',
    gatewayOrderId: 'order_crud_001',
    amount: 81490,
  });
  createdPayment.gatewayPaymentId = 'pay_crud_001';
  createdPayment.gatewaySignatureVerified = true;
  createdPayment.verificationStatus = 'verified';
  createdPayment.verifiedAt = new Date();
  await createdPayment.save();

  const queriedPayment = await Payment.findById(createdPayment._id).populate('order');
  assert.equal(queriedPayment.verificationStatus, 'verified');
  assert.equal(String(queriedPayment.order._id), String(createdOrder._id));

  // 7. StockMovement CRUD + populate
  const createdMovement = await StockMovement.create({
    ingredient: baseIng._id,
    order: createdOrder._id,
    movementType: 'reserve',
    quantity: 2,
    actor: createdUser._id,
    reason: 'CRUD test reservation movement',
    idempotencyKey: 'crud:reserve:order_001:base',
  });
  const queriedMovement = await StockMovement.findById(createdMovement._id)
    .populate('ingredient')
    .populate('order')
    .populate('actor');
  assert.equal(queriedMovement.ingredient.name, 'Hand-Tossed Classic');
  assert.equal(String(queriedMovement.order._id), String(createdOrder._id));
  assert.equal(String(queriedMovement.actor._id), String(createdUser._id));

  const updatedMovement = await StockMovement.findByIdAndUpdate(
    createdMovement._id,
    { reason: 'CRUD test reservation movement updated' },
    { returnDocument: 'after', runValidators: true }
  );
  assert.equal(updatedMovement.reason, 'CRUD test reservation movement updated');

  // 8. Reservation CRUD + populate
  const createdReservation = await Reservation.create({
    order: createdOrder._id,
    items: [
      { ingredient: baseIng._id, quantity: 2 },
      { ingredient: cheeseIng._id, quantity: 2 },
    ],
    expiresAt: new Date(Date.now() + 15 * 60_000),
  });
  const queriedReservation = await Reservation.findById(createdReservation._id)
    .populate('order')
    .populate('items.ingredient');
  assert.equal(queriedReservation.status, 'active');
  assert.equal(queriedReservation.items[0].ingredient.name, 'Hand-Tossed Classic');

  createdReservation.status = 'consumed';
  createdReservation.consumedAt = new Date();
  await createdReservation.save();
  assert.equal((await Reservation.findById(createdReservation._id)).status, 'consumed');

  // Delete verification across all 8 models
  await Reservation.deleteOne({ _id: createdReservation._id });
  await StockMovement.deleteOne({ _id: createdMovement._id });
  await Payment.deleteOne({ _id: createdPayment._id });
  await Order.deleteOne({ _id: createdOrder._id });
  await Pizza.deleteOne({ _id: createdPizza._id });
  await Ingredient.deleteMany({ _id: { $in: [baseIng._id, cheeseIng._id] } });
  await AuthToken.deleteOne({ _id: createdToken._id });
  await User.deleteOne({ _id: createdUser._id });

  assert.equal(await Reservation.findById(createdReservation._id), null);
  assert.equal(await StockMovement.findById(createdMovement._id), null);
  assert.equal(await Payment.findById(createdPayment._id), null);
  assert.equal(await Order.findById(createdOrder._id), null);
  assert.equal(await Pizza.findById(createdPizza._id), null);
  assert.equal(await Ingredient.findById(baseIng._id), null);
  assert.equal(await AuthToken.findById(createdToken._id), null);
  assert.equal(await User.findById(createdUser._id), null);
});

test('Index enforcement: unique, partial unique, sparse unique, and security/integrity rejections', async () => {
  const { User, Ingredient, Pizza, Order, Payment, StockMovement, Reservation } = Models;

  // 1. Duplicate normalized email rejected (E11000)
  const u1 = await User.create({
    fullName: 'Alice One',
    email: 'Alice.Dup@Example.TEST',
    passwordHash: '$2b$12$fictionalhashvalueforintegrationtesting1111111111',
  });
  await assert.rejects(
    () =>
      User.create({
        fullName: 'Alice Two',
        email: '  alice.dup@example.test  ',
        passwordHash: '$2b$12$fictionalhashvalueforintegrationtesting2222222222',
      }),
    (err) => err && err.code === 11000
  );

  // 2. Duplicate Ingredient (name + category) rejected, same name in different category allowed
  const ing1 = await Ingredient.create({
    name: 'Smoked Garlic',
    category: 'sauce',
    priceAdjustment: 2500,
    availableStock: 25,
    reservedStock: 0,
  });
  await assert.rejects(
    () =>
      Ingredient.create({
        name: 'Smoked Garlic',
        category: 'sauce',
        priceAdjustment: 3000,
        availableStock: 10,
      }),
    (err) => err && err.code === 11000
  );
  const ingDifferentCat = await Ingredient.create({
    name: 'Smoked Garlic',
    category: 'vegetable',
    priceAdjustment: 2000,
    availableStock: 20,
  });
  assert.ok(ingDifferentCat._id);

  // 3. Duplicate Pizza name rejected (E11000)
  const p1 = await Pizza.create({
    name: 'Unique Blaze Pizza',
    description: 'Unique name test pizza description.',
    image: '/images/unique-blaze.jpg',
    recipe: [{ ingredient: ing1._id, quantity: 1 }],
    basePrice: 39900,
  });
  await assert.rejects(
    () =>
      Pizza.create({
        name: 'Unique Blaze Pizza',
        description: 'Duplicate name should be rejected.',
        image: '/images/unique-blaze-2.jpg',
        recipe: [{ ingredient: ing1._id, quantity: 1 }],
        basePrice: 41900,
      }),
    (err) => err && err.code === 11000
  );

  // 4. Multiple Orders without orderNumber succeed (sparse unique), duplicate orderNumber rejected
  const buildOrderPayload = (overrides = {}) => ({
    customer: u1._id,
    items: [
      {
        itemType: 'catalog',
        pizza: p1._id,
        nameSnapshot: p1.name,
        basePriceSnapshot: 39900,
        quantity: 1,
        unitTotalSnapshot: 39900,
        lineTotalSnapshot: 39900,
      },
    ],
    deliveryAddress: buildDeliveryAddress(),
    subtotalAmount: 39900,
    totalAmount: 39900,
    ...overrides,
  });

  const oNoNum1 = await Order.create(buildOrderPayload());
  const oNoNum2 = await Order.create(buildOrderPayload());
  assert.ok(oNoNum1._id);
  assert.ok(oNoNum2._id);
  assert.notEqual(String(oNoNum1._id), String(oNoNum2._id));

  await Order.create(buildOrderPayload({ orderNumber: 'PR-DUP-999' }));
  await assert.rejects(
    () => Order.create(buildOrderPayload({ orderNumber: 'PR-DUP-999' })),
    (err) => err && err.code === 11000
  );

  // Unpaid order cannot be saved in confirmed fulfillment state
  await assert.rejects(
    () =>
      Order.create(
        buildOrderPayload({
          paymentStatus: 'pending',
          fulfillmentStatus: 'order_received',
        })
      ),
    (err) => err && err.name === 'ValidationError' && Boolean(err.errors.fulfillmentStatus)
  );

  // Invalid negative/fractional monetary values rejected on DB write
  await assert.rejects(
    () =>
      Ingredient.create({
        name: 'Bad Price Ing',
        category: 'cheese',
        priceAdjustment: -50,
        availableStock: 10,
      }),
    (err) => err && err.name === 'ValidationError'
  );

  // 5. Payment unique gatewayOrderId, partial unique gatewayPaymentId
  const payA = await Payment.create({
    order: oNoNum1._id,
    gateway: 'razorpay',
    gatewayOrderId: 'order_gw_unique_1',
    amount: 39900,
  });
  const payB = await Payment.create({
    order: oNoNum2._id,
    gateway: 'razorpay',
    gatewayOrderId: 'order_gw_unique_2',
    amount: 39900,
  });
  // Both payments have NO gatewayPaymentId -> partial unique index allows multiple uncaptured records
  assert.ok(payA._id);
  assert.ok(payB._id);

  // Duplicate gatewayOrderId rejected
  await assert.rejects(
    () =>
      Payment.create({
        order: oNoNum2._id,
        gateway: 'razorpay',
        gatewayOrderId: 'order_gw_unique_1',
        amount: 39900,
      }),
    (err) => err && err.code === 11000
  );

  // Duplicate gatewayPaymentId rejected once assigned
  await Payment.create({
    order: oNoNum1._id,
    gateway: 'razorpay',
    gatewayOrderId: 'order_gw_unique_3',
    gatewayPaymentId: 'pay_gw_dup_1',
    verificationStatus: 'verified',
    amount: 39900,
  });
  await assert.rejects(
    () =>
      Payment.create({
        order: oNoNum2._id,
        gateway: 'razorpay',
        gatewayOrderId: 'order_gw_unique_4',
        gatewayPaymentId: 'pay_gw_dup_1',
        verificationStatus: 'verified',
        amount: 39900,
      }),
    (err) => err && err.code === 11000
  );

  // 6. Duplicate StockMovement idempotencyKey rejected (E11000)
  await StockMovement.create({
    ingredient: ing1._id,
    order: oNoNum1._id,
    movementType: 'reserve',
    quantity: 1,
    reason: 'First idempotent reserve',
    idempotencyKey: 'idem:unique:key:001',
  });
  await assert.rejects(
    () =>
      StockMovement.create({
        ingredient: ing1._id,
        order: oNoNum1._id,
        movementType: 'reserve',
        quantity: 1,
        reason: 'Duplicate idempotent reserve',
        idempotencyKey: 'idem:unique:key:001',
      }),
    (err) => err && err.code === 11000
  );

  // 7. Duplicate Reservation for same order rejected (E11000)
  await Reservation.create({
    order: oNoNum1._id,
    items: [{ ingredient: ing1._id, quantity: 1 }],
    expiresAt: new Date(Date.now() + 10 * 60_000),
  });
  await assert.rejects(
    () =>
      Reservation.create({
        order: oNoNum1._id,
        items: [{ ingredient: ing1._id, quantity: 1 }],
        expiresAt: new Date(Date.now() + 10 * 60_000),
      }),
    (err) => err && err.code === 11000
  );
});

test('TTL behavior: expired AuthToken is purged by MongoDB TTL monitor while expired Reservation persists', async () => {
  const { User, AuthToken, Ingredient, Pizza, Order, Reservation } = Models;

  // Verify actual server-side indexes in MongoDB
  const authIndexes = await AuthToken.collection.listIndexes().toArray();
  const ttlIndex = authIndexes.find(
    (idx) => idx.key && idx.key.expiresAt === 1 && idx.expireAfterSeconds === 0
  );
  assert.ok(ttlIndex, 'AuthToken must have a server-side TTL index on expiresAt');

  const resIndexes = await Reservation.collection.listIndexes().toArray();
  const resTtlIndex = resIndexes.find((idx) => idx.expireAfterSeconds !== undefined);
  assert.equal(resTtlIndex, undefined, 'Reservation must NOT have any server-side TTL index');

  const user = await User.create({
    fullName: 'TTL Test User',
    email: 'ttl.test@example.test',
    passwordHash: '$2b$12$fictionalhashvalueforintegrationtesting3333333333',
  });
  const ing = await Ingredient.create({
    name: 'TTL Test Base',
    category: 'base',
    priceAdjustment: 0,
    availableStock: 10,
    reservedStock: 1,
  });
  const pizza = await Pizza.create({
    name: 'TTL Test Pizza',
    description: 'Pizza used for reservation persistence check.',
    image: '/images/ttl-test.jpg',
    recipe: [{ ingredient: ing._id, quantity: 1 }],
    basePrice: 20000,
  });
  const order = await Order.create({
    customer: user._id,
    items: [
      {
        itemType: 'catalog',
        pizza: pizza._id,
        nameSnapshot: pizza.name,
        basePriceSnapshot: 20000,
        quantity: 1,
        unitTotalSnapshot: 20000,
        lineTotalSnapshot: 20000,
      },
    ],
    deliveryAddress: buildDeliveryAddress(),
    subtotalAmount: 20000,
    totalAmount: 20000,
  });

  const pastDate = new Date(Date.now() - 3000);
  const expiredToken = await AuthToken.create({
    user: user._id,
    tokenHash: sha256Hex('expired-ttl-token-fixture'),
    purpose: 'password_reset',
    expiresAt: pastDate,
  });
  const expiredReservation = await Reservation.create({
    order: order._id,
    items: [{ ingredient: ing._id, quantity: 1 }],
    expiresAt: pastDate,
    status: 'active',
  });

  // Bounded polling up to 20s for MongoDB's TTL monitor to remove the expired AuthToken
  const deadline = Date.now() + 20_000;
  let tokenStillExists = true;
  while (Date.now() < deadline) {
    const found = await AuthToken.findById(expiredToken._id);
    if (!found) {
      tokenStillExists = false;
      break;
    }
    await sleep(500);
  }

  assert.equal(tokenStillExists, false, 'Expired AuthToken should be purged by MongoDB TTL index');

  // Wait one additional TTL cycle to be certain Reservation is NOT removed
  await sleep(1500);
  const persistedReservation = await Reservation.findById(expiredReservation._id);
  assert.ok(
    persistedReservation,
    'Expired Reservation must remain persisted until explicitly released in a transaction'
  );
  assert.equal(persistedReservation.status, 'active');
});

test('Transactions, atomic concurrency, and idempotency: commit, rollback, race protection', async () => {
  const { User, Ingredient, Pizza, Order, StockMovement, Reservation } = Models;

  const customer = await User.create({
    fullName: 'Tx Test Customer',
    email: 'tx.customer@example.test',
    passwordHash: '$2b$12$fictionalhashvalueforintegrationtesting4444444444',
  });
  const dough = await Ingredient.create({
    name: 'Tx Sourdough Base',
    category: 'base',
    priceAdjustment: 0,
    availableStock: 10,
    reservedStock: 0,
    lowStockThreshold: 3,
  });
  const txPizza = await Pizza.create({
    name: 'Tx Sourdough Margherita',
    description: 'Transaction verification pizza.',
    image: '/images/tx-pizza.jpg',
    recipe: [{ ingredient: dough._id, quantity: 2 }],
    basePrice: 35000,
  });

  // A. Successful transaction (commit)
  let committedOrderId = null;
  const commitSession = await testConn.startSession();
  try {
    await commitSession.withTransaction(async () => {
      const updatedIng = await Ingredient.findOneAndUpdate(
        {
          _id: dough._id,
          $expr: { $gte: [{ $subtract: ['$availableStock', '$reservedStock'] }, 2] },
        },
        { $inc: { reservedStock: 2 } },
        { returnDocument: 'after', session: commitSession }
      );
      assert.ok(updatedIng, 'Atomic reservation inside commit transaction must match');

      const [orderDoc] = await Order.create(
        [
          {
            orderNumber: 'PR-TX-COMMIT-01',
            customer: customer._id,
            items: [
              {
                itemType: 'catalog',
                pizza: txPizza._id,
                nameSnapshot: txPizza.name,
                basePriceSnapshot: 35000,
                quantity: 1,
                unitTotalSnapshot: 35000,
                lineTotalSnapshot: 35000,
              },
            ],
            deliveryAddress: buildDeliveryAddress(),
            subtotalAmount: 35000,
            totalAmount: 35000,
          },
        ],
        { session: commitSession }
      );
      committedOrderId = orderDoc._id;

      await Reservation.create(
        [
          {
            order: orderDoc._id,
            items: [{ ingredient: dough._id, quantity: 2 }],
            expiresAt: new Date(Date.now() + 15 * 60_000),
          },
        ],
        { session: commitSession }
      );

      await StockMovement.create(
        [
          {
            ingredient: dough._id,
            order: orderDoc._id,
            movementType: 'reserve',
            quantity: 2,
            actor: customer._id,
            reason: 'Commit transaction stock reserve',
            idempotencyKey: `tx:commit:${orderDoc._id}:dough`,
          },
        ],
        { session: commitSession }
      );
    });
  } finally {
    await commitSession.endSession();
  }

  // Verify all committed writes persisted
  const afterCommitIng = await Ingredient.findById(dough._id);
  assert.equal(afterCommitIng.availableStock, 10);
  assert.equal(afterCommitIng.reservedStock, 2);
  assert.ok(await Order.findById(committedOrderId));
  assert.ok(await Reservation.findOne({ order: committedOrderId }));
  assert.ok(await StockMovement.findOne({ order: committedOrderId, movementType: 'reserve' }));

  // B. Failed transaction (deliberate abort & full rollback)
  const rollbackOrderNum = 'PR-TX-ROLLBACK-01';
  const rollbackIdemKey = 'tx:rollback:dough:001';
  const abortSession = await testConn.startSession();
  try {
    await assert.rejects(
      () =>
        abortSession.withTransaction(async () => {
          await Ingredient.findOneAndUpdate(
            {
              _id: dough._id,
              $expr: { $gte: [{ $subtract: ['$availableStock', '$reservedStock'] }, 3] },
            },
            { $inc: { reservedStock: 3 } },
            { returnDocument: 'after', session: abortSession }
          );

          const [tempOrder] = await Order.create(
            [
              {
                orderNumber: rollbackOrderNum,
                customer: customer._id,
                items: [
                  {
                    itemType: 'catalog',
                    pizza: txPizza._id,
                    nameSnapshot: txPizza.name,
                    basePriceSnapshot: 35000,
                    quantity: 1,
                    unitTotalSnapshot: 35000,
                    lineTotalSnapshot: 35000,
                  },
                ],
                deliveryAddress: buildDeliveryAddress(),
                subtotalAmount: 35000,
                totalAmount: 35000,
              },
            ],
            { session: abortSession }
          );

          await StockMovement.create(
            [
              {
                ingredient: dough._id,
                order: tempOrder._id,
                movementType: 'reserve',
                quantity: 3,
                actor: customer._id,
                reason: 'Write intended to be rolled back',
                idempotencyKey: rollbackIdemKey,
              },
            ],
            { session: abortSession }
          );

          throw new Error('DELIBERATE_TRANSACTION_FAILURE');
        }),
      /DELIBERATE_TRANSACTION_FAILURE/
    );
  } finally {
    await abortSession.endSession();
  }

  // Verify ALL writes in aborted transaction were rolled back
  const afterAbortIng = await Ingredient.findById(dough._id);
  assert.equal(afterAbortIng.availableStock, 10);
  assert.equal(afterAbortIng.reservedStock, 2);
  assert.equal(await Order.findOne({ orderNumber: rollbackOrderNum }), null);
  assert.equal(await StockMovement.findOne({ idempotencyKey: rollbackIdemKey }), null);

  // C. Atomic inventory condition under concurrent reservation attempts
  const scarceCheese = await Ingredient.create({
    name: 'Scarce Truffle Cheese',
    category: 'cheese',
    priceAdjustment: 9000,
    availableStock: 5,
    reservedStock: 0,
    lowStockThreshold: 2,
  });

  const concurrentAttempts = Array.from({ length: 10 }, () =>
    Ingredient.findOneAndUpdate(
      {
        _id: scarceCheese._id,
        isActive: true,
        $expr: { $gte: [{ $subtract: ['$availableStock', '$reservedStock'] }, 1] },
      },
      { $inc: { reservedStock: 1 } },
      { returnDocument: 'after' }
    )
  );
  const results = await Promise.all(concurrentAttempts);
  const succeeded = results.filter(Boolean);
  const rejected = results.filter((r) => r === null);

  assert.equal(succeeded.length, 5, 'Exactly 5 concurrent reservations should succeed');
  assert.equal(rejected.length, 5, 'Excess 5 concurrent reservations must be rejected atomically');

  const finalScarce = await Ingredient.findById(scarceCheese._id);
  assert.equal(finalScarce.availableStock, 5);
  assert.equal(finalScarce.reservedStock, 5);
  assert.ok(finalScarce.reservedStock <= finalScarce.availableStock);
  assert.equal(finalScarce.unreservedStock, 0);

  // Guarded atomic consume cannot drive stock negative
  const overConsume = await Ingredient.findOneAndUpdate(
    {
      _id: scarceCheese._id,
      availableStock: { $gte: 6 },
      reservedStock: { $gte: 6 },
    },
    { $inc: { availableStock: -6, reservedStock: -6 } },
    { returnDocument: 'after' }
  );
  assert.equal(overConsume, null);
  const afterOverConsume = await Ingredient.findById(scarceCheese._id);
  assert.equal(afterOverConsume.availableStock, 5);
  assert.equal(afterOverConsume.reservedStock, 5);

  // D. Concurrent duplicate StockMovement idempotency check
  const sharedKey = 'concurrent:idempotency:key:001';
  const settledMoves = await Promise.allSettled([
    StockMovement.create({
      ingredient: scarceCheese._id,
      movementType: 'reserve',
      quantity: 1,
      reason: 'Concurrent idempotent write A',
      idempotencyKey: sharedKey,
    }),
    StockMovement.create({
      ingredient: scarceCheese._id,
      movementType: 'reserve',
      quantity: 1,
      reason: 'Concurrent idempotent write B',
      idempotencyKey: sharedKey,
    }),
  ]);
  const fulfilledMoves = settledMoves.filter((s) => s.status === 'fulfilled');
  const rejectedMoves = settledMoves.filter((s) => s.status === 'rejected');
  assert.equal(fulfilledMoves.length, 1);
  assert.equal(rejectedMoves.length, 1);
  assert.equal(rejectedMoves[0].reason.code, 11000);
  assert.equal(await StockMovement.countDocuments({ idempotencyKey: sharedKey }), 1);
});
