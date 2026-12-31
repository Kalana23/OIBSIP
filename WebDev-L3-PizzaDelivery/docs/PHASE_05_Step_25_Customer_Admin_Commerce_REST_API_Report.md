# PIZZA RUSH — PHASE 05, STEP 25 COMPLETION REPORT
## Customer & Admin Order, Payment, Reservation & Fulfillment REST APIs

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*) — Oasis Infobyte OIBSIP Level 03
- **Repository:** `Kalana23/OIBSIP` (`WebDev-L3-PizzaDelivery/`)
- **Phase / Step:** Phase 05 — Step 25 ONLY (Isolated Backend HTTP APIs + Step 24 Safety Hardening)
- **Endpoint Reconciliation:** **7** customer commerce endpoints + **8** admin commerce endpoints = **15** new REST routes (**16** total commerce endpoints including existing `POST /api/webhooks/payments/razorpay`)
- **Final Readiness Decision:** **GO** (for Step 26 Customer Frontend Checkout/Orders/Tracking Integration upon explicit developer approval)
- **Production Payment Readiness:** **NOT DECLARED** (isolated mocked provider verification only; zero real external Razorpay calls, zero live Atlas writes, zero real emails)

---

## 1. Executive Summary

Phase 05 Step 25 audited and hardened the Step 24 payment/webhook engine across five concrete safety findings (multi-attempt gateway-order failure safety, per-capture secondary refund tracking with overflow preservation and partial external refund protection, atomic pre-call refund concurrency claims, webhook persistence-race self-healing, and outbound transport redirect/size hardening) before exposing all **15** planned customer and admin commerce REST endpoints alongside the preserved raw-body Razorpay webhook route.

All **94/94** backend automated tests across **18 suites** (including **11/11** new Step 25 HTTP integration test blocks), **26/26** frontend tests, `oxlint` (**0** warnings/errors), Vite production build (**PASS**), and **10/10** isolated full-stack E2E tests passed. The dedicated live MongoDB Atlas database (`PizzaRushCluster / pizza_rush`) remains completely untouched (**9** collections, **40** indexes, **0** orders/payments/reservations, `appliedWrites=false`, `reservationHasTtl=false`), and all commerce write guards remain fail-closed against live Atlas until Step 29 approval.

---

## 2. Approved Scope & Guardrail Compliance

| Guardrail | Verified State | Result |
| --- | --- | --- |
| Implement 15 planned customer/admin routes + preserve Step 24 webhook | 7 customer + 8 admin = 15 new routes; 16 total including Razorpay webhook | **PASS** |
| Step 26 frontend untouched | 0 modified files in `client/` | **PASS** |
| Runtime flags fail-closed | `PAYMENTS_ENABLED=false`, `COMMERCE_WRITES_ENABLED=false`, `PAYMENT_MODE=test`, `PAYMENT_PROVIDER=razorpay`, `EMAIL_ENABLED=false`, `RESERVATION_SWEEPER_ENABLED=false`, `RESERVATION_MANUAL_SWEEP_ENABLED=false` | **PASS** |
| Zero external payment/refund transactions & zero Razorpay accounts/keys | In-memory mock Razorpay transport only; no keys created or requested | **PASS** |
| Live Atlas untouched (9 collections, 40 indexes, +2 pending unapplied) | Verified via strict read-only audit (`appliedWrites=false`, `conflicts=[]`) | **PASS** |
| Zero real emails, zero private `.env*` modifications, zero Git commits/pushes | Verified (`TRACKED_PRIV_ENV=NONE`, `OTHER_OIBSIP=NONE`, `SECRET_SCAN=CLEAN`) | **PASS** |

---

## 3. Baseline Verification

- **Prior Step 24 Baseline Confirmed:** `83/83` backend tests across 17 suites (`12/12` Step 24 payment/webhook suite), `26/26` frontend tests, `10/10` isolated E2E, `oxlint` 0 warnings/errors, Vite build PASS, `9` collections / `40` indexes on `pizza_rush`.
- **Running Local Development Servers Preserved:** `HEALTH=OK`, `READY=READY`, `DB=pizza_rush`, `MODE=dedicated-atlas-cloud`, `FRONTEND_HTTP=200`.

---

## 4. Step 24 Safety Audit Findings (Pre-Exposure Audit)

Before exposing any Step 25 HTTP controllers, the actual Step 24 codebase was audited against all six safety criteria (Section 3 A–F):

1. **Finding A — Single-Attempt Failure vs. Multi-Attempt Gateway Order (`webhookService.js`, `razorpayGatewayAdapter.js`):**
   - `webhookService.js` previously inspected only `getPayment(gatewayPaymentId)` on `payment.failed` without checking whether another payment attempt on the same `gatewayOrderId` was `captured`, `authorized`, or in-flight (`created`), and `checkAuthoritativePaymentStatus` did not distinguish `created` from `unpaid`.
2. **Finding B — Duplicate Secondary Captures (`Payment.js`, `paymentService.js`):**
   - Captures beyond the 10-entry cap in `secondaryCapturedPaymentIds` were silently ignored instead of preserving durable overflow evidence.
   - Refunding a single secondary capture previously resolved `reconciliationStatus = 'resolved'` even when other unresolved secondary captures remained.
   - Partial external refund webhooks needed explicit non-destructive guarding so they are never mistaken for full refunds.
   - Automated primary refunds needed an explicit block when unresolved secondary captures exist.
