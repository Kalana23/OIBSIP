# PHASE 03 — STEP 12: Forgot Password & Reset Password QA Report

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)
- **Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)
- **Phase:** PHASE 03 — STEP 12: Forgot Password & Reset Password System
- **Project Directory:** `D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery`
- **Date:** 2026-12-24
- **Runtime Environment:** Windows (PowerShell 5.1), Node.js `v25.8.2`, Express `5.3.0`, Mongoose `9.13.6`, Nodemailer `10.6.11`, Local Isolated MongoDB `v8.3.7` Replica Set (`pizzaRushTestRS`)
- **QA Role:** Senior Authentication Architect, Security Engineer, Database Engineer & QA Engineer

---

## 1. Files Created and Modified

### Created
- `server/templates/resetPassword.template.js` — Branded responsive HTML-escaped + plain-text password reset email (`Reset your PIZZA RUSH password`, `#token=...` URL fragment).
- `server/templates/passwordChanged.template.js` — Branded responsive HTML-escaped + plain-text password-changed security notification (`Your PIZZA RUSH password has been changed`, zero credentials).
- `server/utils/emailDispatcher.js` — Bounded asynchronous email dispatcher (`maxConcurrent: 5`, `maxQueue: 50`, `timeoutMs: 15000`, sanitized error logging, deterministic `drain()`).
- `server/tests/passwordReset.integration.test.js` — Automated isolated replica-set integration suite (`npm run test:password-reset`).
- `docs/PHASE_03_Password_Reset_Architecture.md` — Architecture, API contracts, token lifecycle, migration notes, and security documentation.
- `docs/PHASE_03_Step_12_Password_Reset_QA_Report.md` — This QA report.

### Modified
- `server/models/User.js` — Added `credentialVersion` (integer `>= 0`, default `0`) and `passwordChangedAt` (`Date`, default `null`).
- `server/utils/jwt.js` — Bound required `cv` (`credentialVersion`) claim into signed HS256 JWTs and rejected legacy/malformed tokens missing `cv` (`401 TOKEN_INVALID`).
- `server/middleware/authMiddleware.js` — Enforced live `payload.cv === user.credentialVersion` check in `authenticate` (`401 TOKEN_REVOKED`).
- `server/config/email.js` & `server/.env.example` — Added validated `PASSWORD_RESET_EXPIRES_MINUTES=15` and `PASSWORD_RESET_COOLDOWN_SECONDS=60` defaults.
- `server/services/emailService.js` — Added `buildPasswordResetLink()`, `sendPasswordResetEmail()`, and `sendPasswordChangedEmail()`.
- `server/validators/authValidators.js` — Added strict `forgotPasswordSchema` and `resetPasswordSchema` (reusing hardened `strongPasswordSchema`).
- `server/middleware/rateLimiter.js` — Added `forgotPasswordLimiter` and `resetPasswordLimiter`.
- `server/services/authService.js` — Implemented `requestPasswordReset()` and `resetPassword()`, added concurrent login/reset race protection in `loginUser()`, and wired bounded async email dispatch.
- `server/controllers/authController.js`, `server/routes/authRoutes.js`, `server/app.js` — Wired `POST /api/auth/forgot-password` and `POST /api/auth/reset-password`.
- `server/package.json` — Added `"test:password-reset"` and included it in `"test"` (zero new dependencies installed).

*(No frontend files, `server/.env`, `.gitignore`, or live MongoDB Atlas collections/documents/indexes were modified. Nothing was committed or pushed.)*

---

## 2. Automated Password Reset Integration Results (`npm run test:password-reset`)

All tests executed inside the offline sandbox against an isolated temporary MongoDB `v8.3.7` replica set with an injected in-memory email transport (`0` real emails sent, `0` Atlas connections, `LEFTOVER_TEMP_DIRS=0`).

