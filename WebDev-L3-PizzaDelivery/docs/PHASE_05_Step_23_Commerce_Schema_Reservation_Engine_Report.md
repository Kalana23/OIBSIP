# PIZZA RUSH — Phase 05, Step 23: Commerce Schema Additions, Server-Authoritative Order Foundation & Atomic Inventory Reservation Engine Report

**Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)  
**Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)  
**Phase / Step:** Phase 05 — Step 23 (Isolated Backend Commerce & Reservation Engine)  
**Date:** 2026-12-31  
**Scope Status:** Complete — isolated backend implementation & testing ONLY (`PAYMENTS_ENABLED=false`, `EMAIL_ENABLED=false`, `RESERVATION_SWEEPER_ENABLED=false`, `0` live Atlas writes, `0` Git operations)

---

## 1. Executive Summary

Phase 05 — Step 23 has implemented and verified the core server-authoritative commerce foundation for PIZZA RUSH strictly in isolation:

- Extended `Order.js` and `Payment.js` with backward-compatible Phase 05 additive snapshot, idempotency, and reconciliation fields and the `2` proposed additive indexes (`40` → `42` planned for Step 29; **not applied to live Atlas**).
- Implemented strict Zod checkout validation (`server/validators/orderValidators.js`), fail-closed commerce policy configuration (`server/config/commerce.js`), shared-ingredient aggregation & atomic transactional reservation engine (`server/services/reservationService.js`), server-authoritative pricing & centralized order state machine (`server/services/orderService.js`), and guarded schema provisioning tooling (`server/scripts/provisionCommerceSchema.js`).
- Verified all `37` required isolated test scenarios in `server/tests/commerceReservation.integration.test.js`, bringing the backend suite to **`71 / 71` PASS** across `16` suites while preserving all frontend tests (`26 / 26`), zero lint warnings/errors, production build, isolated E2E (`10 / 10`), and untouched live Atlas state.

---

## 2. Approved Developer Decisions (Gate P5-1)

| Decision ID | Approved Policy Enforced in Step 23 |
|---|---|
| **D-01** | Razorpay Test Mode First behind provider abstraction *(adapter & onboarding check scheduled for Step 24; zero SDKs or keys added in Step 23)* |
| **D-02** | `taxAmount = 0`, `deliveryFeeAmount = 0` (`server/config/commerce.js`) |
| **D-03** | `minimumOrderAmount = 100` INR paise (₹1.00) |
| **D-04** | `reservationHoldMinutes = 15` (`paymentExpiresAt = now + 15min`) |
| **D-05** | Saved Addresses excluded from Phase 05 core; immutable per-order `deliveryAddress` snapshots |
| **D-06** | Late verified payments after expiration or cancellation are flagged `reconciliationStatus: 'late_payment_refund_required'` and never auto-enter kitchen or resurrect cancelled orders |
| **D-07** | `lowStockAlertCooldownHours = 6`; `EMAIL_ENABLED=false` preserved (`lastLowStockAlertAt` never mutated during stock operations) |

---

## 3. Baseline Verification

- Pre-existing Phase 04 baseline preserved intact: `66/66` prior backend tests + `5` new Step 23 suites = **`71/71` PASS**, `26/26` frontend tests PASS, `oxlint`: `0` warnings / `0` errors, `vite build`: PASS, `10/10` isolated full-stack E2E PASS.
- Live Atlas (`PizzaRushCluster / pizza_rush`) verified read-only unchanged (`9` collections, `40` indexes, `25` ingredients, `9` products, `24` stock movements, `1` admin, `1` customer, `0` orders, `0` payments, `0` reservations, `reservationHasTtl: false`).

---

## 4. Created & Modified Files

### Created Files
- `server/config/commerce.js`
- `server/validators/orderValidators.js`
- `server/services/reservationService.js`
- `server/services/orderService.js`
- `server/scripts/provisionCommerceSchema.js`
- `server/tests/commerceReservation.integration.test.js`
- `docs/PHASE_05_Step_23_Commerce_Schema_Reservation_Engine_Report.md`

### Modified Files
- `server/models/Order.js`
- `server/models/Payment.js`
- `server/package.json`
- `server/tests/step21AtlasTooling.integration.test.js` *(preserved exact pre-Step-23 `36` → `40` Step 21 index baseline fixture)*

---

## 5. Schema Changes