3. **Finding C — Refund Concurrency (`paymentService.js`):**
   - `createControlledRefund` previously checked `refundId` with a non-atomic read before calling `adapter.createRefund`, leaving a concurrent race window for duplicate outbound refunds and post-provider persistence failures.
4. **Finding D — Webhook Persistence Race (`webhookService.js`):**
   - Returning `200 IGNORED_UNKNOWN_ORDER` when a genuine `payment.captured` / `order.paid` webhook arrives before Phase 3 persists the real `gatewayOrderId` over `pending_attempt:*` could silently drop a paid order.
5. **Finding E — Outbound Payment Transport (`razorpayGatewayAdapter.js`):**
   - `fetch` did not explicitly specify `redirect: 'error'` and did not enforce a bounded maximum response size before parsing JSON.
6. **Finding F — Unified Reservation Expiration Boundary (`reservationService.js`):**
   - Confirmed already unified: `now < expiresAt` (`$gt: now`) = eligible; `now >= expiresAt` (`$lte: now`) = expired.

---

## 5. Required Safety Fixes & Targeted Regression Tests

All five gaps (A–E) were fixed backward-compatibly with **zero new database indexes**:

1. **Gateway-Order-Level Failure Safety:** `razorpayGatewayAdapter.checkAuthoritativePaymentStatus` now distinguishes `created` (in-flight) from `unpaid`, and `webhookService.js` (`payment.failed`) verifies gateway-order-level status across ALL attempts before releasing inventory (`IGNORED_ACTIVE_PAYMENT_IN_FLIGHT` / `OUT_OF_ORDER_IGNORED`). Verified in `commerceApi.integration.test.js` (`C1`).
2. **Durable Secondary Capture Tracking, Per-Capture Resolution & Partial External Refund Protection:** Added non-indexed `refundStatus`/`refundId`/`refundAmount`/`refundedAt` fields inside `Payment.secondaryCaptureSchema` and `secondaryCaptureOverflowCount` on `Payment.js`. Captures past 10 increment `secondaryCaptureOverflowCount` and append exact audit notes to `Order.statusHistory`; refunding one secondary capture resolves only that entry and keeps `duplicate_payment_refund_required` until ALL entries are `processed` and `secondaryCaptureOverflowCount === 0`; automated primary refunds are blocked (`409 DUPLICATE_CAPTURE_RECONCILIATION_REQUIRED`) while unresolved secondary captures exist; partial external refunds never mark `refunded`/`resolved` and instead return `PARTIAL_REFUND_MANUAL_RECONCILIATION_REQUIRED` while preserving durable audit state. Verified in `E1` and `H1`.
3. **Atomic Pre-Call Refund Claim:** Added non-indexed `refundIdempotencyKey` on `Payment.js` and an atomic `findOneAndUpdate` claim (`refundStatus: 'pending'`, `refundId: "pending_refund:<paymentId>"`) BEFORE outbound `adapter.createRefund`. Concurrent requests trigger at most one outbound refund; timeouts and post-provider DB persistence failures preserve the pending claim (`REFUND_PERSISTENCE_RECONCILIATION_REQUIRED` / `409 REFUND_IN_PROGRESS`). Verified in `E1` and `H1`.
4. **Webhook Persistence-Race Self-Healing:** `webhookService.resolveLocalPaymentWithRaceGuard` checks for local `pending_attempt:*` rows when `gatewayOrderId` is not yet found, queries the provider order, matches by `receipt` (`orderNumber`) + exact `amount` + `currency`, and atomically self-heals `gatewayOrderId` (or returns `503 WEBHOOK_RETRY_PENDING_ORDER_PERSISTENCE` on transient provider outage, while still returning sanitized `200 IGNORED_UNKNOWN_ORDER` for genuinely unknown foreign orders). Verified in `C2`.
5. **Outbound Transport Hardening:** Added `redirect: 'error'`, a 256 KB response size cap (`502 PROVIDER_RESPONSE_TOO_LARGE`), and `redactSensitiveText` sanitization on provider error descriptions in `razorpayGatewayAdapter.js`. Verified in `G1`.

---

## 6. Created & Modified Files

### Created Files (12)
1. `server/middleware/commerceGuards.js` — Fail-closed commerce write, payment, manual sweep, and live-Atlas lock guards.
2. `server/validators/commerceValidators.js` — Strict Zod `.strict()` validators for all customer & admin commerce routes.
3. `server/utils/commerceSerializers.js` — Sanitized customer & admin serializers (orders, tracking, payments, reservations, stock movements).
4. `server/services/customerOrderQueryService.js` — Owner-scoped customer order listing, detail, and authenticated tracking queries.
5. `server/services/adminCommerceService.js` — Authoritative global overview aggregates and admin order/payment/reservation queries.
6. `server/controllers/orderController.js` — Customer checkout, list, detail, track, and safe cancel handlers.
7. `server/controllers/paymentController.js` — Customer payment verify and hardened failure/dismissal handlers.
8. `server/controllers/adminCommerceController.js` — All 8 admin commerce handlers.
9. `server/routes/orderRoutes.js` — Customer `/api/orders` router (mounting `/track/:orderNumber` before `/:id`).
10. `server/routes/paymentRoutes.js` — Customer `/api/payments` router.
11. `server/routes/adminCommerceRoutes.js` — Admin `/api/admin` commerce router.
12. `server/tests/commerceApi.integration.test.js` — Dedicated Step 25 HTTP integration + Step 24 safety audit test suite.
13. `docs/PHASE_05_Step_25_Customer_Admin_Commerce_REST_API_Report.md` — This report and API reference.