| Test ID | Scenario Verified | Expected Result | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| **PR-01** | Disabled auth safeguard (`AUTH_ENABLED=false`) on `/forgot-password` & `/reset-password` | Both fail closed with `503 AUTH_DISABLED` | Both returned `503 AUTH_DISABLED` | **PASS** |
| **PR-02** | Valid `POST /api/auth/forgot-password` for active verified user | Generic `202`, SHA-256 hashed `AuthToken` (`purpose: password_reset`, `15m`), raw token absent from DB & response, branded email (`Reset your PIZZA RUSH password`) with trusted `FRONTEND_URL` `/reset-password#token=...` ignoring spoofed `Host` header, HTML escaped | All assertions passed | **PASS** |
| **PR-03** | Account enumeration resistance (unknown email, unverified, suspended, deactivated) | Identical generic `202` message, `0` emails sent, `0` tokens issued, accounts never locked | All 4 returned identical `202` and sent `0` emails | **PASS** |
| **PR-04** | Password policy validation on `POST /api/auth/reset-password` | Weak password rejected (`400 VALIDATION_ERROR`), token stays unconsumed | `400 VALIDATION_ERROR`, `usedAt === null` | **PASS** |
| **PR-05** | Expired, invalid, and wrong-purpose (`email_verification`) reset tokens | Rejected with `400 INVALID_RESET_TOKEN` | All 3 rejected with `400 INVALID_RESET_TOKEN` | **PASS** |
| **PR-06** | Successful password reset & no automatic authentication | `200`, no `accessToken` returned, `credentialVersion` incremented (`0 -> 1`), `role` (`admin`) & `isEmailVerified: true` preserved, token consumed (`usedAt` set) | All DB & response assertions passed | **PASS** |
| **PR-07** | Token replay prevention | Reusing consumed reset token fails (`400 INVALID_RESET_TOKEN`) | Returned `400 INVALID_RESET_TOKEN` | **PASS** |
| **PR-08** | Old password rejected & new password login succeeds | Old password -> `401`; new password -> `200` with JWT bound to `cv: 1` | Verified `401` for old, `200` (`cv: 1`) for new | **PASS** |
| **PR-09** | Previous JWT (`cv: 0`) invalidation & legacy JWT (missing `cv`) rejection | Old JWT -> `401 TOKEN_REVOKED`; legacy JWT -> `401 TOKEN_INVALID`; new JWT (`cv: 1`) -> `200` | Verified `401 TOKEN_REVOKED`, `401 TOKEN_INVALID`, and `200` for new JWT | **PASS** |
| **PR-10** | Password-changed security notification | Sent only after successful reset with subject `Your PIZZA RUSH password has been changed` and zero passwords/tokens | Verified subject, branding, and zero secrets/passwords | **PASS** |
| **PR-11** | Cooldown, previous unused token invalidation, per-account hourly cap, and non-locking behavior | Cooldown suppresses duplicate sends; post-cooldown invalidates prior token; hourly cap (`2`) suppresses excess without locking account | All cooldown, replacement, cap, and `accountStatus === 'active'` assertions passed | **PASS** |
| **PR-12** | Concurrent `forgot-password` (3 parallel requests) & concurrent `reset-password` consumption (2 parallel requests) | Concurrent forgot sends strictly `1` email; concurrent reset yields `[200, 400/409]` and `credentialVersion === 1` with `0` unused tokens left | Strictly `1` email sent; strictly `1` reset succeeded | **PASS** |
| **PR-13** | Per-IP rate limiting on `/forgot-password` & `/reset-password` | 3rd request over limit `2` returns `429 RATE_LIMITED` | Both endpoints returned `429 RATE_LIMITED` | **PASS** |
| **PR-14** | Transaction rollback on deliberate mid-transaction failure | `500`, `passwordHash` & `credentialVersion` unchanged, token unconsumed, `0` notifications sent | Full rollback verified across `User`, `AuthToken`, and `0` emails | **PASS** |
| **PR-15** | Email transport failure resilience | Failed reset email returns generic `202` without locking account; failed password-changed notification never rolls back committed password reset (`200`, `cv: 1`, new login works) | Verified both failure paths gracefully | **PASS** |
| **PR-16** | Concurrent login vs. password-reset race protection | Password reset committing while login validates old password causes login to reject (`401`, no JWT issued) | Stale login returned `401` with no `accessToken` | **PASS** |
| **PR-17** | NoSQL injection rejection on `/forgot-password` & `/reset-password` | `$ne` / `$gt` operator payloads rejected with `400 UNSAFE_PAYLOAD` | Both rejected with `400 UNSAFE_PAYLOAD` | **PASS** |

---

## 3. Full Regression Suites & Live System Verification

