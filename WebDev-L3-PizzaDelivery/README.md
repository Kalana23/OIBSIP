# PIZZA RUSH — *Hot. Fast. Delivered.*

**Oasis Infobyte Internship (OIBSIP) — Level 03: Advanced Full-Stack Development**

PIZZA RUSH is a full-stack MERN pizza delivery web application being built in structured engineering phases with security, inventory integrity, and automated verification from the ground up.

---

## Technology Stack

- **Frontend (`client/`):** React `19`, React Router `7`, Vite `8`, `oxlint`, Vitest + React Testing Library (`jsdom`)
- **Backend (`server/`):** Node.js (CommonJS), Express `5`, Mongoose `9`, Zod `4`, `jsonwebtoken`, Nodemailer `10`, `express-rate-limit`, CORS, `dotenv`
- **Database:** MongoDB Atlas (Replica Set, database `pizza_rush`, `TLSv1.3`)
- **Testing:** Node.js built-in test runner (`node --test`) with isolated temporary local MongoDB replica sets (`server/`) and Vitest + Testing Library (`client/`)

---

## Current Development Status (Phase 02 Complete & Phase 03 Signed Off)

### Implemented & Verified
- **Express Backend Server (`server/server.js`, `server/app.js`):**
  - `GET /`, `GET /api/health`, `GET /api/ready` (live MongoDB readiness probe)
  - Exact-origin credentialed CORS allowlist, CSRF origin + `X-CSRF-Protection: 1` enforcement, `Cache-Control: no-store`, rate limiting, NoSQL injection protection, and centralized JSON error handling
- **Database Layer & Models (`server/config/db.js`, `server/models/`):**
  - 9 Mongoose models: `User`, `AuthToken`, `AuthSession`, `Ingredient`, `Pizza`, `Order`, `Payment`, `StockMovement`, `Reservation`
  - Dedicated MongoDB Atlas cluster (`PIZZA RUSH` / `PizzaRushCluster`, M0 FREE, AWS Singapore `ap-southeast-1`, database `pizza_rush`, `TLSv1.3`) provisioned via `server/scripts/provisionAllSchema.js`: **9 / 9 collections** and **36 / 36 indexes** (`27` app + `9` `_id_`), with explicit `NO-TTL` preserved on `reservations` (`autoCreate=false`, `autoIndex=false`)
- **Backend Authentication, Email & Session Suite (`server/` — Phase 03 Complete & Signed Off):**
  - OWASP hardened `scrypt` password hashing (`N=32768, r=8, p=3`), password-bound email verification, resend cooldown, forgot/reset password with `credentialVersion` JWT invalidation, Nodemailer Gmail SMTP integration (`smtp.gmail.com:465`, strict TLSv1.2+), rotating `HttpOnly` refresh cookies with reuse-triggered family revocation, single-session logout, and logout-all devices
  - Four isolated runtime profiles (`dev:atlas`, `dev:atlas:gmail`, `dev:auth`, `dev:auth:gmail`) with zero silent cloud-to-local fallback; isolated cloud JWT signing key (`server/.env.atlas.jwt`, Git-ignored)
  - Verified end-to-end on dedicated Atlas cloud: Stage 3 cloud auth manual QA (`5 / 5 PASS`), Stage 4 Atlas Gmail SMTP non-delivery verification (`PASS`), Stage 5 controlled live cloud email QA (`10 / 10 PASS`, `2 / 2` real Gmail deliveries, scoped QA alias cleanup verified, default `dev:atlas` restored with `EMAIL_ENABLED=false`), plus backend automated suite (**`50 / 50 PASS`** across **10** isolated suites); normal `server/.env` preserves `AUTH_ENABLED=false` and `EMAIL_ENABLED=false` by default