### Modified Files (10)
1. `server/models/Payment.js` — Added non-indexed secondary capture refund fields, `secondaryCaptureOverflowCount`, and `refundIdempotencyKey` (zero new indexes).
2. `server/services/payments/razorpayGatewayAdapter.js` — Added `redirect: 'error'`, 256 KB response cap, error redaction, and `created` in-flight status recognition.
3. `server/services/paymentService.js` — Hardened secondary capture overflow/per-capture resolution/partial external refund handling, atomic pre-call refund claim, `handleClientPaymentFailure`, and `cancelUnpaidOrderSafely`.
4. `server/services/webhookService.js` — Added `resolveLocalPaymentWithRaceGuard` and gateway-order-level `payment.failed` safety check.
5. `server/config/commerce.js` — Added fail-closed `commerceWritesEnabled` and `manualSweepEnabled` flags (default `false`).
6. `server/middleware/rateLimiter.js` — Added `checkoutWriteLimiter`, `paymentVerifyLimiter`, and `orderReadLimiter`.
7. `server/app.js` — Added `Idempotency-Key` to CORS `allowedHeaders`, passed `OrderModel` to `webhookService`, mounted `/api/orders`, `/api/payments`, and `/api/admin` commerce routers while preserving `/api/webhooks` before `express.json`.
8. `server/package.json` — Added `test:step25-commerce-api` and included it in `npm test`.
9. `server/.env.example` — Documented `COMMERCE_WRITES_ENABLED=false` and `RESERVATION_MANUAL_SWEEP_ENABLED=false`.
10. `server/.env.atlas.example` — Documented `COMMERCE_WRITES_ENABLED=false` and `RESERVATION_MANUAL_SWEEP_ENABLED=false`.

---

## 7. Complete API Contract Reference (15 New Endpoints + 1 Webhook = 16 Total)

### Customer Commerce Endpoints (7) — `authenticate` + `authorizeRoles('customer', 'admin')` + Owner Enforcement

| # | Method & Path | Headers & Guards | Request Schema | Success Response | Error Codes |
|---|---|---|---|---|---|
| 1 | `POST /api/orders/checkout` | `Authorization: Bearer <jwt>`, `Origin`, `X-CSRF-Protection: 1`, optional `Idempotency-Key`, `checkoutWriteLimiter` (`15/15m`), `requirePaymentsEnabled`, `requireCommerceWritesEnabled` | `{ items: [{ itemType: 'catalog'\|'custom', ... }], deliveryAddress, deliveryNotes?, expectedTotalAmount?, idempotencyKey? }` | `201` (new) / `200` (replay): `{ success: true, idempotentReplay, order, paymentInit: { gateway, provider, keyId, gatewayOrderId, amount, currency }, reservation: { expiresAt, status } }` | `400 VALIDATION_ERROR`, `400 IDEMPOTENCY_KEY_MISMATCH`, `404 PRODUCT_NOT_FOUND`, `409 OUT_OF_STOCK`, `409 PRICE_CHANGED`, `409 IDEMPOTENCY_CONFLICT`, `409 PAYMENT_ATTEMPT_RECONCILIATION_REQUIRED`, `503 PAYMENTS_DISABLED`, `503 COMMERCE_WRITES_DISABLED`, `503 LIVE_ATLAS_COMMERCE_LOCKED`, `504 PROVIDER_TIMEOUT` |
| 2 | `POST /api/payments/verify` | Auth + `Origin` + `X-CSRF-Protection: 1` + `paymentVerifyLimiter` (`20/15m`) + payment/write guards | `{ orderId, gatewayOrderId, gatewayPaymentId, gatewaySignature }` (`.strict()`) | `200`: `{ success: true, verified: true, idempotentReplay, order, payment }` | `400 VALIDATION_ERROR`, `400 INVALID_PAYMENT_SIGNATURE`, `400 GATEWAY_ORDER_MISMATCH`, `403 FORBIDDEN`, `404 ORDER_NOT_FOUND`, `409 AMOUNT_MISMATCH`, `409 CURRENCY_MISMATCH`, `409 PAYMENT_NOT_CAPTURED`, `409 RESERVATION_EXPIRED_LATE_PAYMENT` (with durable reconciliation preserved), `503 PAYMENTS_DISABLED` |
| 3 | `POST /api/payments/fail` | Auth + `Origin` + `X-CSRF-Protection: 1` + `paymentVerifyLimiter` (`20/15m`) + payment/write guards | `{ orderId, gatewayOrderId, reason? }` (`.strict()`) | `200`: `{ success: true, outcome: 'customer_dismissed'\|'pending_payment'\|'authorized_uncaptured'\|'definitive_failure'\|'verified_capture'\|'unknown_provider_outcome', reservationReleased, reconciliationRequired, idempotentReplay, order, payment }` | `400 VALIDATION_ERROR`, `400 GATEWAY_ORDER_MISMATCH`, `403 FORBIDDEN`, `404 ORDER_NOT_FOUND`, `503 PAYMENTS_DISABLED` |
| 4 | `GET /api/orders` | Auth + `orderReadLimiter` (`120/15m`) | Query: `?scope=active\|history\|all&page=1&limit=10` (limit max `50`) | `200`: `{ success: true, items: [...], pagination: { page, limit, total, totalPages } }` | `400 VALIDATION_ERROR`, `401 TOKEN_MISSING` |
| 5 | `GET /api/orders/track/:orderNumber` | Auth + `orderReadLimiter` (`120/15m`); mounted BEFORE `/:id` | Params: `orderNumber` (`PR-YYYYMMDD-XXXXXX`) | `200`: `{ success: true, orderNumber, paymentStatus, fulfillmentStatus, reconciliationStatus, statusHistory, itemsSummary, updatedAt }` (owner or admin only) | `400 VALIDATION_ERROR`, `403 FORBIDDEN`, `404 ORDER_NOT_FOUND` |
| 6 | `GET /api/orders/:id` | Auth + `orderReadLimiter` (`120/15m`) | Params: `id` (24-hex ObjectId) | `200`: `{ success: true, order, paymentSummary, reservationSummary }` (owner or admin only) | `400 VALIDATION_ERROR`, `403 FORBIDDEN`, `404 ORDER_NOT_FOUND` |
| 7 | `POST /api/orders/:id/cancel` | Auth + `Origin` + `X-CSRF-Protection: 1` + `checkoutWriteLimiter` + `requireCommerceWritesEnabled` | Params: `id`; Body: `{ reason? }` (`.strict()`) | `200`: `{ success: true, idempotentReplay, reservationReleased, order }` | `400 VALIDATION_ERROR`, `403 FORBIDDEN`, `404 ORDER_NOT_FOUND`, `409 ORDER_ALREADY_PAID`, `409 INVALID_ORDER_TRANSITION`, `409 PAYMENT_STATE_UNCERTAIN`, `503 COMMERCE_WRITES_DISABLED` |

