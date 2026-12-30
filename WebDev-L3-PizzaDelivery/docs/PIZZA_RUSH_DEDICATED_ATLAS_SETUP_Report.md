# PIZZA RUSH — DEDICATED MONGODB ATLAS PROJECT SETUP REPORT

**Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)  
**Internship:** Oasis Infobyte OIBSIP — Level 03: Advanced Full-Stack Development  
**Last Updated:** 2026-12-30  
**Current Phase Status:** **PHASE 03 COMPLETE & SIGNED OFF — STAGES 1–5 PASSED (`10/10` STAGE 5 LIVE CLOUD EMAIL QA + `5/5` STAGE 3 CLOUD AUTH QA USER-CONFIRMED; SCOPED CLEANUP VERIFIED; `dev:atlas` RESTORED WITH `EMAIL_ENABLED=false`)**

---

## 1. Dedicated MongoDB Atlas Project & Cluster Configuration

Created via authenticated Chrome DevTools session strictly on `https://cloud.mongodb.com/` (zero paid features activated, zero modifications to existing projects):

| Property | Configured Value |
| :--- | :--- |
| **MongoDB Atlas Account** | `<atlas-account-owner-email>` *(redacted for Git privacy)* |
| **Existing Organization** | `<developer-atlas-org>` (`<atlas-org-id>`) |
| **Untouched Existing Project** | `Project 0` (`Cluster0` — completely unmodified) |
| **New Dedicated Project Name** | `PIZZA RUSH` (Project ID: `<atlas-project-id>`) |
| **New Dedicated Cluster Name** | `PizzaRushCluster` |
| **Cluster Tier** | **M0 FREE** (`$0/hour`, 512 MB storage, Shared RAM/vCPU) |
| **Cloud Provider & Region** | **AWS / Singapore (`ap-southeast-1`)** |
| **MongoDB Version & Topology** | MongoDB `8.0.40`, 3-node Replica Set (`ACTIVE`) |
| **Preload Sample Dataset** | **Disabled** |
| **Paid Features / Backups / Auto-Scaling** | **Disabled / Inactive** |
| **Sanitized SRV Cluster Hostname** | `pizzarushcluster.9hsb7kf.mongodb.net` |
| **Target Application Database** | `pizza_rush` |

---

## 2. Security Configuration & Credential Remediation Status

### Network Access (IP Access List)
- **Allowed Entry:** `<developer-public-ip>/32` — Description: `"PIZZA RUSH dev IP"` (single current developer public IPv4 only; redacted for Git privacy).
- **Unrestricted Access (`0.0.0.0/0`):** **NOT PRESENT**.
- **Transport Security:** TLS enabled (`TLSv1.3` verified across all 3 shards with `rejectUnauthorized: true`).

### Database Access (Least-Privilege Application User)
- **Username:** `pizza_rush_app` (active in MongoDB Atlas).
- **Authentication Method:** Password (SCRAM).
- **Verified Scoped Privileges (`connectionStatus`):** Exact single role `[{ role: "readWrite", db: "pizza_rush" }]` (`0` Built-in Roles — no `atlasAdmin`, no `readWriteAnyDatabase`, no cross-database privileges).
- **Local Configuration Status:** Credentials are stored locally in Git-ignored `server/.env.atlas` and verified via authenticated read-only checks.

### Credential Hygiene & Remediation Status
- No database passwords, password hashes, JWT secrets, SMTP credentials, or complete connection URIs are stored in Git-tracked files, scripts, or this report.
- Verified via `git check-ignore -v` and `git ls-files`:
  - `server/.env` → **IGNORED** (`.gitignore:72`, untouched: `AUTH_ENABLED=false`, `EMAIL_ENABLED=false`, `TRACKED_SECRET_FILES=0`)
  - `server/.env.atlas` → **IGNORED** (`.gitignore:73`, `TRACKED_SECRET_FILES=0`)
  - `server/.env.atlas.example` → **TRACKED** (`.gitignore:75`, placeholders only)
  - `server/.local-dev-db/` → **IGNORED** (`.gitignore:69`, preserved locally)
