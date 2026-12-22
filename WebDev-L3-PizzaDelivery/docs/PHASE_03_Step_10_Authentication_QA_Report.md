# PHASE 03 — STEP 10: Authentication Foundation QA Report

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)
- **Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)
- **Phase:** PHASE 03 — STEP 10: Authentication Foundation
- **Project Directory:** `D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery`
- **Date:** 2026-12-22
- **Runtime Environment:** Windows (PowerShell 5.1), Node.js `v25.8.2`, Express `5.3.0`, Mongoose `9.13.6`, Local Isolated MongoDB `v8.3.7` Replica Set (`pizzaRushTestRS`)
- **QA Role:** Senior Authentication Architect, Application Security Engineer & QA Engineer

---

## 1. Files Created and Modified

### Created
- `server/app.js` — Express application factory (`createApp`) supporting dependency-injected models/authConfig for isolated HTTP testing.
- `server/config/auth.js` — Environment config loader and fail-closed validator (`AUTH_ENABLED`, `JWT_ACCESS_SECRET`, `JWT_ACCESS_EXPIRES_IN`, `JWT_ISSUER`, `JWT_AUDIENCE`).
- `server/utils/appError.js` — Structured operational HTTP error class.
- `server/utils/password.js` — Memory-hard `crypto.scrypt` hashing (`N=16384, r=8, p=1`), `crypto.timingSafeEqual` verification, and dummy hash timing mitigation.
- `server/utils/jwt.js` — HS256 JWT signing (minimal claims) and strict verification (`algorithms: ['HS256']`, `iss`, `aud`, `sub`, `type: 'access'`, `exp`).
- `server/utils/sanitize.js` — Safe user profile DTO serializer and secret/token log redaction utility.
- `server/validators/authValidators.js` — Strict Zod schemas (`registerSchema`, `loginSchema`) with `.strict()` mass-assignment rejection and strong password policy.
- `server/middleware/validateRequest.js` — Recursive NoSQL injection defense (`$`, `.`, Express 5 bracketed `[$...]`, prototype pollution keys) and Zod body validator.
- `server/middleware/rateLimiter.js` — `express-rate-limit` JSON `429` builders for registration and login.
- `server/middleware/authMiddleware.js` — `requireAuthEnabled`, `authenticate` (live DB account/status/verification/role lookup), and `authorizeRoles`.
- `server/middleware/errorHandler.js` — Centralized JSON `404`, `400`, `413`, and sanitized `500` error handler.
- `server/services/authService.js` — Registration (anti-enumeration generic response, no token for unverified accounts) and login business logic.
- `server/controllers/authController.js` — Thin HTTP controllers (`register`, `login`, `me`).
- `server/routes/authRoutes.js` — `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`.
- `server/tests/helpers/isolatedReplicaSet.js` — Reusable isolated local MongoDB `v8.3.7` temporary replica-set harness.
- `server/tests/auth.integration.test.js` — Automated end-to-end authentication, JWT, RBAC, rate-limit, and security integration test suite.
- `docs/PHASE_03_Authentication_Architecture.md` — Authentication architecture, contracts, and security specification.
- `docs/PHASE_03_Step_10_Authentication_QA_Report.md` — This QA verification report.

### Modified
- `server/config/db.js` — Added `autoCreate: false` and `autoIndex: false` to `DEFAULT_CONNECTION_OPTIONS` so live Atlas never silently creates collections or indexes.
- `server/server.js` — Refactored to consume `createApp()` from `server/app.js` while preserving startup, `connectDB()`, and graceful shutdown.
- `server/.env.example` — Added placeholder auth variables (`AUTH_ENABLED=false`, `JWT_ACCESS_SECRET`, `JWT_ACCESS_EXPIRES_IN=15m`, `JWT_ISSUER=pizza-rush`, `JWT_AUDIENCE=pizza-rush-api`).
- `server/package.json` & `server/package-lock.json` — Added essential auth dependencies and `"test:auth"` / updated `"test"` scripts.

