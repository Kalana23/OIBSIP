# PIZZA RUSH — PHASE 05, STEP 28 COMPLETION REPORT
## Opt-In Commerce Transactional Emails & Low-Stock Admin Alerts

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*) — Oasis Infobyte OIBSIP Level 03
- **Repository:** `Kalana23/OIBSIP` (`WebDev-L3-PizzaDelivery/`)
- **Phase / Step:** Phase 05 — Step 28 ONLY (Opt-In Commerce Transactional Emails & Low-Stock Admin Alerts)
- **Implementation & Isolated QA Status:** **100% PASS** (Zero code defects, zero new static warnings, `102/102` backend tests, `39/39` frontend tests, `8/8` synthetic email templates across 4 viewports, `30/30` existing isolated E2E checks)
- **Final Step 28 Sign-Off Decision:** **GO** (All Step 28 code, security, template, isolated QA, live Atlas read-only preservation, and restored development server checks verified PASS)
- **External Email / Payment / Production Readiness:** **NOT DECLARED** — Template generation and fake SMTP transport verified in isolation ONLY; actual external SMTP delivery, actual Razorpay Test Mode, live Atlas `+2` index migration, and production payment readiness remain **NOT TESTED / NOT APPLIED / NOT DECLARED**.

---

## 1. Executive Summary

Phase 05 Step 28 extends the existing PIZZA RUSH email infrastructure (`server/config/email.js`, `server/services/emailService.js`, `server/utils/emailDispatcher.js`) with **opt-in, fail-closed** transactional emails for all **8** approved commerce and inventory lifecycle events:
1. Verified order & payment confirmation (`paid` / `order_received`)
2. Order status updated to `in_kitchen`
3. Order status updated to `sent_to_delivery`
4. Order status updated to `delivered`
5. Confirmed order cancellation (customer cancellation, unpaid expiration sweep, or confirmed payment failure)
6. Confirmed processed full primary refund (`refundStatus === 'processed'`, `verificationStatus === 'refunded'`)
7. Low-stock administrator alert (`low_stock`)
8. Urgent out-of-stock administrator alert (`out_of_stock`)

All notifications dispatch **strictly post-commit** (never inside MongoDB transaction callbacks, never awaiting remote SMTP inside request handlers), reuse the existing bounded asynchronous dispatcher, preserve existing authentication emails untouched, require **zero** new collections or indexes, and remain **disabled by default** (`EMAIL_ENABLED=false`, `COMMERCE_EMAILS_ENABLED=false`, `LOW_STOCK_ALERTS_ENABLED=false`).

All isolated automated tests passed (`102/102` backend across 19 suites including `8/8` new Step 28 tests, `39/39` frontend across 7 files, `0` frontend lint warnings/errors, `+0` new server static warnings, Vite production build PASS, `10/10` Step 20 E2E, `10/10` Step 26 E2E, `10/10` Step 27 E2E, and `32/32` synthetic email preview viewport checks with `0px` overflow).

Following developer allowlisting of the current public IP in MongoDB Atlas Network Access for the dedicated `PIZZA RUSH` project, the final read-only Atlas connectivity check (`npm run atlas:check`), read-only database preservation audit (`step21PostGateBVerify.js` & `npm run db:provision:commerce:atlas:dry-run`), and `npm run dev:atlas` backend restoration all passed cleanly (`TLSv1.3` across all 3 shards, `9` collections, `40` indexes, `appliedWrites=false`, `reservationHasTtl=false`, exact `2` pending additive commerce indexes unapplied, `FRONTEND_HTTP=200`, `HEALTH=OK`, `READY=READY`, `DB=pizza_rush`, `MODE=dedicated-atlas-cloud`). Final Step 28 decision is **GO** for proceeding to Step 29 upon separate explicit developer approval.

---

## 2. Approved Scope

| Guardrail | Verified State | Result |
|---|---|---|
| Phase 05 Step 28 Opt-In Commerce Emails & Low-Stock Alerts ONLY | Backend email/config/template/notification wiring + dedicated Step 28 tests only; **0** Step 29 work | **PASS** |
| Zero new public email APIs or marketing/promotional features | Zero new HTTP routes added | **PASS** |
| Zero new collections, zero new indexes, zero schema mutations | `Order.js`, `Payment.js`, `Ingredient.js`, `Reservation.js`, `StockMovement.js` unchanged | **PASS** |
| Runtime flags remain fail-closed (`false`) | `EMAIL_ENABLED=false`, `COMMERCE_EMAILS_ENABLED=false`, `LOW_STOCK_ALERTS_ENABLED=false`, `PAYMENTS_ENABLED=false`, `COMMERCE_WRITES_ENABLED=false`, `RESERVATION_SWEEPER_ENABLED=false`, `RESERVATION_MANUAL_SWEEP_ENABLED=false` | **PASS** |
| Zero real SMTP connections, zero real emails, zero Razorpay external calls | Injected fake transport & in-memory Razorpay mock used strictly in isolated tests | **PASS** |
| Zero private `.env*` edits, zero Git mutations | Only public `.env.example` / `.env.atlas.example` updated with placeholders; `TRACKED_PRIV_ENV=NONE`, `OTHER_OIBSIP=NONE` | **PASS** |

