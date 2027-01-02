const crypto = require('node:crypto');
const mongoose = require('mongoose');
const AppError = require('../utils/appError');
const PizzaBase = require('../models/Pizza');
const OrderBase = require('../models/Order');
const { loadCommerceConfig } = require('../config/commerce');
const { validateCheckoutInput } = require('../validators/orderValidators');
const {
  aggregateCartIngredientRequirements,
  runWithTransactionRetry,
} = require('./reservationService');

const SIZE_TIER_BY_ID = Object.freeze(
  PizzaBase.DEFAULT_SIZE_OPTIONS.reduce((acc, tier) => {
    acc[tier.id] = tier;
    return acc;
  }, {})
);

// Centralized authoritative fulfillment state transition map (Phase 05 Section 7).
// Note: `awaiting_payment -> order_received` is ONLY allowed via trusted verified payment
// consumption (`consumeReservationForVerifiedPayment`), NEVER via admin status transitions.
const ADMIN_ALLOWED_FULFILLMENT_TRANSITIONS = Object.freeze({
  order_received: Object.freeze(['in_kitchen']),
  in_kitchen: Object.freeze(['sent_to_delivery']),
  sent_to_delivery: Object.freeze(['delivered']),
  delivered: Object.freeze([]),
  cancelled: Object.freeze([]),
  awaiting_payment: Object.freeze([]),
});

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/**
 * Deterministic SHA-256 fingerprint of validated checkout intent for safe
 * per-customer idempotency conflict detection (`IDEMPOTENCY_CONFLICT`).
 * Ignores `expectedTotalAmount` (review hint) and sorts topping arrays canonically.
 */
function computeCheckoutFingerprint(validatedInput) {
  const canonicalItems = validatedInput.items.map((item) => {
    if (item.itemType === 'catalog') {
      return {
        itemType: 'catalog',
        productId: item.productId,
        sizeId: item.sizeId || null,
        quantity: item.quantity,
      };
    }
    return {
      itemType: 'custom',
      sizeId: item.sizeId,
      baseId: item.baseId,
      sauceId: item.sauceId,
      cheeseId: item.cheeseId,
      vegetableIds: [...item.vegetableIds].sort(),
      meatIds: [...item.meatIds].sort(),
      quantity: item.quantity,
    };
  });

  const canonicalIntent = {
    items: canonicalItems,
    deliveryAddress: {
      recipientName: validatedInput.deliveryAddress.recipientName,
      phone: validatedInput.deliveryAddress.phone,
      line1: validatedInput.deliveryAddress.line1,
      line2: validatedInput.deliveryAddress.line2 || '',
      city: validatedInput.deliveryAddress.city,
      state: validatedInput.deliveryAddress.state,
      postalCode: validatedInput.deliveryAddress.postalCode,
      country: validatedInput.deliveryAddress.country || 'India',
    },
    deliveryNotes: validatedInput.deliveryNotes || '',
  };

  return crypto.createHash('sha256').update(stableStringify(canonicalIntent)).digest('hex');
}

function generateOrderNumber(now = new Date()) {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `PR-${y}${m}${d}-${rand}`;
}

function assertSafeNonNegativeInteger(value, fieldName, maxCeiling) {
  if (!Number.isInteger(value) || value < 0 || !Number.isSafeInteger(value)) {
    throw new AppError(500, `Pricing integer overflow detected on ${fieldName}.`, {
      code: 'PRICING_OVERFLOW',
    });
  }
  if (maxCeiling !== undefined && value > maxCeiling) {
    throw new AppError(400, `Order amount exceeds maximum safe limit on ${fieldName}.`, {
      code: 'ORDER_TOTAL_EXCEEDS_LIMIT',
    });
  }
}