*(Frontend files, `server/.env`, `.gitignore`, and live MongoDB Atlas data/indexes were left untouched.)*

---

## 2. Dependencies Added

| Package | Version | Purpose | Security Audit |
| :--- | :--- | :--- | :--- |
| `jsonwebtoken` | `^9.0.3` | HS256 JWT signing and strict claim verification | `0 vulnerabilities` |
| `zod` | `^4.6.7` | Strict schema input validation & unknown-field rejection | `0 vulnerabilities` |
| `express-rate-limit` | `^8.7.6` | Per-IP login & registration rate limiting (`HTTP 429`) | `0 vulnerabilities` |
| `node:crypto` *(built-in)* | Node `v25.8.2` | `scrypt` password hashing & `timingSafeEqual` verification | Zero external dependency |

---

## 3. Test Environment Isolation

- **Isolated Database:** `auth.integration.test.js` runs strictly inside the offline sandbox against a temporary local MongoDB `v8.3.7` replica set (`pizzaRushTestRS`) bound to `127.0.0.1` on an ephemeral port (`!= 27017`) with a unique `%TEMP%\pizza-rush-rs-test-*` directory and `pizza_rush_test_*` database.
- **Isolated HTTP App:** Uses `createApp()` bound to `127.0.0.1:0` (`http.createServer`) — never starts `server.js`, never loads `server/.env`, and keeps global `mongoose.connection.readyState === 0`.
- **Live Server Safeguard:** On the live backend (`http://localhost:5000`), `AUTH_ENABLED` defaults to `false`, causing `/api/auth/*` to fail closed with `HTTP 503 AUTH_DISABLED` while `GET /`, `GET /api/health`, and `GET /api/ready` stay `HTTP 200`.
- **Cleanup Verification:** `LEFTOVER_TEMP_DIRS=0` verified after all test suites completed.

---

## 4. Actual Test Execution Results

### 4.1 Authentication & Security Integration Suite (`npm run test:auth`) — `6` Test Blocks (`24` Distinct Scenarios)