### Admin Commerce Endpoints (8) — `authenticate` + `authorizeRoles('admin')` (Live DB Role Verification)

| # | Method & Path | Headers & Guards | Request Schema | Success Response | Error Codes |
|---|---|---|---|---|---|
| 8 | `GET /api/admin/commerce/overview` | Admin Auth + `adminReadLimiter` (`180/15m`) | Empty query | `200`: `{ success: true, overview: { activeOrdersCount, awaitingPaymentCount, paidOrdersCount, verifiedRevenuePaise, grossCapturedSalesPaise, processedRefundsPaise, unresolvedLatePaymentPaise, unresolvedDuplicateCapturePaise, activeReservationsCount, expiredActiveReservationsCount, reconciliationAlertsCount, currency } }` | `401`, `403 FORBIDDEN` |
| 9 | `GET /api/admin/orders` | Admin Auth + `adminReadLimiter` | Query: `?paymentStatus=&fulfillmentStatus=&search=&startDate=&endDate=&page=1&limit=15` | `200`: `{ success: true, items: [...], pagination }` | `400 VALIDATION_ERROR`, `403 FORBIDDEN` |
| 10 | `GET /api/admin/orders/:id` | Admin Auth + `adminReadLimiter` | Params: `id` | `200`: `{ success: true, order, payments, reservation, stockMovements }` | `400`, `403`, `404 ORDER_NOT_FOUND` |
| 11 | `PATCH /api/admin/orders/:id/status` | Admin Auth + `Origin` + `X-CSRF-Protection: 1` + `adminWriteLimiter` (`60/15m`) + `requireCommerceWritesEnabled` | `{ fulfillmentStatus: 'in_kitchen'\|'sent_to_delivery'\|'delivered', note? }` (`.strict()`) | `200`: `{ success: true, order }` | `400 VALIDATION_ERROR`, `403`, `404 ORDER_NOT_FOUND`, `409 UNPAID_ORDER_FORBIDDEN`, `409 INVALID_ORDER_TRANSITION`, `409 ORDER_STATE_CONFLICT`, `503 COMMERCE_WRITES_DISABLED` |
| 12 | `GET /api/admin/payments` | Admin Auth + `adminReadLimiter` | Query: `?verificationStatus=&reconciliationStatus=&gateway=&page=1&limit=15` | `200`: `{ success: true, items: [...], pagination }` | `400`, `403` |
| 13 | `POST /api/admin/payments/:id/refund` | Admin Auth + `Origin` + `X-CSRF-Protection: 1` + `adminWriteLimiter` + `requirePaymentsEnabled` + `requireCommerceWritesEnabled` | Body: `{ reason, idempotencyKey? }` (or `Idempotency-Key` header) | `200`: `{ success: true, status: 'REFUND_PENDING'\|'REFUNDED'\|'REFUND_ALREADY_PENDING'\|'ALREADY_REFUNDED'\|'REFUND_FAILED', idempotentReplay, payment, order }` | `400 VALIDATION_ERROR`, `400 PARTIAL_REFUND_NOT_SUPPORTED`, `403`, `404 PAYMENT_NOT_FOUND`, `409 DUPLICATE_CAPTURE_RECONCILIATION_REQUIRED`, `409 REFUND_IN_PROGRESS`, `409 ALREADY_REFUNDED`, `409 PAYMENT_NOT_REFUNDABLE`, `500 REFUND_PERSISTENCE_RECONCILIATION_REQUIRED`, `503 PAYMENTS_DISABLED` |
| 14 | `GET /api/admin/reservations` | Admin Auth + `adminReadLimiter` | Query: `?status=active\|consumed\|released&expiredOnly=true\|false&page=1&limit=15` | `200`: `{ success: true, items: [...], pagination, summary: { activeCount, expiredActiveCount } }` | `400`, `403` |
| 15 | `POST /api/admin/reservations/sweep-expired` | Admin Auth + `Origin` + `X-CSRF-Protection: 1` + `adminWriteLimiter` + `requireManualSweepEnabled` | `{ batchSize? }` (`1..50`, default `25`) | `200`: `{ success: true, sweptCount, sweptTrackedCount, sweptUntrackedCount, deferredForReconciliationCount, skippedCount, failedCount, releasedOrderIds, deferredOrderIds, checkedAt }` | `400 VALIDATION_ERROR`, `403`, `503 RESERVATION_SWEEP_DISABLED`, `503 LIVE_ATLAS_COMMERCE_LOCKED` |

