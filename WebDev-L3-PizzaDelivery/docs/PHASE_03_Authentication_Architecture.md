# PHASE 03 — Authentication Architecture (Updated through STEP 11)

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)
- **Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)
- **Phases Covered:** PHASE 03 — STEP 10 (Authentication Foundation) & STEP 11 (Email Verification System)
- **Architecture Style:** Layered CommonJS Express 5 + Mongoose 9 (`server/`)
- **Date:** 2026-12-22

---

## 1. Layered Authentication Architecture

```text
server/
├── app.js                          # Express app factory (createApp) — enables isolated HTTP testing
├── server.js                       # Production/dev server bootstrap & graceful shutdown
├── config/
│   ├── auth.js                     # AUTH_ENABLED & JWT config loader with fail-closed validation
│   ├── email.js                    # EMAIL_ENABLED, SMTP/TLS, FRONTEND_URL, expiry & cooldown config
│   └── db.js                       # Mongoose connection manager (autoCreate: false, autoIndex: false)
├── routes/
│   └── authRoutes.js               # POST /register, /verify-email, /resend-verification, /login; GET /me
├── controllers/
│   └── authController.js           # Thin HTTP request/response adapters
├── services/
│   ├── authService.js              # Transactional registration, password-bound verification, resend, login
│   └── emailService.js             # Nodemailer SMTP (validated TLS) + injected in-memory test transport
├── templates/
│   └── verifyEmail.template.js     # Responsive HTML-escaped & plain-text PIZZA RUSH verification email
├── middleware/
│   ├── authMiddleware.js           # requireAuthEnabled, authenticate, authorizeRoles
│   ├── validateRequest.js          # NoSQL operator rejection + strict Zod body validation
│   ├── rateLimiter.js              # express-rate-limit JSON 429 limiters (register, verify, resend, login)
│   └── errorHandler.js             # Centralized JSON 404, 400, 413, 500 error responses
├── validators/
│   └── authValidators.js           # Strict Zod schemas (register, verify-email, resend-verification, login)
└── utils/
    ├── appError.js                 # Operational HTTP error class
    ├── password.js                 # OWASP scrypt (N=32768, r=8, p=3), bounded concurrency, legacy verify
    ├── token.js                    # crypto.randomBytes(32) raw token + SHA-256 hashing
    ├── jwt.js                      # HS256 JWT signing & strict claim verification
    └── sanitize.js                 # Safe user DTO serializer & secret/token log redaction
```

---

## 2. Password Hashing Hardening (`server/utils/password.js`)

- **New Hash Parameters (OWASP-recommended):** `scrypt` with `N=32768` ($2^{15}$), `r=8`, `p=3`, `keylen=64`, `maxmem=64 MiB`, random 16-byte salt (`~202 ms` average per hash on target host).
- **Backwards Compatibility:** `verifyPassword` validates parameter bounds (`N` power of 2 in `[16384, 131072]`, `r` in `[8, 16]`, `p` in `[1, 8]`, max memory `<= 128 MiB`) so legacy `N=16384, r=8, p=1` hashes continue verifying seamlessly while crafted out-of-bounds hashes are rejected without memory exhaustion.
- **Bounded Hashing Concurrency:** An internal async semaphore caps simultaneous `scrypt` operations at `MAX_CONCURRENT_SCRYPT = 4` (`<= 128 MiB` peak memory under burst traffic).

---

## 3. Registration, Email Verification, Resend & Login Workflows

1. **`POST /api/auth/register` (`202 Accepted`):**
   - Strictly validates `{ fullName, email, password }` (rejects unexpected fields like `role: "admin"`).
   - Duplicate emails trigger dummy `scrypt` verification, leave existing credentials untouched, and return the identical generic `202` message.
   - New registrations hash the password outside the transaction, then atomically create the unverified `User` (`role: "customer"`, `isEmailVerified: false`) and its SHA-256 hashed `AuthToken` (`purpose: "email_verification"`, 60-minute expiry) inside a MongoDB Replica Set transaction.
   - Sends the verification email **outside** the transaction; delivery failure keeps the account unverified and eligible for resend. Never issues a JWT.
