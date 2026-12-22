# PHASE 02 — STEP 08: Database Integration QA Verification Report

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)
- **Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)
- **Phase:** PHASE 02 — STEP 08: Database Integration Testing
- **Project Directory:** `D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery`
- **Date:** 2026-12-22
- **QA Role:** Senior MERN Stack Developer, MongoDB Database Architect & QA Engineer

---

## 1. Test Environment

- **Operating System:** Windows (PowerShell 5.1)
- **Node.js / Test Runner:** Node.js `v25.8.2` (`node --test` built-in runner)
- **ODM:** Mongoose `9.13.6` (CommonJS)
- **Isolated Local MongoDB Executable:** `C:\Program Files\MongoDB\Server\8.3\bin\mongod.exe` (`db version v8.3.7`)
- **Temporary Replica Set Topology:** Single-node local replica set (`pizzaRushTestRS`) bound exclusively to `127.0.0.1` on a dynamically allocated non-default port (`!= 27017`), with a unique temporary data directory in `%TEMP%\pizza-rush-rs-test-*` and `--setParameter ttlMonitorSleepSecs=1`.
- **Repeatable Execution Commands (from `server/`):**
  - Offline model tests: `npm run test:offline` (`node --test tests/models.offline.test.js`)
  - Isolated replica-set integration tests: `npm run test:integration` (`node --test tests/models.integration.test.js`)
  - Full model test suite: `npm test`

---

## 2. Database Isolation Safeguards & Local vs. Atlas Scope Boundary

### Isolation Controls Enforced in `server/tests/models.integration.test.js`
1. **No Application Environment Loading:** `dotenv` and `server/.env` are never loaded; `process.env.MONGODB_URI` is never accessed or printed.
2. **Strict URI Guard (`assertStrictLocalTestUri`):** Explicitly rejects:
   - Any `mongodb+srv://` URI (blocks MongoDB Atlas).
   - Any non-localhost host (`hostname !== '127.0.0.1'`).
   - Port `27017` (blocks the existing Windows `MongoDB` service).
   - Any database name not prefixed with `pizza_rush_test_` (blocks `pizza_rush`, `admin`, `local`, `config`).
3. **Separate Mongoose Connection:** Uses `mongoose.createConnection(...)` with global `mongoose.set('autoCreate', false)` and `mongoose.set('autoIndex', false)`, keeping the default `mongoose.connection.readyState === 0`.
4. **Sandbox Network Isolation:** Executed inside the offline sandbox (zero outbound internet access), providing a second hardware/OS-level guarantee that live MongoDB Atlas cannot be contacted by the integration suite.
5. **Deterministic Cleanup:** `test.after()` closes the isolated Mongoose connection, terminates **only** the child `mongod` PID spawned by the test suite, and deletes **only** its verified `%TEMP%\pizza-rush-rs-test-*` directory (`LEFTOVER_TEMP_DIRS=0` verified).

### Clear Distinction: Local Temporary Replica Set vs. Live MongoDB Atlas
| Verification Area | Isolated Local Replica Set (`v8.3.7`, `pizza_rush_test_*`) | Live MongoDB Atlas (`pizza_rush`, `atlas-chs1be-shard-0`) |
| :--- | :--- | :--- |
| **Connection & Ping** | Verified (`isWritablePrimary: true`, `setName: pizzaRushTestRS`) | Verified via `GET /api/ready` (`HTTP 200`, `ping: "ok"`, `latencyMs: 85`) |
| **Replica-Set Topology** | Verified (`pizzaRushTestRS`) | Verified in Step 06C (`atlas-chs1be-shard-0`, `supported: true`) |
| **CRUD Across All 8 Models** | **VERIFIED (PASS)** | **NOT TESTED** (prohibited in Step 08 to protect Atlas) |
| **Server-Side Index Enforcement (`E11000` & TTL)** | **VERIFIED (PASS)** | **NOT TESTED** (prohibited in Step 08 to protect Atlas) |
| **Transactions (Commit/Rollback) & Concurrency** | **VERIFIED (PASS)** | **NOT TESTED** (prohibited in Step 08 to protect Atlas) |

---

## 3. Files Created or Modified

| Action | File Path | Purpose |
| :--- | :--- | :--- |
| **Created** | `server/tests/models.integration.test.js` | Automated isolated MongoDB replica-set integration test suite covering CRUD, indexes, TTL vs. non-TTL, transactions, concurrency, idempotency, and security checks. |
| **Modified** | `server/package.json` | Replaced placeholder `"test"` script with repeatable `"test"`, `"test:offline"`, and `"test:integration"` scripts (preserving `main`, `dev`, `start`, and all dependencies). |
| **Created** | `docs/PHASE_02_Database_Integration_QA_Report.md` | This Phase 02 Step 08 QA report. |

