# PIZZA RUSH — Phase 05: Commerce Architecture, Inventory Reservation & Payment Integration Implementation Plan

**Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)  
**Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)  
**Phase / Step:** Phase 05 — Step 22 (Architecture Audit & Implementation Planning ONLY)  
**Project Root:** `D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery`  
**Date:** 2026-12-31  
**Execution Scope:** Strictly read-only audit & planning documentation. Zero source code modifications, zero package installs, zero live Atlas writes, zero payment SDK/account creation, zero emails sent, and zero Git operations executed.

> [!NOTE]
> **Fact vs. Recommendation Discipline:** Throughout this document, **Verified Facts** refer strictly to existing inspected code, live Atlas counts, and official provider documentation; **Recommendations** are proposed architectural designs for Steps 23–30; **Open Business Decisions** require explicit developer sign-off before implementation begins.

---

## 1. Executive Summary

Phase 04 (Steps 16–21) successfully delivered and activated the live PIZZA RUSH catalog, server-side custom pizza quotation engine, protected admin catalog/inventory console, and dedicated administrator account on `PizzaRushCluster / pizza_rush`. Phase 05 completes the core full-stack commerce loop:

1. **Server-Authoritative Checkout & Order Creation:** Converts canonical cart items (`catalog` and `custom`) into immutable `Order` snapshots priced strictly on the server in integer **INR paise**, guarded by per-customer checkout idempotency keys.
2. **Atomic Inventory Reservation Engine:** Aggregates ingredient requirements across all cart lines (including shared ingredients across multiple pizzas using `Math.ceil(quantity * recipeMultiplier)`), atomically reserves unreserved stock inside a MongoDB replica-set transaction, and manages deterministic `reserve` → `consume` (on verified payment) or `reserve` → `release` (on failure, cancellation, or expiration) lifecycles while strictly preserving the **Reservation NO-TTL invariant**.
3. **Hosted Test-Mode-First Payment Gateway Integration:** Recommends **Razorpay Standard Checkout + Orders API + HMAC-SHA256 Verification & Webhooks (Test Mode First)** behind a clean provider adapter (`razorpay` default, `stripe` interface-compatible), with zero raw card/CVV handling and full reconciliation for duplicate, out-of-order, or late post-expiration payments.
4. **Customer & Admin Order Management + Live Fulfillment Tracking:** Connects `/checkout`, `/account` (Active Orders, Order History), `/track-order`, and `/admin` (Orders, Payments, Reservations, Overview operational metrics) to real authenticated APIs while preserving the **Cinematic Inferno** design system and Phase 03–04 security controls.
5. **Opt-In Transactional & Low-Stock Email Alerts:** Extends the verified Nodemailer/Gmail infrastructure (`EMAIL_ENABLED=false` default) with idempotent order, status, and low-stock admin notifications (activated only under explicit future approval).

---

## 2. Phase 04 Baseline Verification (Verified Facts)

| Baseline Metric | Verified State |
|---|---|
| **Dedicated MongoDB Atlas Target** | Project `PIZZA RUSH` / Cluster `PizzaRushCluster` (`pizzarushcluster.9hsb7kf.mongodb.net`) / DB `pizza_rush` / User `pizza_rush_app` (`readWrite@pizza_rush` only) |
| **Collections / Indexes** | `9` collections, `40` indexes (`Reservation` NO-TTL confirmed: `reservationHasTtl: false`) |
| **Catalog & Inventory Data** | `9` products (`8` active, `1` inactive dessert), `25` ingredients (`5` bases, `5` sauces, `4` cheeses, `7` vegetables, `4` meats; `1` intentionally zero-stock), `24` initial `StockMovement` records |
| **Accounts & Commerce Tables** | `1` dedicated verified active `admin`, `1` preserved verified active `customer`, `0` orders, `0` payments, `0` reservations *(auth session counts vary naturally with login/refresh/logout)* |
| **Automated Test Suites** | Backend: `66/66` PASS (`15` suites); Frontend: `26/26` PASS (`5` suites); Isolated E2E: `10/10` PASS; Responsive Chrome QA (`360px–1920px`): `24/24` PASS (`0` overflow, `0` console/page errors) |
| **Static & Build Quality** | `oxlint`: `0` warnings, `0` errors; `vite build`: PASS; `EMAIL_ENABLED=false`; `autoCreate=false`; `autoIndex=false` |

---

## 3. Existing Foundation Audit (Verified Facts & Gap Analysis)

### 3.1 Reusable Assets Already Implemented
| Component | Path | Verified Capabilities | Phase 05 Reuse / Delta |
|---|---|---|---|
| **Order Model** | `server/models/Order.js` | `orderNumber` (`unique`, `sparse`), `customer`, `items` (`catalog`/`custom` snapshots, integer paise line-total validator), `deliveryAddress`, `subtotalAmount`/`taxAmount`/`deliveryFeeAmount`/`totalAmount` invariant, separate `paymentStatus` & `fulfillmentStatus`, unpaid-order guard validator (`preventUnpaidConfirmedOrder`), `statusHistory`, 3 indexes. | **Reuse + Small Additive Enhancements:** Add optional `sizeId`/`sizeLabel`/`sizePriceDeltaSnapshot`/`recipeMultiplierSnapshot`/`itemKindSnapshot` on `orderItemSchema`, `checkoutIdempotencyKey` (partial unique per customer), `deliveryNotes`, `paymentExpiresAt`, `cancelledAt`, `cancellationReason`. |
| **Payment Model** | `server/models/Payment.js` | `order`, `gateway` (`['razorpay', 'stripe']`, default `'razorpay'`), `gatewayOrderId` (unique per gateway), `gatewayPaymentId` (partial unique string per gateway), `gatewaySignatureVerified`, integer `amount`/`currency`, `verificationStatus` (`created`, `pending`, `verified`, `failed`, `refunded`), timestamps, zero PCI card fields, 3 indexes. | **Reuse + Small Additive Enhancements:** Add `processedWebhookEventIds` (or dedicated `PaymentWebhookEvent` / array bounded cap), `failureCode`, `failureReason`, `refundId`, `refundAmount`, `latePaymentFlag` / `reconciliationStatus`. |
| **Reservation Model** | `server/models/Reservation.js` | `order` (unique), `items` (non-empty, unique ingredients, positive ints), `expiresAt`, `status` (`active`, `consumed`, `released`), `consumedAt`, `releasedAt`, `releaseReason`, `{ status: 1, expiresAt: 1 }` index with **explicit NO-TTL invariant**. | **Reuse As-Is:** Already satisfies Phase 05 atomic reservation lifecycle without schema modification. |
| **StockMovement Model** | `server/models/StockMovement.js` | `ingredient`, `order`, `movementType` (`['restock', 'reserve', 'release', 'consume', 'adjustment']`), `adjustmentDirection`, positive `quantity`, `actor`, `reason`, unique `idempotencyKey`, 3 indexes. | **Reuse As-Is:** Exact `reserve`, `release`, and `consume` enum values are already provisioned! |
| **Ingredient & Pizza Models** | `server/models/Ingredient.js`, `server/models/Pizza.js` | `availableStock`, `reservedStock` (`0 <= reservedStock <= availableStock`), `lowStockThreshold`, `stockAlertState`, `lastLowStockAlertAt`, `computeStockAlertState()`, `itemKind`, `sizeOptions` (`regular`/`medium`/`large` with `priceDelta` & `recipeMultiplier`). | **Reuse As-Is:** No changes needed; `lastLowStockAlertAt` already supports low-stock alert cooldowns. |
| **Inventory & Builder Logic** | `server/utils/inventoryAvailability.js`, `server/services/builderService.js` | `computeUnreservedStock()`, `computeRequiredIngredientQuantity()` (`Math.ceil(qty * mult)`), `evaluateRecipeAvailability()`, `evaluateProductAvailability()`, server-side custom pizza formula. | **Reuse Directly:** Share exact requirement & pricing helpers in `checkoutService` so quote and order pricing never diverge. |
| **Auth, RBAC, CSRF, Rate Limits** | `server/middleware/authMiddleware.js`, `csrfProtection.js`, `rateLimiter.js`, `validateRequest.js`, `app.js` | Live DB user/role/status verification (`authenticate`, `requireRole`), `X-CSRF-Protection: 1` + exact-origin CSRF guard, NoSQL injection rejection, `express.json({ limit: '16kb' })`. | **Reuse + Important Webhook Route Caveat:** Webhook routes (`/api/webhooks/payments/:gateway`) must be mounted **before** global `express.json()` with `express.raw({ type: 'application/json' })` and bypass browser CSRF (authenticating via cryptographic HMAC signature instead). |
| **Email Infrastructure** | `server/services/emailService.js`, `server/utils/emailDispatcher.js` | Strict TLS Nodemailer Gmail transport, fail-closed when `EMAIL_ENABLED=false`, bounded async dispatcher, secret redaction. | **Reuse + Add Commerce Templates:** Add sanitized order, status, cancellation, and low-stock alert templates while keeping `EMAIL_ENABLED=false` by default. |
| **Frontend Cart & Auth** | `client/src/context/CartContext.jsx`, `client/src/services/authClient.js`, `CheckoutPage.jsx`, `AccountPage.jsx`, `TrackOrderPage.jsx`, `AdminDashboardPage.jsx` | Canonical cart items (`catalog`/`custom` 24-hex ObjectIds), legacy preview detection, memory-only JWT `authorizedFetch`, Cinematic Inferno pages with honest pending placeholders. | **Audit Gaps Found Below (Section 3.2).** |