- **Frontend UI & Authentication (`client/src/` — PIZZA RUSH Cinematic Inferno Edition):**
  - Ultra-realistic cinematic dark (`#080808` / `#141414` / `#D71920` / `#FF6500` / `#FFF5E6` / `#FFB547`) visual system (`Space Grotesk` + `Plus Jakarta Sans`), original PIZZA RUSH flame-and-slice vector emblem (`BrandLogo.jsx`), 9 local studio culinary images (`client/src/assets/images/`), seamless full-bleed hero, realistic multi-layer interactive pizza builder with **Assembled / Exploded Layers** view, and responsive layouts (`360px–1920px`)
  - Memory-only access JWT client (`services/authClient.js`) with zero `localStorage`/`sessionStorage` persistence, `credentials: 'include'`, `X-CSRF-Protection: 1`, and single-flight in-tab + cross-tab (`navigator.locks` + `BroadcastChannel`) refresh coordination
  - Complete customer & admin routes: `/`, `/menu`, `/build-pizza`, `/offers`, `/track-order`, `/cart`, `/checkout`, `/register`, `/login`, `/verify-email`, `/resend-verification`, `/forgot-password`, `/reset-password`, `/account` (`ProtectedRoute`), and `/admin` (`AdminRoute`)
  - Immediate URL fragment stripping (`#token=...` cleared via `history.replaceState`) on `/verify-email` and `/reset-password`, and concise single-message availability handling inside auth screens
  - Automated Vitest + Testing Library suite (`18 / 18`), `oxlint` (`0` warnings/errors), Vite production build, and headless Chrome visual + 15-point live browser auth E2E verified (`15 / 15`)

### Planned for Upcoming Phases (Not Yet Implemented)
- Pizza catalog, custom pizza builder, cart, order placement, and admin inventory APIs & UI (Phase 04)
- Payment gateway integration (Razorpay / Stripe webhook & signature verification)
- Automated reservation-expiration sweeper job and low-stock admin email alerts
- Database seeding scripts for catalog & ingredients

---

## Project Structure

```text
WebDev-L3-PizzaDelivery/
├── client/                  # React + Vite frontend
│   ├── src/
│   │   ├── components/      # Layout, PasswordInput, AlertBanner, ProtectedRoute, AdminRoute
│   │   ├── context/         # AuthContext, useAuth
│   │   ├── pages/           # Home, Register, Login, VerifyEmail, Resend, Forgot/Reset, Account, Admin
│   │   ├── services/        # Memory-only authClient with single-flight cross-tab refresh
│   │   ├── utils/           # Fragment extraction, open-redirect sanitizer, password policy
│   │   └── tests/           # Isolated Vitest + React Testing Library suites
│   ├── .env.example         # Frontend API base URL placeholder
│   └── vite.config.js
├── server/                  # Express + Mongoose backend
│   ├── config/              # db.js, auth.js, email.js
│   ├── controllers/         # authController.js
│   ├── middleware/          # authMiddleware.js, csrfProtection.js, rateLimiter.js, validateRequest.js, errorHandler.js
│   ├── models/              # 9 Mongoose schemas & models
│   ├── routes/              # authRoutes.js
│   ├── scripts/             # atlasReadinessCheck.js, provisionAllSchema.js, provisionAuthSchema.js, migrateCustomerToAtlas.js, devAtlasServer.js, devAuthServer.js, smtpSmokeTest.js, liveAuthEmailQa.js
│   ├── services/            # authService.js, emailService.js
│   ├── templates/           # Branded HTML/text verification, reset, notification & SMTP test emails
│   ├── utils/               # password.js, jwt.js, token.js, cookies.js, emailDispatcher.js, sanitize.js
│   ├── validators/          # Zod schemas (authValidators.js)
│   ├── tests/               # 10 offline & isolated replica-set test suites (50 test blocks)
│   ├── .env.example         # Backend environment placeholders only
│   └── .env.atlas.example   # Dedicated Atlas cloud profile placeholders only
├── docs/                    # Architecture & Phase 02–03 QA reports
└── screenshots/             # Reserved for UI screenshots
```

---

## Local Installation

### Prerequisites
- Node.js (v20+ recommended; verified on `v25.8.2`)
- npm
- MongoDB Atlas cluster (M0 replica set) for live backend connectivity
- Local `mongod` executable installed for isolated backend replica-set tests

```powershell
# Backend dependencies
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
npm install

# Frontend dependencies
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\client
npm install
```

---

## Environment Variable Setup

Copy `server/.env.example` to `server/.env`, `server/.env.atlas.example` to `server/.env.atlas` (for Dedicated Atlas Cloud mode), and optionally `client/.env.example` to `client/.env` using your own local values. **Never commit `.env`, `.env.atlas`, `.env.atlas.jwt`, or real credentials to Git.**

- Normal backend defaults keep `AUTH_ENABLED=false`, `EMAIL_ENABLED=false`, and `COOKIE_ALLOW_INSECURE_HTTP=false`.
- Dedicated Atlas Cloud mode (`npm run dev:atlas`) keeps `EMAIL_ENABLED=false` by default and stores its isolated cloud JWT secret locally in Git-ignored `server/.env.atlas.jwt`.
- Frontend defaults to `VITE_API_BASE_URL=http://localhost:5000`.