*(No models, `server.js`, `config/db.js`, `server/.env`, `.gitignore`, or `client/` files were modified. No currency or payment gateway defaults were changed.)*

---

## 4. Detailed Verification Results

### 4.1 Isolated Local Replica-Set Integration Tests (`npm run test:integration`)

| Test Case ID | Category | Test Scenario | Expected Result | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **INT-01** | Isolation Safeguards | Assert `assertStrictLocalTestUri` rejects Atlas `mongodb+srv://`, remote IP, port `27017`, and `pizza_rush`; verify global `mongoose.connection.readyState === 0` and isolated local RS primary | Unsafe URIs throw; isolated DB starts with `pizza_rush_test_` on `127.0.0.1:<dynamicPort>` as `pizzaRushTestRS` primary | All assertions passed (`1948.62 ms`) | **PASS** |
| **INT-02** | CRUD & Security (All 8 Models) | Create, Read (with `.populate()`), Update, and Delete fictional documents across `User`, `AuthToken`, `Ingredient`, `Pizza`, `Order`, `Payment`, `StockMovement`, `Reservation`; verify `passwordHash` & `tokenHash` excluded from ordinary queries | All 8 models persist, populate refs, update, and delete cleanly; `passwordHash` & `tokenHash` are `undefined` in default queries and stripped from JSON | All 8 models verified end-to-end (`334.45 ms`) | **PASS** |
| **INT-03** | Unique, Partial & Sparse Index Enforcement + Integrity | Enforce MongoDB `E11000` on duplicate normalized `User.email`, `Ingredient(name,category)`, `Pizza.name`, `Payment(gateway,gatewayOrderId)`, `Payment(gateway,gatewayPaymentId)`, `StockMovement.idempotencyKey`, `Reservation.order`, explicit `Order.orderNumber`; allow same ingredient name in different category, multiple uncaptured payments without `gatewayPaymentId`, and multiple orders without `orderNumber`; reject unpaid confirmed orders & negative prices | All duplicate collisions fail with `E11000`; partial/sparse multi-null cases succeed; unpaid confirmed orders & negative prices fail validation | All assertions passed (`122.18 ms`) | **PASS** |
| **INT-04** | TTL vs. Non-TTL Behavior | Verify server-side `listIndexes()` confirms `AuthToken.expiresAt` TTL (`expireAfterSeconds: 0`) and zero TTL indexes on `Reservation`; insert expired `AuthToken` and expired `Reservation`; poll boundedly until `AuthToken` is purged and re-check `Reservation` | Expired `AuthToken` is automatically deleted by MongoDB TTL monitor; expired `Reservation` remains persisted (`status: 'active'`) | Expired `AuthToken` purged cleanly within ~2s; expired `Reservation` remained persisted (`2064.09 ms`) | **PASS** |
| **INT-05A** | Transaction Commit | Inside a replica-set session (`withTransaction`), atomically increment `Ingredient.reservedStock`, create `Order`, `Reservation`, and `StockMovement('reserve')` | Transaction commits cleanly and all 4 related writes persist outside session | Verified `Ingredient.reservedStock === 2` and `Order`, `Reservation`, `StockMovement` persisted | **PASS** |
| **INT-05B** | Transaction Rollback | Inside a replica-set session, increment `Ingredient.reservedStock`, create `Order` and `StockMovement`, then throw `DELIBERATE_TRANSACTION_FAILURE` | Transaction aborts and rolls back every write completely | Verified `Ingredient.reservedStock` remained `2` and rolled-back `Order` and `StockMovement` were `null` | **PASS** |
| **INT-05C** | Atomic Concurrency & Stock Floor | Fire 10 concurrent reservations (`qty=1`) against an `Ingredient` with `availableStock=5, reservedStock=0` using `$expr` guard; attempt guarded over-consumption of `6` | Exactly 5 succeed, 5 return `null`; `reservedStock === 5 <= availableStock === 5`; over-consumption returns `null` and stock stays non-negative | Exactly `5` succeeded, `5` rejected; `availableStock=5`, `reservedStock=5`, `unreservedStock=0`; over-consume returned `null` | **PASS** |
| **INT-05D** | Concurrent Idempotency | Fire 2 concurrent `StockMovement.create()` calls with identical `idempotencyKey` | Exactly 1 succeeds, 1 fails with `E11000`, `countDocuments === 1` | Exactly `1` fulfilled, `1` rejected (`code: 11000`), `countDocuments === 1` (`INT-05A–D` total: `201.64 ms`) | **PASS** |

### 4.2 Offline Model Test Suite Re-Run (`npm run test:offline`)

| Test Case ID | Scope | Expected Result | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| **OFF-01..09** | All 9 suites in `server/tests/models.offline.test.js` | `9 pass / 0 fail`, zero warnings | `9 pass / 0 fail / 0 skipped`, `duration_ms: 2114.45`, zero warnings | **PASS** |