---

## 3. Previous Implementation References

Audited directly against live codebase and reports prior to edits:
- `docs/PHASE_05_Orders_Reservations_Payments_Implementation_Plan.md` (Section 14 & Decisions `D-01`–`D-07`)
- `docs/PHASE_05_Step_23_Commerce_Schema_Reservation_Engine_Report.md`
- `docs/PHASE_05_Step_24_Payment_Gateway_Webhook_Integration_Report.md`
- `docs/PHASE_05_Step_25_Customer_Admin_Commerce_REST_API_Report.md`
- `docs/PHASE_05_Step_26_Customer_Frontend_Commerce_Integration_Report.md`
- `docs/PHASE_05_Step_27_Admin_Frontend_Commerce_Dashboard_Integration_Report.md`
- Live source modules: `config/email.js`, `config/commerce.js`, `services/emailService.js`, `utils/emailDispatcher.js`, `templates/verifyEmail.template.js`, `models/Ingredient.js`, `services/orderService.js`, `services/paymentService.js`, `services/webhookService.js`, `services/reservationService.js`, `services/inventoryService.js`, and `app.js`.

---

## 4. Baseline Verification & Refund Idempotency Safety Review

- **Step 27 Code Quality Baseline Verified:**
  - Frontend `oxlint`: `0 warnings, 0 errors` (72 files); production build: `585.16 kB` (`157.71 kB` gzipped), untouched.
  - Legacy server `oxlint` baseline: `21 warnings, 0 errors` on 106 files -> **`21 warnings, 0 errors` on 114 files post-Step-28 (`+0` new warnings across all Step 28 files; `0` warnings on all 11 new/modified Step 28 modules)**. Historical warning categories preserved without unrelated cleanup: `no-unused-vars` in older test imports/catch blocks, `no-useless-length-check`, `no-useless-fallback-in-spread`, and intentional ANSI-strip `no-control-regex` in `liveAuthEmailQa.js`.
- **Section 03 Refund Idempotency Safety Audit (Dialog Dismissal, Remounting & Uncertain Responses):**
  - Inspected `server/services/paymentService.js` (`createControlledRefund`) and `client/src/components/admin/AdminCommercePanels.jsx` (`ControlledRefundDialog`).
  - **Finding — SAFE (Zero Blocking Safety Defect):** Before calling Razorpay, `createControlledRefund` performs an atomic MongoDB pre-call claim (`findOneAndUpdate({ _id, verificationStatus: 'verified', refundStatus: { $in: ['none', 'failed'] } }, { $set: { refundStatus: 'pending', refundId: 'pending_refund:<id>', refundIdempotencyKey } })`). On an ambiguous timeout/network error, the durable `pending` claim and `reconciliationStatus: 'payment_state_uncertain'` remain persisted. Even if an admin dismisses and remounts `ControlledRefundDialog` (generating a new client `idempotencyKey`) and retries, the server rejects with `409 REFUND_IN_PROGRESS` and never issues a second outbound provider refund. Re-submitting with the same `idempotencyKey` returns idempotent `200 REFUND_ALREADY_PENDING`.

---

## 5. Files Created (8)

1. `server/templates/commerceEmailLayout.js` — Shared Cinematic Inferno email HTML shell, control-character header sanitizer, HTML escaping reuse, integer-paise INR formatter, UTC timestamp formatter, and trusted-origin URL validator.
2. `server/templates/orderConfirmed.template.js` — Verified order & payment confirmation HTML + plain-text template.
3. `server/templates/orderStatus.template.js` — Committed fulfillment milestone templates (`in_kitchen`, `sent_to_delivery`, `delivered`).
4. `server/templates/orderCancelled.template.js` — Truthful cancellation template with safe reason mapping (never leaks internal notes or falsely claims a refund).
5. `server/templates/orderRefunded.template.js` — Processed full primary refund template (rejects pending/unprocessed refunds).
6. `server/templates/lowStockAlert.template.js` — Low-stock & urgent out-of-stock administrator inventory alert template (strictly PII-free).
7. `server/services/commerceNotificationService.js` — Post-commit notification coordinator with fail-closed opt-in checks, server-side owner email resolution, atomic 6-hour low-stock cooldown claim, and explicit observability events.
8. `server/tests/commerceEmail.test.js` — Dedicated Step 28 automated test suite (`8` comprehensive test suites covering Categories A–G + Section 18 end-to-end HTTP integration).
9. `docs/PHASE_05_Step_28_Commerce_Email_Notifications_Low_Stock_Alerts_Report.md` — This completion report.

---

## 6. Files Modified (11)