### 3.2 Verified Codebase Gaps Identified During Step 22 Audit
1. **No Commerce Routes/Controllers/Services:** `Order`, `Payment`, and `Reservation` models are not yet wired into `server/app.js`, `server/scripts/devAtlasServer.js`, or `server/scripts/devAuthServer.js` (`models` injection).
2. **`Order.orderItemSchema` Missing Size Metadata:** Currently stores `basePriceSnapshot`, `unitTotalSnapshot`, `lineTotalSnapshot`, and `customSelections`, but lacks `sizeId`, `sizeLabel`, `sizePriceDeltaSnapshot`, `recipeMultiplierSnapshot`, and `itemKindSnapshot`.
3. **Missing Checkout Idempotency Constraint:** `Order.js` has no `checkoutIdempotencyKey` field/index to prevent duplicate orders from double-clicks or retry storms.
4. **`CheckoutPage.jsx` Missing Required `Order.deliveryAddress.state` Field:** `Order.js` requires `deliveryAddress.state` (and supports optional `line2` and `country` defaulting to `'India'`), whereas `CheckoutPage.jsx` currently collects only `name`, `phone`, `addressLine`, `city`, `postalCode`, and `notes`.
5. **Minor Phase 04 Admin Filter Mismatch Caught in Audit:** `client/src/components/admin/AdminCatalogPanels.jsx` defines `MOVEMENT_TYPES` in the Stock Movements filter dropdown as `['initial_seed', 'restock', 'adjustment', 'reservation_hold', 'reservation_release', 'order_commit']`, whereas `server/models/StockMovement.js` enforces `['restock', 'reserve', 'release', 'consume', 'adjustment']`. This must be aligned during Phase 05 Admin Frontend integration (not modified in Step 22).
6. **Minor Account UI Polish Identified (`client/src/pages/AccountPage.jsx`):**
   - Eyebrow heading hardcodes `PIZZA RUSH • Customer Dashboard` even when signed in as an `admin` (should display `Administrator Account` / `My Account` dynamically by role).
   - Order History empty-state button says `Explore Preview Menu` (stale copy from before Phase 04; should say `Explore Live Menu`).
7. **`TrackOrderPage.jsx` Static Preview Import:** Still imports `ORDER_TRACKING_STAGES` from `../data/previewCatalog` with no authenticated backend lookup.
8. **No Reservation Expiration Sweeper:** No guarded background/on-demand worker exists yet to expire overdue `active` reservations and release `Ingredient.reservedStock`.

---

## 4. Commerce Architecture

### 4.1 Layered Backend Module Design
Following the existing CommonJS dependency-injected architecture (`server/app.js`):
- `server/validators/orderValidators.js` — Strict Zod schemas for checkout creation, payment verification, order cancellation, order listing/tracking, admin fulfillment transitions, and admin reservation/payment queries.
- `server/services/reservationService.js` — Pure transactional inventory aggregation (`aggregateCartIngredientRequirements`), atomic reservation hold (`reserveIngredientsForOrder`), atomic consumption (`consumeReservationForOrder`), atomic release (`releaseReservationForOrder`), and guarded expiration sweep (`sweepExpiredReservations`).
- `server/services/orderService.js` — Server-authoritative cart pricing, immutable snapshot builder, order number generator (`PR-YYYYMMDD-XXXXXX`), state transition guard, customer ownership enforcement, and admin fulfillment transitions.
- `server/services/payments/paymentGateway.js` — Provider abstraction (`createGatewayOrder`, `verifyCheckoutSignature`, `verifyWebhookSignature`, `fetchGatewayPayment`, `initiateRefund`) with `razorpayAdapter.js` (primary) and `stripeAdapter.js` (optional interface stub) plus a test-only `stubGatewayAdapter` injected strictly in automated unit/integration tests (never selectable in runtime server profiles).
- `server/services/paymentService.js` — Orchestrates payment creation, signature verification, webhook ingestion, idempotent order confirmation + reservation consumption, failed/abandoned handling, and late-payment reconciliation flagging.
- `server/controllers/orderController.js`, `paymentController.js`, `adminCommerceController.js`
- `server/routes/orderRoutes.js`, `paymentRoutes.js`, `webhookRoutes.js`, `adminCommerceRoutes.js`
- `server/workers/reservationSweeper.js` — Opt-in, explicitly guarded expiration sweeper (disabled by default; never started on Atlas without explicit approval).

### 4.2 Server-Authoritative Pricing & Monetary Rules
- All monetary figures remain **non-negative integers in INR paise** (`currency: 'INR'`).
- The server completely **ignores** any client-supplied `unitPrice`, `lineTotal`, `subtotal`, `tax`, `deliveryFee`, `totalAmount`, `paymentStatus`, or `isAvailable` fields (rejected by Zod `.strict()`).
- **Catalog Items (`itemType: 'catalog'`):**
  - Look up `Pizza` by canonical 24-hex ObjectId; verify `isActive === true`.
  - If `itemKind === 'pizza'`, validate `sizeId` against `product.sizeOptions`, compute `unitTotal = product.basePrice + sizeOption.priceDelta`, and snapshot `recipeMultiplier`.
  - If non-pizza (`side`, `drink`, `dessert`), reject `sizeId` if supplied; compute `unitTotal = product.basePrice` and `recipeMultiplier = 1`.
  - Enforce quantity `1..20` per line (and a bounded cart max, e.g., `<= 25` distinct lines / `<= 50` total items per order).
- **Custom Items (`itemType: 'custom'`):**
  - Reuse Step 18 `builderService` rules (`sizeId`, `baseId`, `sauceId`, `cheeseId`, `<= 6` unique `vegetableIds`, `<= 4` unique `meatIds`, quantity `1..20`), validate every ingredient is `isActive === true` and matches its expected category, and calculate `unitTotal = sizeDelta + basePrice + saucePrice + cheesePrice + vegetableSubtotal + meatSubtotal`.
- **Taxes, Delivery Fee, Discounts, Minimum Order:**
  - **Zero invented fees:** Unless the developer explicitly approves a tax percentage or delivery fee rule at Decision Gate D-02/D-03 (Section 19), `taxAmount = 0`, `deliveryFeeAmount = 0`, and `totalAmount = subtotalAmount`.