- **Remediation Note:** Because browser automation session recordings and local machine history existed during setup, if any credential was ever displayed on screen or captured in a local browser recording artifact, rotating the `pizza_rush_app` password in Atlas Database Access, updating `server/.env.atlas`, and purging local session recordings is recommended as standard credential hygiene.

---

## 3. Database Architecture (Provisioned on `PizzaRushCluster` / `pizza_rush`)

Stage 1 controlled provisioning (`node scripts/provisionAllSchema.js --apply`) completed on `2026-12-30` with `0` conflicts and `autoCreate=false` / `autoIndex=false` preserved:

- **Provisioned Collections:** **`9 / 9`**
- **Application-Defined Indexes:** **`27 / 27`**
- **Automatic `_id_` Indexes:** **`9 / 9`**
- **Total Verified Indexes:** **`36 / 36`**

| # | Mongoose Model | Collection Name | Application-Defined Indexes | Post-Stage-2 Docs | Special Invariants |
| :-: | :--- | :--- | :--- | :-: | :--- |
| 1 | `User` | `users` | `email_1` (unique), `role_1_accountStatus_1` | **1** | `passwordHash` `select: false`, `credentialVersion` |
| 2 | `AuthToken` | `authtokens` | `tokenHash_1` (unique), `user_1_purpose_1_usedAt_1`, `expiresAt_1` (TTL `0s`) | 0 | SHA-256 hashes only |
| 3 | `AuthSession` | `authsessions` | `sessionId_1` (unique), `familyId_1`, `currentRefreshTokenHash_1` (unique partial `$type: string`), `consumedRefreshTokenHashes_1`, `user_1_revokedAt_1_expiresAt_1`, `cleanupAt_1` (TTL `0s`) | 0 | Reuse family revocation |
| 4 | `Pizza` | `pizzas` | `name_1` (unique), `isActive_1_basePrice_1` | 0 | Integer minor-unit `basePrice` (`INR`) |
| 5 | `Ingredient` | `ingredients` | `name_1_category_1` (unique), `category_1_isActive_1`, `stockAlertState_1_isActive_1` | 0 | 5 categories, `reservedStock <= availableStock` |
| 6 | `Order` | `orders` | `orderNumber_1` (unique, sparse), `customer_1_createdAt_-1`, `fulfillmentStatus_1_paymentStatus_1_createdAt_-1` | 0 | Unpaid order cannot confirm |
| 7 | `Payment` | `payments` | `gateway_1_gatewayOrderId_1` (unique), `gateway_1_gatewayPaymentId_1` (unique partial `$type: string`), `order_1_createdAt_-1` | 0 | Zero card/CVV fields |
| 8 | `Reservation` | `reservations` | `order_1` (unique), `status_1_expiresAt_1` | 0 | **Verified `reservationHasTtl: false`** |
| 9 | `StockMovement` | `stockmovements` | `idempotencyKey_1` (unique), `ingredient_1_createdAt_-1`, `order_1_movementType_1` | 0 | Immutable ledger |

---

## 4. DNS Diagnosis & Verified Authenticated Atlas Connectivity (`npm run atlas:check`)

- **Root Cause of `querySrv ECONNREFUSED`:** On Windows, when the active adapter advertises only an IPv6 link-local DNS server without an IPv4 DNS server, Node's `c-ares` resolver (`dns.getServers()`) defaults to `['127.0.0.1']`, causing `dns.resolveSrv()` to fail with `ECONNREFUSED`.
- **Application-Scoped Solution (Zero OS Network Changes):** `ensureSrvDnsResolvers()` in `server/config/db.js` configures process-local resolvers (`1.1.1.1, 8.8.8.8`) when `dns.getServers()` is loopback-only and a `mongodb+srv://` URI is used.
- **Verified Live Results Against `PizzaRushCluster`:**
  - `clusterHost`: `pizzarushcluster.9hsb7kf.mongodb.net` (`fallbackToLocalBlocked: true`)
  - SRV Shards Resolved: `3 / 3` (`ac-1z5nf4f-shard-00-00/01/02.9hsb7kf.mongodb.net:27017`)
  - TLS Validation: `TLSv1.3`, `authorized: true` on all 3 shards (`181–683 ms`)
  - Authenticated Read-Only Ping (`pizza_rush_app`): **`pingOk: true`** (`66–91 ms`), `database: pizza_rush`, `topology: replicaSet`, `transactionsSupported: true`, `scopedReadWritePizzaRushOnly: true`