| Test ID | Scenario Verified | Expected Result | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| **AUTH-01** | `AUTH_ENABLED=false` (default) on `/api/auth/register` while `/api/health` stays up | `GET /api/health` -> `200`; `POST /api/auth/register` -> `503 AUTH_DISABLED` | `200` and `503 AUTH_DISABLED` | **PASS** |
| **AUTH-02** | `AUTH_ENABLED=true` with weak/placeholder `JWT_ACCESS_SECRET` | Fail closed -> `503 AUTH_MISCONFIGURED` | `503 AUTH_MISCONFIGURED` | **PASS** |
| **AUTH-03** | `scrypt` password hashing & `timingSafeEqual` verification | Unique salts per hash; valid password matches; wrong/malformed fails | Verified unique `$scrypt$` hashes; valid `true`, wrong/malformed `false` | **PASS** |
| **AUTH-04** | Successful registration (`POST /api/auth/register`) | `202` generic message, no token; DB stores normalized email, `role: customer`, `isEmailVerified: false`, `$scrypt$` hash | Verified `202`, no `accessToken`, DB values & scrypt hash exact | **PASS** |
| **AUTH-05** | Duplicate email registration handling | Identical `202` generic message (anti-enumeration); `countDocuments === 1` | Identical message & status `202`; count remained `1` | **PASS** |
| **AUTH-06** | Invalid registration input (short name, bad email, weak password) | `400 VALIDATION_ERROR` with field errors | `400 VALIDATION_ERROR` (`>= 3` field errors) | **PASS** |
| **AUTH-07** | Admin role injection / mass assignment (`role: 'admin'`, `isEmailVerified: true`) | `400 VALIDATION_ERROR`; account not created | `400 VALIDATION_ERROR`; `User.findOne(...) === null` | **PASS** |
| **AUTH-08** | Unverified account login (`POST /api/auth/login`) | `403 EMAIL_NOT_VERIFIED`, no JWT issued | `403 EMAIL_NOT_VERIFIED`, no `accessToken` | **PASS** |
| **AUTH-09** | Verified active customer login (isolated DB fixture) | `200`, Bearer HS256 JWT (`15m` = `900s`, `iss`, `aud`, `sub`, `type: access`, zero PII/secrets), sanitized `user` without `passwordHash` | Verified `200`, all JWT claims exact, zero sensitive fields | **PASS** |
| **AUTH-10** | Incorrect password & unknown email login | Identical generic `401` (`Invalid email or password.`) | Both returned `401` with identical message | **PASS** |
| **AUTH-11** | Suspended & deactivated account login | `403 ACCOUNT_INACTIVE` | Both returned `403 ACCOUNT_INACTIVE` | **PASS** |
| **AUTH-12** | Protected profile (`GET /api/auth/me`) with valid Bearer JWT | `200`, sanitized profile, excludes `passwordHash` & `__v` | `200`, exact user profile, sensitive fields excluded | **PASS** |
| **AUTH-13** | Missing Authorization header | `401 TOKEN_MISSING` | `401 TOKEN_MISSING` | **PASS** |
| **AUTH-14** | Expired JWT rejection | `401 TOKEN_EXPIRED` | `401 TOKEN_EXPIRED` | **PASS** |
| **AUTH-15** | Invalid / tampered JWT signature rejection | `401 TOKEN_INVALID` | `401 TOKEN_INVALID` | **PASS** |
| **AUTH-16** | Incorrect `iss` and incorrect `aud` JWT rejection | `401` on both | `401` on both | **PASS** |
| **AUTH-17** | RBAC: Customer accessing customer-allowed resource | `200` (`role: 'customer'`) | `200` (`role: 'customer'`) | **PASS** |
| **AUTH-18** | RBAC: Customer accessing admin-only resource (even with spoofed `x-role: admin` header) | `403 FORBIDDEN` | `403 FORBIDDEN` | **PASS** |
| **AUTH-19** | RBAC: Isolated admin fixture accessing admin-only resource | `200` (`role: 'admin'`) | `200` (`role: 'admin'`) | **PASS** |
| **AUTH-20** | RBAC: Live DB role demotion & account suspension invalidates existing JWT immediately | Demoted admin -> `403`; suspended customer on `/api/auth/me` -> `403 ACCOUNT_INACTIVE` | Both immediately returned `403` | **PASS** |
| **AUTH-21** | NoSQL injection payload rejection (JSON body `$ne`/`$gt` & Express 5 query `?filter[$ne]=1`) | `400 UNSAFE_PAYLOAD` on both | `400 UNSAFE_PAYLOAD` on both *(after DEF-AUTH-02 fix)* | **PASS** |
| **AUTH-22** | Oversized JSON request body (`> 16kb`) | `413 PAYLOAD_TOO_LARGE` | `413 PAYLOAD_TOO_LARGE` | **PASS** |
| **AUTH-23** | Registration rate limiting | 3rd request over limit `2` returns `429 RATE_LIMITED` | `429 RATE_LIMITED` | **PASS** |
| **AUTH-24** | Login rate limiting | 3rd request over limit `2` returns `429 RATE_LIMITED` | `429 RATE_LIMITED` | **PASS** |

### 4.2 Existing Suite & Live System Regressions

