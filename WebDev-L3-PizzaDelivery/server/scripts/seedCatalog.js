const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const { ensureSrvDnsResolvers } = require('../config/db');

// Strict non-automatic DDL guard.
mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const IngredientBase = require('../models/Ingredient');
const PizzaBase = require('../models/Pizza');
const StockMovementBase = require('../models/StockMovement');
const {
  VERIFIED_LOCAL_IMAGE_ASSETS,
  SEED_INGREDIENTS,
  SEED_PRODUCTS,
  buildInitialRestockIdempotencyKey,
} = require('../data/catalogSeedData');
const {
  EXPECTED_ATLAS_HOST,
  EXPECTED_ATLAS_DB,
  APPROVED_CATALOG_SCHEMA_SPEC,
  sanitizeErrorText,
} = require('./provisionCatalogSchema');

const CLIENT_IMAGES_DIR = path.resolve(__dirname, '../../client/src/assets/images');
const FORBIDDEN_LIVE_DB_NAMES = new Set(['pizza_rush', 'admin', 'local', 'config']);
const SEED_RESTOCK_REASON = 'Initial Phase 04 catalog seed restock';

const REQUIRED_ALL_ATLAS_COLLECTIONS = Object.freeze([
  'users',
  'authtokens',
  'authsessions',
  'pizzas',
  'ingredients',
  'orders',
  'payments',
  'reservations',
  'stockmovements',
]);

function parseCliArgs(argv = process.argv.slice(2)) {
  const args = argv.filter((arg) => arg !== '--');
  let hasDryRun = false;
  let hasApply = false;
  let atlasDryRun = false;
  let atlasApply = false;
  let uri = null;
  let expectedDbName = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--dry-run') {
      hasDryRun = true;
    } else if (arg === '--apply') {
      hasApply = true;
    } else if (arg === '--atlas-dry-run') {
      atlasDryRun = true;
    } else if (arg === '--atlas-apply') {
      atlasApply = true;
    } else if (arg === '--uri' && i + 1 < args.length) {
      uri = String(args[i + 1]).trim();
      i += 1;
    } else if (arg === '--db' && i + 1 < args.length) {
      expectedDbName = String(args[i + 1]).trim();
      i += 1;
    } else {
      throw new Error(`Unsupported CLI argument: ${arg}`);
    }
  }

  if (hasDryRun && hasApply) {
    throw new Error('Contradictory arguments: cannot combine --dry-run and --apply.');
  }
  if (atlasDryRun && hasApply) {
    throw new Error(
      'Safety guard: --atlas-dry-run is strictly read-only and cannot be combined with --apply.'
    );
  }
  if (atlasDryRun && atlasApply) {
    throw new Error(
      'Contradictory arguments: cannot combine --atlas-dry-run and --atlas-apply.'
    );
  }
  if (hasDryRun && atlasApply) {
    throw new Error('Contradictory arguments: cannot combine --dry-run and --atlas-apply.');
  }
  if (hasApply && atlasApply) {
    throw new Error('Contradictory arguments: cannot combine local --apply and --atlas-apply.');
  }
  if ((atlasDryRun || atlasApply) && uri) {
    throw new Error(
      'Safety guard: Atlas modes must read ATLAS_MONGODB_URI privately from server/.env.atlas and cannot accept --uri on CLI.'
    );
  }

  return {
    mode: atlasApply || hasApply ? 'apply' : 'dry-run',
    atlasDryRun,
    atlasApply,
    uri,
    expectedDbName,
  };
}

