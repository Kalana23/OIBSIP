# PIZZA RUSH — *Hot. Fast. Delivered.*

**Oasis Infobyte Internship (OIBSIP) — Level 03: Advanced Full-Stack MERN Development**

PIZZA RUSH is a full-stack MERN pizza ordering, custom 3D pizza builder, inventory-aware commerce, and administrative operations web application built with security-first architecture, MongoDB replica-set transactions, integer-paise INR pricing, and the custom **Cinematic Inferno** design system.

---

## Technology Stack

- **Frontend (`client/`):** React `19`, React Router `7`, Vite `8`, `oxlint`, Vitest + React Testing Library (`jsdom`)
- **Backend (`server/`):** Node.js (CommonJS), Express `5`, Mongoose `9`, Zod `4`, `jsonwebtoken`, Nodemailer `10`, `express-rate-limit`, CORS, `dotenv`
- **Database:** MongoDB Atlas (`PIZZA RUSH` / `PizzaRushCluster`, M0 FREE, AWS Singapore, database `pizza_rush`, `TLSv1.3`, 9 collections & 42 indexes) + disposable local MongoDB replica sets for isolated testing & educational demo mode
- **Payments Architecture:** Provider-abstracted Razorpay v1 REST adapter (`PAYMENT_MODE=test`), constant-time HMAC-SHA256 Checkout & raw-body Webhook verification, durable concurrency sentinels, and clearly labeled isolated mock demo mode
- **Transactional Email:** Nodemailer strict TLS (`smtp.gmail.com:465`), post-commit bounded async dispatcher, 5 Cinematic Inferno HTML + plain-text templates, and atomic 6-hour low-stock cooldown

---

## Complete Feature Checklist (Phases 01–05)

### Customer Application
- [x] **Authentication & Sessions:** Registration, OWASP-hardened `scrypt` (`N=32768, r=8, p=3`), password-bound email verification, resend cooldown, forgot/reset password with `credentialVersion` revocation, memory-only 15m Bearer JWT, rotating `HttpOnly` `SameSite=Strict` refresh cookies with family reuse revocation, single-device logout, and logout-all devices
- [x] **Live Pizza Catalog (`/`, `/menu`, `/offers`):** Search, category/item-kind/dietary filters, sorting, pagination, product detail modal, and live ingredient-backed stock availability
- [x] **Interactive 3D Custom Pizza Builder (`/build-pizza`):** Multi-layer **Assembled / Exploded Layers** stage (`RealisticPizzaStage.jsx`), customizable base/sauce/cheese/veggies/meats/size/quantity, and real-time server-authoritative quotations (`POST /api/builder/quote`)
- [x] **Cart & Server-Authoritative Checkout (`/cart`, `/checkout`):** Mixed catalog + custom cart management, immutable delivery address snapshots, integer-paise INR pricing (`taxAmount=0`, `deliveryFeeAmount=0`, minimum `100` paise), checkout idempotency keys, and atomic 15-minute inventory reservations
- [x] **Payment Integration & Isolated Demo Flow:** Hosted Razorpay Checkout SDK loader (strict `rzp_test_*` allowlist, rejects `rzp_live_*`), server-side signature & authoritative capture verification, safe unpaid cancellation with stock release, plus clearly labeled local mock demonstration server (`npm run dev:demo`)
- [x] **Order Confirmation, History & Live Tracking (`/orders/:id`, `/account`, `/track-order`):** Immutable receipts, Active Orders vs. Order History with pagination, and real-time fulfillment status timeline (`order_received → in_kitchen → sent_to_delivery → delivered`)
- [x] **Responsive Cinematic Inferno UI:** Verified `0px` horizontal overflow across `360px`, `390px`, `768px`, `1024px`, `1440px`, and `1920px` viewports, keyboard-accessible dialogs, `ErrorBoundary`, loading/empty/error states