### Existing Server-to-Server Webhook Endpoint (1 — Preserved Unchanged in Route Contract)

| # | Method & Path | Security | Request | Response | Error Codes |
|---|---|---|---|---|---|
| 16 | `POST /api/webhooks/payments/razorpay` | Exact raw-body `X-Razorpay-Signature` HMAC-SHA256 + `paymentWebhookLimiter` (`200/5m`); mounted BEFORE `cors`, `express.json`, `rejectNoSqlInjection` | Raw `application/json` Buffer (`payment.captured`, `order.paid`, `payment.failed`, `refund.processed`) | `200`: `{ success: true, acknowledged: true, status }` | `400 INVALID_WEBHOOK_SIGNATURE`, `400 INVALID_WEBHOOK_PAYLOAD`, `413 PAYLOAD_TOO_LARGE`, `503 PAYMENTS_DISABLED`, `503 WEBHOOK_RETRY_PENDING_ORDER_PERSISTENCE` |

---

## 8. Checkout & Idempotency Workflow

- `POST /api/orders/checkout` validates payment & commerce activation guards **first** so disabled/misconfigured requests return `503` with zero writes and zero outbound calls.
- Pricing, recipe requirements, INR paise totals (`taxAmount=0`, `deliveryFeeAmount=0`, minimum `100` paise), and 15-minute `paymentExpiresAt` are computed strictly on the server inside a MongoDB replica-set transaction.
- Same user + same `idempotencyKey` (body or `Idempotency-Key` header) + same SHA-256 checkout fingerprint returns HTTP `200` with `idempotentReplay: true`, preserving the original immutable order total even if catalog prices change afterward.
- Concurrent duplicate HTTP checkouts serialize on the unique `{ customer, checkoutIdempotencyKey }` index and `pending_attempt:` sentinel, producing exactly **1** order, **1** reservation, and **1** gateway order.
- Ambiguous provider timeouts return a stable recoverable payload (`recoverable: true`, `reconciliationRequired: true`, `order`, `reservation`) without blindly creating another gateway order.

---

## 9. Payment Verification Workflow

- `POST /api/payments/verify` accepts strictly `{ orderId, gatewayOrderId, gatewayPaymentId, gatewaySignature }` and rejects mass-assignment fields (`verified`, `paid`, `paymentStatus`, `fulfillmentStatus`, `trustedSource`) with HTTP `400`.
- Enforces customer ownership, verifies HMAC-SHA256 against the **stored** `Payment.gatewayOrderId`, retrieves authoritative payment state from the provider, checks exact INR amount/currency and `captured` status, and finalizes `Payment`, `Order`, `Reservation`, `Ingredient`, and `StockMovement` in one single MongoDB transaction.
- Late captures arriving at/after `expiresAt` or after cancellation return HTTP `409 RESERVATION_EXPIRED_LATE_PAYMENT` while durably persisting `reconciliationStatus: 'late_payment_refund_required'` and keeping `fulfillmentStatus: 'cancelled'`.

---

## 10. Hardened Failure, Dismissal & Cancellation Workflow

- `POST /api/payments/fail` never treats browser modal dismissal as definitive failure. It queries gateway-order-level authoritative state and differentiates `customer_dismissed`, `pending_payment`, `authorized_uncaptured`, `definitive_failure`, `verified_capture`, and `unknown_provider_outcome`. `reservationReleased` is `true` ONLY when inventory was safely released.
- `POST /api/orders/:id/cancel` verifies customer ownership, `awaiting_payment`/unpaid state, and authoritative absence of captured, authorized, or in-flight payments before releasing reserved stock atomically. Repeated cancellations are idempotent (`reservationReleased: false`), paid orders return `409 ORDER_ALREADY_PAID`, and uncertain states return `409 PAYMENT_STATE_UNCERTAIN`.