1. `server/config/email.js` — Added opt-in `COMMERCE_EMAILS_ENABLED`, `LOW_STOCK_ALERTS_ENABLED`, `ADMIN_ALERT_EMAIL`, `LOW_STOCK_ALERT_COOLDOWN_HOURS` (default `6`), fail-closed `commerceEmailsReady` / `lowStockAlertsReady` flags, and `normalizeRecipientAddress`.
2. `server/services/emailService.js` — Added 5 commerce email methods (`sendOrderConfirmedEmail`, `sendOrderStatusEmail`, `sendOrderCancelledEmail`, `sendOrderRefundedEmail`, `sendLowStockAlertEmail`), strict opt-in gate enforcement, recipient injection guard, and ambiguous transport error classification while preserving all 4 existing auth/test methods identically.
3. `server/utils/emailDispatcher.js` — Added optional `onEvent` observability hook and explicit `EMAIL_DISPATCH_TIMEOUT` -> `delivery_uncertain` classification while preserving existing concurrency (`5`), queue cap (`50`), timeout (`15000ms`), `dispatch`, `drain`, and `getStats` contracts.
4. `server/services/paymentService.js` — Wired strictly post-commit dispatch for order confirmation + consumed low-stock alerts (`finalizeCapturedPaymentAtomic`), confirmed payment failure cancellation (`recordDefinitivePaymentFailureAtomic`), customer unpaid cancellation (`cancelUnpaidOrderSafely`), and processed full primary refund (`applyProcessedRefundAtomic`).
5. `server/services/orderService.js` — Wired strictly post-commit dispatch for committed admin fulfillment transitions (`in_kitchen`, `sent_to_delivery`, `delivered`).
6. `server/services/reservationService.js` — Wired strictly post-commit cancellation dispatch for swept expired unpaid orders (`sweepExpiredUnpaidOrders`).
7. `server/services/inventoryService.js` — Wired strictly post-commit low-stock alert evaluation for committed `adjustment` (`direction === 'decrease'`) operations only.
8. `server/app.js` — Instantiated `commerceNotificationService` sharing the existing `emailService` and `emailDispatcher`, and injected it into `reservationService`, `orderService`, `paymentService`, and `inventoryService`.
9. `server/package.json` — Added `tests/commerceEmail.test.js` to `npm test` and added `npm run test:step28-email`.
10. `server/.env.example` — Added placeholder documentation for Step 28 opt-in variables (all defaulting to `false`).
11. `server/.env.atlas.example` — Added commented placeholder overrides for Step 28 opt-in variables.

---

## 7. Existing Email Infrastructure Reuse

- Reused the single existing Nodemailer SMTP transport (`buildSmtpTransportOptions`, strict `TLSv1.2+`, `rejectUnauthorized: true`, bounded `connectionTimeout`/`greetingTimeout`/`socketTimeout`) and `sanitizeMailError` redaction in `server/services/emailService.js`.
- Reused `server/utils/emailDispatcher.js` (`maxConcurrent: 5`, `maxQueue: 50`, `timeoutMs: 15000`).
- Reused `escapeHtml` from `server/templates/verifyEmail.template.js`.
- Zero new npm dependencies installed; zero second mail provider added; all existing Phase 03 auth email tests (`emailVerification.integration.test.js`, `passwordReset.integration.test.js`, `smtpSafety.test.js`, `atlasCloudProfile.test.js`) remain 100% passing.

---

## 8. Email Configuration & Opt-In Gates

| Variable | Default | Purpose & Fail-Closed Rule |
|---|---|---|
| `EMAIL_ENABLED` | `false` | Global master switch. **Cannot be bypassed** by any commerce flag. |
| `COMMERCE_EMAILS_ENABLED` | `false` | Narrowly scoped opt-in switch for customer order/fulfillment/cancellation/refund emails. Requires `EMAIL_ENABLED=true` and valid SMTP config. |
| `LOW_STOCK_ALERTS_ENABLED` | `false` | Narrowly scoped opt-in switch for admin low-stock & out-of-stock alerts. Requires `EMAIL_ENABLED=true`, valid SMTP config, and valid non-placeholder `ADMIN_ALERT_EMAIL`. |
| `ADMIN_ALERT_EMAIL` | `""` (`null`) | Dedicated administrator alert mailbox. Rejects placeholders (`example.com`, `<...>`), CR/LF, display names, or comma-separated lists. Never falls back to customer emails. |
| `LOW_STOCK_ALERT_COOLDOWN_HOURS` | `6` | Bounded integer (`1..168`), defaulting to Decision D-07 (`6` hours = `21,600,000 ms`). |

When disabled, commerce/low-stock handlers exit immediately with `0` transport initializations, `0` dispatcher enqueues, `0` `lastLowStockAlertAt` updates, and `0` misleading success logs.

---

## 9. Template Architecture

