const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const UserBase = require('../models/User');
const AuthTokenBase = require('../models/AuthToken');
const AuthSessionBase = require('../models/AuthSession');
const PizzaBase = require('../models/Pizza');
const IngredientBase = require('../models/Ingredient');
const StockMovementBase = require('../models/StockMovement');
const ReservationBase = require('../models/Reservation');
const OrderBase = require('../models/Order');
const PaymentBase = require('../models/Payment');
const { loadCommerceConfig } = require('../config/commerce');
const {
  validateCheckoutInput,
  resolveCheckoutIdempotencyKey,
} = require('../validators/orderValidators');
const {
  TRUSTED_PAYMENT_SOURCE,
  aggregateCartIngredientRequirements,
  createReservationService,
} = require('../services/reservationService');
const { createOrderService } = require('../services/orderService');
const { runProvisionCatalogSchema } = require('../scripts/provisionCatalogSchema');
const { runSeedCatalog } = require('../scripts/seedCatalog');
const {
  APPROVED_ADDITIVE_COMMERCE_INDEXES,
  parseCliArgs: parseCommerceCli,
  validateTargetUri: validateCommerceUri,
  runProvisionCommerceSchema,
} = require('../scripts/provisionCommerceSchema');
const {
  startIsolatedReplicaSet,
  assertStrictLocalTestUri,
} = require('./helpers/isolatedReplicaSet');

function buildLocalRsUri(rs) {
  const uri = `mongodb://127.0.0.1:${rs.port}/${rs.dbName}?replicaSet=${rs.replicaSetName}&directConnection=true`;
  assertStrictLocalTestUri(uri, rs.port, rs.dbName);
  return uri;
}

function validAddress(overrides = {}) {
  return {
    recipientName: 'Priya Sharma',
    phone: '+91 9876543210',
    line1: '42 Ember Residency, MG Road',
    line2: 'Apt 4B',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560001',
    country: 'India',
    ...overrides,
  };
}

async function setupSeededCommerceEnv({ testHooks = null } = {}) {
  const rs = await startIsolatedReplicaSet({
    User: UserBase.schema,
    AuthToken: AuthTokenBase.schema,
    AuthSession: AuthSessionBase.schema,
    Order: OrderBase.schema,
    Payment: PaymentBase.schema,
  });
  const uri = buildLocalRsUri(rs);

  await runProvisionCatalogSchema({ mode: 'apply', uri, expectedDbName: rs.dbName });
  await runSeedCatalog({ mode: 'apply', uri, expectedDbName: rs.dbName });

  const PizzaModel = rs.connection.model('Pizza', PizzaBase.schema);
  const IngredientModel = rs.connection.model('Ingredient', IngredientBase.schema);
  const StockMovementModel = rs.connection.model('StockMovement', StockMovementBase.schema);
  const ReservationModel = rs.connection.model('Reservation', ReservationBase.schema);

  const [customerA, customerB, adminUser] = await rs.models.User.create([
    {
      fullName: 'Customer Alpha',
      email: 'alpha@pizzarush.local',
      passwordHash: '$scrypt$N=32768,r=8,p=3$00112233445566778899aabbccddeeff$00112233',
      role: 'customer',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      accountStatus: 'active',
    },
    {
      fullName: 'Customer Beta',
      email: 'beta@pizzarush.local',
      passwordHash: '$scrypt$N=32768,r=8,p=3$00112233445566778899aabbccddeeff$00112233',
      role: 'customer',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      accountStatus: 'active',
    },
    {
      fullName: 'Admin Ops',
      email: 'admin.ops@pizzarush.local',
      passwordHash: '$scrypt$N=32768,r=8,p=3$00112233445566778899aabbccddeeff$00112233',
      role: 'admin',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      accountStatus: 'active',
    },
  ]);

  const commerceConfig = loadCommerceConfig({
    PAYMENTS_ENABLED: 'false',
    RESERVATION_SWEEPER_ENABLED: 'false',
  });

  const reservationService = createReservationService({
    OrderModel: rs.models.Order,
    IngredientModel,
    ReservationModel,
    StockMovementModel,
    PaymentModel: rs.models.Payment,
    commerceConfig,
    testHooks,
  });

  const orderService = createOrderService({
    OrderModel: rs.models.Order,
    PizzaModel,
    IngredientModel,
    ReservationModel,
    reservationService,
    commerceConfig,
  });

  const pizzas = await PizzaModel.find({}).lean();
  const ingredients = await IngredientModel.find({}).lean();

  return {
    rs,
    uri,
    commerceConfig,
    models: {
      ...rs.models,
      Pizza: PizzaModel,
      Ingredient: IngredientModel,
      StockMovement: StockMovementModel,
      Reservation: ReservationModel,
    },
    users: { customerA, customerB, adminUser },
    pizzas,
    ingredients,
    reservationService,
    orderService,
  };
}

