# PHASE 02 — STEP 07: Database Models QA Verification Report

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)
- **Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)
- **Phase:** PHASE 02 — STEP 07: Database Schema & Models
- **Project Directory:** `D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery`
- **Date:** 2026-12-22
- **Runtime Environment:** Windows (PowerShell 5.1), Node.js `v25.8.2`, Mongoose `9.13.6`, Node Built-In Test Runner (`node --test`)
- **QA Role:** Senior Software Quality Assurance Engineer, Security Engineer & Database Architect

---

## 1. Files Created or Modified

| Action | File Path | Description |
| :--- | :--- | :--- |
| **Created** | `server/models/User.js` | User schema (`fullName`, normalized unique `email`, `passwordHash` with `select: false`, `role`, `isEmailVerified`, `accountStatus`, timestamps) |
| **Created** | `server/models/AuthToken.js` | AuthToken schema (`user` ref, `tokenHash` hex digest with `select: false`, `purpose`, `expiresAt` TTL index, `usedAt`, timestamps) |
| **Created** | `server/models/Ingredient.js` | Ingredient schema (`name`, 5 categories, integer minor `priceAdjustment`, `availableStock`, `reservedStock <= availableStock`, `lowStockThreshold`, `stockAlertState`, `isActive`, timestamps) |
| **Created** | `server/models/Pizza.js` | Pizza schema (`name`, `description`, `image`, non-empty unique-ingredient `recipe`, integer minor `basePrice`, `currency`, `isActive`, timestamps) |
| **Created** | `server/models/Order.js` | Order schema (`customer` ref, catalog/custom item & ingredient snapshots, `deliveryAddress` snapshot, integer minor totals, separated `paymentStatus` & `fulfillmentStatus` with unpaid-confirmation guard, `statusHistory`, timestamps) |
| **Created** | `server/models/Payment.js` | Payment schema (`order` ref, `gateway`, unique `gatewayOrderId`, partial-unique `gatewayPaymentId`, integer minor `amount`, `currency`, `verificationStatus`, lifecycle timestamps; zero card/CVV fields) |
| **Created** | `server/models/StockMovement.js` | StockMovement schema (`ingredient`, optional `order`, `movementType`, conditional `adjustmentDirection`, positive integer `quantity`, optional `actor`, `reason`, unique `idempotencyKey`, timestamps) |
| **Created** | `server/models/Reservation.js` | Reservation schema (unique `order` ref, non-empty unique-ingredient `items`, `expiresAt`, `status` `active/consumed/released`, non-TTL `{ status, expiresAt }` index, timestamps) |
| **Created** | `server/tests/models.offline.test.js` | Isolated offline Node.js test suite (`autoCreate: false`, `autoIndex: false`, `readyState === 0`) verifying all 8 models |
| **Created** | `docs/PHASE_02_Database_Schema_Design.md` | Full database architecture, ER diagram, collection schemas, index matrix, security controls, and transaction requirements |
| **Created** | `docs/PHASE_02_Database_Models_QA_Report.md` | This QA verification report |

*(Existing files `server/server.js`, `server/config/db.js`, `server/package.json`, `server/.env`, `.gitignore`, and all `client/` files were preserved unmodified. Zero live Atlas collections, documents, or indexes were created or altered.)*

---

## 2. Commands Executed

1. **Syntax check across all 8 models:**
   ```powershell
   Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server; Get-Location; Get-ChildItem -Path models\*.js | ForEach-Object { node --check $_.FullName; if ($LASTEXITCODE -ne 0) { exit 1 } }; Write-Output 'ALL_8_MODELS_SYNTAX_OK'
   ```
   - Result: `ALL_8_MODELS_SYNTAX_OK` (exit code `0`).
2. **Isolated offline model test suite (`node --test`):**
   ```powershell
   Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server; Get-Location; node --test tests\models.offline.test.js
   ```
   - Result: `9 pass / 0 fail / 0 skipped`, `duration_ms: 2235.13`, zero Mongoose deprecation or duplicate-index warnings.