- **Design System:** Cinematic Inferno brand shell (`PIZZA RUSH — Hot. Fast. Delivered.`) featuring warm charcoal (`#141110`) header, ember-red (`#D71920`) accent bar, gold (`#FFB547`) tagline, high-contrast white/cream content surface (`#FFFFFF` on `#F4F1EC`), conservative HTML table layout, inline styles only, and complete plain-text (`text`) equivalents.
- **Zero External Assets / Zero Tracking:** Zero `<img>` tags (100% legible with images blocked), zero JavaScript, zero tracking pixels, zero fabricated phone numbers/addresses/support mailboxes.

---

## 10. Order Confirmation Integration

- Triggered **strictly post-commit** inside `paymentService.finalizeCapturedPaymentAtomic` ONLY when `txResult.status === 'VERIFIED' && !txResult.idempotentReplay && !txResult.latePaymentFlagged && !txResult.duplicateCapture`.
- Converges both verified checkout callbacks and verified `payment.captured` / `order.paid` webhooks through the single atomic transition.
- Resolves customer email strictly server-side from `UserModel.findById(order.customer)`.
- Renders immutable `order.items`, `subtotalAmount`, `taxAmount`, `deliveryFeeAmount`, `totalAmount` in integer-paise INR, confirmed timestamp, sanitized address, and trusted tracking link.
- Never sends on checkout creation, gateway order creation, authorized-uncaptured payments, failed payments, invalid signatures, duplicate callbacks/webhooks, late payments (`late_payment_refund_required`), or rolled-back transactions.

---

## 11. Fulfillment Notification Integration

- Triggered **strictly post-commit** inside `orderService.transitionOrderFulfillmentStatus` for the exact 3 committed transitions:
  - `in_kitchen`: `Your pizza is being prepared! — {orderNumber}`
  - `sent_to_delivery`: `Your PIZZA RUSH order is on its way! — {orderNumber}` (zero invented driver/GPS/ETA details)
  - `delivered`: `Your PIZZA RUSH order has been delivered — {orderNumber}`
- Repeated, skipped, backward, unpaid, unauthorized, or conflicted (`409`) transitions throw before commit and dispatch `0` emails.

---

## 12. Cancellation Notification Integration

- Triggered **strictly post-commit** on genuine `idempotentReplay === false` cancellation commits across:
  1. Customer unpaid cancellation (`paymentService.cancelUnpaidOrderSafely`)
  2. Confirmed payment failure (`paymentService.recordDefinitivePaymentFailureAtomic`)
  3. Eligible expired unpaid sweep (`reservationService.sweepExpiredUnpaidOrders`)
- Maps cancellation codes to safe customer-facing wording (never exposes internal operational notes, never claims a refund occurred).

---

## 13. Processed Refund Notification Integration

- Triggered **strictly post-commit** inside `paymentService.applyProcessedRefundAtomic` ONLY when `txResult.status === 'REFUNDED' && !txResult.idempotentReplay && payment.refundStatus === 'processed' && payment.verificationStatus === 'refunded' && payment.refundAmount === payment.amount`.
- Strictly excludes `REFUND_PENDING`, `REFUND_ALREADY_PENDING`, `REFUND_FAILED`, `ALREADY_REFUNDED` webhook replays, `SECONDARY_REFUND_PROCESSED`, and `PARTIAL_REFUND_MANUAL_RECONCILIATION_REQUIRED`.
- Preserves delivered fulfillment history and zero automatic stock restocking.

---

## 14. Post-Commit Event Dispatch

- **Zero** email calls or dispatcher enqueues occur inside any `session.withTransaction(...)` callback.
- Transient MongoDB `WriteConflict` retries re-run the transaction cleanly without accumulating or emitting duplicate notifications; dispatch occurs strictly once after the winning commit returns.
- Request handlers never `await` remote SMTP delivery — SMTP executes asynchronously inside `emailDispatcher.dispatch(...)`.

---

## 15. Duplicate-Notification Prevention

- Relies on **authoritative database state transitions** (never solely an in-memory `Set`):
  - **Order Confirmation:** Single atomic MongoDB transition `Payment(created/pending -> verified)` + `Reservation(active -> consumed)` (`idempotentReplay === false`). Concurrent callback + webhook races serialize via MongoDB write locks so strictly 1 caller commits `VERIFIED`.
  - **Fulfillment:** Conditional `OrderModel.findOneAndUpdate({ _id, paymentStatus: 'paid', fulfillmentStatus: current })` ensures strictly 1 caller commits each stage.
  - **Cancellation:** `releaseReservationInSession` returns `idempotentReplay: true` if already cancelled.
  - **Processed Refund:** `applyProcessedRefundAtomic` returns `ALREADY_REFUNDED` (`idempotentReplay: true`) on any replay.
  - **Low-Stock Alerts:** Atomic `IngredientModel.findOneAndUpdate` cooldown claim guarantees strictly 1 winner across concurrent requests.

---

## 16. Failure & Uncertain-Delivery Semantics