function assertValidAdminFulfillmentTransition({ currentFulfillmentStatus, currentPaymentStatus, nextFulfillmentStatus }) {
  if (!OrderBase.FULFILLMENT_STATUSES.includes(nextFulfillmentStatus)) {
    throw new AppError(400, `Unsupported fulfillment status "${nextFulfillmentStatus}".`, {
      code: 'VALIDATION_ERROR',
    });
  }

  if (currentPaymentStatus !== 'paid') {
    throw new AppError(
      409,
      'Unpaid orders cannot be moved to confirmed kitchen or delivery fulfillment stages.',
      { code: 'UNPAID_ORDER_FORBIDDEN' }
    );
  }

  if (currentFulfillmentStatus === 'cancelled') {
    throw new AppError(409, 'Cancelled orders cannot be reactivated into fulfillment.', {
      code: 'INVALID_ORDER_TRANSITION',
    });
  }

  const allowedNext = ADMIN_ALLOWED_FULFILLMENT_TRANSITIONS[currentFulfillmentStatus] || [];
  if (!allowedNext.includes(nextFulfillmentStatus)) {
    throw new AppError(
      409,
      `Forbidden fulfillment transition from "${currentFulfillmentStatus}" to "${nextFulfillmentStatus}".`,
      { code: 'INVALID_ORDER_TRANSITION' }
    );
  }
}