---

## 11. Customer Order History, Details & Tracking APIs

- `GET /api/orders` scopes strictly to `{ customer: req.user.id }` with `scope=active` (`awaiting_payment`, `order_received`, `in_kitchen`, `sent_to_delivery`), `scope=history` (`delivered`, `cancelled`), or `scope=all`, sorted `{ createdAt: -1, _id: -1 }`.
- `GET /api/orders/:id` enforces owner-or-admin access and returns sanitized order snapshots, `paymentSummary`, and `reservationSummary`.
- `GET /api/orders/track/:orderNumber` is mounted **before** `GET /api/orders/:id`, validates `PR-YYYYMMDD-XXXXXX`, requires authentication + owner-or-admin authorization (preventing public enumeration), and returns tracking-only fields.

---

## 12. Admin Overview & Order Management APIs

- `GET /api/admin/commerce/overview` computes authoritative DB aggregates:
  - `verifiedRevenuePaise` / `grossCapturedSalesPaise`: sum of `Order.totalAmount` for confirmed `paymentStatus='paid'` non-cancelled orders (excludes unpaid, refunded, and late cancelled orders; duplicate secondary captures NEVER inflate revenue).
  - `processedRefundsPaise`: sum of primary `Payment.refundAmount` where `verificationStatus='refunded'` and `refundStatus='processed'`.
  - `unresolvedLatePaymentPaise` and `unresolvedDuplicateCapturePaise`: tracked explicitly alongside `reconciliationAlertsCount`.
- `GET /api/admin/orders` supports allowlisted `paymentStatus`/`fulfillmentStatus`, literal-escaped `search` (`orderNumber`, `deliveryAddress.recipientName`), validated ISO date range, and bounded pagination.
- `GET /api/admin/orders/:id` returns sanitized `order`, `payments`, `reservation`, and `stockMovements` with zero secrets or unrelated customer data.

---

## 13. Admin Fulfillment State Machine

- `PATCH /api/admin/orders/:id/status` enforces the strict linear chain:
  `paid / order_received -> paid / in_kitchen -> paid / sent_to_delivery -> paid / delivered`.
- Rejects unpaid orders (`409`), skipped transitions (`409`), backward transitions (`409`), cancelled/late-captured orders (`409`), and client-supplied `paymentStatus`/`statusHistory`/`changedAt` (`400`).
- Uses conditional atomic `findOneAndUpdate` on `{ _id, paymentStatus: 'paid', fulfillmentStatus: currentStatus }` so concurrent identical updates succeed once and fail with `409` without duplicate history entries or re-consuming inventory.

---

## 14. Admin Payment & Controlled Refund APIs

- `GET /api/admin/payments` returns sanitized operational records (`verificationStatus`, `refundStatus`, `reconciliationStatus`, sanitized gateway references, and admin-only secondary capture audit state) with zero signatures, secrets, or raw webhook bodies.
- `POST /api/admin/payments/:id/refund` enforces admin auth, Origin/CSRF, enabled test-only payment config, commerce write guard, required `idempotencyKey`, single full refund amount derived from server-persisted payment, durable atomic pre-call refund claim, block on unresolved secondary captures (`409 DUPLICATE_CAPTURE_RECONCILIATION_REQUIRED`), zero auto-restocking of consumed ingredients, and preservation of `delivered` fulfillment history.

---

## 15. Admin Reservation Management & Manual Sweep

- `GET /api/admin/reservations` supports `status` and `expiredOnly=true|false` filters and returns `{ items, pagination, summary: { activeCount, expiredActiveCount } }`.
- `POST /api/admin/reservations/sweep-expired` enforces `batchSize <= 50`, `requireManualSweepEnabled`, and `buildSweeperPaymentStateChecker()` so authorized/uncertain attempts are deferred while expired unpaid tracked and untracked orders are released atomically once. Scheduled background sweeping remains disabled (`RESERVATION_SWEEPER_ENABLED=false`).

---

## 16. Webhook Preservation

- `POST /api/webhooks/payments/razorpay` remains mounted **before** `cors`, `express.json`, and `rejectNoSqlInjection` with exact raw-body `express.raw` parsing, `paymentWebhookLimiter`, HMAC-SHA256 verification before `JSON.parse`, and `OrderModel` wired for persistence-race self-healing.

---

## 17. Authentication, RBAC, CSRF & Rate Limiting

- All 15 new endpoints enforce `setNoStoreHeaders` + live DB `authenticate` (verifying `active`, `isEmailVerified`, `credentialVersion`, and non-revoked/non-expired `AuthSession`).
- Customer routes allow `customer` and `admin` (with strict per-order ownership on checkout/verify/fail/cancel).
- All 8 admin routes enforce live DB `authorizeRoles('admin')`; demoting an admin immediately returns `403`.
- All mutation routes enforce exact `Origin` + `X-CSRF-Protection: 1`; dedicated limiters (`checkoutWriteLimiter`, `paymentVerifyLimiter`, `orderReadLimiter`, `adminReadLimiter`, `adminWriteLimiter`, `paymentWebhookLimiter`) enforce `429 RATE_LIMITED`.

---

## 18. Commerce Activation Guards