### Admin Application (`/admin`)
- [x] **Strict Live-DB Admin RBAC:** `AdminRoute` + live database `role === 'admin'` & active session verification + CSRF + rate limiting
- [x] **Global & Commerce Dashboard Overview:** Live catalog, stock-alert, revenue, paid orders, refunds, active/expired reservations, and reconciliation KPIs
- [x] **Product & Ingredient Management:** Create/edit/soft-deactivate pizzas, manage ingredients, low-stock thresholds, atomic idempotent restock/adjust operations, and immutable `StockMovement` audit ledger (`restock`, `reserve`, `consume`, `release`, `adjustment`)
- [x] **Order Fulfillment & Payment Reconciliation:** Full order inspection, strict single-step paid fulfillment progression, idempotent controlled full refunds (preserves `delivered` history, zero automatic restock), late-payment (`late_payment_refund_required`) & duplicate-capture alerts, and opt-in bounded reservation expiration sweep
- [x] **Opt-In Transactional Emails & Low-Stock Alerts:** Fail-closed defaults (`EMAIL_ENABLED=false`, `COMMERCE_EMAILS_ENABLED=false`, `LOW_STOCK_ALERTS_ENABLED=false`), atomic 6-hour per-ingredient low-stock cooldown, and PII-free admin inventory alerts

---

## Project Structure

```text
WebDev-L3-PizzaDelivery/
├── client/                      # React 19 + Vite 8 frontend (Cinematic Inferno)
│   ├── src/
│   │   ├── assets/images/       # Local studio culinary imagery
│   │   ├── components/          # Layout, BrandLogo, RealisticPizzaStage, ProductDetailModal, AdminCommercePanels, Route guards
│   │   ├── context/             # AuthContext, CatalogClientContext, CommerceClientContext, CartContext, ToastContext
│   │   ├── pages/               # Home, Menu, BuildPizza, Offers, Cart, Checkout, OrderDetail, TrackOrder, Auth pages, Account, AdminDashboard
│   │   ├── services/            # authClient, catalogClient, commerceClient, razorpayCheckoutLoader
│   │   └── tests/               # 7 Vitest + React Testing Library suites (39 tests)
│   ├── vercel.json              # Free-tier Vercel SPA rewrite & security headers config
│   └── .env.example
├── server/                      # Express 5 + Mongoose 9 backend (CommonJS)
│   ├── config/                  # db.js, auth.js, email.js, commerce.js, payment.js
│   ├── controllers/             # Auth, catalog, builder, admin catalog/inventory, orders, payments, webhooks, admin commerce
│   ├── data/                    # Canonical catalog seed dataset (25 ingredients, 9 products)
│   ├── middleware/              # authMiddleware, csrfProtection, rateLimiter, validateRequest, commerceGuards, errorHandler
│   ├── models/                  # 9 Mongoose schemas (User, AuthToken, AuthSession, Pizza, Ingredient, Order, Payment, Reservation, StockMovement)
│   ├── routes/                  # 8 modular Express route groups
│   ├── scripts/                 # Atlas readiness, schema provisioning, catalog seeding, admin bootstrap, devAtlasServer, devAuthServer, devDemoServer, step29CSmtpCommerceQa
│   ├── services/                # Auth, email, catalog, builder, inventory, reservations, orders, payments, webhooks, reconciliation, notifications
│   ├── templates/               # Branded HTML + plain-text auth & commerce email templates
│   ├── validators/              # Zod request validation schemas
│   ├── tests/                   # 22 offline & isolated local replica-set test suites
│   ├── .env.example
│   └── .env.atlas.example
├── docs/                        # Architecture, API documentation, Phase 02–05 QA reports & Final Completion Report
├── render.yaml                  # Free-tier Render Web Service blueprint (placeholders only)
└── README.md
```

---

## Local Installation & Environment Setup

### Prerequisites
- **Node.js** v20+ (verified on `v25.8.2`) and `npm`
- **Local MongoDB (`mongod`)** installed for isolated automated tests and offline educational demo mode
- **MongoDB Atlas M0 cluster** (optional for cloud mode; required only for `npm run dev:atlas`)