### `server/models/Order.js` (Additive Only)
- **`orderItemSchema`:** `itemKindSnapshot` (optional enum), `sizeId` (`null | regular | medium | large`), `sizeLabel` (`default: null`), `sizePriceDeltaSnapshot` (non-negative int, `default: 0`), `recipeMultiplierSnapshot` (`1..5`, `default: 1`).
- **`orderSchema`:** `checkoutIdempotencyKey` (optional `8..128` safe chars), `checkoutFingerprint` (optional SHA-256 hex digest), `deliveryNotes` (`<= 300`, `default: ''`), `paymentExpiresAt` (`default: null`), `cancelledAt` (`default: null`), `cancellationReason` (`<= 300`, `default: ''`), `reconciliationStatus` (`none | late_payment_refund_required | duplicate_payment_refund_required | payment_state_uncertain | resolved`, `default: 'none'`).

### `server/models/Payment.js` (Additive Only)
- **`paymentSchema`:** `processedWebhookEventIds` (bounded unique string array, max `50`), `failureCode` (`<= 80`), `failureReason` (`<= 300`), `refundId` (`default: null`), `refundAmount` (non-negative int `<= amount`, `default: 0`), `reconciliationStatus` (`default: 'none'`).
- **Gateway Uniqueness Analysis:** Preserving unique `{ gateway: 1, gatewayOrderId: 1 }` and partial unique `{ gateway: 1, gatewayPaymentId: 1 }` safely supports multiple payment attempts (each deliberate retry creates a new `gatewayOrderId`) while preventing duplicate capture recording; any secondary capture on an already-verified gateway order is flagged via `reconciliationStatus: 'duplicate_payment_refund_required'` without overwriting verified payment data. Replay protection relies on transactional conditional updates + unique `gatewayPaymentId`, not a non-unique lookup index.

---

## 6. Exact Proposed Index Definitions (`40` → `42`, Pending Step 29 Approval)

1. **`orders.customer_1_checkoutIdempotencyKey_1`**
   - Keys: `{ customer: 1, checkoutIdempotencyKey: 1 }`
   - Options: `{ unique: true, partialFilterExpression: { checkoutIdempotencyKey: { $type: 'string' } } }`
   - Purpose: Database-level final concurrency guard for per-customer checkout idempotency while remaining 100% compatible with legacy documents lacking the field.
2. **`payments.verificationStatus_1_reconciliationStatus_1_createdAt_-1`**
   - Keys: `{ verificationStatus: 1, reconciliationStatus: 1, createdAt: -1 }`
   - Options: `{}` (non-unique operational/reconciliation query index)
   - Purpose: Powers Admin Payments filtering and reconciliation-alert queue sorting newest-first without falsely implying non-unique webhook replay enforcement.

Verified via read-only `npm run db:provision:commerce:atlas:dry-run`: `appliedWrites: false`, `databaseTotalsBefore: 40`, `databaseTotalsAfter: 40`, `conflicts: []`, `reservationHasTtl: false`.

---

## 7. Backward Compatibility Analysis

- All existing Phase 02 offline (`models.offline.test.js`) and integration (`models.integration.test.js`) model tests continue passing unmodified because all new `Order` and `Payment` fields are optional or carry safe defaults, and the `Order` idempotency index uses a partial string filter.
- Existing `Reservation` (NO-TTL preserved), `StockMovement` (`reserve`/`release`/`consume`/`restock`/`adjustment`), `Ingredient`, and `Pizza` models required **zero** changes.

---

## 8. Checkout Contract (`server/validators/orderValidators.js`)

- Strict Zod `.strict()` schema rejects unknown fields, prototype pollution, NoSQL `$` operators, and client-supplied prices, totals, or payment statuses.
- Supports `1..25` cart lines (`1..20` qty per line, `<= 50` total items per order), canonical 24-hex ObjectIds (`catalog` + `custom`), `deliveryAddress` (requiring `state`, optional `line2`, `country: 'India'`), optional `deliveryNotes`, optional `expectedTotalAmount` (comparison only), and canonical `idempotencyKey` (`8..128` safe characters).
- **Canonical Idempotency Key Rule:** Accepts body `idempotencyKey` or header `Idempotency-Key`; if both are supplied and differ, rejects with `400 IDEMPOTENCY_KEY_MISMATCH`.

---

## 9. Server Pricing Verification (`server/services/orderService.js`)

- Catalog pizzas: `unitTotal = basePrice + selectedSize.priceDelta`.
- Non-pizza products: `unitTotal = basePrice`; rejects `sizeId` with `400 NON_PIZZA_SIZE_FORBIDDEN`.
- Custom pizzas: reuses exact Step 18 size delta + active ingredient priceAdjustment summation and strict category matching (`base`, `sauce`, `cheese`, `<= 6` unique `vegetable`, `<= 4` unique `meat`).
- Enforces `taxAmount = 0`, `deliveryFeeAmount = 0`, `minimumOrderAmount = 100` paise, safe integer bounds, and `409 PRICE_CHANGED` with fresh itemized totals and **zero DB writes** if `expectedTotalAmount` disagrees.
- Snapshots remain immutable even if catalog prices change immediately after checkout.

