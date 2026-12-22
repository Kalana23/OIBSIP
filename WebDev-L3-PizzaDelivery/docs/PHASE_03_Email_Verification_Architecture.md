# PHASE 03 — STEP 11: Email Verification Architecture

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)
- **Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)
- **Phase:** PHASE 03 — STEP 11: Email Verification System
- **Date:** 2026-12-22

---

## 1. Architecture & Security Design Principles

1. **Zero Plaintext Tokens at Rest or in Logs:**
   - Raw verification tokens are generated via `crypto.randomBytes(32).toString('hex')` (256 bits of entropy).
   - Only `SHA-256(rawToken)` is stored in `AuthToken.tokenHash` (`select: false`, stripped from JSON).
   - Raw tokens are never returned in API responses and are redacted (`#token=[REDACTED]`) from any error log.
2. **Anti-Pre-Hijacking Verification (`POST` + Original Password Proof):**
   - Verification uses `POST /api/auth/verify-email` requiring `{ token, password }` rather than a `GET` link click.
   - Prevents automated corporate email security scanners from activating accounts and prevents an attacker from pre-registering a victim's email and hijacking the account if the victim clicks a link without knowing the registration password.
   - No JWT is issued automatically after verification; the customer must sign in via `POST /api/auth/login`.
3. **URL Fragment Token Transport (`#token=...`):**
   - Verification links are built exclusively from the trusted configured `FRONTEND_URL` (ignoring incoming HTTP `Host` headers):
     `${FRONTEND_URL}/verify-email#token=<rawToken>`
   - Because URL fragments are never sent over HTTP to web servers or reverse proxies, tokens do not leak into server access logs or `Referer` headers.
   - **Frontend Requirement (Upcoming UI Phase):** The React `/verify-email` page MUST read `window.location.hash`, immediately clear the fragment from browser history via `window.history.replaceState(null, '', window.location.pathname)`, prompt the user for their registration password, and submit `{ token, password }` via `POST /api/auth/verify-email`.
4. **Transactional Consistency & Out-of-Transaction Email Delivery:**
   - Creating the `User` and `AuthToken` during registration happens atomically inside a MongoDB Replica Set transaction; if token persistence fails, the `User` creation rolls back completely.
   - Email delivery executes **strictly outside** the retriable transaction so MongoDB transaction retries never trigger duplicate emails.
   - If SMTP delivery fails after registration commits, the account stays unverified (`isEmailVerified: false`) and the user can securely trigger `POST /api/auth/resend-verification`.

---

## 2. Token Lifecycle & Concurrency Controls

```mermaid
stateDiagram-v2
    [*] --> Issued : Register / Resend (MongoDB Tx)
    Issued --> Consumed : POST /verify-email (valid token + original password)
    Issued --> Superseded : POST /resend-verification (after 60s cooldown)
    Issued --> Expired : expiresAt (60m) passed
    Expired --> Purged : MongoDB TTL Monitor (expireAfterSeconds: 0)
    Consumed --> [*]
    Superseded --> [*]
    Purged --> [*]
```

- **Explicit Expiration Check:** `verifyEmail` explicitly enforces `expiresAt > now` both before password verification and inside the atomic `findOneAndUpdate` query—rejecting expired tokens immediately without waiting for MongoDB's background TTL monitor.
- **State-Change Guard During Verification:** Inside the verification transaction, `User.findOneAndUpdate` filters on `{ _id, passwordHash: verifiedPasswordHash, accountStatus: 'active', isEmailVerified: false }`, aborting and rolling back token consumption if account status or password changed between credential check and activation.
- **Concurrent Resend Serialization:** `resendVerification` acquires a transaction write-lock on the `User` document before checking the 60-second cooldown, invalidating all prior unused `email_verification` tokens (`usedAt: now`), and inserting the single replacement token. Concurrent resends can never leave multiple valid verification tokens for the same account.

---

## 3. API Contracts