// ---------------------------------------------------------------------------
// 1. Validators, Config Defaults, Shared-Ingredient Aggregation & CLI Guards
// ---------------------------------------------------------------------------
test('STEP 23 Unit — Commerce defaults, checkout validation, price tampering, idempotency header/body rules, shared-ingredient aggregation & rounding', () => {
  const cfg = loadCommerceConfig({});
  assert.equal(cfg.paymentsEnabled, false);
  assert.equal(cfg.reservationSweeperEnabled, false);
  assert.equal(cfg.taxAmountPaise, 0);
  assert.equal(cfg.deliveryFeePaise, 0);
  assert.equal(cfg.minimumOrderAmountPaise, 100);
  assert.equal(cfg.reservationHoldMinutes, 15);

  const sampleId = '65f000000000000000000001';

  // Reject client price tampering / unknown fields / paymentStatus injection
  assert.throws(
    () =>
      validateCheckoutInput({
        items: [{ itemType: 'catalog', productId: sampleId, sizeId: 'medium', quantity: 1, unitPrice: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 'checkout-key-0001',
      }),
    /validation failed/i
  );
  assert.throws(
    () =>
      validateCheckoutInput({
        items: [{ itemType: 'catalog', productId: sampleId, sizeId: 'medium', quantity: 1 }],
        deliveryAddress: validAddress(),
        paymentStatus: 'paid',
        idempotencyKey: 'checkout-key-0002',
      }),
    /validation failed/i
  );

  // Reject invalid delivery address (missing state) & NoSQL operators
  const addrNoState = validAddress();
  delete addrNoState.state;
  assert.throws(
    () =>
      validateCheckoutInput({
        items: [{ itemType: 'catalog', productId: sampleId, sizeId: 'regular', quantity: 1 }],
        deliveryAddress: addrNoState,
        idempotencyKey: 'checkout-key-0003',
      }),
    /validation failed/i
  );
  assert.throws(
    () =>
      validateCheckoutInput({
        items: [{ itemType: 'catalog', productId: sampleId, sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress({ city: { $ne: '' } }),
        idempotencyKey: 'checkout-key-0004',
      }),
    /Invalid characters/i
  );

  // Header vs Body idempotencyKey mismatch rejected
  assert.throws(
    () =>
      resolveCheckoutIdempotencyKey({
        headerKey: 'header-idem-key-1111',
        bodyKey: 'body-idem-key-2222',
      }),
    /Conflicting idempotency keys/i
  );
  assert.equal(
    resolveCheckoutIdempotencyKey({
      headerKey: 'same-idem-key-1234',
      bodyKey: 'same-idem-key-1234',
    }),
    'same-idem-key-1234'
  );

  // Shared-ingredient aggregation & exact per-unit ceiling rounding BEFORE multiplying by item quantity!
  // Medium multiplier = 1.5 -> Math.ceil(1 * 1.5) = 2 per unit -> 2 units * 3 qty = 6 (NOT Math.ceil(3 * 1.5) = 5!)
  const ingA = '65f0000000000000000000aa';
  const ingB = '65f00000000000000000000b';
  const aggregated = aggregateCartIngredientRequirements([
    {
      quantity: 3,
      recipeMultiplierSnapshot: 1.5,
      recipeRequirements: [
        { ingredientId: ingA, baseQuantity: 1 },
        { ingredientId: ingB, baseQuantity: 1 },
      ],
    },
    {
      quantity: 2,
      recipeMultiplierSnapshot: 2,
      recipeRequirements: [{ ingredientId: ingA, baseQuantity: 1 }],
    },
    {
      quantity: 4,
      recipeMultiplierSnapshot: 1,
      recipeRequirements: [], // Untracked drink -> contributes 0
    },
  ]);

  // Sorted deterministically ascending by ingredientId: ingB ('...00b') before ingA ('...0aa')
  assert.deepEqual(aggregated, [
    { ingredientId: ingB, quantity: 6 },
    { ingredientId: ingA, quantity: 10 }, // (2 * 3) + (2 * 2) = 10
  ]);

  // Commerce provisioning CLI guards
  assert.equal(parseCommerceCli([]).mode, 'dry-run');
  assert.equal(parseCommerceCli(['--atlas-dry-run']).atlasDryRun, true);
  assert.throws(() => parseCommerceCli(['--atlas-apply']), /locked during Step 23/i);
  assert.throws(() => parseCommerceCli(['--atlas-dry-run', '--apply']), /strictly read-only/i);
  assert.throws(
    () =>
      validateCommerceUri({
        uri: 'mongodb+srv://u:p@cluster0.other.mongodb.net/pizza_rush',
        mode: 'dry-run',
        atlasDryRun: true,
      }),
    /unexpected target/i
  );
  assert.equal(APPROVED_ADDITIVE_COMMERCE_INDEXES.size, 2);
});

// ---------------------------------------------------------------------------
// 2. Server-Authoritative Pricing, Validation Errors, Price Drift, Snapshots & Untracked Orders
// ---------------------------------------------------------------------------
test('STEP 23 Integration — Server pricing (catalog, custom, mixed, untracked-only), invalid inputs, PRICE_CHANGED zero writes, minimum order & immutable snapshots', async () => {
  const env = await setupSeededCommerceEnv();

  try {
    const { orderService, models, users, pizzas, ingredients } = env;
    const activePizza = pizzas.find((p) => p.isActive && p.itemKind === 'pizza');
    const inactiveDessert = pizzas.find((p) => !p.isActive);
    const activeDrink = pizzas.find((p) => p.isActive && p.itemKind === 'drink');

    const baseIng = ingredients.find((i) => i.category === 'base' && i.availableStock > 10);
    const sauceIng = ingredients.find((i) => i.category === 'sauce' && i.availableStock > 10);
    const cheeseIng = ingredients.find((i) => i.category === 'cheese' && i.availableStock > 10);
    const vegIng = ingredients.find((i) => i.category === 'vegetable' && i.availableStock > 10);
    const meatIng = ingredients.find((i) => i.category === 'meat' && i.availableStock > 10);

    // 1. Reject inactive product
    await assert.rejects(
      () =>
        orderService.createPendingOrderWithReservation({
          customerId: users.customerA._id,
          input: {
            items: [{ itemType: 'catalog', productId: String(inactiveDessert._id), quantity: 1 }],
            deliveryAddress: validAddress(),
            idempotencyKey: 'inactive-prod-0001',
          },
        }),
      (err) => err.code === 'PRODUCT_NOT_FOUND'
    );

    // 2. Reject size on non-pizza product
    await assert.rejects(
      () =>
        orderService.createPendingOrderWithReservation({
          customerId: users.customerA._id,
          input: {
            items: [{ itemType: 'catalog', productId: String(activeDrink._id), sizeId: 'medium', quantity: 1 }],
            deliveryAddress: validAddress(),
            idempotencyKey: 'drink-size-0001',
          },
        }),
      (err) => err.code === 'NON_PIZZA_SIZE_FORBIDDEN'
    );

    // 3. Reject invalid ingredient category in custom pizza (sauce passed as base)
    await assert.rejects(
      () =>
        orderService.createPendingOrderWithReservation({
          customerId: users.customerA._id,
          input: {
            items: [
              {
                itemType: 'custom',
                sizeId: 'regular',
                baseId: String(sauceIng._id),
                sauceId: String(sauceIng._id),
                cheeseId: String(cheeseIng._id),
                vegetableIds: [],
                meatIds: [],
                quantity: 1,
              },
            ],
            deliveryAddress: validAddress(),
            idempotencyKey: 'bad-cat-0001',
          },
        }),
      (err) => err.code === 'INVALID_INGREDIENT_SELECTION'
    );

    // 4. Reject minimum order amount (< 100 paise)
    const cheapDrink = await models.Pizza.create({
      slug: 'tiny-sample-dip',
      name: 'Tiny Sample Dip',
      description: 'Sub-minimum price test item.',
      image: 'chef-dough.jpg',
      itemKind: 'drink',
      category: 'drinks',
      basePrice: 50,
      currency: 'INR',
      recipe: [],
      sizeOptions: [],
      isActive: true,
    });
    await assert.rejects(
      () =>
        orderService.createPendingOrderWithReservation({
          customerId: users.customerA._id,
          input: {
            items: [{ itemType: 'catalog', productId: String(cheapDrink._id), quantity: 1 }],
            deliveryAddress: validAddress(),
            idempotencyKey: 'min-order-0001',
          },
        }),
      (err) => err.code === 'MINIMUM_ORDER_AMOUNT'
    );

    // 5. PRICE_CHANGED rejection creates ZERO orders, ZERO reservations, ZERO stock movements
    const movesBeforeDrift = await models.StockMovement.countDocuments({});
    await assert.rejects(
      () =>
        orderService.createPendingOrderWithReservation({
          customerId: users.customerA._id,
          input: {
            items: [{ itemType: 'catalog', productId: String(activePizza._id), sizeId: 'medium', quantity: 1 }],
            deliveryAddress: validAddress(),
            expectedTotalAmount: 1000, // Deliberately stale expected total
            idempotencyKey: 'price-drift-0001',
          },
        }),
      (err) =>
        err.statusCode === 409 &&
        err.code === 'PRICE_CHANGED' &&
        err.details.recalculatedPricing.totalAmount === activePizza.basePrice + 14000
    );
    assert.equal(await models.Order.countDocuments({}), 0);
    assert.equal(await models.Reservation.countDocuments({}), 0);
    assert.equal(await models.StockMovement.countDocuments({}), movesBeforeDrift);

    // 6. Untracked-only order (drink only) -> creates Order with NO Reservation document
    const drinkOrderRes = await orderService.createPendingOrderWithReservation({
      customerId: users.customerA._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(activeDrink._id), quantity: 2 }],
        deliveryAddress: validAddress(),
        expectedTotalAmount: activeDrink.basePrice * 2,
        idempotencyKey: 'untracked-only-0001',
      },
    });
    assert.equal(drinkOrderRes.idempotentReplay, false);
    assert.equal(drinkOrderRes.reservation, null);
    assert.equal(drinkOrderRes.order.totalAmount, activeDrink.basePrice * 2);
    assert.equal(drinkOrderRes.order.taxAmount, 0);
    assert.equal(drinkOrderRes.order.deliveryFeeAmount, 0);

    // 7. Mixed tracked (standard + custom) + untracked order -> exact server pricing + immutable snapshots
    const mixedInput = {
      items: [
        { itemType: 'catalog', productId: String(activePizza._id), sizeId: 'medium', quantity: 1 },
        {
          itemType: 'custom',
          sizeId: 'large',
          baseId: String(baseIng._id),
          sauceId: String(sauceIng._id),
          cheeseId: String(cheeseIng._id),
          vegetableIds: [String(vegIng._id)],
          meatIds: [String(meatIng._id)],
          quantity: 1,
        },
        { itemType: 'catalog', productId: String(activeDrink._id), quantity: 1 },
      ],
      deliveryAddress: validAddress(),
      deliveryNotes: 'Ring bell twice',
      idempotencyKey: 'mixed-order-0001',
    };

    const mixedRes = await orderService.createPendingOrderWithReservation({
      customerId: users.customerA._id,
      input: mixedInput,
    });
    const expectedCatalogUnit = activePizza.basePrice + 14000;
    const expectedCustomUnit =
      26000 +
      baseIng.priceAdjustment +
      sauceIng.priceAdjustment +
      cheeseIng.priceAdjustment +
      vegIng.priceAdjustment +
      meatIng.priceAdjustment;
    const expectedTotal = expectedCatalogUnit + expectedCustomUnit + activeDrink.basePrice;

    assert.equal(mixedRes.order.totalAmount, expectedTotal);
    assert.equal(mixedRes.order.paymentStatus, 'pending');
    assert.equal(mixedRes.order.fulfillmentStatus, 'awaiting_payment');
    assert.ok(mixedRes.order.paymentExpiresAt instanceof Date);
    assert.ok(mixedRes.reservation);
    assert.equal(mixedRes.reservation.status, 'active');

    // Mutate catalog price after checkout -> immutable snapshot & same-key replay stay untouched!
    await models.Pizza.updateOne({ _id: activePizza._id }, { $set: { basePrice: 999900 } });
    const replayAfterPriceEdit = await orderService.createPendingOrderWithReservation({
      customerId: users.customerA._id,
      input: mixedInput,
    });
    assert.equal(replayAfterPriceEdit.idempotentReplay, true);
    assert.equal(String(replayAfterPriceEdit.order._id), String(mixedRes.order._id));
    assert.equal(replayAfterPriceEdit.order.totalAmount, expectedTotal);

    // Same customer + same key + different payload -> 409 IDEMPOTENCY_CONFLICT
    await assert.rejects(
      () =>
        orderService.createPendingOrderWithReservation({
          customerId: users.customerA._id,
          input: { ...mixedInput, deliveryNotes: 'Changed note payload' },
        }),
      (err) => err.statusCode === 409 && err.code === 'IDEMPOTENCY_CONFLICT'
    );

    // Cross-customer isolation: Customer B can reuse the exact same idempotencyKey safely!
    const custBRes = await orderService.createPendingOrderWithReservation({
      customerId: users.customerB._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(activeDrink._id), quantity: 1 }],
        deliveryAddress: validAddress({ recipientName: 'Customer Beta' }),
        idempotencyKey: 'mixed-order-0001',
      },
    });
    assert.equal(custBRes.idempotentReplay, false);
    assert.notEqual(String(custBRes.order._id), String(mixedRes.order._id));
  } finally {
    await env.rs.stop();
  }
});