---

## 5. Stage 2 — Scoped Customer Account Migration Results (Completed `2026-12-30`)

Executed via reusable script `server/scripts/migrateCustomerToAtlas.js` (default `--dry-run`, explicit `--apply`):

- **Source:** `127.0.0.1:27028/pizza_rush_local_dev` (started without resetting data; preserved completely untouched: `5` local users before and after).
- **Target:** `pizzarushcluster.9hsb7kf.mongodb.net` → `pizza_rush.users`.
- **Migrated Account (Exact Single Document via Replica-Set Transaction — PII redacted for Git privacy):**
  - `_id`: `<redacted-objectid>` (preserved identically)
  - `fullName`: `<redacted-customer-name>`
  - `email`: `<redacted-customer-email>`
  - `role`: `customer`
  - `accountStatus`: `active`
  - `isEmailVerified`: `true` (`emailVerifiedAt: 2026-12-28T10:21:05.275Z`)
  - `credentialVersion`: `0`
  - Original `createdAt` (`2026-12-28T05:42:26.679Z`) and `updatedAt` (`2026-12-28T10:23:32.103Z`): **preserved identically**
  - Existing `scrypt` password hash (`N=32768, r=8, p=3, keylen=64`): **validated internally and verified identical via constant-time comparison (`passwordHashMatchesSource: true`) without rehashing or printing any hash value**
- **Strict Exclusions Verified:**
  - `4` synthetic/other local users excluded
  - `2` local `authsessions` excluded (`pizza_rush.authsessions = 0`)
  - `0` `authtokens` migrated (`pizza_rush.authtokens = 0`)
  - All `8` non-`users` Atlas collections verified at **`0` documents**
- **Idempotency Verified:** Post-migration `npm run db:migrate:customer:dry-run` returned `status: PASS`, `appliedWrites: false`, `migrationState: ALREADY_MIGRATED_IDENTICAL`, `duplicateEmailCount: 1`.

---

## 6. Four Separate Environment Profiles (No Silent Cloud-to-Local Fallback)

| # | Environment Mode | Command (`server/`) | Database Target | Email Behavior |
| :-: | :--- | :--- | :--- | :--- |
| 1 | **Local Development Mode** | `npm run dev:auth` | Local persistent RS `127.0.0.1:27028/pizza_rush_local_dev` | Local browser capture mailbox (`http://localhost:5000/dev/mailbox`, zero real emails) |
| 2 | **Local Development + Gmail Mode** | `npm run dev:auth:gmail` | Local persistent RS `127.0.0.1:27028/pizza_rush_local_dev` | Guarded real Gmail SMTP (`smtp.gmail.com:465`, single-recipient + quota guard) |
| 3 | **Dedicated Atlas Cloud Mode** *(Active Default Cloud Profile)* | `npm run dev:atlas` | Dedicated Atlas `pizzarushcluster.9hsb7kf.mongodb.net/pizza_rush` via `server/.env.atlas` (**no local fallback; isolated cloud JWT in `server/.env.atlas.jwt`**) | **DISABLED** (`EMAIL_ENABLED=false`, zero real SMTP sends) |
| 4 | **Dedicated Atlas Cloud + Gmail Mode** *(Explicit Opt-In, Non-Delivery Verified)* | `npm run dev:atlas:gmail`<br>(Verify-only: `npm run dev:atlas:gmail:verify`) | Same dedicated Atlas `pizzarushcluster.9hsb7kf.mongodb.net/pizza_rush` (**no local fallback; isolated cloud JWT**) | **ENABLED** (`smtp.gmail.com:465`, strict TLS `rejectUnauthorized=true`, `FRONTEND_URL=http://localhost:5173`, startup `verify()` required) |