function validateSeedTargetUri({
  uri,
  expectedDbName = null,
  atlasDryRun = false,
  atlasApply = false,
}) {
  const trimmed = String(uri || '').trim();
  if (!trimmed || trimmed.includes('<')) {
    throw new Error(
      'Seed target MongoDB URI is required via --uri or SEED_MONGODB_URI. Failing closed.'
    );
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Seed target MongoDB URI is not a valid URL. Failing closed.');
  }

  const dbName = parsed.pathname.replace(/^\/+/, '').split('/')[0];
  if (!dbName) {
    throw new Error('Seed target URI must specify an explicit database name. Failing closed.');
  }

  const isSrv = trimmed.startsWith('mongodb+srv://');

  if (atlasDryRun || atlasApply) {
    if (!isSrv || parsed.hostname !== EXPECTED_ATLAS_HOST || dbName !== EXPECTED_ATLAS_DB) {
      throw new Error(
        `Safety guard: refusing Atlas catalog seed on unexpected target (expected dedicated PizzaRushCluster / ${EXPECTED_ATLAS_DB}).`
      );
    }
    if (expectedDbName && expectedDbName !== EXPECTED_ATLAS_DB) {
      throw new Error(
        `Database target mismatch: expected "${EXPECTED_ATLAS_DB}", got "${expectedDbName}".`
      );
    }
    return {
      uri: trimmed,
      dbName,
      targetType: atlasApply ? 'dedicated-atlas-apply' : 'dedicated-atlas-readonly',
    };
  }

  if (isSrv) {
    throw new Error(
      'Safety guard: mongodb+srv:// Atlas targets are strictly forbidden without explicit --atlas-dry-run or --atlas-apply mode.'
    );
  }

  const isLoopback =
    parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1';
  if (!isLoopback) {
    throw new Error(
      `Safety guard: refusing non-loopback host "${parsed.hostname}". Only local loopback targets are permitted.`
    );
  }

  if (FORBIDDEN_LIVE_DB_NAMES.has(dbName)) {
    throw new Error(
      `Safety guard: refusing to seed reserved or live database "${dbName}". Use an isolated local test database.`
    );
  }

  if (expectedDbName && dbName !== expectedDbName) {
    throw new Error(
      `Database target mismatch: URI specifies "${dbName}", expected "${expectedDbName}".`
    );
  }

  return { uri: trimmed, dbName, targetType: 'local-loopback' };
}

function loadPrivateAtlasUri(atlasEnvPath = path.resolve(__dirname, '../.env.atlas')) {
  if (!fs.existsSync(atlasEnvPath)) {
    throw new Error('server/.env.atlas not found. Failing closed without local fallback.');
  }
  const parsed = dotenv.parse(fs.readFileSync(atlasEnvPath, 'utf8'));
  const rawUri = String(parsed.ATLAS_MONGODB_URI || '').trim();
  if (!rawUri || rawUri.includes('<')) {
    throw new Error('ATLAS_MONGODB_URI in server/.env.atlas is missing or contains placeholders.');
  }
  return rawUri;
}

function validateSeedDatasetIntegrity({ assetsDir = CLIENT_IMAGES_DIR } = {}) {
  const ingredientSlugs = new Set();
  const ingredientKeys = new Set();
  const allowedAssets = new Set(VERIFIED_LOCAL_IMAGE_ASSETS);

  for (const ing of SEED_INGREDIENTS) {
    if (ingredientSlugs.has(ing.slug)) {
      throw new Error(`Duplicate seed ingredient slug: ${ing.slug}`);
    }
    ingredientSlugs.add(ing.slug);

    const key = `${ing.category}::${ing.name.toLowerCase()}`;
    if (ingredientKeys.has(key)) {
      throw new Error(`Duplicate seed ingredient name+category: ${key}`);
    }
    ingredientKeys.add(key);

    if (!IngredientBase.CATEGORIES.includes(ing.category)) {
      throw new Error(`Invalid seed ingredient category "${ing.category}" on ${ing.slug}.`);
    }
    if (!Number.isInteger(ing.initialStock) || ing.initialStock < 0) {
      throw new Error(`Invalid initialStock on seed ingredient ${ing.slug}.`);
    }
  }

  const productSlugs = new Set();
  const productNames = new Set();

  for (const prod of SEED_PRODUCTS) {
    if (productSlugs.has(prod.slug)) {
      throw new Error(`Duplicate seed product slug: ${prod.slug}`);
    }
    productSlugs.add(prod.slug);

    const lowerName = prod.name.toLowerCase();
    if (productNames.has(lowerName)) {
      throw new Error(`Duplicate seed product name: ${prod.name}`);
    }
    productNames.add(lowerName);

    if (/^https?:\/\//i.test(prod.image) || /placeholder/i.test(prod.image)) {
      throw new Error(`Forbidden external or placeholder image URL on product ${prod.slug}.`);
    }
    if (!allowedAssets.has(prod.image)) {
      throw new Error(`Unverified image asset "${prod.image}" on product ${prod.slug}.`);
    }
    if (assetsDir && fs.existsSync(assetsDir)) {
      const assetPath = path.join(assetsDir, prod.image);
      if (!fs.existsSync(assetPath)) {
        throw new Error(`Verified image asset missing on disk: ${prod.image}`);
      }
    }

    if (prod.itemKind === 'pizza' && (!Array.isArray(prod.recipeSlugs) || prod.recipeSlugs.length === 0)) {
      throw new Error(`Pizza seed product "${prod.slug}" must have at least one recipe ingredient.`);
    }

    const seenRecipeSlugs = new Set();
    for (const ref of prod.recipeSlugs || []) {
      if (!ingredientSlugs.has(ref.slug)) {
        throw new Error(`Product "${prod.slug}" references unknown ingredient slug "${ref.slug}".`);
      }
      if (seenRecipeSlugs.has(ref.slug)) {
        throw new Error(`Product "${prod.slug}" contains duplicate recipe slug "${ref.slug}".`);
      }
      seenRecipeSlugs.add(ref.slug);
    }
  }

  return {
    ingredientCount: SEED_INGREDIENTS.length,
    productCount: SEED_PRODUCTS.length,
    activeProductCount: SEED_PRODUCTS.filter((p) => p.isActive).length,
    inactiveProductCount: SEED_PRODUCTS.filter((p) => !p.isActive).length,
    initialStockMovementCount: SEED_INGREDIENTS.filter((i) => i.initialStock > 0).length,
    zeroStockIngredientCount: SEED_INGREDIENTS.filter((i) => i.initialStock === 0).length,
    verifiedAssetsCount: VERIFIED_LOCAL_IMAGE_ASSETS.length,
  };
}