### `POST /api/auth/register` (Extended)
- **Request:** `{ "fullName": "Jane Doe", "email": "jane@example.com", "password": "StrongPassword!1" }`
- **Response (`202 Accepted` — identical for new and duplicate emails):**
  ```json
  {
    "success": true,
    "message": "Registration request received. If your email is eligible, please verify your email address before signing in."
  }
  ```

### `POST /api/auth/verify-email`
- **Request:** `{ "token": "<64-char-hex-token>", "password": "StrongPassword!1" }`
- **Success Response (`200 OK` — no JWT returned):**
  ```json
  {
    "success": true,
    "message": "Email verified successfully. You may now sign in."
  }
  ```
- **Error Responses:**
  - `400 INVALID_VERIFICATION_TOKEN` — Invalid, expired, already used, superseded, or wrong-purpose token.
  - `401 INVALID_CREDENTIALS` — Supplied password does not match registration password (token remains unconsumed).
  - `403 ACCOUNT_INACTIVE` — Account is suspended or deactivated.
  - `409 ACCOUNT_STATE_CHANGED` — Account state changed concurrently during verification.
  - `429 RATE_LIMITED` — Per-IP verification rate limit exceeded.
  - `503 AUTH_DISABLED` / `AUTH_MISCONFIGURED` — Authentication disabled or invalid config.

### `POST /api/auth/resend-verification`
- **Request:** `{ "email": "jane@example.com", "password": "StrongPassword!1" }`
- **Response (`202 Accepted` — generic anti-enumeration response):**
  ```json
  {
    "success": true,
    "message": "If your account is eligible for email verification, a new verification email has been sent."
  }
  ```
- **Error Responses:**
  - `400 VALIDATION_ERROR` / `UNSAFE_PAYLOAD` — Invalid request body or prohibited NoSQL operators.
  - `429 RATE_LIMITED` — Per-IP resend rate limit exceeded.
  - `503 AUTH_DISABLED` / `AUTH_MISCONFIGURED` — Authentication disabled or invalid config.

---

## 4. Email Template (`server/templates/verifyEmail.template.js`)

- **Subject:** `Verify your PIZZA RUSH account`
- **Formats:** Responsive HTML table layout + plain-text alternative.
- **Content:** PIZZA RUSH header & tagline (*Hot. Fast. Delivered.*), HTML-escaped welcome greeting, primary *Verify Email Address* CTA button, 60-minute expiry notice, password-confirmation security note, copy-paste plain-text URL fallback, and instructions to ignore unsolicited emails.
- **Security:** All dynamic fields (`fullName`, `verificationUrl`, `expiresMinutes`) are escaped via `escapeHtml()`. Passwords and sensitive customer data are never included.

---

## 5. Future SMTP Configuration Instructions (Production / Live Delivery)

> **Important:** Real SMTP delivery is **not** configured or tested in Step 11. Keep `EMAIL_ENABLED=false` and `AUTH_ENABLED=false` until real SMTP credentials and live Atlas indexes are explicitly provisioned.

When enabling real email delivery in a future step, set these values in `server/.env` (never commit `server/.env`):

```env
EMAIL_ENABLED=true
EMAIL_TRANSPORT=smtp
SMTP_HOST=<smtp-provider-host>
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=<smtp-username>
SMTP_PASS=<smtp-password-or-app-password>
EMAIL_FROM=PIZZA RUSH <no-reply@your-domain.com>
FRONTEND_URL=http://localhost:5173
EMAIL_VERIFICATION_EXPIRES_MINUTES=60
EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS=60
```

- **TLS Enforcement:** `emailService.js` strictly enforces `tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' }` and bounded timeouts (`connectionTimeout: 10s`, `greetingTimeout: 10s`, `socketTimeout: 15s`). Certificate validation is never disabled.
- **No Fake Production Success:** If `EMAIL_ENABLED=false` or SMTP settings contain placeholders/missing fields without an injected test transport, `emailService` fails closed (`503 EMAIL_DISABLED` / `EMAIL_MISCONFIGURED`) and never fakes a successful send.
