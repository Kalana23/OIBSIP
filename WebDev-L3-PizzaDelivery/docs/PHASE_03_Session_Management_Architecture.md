# PHASE 03 — STEP 13: Secure Session Management, Refresh Tokens & Logout Architecture

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)
- **Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)
- **Phase:** PHASE 03 — STEP 13: Secure Session Management, Refresh Tokens & Logout System
- **Architecture Style:** CommonJS Express 5 + Mongoose 9 + MongoDB Replica Set (`server/`)
- **Date:** 2026-12-24

---

## 1. Session Lifecycle & Architecture

PIZZA RUSH uses a **dual-token, server-tracked session architecture** combining short-lived stateless-verifiable access JWTs (`15m`) with server-side `AuthSession` records and rotating opaque refresh tokens delivered strictly in `HttpOnly` cookies:

```mermaid
stateDiagram-v2
    [*] --> Active : POST /api/auth/login (Tx: AuthSession + HttpOnly Cookie + Access JWT)
    Active --> Active : POST /api/auth/refresh (Tx: atomic rotate, extend idleExpiresAt, preserve expiresAt)
    Active --> Revoked : POST /api/auth/logout (current family only)
    Active --> Revoked : POST /api/auth/logout-all (all user families + cv++)
    Active --> Revoked : POST /api/auth/reset-password (all user families + cv++)
    Active --> Revoked : Reuse of consumed refresh token (committed family revocation before 401)
    Active --> Expired : idleExpiresAt (24h) or absolute expiresAt (7d) passed
    Revoked --> Purged : MongoDB TTL on cleanupAt (after absolute expiresAt)
    Expired --> Purged : MongoDB TTL on cleanupAt (after absolute expiresAt)
    Purged --> [*]
```

---

## 2. Database Model & Required Indexes (`server/models/AuthSession.js`)

| Field | Type | Purpose / Security Control |
| :--- | :--- | :--- |
| `user` | `ObjectId` (`ref: 'User'`) | Owning user account |
| `sessionId` | `String` (`unique`) | UUIDv4 bound to access JWT `sid` claim |
| `familyId` | `String` (indexed) | Token family identifier revoked as a unit on logout or token reuse |
| `credentialVersion` | `Number` (`>= 0`) | Bound to `User.credentialVersion` at login |
| `currentRefreshTokenHash` | `String` (`select: false`) | SHA-256 hash of active 32-byte opaque refresh token; `$unset` on revocation |
| `consumedRefreshTokenHashes` | `[String]` (`select: false`) | SHA-256 hashes of all rotated tokens retained for the entire session lifetime (`cleanupAt`) to detect replay |
| `rotationCount` | `Number` (`>= 0`) | Number of completed refresh rotations |
| `lastActivityAt` | `Date` | Updated on every successful rotation |
| `expiresAt` | `Date` | Immutable **absolute** session expiry (`7 days` default) |
| `idleExpiresAt` | `Date` | Sliding **idle** expiry (`24 hours` default, capped at `expiresAt`) |
| `cleanupAt` | `Date` | MongoDB TTL target (`expireAfterSeconds: 0`), set to absolute `expiresAt` |
| `revokedAt` / `revocationReason` | `Date` / `Enum` | `logout`, `logout_all`, `password_reset`, `token_reuse`, `account_inactive`, `admin_revoked` |
| `deviceMetadata` | `{ userAgent, ipHash }` | Optional sanitized metadata (truncated UA, SHA-256 IP hash) |

### Required Indexes (Not Provisioned on Live Atlas in Step 13)
- `{ sessionId: 1 }` (`unique: true`)
- `{ familyId: 1 }`
- `{ currentRefreshTokenHash: 1 }` (`unique: true`, `partialFilterExpression: { currentRefreshTokenHash: { $type: 'string' } }`)
- `{ consumedRefreshTokenHashes: 1 }` (multikey index for O(log n) reuse detection)
- `{ user: 1, revokedAt: 1, expiresAt: 1 }`
- `{ cleanupAt: 1 }` (`expireAfterSeconds: 0` TTL index)

---

## 3. Access & Refresh Token Workflows

### 3.1 Login (`POST /api/auth/login`)
- Protected by CSRF (`Origin` allowlist + `X-CSRF-Protection: 1`), `Cache-Control: no-store`, rate limiting, NoSQL filter, and strict Zod schema.
- Inside a MongoDB transaction, write-locks `User` verifying unchanged `passwordHash`, `credentialVersion`, `accountStatus: 'active'`, and `isEmailVerified: true` (blocking stale session creation during concurrent password reset or `logout-all`).
- Generates 32-byte opaque refresh token (`crypto.randomBytes(32)`), stores only `SHA-256(token)`, issues HS256 access JWT (`{ type: 'access', cv, sid }`, `15m`), sets refresh token ONLY in `HttpOnly` cookie, and returns `{ accessToken, tokenType: 'Bearer', expiresIn, user }` in JSON (never returning the refresh token in JSON).