// ---------------------------------------------------------------------------
// 3. Concurrency Contention, Identical Concurrent Keys, Stock Rollback & Injected Failure Rollback
// ---------------------------------------------------------------------------
test('STEP 23 Integration — Concurrent stock contention, concurrent identical idempotency keys, insufficient stock rollback & injected tx failure rollback', async () => {
  const env = await setupSeededCommerceEnv();

  try {
    const { orderService, models, users, pizzas, ingredients } = env;
    const pizza = pizzas.find((p) => p.isActive && p.itemKind === 'pizza');
    const firstRecipeIngId = pizza.recipe[0].ingredient;

    // Limit the first recipe ingredient to ONLY 2 units available -> only ONE regular qty=2 checkout can win!
    await models.Ingredient.updateOne(
      { _id: firstRecipeIngId },
      { $set: { availableStock: 2, reservedStock: 0 } }
    );

    // 1. Insufficient stock (request qty 3 > 2 available) -> full transaction abort, zero partial reservations
    const orderCountBefore = await models.Order.countDocuments({});
    const resCountBefore = await models.Reservation.countDocuments({});
    const moveCountBefore = await models.StockMovement.countDocuments({});

    await assert.rejects(
      () =>
        orderService.createPendingOrderWithReservation({
          customerId: users.customerA._id,
          input: {
            items: [{ itemType: 'catalog', productId: String(pizza._id), sizeId: 'regular', quantity: 3 }],
            deliveryAddress: validAddress(),
            idempotencyKey: 'insufficient-0001',
          },
        }),
      (err) =>
        err.statusCode === 409 &&
        err.code === 'OUT_OF_STOCK' &&
        err.details.unavailableIngredientIds.includes(String(firstRecipeIngId))
    );
    assert.equal(await models.Order.countDocuments({}), orderCountBefore);
    assert.equal(await models.Reservation.countDocuments({}), resCountBefore);
    assert.equal(await models.StockMovement.countDocuments({}), moveCountBefore);

    // 2. Concurrent checkout contention: Customer A and Customer B race for the exact last 2 units!
    const [raceA, raceB] = await Promise.allSettled([
      orderService.createPendingOrderWithReservation({
        customerId: users.customerA._id,
        input: {
          items: [{ itemType: 'catalog', productId: String(pizza._id), sizeId: 'regular', quantity: 2 }],
          deliveryAddress: validAddress(),
          idempotencyKey: 'race-cust-a-0001',
        },
      }),
      orderService.createPendingOrderWithReservation({
        customerId: users.customerB._id,
        input: {
          items: [{ itemType: 'catalog', productId: String(pizza._id), sizeId: 'regular', quantity: 2 }],
          deliveryAddress: validAddress({ recipientName: 'Customer Beta' }),
          idempotencyKey: 'race-cust-b-0001',
        },
      }),
    ]);

    const fulfilled = [raceA, raceB].filter((r) => r.status === 'fulfilled');
    const rejected = [raceA, raceB].filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, 'OUT_OF_STOCK');

    const limitedIngAfter = await models.Ingredient.findById(firstRecipeIngId).lean();
    assert.equal(limitedIngAfter.availableStock, 2);
    assert.equal(limitedIngAfter.reservedStock, 2);
    assert.equal(limitedIngAfter.lastLowStockAlertAt, null); // Never mutated by reserve!

    // 3. Concurrent identical idempotency keys from same customer create at most ONE order
    await models.Ingredient.updateOne(
      { _id: firstRecipeIngId },
      { $set: { availableStock: 50, reservedStock: 2 } }
    );
    const sameKeyPayload = {
      items: [{ itemType: 'catalog', productId: String(pizza._id), sizeId: 'regular', quantity: 1 }],
      deliveryAddress: validAddress(),
      idempotencyKey: 'concurrent-idem-key-9999',
    };
    const [dup1, dup2] = await Promise.all([
      orderService.createPendingOrderWithReservation({
        customerId: users.customerA._id,
        input: sameKeyPayload,
      }),
      orderService.createPendingOrderWithReservation({
        customerId: users.customerA._id,
        input: sameKeyPayload,
      }),
    ]);
    assert.equal(String(dup1.order._id), String(dup2.order._id));
    assert.equal(
      await models.Order.countDocuments({ checkoutIdempotencyKey: 'concurrent-idem-key-9999' }),
      1
    );

    // 4. Injected transaction failure before commit rolls back Order, Reservation, Ingredient & StockMovement cleanly
    const envRollback = await setupSeededCommerceEnv({
      testHooks: {
        afterReserveBeforeCommit: async () => {
          throw new Error('DELIBERATE_CHECKOUT_TX_ROLLBACK');
        },
      },
    });
    try {
      const rbPizza = envRollback.pizzas.find((p) => p.isActive && p.itemKind === 'pizza');
      const rbMovesBefore = await envRollback.models.StockMovement.countDocuments({});
      await assert.rejects(
        () =>
          envRollback.orderService.createPendingOrderWithReservation({
            customerId: envRollback.users.customerA._id,
            input: {
              items: [{ itemType: 'catalog', productId: String(rbPizza._id), sizeId: 'regular', quantity: 1 }],
              deliveryAddress: validAddress(),
              idempotencyKey: 'rollback-tx-0001',
            },
          }),
        /DELIBERATE_CHECKOUT_TX_ROLLBACK/
      );
      assert.equal(await envRollback.models.Order.countDocuments({}), 0);
      assert.equal(await envRollback.models.Reservation.countDocuments({}), 0);
      assert.equal(await envRollback.models.StockMovement.countDocuments({}), rbMovesBefore);
      const anyReserved = await envRollback.models.Ingredient.countDocuments({ reservedStock: { $gt: 0 } });
      assert.equal(anyReserved, 0);
    } finally {
      await envRollback.rs.stop();
    }
  } finally {
    await env.rs.stop();
  }
});

