const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Strict isolation guard: never enable automatic DDL.
mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const PizzaBase = require('../models/Pizza');
const IngredientBase = require('../models/Ingredient');
const StockMovementBase = require('../models/StockMovement');
const {
  SEED_INGREDIENTS,
  SEED_PRODUCTS,
  buildInitialRestockIdempotencyKey,
} = require('../data/catalogSeedData');
const {
  APPROVED_CATALOG_SCHEMA_SPEC,
  parseCliArgs: parseProvisionCliArgs,
  validateTargetUri: validateProvisionTargetUri,
  runProvisionCatalogSchema,
} = require('../scripts/provisionCatalogSchema');
const {
  parseCliArgs: parseSeedCliArgs,
  validateSeedTargetUri,
  validateSeedDatasetIntegrity,
  runSeedCatalog,
} = require('../scripts/seedCatalog');
const {
  startIsolatedReplicaSet,
  assertStrictLocalTestUri,
} = require('./helpers/isolatedReplicaSet');

function oid() {
  return new mongoose.Types.ObjectId();
}

async function getValidationError(doc) {
  try {
    await doc.validate();
    return null;
  } catch (err) {
    return err;
  }
}

function hasIndex(schema, expectedFields, optionPredicate = () => true) {
  return schema.indexes().some(([fields, opts]) => {
    const keysA = Object.keys(fields);
    const keysB = Object.keys(expectedFields);
    if (keysA.length !== keysB.length) return false;
    const match = keysB.every((k) => fields[k] === expectedFields[k]);
    return match && optionPredicate(opts || {});
  });
}

function buildLocalRsUri(rs) {
  const uri = `mongodb://127.0.0.1:${rs.port}/${rs.dbName}?replicaSet=${rs.replicaSetName}&directConnection=true`;
  assertStrictLocalTestUri(uri, rs.port, rs.dbName);
  return uri;
}

test('STEP 16 Schema — backward compatibility, canonical itemKind/isPizza virtual, sizes, and additive indexes', async () => {
  const baseId = oid();
  const sauceId = oid();

  // 1. Legacy Phase 02 pizza payload still validates cleanly with safe defaults
  const legacyPizza = new PizzaBase({
    name: 'Legacy Classic Pizza',
    description: 'Validates identically to Phase 02 without optional Phase 04 fields.',
    image: 'pizza-veggie.jpg',
    recipe: [{ ingredient: baseId, quantity: 1 }],
    basePrice: 34900,
  });
  assert.equal(await getValidationError(legacyPizza), null);
  assert.equal(legacyPizza.itemKind, 'pizza');
  assert.equal(legacyPizza.isPizza, true);
  assert.equal(legacyPizza.category, 'classic');
  assert.equal(legacyPizza.heatLevel, 'None');
  assert.equal(legacyPizza.featured, false);
  assert.equal(legacyPizza.currency, 'INR');
  assert.equal(legacyPizza.sizeOptions.length, 3);
  assert.deepEqual(
    legacyPizza.sizeOptions.map((s) => s.id),
    ['regular', 'medium', 'large']
  );

  // 2. Non-pizza catalog items validate cleanly without weakening pizza rules
  const sideItem = new PizzaBase({
    slug: 'garlic-bread-test',
    name: 'Garlic Bread Test',
    description: 'Warm oven-baked garlic bread with herb butter.',
    image: 'chef-dough.jpg',
    itemKind: 'side',
    category: 'sides',
    tags: ['sides', 'vegetarian'],
    recipe: [{ ingredient: baseId, quantity: 1 }],
    basePrice: 17900,
  });
  assert.equal(await getValidationError(sideItem), null);
  assert.equal(sideItem.isPizza, false);
  assert.equal(sideItem.sizeOptions.length, 0);

  const drinkItem = new PizzaBase({
    slug: 'citrus-cooler-test',
    name: 'Citrus Cooler Test',
    description: 'Chilled sparkling blood orange cooler with mint.',
    image: 'cheese-pull-slice.jpg',
    itemKind: 'drink',
    category: 'drinks',
    recipe: [],
    basePrice: 12900,
  });
  assert.equal(await getValidationError(drinkItem), null);
  assert.equal(drinkItem.isPizza, false);
  assert.equal(drinkItem.recipe.length, 0);

  // 3. Ingredient preserves 5 categories, optional visualMeta/slug, and stock alert computation
  const ing = new IngredientBase({
    slug: 'base-test-dough',
    name: 'Test Artisan Dough',
    category: 'base',
    priceAdjustment: 19900,
    availableStock: 25,
    reservedStock: 10,
    lowStockThreshold: 20,
    stockAlertState: IngredientBase.computeStockAlertState(25, 10, 20),
    visualMeta: { crustTone: '#c9853b', rimShade: '#8c4c1b', note: 'Crisp rim' },
  });
  assert.equal(await getValidationError(ing), null);
  assert.equal(ing.unreservedStock, 15);
  assert.equal(ing.stockAlertState, 'low_stock');
  assert.equal(IngredientBase.computeStockAlertState(0, 0, 20), 'out_of_stock');
  assert.equal(IngredientBase.computeStockAlertState(100, 10, 20), 'normal');

  // 4. Verify required additive indexes exist on Pizza & Ingredient while preserving existing indexes
  assert.equal(hasIndex(PizzaBase.schema, { name: 1 }, (o) => o.unique === true), true);
  assert.equal(hasIndex(PizzaBase.schema, { isActive: 1, basePrice: 1 }), true);
  assert.equal(hasIndex(PizzaBase.schema, { category: 1, isActive: 1 }), true);
  assert.equal(hasIndex(PizzaBase.schema, { featured: 1, isActive: 1 }), true);
  assert.equal(
    hasIndex(
      PizzaBase.schema,
      { slug: 1 },
      (o) =>
        o.unique === true &&
        o.partialFilterExpression &&
        o.partialFilterExpression.slug &&
        o.partialFilterExpression.slug.$type === 'string'
    ),
    true
  );
  assert.equal(
    hasIndex(
      IngredientBase.schema,
      { slug: 1 },
      (o) =>
        o.unique === true &&
        o.partialFilterExpression &&
        o.partialFilterExpression.slug &&
        o.partialFilterExpression.slug.$type === 'string'
    ),
    true
  );

  // Confirm duplicate ingredient ref is rejected even on non-pizza side items
  const dupSideErr = await getValidationError(
    new PizzaBase({
      name: 'Duplicate Side Recipe',
      description: 'Side with duplicate ingredient references.',
      image: 'chef-dough.jpg',
      itemKind: 'side',
      category: 'sides',
      recipe: [
        { ingredient: sauceId, quantity: 1 },
        { ingredient: sauceId, quantity: 2 },
      ],
      basePrice: 15000,
    })
  );
  assert.ok(dupSideErr && dupSideErr.errors.recipe);
});

