# PHASE 03 — STEP 12: Forgot Password & Reset Password Architecture

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)
- **Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)
- **Phase:** PHASE 03 — STEP 12: Forgot Password & Reset Password System
- **Date:** 2026-12-24

---

## 1. Implementation Architecture

Step 12 extends the existing CommonJS Express 5 + Mongoose 9 authentication layer without adding any new npm dependencies:

- **Schema Extension (`server/models/User.js`):**
  - `credentialVersion` (`Number`, integer `>= 0`, default `0`) — monotonically incremented atomically on every successful password reset to invalidate all previously issued access JWTs.
  - `passwordChangedAt` (`Date`, default `null`) — UTC timestamp of the last password change.
- **JWT Binding & Legacy Token Rejection (`server/utils/jwt.js` & `server/middleware/authMiddleware.js`):**
  - `signAccessToken(userId, authConfig, { credentialVersion })` binds `cv: credentialVersion` into the minimal HS256 JWT payload (`{ type: 'access', cv }`, plus `sub`, `iss`, `aud`, `jti`, `iat`, `exp`).
  - `verifyAccessToken()` strictly requires `Number.isInteger(decoded.cv) && decoded.cv >= 0`, rejecting any legacy token missing `cv` with `401 TOKEN_INVALID`.
  - `authenticate` compares `payload.cv` against the live DB `user.credentialVersion` on every protected request, rejecting stale sessions immediately with `401 TOKEN_REVOKED`.
- **Bounded Asynchronous Email Dispatcher (`server/utils/emailDispatcher.js`):**
  - Enforces bounded concurrency (`maxConcurrent: 5`), bounded queue size (`maxQueue: 50`), and per-dispatch timeout (`timeoutMs: 15000`), catching and redacting all delivery errors so HTTP `202` responses keep uniform timing and never produce unhandled rejections.
- **Email Templates & Service (`server/templates/resetPassword.template.js`, `server/templates/passwordChanged.template.js`, `server/services/emailService.js`):**
  - Reuses existing Nodemailer transport (strict TLS `rejectUnauthorized: true`, `minVersion: TLSv1.2`, `requireTLS` for STARTTLS) and injected in-memory test transport.
  - Builds password reset links solely from trusted configured `FRONTEND_URL` using URL fragments (`/reset-password#token=...`), never from incoming HTTP `Host` headers.
- **API Endpoints (`server/routes/authRoutes.js`, `server/controllers/authController.js`, `server/services/authService.js`):**
  - `POST /api/auth/forgot-password`
  - `POST /api/auth/reset-password`

---

## 2. Token Lifecycle & Concurrency Controls

```mermaid
stateDiagram-v2
    [*] --> Issued : POST /forgot-password (Active + Verified User, Tx)
    Issued --> Consumed : POST /reset-password (Tx: consume token + update password + cv++)
    Issued --> Superseded : Subsequent POST /forgot-password after 60s cooldown
    Issued --> Expired : 15-minute expiresAt elapsed
    Expired --> Purged : MongoDB TTL Monitor (expireAfterSeconds: 0)
    Consumed --> [*]
    Superseded --> [*]
    Purged --> [*]
```

- **Entropy & Storage:** `crypto.randomBytes(32).toString('hex')` (256-bit raw token); only `SHA-256(rawToken)` is stored in `AuthToken.tokenHash` (`purpose: 'password_reset'`, default `15` minutes expiry). Raw tokens never appear in DB documents, API responses, or logs.
- **Anti-Enumeration & Non-Locking Rate Controls (`POST /api/auth/forgot-password`):**
  - Always returns identical generic `HTTP 202` for valid-format emails (unknown, unverified, suspended, deactivated, cooldown-suppressed, or hourly-capped).
  - Never locks or suspends a user's account due to repeated reset requests.
  - Serializes concurrent requests via a transaction write-lock on the `User` document, enforcing both per-account cooldown (`PASSWORD_RESET_COOLDOWN_SECONDS=60`) and an hourly issuance cap (`5/hour`) while invalidating prior unused `password_reset` tokens before inserting one replacement token.
- **Atomic Reset & Concurrent Login/Reset Race Defense:**
  - `resetPassword` hashes `newPassword` with OWASP `scrypt` (`N=32768, r=8, p=3`) outside the transaction, then inside a MongoDB Replica Set transaction atomically:
    1. Consumes the single-use `password_reset` token (`usedAt: null`, `expiresAt > txNow`).
    2. Re-verifies `accountStatus: 'active'`, `isEmailVerified: true`, unchanged `passwordHash`, and matching `credentialVersion`, updating `passwordHash`, `passwordChangedAt`, and `credentialVersion + 1` (preserving `role` and `isEmailVerified`).
    3. Invalidates all other unused `password_reset` tokens for the account.
  - `loginUser` re-verifies `passwordHash` and `credentialVersion` after `scrypt` completes before issuing a JWT bound to `validatedCredentialVersion`, eliminating the window where a concurrent password reset during login's `scrypt` work could yield a valid token for an old password.