```powershell
# Install backend dependencies
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
npm install

# Install frontend dependencies
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\client
npm install
```

### Safe Environment Variables
Copy `server/.env.example` → `server/.env`, `server/.env.atlas.example` → `server/.env.atlas` (for Dedicated Atlas Cloud mode), and `client/.env.example` → `client/.env`.  
**Never commit `.env`, `.env.atlas`, `.env.atlas.jwt`, passwords, or real API keys.**

All sensitive/mutating features remain **fail-closed (`false`) by default**:
```env
EMAIL_ENABLED=false
COMMERCE_EMAILS_ENABLED=false
LOW_STOCK_ALERTS_ENABLED=false
PAYMENTS_ENABLED=false
COMMERCE_WRITES_ENABLED=false
RESERVATION_SWEEPER_ENABLED=false
RESERVATION_MANUAL_SWEEP_ENABLED=false
PAYMENT_MODE=test
PAYMENT_PROVIDER=razorpay
```

---

## Running the Application

### Option A — Isolated Educational Demonstration Mode (Recommended for Offline / Internship Demos)
Runs a self-contained disposable local MongoDB replica set pre-seeded with 25 ingredients, 9 products, synthetic demo customer/admin accounts, a **clearly labeled simulated mock payment gateway** (zero external Razorpay calls, zero real money), and a local `/dev/mailbox` email capture viewer (zero real emails, zero Atlas writes):

```powershell
# Terminal 1 — Isolated Educational Demo Backend (http://localhost:5000)
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
npm run dev:demo

# Terminal 2 — Frontend (http://localhost:5173)
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\client
npm run dev -- --host localhost
```
Demo Credentials (isolated local DB only, reset on stop):
- **Demo Customer:** `demo.customer@pizzarush.local` / `DemoCustomer!2027`
- **Demo Admin:** `demo.admin@pizzarush.local` / `DemoAdmin!2027`
- **Simulated Capture Helper:** `POST http://localhost:5000/api/demo/simulate-capture` with `{ "gatewayOrderId": "..." }` (clearly labeled non-Razorpay educational simulation)
- **Captured Emails Viewer:** `GET http://localhost:5000/dev/mailbox`

### Option B — Dedicated MongoDB Atlas Cloud Mode (`PizzaRushCluster / pizza_rush`)
Reads Git-ignored `server/.env.atlas`, verifies strict TLSv1.3 and scoped `readWrite@pizza_rush` access, never falls back silently to local MongoDB, and preserves fail-closed commerce/payment/email locks:

```powershell
# Verify Atlas connectivity & schema (read-only)
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
npm run atlas:check
npm run db:provision:commerce:atlas:dry-run

# Start Dedicated Atlas Backend (http://localhost:5000)
npm run dev:atlas
```

### Option C — Persistent Local Auth Development Mode
```powershell
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
npm run dev:auth
```

---

## Automated Verification & QA Commands

```powershell
# Backend: all 22 offline & isolated local replica-set suites (109 tests, fake SMTP & mock gateway only)
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
npm test

# Controlled SMTP QA dry-run (0 external auth attempts, 0 real emails)
npm run qa:smtp:commerce:dry-run

# Frontend: lint, 7 Vitest suites (39 tests), production build
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\client
npm run lint
npm test
npm run build
```

---

## Free-Tier Deployment Preparation (Configuration Only — Not Published)

- **Frontend (Vercel Free):** Configured via `client/vercel.json` (SPA fallback rewrites + security headers). Set `VITE_API_BASE_URL` to your deployed backend HTTPS URL.
- **Backend (Render Free):** Configured via `render.yaml` (`rootDir: server`, `healthCheckPath: /api/health`, safe fail-closed defaults). Supply `MONGODB_URI`, `JWT_ACCESS_SECRET`, `CORS_ALLOWED_ORIGINS`, and `FRONTEND_URL` privately in the Render dashboard.
- **Database (MongoDB Atlas M0 Free):** Provision all 9 collections and 42 indexes via the guarded provisioning CLIs (`provisionAllSchema.js`, `provisionCatalogSchema.js`, `provisionCommerceSchema.js`). Keep `autoCreate=false` and `autoIndex=false`.