test('STEP 16 Validation — rejects missing required fields, bad categories, bad sizes, non-integer prices, and stock invariant violations', async () => {
  const ingId = oid();

  // Required product fields missing
  const missingErr = await getValidationError(new PizzaBase({}));
  assert.ok(missingErr.errors.name);
  assert.ok(missingErr.errors.description);
  assert.ok(missingErr.errors.image);
  assert.ok(missingErr.errors.basePrice);
  assert.ok(missingErr.errors.recipe);

  // Invalid category enum & itemKind/category mismatch
  const badCategoryErr = await getValidationError(
    new PizzaBase({
      name: 'Invalid Category Pizza',
      description: 'Pizza with unsupported category.',
      image: 'hero-pizza.jpg',
      itemKind: 'pizza',
      category: 'seafood-special',
      recipe: [{ ingredient: ingId, quantity: 1 }],
      basePrice: 40000,
    })
  );
  assert.ok(badCategoryErr && badCategoryErr.errors.category);

  const mismatchKindErr = await getValidationError(
    new PizzaBase({
      name: 'Drink Marked As Pizza',
      description: 'Pizza itemKind assigned drinks category.',
      image: 'hero-pizza.jpg',
      itemKind: 'pizza',
      category: 'drinks',
      recipe: [{ ingredient: ingId, quantity: 1 }],
      basePrice: 40000,
    })
  );
  assert.ok(mismatchKindErr && mismatchKindErr.errors.category);

  // Invalid size options: unknown id, duplicate ids, non-integer priceDelta, non-pizza with sizes
  const badSizeErr = await getValidationError(
    new PizzaBase({
      name: 'Invalid Size Pizza',
      description: 'Pizza with invalid size option values.',
      image: 'hero-pizza.jpg',
      itemKind: 'pizza',
      category: 'classic',
      recipe: [{ ingredient: ingId, quantity: 1 }],
      basePrice: 399.5,
      sizeOptions: [
        { id: 'giant', label: 'Giant', shortLabel: 'XL', priceDelta: -50, recipeMultiplier: 9 },
      ],
    })
  );
  assert.ok(badSizeErr.errors.basePrice);
  assert.ok(badSizeErr.errors['sizeOptions.0.id']);
  assert.ok(badSizeErr.errors['sizeOptions.0.priceDelta']);
  assert.ok(badSizeErr.errors['sizeOptions.0.recipeMultiplier']);

  const dupSizeErr = await getValidationError(
    new PizzaBase({
      name: 'Duplicate Size Pizza',
      description: 'Pizza with duplicate regular size option.',
      image: 'hero-pizza.jpg',
      itemKind: 'pizza',
      category: 'classic',
      recipe: [{ ingredient: ingId, quantity: 1 }],
      basePrice: 39900,
      sizeOptions: [
        { id: 'regular', label: 'Regular (9")', shortLabel: 'Regular', priceDelta: 0, recipeMultiplier: 1 },
        { id: 'regular', label: 'Regular Dup', shortLabel: 'Regular', priceDelta: 5000, recipeMultiplier: 1 },
      ],
    })
  );
  assert.ok(dupSizeErr && dupSizeErr.errors.sizeOptions);

  const nonPizzaWithSizesErr = await getValidationError(
    new PizzaBase({
      name: 'Drink With Pizza Sizes',
      description: 'Drink incorrectly defining pizza size tiers.',
      image: 'cheese-pull-slice.jpg',
      itemKind: 'drink',
      category: 'drinks',
      recipe: [],
      basePrice: 12900,
      sizeOptions: PizzaBase.DEFAULT_SIZE_OPTIONS,
    })
  );
  assert.ok(nonPizzaWithSizesErr && nonPizzaWithSizesErr.errors.sizeOptions);

  // Stock invariant violation: reservedStock > availableStock & bad hex color in visualMeta
  const badStockErr = await getValidationError(
    new IngredientBase({
      slug: 'bad-stock-ing',
      name: 'Bad Stock Ingredient',
      category: 'cheese',
      priceAdjustment: 49.99,
      availableStock: 10,
      reservedStock: 12,
      visualMeta: { cheeseTint: 'not-a-hex' },
    })
  );
  assert.ok(badStockErr.errors.priceAdjustment);
  assert.ok(badStockErr.errors.reservedStock);
  assert.ok(badStockErr.errors['visualMeta.cheeseTint']);
});