---

## Running & Testing the Application

### Start Development Servers
```powershell
# Option 1 — Dedicated Atlas Cloud Mode, Email Disabled (pizzarushcluster.9hsb7kf.mongodb.net/pizza_rush)
# Reads Git-ignored server/.env.atlas, fails closed with zero silent local fallback, real SMTP disabled
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
npm run dev:atlas

# Option 2 — Dedicated Atlas Cloud + Gmail SMTP Mode (explicit opt-in; strict TLS verify at startup)
# Non-delivery verify-only: npm run dev:atlas:gmail:verify
# Live server:              npm run dev:atlas:gmail

# Option 3 — Local Development Mode (isolated persistent local MongoDB RS + /dev/mailbox capture)
# npm run dev:auth

# Option 4 — Local Development + Guarded Gmail Mode
# npm run dev:auth:gmail

# Or normal fail-closed backend mode (AUTH_ENABLED=false in server/.env)
# npm run dev

# Frontend (http://localhost:5173, loopback only)
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\client
npm run dev -- --host localhost
```

### Automated Test Commands
```powershell
# Backend: all 10 offline & isolated local replica-set suites (50 test blocks)
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
npm test

# Frontend: lint, isolated Vitest + Testing Library suite (18 tests), production build
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\client
npm run lint
npm test
npm run build
```

---

## Documentation & QA Reports

### Phase 02 — Backend & Database Foundation
- [Backend QA Report](docs/PHASE_02_Backend_QA_Report.md)
- [MongoDB Integration Report](docs/PHASE_02_MongoDB_Integration_Report.md)
- [Database Schema Design](docs/PHASE_02_Database_Schema_Design.md)
- [Database Models QA Report](docs/PHASE_02_Database_Models_QA_Report.md)
- [Database Integration QA Report](docs/PHASE_02_Database_Integration_QA_Report.md)

### Phase 03 — Authentication, Email, Sessions & Frontend Integration
- [Authentication Architecture](docs/PHASE_03_Authentication_Architecture.md)
- [Email Verification Architecture](docs/PHASE_03_Email_Verification_Architecture.md)
- [Password Reset Architecture](docs/PHASE_03_Password_Reset_Architecture.md)
- [Session Management Architecture](docs/PHASE_03_Session_Management_Architecture.md)
- [Atlas Migration & Activation Plan](docs/PHASE_03_Atlas_Migration_and_Activation_Plan.md)
- [Step 10 Authentication QA Report](docs/PHASE_03_Step_10_Authentication_QA_Report.md)
- [Step 11 Email Verification QA Report](docs/PHASE_03_Step_11_Email_Verification_QA_Report.md)
- [Step 11B SMTP Integration QA Report](docs/PHASE_03_Step_11B_SMTP_Integration_QA_Report.md)
- [Step 12 Password Reset QA Report](docs/PHASE_03_Step_12_Password_Reset_QA_Report.md)
- [Step 13 Session Management QA Report](docs/PHASE_03_Step_13_Session_Management_QA_Report.md)
- [Step 14A Atlas Readiness Audit](docs/PHASE_03_Step_14A_Atlas_Readiness_Audit.md)
- [Step 14B Atlas Provisioning QA Report](docs/PHASE_03_Step_14B_Atlas_Provisioning_QA_Report.md)
- [Step 14C Live Auth & Email QA Report](docs/PHASE_03_Step_14C_Live_Auth_Email_QA_Report.md)
- [Step 15 Frontend Authentication Report](docs/PHASE_03_Step_15_Frontend_Authentication_Report.md)
- [PIZZA RUSH Future Edition UI/UX Redesign Report](docs/PIZZA_RUSH_UI_UX_REDESIGN_Report.md)
- [PIZZA RUSH Cinematic Inferno Upgrade Report](docs/PIZZA_RUSH_CINEMATIC_INFERNO_Upgrade_Report.md)
- [Phase 03 Final Authentication Sign-Off Report](docs/PHASE_03_Final_Authentication_SignOff_Report.md)
- [Dedicated MongoDB Atlas Project Setup Report](docs/PIZZA_RUSH_DEDICATED_ATLAS_SETUP_Report.md)

### Phase 04 — Real Pizza Catalog, Inventory & Custom Builder (Planned)
- [Phase 04 Implementation Plan (Awaiting Approval)](docs/PHASE_04_Catalog_Inventory_Builder_Implementation_Plan.md)