3. **Live backend & frontend regression checks:**
   ```powershell
   curl.exe -s -o NUL -w "GET http://localhost:5000/ => HTTP %{http_code}`n" -H "Origin: http://localhost:5173" http://localhost:5000/
   curl.exe -s -o NUL -w "GET http://localhost:5000/api/health => HTTP %{http_code}`n" -H "Origin: http://localhost:5173" http://localhost:5000/api/health
   curl.exe -s -o NUL -w "GET http://localhost:5000/api/ready => HTTP %{http_code}`n" -H "Origin: http://localhost:5173" http://localhost:5000/api/ready
   curl.exe -s -o NUL -w "GET http://localhost:5173/ => HTTP %{http_code}`n" http://localhost:5173/
   ```
4. **Git environment security check:**
   ```powershell
   git check-ignore -v WebDev-L3-PizzaDelivery/server/.env WebDev-L3-PizzaDelivery/server/.env.example WebDev-L3-PizzaDelivery/server/node_modules
   git status --untracked-files=all --short WebDev-L3-PizzaDelivery/server
   ```

---

## 3. Model Verification & Regression Results

| Test Case ID | Scope | Test Scenario | Expected Result | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **MOD-01** | Offline Safety & Load | Disable `autoCreate`/`autoIndex`, verify `readyState === 0`, load all 8 models, verify timestamps and zero duplicate-index warnings | All 8 models load offline cleanly with `createdAt`/`updatedAt` and `0` duplicate-index warnings | Verified `autoCreate=false`, `autoIndex=false`, `readyState=0`, all 8 models loaded, `0` warnings (`2.30 ms`) | **PASS** |
| **MOD-02** | `User` Model | Validate defaults (`customer`, `isEmailVerified: false`, `active`), email normalization, required fields, invalid email/role/status rejection, `passwordHash` `select: false` & JSON stripping, unique `email` index | Valid passes; invalid rejected; `passwordHash` protected; unique index defined | All assertions passed (`20.86 ms`) | **PASS** |
| **MOD-03** | `AuthToken` Model | Validate SHA-256 hex token hash, required fields, plaintext rejection, invalid purpose rejection, `User` ref, `tokenHash` `select: false` & JSON stripping, unique `tokenHash` index & `expiresAt` TTL (`expireAfterSeconds: 0`) | Valid passes; plaintext/invalid rejected; TTL index & unique index defined | All assertions passed (`11.33 ms`) | **PASS** |
| **MOD-04** | `Ingredient` Model | Validate all 5 categories (`base`, `sauce`, `cheese`, `vegetable`, `meat`), integer minor `priceAdjustment`, negative/fractional rejection, `reservedStock <= availableStock` invariant, `unreservedStock` virtual, unique `{ name, category }` index | All 5 categories pass; negative/fractional and `reservedStock > availableStock` rejected; unique compound index defined | All assertions passed (`10.74 ms`) | **PASS** |
| **MOD-05** | `Pizza` Model | Validate recipe `Ingredient` refs, non-empty & non-duplicate recipe validation, positive integer recipe qty, integer minor `basePrice`, negative/fractional rejection, unique `name` index | Valid passes; empty/duplicate recipe & invalid prices/quantities rejected; unique index defined | All assertions passed (`15.12 ms`) | **PASS** |
| **MOD-06** | `Order` Model | Validate catalog/custom items, snapshots, delivery address, integer totals & sum invariant, default `pending`/`awaiting_payment`, paid `order_received`/`in_kitchen`/`sent_to_delivery`/`delivered`, unpaid confirmation rejection, refs & indexes | Valid unpaid & paid orders pass; unpaid confirmed states (`pending`/`authorized`/`failed` + confirmed fulfillment) rejected; math/ref errors rejected | All assertions passed (`51.20 ms`) | **PASS** |
| **MOD-07** | `Payment` Model | Validate `created` & `verified` payments, `verified` requiring `gatewayPaymentId`, negative amount & invalid gateway rejection, absence & strict-stripping of `cardNumber`/`cvv`, unique `{ gateway, gatewayOrderId }` & partial unique `{ gateway, gatewayPaymentId }` indexes | Valid passes; invalid rejected; card/CVV fields absent & stripped; unique indexes defined | All assertions passed (`3.02 ms`) | **PASS** |
| **MOD-08** | `StockMovement` Model | Validate movement types, conditional `adjustmentDirection` required for `adjustment`, positive integer `quantity`, negative/invalid rejection, `Ingredient`/`Order`/`User` refs, unique `idempotencyKey` index | Valid passes; missing direction for adjustment and negative qty rejected; unique index defined | All assertions passed (`2.51 ms`) | **PASS** |
| **MOD-09** | `Reservation` Model | Validate `active`/`consumed`/`released` states, non-empty unique-ingredient `items`, positive integer `quantity`, unique `order` index, non-TTL `{ status, expiresAt }` index, **0 TTL indexes** | Valid passes; duplicate items/invalid status rejected; unique `order` index & zero TTL indexes confirmed | All assertions passed (`4.62 ms`) | **PASS** |
| **REG-01** | Backend `GET /` | Confirm existing API root endpoint remains functional | HTTP `200` with PIZZA RUSH JSON | HTTP `200`, `{"success":true,"project":"PIZZA RUSH","version":"1.0.0","message":"PIZZA RUSH API is running!"}` | **PASS** |
| **REG-02** | Backend `GET /api/health` | Confirm liveness endpoint remains functional | HTTP `200` with `status: "OK"` | HTTP `200`, `{"success":true,"status":"OK","service":"PIZZA RUSH API","uptime":853,...}` | **PASS** |
| **REG-03** | Backend `GET /api/ready` | Confirm live Atlas readiness endpoint remains functional | HTTP `200` with `status: "READY"`, `ping: "ok"` | HTTP `200`, `{"success":true,"status":"READY","service":"PIZZA RUSH API","database":{"status":"connected","ping":"ok","latencyMs":56},...}` | **PASS** |
| **REG-04** | Frontend Availability | Confirm React + Vite frontend on `http://localhost:5173/` remains functional | HTTP `200` with zero frontend changes | `GET http://localhost:5173/` returned HTTP `200` | **PASS** |
| **REG-05** | Git & Env Security | Verify `server/.env` & `node_modules/` excluded from Git and no credentials exposed | `.env` ignored by `.gitignore:69:.env` and absent from `git status` | Confirmed via `git check-ignore -v` and `git status` (`server/.env` absent) | **PASS** |
| **LIVE-01** | Live Atlas CRUD | Execute live `create`/`read`/`update`/`delete` operations against Atlas collections | Out of scope for Step 07 (prohibited from modifying live Atlas collections/documents) | Intentionally not executed in Step 07 | **NOT TESTED** |
| **LIVE-02** | Live Unique & TTL Index Enforcement | Verify MongoDB server-side duplicate key (`E11000`) & TTL purging on live collections | Out of scope for Step 07 (prohibited from creating live Atlas indexes) | Schema index definitions verified offline; server-side enforcement pending approved isolated DB test phase | **NOT TESTED** |
| **LIVE-03** | Live Replica-Set Transaction Execution | Execute multi-document ACID transactions across `Order`, `Ingredient`, `Reservation`, `Payment`, and `StockMovement` | Out of scope for Step 07 (business services & transactional workflows not yet implemented) | Replica-set topology verified in Step 06C; live transaction execution pending service-layer phase | **NOT TESTED** |