function createOrderService({
  OrderModel,
  PizzaModel,
  IngredientModel,
  ReservationModel,
  reservationService,
  commerceConfig = loadCommerceConfig(),
  commerceNotificationService = null,
}) {
  const conn = OrderModel.db || mongoose.connection;

  /**
   * Recomputes authoritative server-side pricing & immutable order-item snapshots
   * directly from live database Pizza and Ingredient documents.
   */
  async function priceAndSnapshotCart({ items, expectedTotalAmount = undefined, session = null }) {
    const productIds = new Set();
    const customIngredientIds = new Set();

    for (const item of items) {
      if (item.itemType === 'catalog') {
        productIds.add(item.productId);
      } else {
        customIngredientIds.add(item.baseId);
        customIngredientIds.add(item.sauceId);
        customIngredientIds.add(item.cheeseId);
        for (const id of item.vegetableIds) customIngredientIds.add(id);
        for (const id of item.meatIds) customIngredientIds.add(id);
      }
    }

    const pizzaQuery = PizzaModel.find({ _id: { $in: Array.from(productIds) } }).lean();
    if (session) pizzaQuery.session(session);
    const pizzaDocs = productIds.size > 0 ? await pizzaQuery : [];
    const pizzaById = new Map(pizzaDocs.map((p) => [String(p._id).toLowerCase(), p]));

    // Collect recipe ingredient IDs from catalog items too
    const allIngredientIds = new Set(customIngredientIds);
    for (const p of pizzaDocs) {
      for (const r of p.recipe || []) {
        if (r && r.ingredient) {
          allIngredientIds.add(String(r.ingredient).toLowerCase());
        }
      }
    }

    const ingQuery = IngredientModel.find({ _id: { $in: Array.from(allIngredientIds) } }).lean();
    if (session) ingQuery.session(session);
    const ingredientDocs = allIngredientIds.size > 0 ? await ingQuery : [];
    const ingById = new Map(ingredientDocs.map((i) => [String(i._id).toLowerCase(), i]));

    const pricedLines = [];
    let subtotalAmount = 0;

    for (let idx = 0; idx < items.length; idx += 1) {
      const item = items[idx];

      if (item.itemType === 'catalog') {
        const product = pizzaById.get(item.productId);
        if (!product || product.isActive !== true) {
          throw new AppError(404, 'Selected catalog product does not exist or is inactive.', {
            code: 'PRODUCT_NOT_FOUND',
            details: [{ field: `items.${idx}.productId`, productId: item.productId }],
          });
        }

        const itemKind = product.itemKind || 'pizza';
        const isPizza = itemKind === 'pizza';

        let sizeId = null;
        let sizeLabel = null;
        let sizePriceDeltaSnapshot = 0;
        let recipeMultiplierSnapshot = 1;

        if (isPizza) {
          if (!item.sizeId) {
            throw new AppError(400, `Pizza "${product.name}" requires a valid sizeId.`, {
              code: 'VALIDATION_ERROR',
              details: [{ field: `items.${idx}.sizeId`, message: 'sizeId is required for pizzas.' }],
            });
          }
          const matchedSize = (product.sizeOptions || []).find((s) => s.id === item.sizeId);
          if (!matchedSize) {
            throw new AppError(
              400,
              `Size "${item.sizeId}" is not available for pizza "${product.name}".`,
              { code: 'INVALID_PIZZA_SIZE' }
            );
          }
          sizeId = matchedSize.id;
          sizeLabel = matchedSize.label;
          sizePriceDeltaSnapshot = matchedSize.priceDelta;
          recipeMultiplierSnapshot = matchedSize.recipeMultiplier;
        } else if (item.sizeId) {
          throw new AppError(
            400,
            `Size selection is not allowed for non-pizza item "${product.name}" (${itemKind}).`,
            { code: 'NON_PIZZA_SIZE_FORBIDDEN' }
          );
        }

        const recipe = Array.isArray(product.recipe) ? product.recipe : [];
        if (isPizza && recipe.length === 0) {
          throw new AppError(409, `Pizza "${product.name}" has no active recipe configured.`, {
            code: 'OUT_OF_STOCK',
          });
        }

        // Verify all referenced recipe ingredients exist and are active
        const recipeRequirements = [];
        const unavailableRecipeIngs = [];
        for (const r of recipe) {
          const refId = String(r.ingredient).toLowerCase();
          const ingDoc = ingById.get(refId);
          if (!ingDoc || ingDoc.isActive !== true) {
            unavailableRecipeIngs.push(refId);
          } else {
            recipeRequirements.push({
              ingredientId: refId,
              baseQuantity: r.quantity,
            });
          }
        }
        if (unavailableRecipeIngs.length > 0) {
          throw new AppError(
            409,
            `One or more recipe ingredients for "${product.name}" are inactive or unavailable.`,
            {
              code: 'OUT_OF_STOCK',
              details: { unavailableIngredientIds: unavailableRecipeIngs },
            }
          );
        }

        const unitTotalSnapshot = product.basePrice + sizePriceDeltaSnapshot;
        const lineTotalSnapshot = unitTotalSnapshot * item.quantity;
        assertSafeNonNegativeInteger(unitTotalSnapshot, 'unitTotalSnapshot', commerceConfig.maxSafeOrderTotalPaise);
        assertSafeNonNegativeInteger(lineTotalSnapshot, 'lineTotalSnapshot', commerceConfig.maxSafeOrderTotalPaise);

        subtotalAmount += lineTotalSnapshot;
        assertSafeNonNegativeInteger(subtotalAmount, 'subtotalAmount', commerceConfig.maxSafeOrderTotalPaise);

        pricedLines.push({
          orderItemSnapshot: {
            itemType: 'catalog',
            itemKindSnapshot: itemKind,
            pizza: product._id,
            nameSnapshot: product.name,
            sizeId,
            sizeLabel,
            sizePriceDeltaSnapshot,
            recipeMultiplierSnapshot,
            basePriceSnapshot: product.basePrice,
            customSelections: [],
            quantity: item.quantity,
            unitTotalSnapshot,
            lineTotalSnapshot,
          },
          quantity: item.quantity,
          recipeMultiplierSnapshot,
          recipeRequirements,
        });
      } else {
        // Custom pizza pricing — reuses exact Step 18 builderService pricing & category rules
        const sizeTier = SIZE_TIER_BY_ID[item.sizeId];
        if (!sizeTier) {
          throw new AppError(400, `Unsupported custom pizza size "${item.sizeId}".`, {
            code: 'INVALID_PIZZA_SIZE',
          });
        }

        const expectedSelections = [
          { id: item.baseId, expectedCategory: 'base', field: 'baseId' },
          { id: item.sauceId, expectedCategory: 'sauce', field: 'sauceId' },
          { id: item.cheeseId, expectedCategory: 'cheese', field: 'cheeseId' },
          ...item.vegetableIds.map((id) => ({ id, expectedCategory: 'vegetable', field: 'vegetableIds' })),
          ...item.meatIds.map((id) => ({ id, expectedCategory: 'meat', field: 'meatIds' })),
        ];

        const invalidSelectionErrors = [];
        const customSelectionsSnapshot = [];
        const recipeRequirements = [];
        let ingredientsSum = 0;

        for (const sel of expectedSelections) {
          const doc = ingById.get(sel.id);
          if (!doc || doc.isActive !== true) {
            invalidSelectionErrors.push({
              field: `items.${idx}.${sel.field}`,
              ingredientId: sel.id,
              message: `Selected ${sel.expectedCategory} ingredient does not exist or is inactive.`,
            });
            continue;
          }
          if (doc.category !== sel.expectedCategory) {
            invalidSelectionErrors.push({
              field: `items.${idx}.${sel.field}`,
              ingredientId: sel.id,
              message: `Ingredient "${doc.name}" belongs to category "${doc.category}", expected "${sel.expectedCategory}".`,
            });
            continue;
          }

          ingredientsSum += doc.priceAdjustment;
          customSelectionsSnapshot.push({
            ingredient: doc._id,
            nameSnapshot: doc.name,
            categorySnapshot: doc.category,
            unitPriceSnapshot: doc.priceAdjustment,
            quantity: 1,
          });
          recipeRequirements.push({
            ingredientId: sel.id,
            baseQuantity: 1,
          });
        }

        if (invalidSelectionErrors.length > 0) {
          throw new AppError(400, 'One or more custom pizza ingredient selections are invalid.', {
            code: 'INVALID_INGREDIENT_SELECTION',
            details: invalidSelectionErrors,
          });
        }

        const baseDoc = ingById.get(item.baseId);
        const unitTotalSnapshot = sizeTier.priceDelta + ingredientsSum;
        const lineTotalSnapshot = unitTotalSnapshot * item.quantity;
        assertSafeNonNegativeInteger(unitTotalSnapshot, 'unitTotalSnapshot', commerceConfig.maxSafeOrderTotalPaise);
        assertSafeNonNegativeInteger(lineTotalSnapshot, 'lineTotalSnapshot', commerceConfig.maxSafeOrderTotalPaise);

        subtotalAmount += lineTotalSnapshot;
        assertSafeNonNegativeInteger(subtotalAmount, 'subtotalAmount', commerceConfig.maxSafeOrderTotalPaise);

        pricedLines.push({
          orderItemSnapshot: {
            itemType: 'custom',
            itemKindSnapshot: 'pizza',
            pizza: null,
            nameSnapshot: `Custom ${sizeTier.shortLabel} Pizza (${baseDoc.name})`,
            sizeId: sizeTier.id,
            sizeLabel: sizeTier.label,
            sizePriceDeltaSnapshot: sizeTier.priceDelta,
            recipeMultiplierSnapshot: sizeTier.recipeMultiplier,
            basePriceSnapshot: baseDoc.priceAdjustment,
            customSelections: customSelectionsSnapshot,
            quantity: item.quantity,
            unitTotalSnapshot,
            lineTotalSnapshot,
          },
          quantity: item.quantity,
          recipeMultiplierSnapshot: sizeTier.recipeMultiplier,
          recipeRequirements,
        });
      }
    }

    const taxAmount = commerceConfig.taxAmountPaise;
    const deliveryFeeAmount = commerceConfig.deliveryFeePaise;
    const totalAmount = subtotalAmount + taxAmount + deliveryFeeAmount;
    assertSafeNonNegativeInteger(totalAmount, 'totalAmount', commerceConfig.maxSafeOrderTotalPaise);

    if (totalAmount < commerceConfig.minimumOrderAmountPaise) {
      throw new AppError(
        400,
        `Order total (${totalAmount} paise) is below the minimum order amount of ${commerceConfig.minimumOrderAmountPaise} paise.`,
        {
          code: 'MINIMUM_ORDER_AMOUNT',
          details: {
            minimumOrderAmount: commerceConfig.minimumOrderAmountPaise,
            recalculatedTotalAmount: totalAmount,
          },
        }
      );
    }

    if (expectedTotalAmount !== undefined && expectedTotalAmount !== totalAmount) {
      throw new AppError(
        409,
        'Cart pricing has changed since your last review. Please review the updated server totals before proceeding.',
        {
          code: 'PRICE_CHANGED',
          details: {
            expectedTotalAmount,
            recalculatedPricing: {
              currency: commerceConfig.currency,
              subtotalAmount,
              taxAmount,
              deliveryFeeAmount,
              totalAmount,
              items: pricedLines.map((l) => ({
                itemType: l.orderItemSnapshot.itemType,
                name: l.orderItemSnapshot.nameSnapshot,
                sizeId: l.orderItemSnapshot.sizeId,
                quantity: l.orderItemSnapshot.quantity,
                unitTotal: l.orderItemSnapshot.unitTotalSnapshot,
                lineTotal: l.orderItemSnapshot.lineTotalSnapshot,
              })),
            },
          },
        }
      );
    }

    return {
      pricedLines,
      pricing: {
        currency: commerceConfig.currency,
        subtotalAmount,
        taxAmount,
        deliveryFeeAmount,
        totalAmount,
      },
    };
  }

  async function findExistingIdempotentOrder({ customerId, idempotencyKey, fingerprint }) {
    const existing = await OrderModel.findOne({
      customer: customerId,
      checkoutIdempotencyKey: idempotencyKey,
    }).lean();

    if (!existing) return null;

    if (existing.checkoutFingerprint && existing.checkoutFingerprint !== fingerprint) {
      throw new AppError(
        409,
        'This checkout idempotencyKey was already used with a different cart or delivery payload.',
        { code: 'IDEMPOTENCY_CONFLICT' }
      );
    }

    const reservation = await ReservationModel.findOne({ order: existing._id }).lean();
    return {
      idempotentReplay: true,
      order: existing,
      reservation: reservation || null,
    };
  }

  /**
   * Server-authoritative atomic checkout:
   * - Checks per-customer idempotency BEFORE repricing so replays remain safe even if
   *   catalog prices or stock change afterward.
   * - Inside a replica-set transaction: prices cart, aggregates shared ingredients,
   *   creates pending Order (`paymentExpiresAt = now + 15min`), reserves stock atomically,
   *   creates Reservation + deterministic StockMovement('reserve') records.
   */
  async function createPendingOrderWithReservation({
    customerId,
    input,
    headerIdempotencyKey = undefined,
    now = new Date(),
  }) {
    const validated = validateCheckoutInput(input, { headerIdempotencyKey });
    const fingerprint = computeCheckoutFingerprint(validated);

    // 1. Safe pre-check for idempotent replay (survives subsequent price/stock changes)
    const preExisting = await findExistingIdempotentOrder({
      customerId,
      idempotencyKey: validated.idempotencyKey,
      fingerprint,
    });
    if (preExisting) {
      return preExisting;
    }

    try {
      return await runWithTransactionRetry(conn, async (session) => {
        // Re-check inside transaction in case of concurrent insert
        const txExisting = await OrderModel.findOne({
          customer: customerId,
          checkoutIdempotencyKey: validated.idempotencyKey,
        }).session(session);

        if (txExisting) {
          if (txExisting.checkoutFingerprint && txExisting.checkoutFingerprint !== fingerprint) {
            throw new AppError(
              409,
              'This checkout idempotencyKey was already used with a different cart or delivery payload.',
              { code: 'IDEMPOTENCY_CONFLICT' }
            );
          }
          const existingRes = await ReservationModel.findOne({ order: txExisting._id }).session(
            session
          );
          return {
            idempotentReplay: true,
            order: txExisting.toObject(),
            reservation: existingRes ? existingRes.toObject() : null,
          };
        }

        const { pricedLines, pricing } = await priceAndSnapshotCart({
          items: validated.items,
          expectedTotalAmount: validated.expectedTotalAmount,
          session,
        });

        const aggregatedRequirements = aggregateCartIngredientRequirements(pricedLines);
        const paymentExpiresAt = new Date(now.getTime() + commerceConfig.reservationHoldMs);
        const orderNumber = generateOrderNumber(now);

        const [createdOrder] = await OrderModel.create(
          [
            {
              orderNumber,
              customer: customerId,
              checkoutIdempotencyKey: validated.idempotencyKey,
              checkoutFingerprint: fingerprint,
              items: pricedLines.map((l) => l.orderItemSnapshot),
              deliveryAddress: validated.deliveryAddress,
              deliveryNotes: validated.deliveryNotes || '',
              subtotalAmount: pricing.subtotalAmount,
              taxAmount: pricing.taxAmount,
              deliveryFeeAmount: pricing.deliveryFeeAmount,
              totalAmount: pricing.totalAmount,
              currency: pricing.currency,
              paymentStatus: 'pending',
              fulfillmentStatus: 'awaiting_payment',
              paymentExpiresAt,
              reconciliationStatus: 'none',
              statusHistory: [
                {
                  fulfillmentStatus: 'awaiting_payment',
                  paymentStatus: 'pending',
                  changedBy: customerId,
                  note: 'Order created and awaiting payment verification.',
                  changedAt: now,
                },
              ],
            },
          ],
          { session }
        );

        const { reservation } = await reservationService.reserveIngredientsInSession({
          session,
          orderId: createdOrder._id,
          aggregatedRequirements,
          expiresAt: paymentExpiresAt,
          actorId: customerId,
        });

        return {
          idempotentReplay: false,
          order: createdOrder.toObject(),
          reservation: reservation ? reservation.toObject() : null,
        };
      });
    } catch (err) {
      // Unique index `(customer, checkoutIdempotencyKey)` race fallback
      if (err && err.code === 11000 && err.keyPattern && err.keyPattern.checkoutIdempotencyKey) {
        const winner = await findExistingIdempotentOrder({
          customerId,
          idempotencyKey: validated.idempotencyKey,
          fingerprint,
        });
        if (winner) return winner;
      }
      throw err;
    }
  }

  /**
   * Centralized admin fulfillment state machine transition with conditional DB guard.
   * Rejects unpaid orders, backward transitions, skipped stages, and force-paid attempts.
   */
  async function transitionOrderFulfillmentStatus({
    orderId,
    nextFulfillmentStatus,
    actorId,
    note = '',
    now = new Date(),
  }) {
    if (!actorId) {
      throw new AppError(403, 'Administrator actor identity is required for status transitions.', {
        code: 'FORBIDDEN',
      });
    }

    const committedOrder = await runWithTransactionRetry(conn, async (session) => {
      const order = await OrderModel.findById(orderId).session(session);
      if (!order) {
        throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
      }

      assertValidAdminFulfillmentTransition({
        currentFulfillmentStatus: order.fulfillmentStatus,
        currentPaymentStatus: order.paymentStatus,
        nextFulfillmentStatus,
      });

      const updated = await OrderModel.findOneAndUpdate(
        {
          _id: order._id,
          paymentStatus: 'paid',
          fulfillmentStatus: order.fulfillmentStatus,
        },
        {
          $set: {
            fulfillmentStatus: nextFulfillmentStatus,
          },
          $push: {
            statusHistory: {
              fulfillmentStatus: nextFulfillmentStatus,
              paymentStatus: 'paid',
              changedBy: actorId,
              note: String(note || `Fulfillment updated to ${nextFulfillmentStatus}`).slice(0, 300),
              changedAt: now,
            },
          },
        },
        { returnDocument: 'after', session }
      );

      if (!updated) {
        throw new AppError(409, 'Order state changed concurrently; reload and retry.', {
          code: 'ORDER_STATE_CONFLICT',
        });
      }

      return updated.toObject();
    });

    if (
      commerceNotificationService &&
      typeof commerceNotificationService.notifyOrderFulfillmentStatus === 'function'
    ) {
      try {
        commerceNotificationService.notifyOrderFulfillmentStatus({
          order: committedOrder,
          fulfillmentStatus: nextFulfillmentStatus,
          changedAt: now,
        });
      } catch {
        // Post-commit email failure must never convert a committed transition into an API error.
      }
    }

    return committedOrder;
  }

  return {
    computeCheckoutFingerprint,
    priceAndSnapshotCart,
    createPendingOrderWithReservation,
    transitionOrderFulfillmentStatus,
    assertValidAdminFulfillmentTransition,
  };
}

module.exports = {
  ADMIN_ALLOWED_FULFILLMENT_TRANSITIONS,
  computeCheckoutFingerprint,
  assertValidAdminFulfillmentTransition,
  createOrderService,
};