| Test ID | Target | Expected Result | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| **REG-OFF** | `npm run test:offline` | `9 pass / 0 fail`, zero warnings | **9 pass / 0 fail** (`2472.37 ms`), zero warnings | **PASS** |
| **REG-DB** | `npm run test:integration` | `5 pass / 0 fail`, zero warnings | **5 pass / 0 fail** (`11304.43 ms`), zero warnings | **PASS** |
| **REG-AUTH** | `npm run test:auth` | `6 pass / 0 fail`, zero warnings | **6 pass / 0 fail** (`22019.58 ms`), zero warnings | **PASS** |
| **REG-EMAIL** | `npm run test:email` | `5 pass / 0 fail`, zero warnings | **5 pass / 0 fail** (`26974.62 ms`), zero warnings | **PASS** |
| **REG-SMTP** | `npm run test:smtp` | `4 pass / 0 fail`, zero warnings | **4 pass / 0 fail** (`561.28 ms`), zero warnings | **PASS** |
| **REG-PR** | `npm run test:password-reset` | `5 pass / 0 fail`, zero warnings, `LEFTOVER_TEMP_DIRS=0` | **5 pass / 0 fail** (`26769.40 ms`), zero warnings, `LEFTOVER_TEMP_DIRS=0` | **PASS** |
| **REG-LIVE-API** | `GET /`, `GET /api/health`, `GET /api/ready` (Atlas) | All `HTTP 200` | `200`, `200`, `200` (`status: "READY"`, Atlas `ping: "ok"`, `latencyMs: 101`) | **PASS** |
| **REG-LIVE-GATE** | `POST http://localhost:5000/api/auth/forgot-password` & flags | `503 AUTH_DISABLED`; `AUTH_ENABLED=false`, `EMAIL_ENABLED=false` | `503 AUTH_DISABLED`; `{"authEnabled":false,"emailEnabled":false}` | **PASS** |
| **REG-FE** | `GET http://localhost:5173/` (React Frontend) | `HTTP 200` | `HTTP 200` | **PASS** |
| **REG-GIT** | Git `.gitignore` protection (`server/.env`, `node_modules/`) | Excluded by `.gitignore` | Confirmed `.gitignore:69:.env`, `.gitignore:41:node_modules/` | **PASS** |
| **LIVE-RESET-EMAIL** | Live password reset & password-changed SMTP email delivery | Explicitly prohibited in Step 12 (simulated in-memory only) | Intentionally not executed | **NOT TESTED** |
| **LIVE-ATLAS-AUTH** | Live Atlas authentication & password reset writes (`AUTH_ENABLED=true`) | Explicitly prohibited in Step 12 (auth disabled on live server) | Intentionally not executed on Atlas | **NOT TESTED** |

### Summary Counts
- **Password Reset Scenarios (`PR-01`–`PR-17`):** **17 PASS / 0 FAIL**
- **Full Regression Suites & Live System Checks (`REG-*`):** **10 PASS / 0 FAIL** (`34` passing automated Node test blocks across all 6 suites, `0` warnings)
- **Live External Delivery & Live Atlas Writes:** **2 NOT TESTED** (`LIVE-RESET-EMAIL`, `LIVE-ATLAS-AUTH`)
- **Grand Total Tracked Checks:** **27 PASS / 0 FAIL / 2 NOT TESTED**

---

## 4. Defects & Resolutions

- **None:** All 6 automated suites (`34` test blocks) and all live regression checks passed on the first run with zero failures, zero deprecation warnings, and zero leftover temporary directories.

---

## 5. Remaining Risks & Limitations

1. **Live Password Reset Email Delivery (`LIVE-RESET-EMAIL` — NOT TESTED):** Reset and password-changed templates were verified only via the injected in-memory transport; real inbox rendering and spam-folder placement remain untested until authorized live SMTP delivery is enabled.
2. **Live Atlas Auth Writes & Migration (`LIVE-ATLAS-AUTH` — NOT TESTED):** Before enabling `AUTH_ENABLED=true` on live Atlas, collections/indexes must be explicitly synced and any pre-existing `User` documents backfilled with `credentialVersion: 0`.
3. **Async Email Dispatch Retry Limitation:** Because `forgot-password` uses bounded in-memory async dispatch to prevent timing-based account enumeration, transient SMTP outages are not persisted across restarts; affected users can request a new reset email after the 60-second cooldown.
4. **Refresh Tokens & Frontend UI Pending:** Refresh-token rotation/logout and the React `/reset-password` fragment-clearing page are deferred to upcoming steps.

---

## 6. Final QA Recommendation

### **GO**

The Forgot Password, Reset Password, `credentialVersion`-based JWT session invalidation, bounded async email dispatch, and security notification flows are cleanly implemented with zero new dependencies and verified across all **27 PASS / 0 FAIL / 2 NOT TESTED** checks (**34 / 34** automated test blocks across all 6 suites with `0` warnings) while preserving `AUTH_ENABLED=false`, `EMAIL_ENABLED=false`, live Atlas readiness (`HTTP 200`), and frontend availability. Approved to proceed to **STEP 13** upon developer approval.