### 3.2 Refresh Token Rotation & Reuse Detection (`POST /api/auth/refresh`)
- Reads refresh token strictly from cookie (`pizza_rush_rt`).
- **Explicit Expiration Checks:** Rejects sessions where `expiresAt <= now` or `idleExpiresAt <= now` regardless of TTL monitor lag.
- **Strict Reuse Detection:** If the presented hash appears in `consumedRefreshTokenHashes` (or a concurrent double-rotation loses the atomic `findOneAndUpdate` match and observes the hash in `consumedRefreshTokenHashes`), commits a dedicated transaction revoking the **entire `familyId`** (`revocationReason: 'token_reuse'`, `$unset: currentRefreshTokenHash`) **before** clearing the cookie and returning `401 TOKEN_REUSE_DETECTED`.
- **Single-Flight Frontend Requirement:** Because reuse detection is intentionally strict (no grace window), concurrent refresh calls across multiple browser tabs with the same refresh token will trigger family revocation. The future React frontend **must coordinate single-flight refresh requests across tabs** (e.g., Web Locks API `navigator.locks.request('pizza-rush-auth-refresh', ...)` or `BroadcastChannel` leader lock + memory-only access token sync).
- **Concurrency Safety:** Serializes against concurrent `logout-all` and `reset-password` via a `User` write-lock inside the rotation transaction, preserving the original absolute `expiresAt` and preventing session resurrection.

### 3.3 Logout (`POST /api/auth/logout`) & Logout All (`POST /api/auth/logout-all`)
- **`POST /api/auth/logout`:** Revokes ONLY the current session family (`revocationReason: 'logout'`), clears the refresh cookie with matching attributes, supports logout when the access JWT has expired as long as the matching refresh cookie is valid, rejects mismatched/cross-account credentials (`403 SESSION_OWNERSHIP_MISMATCH`), is idempotent on repeated calls (`200`), and leaves other independent device sessions active.
- **`POST /api/auth/logout-all`:** Requires active authenticated user (`authenticate`), atomically increments `User.credentialVersion` AND revokes all active `AuthSession` records for `req.user.id` inside a transaction, clears the refresh cookie, and isolates all other accounts.

### 3.4 Password Reset Integration (`POST /api/auth/reset-password`)
- Inside the existing Step 12 reset transaction, atomically increments `User.credentialVersion` AND revokes every active `AuthSession` belonging to the user (`revocationReason: 'password_reset'`, `$unset: currentRefreshTokenHash`), immediately invalidating all old access JWTs and all old refresh cookies while preserving the post-commit security notification email.

---

## 4. Cookie, CORS & CSRF Configuration

| Control | Configuration / Policy |
| :--- | :--- |
| **Refresh Cookie Attributes** | `HttpOnly=true`, `Secure=true` (default & mandatory in production), `SameSite=Strict`, host-only (no `Domain`), `Path=/api/auth`, `Max-Age` capped at `min(idleMs, remainingAbsoluteMs)` |
| **Loopback HTTP Dev Exception** | `Secure=false` is allowed **only** when `NODE_ENV !== 'production'`, `COOKIE_ALLOW_INSECURE_HTTP=true`, and every origin in `CORS_ALLOWED_ORIGINS` is loopback HTTP (`http://localhost:...` or `http://127.0.0.1:...`); fails closed otherwise |
| **Clear Cookie Attributes** | Clears using identical `HttpOnly`, `Secure`, `SameSite`, and `Path=/api/auth` attributes |
| **CORS Allowlist** | Exact origins from `CORS_ALLOWED_ORIGINS` (default `http://localhost:5173`), `credentials: true`, explicit `allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Protection']`; wildcards (`*`) rejected |
| **CSRF Defense** | Required on `/login`, `/refresh`, `/logout`, `/logout-all`: exact trusted `Origin` header (rejecting missing, untrusted, and `Origin: null`), matching `Referer` if present, AND required custom header `X-CSRF-Protection: 1` |
| **Response Caching** | `Cache-Control: no-store` and `Pragma: no-cache` applied to all `/api/auth/*` responses |

---

## 5. Deployment, Migration & Future Frontend Instructions

1. **Same-Site Deployment & Localhost Dev:**
   - In production, deploy frontend and backend under the same site over HTTPS (e.g., `https://pizzarush.example.com` and `https://api.pizzarush.example.com` or reverse-proxied under `/api`) so `SameSite=Strict` + `Secure=true` cookies flow cleanly.
   - In local development, `http://localhost:5173` and `http://localhost:5000` are same-site (`localhost`), so `SameSite=Strict` works across ports with `COOKIE_ALLOW_INSECURE_HTTP=true` in local dev only.
2. **Legacy Access JWT Compatibility:**
   - Access JWTs missing either `cv` or `sid` are rejected immediately with `401 TOKEN_INVALID`; clients must re-authenticate via `/api/auth/login`.
3. **Database Migration Before Enabling Live Auth:**
   - Explicitly sync indexes for `User`, `AuthToken`, and `AuthSession` on live Atlas before setting `AUTH_ENABLED=true`.
   - Backfill any pre-existing `User` records with `credentialVersion: 0` if missing.
4. **Future React Frontend Token Handling:**
   - Store the short-lived `accessToken` **in JavaScript memory only** (React state / in-memory store). **Never** store access or refresh tokens in `localStorage` or `sessionStorage`.
   - Send `credentials: 'include'` and `X-CSRF-Protection: 1` on `/login`, `/refresh`, `/logout`, and `/logout-all`.
   - On page reload, call `POST /api/auth/refresh` inside a single-flight cross-tab lock (`navigator.locks`) to hydrate a fresh in-memory access token.