- Definitive SMTP failures (`EENVELOPE`, `550`, auth reject) are caught, redacted via `sanitizeMailError`, emitted as `failed`, and **never** roll back committed orders/payments/inventory or trigger unsafe automatic retries.
- Timeout / socket-reset errors (`EMAIL_DISPATCH_TIMEOUT`, `ETIMEDOUT`, `ESOCKET`, `ECONNRESET`) are explicitly classified as **`delivery_uncertain`** (never falsely logged as sent and never blindly retried).
- Queue saturation (`queue.length >= maxQueue`) drops excess jobs with `queue_saturated` and never blocks business transactions or raises unhandled rejections.

---

## 17. Low-Stock Alert Implementation

- Reuses existing `Ingredient.js` fields (`availableStock`, `reservedStock`, `lowStockThreshold`, `stockAlertState`, `lastLowStockAlertAt`) and canonical `Ingredient.computeStockAlertState()`.
- Triggered **strictly post-commit** by ONLY the two approved operations:
  1. Committed verified payment `consume` (evaluates all unique consumed ingredients sorted deterministically)
  2. Committed admin `adjustment` with `direction === 'decrease'`
- Never triggered by `reserve`, `release`, `restock`, `threshold edit`, `adjustment increase`, periodic scans, or page loads.
- Strictly delivers to validated `emailConfig.adminAlertEmail` only — never to customer addresses or untrusted request parameters.

---

## 18. Six-Hour Cooldown Implementation (Decision D-07)

- Atomic conditional update:
  ```js
  IngredientModel.findOneAndUpdate(
    {
      _id: ingredientId,
      isActive: true,
      stockAlertState: { $in: ['low_stock', 'out_of_stock'] },
      $or: [
        { lastLowStockAlertAt: null },
        { lastLowStockAlertAt: { $exists: false } },
        { lastLowStockAlertAt: { $lte: new Date(now.getTime() - cooldownMs) } },
      ],
    },
    { $set: { lastLowStockAlertAt: now } },
    { returnDocument: 'after' }
  )
  ```
- Verified exact boundary: `+21,599,999 ms` is **BLOCKED**; `+21,600,000 ms` is **ALLOWED**.
- **Honest Timestamp Semantics:** `lastLowStockAlertAt` represents an **atomic dispatch claim timestamp** recorded immediately prior to bounded dispatcher handoff (after config/recipient validation) — NOT confirmed recipient inbox arrival. It is intentionally never auto-reset on SMTP failure or timeout to prevent spam storms during mail outages.

---

## 19. Ingredient Stock-State Semantics (Audit Finding)

- Verified directly in `reservationService.js`:
  - `unreservedStock = availableStock - reservedStock`.
  - During **checkout (`reserve`)**, `reservedStock` increases while `availableStock` stays constant -> `unreservedStock` decreases immediately and `stockAlertState` transitions to `low_stock` or `out_of_stock` during checkout, with **0** alerts sent and `lastLowStockAlertAt` untouched (so unpaid abandoned checkouts cannot spam admins).
  - During **payment verification (`consume`)**, both `availableStock` and `reservedStock` decrease by `qty`, keeping `unreservedStock` equal to its post-reserve value while making the stock deduction permanent. Post-commit `consume` therefore evaluates each consumed ingredient's authoritative committed `stockAlertState` (`low_stock` / `out_of_stock`) against the atomic 6-hour cooldown rather than fabricating a redundant `unreservedStock` drop.

---

## 20. Concurrency Protection

- Verified via concurrent `Promise.all` integration tests:
  - Concurrent checkout callback + `payment.captured` webhook -> **exact 1** confirmation email.
  - 5 simultaneous low-stock alert evaluations on an eligible ingredient -> atomic `findOneAndUpdate` guarantees **exact 1** claim and **exact 1** alert email.

---

## 21. Security & Privacy Controls

- All dynamic strings HTML-escaped (`escapeHtml`), header values stripped of control characters (`<= 0x1F`, `0x7F`), URLs validated against trusted `FRONTEND_URL` (`http:`/`https:` origin match only; `javascript:` rejected), recipient addresses strictly validated against comma/semicolon/angle-bracket/CR-LF injection.
- Low-stock admin alerts exclude all customer PII, order numbers, addresses, payment refs, and raw database IDs.
- All error logs pass through `sanitizeMailError` + `redactSensitiveText` (redacting SMTP passwords, tokens, URIs, and secrets).

---

## 22. HTML & Plain-Text Preview Results (`runStep28EmailPreviewQa.js`)

Generated all **8** sanitized synthetic `.html` and `.txt` previews (including long customer names, long ingredient names, multi-item catalog + custom pizzas, cancellation, refund, low-stock, and out-of-stock alerts) and inspected them in isolated headless Chrome:

| Viewport | Templates Verified | Max Horizontal Overflow | External Images / SMTP | Status |
|---|---|---|---|---|
| `360px` | 8 / 8 | `0px` | `0 / 0` | **PASS** |
| `390px` | 8 / 8 | `0px` | `0 / 0` | **PASS** |
| `768px` | 8 / 8 | `0px` | `0 / 0` | **PASS** |
| `desktop` (`1024px`) | 8 / 8 | `0px` | `0 / 0` | **PASS** |