---

## 3. API Contracts

### `POST /api/auth/forgot-password`
- **Request:** `{ "email": "customer@example.com" }` (strict schema; rejects extra fields & NoSQL operators)
- **Rate Limits:** Per-IP (`5` req / 15 min -> `429 RATE_LIMITED`), per-account cooldown (`60s`), per-account hourly cap (`5/hr`).
- **Response (`202 Accepted`):**
  ```json
  {
    "success": true,
    "message": "If an active, verified account matches that email address, password reset instructions have been sent."
  }
  ```

### `POST /api/auth/reset-password`
- **Request:** `{ "token": "<raw-reset-token>", "newPassword": "NewStrongPassword!1" }` (strict schema; enforces strong password policy)
- **Rate Limit:** Per-IP (`10` req / 15 min -> `429 RATE_LIMITED`).
- **Success Response (`200 OK` — never issues a JWT or auto-authenticates):**
  ```json
  {
    "success": true,
    "message": "Password has been reset successfully. Please sign in with your new password."
  }
  ```
- **Error Responses:**
  - `400 VALIDATION_ERROR` / `UNSAFE_PAYLOAD` — Weak password, unexpected fields, or NoSQL operators.
  - `400 INVALID_RESET_TOKEN` — Invalid, expired, already used, superseded, or wrong-purpose token.
  - `403 ACCOUNT_INACTIVE` / `EMAIL_NOT_VERIFIED` — Account is inactive or unverified.
  - `409 ACCOUNT_STATE_CHANGED` — Account state or `credentialVersion` changed concurrently during reset.
  - `429 RATE_LIMITED` — Per-IP rate limit exceeded.
  - `503 AUTH_DISABLED` / `AUTH_MISCONFIGURED` — Auth disabled or invalid configuration.

---

## 4. Email Templates, Fragment Security & Delivery Limitations

- **Password Reset Email (`server/templates/resetPassword.template.js`):** Subject `Reset your PIZZA RUSH password`; branded HTML + plain-text; HTML-escaped `fullName`; 15-minute expiry; security warning; link `${FRONTEND_URL}/reset-password#token=<rawToken>`.
- **Password Changed Notification (`server/templates/passwordChanged.template.js`):** Subject `Your PIZZA RUSH password has been changed`; sent **only after** commit succeeds; zero passwords/tokens; delivery failure is logged sanitized and never rolls back the committed password reset.
- **Future React Frontend Fragment Handling Obligation:**
  - The `/reset-password` route must read the token from `window.location.hash`, immediately remove `#token=...` from browser history via `window.history.replaceState(null, '', window.location.pathname)`, never auto-submit on `GET`, and submit `{ token, newPassword }` via `POST /api/auth/reset-password`.
- **Delivery Failure & Retry Limitations (Bounded Async Dispatch):**
  - Because `forgot-password` dispatches email asynchronously after committing the token to prevent timing-based account enumeration, a transient SMTP failure does not alter the HTTP `202` response. There is no persistent background retry queue in Step 12; if an email fails to deliver, the user can safely request a replacement token once the 60-second cooldown expires.

---

## 5. Database Migration & Legacy Compatibility

1. **Existing `User` Documents Without `credentialVersion`:**
   - Mongoose defaults `credentialVersion` to `0` on read, and internal atomic filters match `{ $in: [0, null] }` when `expectedVersion === 0`.
   - Before enabling `AUTH_ENABLED=true` on a live database with pre-existing users, run a non-destructive backfill:
     `db.users.updateMany({ credentialVersion: { $exists: false } }, { $set: { credentialVersion: 0, passwordChangedAt: null } })`.
2. **Legacy Access JWTs Missing `cv` Claim:**
   - Rejected immediately with `401 TOKEN_INVALID`; users simply sign in again to obtain a `cv`-bound token.
3. **Environment Variables (`server/.env.example`):**
   - `PASSWORD_RESET_EXPIRES_MINUTES=15` (bounds `5..120`)
   - `PASSWORD_RESET_COOLDOWN_SECONDS=60` (bounds `1..3600`)
   - Normal backend retains `AUTH_ENABLED=false` and `EMAIL_ENABLED=false`.
