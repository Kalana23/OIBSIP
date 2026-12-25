# PHASE 03 — STEP 14B & 14C: Safe MongoDB Atlas Migration & Controlled Live Activation Plan

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)
- **Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)
- **Target Database:** MongoDB Atlas `pizza_rush` (MongoDB `8.0.40`, Replica Set, `readWrite@pizza_rush`)
- **Prepared In:** PHASE 03 — STEP 14A (Strictly Read-Only Planning; **NOT EXECUTED**)
- **Date:** 2026-12-24
- **Approval Gate:** **Requires explicit developer approval before executing STEP 14B or STEP 14C.**

---

## 1. STEP 14B — Safe, Idempotent Provisioning & Migration Plan

### 1.1 Exact Target Scope
- **Target Database:** `pizza_rush` ONLY (verified via explicit guard `db.databaseName === 'pizza_rush'`; refuse to run against any other database).
- **Target Collections (Phase 03 Authentication Scope ONLY):**
  1. `users` (`server/models/User.js`)
  2. `authtokens` (`server/models/AuthToken.js`)
  3. `authsessions` (`server/models/AuthSession.js`)
- *(Out of Step 14B Scope: Domain collections `ingredients`, `pizzas`, `orders`, `payments`, `stockmovements`, and `reservations` will be provisioned in Phase 04/05 when business services are activated.)*

### 1.2 Pre-Change Backup & Recovery Strategy
- **Current Atlas State (Verified in Step 14A):** `pizza_rush` contains **`0` collections, `0` documents, and `0` indexes**.
- **Pre-Provisioning Check:** Before creating any collection or index in Step 14B, the migration script MUST re-run a read-only preflight verifying:
  - Connected DB is `pizza_rush`, `replicaSet` topology, `autoCreate: false`, `autoIndex: false`.
  - Document counts for `users`, `authtokens`, and `authsessions` are re-verified; if any unexpected pre-existing data is detected (`count > 0`), abort immediately unless a manual snapshot/backup (`mongodump` or Atlas Cloud Backup snapshot) has been confirmed by the developer.
- **M0 / Shared Tier Recovery Note:** Free M0 clusters do not include continuous Atlas Cloud Backups; for future non-empty migrations, capture a logical snapshot via `mongodump --uri=<redacted> --db=pizza_rush --archive=...` (stored outside the Git repository) prior to applying schema/index changes.

### 1.3 Additive, Idempotent Collection & Index Provisioning Approach
> **Strict Prohibition:** NEVER execute `syncIndexes()` blindly (which drops unmanaged indexes) and NEVER run destructive `dropCollection()` / `dropIndex()` operations automatically.

Step 14B will provide an explicit, standalone, idempotent provisioning script (`server/scripts/provisionAuthSchema.js`, supporting `--dry-run` default and `--apply` explicit flag) that executes strictly additive steps:

1. **Step 1 — Explicit Collection Creation (Idempotent):**
   - Check `db.listCollections({ name }).toArray()` for each of `users`, `authtokens`, `authsessions`.
   - Call `await db.createCollection(name)` ONLY if the collection does not exist. (Required so MongoDB multi-document transactions never rely on implicit collection creation with `autoCreate: false`.)
2. **Step 2 — Explicit Index Creation (Exact Keys & Options, Additive Only):**
   - Before each `createIndex(keys, options)`, compare against existing `collection.listIndexes()`:
     - If `EXISTS_AND_MATCHES`: skip (idempotent).
     - If `OPTIONS_MISMATCH` or `NAME_CONFLICT`: **abort immediately** and report manual review required (never auto-drop).
     - If `MISSING`: call `collection.createIndex(keys, options)` explicitly.