- **Sanitized Synthetic Preview Screenshots Captured:** `step28_preview_order_confirmed_desktop.png`, `step28_preview_order_confirmed_390.png`, `step28_preview_order_refunded_desktop.png`, `step28_preview_out_of_stock_desktop.png`.
- **Honest Scope Caveat:** Headless Chromium rendering verifies responsive HTML structure and text wrapping; it is **not** proof of inbox rendering across Gmail, Outlook, or Apple Mail (which remains untested without separate approval).

---

## 23. Dedicated Step 28 Test Results (`server/tests/commerceEmail.test.js`)

| Test Block | Coverage | Result |
|---|---|---|
| `A1` | Defaults, global `EMAIL_ENABLED` gate, invalid/placeholder/CR-LF `ADMIN_ALERT_EMAIL`, auth email compatibility | **PASS** |
| `F1` | HTML/attribute/header injection, `javascript:` URLs, untrusted recipients, integer-paise INR, PII-free alerts, pending-refund rejection | **PASS** |
| `B1` | Committed confirmation, duplicate callbacks/webhooks, concurrent callback+webhook race, late payment (`0`), rollback (`0`), transient retry (`1`) | **PASS** |
| `C1 & D1` | `in_kitchen`/`sent_to_delivery`/`delivered`, unpaid/skipped/unauthorized/repeated guards, customer/expired cancellations, `REFUND_PENDING` (`0`) vs `refund.processed` (`1`) + replay (`0`) | **PASS** |
| `E1` | Normal stock (`0`), unapproved triggers (`0`), `low_stock`, exact 6h boundary (`21,599,999ms` blocked vs `21,600,000ms` allowed `out_of_stock`), 5-way concurrent race (`1`), rollback (`0`), disabled (`0`), multi-ingredient `consume` (`2`) | **PASS** |
| `G1` | Definitive SMTP failure (`failed`), timeout (`delivery_uncertain`), queue saturation (`queue_saturated`), zero rollbacks, zero unsafe auto-retries | **PASS** |
| `S18` | Full isolated HTTP Express workflow across all lifecycle stages & webhooks | **PASS** |
| **Total Step 28 Suite** | **8 / 8 PASS** (`0` fail, `0` skipped, `15.04s`) | **PASS** |

---

## 24. Isolated Integration QA Results (Section 18)

All 16 Section 18 isolated integration scenarios passed inside `commerceEmail.test.js` (`B1`, `C1 & D1`, `E1`, `G1`, `S18`) using an ephemeral `127.0.0.1` MongoDB replica set, mock Razorpay HTTP transport, and fake SMTP capture: exact `1` email per eligible committed event, `0` duplicate stock deductions, `0` auto-restocks, delivered history preserved, `0` external Razorpay calls, `0` real emails, and `0` Atlas writes.

---

## 25. Full Backend Regression Results

- **`server/` `npm test` (19 suites):** **102 / 102 PASS** (`94` existing baseline + `8` new Step 28 tests, `0` fail, `0` skipped, `74.83s`, `BACKEND_TEST_EXIT=0`).
  - Step 23 Commerce/Reservation: **PASS**
  - Step 24 Payment/Webhook: **PASS**
  - Step 25 Commerce REST APIs: **PASS** (note: one parallel-load timing race observed during simultaneous multi-process run on `commerceApi.integration.test.js:1570`, subsequently verified **11/11 PASS** standalone and **102/102 PASS** in full `npm test`)
  - Step 28 Commerce Emails: **8 / 8 PASS**
  - Existing Phase 03 Auth Email & SMTP Safety suites: **PASS**
- **Server Static Checks:** `node --check` on all 15 changed/created files = **PASS**; `oxlint` on all 11 new/modified Step 28 files = **0 warnings, 0 errors**; total server `oxlint` = `21 warnings, 0 errors` (`+0` delta vs Step 27 baseline).

---

## 26. Full Frontend Regression Results

- **`client/` `npm run lint` (`oxlint`, 72 files):** **0 warnings, 0 errors** (`LINT_EXIT=0`).
- **`client/` `npm test` (`vitest run`, 7 files):** **39 / 39 PASS** (`0` fail, `0` skipped, `28.73s`, `FRONTEND_TEST_EXIT=0`).
- **`client/` `npm run build` (`vite build`):** **PASS** (`2.53s`, `585.16 kB` / `157.71 kB` gzipped, `BUILD_EXIT=0`).

---

## 27. Existing Browser E2E Regression Results

- **Step 20 Isolated E2E (`runStep20IsolatedE2E.js`):** **10 / 10 PASS** (`LEFTOVER_TEMP_DIRS=0`).
- **Step 26 Isolated Customer Commerce E2E (`runStep26IsolatedE2E.js`):** **10 / 10 PASS** (`6/6` viewports `0px` overflow, `STEP26_E2E_EXIT=0`, `externalRazorpayCalls=0`, `liveAtlasWrites=0`).
- **Step 27 Isolated Admin Commerce E2E (`runStep27IsolatedE2E.js`):** **10 / 10 PASS** (`6/6` viewports `0px` overflow, `STEP27_E2E_EXIT=0`, `externalRazorpayCalls=0`, `liveAtlasWrites=0`).