### 4.3 Live System Regression & Cleanup Verification

| Test Case ID | Verification Target | Expected Result | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| **REG-01** | `GET http://localhost:5000/` | HTTP `200` JSON | HTTP `200`, `{"success":true,"project":"PIZZA RUSH","version":"1.0.0","message":"PIZZA RUSH API is running!"}` | **PASS** |
| **REG-02** | `GET http://localhost:5000/api/health` | HTTP `200` JSON | HTTP `200`, `{"success":true,"status":"OK","service":"PIZZA RUSH API","uptime":1391,...}` | **PASS** |
| **REG-03** | `GET http://localhost:5000/api/ready` (Live Atlas) | HTTP `200`, `status: "READY"`, `ping: "ok"` | HTTP `200`, `{"success":true,"status":"READY","service":"PIZZA RUSH API","database":{"status":"connected","ping":"ok","latencyMs":85},...}` | **PASS** |
| **REG-04** | `GET http://localhost:5173/` (React Frontend) | HTTP `200` | HTTP `200` | **PASS** |
| **REG-05** | Temporary Resource & Service Hygiene | `0` leftover temp dirs; Windows `MongoDB` service unchanged | `LEFTOVER_TEMP_DIRS=0`; Windows `MongoDB` service status: `Running` | **PASS** |
| **REG-06** | Git Environment Security | `server/.env` & `node_modules/` ignored by Git | Confirmed via `git check-ignore -v` (`.gitignore:69:.env`) and `git status` (`server/.env` absent) | **PASS** |
| **ATLAS-CRUD** | Live Atlas CRUD / Index / Transaction writes | Explicitly prohibited in Step 08 | Intentionally not executed on live Atlas | **NOT TESTED** |

---

## 5. Summary Counts

- **Isolated Local Replica-Set Integration Suite (`models.integration.test.js`):** `5` test blocks covering **8** integration scenarios (`INT-01` through `INT-05D`) -> **8 PASS / 0 FAIL**
- **Offline Model Suite (`models.offline.test.js`):** **9 PASS / 0 FAIL**
- **Live Backend, Atlas Readiness, Frontend, Cleanup & Git Regressions:** **6 PASS / 0 FAIL**
- **Live Atlas Write Operations (`ATLAS-CRUD`):** **1 NOT TESTED** (intentionally excluded by Step 08 isolation policy)
- **Grand Total Tracked Checks:** **23 PASS / 0 FAIL / 1 NOT TESTED**

---

## 6. Defects Identified and Resolved

| Defect ID | Severity | Description | Resolution & Retest |
| :--- | :--- | :--- | :--- |
| **DEF-INT-01** | Low (Test Code) | Initial run of `server/tests/models.integration.test.js` used `{ new: true }` in `findByIdAndUpdate` / `findOneAndUpdate`, emitting Mongoose 9 deprecation warnings (`Use returnDocument: 'after' instead`). | Replaced `{ new: true }` with `{ returnDocument: 'after' }` throughout `models.integration.test.js`. Re-ran `npm run test:integration` -> **5 pass / 0 fail** with **zero warnings**. |

*(Zero schema or model defects were found across all 8 Mongoose models under live MongoDB `v8.3.7` CRUD, index, TTL, transaction, and concurrency verification.)*

---

## 7. Remaining Risks

1. **Atlas-Specific Write Latency & Retry Semantics:** While local replica-set transactions (`pizzaRushTestRS`) verified commit, rollback, and concurrency semantics, production/Atlas network latency and transient `TransientTransactionError` retries must still be handled via `session.withTransaction(...)` (which automatically retries transient errors) when implementing Phase 03–05 services.
2. **Atlas Index Deployment:** Indexes were intentionally created only in the isolated `pizza_rush_test_*` database; a controlled index-sync strategy will be needed when deploying collections onto MongoDB Atlas in subsequent phases.
3. **Reservation Sweeper Job Not Yet Implemented:** Confirmed that expired `Reservation` documents persist (no TTL); Phase 04/05 must implement the scheduled transactional sweeper to transition expired `active` reservations to `released` and decrement `Ingredient.reservedStock`.

---

## 8. Final QA Decision

### **GO**

All 8 Mongoose models have been verified end-to-end against a real isolated MongoDB `v8.3.7` replica set for CRUD persistence, relationships, server-side unique/partial/sparse/TTL index enforcement, reservation non-TTL persistence, multi-document transaction commit and rollback, atomic stock concurrency, and idempotency (**23 PASS / 0 FAIL / 1 NOT TESTED (live Atlas writes prohibited by scope)**), with zero warnings, clean resource teardown, and all live backend/Atlas/frontend/Git regressions passing. Approved to proceed to Phase 03 upon user confirmation.