| Collection | Index Name | Exact Key Specification | Exact Index Options | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `users` | `email_1` | `{ email: 1 }` | `{ unique: true }` | Unique normalized email enforcement |
| `users` | `role_1_accountStatus_1` | `{ role: 1, accountStatus: 1 }` | `{}` | Role & active account lookups |
| `authtokens` | `tokenHash_1` | `{ tokenHash: 1 }` | `{ unique: true }` | Unique SHA-256 verification/reset token lookup |
| `authtokens` | `user_1_purpose_1_usedAt_1` | `{ user: 1, purpose: 1, usedAt: 1 }` | `{}` | Per-user token invalidation & cooldown lookup |
| `authtokens` | `expiresAt_1` | `{ expiresAt: 1 }` | `{ expireAfterSeconds: 0 }` | TTL purge of expired verification/reset tokens |
| `authsessions` | `sessionId_1` | `{ sessionId: 1 }` | `{ unique: true }` | Unique session ID bound to JWT `sid` |
| `authsessions` | `familyId_1` | `{ familyId: 1 }` | `{}` | Entire token-family revocation on logout/reuse |
| `authsessions` | `currentRefreshTokenHash_1` | `{ currentRefreshTokenHash: 1 }` | `{ unique: true, partialFilterExpression: { currentRefreshTokenHash: { $type: 'string' } } }` | Unique active refresh token hash while permitting `$unset` on revocation |
| `authsessions` | `consumedRefreshTokenHashes_1` | `{ consumedRefreshTokenHashes: 1 }` | `{}` | Multikey lookup for refresh-token reuse detection |
| `authsessions` | `user_1_revokedAt_1_expiresAt_1` | `{ user: 1, revokedAt: 1, expiresAt: 1 }` | `{}` | Active session queries & `logout-all` / `reset-password` bulk revocation |
| `authsessions` | `cleanupAt_1` | `{ cleanupAt: 1 }` | `{ expireAfterSeconds: 0 }` | TTL cleanup after absolute 7-day session expiry |

### 1.4 Data Migration Assessment
- **Existing Data Count (Step 14A Verified):** `0` documents in `users`, `0` in `authtokens`, `0` in `authsessions`.
- **Duplicate Data Blockers:** `0`.
- **TTL Immediate Deletion Impact:** `0` documents affected.
- **Required Data Backfill:** **None** on the current empty database. *(If any pre-existing `users` documents are ever introduced before Step 14B, backfill only missing `credentialVersion: 0` and `passwordChangedAt: null` without altering roles, verification flags, passwords, or account statuses.)*

### 1.5 Post-Provisioning Verification, Partial Failure Handling & Rollback
- **Post-Provisioning Verification:** Immediately re-run the read-only index comparison verifying all **3** collections exist and all **11** indexes report `EXISTS_AND_MATCHES` with exact `unique`, `partialFilterExpression`, and `expireAfterSeconds` attributes.
- **Partial Failure Handling:** Because creation is additive and idempotent, if a transient Atlas network error interrupts after creating 6 of 11 indexes, re-running `--apply` skips the 6 matching indexes and creates only the remaining 5.
- **Abort & Rollback Plan:**
  - Keep `AUTH_ENABLED=false` and `EMAIL_ENABLED=false` throughout Step 14B so no live traffic hits partially provisioned collections.
  - If an unexpected `OPTIONS_MISMATCH` or `NAME_CONFLICT` occurs, abort cleanly with non-zero exit code without dropping any index.
  - If rollback is ever requested on an empty newly provisioned auth schema (verified `0` documents across all 3 collections), drop only the specific newly created empty collections/indexes explicitly under developer confirmation—never automatically.

---

## 2. Activation Pre-Flight Checklist (Before Enabling Live Auth in Step 14C)

- [ ] Developer approves Step 14B provisioning plan and executes `provisionAuthSchema.js --dry-run` followed by `--apply`.
- [ ] All 3 auth collections (`users`, `authtokens`, `authsessions`) and all 11 indexes verified `EXISTS_AND_MATCHES` on Atlas.
- [ ] Developer generates a cryptographically random 64-byte hex `JWT_ACCESS_SECRET` (`node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"`) and sets it privately in `server/.env` (never committed or logged).
- [ ] Dedicated staging database OR explicitly developer-approved development `pizza_rush` database confirmed.
- [ ] Approved test inbox confirmed (e.g., `pizzarush.notifications@gmail.com` or developer-approved `+tag` alias—never real customer emails).
- [ ] Temporary local HTTP cookie override confirmed ONLY for loopback testing: `COOKIE_ALLOW_INSECURE_HTTP=true` with `NODE_ENV=development` and `CORS_ALLOWED_ORIGINS=http://localhost:5173`.
- [ ] `AUTH_ENABLED=false` and `EMAIL_ENABLED=false` restoration planned immediately after Step 14C verification concludes.

---

## 3. STEP 14C — Controlled Live End-to-End Test Plan (Do Not Execute Yet)