- `server/middleware/commerceGuards.js` enforces fail-closed `COMMERCE_WRITES_ENABLED=false`, `PAYMENTS_ENABLED=false`, `RESERVATION_MANUAL_SWEEP_ENABLED=false`, and a target-aware live-Atlas lock (`LIVE_ATLAS_COMMERCE_LOCKED`) that blocks commerce writes against `mongodb.net` / `pizza_rush` until explicit Step 29 index provisioning approval.
- Read-only commerce routes continue to operate cleanly and return real database values (zeroes on empty collections).

---

## 19. Isolated Step 25 API Integration Test Matrix (Mocked Provider Only)

> **Mocked vs. Live Distinction:** All Step 25 HTTP API tests executed against an isolated Express server, a disposable `127.0.0.1` MongoDB replica set, synthetic JWT sessions, and a deterministic in-memory Razorpay mock transport. **No real external Razorpay API calls, live/sandbox transactions, or real webhooks were executed.**

| Block | Verified Scenarios | Status |
|---|---|---|
| `A1` | Unauthenticated `401`, unverified `403`, missing Origin/CSRF `403`, customer blocked (`403`) on all 8 admin routes, live DB RBAC admin demotion | **PASS** |
| `B1` | Catalog/custom/mixed checkout (`201`), cross-customer ownership isolation (`403`), idempotent replay (`200`) surviving catalog price drift, `409 IDEMPOTENCY_CONFLICT`, `409 PRICE_CHANGED` (0 writes), `400` bad address, `409 OUT_OF_STOCK`, concurrent HTTP checkout (1 order / 1 gateway order) | **PASS** |
| `B2` | `PAYMENTS_ENABLED=false` (`503`, 0 writes/calls), `RESERVATION_SWEEP_DISABLED` (`503`), read-only overview allowed, ambiguous gateway timeout recoverable response + retry protection | **PASS** |
| `C1` | Browser dismissal (`customer_dismissed`), multi-attempt `payment.failed` ignored while attempt #2 in-flight, mass-assignment rejection (`400`), concurrent verify + webhook exactly-once consumption, paid fail/cancel safety, safe cancel + idempotent repeat, `authorized_uncaptured` deferral, late capture `409 RESERVATION_EXPIRED_LATE_PAYMENT` | **PASS** |
| `C2` | Audit D: webhook persistence race self-heals `pending_attempt:*` via receipt lookup without losing genuine payment | **PASS** |
| `D1` | Customer `scope=active\|history\|all`, honest empty list, order detail, authenticated `/track/:orderNumber`, invalid format/pagination `400` | **PASS** |
| `E1` | Admin overview revenue accuracy (zero duplicate-capture inflation), Audit B multi-secondary-capture partial/individual resolution & primary refund block, order filters/detail, strict fulfillment chain + concurrent status race (`200`/`409`), Audit C concurrent refund claim protection (`1` provider call), delivered history preserved | **PASS** |
| `F1` | Admin reservations list, `expiredOnly=true`, `batchSize > 50` (`400`), concurrent manual sweep (tracked + untracked released once) | **PASS** |
| `G1` | NoSQL `$where` rejection (`400`), Audit E oversized provider response (`502 PROVIDER_RESPONSE_TOO_LARGE`), `redirect: 'error'` assertion, existing `/api/health`/`/api/pizzas`/`/api/auth/me` preserved, `429 RATE_LIMITED` | **PASS** |
| `H1` | Live Atlas mutation lock (`503 LIVE_ATLAS_COMMERCE_LOCKED`), 11th secondary capture overflow durability (`secondaryCaptureOverflowCount=1`), post-provider refund DB persistence failure preserves durable pending claim (`500` -> retry `409 REFUND_IN_PROGRESS`, 0 duplicate provider refund) | **PASS** |

**Step 25 Suite Total:** **11 / 11 PASS** (1 parent suite + 10 subtest blocks, `0` fail, `0` skipped).

---

## 20. Full Regression & Build Results

| Verification Check | Command / Script | Result |
|---|---|---|
| Full Backend Automated Regression | `npm test` (**18 suites**) | **94 / 94 PASS** (`0` fail, `0` skipped, `52.1s`) |
| Step 25 Dedicated Suite | `npm run test:step25-commerce-api` | **11 / 11 PASS** |
| Step 24 Payment & Webhook Suite | Included in `npm test` | **12 / 12 PASS** |
| Step 23 Commerce Suite | Included in `npm test` | **5 / 5 PASS** |
| Isolated Full-Stack E2E | `runStep20IsolatedE2E.js` | **10 / 10 PASS** (`LEFTOVER_TEMP_DIRS=0`) |
| Frontend Lint | `cd client; npm run lint` (`oxlint`) | **PASS** (`0` warnings, `0` errors across 56 files) |
| Frontend Automated Tests | `cd client; npm test` (`vitest run`) | **26 / 26 PASS** across 5 files |
| Frontend Production Build | `cd client; npm run build` (`vite build`) | **PASS** (`2.03s`) |

---

## 21. Live Dedicated Atlas Read-Only Preservation Results

Verified via read-only `step21PostGateBVerify.js` and `npm run db:provision:commerce:atlas:dry-run` on `PizzaRushCluster / pizza_rush`:

- **`appliedWrites`:** `false`
- **Collections:** `9` | **Total Indexes:** `40` | **`reservationHasTtl`:** `false`
- **Pending Additive Commerce Indexes (Unapplied, Reserved for Step 29):** Exactly **2** (`orders.customer_1_checkoutIdempotencyKey_1`, `payments.verificationStatus_1_reconciliationStatus_1_createdAt_-1`), `conflicts: []`
- **Document Counts Preserved:** `ingredients: 25`, `pizzas: 9` (`8` active / `1` inactive), `stockmovements: 24`, `users: 2` (`1` admin + `1` customer), `authsessions: 2`, `authtokens: 0`, `orders: 0`, `payments: 0`, `reservations: 0`

---

## 22. Security & Privacy Audit

- `SECRET_SCAN=CLEAN` across all 11 new Step 25 server modules.
- `TRACKED_PRIV_ENV=NONE` (private `.env`, `.env.atlas`, `.env.atlas.jwt` remain Git-ignored and untouched).
- `OTHER_OIBSIP=NONE` (strictly confined to `WebDev-L3-PizzaDelivery/`).
- `TEMP_RS_DIRS=0` (zero leftover disposable replica-set directories).
- All serialized customer/admin responses asserted clean of JWT secrets, Razorpay checkout/webhook secrets, password hashes, `checkoutFingerprint`, and `processedWebhookEventIds`.

---

## 23. Known Limitations & Deferred Work

1. **Real External Razorpay Verification:** Not yet executed; requires developer eligibility review (India KYC rules) and explicit Step 29 approval before enabling test keys.
2. **Manual Reconciliation Endpoint Proposal (Deferred for Separate Approval):** If an admin UI later needs a dedicated one-click reconciliation trigger for `payment_state_uncertain` or individual secondary captures beyond the 15 planned endpoints, we propose a separate protected endpoint (`POST /api/admin/payments/:id/reconcile`) for explicit future approval rather than silently expanding Step 25 routes.
3. **Partial / Multi-Refund & Secondary-Capture Refund Automation:** Intentionally constrained to a single full primary refund in Steps 24–25; unresolved secondary captures fail closed (`409 DUPLICATE_CAPTURE_RECONCILIATION_REQUIRED`).
4. **Live Atlas `+2` Index Migration & Background Sweeper:** Strictly deferred to Step 29 explicit approval (`40 -> 42` indexes; `RESERVATION_SWEEPER_ENABLED=false`).

---

## 24. Step 26 Frontend Integration Handoff

- **Client Headers Required for Mutations:** `Authorization: Bearer <memory-jwt>`, `X-CSRF-Protection: 1`, `Content-Type: application/json`, and `Idempotency-Key` (CORS `allowedHeaders` now explicitly permits `Idempotency-Key`).
- **Checkout Flow:** Generate a stable UUID/key per checkout intent (rotate only when cart/address changes), handle `201`/`200` idempotent replay, `409 PRICE_CHANGED` (display updated server totals), `409 OUT_OF_STOCK`, and `503 PAYMENTS_DISABLED` / `COMMERCE_WRITES_DISABLED` (show honest unavailable banner).
- **Payment Verification & Dismissal:** Clear client cart ONLY after `POST /api/payments/verify` returns `200 { verified: true }`; on hosted modal close call `POST /api/payments/fail` and read `outcome` + `reservationReleased` (do not assume modal dismissal cancelled the order).
- **Order History & Tracking:** Connect `AccountPage` to `GET /api/orders?scope=active|history`, `OrderDetailPage` to `GET /api/orders/:id` + `POST /api/orders/:id/cancel`, and `TrackOrderPage` to authenticated `GET /api/orders/track/:orderNumber`.

---

## 25. Suggested Manual GitHub Desktop Commit Message

> **Note:** Zero Git commands (`add`, `commit`, `push`, `reset`, `clean`) were executed by the agent. For manual commit via GitHub Desktop after reviewing the diff:

```text
feat(server): implement Phase 05 Step 25 customer & admin commerce REST APIs and Step 24 safety fixes

- Harden Step 24 payment/webhook engine (multi-attempt failure check, per-capture secondary refund tracking + overflow count, atomic pre-call refund claim, webhook persistence-race self-healing, fetch redirect/size caps)
- Add fail-closed commerce activation guards (COMMERCE_WRITES_ENABLED=false, RESERVATION_MANUAL_SWEEP_ENABLED=false, live Atlas write lock)
- Implement strict Zod validators, sanitized serializers, and 15 customer & admin commerce REST endpoints (7 customer + 8 admin) preserving raw-body Razorpay webhook
- Add dedicated Step 25 HTTP integration test suite (11/11 PASS; 94/94 total backend tests PASS) and completion report
```

---

## 26. Final Readiness Decision

### **STEP 25 READINESS DECISION: GO**

All 15 new customer & admin commerce endpoints, all Step 24 safety hardening fixes, all 94/94 backend tests across 18 suites, all 26/26 frontend tests, lint, production build, 10/10 isolated E2E checks, and live Atlas read-only preservation checks passed with **0** failures and **0** warnings.

**STOP — Awaiting Explicit Developer Approval** before beginning **Phase 05 — Step 26: Customer Checkout, Order History, Order Details & Live Order Tracking Frontend Integration**.