async function verifyRequiredCatalogIndexesPresent(db) {
  const missing = [];
  let reservationHasTtl = false;

  for (const spec of APPROVED_CATALOG_SCHEMA_SPEC) {
    const actual = await db.collection(spec.collectionName).listIndexes().toArray();
    if (spec.collectionName === 'reservations') {
      reservationHasTtl = actual.some((idx) => idx.expireAfterSeconds !== undefined);
    }
    const actualNames = new Set(actual.map((i) => i.name));
    for (const idx of spec.indexes) {
      if (!actualNames.has(idx.name)) {
        missing.push(`${spec.collectionName}.${idx.name}`);
      }
    }
  }
  return { missing, reservationHasTtl };
}

async function runSeedCatalog({
  mode = 'dry-run',
  atlasDryRun = false,
  atlasApply = false,
  uri = null,
  expectedDbName = null,
  assetsDir = CLIENT_IMAGES_DIR,
  atlasEnvPath = path.resolve(__dirname, '../.env.atlas'),
} = {}) {
  const datasetSummary = validateSeedDatasetIntegrity({ assetsDir });
  const isAtlas = Boolean(atlasDryRun || atlasApply);

  let resolvedUri = uri || '';
  if (isAtlas) {
    resolvedUri = resolvedUri || loadPrivateAtlasUri(atlasEnvPath);
  } else {
    resolvedUri = resolvedUri || process.env.SEED_MONGODB_URI || '';
  }

  const target = validateSeedTargetUri({
    uri: resolvedUri,
    expectedDbName,
    atlasDryRun,
    atlasApply,
  });

  if (isAtlas) {
    ensureSrvDnsResolvers(target.uri);
  }

  const conn = await mongoose
    .createConnection(target.uri, {
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000,
      autoCreate: false,
      autoIndex: false,
      ...(isAtlas ? { tls: true, tlsAllowInvalidCertificates: false } : {}),
    })
    .asPromise();

  try {
    if (conn.name !== target.dbName) {
      throw new Error(`Connected to unexpected database "${conn.name}"; expected "${target.dbName}".`);
    }

    const db = conn.db;
    const existingCols = new Set(
      (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
    );
    const requiredCols = isAtlas
      ? REQUIRED_ALL_ATLAS_COLLECTIONS
      : APPROVED_CATALOG_SCHEMA_SPEC.map((s) => s.collectionName);
    const missingCollections = requiredCols.filter((c) => !existingCols.has(c));

    if (missingCollections.length > 0) {
      throw new Error(
        `Missing provisioned collections (${missingCollections.join(', ')}). Run provisionCatalogSchema.js first.`
      );
    }

    const indexCheck = await verifyRequiredCatalogIndexesPresent(db);
    if (indexCheck.reservationHasTtl) {
      throw new Error('Safety violation: Reservation collection has a forbidden TTL index.');
    }
    if (mode === 'apply' && indexCheck.missing.length > 0) {
      throw new Error(
        `Missing required catalog indexes (${indexCheck.missing.join(', ')}). Provision all 4 additive catalog indexes before seeding.`
      );
    }

    const IngredientModel = conn.model('Ingredient', IngredientBase.schema);
    const PizzaModel = conn.model('Pizza', PizzaBase.schema);
    const StockMovementModel = conn.model('StockMovement', StockMovementBase.schema);

    // Inspect current state (shared by both dry-run and apply preflight)
    const existingIngredients = await IngredientModel.find({}).lean();
    const existingIngBySlug = new Map();
    const existingIngByKey = new Map();
    for (const ing of existingIngredients) {
      if (ing.slug) existingIngBySlug.set(ing.slug, ing);
      existingIngByKey.set(`${ing.category}::${String(ing.name).toLowerCase()}`, ing);
    }

    const expectedKeys = SEED_INGREDIENTS.filter((i) => i.initialStock > 0).map((i) =>
      buildInitialRestockIdempotencyKey(i.slug)
    );
    const existingMovements = await StockMovementModel.find({
      idempotencyKey: { $in: expectedKeys },
    })
      .select('idempotencyKey')
      .lean();
    const existingMovementKeys = new Set(existingMovements.map((m) => m.idempotencyKey));

    const existingProducts = await PizzaModel.find({}).lean();
    const existingProdBySlug = new Map();
    const existingProdByName = new Map();
    for (const prod of existingProducts) {
      if (prod.slug) existingProdBySlug.set(prod.slug, prod);
      existingProdByName.set(String(prod.name).toLowerCase(), prod);
    }

    const dryRunPlan = {
      ingredientsToCreate: 0,
      ingredientsExisting: 0,
      stockMovementsToCreate: 0,
      stockMovementsExisting: 0,
      productsToCreate: 0,
      productsExisting: 0,
    };

    for (const spec of SEED_INGREDIENTS) {
      const found =
        existingIngBySlug.get(spec.slug) ||
        existingIngByKey.get(`${spec.category}::${spec.name.toLowerCase()}`);
      if (found) {
        dryRunPlan.ingredientsExisting += 1;
      } else {
        dryRunPlan.ingredientsToCreate += 1;
      }

      if (spec.initialStock > 0) {
        const key = buildInitialRestockIdempotencyKey(spec.slug);
        if (existingMovementKeys.has(key)) {
          dryRunPlan.stockMovementsExisting += 1;
        } else {
          dryRunPlan.stockMovementsToCreate += 1;
        }
      }
    }

    for (const spec of SEED_PRODUCTS) {
      const found =
        existingProdBySlug.get(spec.slug) || existingProdByName.get(spec.name.toLowerCase());
      if (found) {
        dryRunPlan.productsExisting += 1;
      } else {
        dryRunPlan.productsToCreate += 1;
      }
    }

    if (mode === 'dry-run') {
      return {
        status: 'PASS',
        mode: 'dry-run',
        targetType: target.targetType,
        database: conn.name,
        appliedWrites: false,
        pendingRequiredIndexes: indexCheck.missing,
        reservationHasTtl: false,
        datasetSummary,
        plan: dryRunPlan,
        countsAfter: {
          ingredients: existingIngredients.length,
          products: existingProducts.length,
          seedStockMovements: existingMovementKeys.size,
        },
      };
    }

    if (
      atlasDryRun ||
      (target.targetType !== 'local-loopback' &&
        target.targetType !== 'dedicated-atlas-apply')
    ) {
      throw new Error('Safety violation: refusing apply mode on unauthorized target.');
    }

    // Apply mode — transactional replica-set execution with deterministic idempotency.
    const session = await conn.startSession();
    const results = {
      ingredientsCreated: 0,
      ingredientsSkipped: 0,
      stockMovementsCreated: 0,
      stockMovementsSkipped: 0,
      productsCreated: 0,
      productsSkipped: 0,
    };

    try {
      await session.withTransaction(async () => {
        const resolvedIngredientsBySlug = new Map();

        // 1. Seed Ingredients & deterministic initial StockMovement ledger entries
        for (const spec of SEED_INGREDIENTS) {
          let ingDoc = await IngredientModel.findOne({
            $or: [{ slug: spec.slug }, { name: spec.name, category: spec.category }],
          }).session(session);

          if (!ingDoc) {
            const created = await IngredientModel.create(
              [
                {
                  slug: spec.slug,
                  name: spec.name,
                  category: spec.category,
                  priceAdjustment: spec.priceAdjustment,
                  availableStock: 0,
                  reservedStock: 0,
                  lowStockThreshold: spec.lowStockThreshold,
                  stockAlertState: 'out_of_stock',
                  visualMeta: spec.visualMeta,
                  isActive: spec.isActive,
                },
              ],
              { session }
            );
            ingDoc = created[0];
            results.ingredientsCreated += 1;
          } else {
            results.ingredientsSkipped += 1;
          }

          resolvedIngredientsBySlug.set(spec.slug, ingDoc);

          if (spec.initialStock > 0) {
            const idempotencyKey = buildInitialRestockIdempotencyKey(spec.slug);
            const existingMove = await StockMovementModel.findOne({ idempotencyKey }).session(
              session
            );

            if (!existingMove) {
              await StockMovementModel.create(
                [
                  {
                    ingredient: ingDoc._id,
                    order: null,
                    movementType: 'restock',
                    quantity: spec.initialStock,
                    actor: null,
                    reason: SEED_RESTOCK_REASON,
                    idempotencyKey,
                  },
                ],
                { session }
              );

              const nextAvailable = ingDoc.availableStock + spec.initialStock;
              const nextAlertState = IngredientBase.computeStockAlertState(
                nextAvailable,
                ingDoc.reservedStock,
                ingDoc.lowStockThreshold
              );

              await IngredientModel.updateOne(
                { _id: ingDoc._id },
                {
                  $inc: { availableStock: spec.initialStock },
                  $set: { stockAlertState: nextAlertState },
                },
                { session }
              );

              results.stockMovementsCreated += 1;
            } else {
              results.stockMovementsSkipped += 1;
            }
          }
        }

        // 2. Seed Catalog Products with resolved Ingredient ObjectIds
        for (const spec of SEED_PRODUCTS) {
          const existingProd = await PizzaModel.findOne({
            $or: [{ slug: spec.slug }, { name: spec.name }],
          }).session(session);

          if (existingProd) {
            results.productsSkipped += 1;
            continue;
          }

          const recipe = (spec.recipeSlugs || []).map((ref) => {
            const ing = resolvedIngredientsBySlug.get(ref.slug);
            if (!ing) {
              throw new Error(
                `Failed to resolve ingredient slug "${ref.slug}" for product "${spec.slug}".`
              );
            }
            return {
              ingredient: ing._id,
              quantity: ref.quantity,
            };
          });

          await PizzaModel.create(
            [
              {
                slug: spec.slug,
                name: spec.name,
                description: spec.description,
                image: spec.image,
                itemKind: spec.itemKind,
                category: spec.category,
                tags: spec.tags,
                heatLevel: spec.heatLevel,
                featured: spec.featured,
                recipe,
                basePrice: spec.basePrice,
                currency: spec.currency,
                sizeOptions: spec.sizeOptions.map((opt) => ({ ...opt })),
                isActive: spec.isActive,
              },
            ],
            { session }
          );

          results.productsCreated += 1;
        }
      });
    } finally {
      await session.endSession();
    }

    const totalIngredients = await IngredientModel.countDocuments({});
    const totalProducts = await PizzaModel.countDocuments({});
    const activeProducts = await PizzaModel.countDocuments({ isActive: true });
    const inactiveProducts = await PizzaModel.countDocuments({ isActive: false });
    const totalSeedMovements = await StockMovementModel.countDocuments({
      idempotencyKey: { $in: expectedKeys },
    });

    const appliedWrites =
      results.ingredientsCreated > 0 ||
      results.stockMovementsCreated > 0 ||
      results.productsCreated > 0;

    return {
      status: 'PASS',
      mode: 'apply',
      targetType: target.targetType,
      database: conn.name,
      appliedWrites,
      reservationHasTtl: false,
      datasetSummary,
      results,
      countsAfter: {
        ingredients: totalIngredients,
        products: totalProducts,
        activeProducts,
        inactiveProducts,
        seedStockMovements: totalSeedMovements,
      },
    };
  } finally {
    if (conn.readyState !== 0) {
      await conn.close().catch(() => {});
    }
  }
}

if (require.main === module) {
  (async () => {
    const cli = parseCliArgs(process.argv.slice(2));
    const result = await runSeedCatalog(cli);
    console.log(JSON.stringify(result, null, 2));
  })().catch((err) => {
    console.error(
      JSON.stringify({
        status: 'FAIL',
        appliedWrites: false,
        error: sanitizeErrorText(err.message),
      })
    );
    process.exit(1);
  });
}

module.exports = {
  parseCliArgs,
  validateSeedTargetUri,
  validateSeedDatasetIntegrity,
  runSeedCatalog,
};