test('STEP 16 Safety Guards — CLI flags, invalid target rejection, and dataset asset verification', () => {
  // Provisioning CLI & target checks
  assert.equal(parseProvisionCliArgs([]).mode, 'dry-run');
  assert.equal(parseProvisionCliArgs(['--apply']).mode, 'apply');
  assert.throws(() => parseProvisionCliArgs(['--dry-run', '--apply']), /Contradictory/);
  assert.throws(() => parseProvisionCliArgs(['--atlas-dry-run', '--apply']), /strictly read-only/);
  assert.throws(() => parseProvisionCliArgs(['--drop']), /Unsupported/);

  assert.throws(
    () =>
      validateProvisionTargetUri({
        uri: 'mongodb+srv://u:p@pizzarushcluster.9hsb7kf.mongodb.net/pizza_rush',
        mode: 'apply',
        atlasDryRun: false,
      }),
    /Live Atlas writes are blocked/i
  );
  assert.throws(
    () =>
      validateProvisionTargetUri({
        uri: 'mongodb://127.0.0.1:27017/pizza_rush',
        mode: 'apply',
        atlasDryRun: false,
      }),
    /Refusing to target database "pizza_rush"/i
  );

  // Seed CLI & target checks
  assert.equal(parseSeedCliArgs([]).mode, 'dry-run');
  assert.throws(() => parseSeedCliArgs(['--dry-run', '--apply']), /Contradictory/);
  assert.throws(() => parseSeedCliArgs(['--wipe']), /Unsupported/);

  assert.throws(
    () =>
      validateSeedTargetUri({
        uri: 'mongodb+srv://u:p@pizzarushcluster.9hsb7kf.mongodb.net/pizza_rush',
      }),
    /Atlas targets are strictly forbidden/i
  );
  assert.throws(
    () => validateSeedTargetUri({ uri: 'mongodb://192.168.1.50:27017/pizza_rush_test' }),
    /non-loopback host/i
  );
  assert.throws(
    () => validateSeedTargetUri({ uri: 'mongodb://127.0.0.1:27028/pizza_rush' }),
    /refusing to seed reserved or live database/i
  );
  assert.throws(
    () =>
      validateSeedTargetUri({
        uri: 'mongodb://127.0.0.1:27028/pizza_rush_test_a',
        expectedDbName: 'pizza_rush_test_b',
      }),
    /Database target mismatch/i
  );

  // Seed dataset integrity & local studio image asset verification
  const integrity = validateSeedDatasetIntegrity();
  assert.equal(integrity.ingredientCount, 25);
  assert.equal(integrity.productCount, 9);
  assert.equal(integrity.verifiedAssetsCount, 9);

  // Verify Reservation spec preserves explicit NO-TTL invariant
  const resSpec = APPROVED_CATALOG_SCHEMA_SPEC.find((s) => s.collectionName === 'reservations');
  assert.ok(resSpec);
  assert.equal(
    resSpec.indexes.some((i) => i.options.expireAfterSeconds !== undefined),
    false
  );
});