---

## 28. Live Atlas Read-Only Preservation Audit (Newly Executed Post-IP Recovery)

- **Status:** **PASS** (Strictly Read-Only — Zero Live Atlas Writes)
- **`npm run atlas:check` (`ATLAS_CHECK_EXIT=0`):**
  - Target Cluster: `pizzarushcluster.9hsb7kf.mongodb.net` (`M0 AWS Singapore`, SRV resolved via `1.1.1.1, 8.8.8.8`)
  - TLS: `allAuthorized: true`, `TLSv1.3` verified across all 3 shards (`ac-1z5nf4f-shard-00-00..02.9hsb7kf.mongodb.net:27017`)
  - Database: `pizza_rush` (`pingOk: true`, `94ms`, `topology: replicaSet`, `transactionsSupported: true`, `scopedReadWritePizzaRushOnly: true`)
- **`step21PostGateBVerify.js` (`PRESERVE_EXIT=0`):**
  - `appliedWrites: false`, `reservationHasTtl: false`
  - **Exact Verified Counts (100% Match vs. Step 27 Baseline):**
    - `collections`: **9** | `totalIndexes`: **40**
    - `ingredients`: **25** | `pizzas`: **9** (`8` active / `1` inactive) | `stockmovements`: **24**
    - `users`: **2** (`1` administrator + `1` customer, `distinctFromCustomer: true`) | `authsessions`: **2** | `authtokens`: **0**
    - `orders`: **0** | `payments`: **0** | `reservations`: **0**
- **`npm run db:provision:commerce:atlas:dry-run` (`DRYRUN_EXIT=0`):**
  - `appliedWrites: false`, `reservationHasTtl: false`, `conflicts: []`
  - `databaseTotalsBefore`: `{ collectionCount: 9, totalIndexes: 40 }` -> `databaseTotalsAfter`: `{ collectionCount: 9, totalIndexes: 40 }`
  - Exact **2** pending additive commerce indexes remain unapplied (reserved for Step 29): `orders.customer_1_checkoutIdempotencyKey_1`, `payments.verificationStatus_1_reconciliationStatus_1_createdAt_-1`.

---

## 29. Secret & Environment Scope Audit

- `OTHER_OIBSIP=NONE` (zero modifications outside `WebDev-L3-PizzaDelivery/`).
- `TRACKED_PRIV_ENV=NONE` (`.env`, `.env.atlas`, `.env.atlas.jwt` remain Git-ignored and untouched).
- `SECRET_SCAN=CLEAN` across all created/modified Step 28 server files (`0` credentials, `0` Atlas URIs, `0` live keys, `0` personal email addresses).
- Zero Git staging, committing, pushing, or history-rewriting commands executed.

---

## 30. Runtime Configuration Verification

- Default `loadEmailConfig({})` verified fail-closed: `enabled=false`, `commerceEmailsEnabled=false`, `lowStockAlertsEnabled=false`, `commerceEmailsReady=false`, `lowStockAlertsReady=false`, `lowStockAlertCooldownHours=6`.
- Default `loadCommerceConfig({})` & `loadPaymentConfig({})` remain fail-closed (`PAYMENTS_ENABLED=false`, `COMMERCE_WRITES_ENABLED=false`, `PAYMENT_MODE=test`, `PAYMENT_PROVIDER=razorpay`, `RESERVATION_SWEEPER_ENABLED=false`, `RESERVATION_MANUAL_SWEEP_ENABLED=false`).
- External SMTP calls: `0` | Real emails sent: `0` | External Razorpay calls: `0`.

---

## 31. Development Server Health (Newly Verified Post-IP Recovery)

- **Frontend (`http://localhost:5173/`):** **RUNNING — `HTTP 200`** (`npm run dev -- --host localhost`).
- **Backend (`http://localhost:5000/`, `npm run dev:atlas`):** **RUNNING — `HEALTH=OK`, `READY=READY`** (`DB=pizza_rush`, `MODE=dedicated-atlas-cloud`, `HOST=pizzarushcluster.9hsb7kf.mongodb.net`, `PING_MS=115`, loopback `127.0.0.1`, `Email: DISABLED`, `autoCreate=false`, `autoIndex=false`).
- All normal safety flags remain disabled (`EMAIL_ENABLED=false`, `COMMERCE_EMAILS_ENABLED=false`, `LOW_STOCK_ALERTS_ENABLED=false`, `PAYMENTS_ENABLED=false`, `COMMERCE_WRITES_ENABLED=false`, `PAYMENT_MODE=test`, `RESERVATION_SWEEPER_ENABLED=false`, `RESERVATION_MANUAL_SWEEP_ENABLED=false`).

---

## 32. Temporary Resource Cleanup