### 3.1 Temporary Local Test Environment Configuration (Manual Developer Override in `server/.env`)
```env
NODE_ENV=development
AUTH_ENABLED=true
EMAIL_ENABLED=true
JWT_ACCESS_SECRET=<cryptographically-random-64-byte-hex>
JWT_ACCESS_EXPIRES_IN=15m
JWT_ISSUER=pizza-rush
JWT_AUDIENCE=pizza-rush-api
SESSION_ABSOLUTE_DAYS=7
SESSION_IDLE_HOURS=24
REFRESH_COOKIE_NAME=pizza_rush_rt
REFRESH_COOKIE_SAMESITE=strict
COOKIE_ALLOW_INSECURE_HTTP=true
CORS_ALLOWED_ORIGINS=http://localhost:5173
```
*(All existing SMTP & Atlas settings remain preserved; `COOKIE_ALLOW_INSECURE_HTTP=true` must NEVER be used in production HTTPS.)*

### 3.2 Controlled Live Test Sequence (Developer-Approved Test Account Only)
Use a single clearly tagged fictional account (e.g., `pizzarush.notifications+qa14c@gmail.com`) and include `Origin: http://localhost:5173` and `X-CSRF-Protection: 1` on cookie-authenticated endpoints:

1. **Registration & Real Verification Email Delivery:**
   - `POST /api/auth/register` -> expect `HTTP 202`, generic message, no JWT.
   - Confirm real email **`Verify your PIZZA RUSH account`** arrives in the approved test inbox containing `/verify-email#token=<rawToken>`.
2. **Pre-Verification Login Rejection:**
   - `POST /api/auth/login` -> expect `HTTP 403 EMAIL_NOT_VERIFIED`.
3. **Password-Bound Email Verification:**
   - `POST /api/auth/verify-email` with wrong password -> expect `HTTP 401 INVALID_CREDENTIALS`.
   - `POST /api/auth/verify-email` with `{ token, password }` -> expect `HTTP 200`, no JWT.
   - Replay same token -> expect `HTTP 400 INVALID_VERIFICATION_TOKEN`.
4. **Verified Customer Login & Session Cookie Verification:**
   - `POST /api/auth/login` -> expect `HTTP 200`, `accessToken` in JSON, `pizza_rush_rt` in `Set-Cookie` (`HttpOnly`, `SameSite=Strict`, `Path=/api/auth`, host-only), `Cache-Control: no-store`, refresh token absent from JSON body.
5. **Protected Profile & RBAC Check:**
   - `GET /api/auth/me` with `Authorization: Bearer <accessToken>` -> expect `HTTP 200` with sanitized customer profile (`role: "customer"`, no `passwordHash`).
   - Confirm customer cannot elevate role or access admin-only resources (`403`).
6. **Refresh Token Rotation:**
   - `POST /api/auth/refresh` with `Cookie: pizza_rush_rt=<rt1>` -> expect `HTTP 200`, new `accessToken`, rotated `pizza_rush_rt=<rt2>`.
7. **Logout & Logout-All:**
   - Open a second independent session via `POST /api/auth/login` (`rtB`).
   - `POST /api/auth/logout` on Session 1 (`rt2`) -> expect `HTTP 200`, cleared cookie, Session 1 rejected (`401`), Session 2 (`rtB`) still valid (`200`).
   - `POST /api/auth/logout-all` using Session 2 -> expect `HTTP 200`, Session 2 immediately rejected (`401`).
8. **Forgot Password & Real Password Reset Email:**
   - `POST /api/auth/forgot-password` -> expect `HTTP 202`.
   - Confirm real email **`Reset your PIZZA RUSH password`** arrives with `/reset-password#token=<resetToken>`.
9. **Password Reset, Session Invalidation & Security Notification:**
   - Log in with old password to capture an active session (`oldAccess`, `oldRt`).
   - `POST /api/auth/reset-password` with `{ token: resetToken, newPassword }` -> expect `HTTP 200`, no JWT.
   - Confirm real email **`Your PIZZA RUSH password has been changed`** arrives with zero passwords/tokens.
   - Verify `oldAccess` and `oldRt` are rejected (`401`), old password fails login (`401`), and new password succeeds (`200`).
10. **Scoped Test Data Cleanup & Flag Restoration:**
    - Delete ONLY the approved test user (`pizzarush.notifications+qa14c@gmail.com`) and its linked `authtokens` and `authsessions` records by exact `_id` / `user` reference (zero broad deletes!).
    - Restore `AUTH_ENABLED=false`, `EMAIL_ENABLED=false`, and `COOKIE_ALLOW_INSECURE_HTTP=false` in `server/.env`, restart the backend, and verify `POST /api/auth/login` returns `HTTP 503 AUTH_DISABLED` while `GET /api/ready` stays `HTTP 200 READY`.