---

## 7. Complete QA Verification Matrix

| Check | Status | Details |
| :--- | :---: | :--- |
| Dedicated Atlas project `PIZZA RUSH` & M0 FREE `PizzaRushCluster` (AWS Singapore) | **PASS** | Active (`MongoDB 8.0.40`, 3-node RS, `$0/hour`, Sample Data OFF); `Project 0`/`Cluster0` untouched |
| Network Access current IP only (`0.0.0.0/0` absent) | **PASS** | `<developer-public-ip>/32` only |
| Scoped DB user `pizza_rush_app` (`readWrite@pizza_rush` only) | **PASS** | Verified via `connectionStatus`: exact single role `[{ role: "readWrite", db: "pizza_rush" }]` |
| Application-scoped SRV DNS + `TLSv1.3` + authenticated ping (`npm run atlas:check`) | **PASS** | `3/3` shards `TLSv1.3` `authorized: true`; `pingOk: true` (`66–91 ms`) |
| Stage 1 — Controlled 9-collection / 36-index schema provisioning (`--apply`) | **PASS** | `9/9` collections, `27/27` app indexes, `9/9` `_id_` indexes, `36/36` total, `reservationHasTtl: false`, `0` conflicts |
| Stage 2 — Preflight dry-run (`npm run db:migrate:customer:dry-run`) | **PASS** | `migrationState: READY_TO_INSERT`, `scrypt` params validated, `0` conflicts |
| Stage 2 — Transactional customer migration (`--apply`) | **PASS** | `appliedWrites: true`, `transactionCommitted: true`, `migrationState: MIGRATED_COMMITTED` |
| Stage 2 — Post-migration verification & idempotency | **PASS** | `users: 1`, all other 8 collections `0`, `passwordHashMatchesSource: true`, `preservedTimestampsMatch: true`, `collectionsCount: 9`, `totalIndexes: 36`, re-run `ALREADY_MIGRATED_IDENTICAL` |
| Local persistent database (`pizza_rush_local_dev`) preserved | **PASS** | `5` local users preserved untouched (`localPreservedUntouched: true`) |
| Git ignore & secret protection | **PASS** | `.env`, `.env.atlas`, `.local-dev-db/` ignored; `TRACKED_SECRET_FILES=0` |
| Stage 3 — Dedicated Atlas Cloud Backend (`npm run dev:atlas`) startup & live readiness | **PASS** | Bound strictly to loopback `127.0.0.1:5000`; `GET /api/health` -> `OK`; `GET /api/ready` -> `READY` (`database.name: pizza_rush`, `mode: dedicated-atlas-cloud`, `clusterHost: pizzarushcluster.9hsb7kf.mongodb.net`, `latencyMs: 74`); frontend `http://localhost:5173/` -> `HTTP 200` |
| Stage 3 — Auth, CSRF, fail-closed fallback & cloud JWT isolation | **PASS** | `GET /api/auth/me` (unauth) -> `401 TOKEN_MISSING`; `POST /api/auth/login` (no CSRF) -> `403 CSRF_HEADER_REQUIRED`; `POST /api/auth/login` (invalid creds) -> `401 INVALID_CREDENTIALS`; local/wrong-cluster/wrong-DB URIs rejected; cloud `.env.atlas.jwt` verified distinct from local `jwt.secret` and Git-ignored |
| Stage 3 — Post-runtime schema & record integrity | **PASS** | `9/9` collections, `36/36` indexes intact, `users: 1`, all other `8` collections `0`, `conflicts: 0`, zero unexpected records created |
| Stage 3 — Isolated regression suites (zero writes to `PizzaRushCluster`) | **PASS** | Frontend `oxlint` (`0` warnings/errors, `46` files), `vitest` (`18/18 PASS`), `vite build` (`559 ms`); Backend `npm test` (`47/47 PASS` across `9` isolated suites) |
| Stage 3 — Manual cloud authentication QA (user-confirmed) | **PASS (5/5 User-Confirmed)** | 1. Customer login (`PASS`), 2. Verified customer profile (`PASS`), 3. Browser refresh & session persistence (`PASS`), 4. Customer logout (`PASS`), 5. Protected-route enforcement after logout (`PASS`) |
| Stage 4 — Non-delivery Gmail SMTP handshake (`npm run smtp:smoke`) | **PASS** | `smtp.gmail.com:465`, `secure: true`, `tlsRejectUnauthorized: true`, `TLSv1.2+`, `verify.ok: true` (`1320 ms`), `emailSent: false` |
| Stage 4 — Dedicated Atlas Cloud + Gmail verify-only (`npm run dev:atlas:gmail:verify`) | **PASS** | `pizzarushcluster.9hsb7kf.mongodb.net/pizza_rush`, `pingOk: true` (`80 ms`), `scopedReadWritePizzaRushOnly: true`, `collectionsVerified: 9`, `fallbackToLocalBlocked: true`, `smtpVerified: true` (`1248 ms`), `frontendUrl: http://localhost:5173`, `emailSent: false`, `appliedWrites: false` |
| Stage 4 — Atlas data integrity & legitimate session audit (read-only) | **PASS** | `9/9` collections, `36/36` indexes (`9` `_id_` + `27` app), `reservationHasTtl: false`, `users: 1` (verified active customer), `authsessions: 1` (`revoked: 1` from completed Stage 3 manual QA logout — preserved untouched), all other `7` collections `0` |
| Stage 4 — Full isolated regression suites (zero live Atlas writes, zero real emails) | **PASS** | Backend `npm test`: **`50 / 50 PASS`** across **`10`** suites (includes `atlasCloudProfile.test.js`); Frontend `oxlint`: **`0`** warnings/errors (`46` files), `vitest`: **`18 / 18 PASS`**, `vite build`: **`PASS`** (`798 ms`) |
| Stage 5 — Guarded Cloud Gmail SMTP delivery (`pizzarush.notifications+atlasqa@gmail.com`) | **PASS (2/2 Sent, 1 Blocked by 2-Email Cap)** | Email 1 (`Verify your PIZZA RUSH account`, `2026-12-30T17:17:06.422Z`, `messageId: <redacted-gmail-message-id>`, `accepted: 1`); Email 2 (`Reset your PIZZA RUSH password`, `2026-12-30T17:20:06.039Z`, `messageId: <redacted-gmail-message-id>`, `accepted: 1`); 3rd async notification cleanly blocked by `maxEmails=2` guardrail (`remainingQuota: 0`, `blockedAttempts: 1`) |
| Stage 5 — Live Cloud Registration & Password Reset Manual QA (user-confirmed) | **PASS (10/10 User-Confirmed)** | Both real emails received; registration, unverified rejection, Gmail verification, single-use verify-token rejection, dashboard login, forgot-password, Gmail reset, single-use reset-token rejection, previous session revocation (`credentialVersion: 0 -> 1`), old-password rejection, new-password login & logout all confirmed **PASS** |
| Stage 5 — Narrowly scoped QA account cleanup (`<redacted-qa-objectid>`) | **PASS** | Deleted strictly by QA `_id` + alias email: `deletedUsers: 1`, `deletedAuthTokens: 2`, `deletedAuthSessions: 2`, `qaRemainingCount: 0`. Post-cleanup Atlas integrity restored to exact pre-QA baseline: `9/9` collections, `36/36` indexes, `reservationHasTtl: false`, `users: 1` (verified real customer intact), `authsessions: 1` (revoked Stage 3 session intact), all other `7` collections `0` |
| Stage 5 — Default cloud backend restoration (`npm run dev:atlas`, `EMAIL_ENABLED=false`) & final regression | **PASS** | `GET /api/health` -> `OK`, `GET /api/ready` -> `READY` (`pizza_rush`, `pizzarushcluster.9hsb7kf.mongodb.net`), `GET /api/atlas/gmail-status` -> `404` (`EMAIL_ENABLED=false` confirmed), `GET /api/auth/me` -> `401 TOKEN_MISSING`, `POST /api/auth/login` (no CSRF) -> `403 CSRF_HEADER_REQUIRED`, frontend `http://localhost:5173/` -> `200`; final backend `npm test`: **`50/50 PASS`**, frontend `oxlint`: **`0` issues**, `vitest`: **`18/18 PASS`**, `vite build`: **`PASS`** (`745 ms`); `TRACKED_SECRET_FILES=0`, `LOCAL_DEV_DB_INTACT=True` |