- **Cart Price Drift Detection:**
  - Checkout accepts an optional `expectedTotalAmount` (integer paise from the customer's review screen). If the live server-recalculated `totalAmount` differs from `expectedTotalAmount`, the server returns `409 PRICE_CHANGED` with the fresh itemized breakdown so the customer explicitly reviews and confirms the updated total before paying (never silently charging a higher amount!).

---

## 5. Checkout Workflow Diagram

```mermaid
sequenceDiagram
    actor Customer
    participant UI as React Checkout UI
    participant API as Express Checkout API
    participant DB as MongoDB Atlas (Replica Set)
    participant GW as Payment Gateway (Razorpay)

    Customer->>UI: Review Cart + Enter Delivery Address + Confirm
    UI->>API: POST /api/orders/checkout (Bearer JWT, X-CSRF-Protection: 1, Idempotency-Key)
    Note over API: Validate Zod schema, check existing order by (customer, idempotencyKey)
    API->>DB: Start Replica-Set Transaction
    API->>DB: Load active Pizzas & Ingredients, recalculate exact INR paise totals
    alt Price changed vs expectedTotalAmount
        API-->>UI: 409 PRICE_CHANGED (fresh itemized totals)
    end
    API->>DB: Aggregate total ingredient units across ALL cart items (Math.ceil)
    API->>DB: Conditional $inc reservedStock where (availableStock - reservedStock >= qty)
    alt Insufficient unreserved stock on ANY ingredient
        API->>DB: Abort Transaction (zero partial reservations)
        API-->>UI: 409 OUT_OF_STOCK (unavailableIngredientIds)
    end
    API->>DB: Insert Order (pending / awaiting_payment) + Reservation (active, expiresAt) + StockMovement(reserve)
    API->>DB: Commit Transaction
    API->>GW: Create Gateway Order (amount in paise, currency INR, receipt=orderNumber)
    GW-->>API: gatewayOrderId
    API->>DB: Insert Payment (created, gatewayOrderId, amount, INR)
    API-->>UI: 201 Created (order snapshot, reservation expiresAt, gateway checkout params)

    UI->>GW: Open Hosted Razorpay Checkout (zero card data touches PIZZA RUSH)
    Customer->>GW: Complete Payment (Test Mode)
    GW-->>UI: gatewayOrderId, gatewayPaymentId, gatewaySignature
    UI->>API: POST /api/payments/verify (Bearer JWT, X-CSRF-Protection: 1)
    Note over API: Verify HMAC-SHA256(orderId|paymentId) via timingSafeEqual + verify amount/currency
    API->>DB: Transaction: Payment->verified, Order->paid/order_received, Reservation->consumed, Ingredient (-availableStock, -reservedStock), StockMovement(consume)
    API-->>UI: 200 OK (Confirmed Order Receipt)

    GW--)API: Async Webhook POST /api/webhooks/payments/razorpay (X-Razorpay-Signature, raw body)
    Note over API: Idempotent reconciliation (already verified -> 200 no-op; missed callback -> confirms order; late after expiry -> flags latePaymentReviewRequired)
```

---

## 6. Inventory Reservation Lifecycle

### 6.1 Shared-Ingredient Aggregation Formula
Suppose a cart contains:
- `2×` Medium Margherita (`recipeMultiplier = 1.5`, base recipe uses `1` `fior-di-latte` and `1` `neapolitan-sourdough`)
- `1×` Large Custom Pizza (`recipeMultiplier = 2.0`, uses `1` `fior-di-latte` and `1` `neapolitan-sourdough`)

Per-line requirement uses the existing Step 17/18 conservative ceiling rule (`inventoryAvailability.computeRequiredIngredientQuantity`):
- Line 1 per unit: `Math.ceil(1 * 1.5) = 2` → × `2` qty = `4` units of `fior-di-latte`, `4` units of `neapolitan-sourdough`.
- Line 2 per unit: `Math.ceil(1 * 2.0) = 2` → × `1` qty = `2` units of `fior-di-latte`, `2` units of `neapolitan-sourdough`.
- **Combined Aggregated Map (sorted ascending by `ingredientId` to prevent lock-order deadlocks):**
  - `fior-di-latte`: `6` units
  - `neapolitan-sourdough`: `6` units
- Non-pizza items with empty `recipe: []` (e.g., `drink`) contribute `0` ingredient reservations (consistent with Step 17 untracked non-pizza policy). If an order consists solely of untracked non-pizza items, no `Reservation` document is created (or `Reservation` is skipped cleanly since `Reservation.items` requires `>= 1` item — documented cleanly in `orderService`).

### 6.2 Atomic Stock Equations & Audit Invariants
Every mutation executes inside a MongoDB replica-set transaction and enforces `0 <= reservedStock <= availableStock`:

| Event | `Ingredient` Conditional Update | `Reservation.status` | `StockMovement` Record | Idempotency Key Format |
|---|---|---|---|---|
| **1. Hold (Checkout)** | Filter: `{ _id, isActive: true, $expr: { $gte: [{ $subtract: ['$availableStock', '$reservedStock'] }, qty] } }` → `$inc: { reservedStock: +qty }`, recompute `stockAlertState` | Insert `active` (`expiresAt = now + TTL_MINUTES`) | `movementType: 'reserve'`, `quantity: qty`, `order: orderId` | `resv:hold:${orderId}:${ingredientId}` |
| **2. Consume (Payment Verified)** | Guard `Reservation.status === 'active'` → Filter: `{ _id, availableStock: { $gte: qty }, reservedStock: { $gte: qty } }` → `$inc: { availableStock: -qty, reservedStock: -qty }`, recompute `stockAlertState` | `active` → `consumed`, set `consumedAt` | `movementType: 'consume'`, `quantity: qty`, `order: orderId` | `resv:consume:${orderId}:${ingredientId}` |
| **3. Release (Payment Failed / Cancelled / Expired)** | Guard `Reservation.status === 'active'` → Filter: `{ _id, reservedStock: { $gte: qty } }` → `$inc: { reservedStock: -qty }`, recompute `stockAlertState` | `active` → `released`, set `releasedAt`, `releaseReason` | `movementType: 'release'`, `quantity: qty`, `order: orderId` | `resv:release:${orderId}:${ingredientId}` |

### 6.3 Reservation State Diagram & Guarded Expiration Sweeper
```mermaid
stateDiagram-v2
    [*] --> active : Checkout Transaction (reserve)
    active --> consumed : Verified Payment (consume)
    active --> released : Payment Failed / Customer Cancelled / Sweeper Expired (release)
    consumed --> [*] : Final (Immutable)
    released --> [*] : Final (Immutable)
```

- **NO-TTL Invariant Preserved:** `Reservation` will **never** have a MongoDB TTL index. Silent MongoDB TTL deletion would leak `Ingredient.reservedStock` permanently.
- **Guarded Expiration Sweeper (`server/workers/reservationSweeper.js`):**
  - Default disabled (`RESERVATION_SWEEPER_ENABLED=false`). Never activated against live Atlas in Step 22.
  - Queries `{ status: 'active', expiresAt: { $lte: now } }` in bounded batches (e.g., `limit: 25`, oldest first) using the existing `{ status: 1, expiresAt: 1 }` index.
  - For each expired reservation, opens a transaction, atomically transitions `Reservation` (`active` → `released`, `releaseReason: 'expired_unpaid_timeout'`), decrements `Ingredient.reservedStock`, logs `StockMovement('release')`, and transitions `Order` (`awaiting_payment` → `cancelled`, `paymentStatus: 'failed'` if still `pending`, appending `statusHistory`).
  - Before releasing an expired order that already has a `Payment` record, optionally performs a gateway status check (or marks `reconciliationNeeded` if gateway is unreachable) so an in-flight payment isn't prematurely cancelled mid-capture.
  - **Idempotent & Safe Under Concurrency:** Because the transition filters on `status: 'active'` inside a transaction and uses deterministic `StockMovement.idempotencyKey`, overlapping sweeps or simultaneous webhook delivery cannot double-release stock.

---

## 7. Order State Transition Matrix

`Order` strictly separates `paymentStatus` (`pending`, `authorized`, `paid`, `failed`, `refunded`) from `fulfillmentStatus` (`awaiting_payment`, `order_received`, `in_kitchen`, `sent_to_delivery`, `delivered`, `cancelled`) and appends an immutable `statusHistory` record (`fulfillmentStatus`, `paymentStatus`, `changedBy`, `note`, `changedAt`) on every transition.

### 7.1 Valid State Transitions
| Current (`paymentStatus` / `fulfillmentStatus`) | Trigger / Actor | Next (`paymentStatus` / `fulfillmentStatus`) | Inventory / Side Effect |
|---|---|---|---|
| *(new)* | Customer checkout (`POST /api/orders/checkout`) | `pending` / `awaiting_payment` | Atomic `reserve` (`Reservation: active`) |
| `pending` / `awaiting_payment` | Gateway signature/webhook verified | `paid` / `order_received` | Atomic `consume` (`Reservation: consumed`), queue confirmation email (if enabled) |
| `pending` / `awaiting_payment` | Payment failed webhook / explicit fail | `failed` / `cancelled` | Atomic `release` (`Reservation: released`) |
| `pending` / `awaiting_payment` | Customer cancel OR sweeper expiry | `failed` (or `pending` on user cancel) / `cancelled` | Atomic `release` (`Reservation: released`) |
| `paid` / `order_received` | Admin (`PATCH /api/admin/orders/:id/status`) | `paid` / `in_kitchen` | Append `statusHistory`; optional status email |
| `paid` / `in_kitchen` | Admin (`PATCH /api/admin/orders/:id/status`) | `paid` / `sent_to_delivery` | Append `statusHistory`; optional status email |
| `paid` / `sent_to_delivery` | Admin (`PATCH /api/admin/orders/:id/status`) | `paid` / `delivered` | Append `statusHistory`; optional delivered email |
| `paid` / `order_received` | Admin cancel + refund initiation (pre-kitchen only) | `refunded` / `cancelled` | Requires gateway refund verification; manual stock adjustment policy (never auto-restock prepared food) |
| `failed` / `cancelled` (expired) | Late `order.paid` webhook arrives after reservation release | `paid` / `cancelled` + `reconciliationStatus: 'late_payment_refund_required'` | Flag for immediate admin refund / manual resolution; **never** auto-enter kitchen without re-verified stock |

### 7.2 Explicitly Forbidden Transitions (Server-Rejected with `409 INVALID_ORDER_TRANSITION` / `400`)
- **Unpaid Fulfillment:** Moving any `pending` or `failed` order to `order_received`, `in_kitchen`, `sent_to_delivery`, or `delivered` (enforced both in service logic AND existing `Order.js` schema validator `preventUnpaidConfirmedOrder`).
- **Admin Fake Payment:** Administrators can **never** call an admin endpoint to mark a `pending`/`failed` order as `paid` without cryptographic gateway verification (no manual "force paid" button).
- **Backward / Skipped Fulfillment Jumps:** `delivered` → any prior state; `sent_to_delivery` → `in_kitchen` or `order_received`; `in_kitchen` → `order_received`; `order_received` → `delivered` (skipping `in_kitchen` and `sent_to_delivery`); `cancelled` → any active fulfillment state.
- **Customer Cancelling Paid/In-Kitchen Orders:** Customers may only self-cancel their own `awaiting_payment` unpaid orders (paid cancellations require admin + gateway refund workflow).

---

## 8. Payment Gateway Comparison (Grounded in Official Docs)

| Criterion | Razorpay (India / INR) | Stripe (India / INR) |
|---|---|---|
| **Original OIBSIP Level 03 Alignment** | **Explicitly matches** typical OIBSIP Level 03 Pizza Delivery specification (Razorpay Test Mode) and existing `Payment.js` default (`gateway: 'razorpay'`). | Secondary supported enum in `Payment.js` (`'stripe'`). |
| **INR Minor-Unit Support** | Native integer **paise** (`POST /v1/orders`, min `100` paise = ₹1.00). Matches PIZZA RUSH 1-to-1. | Supports INR minor units on eligible accounts. |
| **Developer Onboarding (India)** | **Self-serve Test Mode** (`rzp_test_...`) immediately available for development & internship demos without invite gate. | **Invite-only in India** per official Stripe India documentation, requiring business application + live **RBI Video KYC** session. |
| **Hosted Checkout & PCI Scope** | Razorpay Standard Checkout hosted modal; zero card/CVV data touches our server. | Stripe Checkout hosted page; zero card/CVV data touches our server. |
| **Server Signature Verification** | Client callback: `HMAC-SHA256(razorpay_order_id + "\|" + razorpay_payment_id, KEY_SECRET)` + server order/amount check. | Server retrieves Checkout Session / PaymentIntent by ID via secret key. |
| **Webhook Verification** | `X-Razorpay-Signature` HMAC-SHA256 over exact **raw request body** using `RAZORPAY_WEBHOOK_SECRET`. | `Stripe-Signature` (`t=...,v1=...`) via `stripe.webhooks.constructEvent(rawBody, sig, whsec)` + `stripe listen` CLI. |
| **Idempotency & Refunds** | Unique `receipt` / `gatewayOrderId` + `gatewayPaymentId`; full/partial Refunds API (`POST /v1/payments/:id/refund`). | Native `Idempotency-Key` header + Refunds API. |
| **Integration Complexity** | Low–Moderate; lightweight REST / official Node SDK, seamless React checkout script load. | Moderate; blocked in India by invite-only onboarding unless pre-approved account exists. |

### Recommendation
- **Primary Recommended Provider:** **Razorpay (Test Mode First)** — native INR paise support, zero invite-only RBI Video KYC blocker for internship test-mode development, direct alignment with OIBSIP requirements and `Payment.js` default (`'razorpay'`).
- **Provider Abstraction:** Implement a clean `PaymentGatewayAdapter` interface (`server/services/payments/`) so `razorpayAdapter` is the active implementation while `stripeAdapter` can be added later without modifying `orderService`, `reservationService`, or frontend checkout state contracts.

---

## 9. Recommended Payment Architecture

1. **Zero Raw Card/PCI Exposure:** PIZZA RUSH never renders card number, expiry, CVV, UPI PIN, or net-banking password inputs. Only Razorpay's hosted checkout script collects payment instruments.
2. **Server-Created Gateway Orders:** `POST /api/orders/checkout` creates the Razorpay Order server-side (`amount: order.totalAmount`, `currency: 'INR'`, `receipt: order.orderNumber`, `notes: { orderId, customerId }`) and persists `Payment` (`verificationStatus: 'created'`). Frontend receives only the public `RAZORPAY_KEY_ID` (`rzp_test_...`), `gatewayOrderId`, `amount`, `currency`, and safe prefill name/email — **never** `RAZORPAY_KEY_SECRET`.
3. **Dual-Path Verification (Client Callback + Authoritative Webhook):**
   - **Synchronous Callback (`POST /api/payments/verify`):** Customer UI submits `{ orderId, gatewayOrderId, gatewayPaymentId, gatewaySignature }`. Server verifies customer ownership, verifies HMAC-SHA256 using `crypto.timingSafeEqual`, fetches/confirms exact `amount === order.totalAmount` and `currency === 'INR'` (and captured status), then atomically commits `Payment(verified)` + `Order(paid / order_received)` + `Reservation(consumed)` + `StockMovement(consume)`.
   - **Asynchronous Webhook (`POST /api/webhooks/payments/razorpay`):** Express mounts `express.raw({ type: 'application/json', limit: '64kb' })` BEFORE `express.json()` on this route ONLY. Server verifies `X-Razorpay-Signature` with `crypto.timingSafeEqual` against `RAZORPAY_WEBHOOK_SECRET`, deduplicates by `X-Razorpay-Event-Id` (or event payload ID), and handles `order.paid`, `payment.captured`, `payment.failed`, and `refund.processed`.
4. **Duplicate, Out-of-Order & Late Payment Handling:**
   - **Duplicate callback/webhook:** Already `verificationStatus === 'verified'` with same `gatewayPaymentId` → return `200 OK` (`idempotentReplay: true`), zero duplicate stock deduction or email.
   - **Different `gatewayPaymentId` for already-paid order:** Flag `reconciliationStatus: 'duplicate_payment_refund_required'` for admin refund review without double-fulfilling.
   - **Late Payment Success After Reservation Expiration (`Reservation.status === 'released'`):** Do **not** blindly push into the kitchen (stock may have been sold to another customer). Mark `Payment` as `verified`, set `reconciliationStatus: 'late_payment_refund_required'` (or attempt safe atomic re-reservation ONLY if explicitly approved — default safest policy is **flag for automatic/admin refund + alert** so inventory invariants are never violated).
5. **Fail-Closed Payment Feature Flag:** Add `PAYMENTS_ENABLED=false` (default) and `PAYMENT_MODE=test` so the backend refuses payment routes (`503 PAYMENTS_DISABLED`) when unconfigured and strictly rejects `rzp_live_...` keys while `PAYMENT_MODE=test`!

---

## 10. Proposed API Contracts (Design Only — Not Implemented in Step 22)

All endpoints follow existing PIZZA RUSH conventions (`{ success: true, message?, data }` / `{ success: false, code, message, errors? }`), `Cache-Control: no-store`, Zod `.strict()` validation, and live DB auth checks.

### 10.1 Customer Commerce Endpoints (`authenticate` + `requireRole('customer', 'admin')` + ownership check)

| Method & Path | Auth / CSRF / Rate Limit | Request Payload | Success Response | Error Codes & Tx / Idempotency |
|---|---|---|---|---|
| `POST /api/orders/checkout` | Auth + `X-CSRF-Protection: 1` + `checkoutWriteLimiter` (`15/15m`) | `{ items: [{ itemType, productId?, sizeId?, customSelections?, quantity }], deliveryAddress: { recipientName, phone, line1, line2?, city, state, postalCode, country? }, deliveryNotes?, expectedTotalAmount?, idempotencyKey }` | `201` `{ order, paymentInit: { gateway, keyId, gatewayOrderId, amount, currency }, reservation: { expiresAt } }` *(or `200` on idempotent replay)* | `400 VALIDATION_ERROR`, `404 PRODUCT_NOT_FOUND`, `409 OUT_OF_STOCK`, `409 PRICE_CHANGED`, `409 IDEMPOTENCY_CONFLICT`, `503 PAYMENTS_DISABLED`. **Write / Replica-Set Tx** |
| `POST /api/payments/verify` | Auth + `X-CSRF-Protection: 1` + `paymentVerifyLimiter` (`20/15m`) | `{ orderId, gatewayOrderId, gatewayPaymentId, gatewaySignature }` | `200` `{ verified: true, idempotentReplay, order, payment }` | `400 INVALID_PAYMENT_SIGNATURE`, `403 FORBIDDEN`, `404 ORDER_NOT_FOUND`, `409 AMOUNT_MISMATCH`, `409 RESERVATION_EXPIRED_LATE_PAYMENT`. **Write / Replica-Set Tx** |
| `POST /api/payments/fail` | Auth + `X-CSRF-Protection: 1` + `paymentVerifyLimiter` | `{ orderId, gatewayOrderId, reason? }` | `200` `{ order, reservationReleased: true }` | `403 FORBIDDEN`, `404 ORDER_NOT_FOUND`, `409 ALREADY_PAID`. **Write / Replica-Set Tx** |
| `GET /api/orders` | Auth + `orderReadLimiter` (`120/15m`) | Query: `?scope=active\|history\|all&page=1&limit=10` | `200` `{ items, pagination }` (strictly filtered by `customer: req.user.id`) | `400 VALIDATION_ERROR`, `401`. **Read-Only** |
| `GET /api/orders/:id` | Auth + `orderReadLimiter` | Params: `id` (24-hex ObjectId) | `200` `{ order, paymentSummary, reservationSummary }` (owner or admin only) | `403 FORBIDDEN`, `404 ORDER_NOT_FOUND`. **Read-Only** |
| `GET /api/orders/track/:orderNumber` | Auth + `orderReadLimiter` | Params: `orderNumber` (`PR-YYYYMMDD-XXXXXX`) | `200` `{ orderNumber, paymentStatus, fulfillmentStatus, statusHistory, itemsSummary, updatedAt }` (owner or admin only — prevents unauthenticated order enumeration!) | `403 FORBIDDEN`, `404 ORDER_NOT_FOUND`. **Read-Only** |
| `POST /api/orders/:id/cancel` | Auth + `X-CSRF-Protection: 1` + `checkoutWriteLimiter` | `{ reason? }` | `200` `{ order, reservationReleased: true }` (allowed ONLY when `fulfillmentStatus === 'awaiting_payment'` & unpaid) | `403 FORBIDDEN`, `409 INVALID_ORDER_TRANSITION`. **Write / Replica-Set Tx** |

### 10.2 Payment Gateway Webhook Endpoint (Server-to-Server)

| Method & Path | Auth / Security | Request Payload | Success Response | Error Codes & Tx |
|---|---|---|---|---|
| `POST /api/webhooks/payments/razorpay` | **NO JWT/CSRF** — verified strictly by `X-Razorpay-Signature` HMAC-SHA256 on raw body + `webhookLimiter` (`200/5m`) | Raw JSON Buffer from Razorpay (`order.paid`, `payment.captured`, `payment.failed`, `refund.processed`) | `200` `{ received: true, status: 'processed' \| 'duplicate_ignored' }` | `400 INVALID_WEBHOOK_SIGNATURE`, `503 PAYMENTS_DISABLED`. **Write / Replica-Set Tx + Event ID Dedup** |

### 10.3 Protected Admin Commerce Endpoints (`authenticate` + `requireRole('admin')` + CSRF on mutations)

| Method & Path | Auth / CSRF / Rate Limit | Query / Body | Response | Error Codes & Notes |
|---|---|---|---|---|
| `GET /api/admin/commerce/overview` | Admin + `adminReadLimiter` | None | `200` `{ activeOrdersCount, awaitingPaymentCount, paidOrdersCount, verifiedRevenuePaise, activeReservationsCount, reconciliationAlertsCount }` | Authoritative global DB aggregates (never fabricated). **Read-Only** |
| `GET /api/admin/orders` | Admin + `adminReadLimiter` | `?paymentStatus=&fulfillmentStatus=&search=&startDate=&endDate=&page=1&limit=15` | `200` `{ items, pagination }` | **Read-Only** |
| `GET /api/admin/orders/:id` | Admin + `adminReadLimiter` | Params: `id` | `200` `{ order, payments, reservation, stockMovements }` | **Read-Only** |
| `PATCH /api/admin/orders/:id/status` | Admin + CSRF + `adminWriteLimiter` | `{ fulfillmentStatus, note? }` | `200` `{ order }` | `409 INVALID_ORDER_TRANSITION`, `409 UNPAID_ORDER_FORBIDDEN`. **Write (strict matrix enforced)** |
| `GET /api/admin/payments` | Admin + `adminReadLimiter` | `?verificationStatus=&reconciliationStatus=&gateway=&page=1&limit=15` | `200` `{ items, pagination }` | Sanitized gateway IDs & amounts only (zero secrets/card data). **Read-Only** |
| `POST /api/admin/payments/:id/refund` | Admin + CSRF + `adminWriteLimiter` | `{ reason, idempotencyKey }` | `200` `{ payment, order }` | Calls gateway refund API (test mode) for paid/late-payment orders. **Write / Tx** |
| `GET /api/admin/reservations` | Admin + `adminReadLimiter` | `?status=active\|consumed\|released&expiredOnly=true\|false&page=1&limit=15` | `200` `{ items, pagination, summary: { activeCount, expiredActiveCount } }` | **Read-Only** |
| `POST /api/admin/reservations/sweep-expired` | Admin + CSRF + `adminWriteLimiter` | `{ batchSize? }` (max `50`) | `200` `{ sweptCount, skippedCount, releasedOrderIds }` | Explicit guarded manual sweep trigger (same core logic as sweeper worker). **Write / Tx** |

---

## 11. Database Compatibility & Migration Plan (Zero Execution in Step 22)

### 11.1 Audit of Existing 9 Collections & 40 Indexes
- **Unchanged Collections (`7`):** `users`, `authtokens`, `authsessions`, `pizzas`, `ingredients`, `stockmovements`, `reservations` — **zero** schema or index changes required! `Reservation` NO-TTL invariant (`{ status: 1, expiresAt: 1 }`, `{ order: 1 }`) and `StockMovement` (`reserve`, `release`, `consume`, unique `idempotencyKey`) are already Phase 05 ready!
- **Minimal Additive Schema Updates (`2` collections — backward compatible, zero documents currently exist in `orders` or `payments`):**
  1. **`Order.js` (`orders`):**
     - Add to `orderItemSchema`: `itemKindSnapshot` (enum `Pizza.ITEM_KINDS`, optional), `sizeId` (`regular`/`medium`/`large`/`null`), `sizeLabel` (optional string), `sizePriceDeltaSnapshot` (non-negative int, default `0`), `recipeMultiplierSnapshot` (number `>= 1`, default `1`).
     - Add to `orderSchema`: `checkoutIdempotencyKey` (string `8..128`, optional), `deliveryNotes` (string `<= 300`, default `''`), `paymentExpiresAt` (Date, default `null`), `cancelledAt` (Date, default `null`), `cancellationReason` (string `<= 300`, default `''`), `reconciliationStatus` (enum `['none', 'late_payment_refund_required', 'duplicate_payment_refund_required', 'resolved']`, default `'none'`).
     - **Additive Index #1:** `orders`: `{ customer: 1, checkoutIdempotencyKey: 1 }` (`unique: true`, `partialFilterExpression: { checkoutIdempotencyKey: { $type: 'string' } }`) — guarantees atomic per-customer checkout idempotency.
  2. **`Payment.js` (`payments`):**
     - Add to `paymentSchema`: `failureCode` (string, default `''`), `failureReason` (string `<= 300`, default `''`), `refundId` (string, default `null`), `refundAmount` (non-negative int, default `0`), `reconciliationStatus` (enum `['none', 'late_payment_refund_required', 'duplicate_payment_refund_required', 'resolved']`, default `'none'`), `processedWebhookEventIds` (`[String]`, bounded array for idempotent webhook replay deduplication).
     - **Additive Index #2:** `payments`: `{ gateway: 1, processedWebhookEventIds: 1 }` (`sparse: true`) or `{ verificationStatus: 1, createdAt: -1 }` for admin payment filtering & webhook deduplication.
- **Total Live Atlas Index Delta (Future Approved Migration Only):** `40` → `42` indexes (`+2` strictly additive indexes; `0` dropped/modified indexes; `9` collections remain `9`).
- **Migration & Rollback Strategy:**
  - Create a guarded script `server/scripts/provisionCommerceSchema.js` mirroring `provisionCatalogSchema.js` (`--dry-run` default, `--atlas-dry-run`, `--atlas-apply` requiring explicit developer approval gate, strict host/DB check, `autoCreate=false`, `autoIndex=false`, Reservation NO-TTL check).
  - Rollback: Additive indexes and optional fields are 100% backward-compatible with Phase 02–04 code and require no destructive rollback.

---

## 12. Customer Frontend Integration Plan

Preserves the **Cinematic Inferno** design system, 3D pizza builder, realistic photography, responsive navigation, accessibility, and reduced-motion support without redesigning working pages:

1. **New Client Module (`client/src/services/commerceClient.js`):** Wraps all customer checkout, payment verification, order listing, detail, tracking, and cancellation APIs through `authClient.authorizedFetch` with `X-CSRF-Protection: 1` on mutations.
2. **Checkout Page (`client/src/pages/CheckoutPage.jsx`):**
   - Require authenticated user (prompt clean sign-in redirect preserving `/checkout` return path if unauthenticated).
   - Add missing `state` (required) and optional `line2` delivery address fields aligned with `Order.deliveryAddress`.
   - Maintain a per-checkout `idempotencyKey` (reused safely on transient retry, rotated on cart edit).
   - Handle `409 PRICE_CHANGED` (display updated server breakdown + re-confirm CTA), `409 OUT_OF_STOCK` (highlight affected cart items), `503 PAYMENTS_DISABLED` (honest unavailable banner), and reservation countdown timer (`paymentExpiresAt`).
   - Load Razorpay Checkout script dynamically only on `/checkout` when `PAYMENTS_ENABLED=true`; on success call `POST /api/payments/verify`, clear cart ONLY after confirmed server verification, and route to `/orders/:id?confirmed=1`; on modal dismissal/failure call `POST /api/payments/fail` and show clear retry / return-to-cart state.
3. **Order Confirmation & Detail View (`client/src/pages/OrderDetailPage.jsx`, route `/orders/:id`):** Protected route displaying server-verified receipt, immutable item/size/topping snapshots, INR paise totals, payment status badge, fulfillment timeline, and unpaid cancellation button when `awaiting_payment`.
4. **Account Page (`client/src/pages/AccountPage.jsx`):**
   - Connect `Active Orders` and `Order History` tabs to real `GET /api/orders?scope=active` and `scope=history` with loading/empty/error/retry states (zero fake orders).
   - Minor UI polish from audit: update shared heading eyebrow from hardcoded `Customer Dashboard` to role-aware (`Administrator Account` when `isAdmin`, `Customer Account` otherwise) and fix stale `Explore Preview Menu` text to `Explore Live Menu`.
   - Keep `Saved Addresses` honestly scoped (implement only if approved under Decision D-05 in Section 19).
5. **Live Order Tracking (`client/src/pages/TrackOrderPage.jsx`):** Connect to authenticated `GET /api/orders/track/:orderNumber` showing real server `fulfillmentStatus` and `statusHistory` timestamps; prompt sign-in if unauthenticated; remove `previewCatalog` dependency cleanly.

---

## 13. Admin Frontend Integration Plan

Extends `client/src/pages/AdminDashboardPage.jsx` and `client/src/components/admin/` while keeping Phase 04 Pizza Management, Ingredient Inventory, and Stock Movements completely intact:

1. **New Client Module (`client/src/services/adminCommerceClient.js`):** Connects all 8 admin commerce endpoints via `authClient.authorizedFetch` + `X-CSRF-Protection: 1`.
2. **Overview Tab (`AdminOverviewPanel`):** Replace the 3 Phase 05 pending placeholders (`Active Orders`, `Verified Revenue`, `Active Reservations`) with authoritative global aggregates from `GET /api/admin/commerce/overview`, plus a Reconciliation Alerts badge if any late/duplicate payment requires review.
3. **Order Management Tab (`AdminOrdersPanel`):** Filterable/searchable paginated order queue (`paymentStatus`, `fulfillmentStatus`, date range, order number), detailed order drawer showing immutable items/delivery snapshot/status history, and strictly valid next-stage fulfillment action buttons (`Start Kitchen Prep` → `Dispatch for Delivery` → `Mark Delivered`). **Never** exposes any button to mark an unpaid order as paid.
4. **Payments Tab (`AdminPaymentsPanel`):** Read-only sanitized payment verification ledger (`gateway`, `gatewayOrderId`, `gatewayPaymentId`, `amount`, `verificationStatus`, `reconciliationStatus`, `verifiedAt`) + guarded Refund action for eligible paid/late-payment rows.
5. **Reservations Tab (`AdminReservationsPanel`):** Live reservation monitor (`active`, `consumed`, `released`, expired-active alert count) + guarded manual `"Sweep Expired Reservations"` button with confirmation.
6. **Phase 04 Defect Fix Included:** Align `AdminStockMovementsPanel` `MOVEMENT_TYPES` dropdown values from stale names to canonical `['restock', 'reserve', 'release', 'consume', 'adjustment']` so admins can filter live `reserve`, `release`, and `consume` ledger rows cleanly!

---

## 14. Email Notification Plan (`EMAIL_ENABLED=false` Preserved by Default)

Reuses `server/services/emailService.js`, `server/utils/emailDispatcher.js`, and the verified Gmail SMTP transport (`smtp.gmail.com:465`, strict TLS):

| Notification | Trigger | Recipient | Duplicate Prevention | Failure Behavior |
|---|---|---|---|---|
| **Order & Payment Confirmation** | `Order` transitions to `paid` / `order_received` (once only) | Order owner email | Track `notificationsSent.orderConfirmedAt` (or idempotent state check) inside transition | Bounded async dispatch; log sanitized failure; **never** roll back confirmed payment/order |
| **Fulfillment Status Update** (`in_kitchen`, `sent_to_delivery`, `delivered`) | Valid admin fulfillment transition | Order owner email | One dispatch per newly appended `statusHistory` transition | Non-blocking async dispatch; sanitized error log |
| **Order Cancellation / Refund** | Confirmed cancellation or refund | Order owner email | Single dispatch on transition to `cancelled` / `refunded` | Non-blocking async dispatch |
| **Low-Stock Admin Alert** | `Ingredient` transitions into `low_stock` or `out_of_stock` during `consume` or `adjust` | Configured admin alert mailbox (strictly separate from customer recipients) | Reuse existing `Ingredient.lastLowStockAlertAt` with configurable cooldown (e.g., `6` hours) so rapid orders never spam inbox | Non-blocking async dispatch; never blocks checkout |

All templates use strict HTML escaping (preventing HTML injection from customer names/addresses) and remain **disabled (`EMAIL_ENABLED=false`)** until explicitly approved in a dedicated live verification step.

---

## 15. Security & Privacy Plan

- **Strict Ownership & Live RBAC:** Every customer order/payment/tracking route compares `String(order.customer) === String(req.user.id)` (or `req.user.role === 'admin'`) using live DB user state from `authenticate`.
- **CSRF & Origin Controls:** All browser mutations (`POST`/`PATCH`/`DELETE`) enforce exact-origin `Origin` allowlist + `X-CSRF-Protection: 1`; access JWTs remain strictly memory-only with `HttpOnly` rotating refresh cookies (zero `localStorage`/`sessionStorage`).
- **Webhook Authenticity & Replay Prevention:** Webhook endpoint verifies raw-body HMAC-SHA256 via `crypto.timingSafeEqual`, rejects missing/invalid signatures with `400`, deduplicates replayed event IDs, and fails closed if `RAZORPAY_WEBHOOK_SECRET` is unset.
- **Test-Mode Guardrail:** Reject live gateway key prefixes (`rzp_live_`, `sk_live_`) whenever `PAYMENT_MODE=test` (default for internship development).
- **Secret & PII Hygiene:** Gateway secrets stored only in Git-ignored `.env.atlas` / `.env` (placeholders only in `.env.example` & `.env.atlas.example`); `redactSensitiveText` extended to redact `rzp_test_`/`rzp_live_`/`whsec_`/signatures; delivery phone & address never logged to stdout or exposed to unauthorized users.
- **Rate Limiting & Payload Bounds:** Dedicated rate limiters for checkout creation, payment verification, webhooks, order reads, and admin actions; Zod `.strict()` rejects prototype pollution, NoSQL `$` operators, and tampered price/status fields.

---

## 16. Comprehensive QA Matrix

All automated write tests will execute exclusively on **isolated temporary local MongoDB replica sets** (`startIsolatedReplicaSet`) with synthetic accounts and a test-only gateway stub — **never** against live Atlas or `pizza_rush_local_dev`.

| QA Category | Test Scenarios Covered |
|---|---|
| **Unit & Validator Tests** | Cart ingredient aggregation (shared ingredients across multiple pizzas + `Math.ceil` rounding), server pricing accuracy, Zod `.strict()` rejection of client-supplied prices/totals/statuses, order state transition matrix (all valid & forbidden edges), HMAC-SHA256 signature verification (`timingSafeEqual`). |
| **Checkout & Reservation Integration** | Catalog + custom + untracked non-pizza checkout, `409 PRICE_CHANGED`, `409 OUT_OF_STOCK` (zero partial reservations), **concurrent checkout race test** (2+ parallel buyers competing for last units → exactly 1 succeeds, 1 gets `409`, `0 <= reservedStock <= availableStock` preserved), transaction rollback on injected failure, duplicate `idempotencyKey` replay vs payload mismatch (`409 IDEMPOTENCY_CONFLICT`). |
| **Reservation Expiration & Sweeper** | Expired `active` reservation swept atomically → `released`, `reservedStock` decremented, `StockMovement('release')` logged, unpaid `Order` cancelled; re-running sweeper is idempotent (`0` double releases); confirmed `consumed` reservation never swept; `Reservation` NO-TTL invariant asserted. |
| **Payment & Webhook Security** | Valid signature verification → `Payment(verified)` + `Order(paid/order_received)` + `Reservation(consumed)` + `StockMovement(consume)`; tampered signature rejected (`400`); amount/currency mismatch rejected (`409`); duplicate callback & duplicate webhook ignored idempotently; invalid webhook signature rejected (`400`); out-of-order `payment.failed` after `paid` ignored; **late `order.paid` after expiration** flagged `late_payment_refund_required` without corrupting inventory. |
| **Ownership & Admin RBAC** | Customer A cannot read/verify/track/cancel Customer B's order (`403`); customer cannot access `/api/admin/orders|payments|reservations` (`403`); admin cannot force unpaid order to `in_kitchen` (`409`); invalid fulfillment jumps rejected (`409`). |
| **Frontend & Multi-Viewport Browser QA** | Vitest tests for `CheckoutPage`, `OrderDetailPage`, `AccountPage`, `TrackOrderPage`, `AdminOrdersPanel`, `AdminPaymentsPanel`, `AdminReservationsPanel`; isolated headless Chrome sweep at `360px`–`1920px` (`0` overflow, `0` console errors, `0` web-storage tokens). |
| **Regression Preservation** | All `66/66` Phase 02–04 backend tests, `26/26` frontend tests, `oxlint` (`0` warnings/errors), and `vite build` remain 100% passing. |

---

## 17. Numbered Phase 05 Implementation Roadmap (Steps 22–29)

| Step | Title & Objective | Dependencies | Primary Files Affected | DB Impact | Key Acceptance Criteria & Approval Gates |
|---|---|---|---|---|---|
| **Step 22** *(Current)* | **Architecture, Reservation & Payment Planning** | Phase 04 complete | `docs/PHASE_05_Orders_Reservations_Payments_Implementation_Plan.md` | None (read-only) | Complete 20-section plan reviewed; developer approves business decisions (Section 19) before Step 23. |
| **Step 23** | **Commerce Schema Additions & Atomic Reservation Engine** | Step 22 approved | `Order.js`, `Payment.js`, `reservationService.js`, `orderService.js`, `orderValidators.js`, `provisionCommerceSchema.js`, `tests/commerceReservation.integration.test.js` | `+2` additive indexes defined (tested in isolation ONLY; **not applied to Atlas yet**) | Shared-ingredient aggregation, concurrent race protection, rollback, expiration sweep, and state matrix pass in isolated replica set. |
| **Step 24** | **Payment Gateway Abstraction, Razorpay Test-Mode Adapter & Webhooks** | Step 23 | `config/payment.js`, `services/payments/*`, `paymentService.js`, `webhookRoutes.js`, `app.js`, `.env.example`, `.env.atlas.example`, `tests/paymentWebhook.integration.test.js` | None on Atlas | `PAYMENTS_ENABLED=false` fail-closed default, HMAC-SHA256 callback + raw-body webhook verification, replay/late-payment handling, `rzp_live_` rejected in test mode. |
| **Step 25** | **Customer & Admin Commerce REST APIs + Guarded Sweeper** | Steps 23–24 | `orderController.js`, `paymentController.js`, `adminCommerceController.js`, `orderRoutes.js`, `paymentRoutes.js`, `adminCommerceRoutes.js`, `workers/reservationSweeper.js`, `rateLimiter.js`, `tests/commerceApi.integration.test.js` | None on Atlas | All 15 proposed endpoints pass isolated integration tests (ownership, RBAC, CSRF, rate limits, idempotency); sweeper remains opt-in/disabled by default. |
| **Step 26** | **Customer Frontend Checkout, Orders & Live Tracking Integration** | Step 25 | `commerceClient.js`, `CheckoutPage.jsx`, `OrderDetailPage.jsx`, `AccountPage.jsx`, `TrackOrderPage.jsx`, `App.jsx`, Vitest suites | None | Real checkout + Razorpay hosted modal flow (test mode), `PRICE_CHANGED`/`OUT_OF_STOCK` UX, active/history orders, authenticated tracking, role-aware Account heading, `0` lint warnings. |
| **Step 27** | **Admin Frontend Orders, Payments & Reservations Dashboard** | Step 25 | `adminCommerceClient.js`, `AdminDashboardPage.jsx`, `AdminCommercePanels.jsx`, `AdminCatalogPanels.jsx` (fix `MOVEMENT_TYPES` dropdown), Vitest suites | None | Live global Overview metrics, valid fulfillment transitions only (zero force-paid), sanitized Payments & Reservations views, manual sweep button, `0` lint warnings. |
| **Step 28** | **Commerce & Low-Stock Email Templates (Opt-In, Disabled by Default)** | Steps 25–27 | `templates/orderConfirmed.template.js`, `orderStatus.template.js`, `lowStockAlert.template.js`, `emailService.js`, `tests/commerceEmail.test.js` | None | Escaped HTML/text templates, cooldown & duplicate-send prevention verified in isolation; `EMAIL_ENABLED=false` preserved. |
| **Step 29** | **Controlled Atlas Index Provisioning, Razorpay Test-Mode E2E & Phase 05 Sign-Off** | Steps 23–28 + **Explicit Developer Approval Gates** | `provisionCommerceSchema.js --atlas-apply`, isolated & controlled Razorpay Test-Mode E2E, `docs/PHASE_05_Final_QA_SignOff_Report.md` | **Gate 1:** Apply `+2` additive indexes (`40` → `42`) on Atlas; **Gate 2:** Controlled Razorpay test-mode verification with scoped test order cleanup | All backend/frontend/browser QA passes, `0` leaked test records on Atlas, final Phase 05 GO report. |

---

## 18. Risk & Failure-Recovery Strategy

| Failure Scenario | Built-In Mitigation & Recovery |
|---|---|
| **Gateway Order Creation Fails After Reservation Commit** | Immediately run compensating release transaction (`Reservation: active -> released`, `Order: cancelled`, `StockMovement('release')`) and return `502 PAYMENT_GATEWAY_UNAVAILABLE`; if compensating release also fails, the guarded expiration sweeper automatically releases stock once `expiresAt` passes. |
| **Browser Closes Before Calling `POST /api/payments/verify`** | Razorpay asynchronous `order.paid` webhook verifies raw signature and completes order confirmation + reservation consumption idempotently. |
| **Late Payment Arrives After Reservation Expired** | Webhook detects `Reservation.status === 'released'`, records `Payment(verified)`, sets `reconciliationStatus: 'late_payment_refund_required'`, surfaces alert in Admin Payments/Overview, and avoids overselling inventory. |
| **Concurrent Checkout Storm on Last Stock Unit** | Conditional MongoDB update (`availableStock - reservedStock >= qty`) inside replica-set transaction guarantees write-conflict serialization so overselling is mathematically impossible. |
| **Duplicate Webhook / Retry Storm** | Unique `gatewayPaymentId` partial index + `processedWebhookEventIds` check + deterministic `StockMovement.idempotencyKey` guarantee exactly-once stock consumption and order confirmation. |

---

## 19. Developer Business Decisions & Approval Gates Required Before Step 23

Before beginning **Step 23**, please confirm your preferences on these open business/operational decisions (recommended defaults listed first):

| ID | Decision Topic | Recommended Default | Alternatives |
|---|---|---|---|
| **D-01** | **Primary Payment Provider** | **Razorpay (Test Mode First)** behind provider adapter (`stripe` kept interface-compatible) | Stripe (requires invite-only India account / non-India account) |
| **D-02** | **Tax & Delivery Fee Policy** | **`taxAmount = 0`, `deliveryFeeAmount = 0`** (transparent subtotal = total, zero invented fees) | Explicit GST % (e.g., 5%) and/or flat delivery fee paise rule specified by you |
| **D-03** | **Minimum Order Amount** | **₹1.00 (`100` paise)** (matches Razorpay minimum subunit requirement; no artificial minimum) | Custom minimum order amount in INR |
| **D-04** | **Reservation Hold Timeout (`expiresAt`)** | **`15` minutes** for unpaid `awaiting_payment` orders before sweeper releases stock | `10` minutes or `20` minutes |
| **D-05** | **Saved Addresses Scope (`AccountPage`)** | **Keep Saved Addresses out of Phase 05 core** (snapshot `deliveryAddress` per order only; keep honest pending notice) to avoid extra `User` PII storage | Add dedicated saved address book CRUD on `User` |
| **D-06** | **Late Payment After Expiration Policy** | **Safest Default:** Flag `late_payment_refund_required` for admin refund (never auto-enter kitchen without re-verified stock) | Attempt automatic re-reservation if stock still happens to be available, else flag for refund |
| **D-07** | **Low-Stock Alert Cooldown & Admin Email** | **`6`-hour cooldown** using `Ingredient.lastLowStockAlertAt`, disabled while `EMAIL_ENABLED=false` | Different cooldown window |

### Explicit Future Approval Gates
- **Gate P5-1 (Now):** Approve Step 22 plan + Decisions `D-01`–`D-07` to begin **Step 23** (isolated backend implementation only; zero Atlas writes).
- **Gate P5-2 (Before Step 24/29 Razorpay Live Test Keys):** Private developer creation of Razorpay Test-Mode API keys (`rzp_test_...`) stored locally in Git-ignored `.env.atlas`.
- **Gate P5-3 (Before Step 29 Atlas Migration):** Explicit approval to apply the `+2` additive indexes (`40` → `42`) on `PizzaRushCluster / pizza_rush`.
- **Gate P5-4 (Before Step 29 Controlled Live Test Mode / Email QA):** Explicit approval for controlled test-mode payment verification and/or opt-in email dispatch.

---

## 20. Step 22 Planning Readiness Decision

### **STEP 22 PLANNING READINESS: GO (Awaiting Developer Plan Review & Decision Approval)**

- Existing Phase 02–04 commerce schemas (`Order`, `Payment`, `Reservation`, `StockMovement`), availability utilities, auth/RBAC/CSRF controls, and frontend architecture have been thoroughly audited.
- Zero application source files, packages, live Atlas records, indexes, credentials, or Git state were modified during Step 22.
- Ready to proceed to **Step 23** upon your explicit approval of this plan and Decisions `D-01`–`D-07`.