---

## 10. Idempotency Behavior

- Computes deterministic SHA-256 `checkoutFingerprint` over canonical sorted cart items + delivery address/notes (ignoring review-only `expectedTotalAmount` and topping array order).
- Same customer + same key + same intent returns existing order/reservation (`idempotentReplay: true`) even after catalog prices or stock change — zero repricing, zero extra stock reserved, zero duplicate ledger rows.
- Same customer + same key + different intent returns `409 IDEMPOTENCY_CONFLICT`.
- Different customers may safely use the same key; concurrent identical requests resolve cleanly via unique `{ customer, checkoutIdempotencyKey }` index fallback.

---

## 11. Inventory Aggregation Results

- `aggregateCartIngredientRequirements` computes `perUnitRequired = Math.ceil(recipeQuantity * recipeMultiplier)` per line first, multiplies by `itemQuantity`, sums shared ingredients across all standard, custom, and recipe-backed non-pizza lines, and returns a deterministically sorted ascending ObjectId list (preventing deadlocks).
- Confirmed mathematically: e.g., `3×` Medium (`1.5×`) of a `1`-unit ingredient yields `Math.ceil(1 * 1.5) * 3 = 6` (never rounded after multiplying).
- Untracked recipe-less items (e.g., drinks) contribute `0` ingredient reservations.

---

## 12. Reservation Lifecycle (`server/services/reservationService.js`)

- **Hold (`reserve`):** Atomic replica-set transaction conditionally increments `reservedStock` only where `availableStock - reservedStock >= qty`, recomputes `stockAlertState`, inserts `Reservation(active, expiresAt = now + 15m)`, and inserts `StockMovement('reserve', idempotencyKey: resv:hold:<orderId>:<ingId>)`. Aborts entirely on any insufficient ingredient with `409 OUT_OF_STOCK` and `unavailableIngredientIds`.
- **Consume (`consume`):** Strictly requires trusted `paymentVerificationContext` (`verified: true`, `trustedSource: 'verified_payment_workflow'`, exact `verifiedAmount === order.totalAmount`). Atomically transitions `Reservation` `active -> consumed`, decrements both `availableStock` and `reservedStock`, logs `StockMovement('consume', resv:consume:<orderId>:<ingId>)`, and moves `Order` to `paid / order_received`. Repeated calls replay idempotently.
- **Release (`release`):** Atomically transitions `Reservation` `active -> released`, decrements `reservedStock` (leaving `availableStock` unchanged), logs `StockMovement('release', resv:release:<orderId>:<ingId>)`, cancels `Order`, and appends `statusHistory`. Rejects paid/consumed orders (`409 ORDER_ALREADY_PAID`); repeated releases replay safely.

---

## 13. Expiration & Reconciliation Behavior

- **Bounded Sweeper (`sweepExpiredUnpaidOrders`):** Disabled by default (`RESERVATION_SWEEPER_ENABLED=false`; zero background schedulers started in Step 23). Processes bounded batches (`default: 25`, `max: 100`) oldest-first using `{ status: 1, expiresAt: 1 }` for tracked orders AND `Order.paymentExpiresAt` for untracked-only orders.
- **In-Flight Payment Deferral:** When an expired order has a `Payment` in `created`/`pending` state and `paymentStateChecker` cannot prove it unpaid/failed, the sweeper defers stock release and sets `reconciliationStatus: 'payment_state_uncertain'` on both `Order` and `Payment`.
- **Consistent Deadline Guard (Decision D-06):** Even if the sweeper has not yet executed, `consumeReservationForVerifiedPayment` checks `now > paymentExpiresAt` / `now > reservation.expiresAt` and cancelled/released state, releasing any overdue hold and flagging `late_payment_refund_required` without entering kitchen fulfillment.

---

## 14. Order State Transition Matrix (`server/services/orderService.js`)

- **Allowed Admin Fulfillment Chain (paid orders only):** `order_received -> in_kitchen -> sent_to_delivery -> delivered` (enforced both in `assertValidAdminFulfillmentTransition` AND conditional `findOneAndUpdate({ paymentStatus: 'paid', fulfillmentStatus: current })` inside a transaction).
- **Blocked Transitions:** Unpaid fulfillment (`409 UNPAID_ORDER_FORBIDDEN`), admin force-paid (no such operation exists), skipped stages (`order_received -> delivered`), backward transitions (`delivered -> in_kitchen`), reactivating cancelled orders, and resurrecting expired/cancelled orders on late payment.