---

## 8. Active Running Servers, Startup Commands & Rollback Procedure

### Currently Running Loopback Servers
- **Frontend (Vite `8.4.5`, loopback `localhost:5173`):** http://localhost:5173/ (`HTTP 200`)
- **Backend (`npm run dev:atlas`, loopback `127.0.0.1:5000`, Dedicated Atlas Cloud Mode):**
  - API Root: http://localhost:5000/
  - Health: http://localhost:5000/api/health (`status: OK`)
  - Readiness: http://localhost:5000/api/ready (`status: READY`, `pizza_rush` on `pizzarushcluster.9hsb7kf.mongodb.net`)

### Startup Commands (Four Separate Environments)
```powershell
# 1. Dedicated Atlas Cloud Mode — Email Disabled (currently active on port 5000)
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
npm run dev:atlas

# 2. Dedicated Atlas Cloud + Gmail SMTP Mode — Explicit Opt-In (strict TLS verify at startup)
# Verify-only (zero emails sent): npm run dev:atlas:gmail:verify
# Live server (after approval):   npm run dev:atlas:gmail

# 3. Local Development Mode (local persistent pizza_rush_local_dev + browser capture mailbox)
# npm run dev:auth

# 4. Local Development + Guarded Gmail Mode (local persistent pizza_rush_local_dev + guarded Gmail SMTP)
# npm run dev:auth:gmail

# Frontend (loopback only, port 5173)
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\client
npm run dev -- --host localhost
```