// ---------------------------------------------------------------------------
// 4. Consumption, Release, Sweeper (Tracked + Untracked + In-Flight Deferral + Races) & State Machine
// ---------------------------------------------------------------------------
test('STEP 23 Integration — Consumption, release, idempotency, expiration sweep (tracked/untracked/concurrent/in-flight), late-payment D-06 & order state machine', async () => {
  const env = await setupSeededCommerceEnv();

  try {
    const { orderService, reservationService, models, users, pizzas } = env;
    const pizza = pizzas.find((p) => p.isActive && p.itemKind === 'pizza');
    const drink = pizzas.find((p) => p.isActive && p.itemKind === 'drink');
    const firstIngId = pizza.recipe[0].ingredient;
    const baseTime = new Date('2026-12-31T08:00:00.000Z');

    // A. Successful consumption + repeated consumption idempotency + state machine transitions
    const ingBeforeA = await models.Ingredient.findById(firstIngId).lean();
    const orderA = await orderService.createPendingOrderWithReservation({
      customerId: users.customerA._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(pizza._id), sizeId: 'regular', quantity: 2 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 'consume-flow-0001',
      },
      now: baseTime,
    });

    // Untrusted consumption attempt rejected
    await assert.rejects(
      () =>
        reservationService.consumeReservationForVerifiedPayment({
          orderId: orderA.order._id,
          paymentVerificationContext: { verified: false },
        }),
      (err) => err.code === 'PAYMENT_VERIFICATION_REQUIRED'
    );

    // Unpaid fulfillment transition rejected by state machine
    await assert.rejects(
      () =>
        orderService.transitionOrderFulfillmentStatus({
          orderId: orderA.order._id,
          nextFulfillmentStatus: 'in_kitchen',
          actorId: users.adminUser._id,
        }),
      (err) => err.code === 'UNPAID_ORDER_FORBIDDEN'
    );

    // Verified payment consumes reservation atomically
    const verifyCtxA = {
      verified: true,
      trustedSource: TRUSTED_PAYMENT_SOURCE,
      gatewayPaymentId: 'pay_test_0001',
      verifiedAmount: orderA.order.totalAmount,
    };
    const consumedA = await reservationService.consumeReservationForVerifiedPayment({
      orderId: orderA.order._id,
      paymentVerificationContext: verifyCtxA,
      actorId: users.customerA._id,
      now: new Date(baseTime.getTime() + 60_000),
    });
    assert.equal(consumedA.status, 'CONSUMED');
    assert.equal(consumedA.idempotentReplay, false);
    assert.equal(consumedA.order.paymentStatus, 'paid');
    assert.equal(consumedA.order.fulfillmentStatus, 'order_received');
    assert.equal(consumedA.reservation.status, 'consumed');

    const ingAfterConsumeA = await models.Ingredient.findById(firstIngId).lean();
    const expectedUsed = pizza.recipe[0].quantity * 2;
    assert.equal(ingAfterConsumeA.availableStock, ingBeforeA.availableStock - expectedUsed);
    assert.equal(ingAfterConsumeA.reservedStock, ingBeforeA.reservedStock);

    // Repeated consumption is an exact-once idempotent replay (zero duplicate stock deductions!)
    const consumedReplay = await reservationService.consumeReservationForVerifiedPayment({
      orderId: orderA.order._id,
      paymentVerificationContext: verifyCtxA,
      now: new Date(baseTime.getTime() + 120_000),
    });
    assert.equal(consumedReplay.idempotentReplay, true);
    const ingAfterReplayA = await models.Ingredient.findById(firstIngId).lean();
    assert.equal(ingAfterReplayA.availableStock, ingAfterConsumeA.availableStock);
    assert.equal(
      await models.StockMovement.countDocuments({ order: orderA.order._id, movementType: 'consume' }),
      orderA.reservation.items.length
    );

    // Cannot release a consumed reservation
    await assert.rejects(
      () =>
        reservationService.releaseReservationForOrder({
          orderId: orderA.order._id,
          reason: 'late_cancel_attempt',
        }),
      (err) => err.code === 'ORDER_ALREADY_PAID'
    );

    // State machine: reject skipped stage (order_received -> delivered), allow valid chain, reject backward
    await assert.rejects(
      () =>
        orderService.transitionOrderFulfillmentStatus({
          orderId: orderA.order._id,
          nextFulfillmentStatus: 'delivered',
          actorId: users.adminUser._id,
        }),
      (err) => err.code === 'INVALID_ORDER_TRANSITION'
    );
    const stKitchen = await orderService.transitionOrderFulfillmentStatus({
      orderId: orderA.order._id,
      nextFulfillmentStatus: 'in_kitchen',
      actorId: users.adminUser._id,
    });
    assert.equal(stKitchen.fulfillmentStatus, 'in_kitchen');
    const stDelivery = await orderService.transitionOrderFulfillmentStatus({
      orderId: orderA.order._id,
      nextFulfillmentStatus: 'sent_to_delivery',
      actorId: users.adminUser._id,
    });
    assert.equal(stDelivery.fulfillmentStatus, 'sent_to_delivery');
    const stDelivered = await orderService.transitionOrderFulfillmentStatus({
      orderId: orderA.order._id,
      nextFulfillmentStatus: 'delivered',
      actorId: users.adminUser._id,
    });
    assert.equal(stDelivered.fulfillmentStatus, 'delivered');
    await assert.rejects(
      () =>
        orderService.transitionOrderFulfillmentStatus({
          orderId: orderA.order._id,
          nextFulfillmentStatus: 'in_kitchen',
          actorId: users.adminUser._id,
        }),
      (err) => err.code === 'INVALID_ORDER_TRANSITION'
    );

    // B. Successful release + repeated release idempotency + late payment D-06 guard
    const orderB = await orderService.createPendingOrderWithReservation({
      customerId: users.customerA._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(pizza._id), sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 'release-flow-0001',
      },
      now: baseTime,
    });
    const relB = await reservationService.releaseReservationForOrder({
      orderId: orderB.order._id,
      reason: 'customer_cancelled_unpaid',
      now: new Date(baseTime.getTime() + 30_000),
    });
    assert.equal(relB.released, true);
    assert.equal(relB.reservation.status, 'released');
    assert.equal(relB.order.fulfillmentStatus, 'cancelled');

    const relBReplay = await reservationService.releaseReservationForOrder({
      orderId: orderB.order._id,
      reason: 'customer_cancelled_unpaid',
      now: new Date(baseTime.getTime() + 40_000),
    });
    assert.equal(relBReplay.idempotentReplay, true);
    assert.equal(
      await models.StockMovement.countDocuments({ order: orderB.order._id, movementType: 'release' }),
      orderB.reservation.items.length
    );

    // Late verified payment on cancelled/released order -> D-06 late_payment_refund_required (never resurrects!)
    const latePayB = await reservationService.consumeReservationForVerifiedPayment({
      orderId: orderB.order._id,
      paymentVerificationContext: {
        verified: true,
        trustedSource: TRUSTED_PAYMENT_SOURCE,
        gatewayPaymentId: 'pay_test_late_001',
        verifiedAmount: orderB.order.totalAmount,
      },
      now: new Date(baseTime.getTime() + 20 * 60_000),
    });
    assert.equal(latePayB.status, 'LATE_PAYMENT_REFUND_REQUIRED');
    assert.equal(latePayB.latePaymentFlagged, true);
    assert.equal(latePayB.order.fulfillmentStatus, 'cancelled');
    assert.equal(latePayB.order.reconciliationStatus, 'late_payment_refund_required');

    // C. Consumption vs Expiration Deadline Check BEFORE sweeper has even run!
    const orderExpiredUnSwept = await orderService.createPendingOrderWithReservation({
      customerId: users.customerA._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(pizza._id), sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 'expired-before-sweep-0001',
      },
      now: baseTime,
    });
    const lateBeforeSweep = await reservationService.consumeReservationForVerifiedPayment({
      orderId: orderExpiredUnSwept.order._id,
      paymentVerificationContext: {
        verified: true,
        trustedSource: TRUSTED_PAYMENT_SOURCE,
        gatewayPaymentId: 'pay_test_late_002',
        verifiedAmount: orderExpiredUnSwept.order.totalAmount,
      },
      now: new Date(baseTime.getTime() + 16 * 60_000), // > 15 min hold!
    });
    assert.equal(lateBeforeSweep.status, 'LATE_PAYMENT_REFUND_REQUIRED');
    assert.equal(lateBeforeSweep.order.fulfillmentStatus, 'cancelled');
    assert.equal(lateBeforeSweep.reservation.status, 'released');

    // D. Sweeper: Tracked expired order + Untracked-only expired order + In-flight uncertain payment deferral + Concurrent sweeper!
    const expTracked = await orderService.createPendingOrderWithReservation({
      customerId: users.customerA._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(pizza._id), sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 'sweep-tracked-0001',
      },
      now: baseTime,
    });
    const expUntracked = await orderService.createPendingOrderWithReservation({
      customerId: users.customerA._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(drink._id), quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 'sweep-untracked-0001',
      },
      now: baseTime,
    });
    const expInflight = await orderService.createPendingOrderWithReservation({
      customerId: users.customerB._id,
      input: {
        items: [{ itemType: 'catalog', productId: String(pizza._id), sizeId: 'regular', quantity: 1 }],
        deliveryAddress: validAddress(),
        idempotencyKey: 'sweep-inflight-0001',
      },
      now: baseTime,
    });
    await models.Payment.create({
      order: expInflight.order._id,
      gateway: 'razorpay',
      gatewayOrderId: 'order_test_inflight_001',
      amount: expInflight.order.totalAmount,
      currency: 'INR',
      verificationStatus: 'pending',
    });

    const afterExpiry = new Date(baseTime.getTime() + 20 * 60_000);
    // Run TWO concurrent sweepers simultaneously -> zero double releases!
    const [sweep1, sweep2] = await Promise.all([
      reservationService.sweepExpiredUnpaidOrders({ batchSize: 10, now: afterExpiry }),
      reservationService.sweepExpiredUnpaidOrders({ batchSize: 10, now: afterExpiry }),
    ]);

    assert.equal(sweep1.sweptTrackedCount + sweep2.sweptTrackedCount, 1);
    assert.equal(sweep1.sweptUntrackedCount + sweep2.sweptUntrackedCount, 1);
    assert.ok(sweep1.deferredForReconciliationCount + sweep2.deferredForReconciliationCount >= 1);

    const trackedAfter = await models.Order.findById(expTracked.order._id).lean();
    const untrackedAfter = await models.Order.findById(expUntracked.order._id).lean();
    const inflightAfter = await models.Order.findById(expInflight.order._id).lean();
    assert.equal(trackedAfter.fulfillmentStatus, 'cancelled');
    assert.equal(untrackedAfter.fulfillmentStatus, 'cancelled');
    assert.equal(inflightAfter.fulfillmentStatus, 'awaiting_payment'); // Safely deferred!
    assert.equal(inflightAfter.reconciliationStatus, 'payment_state_uncertain');

    // Exact-once release movement check
    assert.equal(
      await models.StockMovement.countDocuments({ order: expTracked.order._id, movementType: 'release' }),
      expTracked.reservation.items.length
    );
  } finally {
    await env.rs.stop();
  }
});

