const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');

// Strict offline guard: disable automatic collection & index creation before loading models.
mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const capturedWarnings = [];
const originalWarn = console.warn;
console.warn = (...args) => {
  capturedWarnings.push(args.join(' '));
  originalWarn(...args);
};

const User = require('../models/User');
const AuthToken = require('../models/AuthToken');
const Ingredient = require('../models/Ingredient');
const Pizza = require('../models/Pizza');
const Order = require('../models/Order');
const Payment = require('../models/Payment');
const StockMovement = require('../models/StockMovement');
const Reservation = require('../models/Reservation');

console.warn = originalWarn;

function oid() {
  return new mongoose.Types.ObjectId();
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function getValidationError(doc) {
  try {
    await doc.validate();
    return null;
  } catch (error) {
    return error;
  }
}

function hasIndex(schema, expectedFields, optionPredicate = () => true) {
  const indexes = schema.indexes();
  return indexes.some(([fields, options]) => {
    const keysA = Object.keys(fields);
    const keysB = Object.keys(expectedFields);
    if (keysA.length !== keysB.length) return false;
    const fieldsMatch = keysB.every((k) => fields[k] === expectedFields[k]);
    return fieldsMatch && optionPredicate(options || {});
  });
}

function validDeliveryAddress() {
  return {
    recipientName: 'Aarav Sharma',
    phone: '+91 9876543210',
    line1: '42 MG Road',
    line2: 'Near Metro Station',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560001',
    country: 'India',
  };
}

function validCatalogItem() {
  return {
    itemType: 'catalog',
    pizza: oid(),
    nameSnapshot: 'Margherita Classic',
    basePriceSnapshot: 29900,
    customSelections: [],
    quantity: 2,
    unitTotalSnapshot: 29900,
    lineTotalSnapshot: 59800,
  };
}

function validCustomItem() {
  return {
    itemType: 'custom',
    pizza: null,
    nameSnapshot: 'Custom Build Pizza',
    basePriceSnapshot: 19900,
    customSelections: [
      {
        ingredient: oid(),
        nameSnapshot: 'Thin Crust',
        categorySnapshot: 'base',
        unitPriceSnapshot: 0,
        quantity: 1,
      },
      {
        ingredient: oid(),
        nameSnapshot: 'Mozzarella',
        categorySnapshot: 'cheese',
        unitPriceSnapshot: 5000,
        quantity: 2,
      },
    ],
    quantity: 1,
    unitTotalSnapshot: 29900,
    lineTotalSnapshot: 29900,
  };
}

test('Offline safety: all 8 models load with autoCreate/autoIndex disabled and no live DB connection', () => {
  assert.equal(mongoose.get('autoCreate'), false);
  assert.equal(mongoose.get('autoIndex'), false);
  assert.equal(mongoose.connection.readyState, 0);

  const models = [
    ['User', User],
    ['AuthToken', AuthToken],
    ['Ingredient', Ingredient],
    ['Pizza', Pizza],
    ['Order', Order],
    ['Payment', Payment],
    ['StockMovement', StockMovement],
    ['Reservation', Reservation],
  ];

  for (const [name, Model] of models) {
    assert.equal(Model.modelName, name);
    assert.ok(Model.schema.path('createdAt'), `${name} should define createdAt timestamp`);
    assert.ok(Model.schema.path('updatedAt'), `${name} should define updatedAt timestamp`);
  }

  const duplicateIndexWarnings = capturedWarnings.filter((w) =>
    w.toLowerCase().includes('duplicate schema index')
  );
  assert.equal(duplicateIndexWarnings.length, 0);
});

test('User model: defaults, email normalization, validation, password protection, and indexes', async () => {
  const user = new User({
    fullName: '  Priya Nair  ',
    email: '  Priya.Nair@Example.COM  ',
    passwordHash: '$2b$12$abcdefghijklmnopqrstuv1234567890ABCDEFGHIJKLMN',
  });

  assert.equal(await getValidationError(user), null);
  assert.equal(user.fullName, 'Priya Nair');
  assert.equal(user.email, 'priya.nair@example.com');
  assert.equal(user.role, 'customer');
  assert.equal(user.isEmailVerified, false);
  assert.equal(user.accountStatus, 'active');

  // Password hash protection: select: false and stripped from toJSON/toObject
  assert.equal(User.schema.path('passwordHash').options.select, false);
  assert.equal('passwordHash' in user.toJSON(), false);
  assert.equal('passwordHash' in user.toObject(), false);

  // Required fields missing
  const missingErr = await getValidationError(new User({}));
  assert.ok(missingErr.errors.fullName);
  assert.ok(missingErr.errors.email);
  assert.ok(missingErr.errors.passwordHash);

  // Invalid email, role, and accountStatus
  const invalidErr = await getValidationError(
    new User({
      fullName: 'Test User',
      email: 'invalid-email',
      passwordHash: '$2b$12$abcdefghijklmnopqrstuv1234567890ABCDEFGHIJKLMN',
      role: 'superadmin',
      accountStatus: 'banned',
    })
  );
  assert.ok(invalidErr.errors.email);
  assert.ok(invalidErr.errors.role);
  assert.ok(invalidErr.errors.accountStatus);

  // Unique email index
  assert.equal(
    hasIndex(User.schema, { email: 1 }, (opts) => opts.unique === true),
    true
  );
});

test('AuthToken model: hashed token enforcement, purpose enum, User ref, and TTL index', async () => {
  const token = new AuthToken({
    user: oid(),
    tokenHash: sha256Hex('raw-verification-token'),
    purpose: 'email_verification',
    expiresAt: new Date(Date.now() + 3600_000),
  });
  assert.equal(await getValidationError(token), null);
  assert.equal(token.usedAt, null);
  assert.equal(AuthToken.schema.path('user').options.ref, 'User');
  assert.equal(AuthToken.schema.path('tokenHash').options.select, false);
  assert.equal('tokenHash' in token.toJSON(), false);

  // Reject missing required fields
  const missingErr = await getValidationError(new AuthToken({}));
  assert.ok(missingErr.errors.user);
  assert.ok(missingErr.errors.tokenHash);
  assert.ok(missingErr.errors.purpose);
  assert.ok(missingErr.errors.expiresAt);

  // Reject plaintext token and invalid purpose
  const invalidErr = await getValidationError(
    new AuthToken({
      user: oid(),
      tokenHash: 'plaintext-token-not-hashed',
      purpose: 'magic_admin_bypass',
      expiresAt: new Date(Date.now() + 3600_000),
    })
  );
  assert.ok(invalidErr.errors.tokenHash);
  assert.ok(invalidErr.errors.purpose);

  // Unique tokenHash index & TTL index on expiresAt
  assert.equal(
    hasIndex(AuthToken.schema, { tokenHash: 1 }, (opts) => opts.unique === true),
    true
  );
  assert.equal(
    hasIndex(AuthToken.schema, { expiresAt: 1 }, (opts) => opts.expireAfterSeconds === 0),
    true
  );
});

test('Ingredient model: 5 categories, integer minor pricing, stock invariant, and unique index', async () => {
  for (const category of ['base', 'sauce', 'cheese', 'vegetable', 'meat']) {
    const ing = new Ingredient({
      name: `Sample ${category}`,
      category,
      priceAdjustment: 3500,
      availableStock: 50,
      reservedStock: 10,
      lowStockThreshold: 15,
    });
    assert.equal(await getValidationError(ing), null);
    assert.equal(ing.unreservedStock, 40);
    assert.equal(ing.stockAlertState, 'normal');
    assert.equal(ing.isActive, true);
  }

  // Reject invalid category, negative price/threshold, and reserved > available
  const invalidErr = await getValidationError(
    new Ingredient({
      name: 'Invalid Item',
      category: 'dessert',
      priceAdjustment: -100,
      availableStock: 10,
      reservedStock: 15,
      lowStockThreshold: -5,
      stockAlertState: 'critical',
    })
  );
  assert.ok(invalidErr.errors.category);
  assert.ok(invalidErr.errors.priceAdjustment);
  assert.ok(invalidErr.errors.reservedStock);
  assert.ok(invalidErr.errors.lowStockThreshold);
  assert.ok(invalidErr.errors.stockAlertState);

  // Reject fractional minor units or stock quantities
  const fractionalErr = await getValidationError(
    new Ingredient({
      name: 'Fractional Mozzarella',
      category: 'cheese',
      priceAdjustment: 29.5,
      availableStock: 10.5,
      reservedStock: 2.2,
    })
  );
  assert.ok(fractionalErr.errors.priceAdjustment);
  assert.ok(fractionalErr.errors.availableStock);
  assert.ok(fractionalErr.errors.reservedStock);

  // Unique compound index on name + category
  assert.equal(
    hasIndex(Ingredient.schema, { name: 1, category: 1 }, (opts) => opts.unique === true),
    true
  );
});

test('Pizza model: recipe references, duplicate prevention, integer basePrice, and unique name index', async () => {
  const ingA = oid();
  const ingB = oid();
  const pizza = new Pizza({
    name: 'Pepperoni Blaze',
    description: 'Crispy crust topped with spiced tomato sauce and pepperoni.',
    image: '/images/pizzas/pepperoni-blaze.jpg',
    recipe: [
      { ingredient: ingA, quantity: 1 },
      { ingredient: ingB, quantity: 2 },
    ],
    basePrice: 44900,
  });
  assert.equal(await getValidationError(pizza), null);
  assert.equal(pizza.currency, 'INR');
  assert.equal(pizza.isActive, true);
  assert.equal(Pizza.schema.path('recipe').schema.path('ingredient').options.ref, 'Ingredient');

  // Empty recipe and negative price rejected
  const emptyRecipeErr = await getValidationError(
    new Pizza({
      name: 'Empty Pizza',
      description: 'Missing recipe ingredients.',
      image: '/images/empty.jpg',
      recipe: [],
      basePrice: -500,
    })
  );
  assert.ok(emptyRecipeErr.errors.recipe);
  assert.ok(emptyRecipeErr.errors.basePrice);

  // Duplicate recipe ingredients, zero quantity, and fractional basePrice rejected
  const dupRecipeErr = await getValidationError(
    new Pizza({
      name: 'Duplicate Recipe Pizza',
      description: 'Duplicate ingredients in recipe.',
      image: '/images/dup.jpg',
      recipe: [
        { ingredient: ingA, quantity: 1 },
        { ingredient: ingA, quantity: 0 },
      ],
      basePrice: 299.99,
    })
  );
  assert.ok(dupRecipeErr.errors.recipe);
  assert.ok(dupRecipeErr.errors['recipe.1.quantity']);
  assert.ok(dupRecipeErr.errors.basePrice);

  assert.equal(
    hasIndex(Pizza.schema, { name: 1 }, (opts) => opts.unique === true),
    true
  );
});

test('Order model: catalog/custom snapshots, separate statuses, unpaid order guard, and fulfillment stages', async () => {
  // Valid unpaid order defaults to pending + awaiting_payment
  const unpaidOrder = new Order({
    customer: oid(),
    items: [validCatalogItem(), validCustomItem()],
    deliveryAddress: validDeliveryAddress(),
    subtotalAmount: 89700,
    taxAmount: 4485,
    deliveryFeeAmount: 4000,
    totalAmount: 98185,
  });
  assert.equal(await getValidationError(unpaidOrder), null);
  assert.equal(unpaidOrder.paymentStatus, 'pending');
  assert.equal(unpaidOrder.fulfillmentStatus, 'awaiting_payment');
  assert.equal(unpaidOrder.currency, 'INR');

  // Valid paid orders support Order Received, In Kitchen, Sent to Delivery, Delivered
  for (const stage of ['order_received', 'in_kitchen', 'sent_to_delivery', 'delivered']) {
    const paidOrder = new Order({
      customer: oid(),
      items: [validCatalogItem()],
      deliveryAddress: validDeliveryAddress(),
      subtotalAmount: 59800,
      taxAmount: 0,
      deliveryFeeAmount: 0,
      totalAmount: 59800,
      paymentStatus: 'paid',
      fulfillmentStatus: stage,
      statusHistory: [
        {
          fulfillmentStatus: stage,
          paymentStatus: 'paid',
          changedBy: oid(),
          note: `Transitioned to ${stage}`,
        },
      ],
    });
    assert.equal(await getValidationError(paidOrder), null);
  }

  // Unpaid orders MUST NOT be marked as confirmed fulfillment states
  for (const unpaidState of ['pending', 'authorized', 'failed']) {
    for (const confirmedStage of ['order_received', 'in_kitchen', 'sent_to_delivery']) {
      const badOrder = new Order({
        customer: oid(),
        items: [validCatalogItem()],
        deliveryAddress: validDeliveryAddress(),
        subtotalAmount: 59800,
        totalAmount: 59800,
        paymentStatus: unpaidState,
        fulfillmentStatus: confirmedStage,
      });
      const err = await getValidationError(badOrder);
      assert.ok(
        err && err.errors.fulfillmentStatus,
        `Expected rejection for paymentStatus=${unpaidState}, fulfillmentStatus=${confirmedStage}`
      );
    }
  }

  // Reject mismatched totals, negative amounts, and catalog item missing pizza ref
  const badMathErr = await getValidationError(
    new Order({
      customer: oid(),
      items: [
        {
          itemType: 'catalog',
          pizza: null,
          nameSnapshot: 'Broken Item',
          basePriceSnapshot: 10000,
          quantity: 2,
          unitTotalSnapshot: 10000,
          lineTotalSnapshot: 15000,
        },
      ],
      deliveryAddress: validDeliveryAddress(),
      subtotalAmount: 20000,
      taxAmount: 1000,
      deliveryFeeAmount: 500,
      totalAmount: 99999,
    })
  );
  assert.ok(badMathErr.errors['items.0.pizza']);
  assert.ok(badMathErr.errors['items.0.lineTotalSnapshot']);
  assert.ok(badMathErr.errors.totalAmount);

  // Relationships & indexes
  assert.equal(Order.schema.path('customer').options.ref, 'User');
  assert.equal(Order.schema.path('items').schema.path('pizza').options.ref, 'Pizza');
  assert.equal(
    hasIndex(Order.schema, { orderNumber: 1 }, (opts) => opts.unique === true && opts.sparse === true),
    true
  );
  assert.equal(hasIndex(Order.schema, { customer: 1, createdAt: -1 }), true);
});

test('Payment model: gateway verification, no card/CVV fields, and unique gateway indexes', async () => {
  const createdPayment = new Payment({
    order: oid(),
    gateway: 'razorpay',
    gatewayOrderId: 'order_PrTest123456',
    amount: 59800,
  });
  assert.equal(await getValidationError(createdPayment), null);
  assert.equal(createdPayment.verificationStatus, 'created');
  assert.equal(createdPayment.gatewaySignatureVerified, false);

  const verifiedPayment = new Payment({
    order: oid(),
    gateway: 'razorpay',
    gatewayOrderId: 'order_PrTest654321',
    gatewayPaymentId: 'pay_PrTest987654',
    gatewaySignatureVerified: true,
    amount: 59800,
    verificationStatus: 'verified',
    verifiedAt: new Date(),
  });
  assert.equal(await getValidationError(verifiedPayment), null);

  // Verified payment without gatewayPaymentId rejected
  const unverifiedIdErr = await getValidationError(
    new Payment({
      order: oid(),
      gateway: 'razorpay',
      gatewayOrderId: 'order_MissingPayId',
      amount: 59800,
      verificationStatus: 'verified',
    })
  );
  assert.ok(unverifiedIdErr.errors.verificationStatus);

  // Reject negative amount and unsupported gateway
  const badPayErr = await getValidationError(
    new Payment({
      order: oid(),
      gateway: 'cash_crypto_unknown',
      gatewayOrderId: 'order_Bad',
      amount: -100,
    })
  );
  assert.ok(badPayErr.errors.gateway);
  assert.ok(badPayErr.errors.amount);

  // Card/CVV fields must not exist on schema and strict mode strips them
  assert.equal(Payment.schema.path('cardNumber'), undefined);
  assert.equal(Payment.schema.path('cvv'), undefined);
  const withForbiddenCard = new Payment({
    order: oid(),
    gatewayOrderId: 'order_StrictCheck',
    amount: 10000,
    cardNumber: '4111111111111111',
    cvv: '123',
  });
  assert.equal(withForbiddenCard.get('cardNumber'), undefined);
  assert.equal(withForbiddenCard.get('cvv'), undefined);

  // Relationships & unique gateway indexes
  assert.equal(Payment.schema.path('order').options.ref, 'Order');
  assert.equal(
    hasIndex(Payment.schema, { gateway: 1, gatewayOrderId: 1 }, (opts) => opts.unique === true),
    true
  );
  assert.equal(
    hasIndex(
      Payment.schema,
      { gateway: 1, gatewayPaymentId: 1 },
      (opts) =>
        opts.unique === true &&
        opts.partialFilterExpression &&
        opts.partialFilterExpression.gatewayPaymentId &&
        opts.partialFilterExpression.gatewayPaymentId.$type === 'string'
    ),
    true
  );
});

test('StockMovement model: movement types, adjustment direction, positive integer qty, and idempotency index', async () => {
  const reserveMove = new StockMovement({
    ingredient: oid(),
    order: oid(),
    movementType: 'reserve',
    quantity: 3,
    actor: oid(),
    reason: 'Reserved stock for checkout order',
    idempotencyKey: 'reserve:order_001:ing_001',
  });
  assert.equal(await getValidationError(reserveMove), null);

  const adjMove = new StockMovement({
    ingredient: oid(),
    movementType: 'adjustment',
    adjustmentDirection: 'decrease',
    quantity: 2,
    actor: oid(),
    reason: 'Spoilage write-off during kitchen audit',
    idempotencyKey: 'adj:20261222:ing_001',
  });
  assert.equal(await getValidationError(adjMove), null);

  // Adjustment missing direction rejected
  const missingDirErr = await getValidationError(
    new StockMovement({
      ingredient: oid(),
      movementType: 'adjustment',
      quantity: 2,
      reason: 'Missing direction check',
      idempotencyKey: 'adj:20261222:ing_002',
    })
  );
  assert.ok(missingDirErr.errors.adjustmentDirection);

  // Negative/zero quantity, invalid type, missing idempotencyKey rejected
  const badMoveErr = await getValidationError(
    new StockMovement({
      ingredient: oid(),
      movementType: 'teleport',
      quantity: -4,
      reason: 'x',
    })
  );
  assert.ok(badMoveErr.errors.movementType);
  assert.ok(badMoveErr.errors.quantity);
  assert.ok(badMoveErr.errors.reason);
  assert.ok(badMoveErr.errors.idempotencyKey);

  // Relationships & unique idempotencyKey index
  assert.equal(StockMovement.schema.path('ingredient').options.ref, 'Ingredient');
  assert.equal(StockMovement.schema.path('order').options.ref, 'Order');
  assert.equal(StockMovement.schema.path('actor').options.ref, 'User');
  assert.equal(
    hasIndex(StockMovement.schema, { idempotencyKey: 1 }, (opts) => opts.unique === true),
    true
  );
});

test('Reservation model: lifecycle states, unique order index, and explicit NO-TTL invariant', async () => {
  const ing1 = oid();
  const ing2 = oid();
  const reservation = new Reservation({
    order: oid(),
    items: [
      { ingredient: ing1, quantity: 1 },
      { ingredient: ing2, quantity: 3 },
    ],
    expiresAt: new Date(Date.now() + 15 * 60_000),
  });
  assert.equal(await getValidationError(reservation), null);
  assert.equal(reservation.status, 'active');

  for (const status of ['active', 'consumed', 'released']) {
    const r = new Reservation({
      order: oid(),
      items: [{ ingredient: ing1, quantity: 1 }],
      expiresAt: new Date(Date.now() + 60_000),
      status,
    });
    assert.equal(await getValidationError(r), null);
  }

  // Reject invalid status, empty items, duplicate ingredients, non-positive quantity
  const badResErr = await getValidationError(
    new Reservation({
      order: oid(),
      items: [
        { ingredient: ing1, quantity: 1 },
        { ingredient: ing1, quantity: 0 },
      ],
      expiresAt: new Date(Date.now() + 60_000),
      status: 'expired_deleted',
    })
  );
  assert.ok(badResErr.errors.items);
  assert.ok(badResErr.errors['items.1.quantity']);
  assert.ok(badResErr.errors.status);

  // Relationships
  assert.equal(Reservation.schema.path('order').options.ref, 'Order');
  assert.equal(Reservation.schema.path('items').schema.path('ingredient').options.ref, 'Ingredient');

  // Unique order index prevents duplicate reservations for the same order
  assert.equal(
    hasIndex(Reservation.schema, { order: 1 }, (opts) => opts.unique === true),
    true
  );

  // Non-TTL compound index for expiration sweeping
  assert.equal(
    hasIndex(
      Reservation.schema,
      { status: 1, expiresAt: 1 },
      (opts) => opts.expireAfterSeconds === undefined
    ),
    true
  );

  // Strict architectural invariant: NO TTL index anywhere on Reservation
  const ttlIndexes = Reservation.schema
    .indexes()
    .filter(([, opts]) => opts && opts.expireAfterSeconds !== undefined);
  assert.equal(ttlIndexes.length, 0);
});