### Safe Rollback Procedures
- **Disable Cloud Email Immediately (Keep Cloud DB):** Stop `npm run dev:atlas:gmail` and start `npm run dev:atlas` (`EMAIL_ENABLED=false`).
- **Rollback Back to Local Persistent Database:** Stop `npm run dev:atlas` / `dev:atlas:gmail` on port `5000` and start `npm run dev:auth` (or `npm run dev:auth:gmail`). Local development immediately resumes against `127.0.0.1:27028/pizza_rush_local_dev` with its isolated local JWT signing key (`server/.local-dev-db/jwt.secret`) and untouched local user records, without modifying Atlas data or `server/.env`.

---

## 9. Phase 03 Final Completion Status & Next Approval Gate

1. **PHASE 03 — COMPLETE & SIGNED OFF:** Dedicated MongoDB Atlas project (`PIZZA RUSH`) & M0 FREE `PizzaRushCluster`, Stage 1 Schema Provisioning (`9/9` collections, `36/36` indexes), Stage 2 Scoped Customer Migration, Stage 3 Dedicated Atlas Cloud Backend Activation + `5/5` User-Confirmed Manual Cloud Auth QA, Stage 4 Dedicated Atlas Cloud Gmail SMTP Integration, and **Stage 5 Controlled Live Cloud Email QA (`10/10` User-Confirmed + `2/2` Real Gmail Deliveries + Scoped Cleanup + `dev:atlas` Restored + `50/50` Backend & `18/18` Frontend Regression)** are all **100% PASSED**.
2. **Privacy Sanitization Note:** Personal emails, Atlas account/org/project IDs, developer public IPv4, MongoDB document ObjectIds, and Gmail message IDs have been redacted from this Git-tracked report while an unredacted private archive copy is preserved outside the Git repository.
3. **Awaiting Explicit Developer Approval Before Proceeding To:**
   - GitHub push of the local Phase 03 checkpoint commit.
   - **Phase 04** development (Real Pizza Catalog, Inventory & Interactive Custom Pizza Builder per `docs/PHASE_04_Catalog_Inventory_Builder_Implementation_Plan.md`).
   - Any public deployment.