// ---------------------------------------------------------------------------
// 5. Additive Commerce Index Provisioning (40 -> 42) & Reservation NO-TTL Invariant
// ---------------------------------------------------------------------------
test('STEP 23 Isolated Replica Set — Guarded provisionCommerceSchema (40->42 additive indexes, replay idempotency & Reservation NO-TTL)', async () => {
  const rs = await startIsolatedReplicaSet({
    User: UserBase.schema,
    AuthToken: AuthTokenBase.schema,
    AuthSession: AuthSessionBase.schema,
  });

  try {
    const uri = buildLocalRsUri(rs);
    const db = rs.connection.db;

    // Simulate exact 40-index Phase 04 Atlas baseline (before Step 23's +2 additive commerce indexes)
    for (const colName of ['orders', 'payments', 'pizzas', 'ingredients', 'stockmovements', 'reservations']) {
      await db.createCollection(colName);
    }
    await runProvisionCatalogSchema({ mode: 'apply', uri, expectedDbName: rs.dbName });
    await db.collection('orders').createIndex({ orderNumber: 1 }, { name: 'orderNumber_1', unique: true, sparse: true });
    await db.collection('orders').createIndex({ customer: 1, createdAt: -1 }, { name: 'customer_1_createdAt_-1' });
    await db.collection('orders').createIndex({ fulfillmentStatus: 1, paymentStatus: 1, createdAt: -1 }, { name: 'fulfillmentStatus_1_paymentStatus_1_createdAt_-1' });
    await db.collection('payments').createIndex({ gateway: 1, gatewayOrderId: 1 }, { name: 'gateway_1_gatewayOrderId_1', unique: true });
    await db.collection('payments').createIndex({ gateway: 1, gatewayPaymentId: 1 }, { name: 'gateway_1_gatewayPaymentId_1', unique: true, partialFilterExpression: { gatewayPaymentId: { $type: 'string' } } });
    await db.collection('payments').createIndex({ order: 1, createdAt: -1 }, { name: 'order_1_createdAt_-1' });

    // 1. Dry-run sees 40 indexes, exactly 2 missing additive indexes, performs 0 writes
    const dryRes = await runProvisionCommerceSchema({ mode: 'dry-run', uri, expectedDbName: rs.dbName });
    assert.equal(dryRes.status, 'PASS');
    assert.equal(dryRes.appliedWrites, false);
    assert.equal(dryRes.databaseTotalsBefore.collectionCount, 9);
    assert.equal(dryRes.databaseTotalsBefore.totalIndexes, 40);
    assert.equal(dryRes.reservationHasTtl, false);

    // 2. Apply moves 40 -> 42 indexes cleanly
    const applyRes = await runProvisionCommerceSchema({ mode: 'apply', uri, expectedDbName: rs.dbName });
    assert.equal(applyRes.status, 'PASS');
    assert.equal(applyRes.appliedWrites, true);
    assert.deepEqual(applyRes.createdIndexes.sort(), [
      'orders.customer_1_checkoutIdempotencyKey_1',
      'payments.verificationStatus_1_reconciliationStatus_1_createdAt_-1',
    ]);
    assert.equal(applyRes.databaseTotalsBefore.totalIndexes, 40);
    assert.equal(applyRes.databaseTotalsAfter.totalIndexes, 42);
    assert.equal(applyRes.reservationHasTtl, false);

    // 3. Re-run apply -> idempotent (0 writes, 42 indexes)
    const replayRes = await runProvisionCommerceSchema({ mode: 'apply', uri, expectedDbName: rs.dbName });
    assert.equal(replayRes.status, 'PASS');
    assert.equal(replayRes.appliedWrites, false);
    assert.equal(replayRes.createdIndexes.length, 0);
    assert.equal(replayRes.databaseTotalsAfter.totalIndexes, 42);
  } finally {
    await rs.stop();
  }
});