| Test ID | Suite / Target | Expected Result | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| **REG-OFF** | `npm run test:offline` (`models.offline.test.js`) | `9 pass / 0 fail`, zero warnings | `9 pass / 0 fail` (`2572.04 ms`), zero warnings | **PASS** |
| **REG-DB** | `npm run test:integration` (`models.integration.test.js`) | `5 pass / 0 fail`, zero warnings | `5 pass / 0 fail` (`10246.67 ms`), zero warnings | **PASS** |
| **REG-API-1** | `GET http://localhost:5000/` | `HTTP 200` | `HTTP 200` | **PASS** |
| **REG-API-2** | `GET http://localhost:5000/api/health` | `HTTP 200` | `HTTP 200` | **PASS** |
| **REG-API-3** | `GET http://localhost:5000/api/ready` (Live Atlas) | `HTTP 200`, `ping: "ok"` | `HTTP 200`, `status: "READY"`, `latencyMs: 51` | **PASS** |
| **REG-AUTH-LIVE** | `POST http://localhost:5000/api/auth/login` (default `AUTH_ENABLED=false`) | `HTTP 503 AUTH_DISABLED` | `HTTP 503 AUTH_DISABLED` | **PASS** |
| **REG-FE** | `GET http://localhost:5173/` (React Frontend) | `HTTP 200` | `HTTP 200` | **PASS** |
| **REG-GIT** | Git `.gitignore` protection for `server/.env` & `node_modules/` | Ignored; absent from `git status` | Verified via `git check-ignore -v` & `git status` | **PASS** |
| **LIVE-ATLAS-AUTH** | Live Atlas authentication writes (`AUTH_ENABLED=true` against Atlas) | Explicitly disabled/deferred until Step 11 & live index rollout | Intentionally not executed against Atlas | **NOT TESTED** |

### Summary Counts
- **Authentication Foundation Scenarios (`AUTH-01`–`AUTH-24`):** **24 PASS / 0 FAIL**
- **Existing Offline & DB Integration Suites + Live Regressions:** **8 PASS / 0 FAIL**
- **Live Atlas Auth Writes (`LIVE-ATLAS-AUTH`):** **1 NOT TESTED** (intentionally deferred per Step 10 scope)
- **Grand Total Tracked Checks:** **32 PASS / 0 FAIL / 1 NOT TESTED**

---

## 5. Defects Identified and Resolved

| Defect ID | Severity | Description | Resolution & Retest |
| :--- | :--- | :--- | :--- |
| **DEF-AUTH-01** | Low | Default import `require('express-rate-limit')` emitted `WRN_ERL_DEPRECATED_DEFAULT_EXPORT` deprecation warning in `express-rate-limit@8.7.6`. | Switched to named import `const { rateLimit } = require('express-rate-limit')` in `server/middleware/rateLimiter.js`. Re-ran all suites -> **zero warnings**. |
| **DEF-AUTH-02** | Medium (Security) | Under Express 5's default `simple` query parser, `?filter[$ne]=1` parses as key `'filter[$ne]'` rather than nested `$ne`, causing `containsUnsafeMongoKeys` (which only checked `key.startsWith('$')`) to miss bracketed query-string Mongo operators. | Added `/\[\$/.test(key)` check in `server/middleware/validateRequest.js`. Retested `GET /api/auth/me?filter[$ne]=1` -> returned `400 UNSAFE_PAYLOAD` (**PASS**). |

---

## 6. Remaining Limitations (Planned for Subsequent Steps)

1. **Email Verification Delivery Not Yet Implemented (Step 11):** Newly registered users default to `isEmailVerified: false` and cannot sign in until Step 11 implements verification token issuance, email delivery, and verification consumption.
2. **Password Reset & Refresh Tokens Deferred:** Password reset, refresh-token rotation, and explicit logout/revocation endpoints are intentionally out of Step 10 scope.
3. **Live Auth Feature-Gated (`AUTH_ENABLED=false`):** Authentication remains disabled on the live Atlas-connected server until live database indexes are explicitly provisioned and Step 11 email verification is completed.
4. **Admin Provisioning Deferred:** No default or hardcoded admin exists; controlled admin provisioning will be introduced in a subsequent step.

---

## 7. Final QA Recommendation

### **GO**

The authentication and RBAC foundation is cleanly layered, fail-closed by default on the live server, thoroughly verified in an isolated replica-set environment (**32 PASS / 0 FAIL / 1 NOT TESTED** with zero warnings and zero npm vulnerabilities), and leaves all existing backend, MongoDB Atlas, frontend, and Git protections intact. Approved to proceed to **PHASE 03 — STEP 11 (Email Verification & Password Reset)** upon user confirmation.