### Test Count Summary
- **Total Tracked Verification Cases:** `17`
- **PASS:** `14` (`9` offline model suites covering all 8 models + `5` live backend/frontend/Git regressions)
- **FAIL:** `0`
- **NOT TESTED (Explicitly Out of Step 07 Scope):** `3` (`LIVE-01`, `LIVE-02`, `LIVE-03`)

---

## 4. Defects Identified and Resolved

| Defect ID | Severity | Description | Resolution & Retest |
| :--- | :--- | :--- | :--- |
| **DEF-M01** | Medium | In initial drafts of `Order.js` (`items.pizza`) and `StockMovement.js` (`adjustmentDirection`), conditional required checks used field-level `validate` rather than Mongoose conditional `required` functions, which Mongoose can bypass when an optional field is omitted (`undefined`). | Replaced with conditional `required: [function () { ... }, '...']` on `Order.items.pizza` (when `itemType === 'catalog'`) and `StockMovement.adjustmentDirection` (when `movementType === 'adjustment'`). Verified rejected in `MOD-06` and `MOD-08` -> **PASS**. |
| **DEF-M02** | Low | Initial run of `server/tests/models.offline.test.js` used `doc.validateSync()`, triggering Mongoose `9.13.6` deprecation warnings (`validateSync()` deprecated in favor of async `validate()`). | Refactored all model validation tests to async `await doc.validate()`. Re-executed `node --test tests/models.offline.test.js` -> `9 pass / 0 fail` with **zero warnings**. |

---

## 5. Remaining Risks

1. **Unverified Live Server-Side Index Enforcement (`LIVE-02`):** Unique, partial-unique, sparse, and TTL index *definitions* are verified offline, but MongoDB server-side index creation and `E11000` enforcement have not yet been tested against an isolated database.
2. **Multi-Document Race Conditions Until Transactional Services Are Built (`LIVE-03`):** Inventory overselling, concurrent reservation expiry vs. payment confirmation, and single-use token replay cannot be prevented by Mongoose schema validation alone and require the transactional service patterns documented in `docs/PHASE_02_Database_Schema_Design.md` Section 6.
3. **Server-Side Price Recomputation:** `Order` validates arithmetic consistency (`totalAmount === subtotal + tax + deliveryFee`, `lineTotal === unitTotal * quantity`), but authoritative price lookup from `Pizza` and `Ingredient` must be enforced by the checkout service in a future phase.

---

## 6. Final QA Recommendation

### **GO**

All 8 Mongoose models (`User`, `AuthToken`, `Ingredient`, `Pizza`, `Order`, `Payment`, `StockMovement`, `Reservation`) are implemented, cleanly structured, and verified offline with **14 PASS / 0 FAIL / 3 NOT TESTED (out-of-scope live DB operations)**, zero deprecation or index warnings, and full backend/frontend/Git regressions passing. Approved to proceed to the next phase upon user confirmation.