test('STEP 16 Isolated Replica Set — index provisioning dry-run/apply/conflict, seed dry-run, apply, and idempotency', async () => {
  const rs = await startIsolatedReplicaSet({ testName: 'step16-catalog-foundation' });

  try {
    const uri = buildLocalRsUri(rs);

    // 1. Provisioning dry-run performs ZERO writes
    const provDry = await runProvisionCatalogSchema({
      mode: 'dry-run',
      uri,
      expectedDbName: rs.dbName,
    });
    assert.equal(provDry.status, 'PASS');
    assert.equal(provDry.appliedWrites, false);
    assert.equal(provDry.reservationHasTtl, false);
    assert.equal(provDry.collectionsChecked, 4);
    assert.equal((await rs.connection.db.listCollections().toArray()).length, 0);

    // 2. Provisioning apply creates all 4 catalog/inventory collections & exact additive indexes
    const provApply = await runProvisionCatalogSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
    });
    assert.equal(provApply.status, 'PASS');
    assert.equal(provApply.appliedWrites, true);
    assert.equal(provApply.reservationHasTtl, false);
    assert.equal(provApply.conflicts.length, 0);
    assert.ok(provApply.createdIndexes.includes('pizzas.category_1_isActive_1'));
    assert.ok(provApply.createdIndexes.includes('pizzas.featured_1_isActive_1'));
    assert.ok(provApply.createdIndexes.includes('pizzas.slug_1'));
    assert.ok(provApply.createdIndexes.includes('ingredients.slug_1'));

    // 3. Repeated provisioning apply is idempotent (zero writes)
    const provRepeat = await runProvisionCatalogSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
    });
    assert.equal(provRepeat.status, 'PASS');
    assert.equal(provRepeat.appliedWrites, false);
    assert.equal(provRepeat.createdIndexes.length, 0);

    // 4. Seed dry-run performs ZERO writes
    const seedDry = await runSeedCatalog({
      mode: 'dry-run',
      uri,
      expectedDbName: rs.dbName,
    });
    assert.equal(seedDry.status, 'PASS');
    assert.equal(seedDry.appliedWrites, false);
    assert.equal(seedDry.plan.ingredientsToCreate, SEED_INGREDIENTS.length);
    assert.equal(seedDry.plan.stockMovementsToCreate, SEED_INGREDIENTS.filter((i) => i.initialStock > 0).length);
    assert.equal(seedDry.plan.productsToCreate, SEED_PRODUCTS.length);
    assert.equal(await rs.connection.db.collection('ingredients').countDocuments({}), 0);
    assert.equal(await rs.connection.db.collection('pizzas').countDocuments({}), 0);
    assert.equal(await rs.connection.db.collection('stockmovements').countDocuments({}), 0);

    // 5. First seed apply inserts all 25 ingredients, 24 StockMovement restocks, and 9 products transactionally
    const seedApply1 = await runSeedCatalog({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
    });
    assert.equal(seedApply1.status, 'PASS');
    assert.equal(seedApply1.appliedWrites, true);
    assert.equal(seedApply1.results.ingredientsCreated, 25);
    assert.equal(seedApply1.results.stockMovementsCreated, 24);
    assert.equal(seedApply1.results.productsCreated, 9);
    assert.equal(seedApply1.countsAfter.ingredients, 25);
    assert.equal(seedApply1.countsAfter.products, 9);
    assert.equal(seedApply1.countsAfter.seedStockMovements, 24);

    // Verify all 5 OIBSIP ingredient categories exist and stock matches initialStock
    const IngredientModel = rs.connection.model('Ingredient', IngredientBase.schema);
    const PizzaModel = rs.connection.model('Pizza', PizzaBase.schema);
    const StockMovementModel = rs.connection.model('StockMovement', StockMovementBase.schema);

    const seededIngredients = await IngredientModel.find({}).lean();
    const byCategory = seededIngredients.reduce((acc, item) => {
      acc[item.category] = (acc[item.category] || 0) + 1;
      return acc;
    }, {});
    assert.deepEqual(byCategory, { base: 5, sauce: 5, cheese: 4, vegetable: 7, meat: 4 });

    const sausage = seededIngredients.find((i) => i.slug === 'meat-smoked-sausage');
    assert.equal(sausage.availableStock, 0);
    assert.equal(sausage.stockAlertState, 'out_of_stock');

    const pepperoni = seededIngredients.find((i) => i.slug === 'meat-pepperoni');
    assert.equal(pepperoni.availableStock, 110);
    assert.equal(pepperoni.reservedStock, 0);
    assert.equal(pepperoni.stockAlertState, 'normal');

    const pepperoniMove = await StockMovementModel.findOne({
      idempotencyKey: buildInitialRestockIdempotencyKey('meat-pepperoni'),
    }).lean();
    assert.ok(pepperoniMove);
    assert.equal(pepperoniMove.movementType, 'restock');
    assert.equal(pepperoniMove.quantity, 110);
    assert.equal(String(pepperoniMove.ingredient), String(pepperoni._id));

    // Verify populated pizza recipe references and non-pizza catalog items
    const inferno = await PizzaModel.findOne({ slug: 'inferno-cupped-pepperoni' }).populate(
      'recipe.ingredient'
    );
    assert.ok(inferno);
    assert.equal(inferno.itemKind, 'pizza');
    assert.equal(inferno.isPizza, true);
    assert.equal(inferno.recipe.length, 5);
    assert.equal(inferno.sizeOptions.length, 3);
    assert.ok(inferno.recipe.every((r) => r.ingredient && r.ingredient.name));

    const moltenCake = await PizzaModel.findOne({ slug: 'molten-dark-chocolate-cake' });
    assert.ok(moltenCake);
    assert.equal(moltenCake.itemKind, 'dessert');
    assert.equal(moltenCake.isPizza, false);
    assert.equal(moltenCake.isActive, false);
    assert.equal(moltenCake.recipe.length, 0);
    assert.equal(moltenCake.sizeOptions.length, 0);

    // 6. Simulate stock consumption (-5) then re-run seed apply -> ZERO duplicates & ZERO repeated stock increments!
    await IngredientModel.updateOne({ _id: pepperoni._id }, { $inc: { availableStock: -5 } });

    const seedApply2 = await runSeedCatalog({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
    });
    assert.equal(seedApply2.status, 'PASS');
    assert.equal(seedApply2.appliedWrites, false);
    assert.equal(seedApply2.results.ingredientsCreated, 0);
    assert.equal(seedApply2.results.ingredientsSkipped, 25);
    assert.equal(seedApply2.results.stockMovementsCreated, 0);
    assert.equal(seedApply2.results.stockMovementsSkipped, 24);
    assert.equal(seedApply2.results.productsCreated, 0);
    assert.equal(seedApply2.results.productsSkipped, 9);
    assert.equal(seedApply2.countsAfter.ingredients, 25);
    assert.equal(seedApply2.countsAfter.products, 9);
    assert.equal(seedApply2.countsAfter.seedStockMovements, 24);

    // Stock remained 105 (NOT incremented back up by 110!)
    const pepperoniAfterRerun = await IngredientModel.findById(pepperoni._id).lean();
    assert.equal(pepperoniAfterRerun.availableStock, 105);

    // 7. Conflict detection: conflicting index on pizzas aborts cleanly without dropping existing index
    await rs.connection.db.collection('pizzas').dropIndex('category_1_isActive_1');
    await rs.connection.db
      .collection('pizzas')
      .createIndex({ category: -1, isActive: 1 }, { name: 'category_1_isActive_1' });

    const conflictRes = await runProvisionCatalogSchema({
      mode: 'apply',
      uri,
      expectedDbName: rs.dbName,
    });
    assert.equal(conflictRes.status, 'FAIL');
    assert.equal(conflictRes.appliedWrites, false);
    assert.ok(conflictRes.conflicts.some((c) => c.includes('pizzas.category_1_isActive_1')));
  } finally {
    await rs.stop();
  }
});