2. **`POST /api/auth/verify-email` (`200 OK`):**
   - Requires `{ token, password }` via `POST` (blocks link-scanner activation and account pre-hijacking).
   - Hashes `token` with SHA-256, validates `purpose === "email_verification"`, `usedAt === null`, and `expiresAt > now`, verifies the original registration `password`, and inside a MongoDB transaction atomically consumes the token, activates the account (verifying `passwordHash`, `accountStatus: "active"`, and `isEmailVerified: false` did not change), and invalidates any other unused verification tokens.
   - Does **not** automatically issue a JWT; the user signs in normally via `/api/auth/login`.
3. **`POST /api/auth/resend-verification` (`202 Accepted`):**
   - Requires `{ email, password }`, enforces per-IP rate limiting (`429`) and per-account `60s` cooldown.
   - Serializes concurrent resends via a transaction write-lock on the `User` document, invalidating prior unused verification tokens before issuing one new token.
   - Returns identical generic `202` responses for eligible, cooldown-suppressed, verified, inactive, unknown, or wrong-password requests.
4. **`POST /api/auth/login` (`200 OK`) & `GET /api/auth/me` (`200 OK`):**
   - Requires active, email-verified account; issues minimal HS256 JWT (`15m`, `sub`, `type: "access"`, `iss`, `aud`, `jti`, zero PII/secrets).
   - `authenticate` and `authorizeRoles` load live `role`, `accountStatus`, and `isEmailVerified` from MongoDB on every protected request.

*(For full email verification contracts, token lifecycle, template rules, and SMTP TLS configuration, see [PHASE_03_Email_Verification_Architecture.md](PHASE_03_Email_Verification_Architecture.md).)*

---

## 4. JWT & Security Configuration

- `AUTH_ENABLED=false` and `EMAIL_ENABLED=false` remain the safe defaults on the live Atlas-connected application until live Atlas indexes are explicitly provisioned and real SMTP credentials are configured.
- Invalid or placeholder `JWT_ACCESS_SECRET` fails closed with HTTP `503`.
- Global security controls: `16kb` JSON size limit (`413`), `x-powered-by` disabled, preserved CORS allowlist (`http://localhost:5173`), recursive NoSQL operator rejection (including Express 5 bracketed `[$...]` query keys -> `400`), per-endpoint rate limiting (`429`), and redacted error logs.

---

## 5. Phase 03 Completion Status & Remaining Capabilities

### Completed in Phase 03 (Steps 10–15)
- **Step 11 & 11B:** Password-bound email verification, resend cooldown, and real Gmail SMTP delivery verification ([PHASE_03_Email_Verification_Architecture.md](./PHASE_03_Email_Verification_Architecture.md))
- **Step 12:** Forgot/reset password flow, `credentialVersion` JWT invalidation, and security notifications ([PHASE_03_Password_Reset_Architecture.md](./PHASE_03_Password_Reset_Architecture.md))
- **Step 13:** Rotating `HttpOnly` refresh tokens, reuse-triggered family revocation, single-session logout, and logout-all ([PHASE_03_Session_Management_Architecture.md](./PHASE_03_Session_Management_Architecture.md))
- **Step 14A–14C:** Live Atlas schema/index provisioning (`3` auth collections, `14` indexes) and controlled live Atlas + Gmail E2E verification (`25 / 25 PASS`)
- **Step 15:** React frontend authentication UI (`/register`, `/login`, `/verify-email`, `/resend-verification`, `/forgot-password`, `/reset-password`, `/account`, `/admin`), memory-only JWT client, single-flight cross-tab refresh coordination (`navigator.locks` + `BroadcastChannel`), immediate URL fragment stripping, and `ProtectedRoute` / `AdminRoute` guards ([PHASE_03_Step_15_Frontend_Authentication_Report.md](./PHASE_03_Step_15_Frontend_Authentication_Report.md))

### Pending Capabilities (Upcoming Phases)
- Controlled administrator account provisioning workflow
- Live real-browser end-to-end QA with explicitly activated local auth
- Phase 04/05 pizza catalog, custom pizza builder, order checkout, payment verification, and admin inventory management
