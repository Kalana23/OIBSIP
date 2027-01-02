const AppError = require('../utils/appError');
const Ingredient = require('../models/Ingredient');
const { computeUnreservedStock } = require('../utils/inventoryAvailability');
const { MAX_SAFE_STOCK_LEVEL } = require('../validators/adminCatalogValidators');
const { generateSlugFromName } = require('./adminCatalogService');

const ADMIN_INGREDIENT_PROJECTION =
  '_id slug name category priceAdjustment availableStock reservedStock lowStockThreshold stockAlertState visualMeta isActive createdAt updatedAt';

const MAX_TX_RETRIES = 5;

function escapeRegexLiteral(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isDuplicateKeyError(err) {
  return Boolean(err && (err.code === 11000 || err.code === 11001));
}

function isTransientMongoError(err) {
  if (!err) return false;
  if (typeof err.hasErrorLabel === 'function') {
    if (
      err.hasErrorLabel('TransientTransactionError') ||
      err.hasErrorLabel('UnknownTransactionCommitResult')
    ) {
      return true;
    }
  }
  return err.code === 112 || err.code === 251 || err.codeName === 'WriteConflict';
}

function formatAdminIngredient(doc) {
  const unreservedStock = computeUnreservedStock(doc);
  const stockAlertState = Ingredient.computeStockAlertState(
    doc.availableStock,
    doc.reservedStock,
    doc.lowStockThreshold
  );
  return {
    id: String(doc._id),
    slug: doc.slug || null,
    name: doc.name,
    category: doc.category,
    priceAdjustment: doc.priceAdjustment,
    currency: 'INR',
    availableStock: doc.availableStock,
    reservedStock: doc.reservedStock,
    unreservedStock,
    lowStockThreshold: doc.lowStockThreshold,
    stockAlertState,
    visualMeta: doc.visualMeta || null,
    isActive: Boolean(doc.isActive),
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function formatStockMovementEntry(doc, ingredientDoc, actorDoc) {
  return {
    id: String(doc._id),
    ingredient: ingredientDoc
      ? {
          id: String(ingredientDoc._id),
          slug: ingredientDoc.slug || null,
          name: ingredientDoc.name,
          category: ingredientDoc.category,
        }
      : {
          id: String(doc.ingredient),
          slug: null,
          name: null,
          category: null,
        },
    orderId: doc.order ? String(doc.order) : null,
    movementType: doc.movementType,
    adjustmentDirection: doc.adjustmentDirection || null,
    quantity: doc.quantity,
    reason: doc.reason,
    idempotencyKey: doc.idempotencyKey,
    actor: actorDoc
      ? {
          id: String(actorDoc._id),
          fullName: actorDoc.fullName,
          role: actorDoc.role,
        }
      : doc.actor
        ? {
            id: String(doc.actor),
            fullName: null,
            role: null,
          }
        : null,
    createdAt: doc.createdAt || null,
  };
}

function buildAdminIngredientSort(sortKey) {
  switch (sortKey) {
    case 'category':
      return { category: 1, name: 1, _id: 1 };
    case 'stock_asc':
      return { availableStock: 1, name: 1, _id: 1 };
    case 'stock_desc':
      return { availableStock: -1, name: 1, _id: 1 };
    case 'alert':
      return { stockAlertState: -1, availableStock: 1, name: 1, _id: 1 };
    case 'updated_desc':
      return { updatedAt: -1, _id: -1 };
    case 'name':
    default:
      return { name: 1, _id: 1 };
  }
}

function matchesIdempotentOperation(existingMove, expected) {
  return (
    String(existingMove.ingredient) === String(expected.ingredientId) &&
    existingMove.movementType === expected.movementType &&
    (existingMove.adjustmentDirection || null) === (expected.adjustmentDirection || null) &&
    existingMove.quantity === expected.quantity &&
    existingMove.reason === expected.reason &&
    String(existingMove.actor || '') === String(expected.actorId || '')
  );
}

function createInventoryService({
  IngredientModel,
  StockMovementModel,
  UserModel,
  commerceNotificationService = null,
  testHooks = null,
}) {
  async function runInTransaction(workFn) {
    const dbConn = IngredientModel.db;
    let lastErr = null;

    for (let attempt = 0; attempt < MAX_TX_RETRIES; attempt += 1) {
      const session = await dbConn.startSession();
      try {
        let output;
        await session.withTransaction(async () => {
          output = await workFn(session);
        });
        return output;
      } catch (err) {
        lastErr = err;
        if (isTransientMongoError(err) && attempt < MAX_TX_RETRIES - 1) {
          continue;
        }
        throw err;
      } finally {
        await session.endSession();
      }
    }

    throw lastErr;
  }

  async function listAdminIngredients(query = {}) {
    const page = query.page || 1;
    const limit = query.limit || 25;
    const sort = query.sort || 'name';

    const filter = {};
    if (query.category) filter.category = query.category;
    if (typeof query.isActive === 'boolean') filter.isActive = query.isActive;
    if (query.stockAlertState) filter.stockAlertState = query.stockAlertState;
    if (query.search) {
      const pattern = new RegExp(escapeRegexLiteral(query.search), 'i');
      filter.$or = [{ name: pattern }, { slug: pattern }];
    }

    const [totalItems, docs, activeCount, lowStockCount, outOfStockCount] = await Promise.all([
      IngredientModel.countDocuments(filter),
      IngredientModel.find(filter)
        .select(ADMIN_INGREDIENT_PROJECTION)
        .sort(buildAdminIngredientSort(sort))
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      IngredientModel.countDocuments({ isActive: true }),
      IngredientModel.countDocuments({ isActive: true, stockAlertState: 'low_stock' }),
      IngredientModel.countDocuments({ isActive: true, stockAlertState: 'out_of_stock' }),
    ]);

    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);

    return {
      items: docs.map(formatAdminIngredient),
      summary: {
        totalActive: activeCount,
        lowStockCount,
        outOfStockCount,
      },
      pagination: {
        page,
        limit,
        totalItems,
        totalPages,
        hasNextPage: totalPages > 0 && page < totalPages,
        hasPrevPage: page > 1 && totalItems > 0,
      },
    };
  }

  async function createAdminIngredient(input, adminUser) {
    const slug = input.slug || generateSlugFromName(`${input.category}-${input.name}`);
    const initialStock = input.initialStock || 0;
    const lowStockThreshold = input.lowStockThreshold !== undefined ? input.lowStockThreshold : 20;
    const stockAlertState = Ingredient.computeStockAlertState(initialStock, 0, lowStockThreshold);

    if (initialStock === 0) {
      const doc = new IngredientModel({
        slug,
        name: input.name,
        category: input.category,
        priceAdjustment: input.priceAdjustment || 0,
        availableStock: 0,
        reservedStock: 0,
        lowStockThreshold,
        stockAlertState,
        visualMeta: input.visualMeta || undefined,
        isActive: input.isActive !== undefined ? Boolean(input.isActive) : true,
      });

      try {
        await doc.save();
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          throw new AppError(409, 'Ingredient already exists with the same unique name/category or slug.', {
            code: 'DUPLICATE_RESOURCE',
          });
        }
        throw err;
      }

      return {
        ingredient: formatAdminIngredient(doc.toObject()),
        initialMovement: null,
      };
    }

    // Initial stock > 0: atomic transaction creating Ingredient + initial restock StockMovement together.
    try {
      const txResult = await runInTransaction(async (session) => {
        const createdList = await IngredientModel.create(
          [
            {
              slug,
              name: input.name,
              category: input.category,
              priceAdjustment: input.priceAdjustment || 0,
              availableStock: initialStock,
              reservedStock: 0,
              lowStockThreshold,
              stockAlertState,
              visualMeta: input.visualMeta || undefined,
              isActive: input.isActive !== undefined ? Boolean(input.isActive) : true,
            },
          ],
          { session }
        );
        const createdIngredient = createdList[0];

        if (testHooks && typeof testHooks.afterIngredientCreateBeforeMovement === 'function') {
          await testHooks.afterIngredientCreateBeforeMovement(createdIngredient);
        }

        const movementList = await StockMovementModel.create(
          [
            {
              ingredient: createdIngredient._id,
              order: null,
              movementType: 'restock',
              quantity: initialStock,
              actor: adminUser.id,
              reason: input.reason || 'Initial ingredient stock creation',
              idempotencyKey: input.idempotencyKey,
            },
          ],
          { session }
        );

        return {
          ingredient: createdIngredient.toObject(),
          movement: movementList[0].toObject(),
        };
      });

      return {
        ingredient: formatAdminIngredient(txResult.ingredient),
        initialMovement: formatStockMovementEntry(
          txResult.movement,
          txResult.ingredient,
          { _id: adminUser.id, fullName: adminUser.fullName, role: adminUser.role }
        ),
      };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const keyFields = err.keyPattern ? Object.keys(err.keyPattern) : [];
        if (keyFields.includes('idempotencyKey')) {
          throw new AppError(
            409,
            'Idempotency key has already been used for another inventory operation.',
            { code: 'IDEMPOTENCY_CONFLICT' }
          );
        }
        throw new AppError(
          409,
          'Ingredient already exists with the same unique name/category or slug.',
          { code: 'DUPLICATE_RESOURCE' }
        );
      }
      throw err;
    }
  }

  async function updateAdminIngredient(id, updates) {
    const existing = await IngredientModel.findById(id);
    if (!existing) {
      throw new AppError(404, 'Ingredient not found.', {
        code: 'INGREDIENT_NOT_FOUND',
      });
    }

    if (updates.name !== undefined) existing.name = updates.name;
    if (updates.priceAdjustment !== undefined) existing.priceAdjustment = updates.priceAdjustment;
    if (updates.lowStockThreshold !== undefined) {
      existing.lowStockThreshold = updates.lowStockThreshold;
      // Recompute alert state cleanly without modifying lastLowStockAlertAt (no email sent).
      existing.stockAlertState = Ingredient.computeStockAlertState(
        existing.availableStock,
        existing.reservedStock,
        existing.lowStockThreshold
      );
    }
    if (updates.visualMeta !== undefined) {
      existing.visualMeta = updates.visualMeta === null ? undefined : updates.visualMeta;
    }
    if (updates.isActive !== undefined) existing.isActive = updates.isActive;

    try {
      await existing.save();
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(409, 'Ingredient already exists with the same name and category.', {
          code: 'DUPLICATE_RESOURCE',
        });
      }
      throw err;
    }

    return formatAdminIngredient(existing.toObject());
  }

  async function resolveIdempotencyCollision({ idempotencyKey, expected, adminUser }) {
    const existingMove = await StockMovementModel.findOne({ idempotencyKey }).lean();
    if (!existingMove) {
      throw new AppError(409, 'Idempotency conflict detected; please retry safely.', {
        code: 'IDEMPOTENCY_CONFLICT',
      });
    }

    if (!matchesIdempotentOperation(existingMove, expected)) {
      throw new AppError(
        409,
        'Idempotency key has already been used for a different inventory operation.',
        { code: 'IDEMPOTENCY_CONFLICT' }
      );
    }

    const currentIngredient = await IngredientModel.findById(existingMove.ingredient)
      .select(ADMIN_INGREDIENT_PROJECTION)
      .lean();

    return {
      idempotentReplay: true,
      ingredient: currentIngredient ? formatAdminIngredient(currentIngredient) : null,
      movement: formatStockMovementEntry(existingMove, currentIngredient, {
        _id: adminUser.id,
        fullName: adminUser.fullName,
        role: adminUser.role,
      }),
    };
  }

  async function restockIngredient(id, input, adminUser) {
    const { quantity, reason, idempotencyKey } = input;
    const expected = {
      ingredientId: id,
      movementType: 'restock',
      adjustmentDirection: null,
      quantity,
      reason,
      actorId: adminUser.id,
    };

    try {
      const txResult = await runInTransaction(async (session) => {
        const existingMove = await StockMovementModel.findOne({ idempotencyKey })
          .session(session)
          .lean();
        if (existingMove) {
          if (!matchesIdempotentOperation(existingMove, expected)) {
            throw new AppError(
              409,
              'Idempotency key has already been used for a different inventory operation.',
              { code: 'IDEMPOTENCY_CONFLICT' }
            );
          }
          const currentIng = await IngredientModel.findById(existingMove.ingredient)
            .select(ADMIN_INGREDIENT_PROJECTION)
            .session(session)
            .lean();
          return {
            idempotentReplay: true,
            ingredient: currentIng,
            movement: existingMove,
          };
        }

        // Atomic conditional increment preventing unsafe integer overflow.
        const updatedIng = await IngredientModel.findOneAndUpdate(
          {
            _id: id,
            availableStock: { $lte: MAX_SAFE_STOCK_LEVEL - quantity },
          },
          { $inc: { availableStock: quantity } },
          { returnDocument: 'after', session }
        );

        if (!updatedIng) {
          const exists = await IngredientModel.findById(id).select('_id').session(session).lean();
          if (!exists) {
            throw new AppError(404, 'Ingredient not found.', {
              code: 'INGREDIENT_NOT_FOUND',
            });
          }
          throw new AppError(409, 'Restock would exceed the maximum safe inventory stock limit.', {
            code: 'STOCK_OVERFLOW_LIMIT',
          });
        }

        const nextAlertState = Ingredient.computeStockAlertState(
          updatedIng.availableStock,
          updatedIng.reservedStock,
          updatedIng.lowStockThreshold
        );
        if (updatedIng.stockAlertState !== nextAlertState) {
          updatedIng.stockAlertState = nextAlertState;
          await updatedIng.save({ session });
        }

        if (testHooks && typeof testHooks.afterStockUpdateBeforeLedger === 'function') {
          await testHooks.afterStockUpdateBeforeLedger(updatedIng);
        }

        const createdMoves = await StockMovementModel.create(
          [
            {
              ingredient: updatedIng._id,
              order: null,
              movementType: 'restock',
              quantity,
              actor: adminUser.id,
              reason,
              idempotencyKey,
            },
          ],
          { session }
        );

        return {
          idempotentReplay: false,
          ingredient: updatedIng.toObject(),
          movement: createdMoves[0].toObject(),
        };
      });

      return {
        idempotentReplay: txResult.idempotentReplay,
        ingredient: formatAdminIngredient(txResult.ingredient),
        movement: formatStockMovementEntry(txResult.movement, txResult.ingredient, {
          _id: adminUser.id,
          fullName: adminUser.fullName,
          role: adminUser.role,
        }),
      };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        return resolveIdempotencyCollision({ idempotencyKey, expected, adminUser });
      }
      throw err;
    }
  }

  async function adjustIngredientStock(id, input, adminUser) {
    const { direction, quantity, reason, idempotencyKey } = input;
    const expected = {
      ingredientId: id,
      movementType: 'adjustment',
      adjustmentDirection: direction,
      quantity,
      reason,
      actorId: adminUser.id,
    };

    try {
      const txResult = await runInTransaction(async (session) => {
        const existingMove = await StockMovementModel.findOne({ idempotencyKey })
          .session(session)
          .lean();
        if (existingMove) {
          if (!matchesIdempotentOperation(existingMove, expected)) {
            throw new AppError(
              409,
              'Idempotency key has already been used for a different inventory operation.',
              { code: 'IDEMPOTENCY_CONFLICT' }
            );
          }
          const currentIng = await IngredientModel.findById(existingMove.ingredient)
            .select(ADMIN_INGREDIENT_PROJECTION)
            .session(session)
            .lean();
          return {
            idempotentReplay: true,
            ingredient: currentIng,
            movement: existingMove,
          };
        }

        let updatedIng;
        if (direction === 'increase') {
          updatedIng = await IngredientModel.findOneAndUpdate(
            {
              _id: id,
              availableStock: { $lte: MAX_SAFE_STOCK_LEVEL - quantity },
            },
            { $inc: { availableStock: quantity } },
            { returnDocument: 'after', session }
          );

          if (!updatedIng) {
            const exists = await IngredientModel.findById(id).select('_id').session(session).lean();
            if (!exists) {
              throw new AppError(404, 'Ingredient not found.', {
                code: 'INGREDIENT_NOT_FOUND',
              });
            }
            throw new AppError(
              409,
              'Stock increase would exceed the maximum safe inventory stock limit.',
              { code: 'STOCK_OVERFLOW_LIMIT' }
            );
          }
        } else {
          // Database-enforced atomic invariant guard: availableStock - quantity >= reservedStock
          updatedIng = await IngredientModel.findOneAndUpdate(
            {
              _id: id,
              $expr: {
                $gte: [{ $subtract: ['$availableStock', quantity] }, '$reservedStock'],
              },
            },
            { $inc: { availableStock: -quantity } },
            { returnDocument: 'after', session }
          );

          if (!updatedIng) {
            const exists = await IngredientModel.findById(id).select('_id').session(session).lean();
            if (!exists) {
              throw new AppError(404, 'Ingredient not found.', {
                code: 'INGREDIENT_NOT_FOUND',
              });
            }
            throw new AppError(
              409,
              'Stock decrease rejected: availableStock cannot drop below reservedStock.',
              { code: 'INSUFFICIENT_UNRESERVED_STOCK' }
            );
          }
        }

        const nextAlertState = Ingredient.computeStockAlertState(
          updatedIng.availableStock,
          updatedIng.reservedStock,
          updatedIng.lowStockThreshold
        );
        if (updatedIng.stockAlertState !== nextAlertState) {
          updatedIng.stockAlertState = nextAlertState;
          await updatedIng.save({ session });
        }

        if (testHooks && typeof testHooks.afterStockUpdateBeforeLedger === 'function') {
          await testHooks.afterStockUpdateBeforeLedger(updatedIng);
        }

        const createdMoves = await StockMovementModel.create(
          [
            {
              ingredient: updatedIng._id,
              order: null,
              movementType: 'adjustment',
              adjustmentDirection: direction,
              quantity,
              actor: adminUser.id,
              reason,
              idempotencyKey,
            },
          ],
          { session }
        );

        return {
          idempotentReplay: false,
          ingredient: updatedIng.toObject(),
          movement: createdMoves[0].toObject(),
        };
      });

      // Strictly post-commit low-stock admin alert evaluation for committed decrease adjustments only.
      if (
        !txResult.idempotentReplay &&
        direction === 'decrease' &&
        txResult.ingredient &&
        commerceNotificationService &&
        typeof commerceNotificationService.evaluateAndNotifyLowStockAlerts === 'function'
      ) {
        try {
          await commerceNotificationService.evaluateAndNotifyLowStockAlerts({
            ingredientIds: [String(txResult.ingredient._id)],
            triggerSource: 'adjustment_decrease',
            now: new Date(),
          });
        } catch {
          // Never fail committed stock adjustment due to alert evaluation error.
        }
      }

      return {
        idempotentReplay: txResult.idempotentReplay,
        ingredient: formatAdminIngredient(txResult.ingredient),
        movement: formatStockMovementEntry(txResult.movement, txResult.ingredient, {
          _id: adminUser.id,
          fullName: adminUser.fullName,
          role: adminUser.role,
        }),
      };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        return resolveIdempotencyCollision({ idempotencyKey, expected, adminUser });
      }
      throw err;
    }
  }

  async function listStockMovements(query = {}) {
    const page = query.page || 1;
    const limit = query.limit || 20;

    const filter = {};
    if (query.ingredientId) filter.ingredient = query.ingredientId;
    if (query.movementType) filter.movementType = query.movementType;
    if (query.adjustmentDirection) filter.adjustmentDirection = query.adjustmentDirection;
    if (query.startDate || query.endDate) {
      filter.createdAt = {};
      if (query.startDate) filter.createdAt.$gte = query.startDate;
      if (query.endDate) filter.createdAt.$lte = query.endDate;
    }

    const [totalItems, docs] = await Promise.all([
      StockMovementModel.countDocuments(filter),
      StockMovementModel.find(filter)
        .select('_id ingredient order movementType adjustmentDirection quantity actor reason idempotencyKey createdAt')
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);

    const ingredientIds = Array.from(new Set(docs.map((d) => String(d.ingredient)).filter(Boolean)));
    const actorIds = Array.from(new Set(docs.map((d) => (d.actor ? String(d.actor) : '')).filter(Boolean)));

    const [ingredients, actors] = await Promise.all([
      ingredientIds.length > 0
        ? IngredientModel.find({ _id: { $in: ingredientIds } })
            .select('_id slug name category')
            .lean()
        : [],
      actorIds.length > 0
        ? UserModel.find({ _id: { $in: actorIds } })
            .select('_id fullName role')
            .lean()
        : [],
    ]);

    const ingById = new Map(ingredients.map((i) => [String(i._id), i]));
    const actorById = new Map(actors.map((a) => [String(a._id), a]));

    const items = docs.map((d) =>
      formatStockMovementEntry(
        d,
        ingById.get(String(d.ingredient)) || null,
        d.actor ? actorById.get(String(d.actor)) || null : null
      )
    );

    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);

    return {
      items,
      pagination: {
        page,
        limit,
        totalItems,
        totalPages,
        hasNextPage: totalPages > 0 && page < totalPages,
        hasPrevPage: page > 1 && totalItems > 0,
      },
    };
  }

  return {
    listAdminIngredients,
    createAdminIngredient,
    updateAdminIngredient,
    restockIngredient,
    adjustIngredientStock,
    listStockMovements,
  };
}

module.exports = {
  createInventoryService,
};