---

## 15. Concurrency & Rollback Test Results

Verified directly in `server/tests/commerceReservation.integration.test.js` (isolated temporary MongoDB replica set, `0` Atlas writes, `0` Mongoose warnings):
- **Concurrent Stock Contention:** 2 customers racing for the exact last `2` units → `1` succeeded, `1` rejected with `409 OUT_OF_STOCK`, `availableStock: 2`, `reservedStock: 2`, `lastLowStockAlertAt: null`.
- **Concurrent Identical Idempotency Keys:** 2 parallel identical checkouts → `1` order created, both returned identical `order._id`.
- **Injected Transaction Failure Rollback:** Failure injected via `testHooks.afterReserveBeforeCommit` → `0` orders, `0` reservations, `0` extra stock movements, `0` leaked `reservedStock`.
- **Concurrent Sweeper Execution:** 2 parallel sweepers against expired tracked + untracked + in-flight orders → exact-once releases (`1` tracked + `1` untracked), `1` in-flight deferred (`payment_state_uncertain`), `0` duplicate `StockMovement` rows.

---

## 16. Full Regression Results

| Suite / Verification | Result | Details |
|---|---|---|
| Step 23 Commerce & Reservation Suite (`npm run test:step23-commerce`) | **PASS (`5 / 5` blocks)** | Covers all `37` required Step 23 scenarios with `0` warnings |
| Full Backend Regression (`server` `npm test`) | **PASS (`71 / 71`)** | All `16` suites (`66` baseline + `5` Step 23, `0` failures) |
| Frontend Lint (`client` `npm run lint`) | **PASS** | `0` warnings, `0` errors across `56` files |
| Frontend Unit & Integration (`client` `npm test`) | **PASS (`26 / 26`)** | All `5` Vitest suites (`0` failures) |
| Frontend Production Build (`client` `npm run build`) | **PASS** | `80` modules built in `533ms` |
| Isolated Full-Stack E2E (`runStep20IsolatedE2E.js`) | **PASS (`10 / 10`)** | `LEFTOVER_TEMP_DIRS=0` |

---

## 17. Security & Privacy Audit

- `PAYMENTS_ENABLED=false`, `EMAIL_ENABLED=false`, `RESERVATION_SWEEPER_ENABLED=false`, `autoCreate=false`, `autoIndex=false` preserved.
- `TRACKED_ENV=NONE`, `OTHER_OIBSIP=NONE`, `TEMP_RS_DIRS=0`, `STEP23_SECRET_HITS=NONE`.
- Zero payment SDKs installed, zero Razorpay credentials requested or created, zero emails dispatched, zero Git commands executed.

---

## 18. Live Database Preservation (`PizzaRushCluster / pizza_rush`)

Confirmed read-only after all tests:
- `9` collections, `40` indexes (`reservationHasTtl: false`)
- `25` ingredients, `9` products (`8` active / `1` inactive), `24` initial stock movements
- `1` administrator, `1` existing verified customer
- `0` orders, `0` payments, `0` reservations

---

## 19. Known Limitations (Intentional Step 23 Boundaries)

- No Razorpay adapter, webhook route, customer/admin HTTP commerce routes, or active background sweeper scheduler are mounted yet (scheduled for Steps 24–25).
- The `2` additive commerce indexes (`40` → `42`) are tested in isolation and remain unapplied on live Atlas until Step 29 explicit approval.
- Frontend checkout remains honestly disabled in Phase 05 preview mode until Step 26.

---

## 20. Step 24 Preparation Requirements

Before starting **Step 24 (Payment Gateway Abstraction, Razorpay Test-Mode Adapter & Raw-Body Webhooks)**:
- Confirm Razorpay developer account eligibility for Test Mode (`rzp_test_...`) before requesting private local keys (Step 24 implementation and isolated tests can verify the adapter, HMAC-SHA256 verification, raw-body webhook parsing, replay/late-payment handling, and `rzp_live_` rejection without needing live keys until Step 29).

---

## 21. Suggested Manual GitHub Desktop Commit Message

```text
feat(pizza-rush): implement phase 05 step 23 commerce schema additions and atomic reservation engine
```

---

## 22. Final Step 23 Readiness Decision

### **STEP 23 READINESS DECISION: GO**

All Step 23 deliverables, schema additions, server-authoritative pricing, idempotency, atomic reservation lifecycle, bounded expiration sweeper, order state machine, guarded commerce provisioning script, and isolated verification suites passed with **zero failures, zero warnings, zero leftover temp dirs, and zero live Atlas mutations**.

**Stopping here as instructed.** Awaiting explicit developer approval before proceeding to **Step 24**.