- All isolated replica sets, HTTP test servers, and Chrome preview/E2E profiles are stopped and cleaned up (`TEMP_LEFTOVERS=0` verified).

---

## 33. Actual Notification Delivery Guarantees & Limitations

1. **Best-Effort Post-Commit Delivery (NOT Exactly-Once SMTP):** Because notifications dispatch asynchronously post-commit via an in-process bounded queue (without Redis/transactional outbox per Step 28 scope), a sudden Node.js process crash after MongoDB commit and before SMTP handoff can drop an in-flight notification, and an SMTP socket timeout leaves external inbox delivery outcome genuinely uncertain (`delivery_uncertain`).
2. **SMTP Acceptance != Inbox Arrival:** `transport_accepted` confirms only that the configured SMTP relay accepted the message for delivery; spam filtering, bounces, or inbox rendering are outside SMTP synchronous confirmation.
3. **Low-Stock Cooldown Claim Semantics:** `lastLowStockAlertAt` marks the atomic dispatch claim timestamp and is not automatically reset on SMTP errors.
4. **Verification Matrix Distinction:**
   - Template generation: **VERIFIED** (8/8 HTML + plain-text, 4 viewports)
   - Fake SMTP transport integration: **VERIFIED** (8/8 suites, 102/102 backend)
   - Actual external Gmail SMTP delivery of commerce templates: **NOT TESTED**
   - Actual Razorpay Test Mode: **NOT TESTED**
   - Live Atlas `+2` additive index migration (`40 -> 42`): **NOT APPLIED**
   - Production payment readiness: **NOT DECLARED**

---

## 34. Suggested Manual GitHub Desktop Commit Message

> **Note:** Zero Git commands modifying staging, commits, or remotes were executed. For manual commit via GitHub Desktop after reviewing the diff:

```text
feat(server): implement Phase 05 Step 28 opt-in commerce emails and low-stock admin alerts

- Add fail-closed commerce/low-stock opt-in gates (COMMERCE_EMAILS_ENABLED, LOW_STOCK_ALERTS_ENABLED, ADMIN_ALERT_EMAIL, 6h cooldown) in config/email.js without bypassing EMAIL_ENABLED
- Add Cinematic Inferno HTML and plain-text transactional templates (orderConfirmed, orderStatus, orderCancelled, orderRefunded, lowStockAlert) with strict HTML/header/URL escaping
- Extend emailService.js and emailDispatcher.js with opt-in commerce delivery methods, recipient validation, and uncertain-delivery/queue observability while preserving auth emails
- Add commerceNotificationService.js for post-commit order/fulfillment/cancellation/refund dispatch and atomic 6-hour per-ingredient low-stock cooldown claims
- Wire strictly post-commit triggers across paymentService, orderService, reservationService, inventoryService, and app.js
- Add Step 28 commerceEmail.test.js (8/8 PASS; 102/102 total backend tests PASS; 39/39 frontend tests PASS) and Step 28 report
```

---

## 35. Final Step 28 Decision

### **FINAL STEP 28 STATUS: GO**

- **Previously Verified Isolated QA (Preserved):** `102/102` backend tests (`8/8` new Step 28 tests), `39/39` frontend tests, `0` frontend lint warnings/errors, `+0` new server static warnings, Vite production build PASS, `32/32` synthetic email preview viewport checks PASS, `30/30` isolated E2E regression checks (`10/10` Step 20, `10/10` Step 26, `10/10` Step 27), `TEMP_LEFTOVERS=0`.
- **Newly Executed Post-Recovery Checks (PASS):** `npm run atlas:check` (`TLSv1.3`, `pizza_rush`, `scopedReadWritePizzaRushOnly: true`), `step21PostGateBVerify.js` (`9` collections, `40` indexes, exact baseline counts, `appliedWrites=false`, `reservationHasTtl=false`), `npm run db:provision:commerce:atlas:dry-run` (exact `2` pending additive commerce indexes unapplied, `conflicts: []`), and live dev servers restored (`localhost:5173` `HTTP 200`; `localhost:5000` `HEALTH=OK`, `READY=READY`, `pizza_rush`, `dedicated-atlas-cloud`).
- **Zero** real emails sent, **zero** external Razorpay calls, **zero** live Atlas writes, **zero** private `.env*` edits, **zero** Git mutations.

**STOP — Awaiting Separate Explicit Developer Approval** before proceeding to Phase 05 — Step 29.

---

## 36. Step 29 Approval Requirements

Do **NOT** proceed to Step 29 until Step 28 is finalized as **GO** and you provide separate explicit approval for:
1. Controlled Atlas `+2` additive commerce index provisioning (`40 -> 42` indexes via `provisionCommerceSchema.js --atlas-apply`).
2. Real Razorpay Test-Mode E2E verification (only after independent India merchant KYC/onboarding eligibility confirmation and private test-key setup).
3. Optional separately approved external Gmail SMTP commerce email QA.
4. Phase 05 Final QA Sign-Off.