---

## Known Limitations & Honest Scope Disclosure

1. **External Razorpay Test Mode (`NOT TESTED — Deferred Due to Regional Account Eligibility`):** Official Razorpay documentation confirms standard self-serve sign-up requires an Indian 10-digit mobile number (and Indian PAN/bank account for activation) with no standalone Sri Lankan student/developer sandbox portal. The full Razorpay v1 REST adapter, Hosted Checkout loader, raw-body webhook verifier, reconciliation, and refund engine are implemented and verified with mock-transport integration suites; live payment processing (`rzp_live_*`) is strictly blocked (`PRODUCTION_PAYMENT_READINESS: NOT_DECLARED`).
2. **External Gmail SMTP Commerce QA (`SMTP_ACCEPTED` & Primary Inbox Arrival Developer-Verified):** All 4 authorized synthetic QA emails (`SMTP-01`..`SMTP-04`) were accepted by `smtp.gmail.com:465` for `pizzarush.notifications+commerceqa@gmail.com` and confirmed arrived in Gmail Primary Inbox at 9:23 PM on January 2, 2027 with zero duplicates. Detailed individual open-email rendering checks are tracked separately, the in-process dispatcher is best-effort (not a persistent transactional outbox), and Outlook/Apple Mail rendering has not been tested.
3. **MongoDB Atlas M0 Free Tier:** No automated continuous Atlas Cloud Backups; dynamic ISP IPv4 changes require updating the `PIZZA RUSH` Atlas project's IP Access List.

---

## Documentation Index

- **[Final Project Completion Report](docs/PIZZA_RUSH_FINAL_PROJECT_COMPLETION_REPORT.md)**
- **[Phase 05 Final QA Sign-Off Report](docs/PHASE_05_Final_QA_SignOff_Report.md)**
- **[REST API Documentation](docs/API_DOCUMENTATION.md)**
- **[Phase 05 Step 29C Real SMTP Execution Report](docs/PHASE_05_Step_29C_External_SMTP_Execution_Report.md)**
- **[Phase 05 Step 29B Atlas Commerce Index Migration Report](docs/PHASE_05_Step_29B_Atlas_Commerce_Index_Migration_Report.md)**
- **[Phase 04 Step 21 Live Atlas Activation Report](docs/PHASE_04_Step_21_Live_Atlas_Activation_Report.md)**
- **[Phase 03 Final Authentication Sign-Off Report](docs/PHASE_03_Final_Authentication_SignOff_Report.md)**
- **[Dedicated MongoDB Atlas Setup Report](docs/PIZZA_RUSH_DEDICATED_ATLAS_SETUP_Report.md)**

---

## Internship Submission Checklist (Manual GitHub Desktop Workflow)

- [x] Full-stack React + Express + MongoDB Atlas application with auth, catalog, custom 3D builder, cart, checkout, order tracking, admin inventory & commerce dashboards
- [x] Zero committed `.env*` secrets, credentials, or local database directories
- [x] All backend (`109/109`), frontend (`39/39`), lint (`0/0` client, `+0` server delta), production build, isolated E2E (`30/30`), and email preview (`32/32`) checks passing
- [x] All 4 authorized commerce QA emails (`SMTP-01`..`SMTP-04`) verified arrived in Gmail Primary Inbox with zero duplicates (2027-01-02 9:23 PM)
- [ ] Developer refreshes active IPv4 in MongoDB Atlas Project `PIZZA RUSH` if demonstrating live cloud Atlas mode
- [ ] Developer reviews diff, commits, and pushes manually via GitHub Desktop
