# PIZZA RUSH — REST API Documentation

Base URL (Local Development): `http://localhost:5000`  
Content-Type: `application/json` (except `POST /api/webhooks/razorpay`, which validates exact raw wire bytes)  
Currency Convention: **INR stored and transmitted as integer paise** (`100` paise = `₹1.00`, e.g. `34900` = `₹349.00`).

### Security Headers & Conventions
- **Authentication:** Memory-only Bearer JWT (`Authorization: Bearer <accessToken>`, `15m` expiry) + rotating `HttpOnly` `SameSite=Strict` refresh cookie (`pizza_rush_rt`).
- **CSRF Protection:** All mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) require an allowed `Origin` header and `X-CSRF-Protection: 1`.
- **Idempotency:** Checkout (`POST /api/orders/checkout`), admin inventory restock/adjust, and admin refunds support `Idempotency-Key` headers/fields.
- **Fail-Closed Gates:** Commerce writes, payment execution, reservation sweeps, and transactional emails default to disabled (`HTTP 503`) unless explicitly enabled.

---

## 1. Service Health & Readiness

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/` | Public | Service metadata & version banner |
| `GET` | `/api/health` | Public | Process uptime & liveness status (`status: "OK"`) |
| `GET` | `/api/ready` | Public | Live MongoDB ping & database readiness (`status: "READY"` / `503`) |

---

## 2. Authentication & Session Management (`/api/auth`)

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/api/auth/register` | Public + CSRF | Register customer account (OWASP scrypt hash, verification email queued if enabled) |
| `POST` | `/api/auth/verify-email` | Public + CSRF | Password-bound email verification using SHA-256 hashed single-use token |
| `POST` | `/api/auth/resend-verification` | Public + CSRF | Cooldown-limited verification email resend (anti-enumeration generic response) |
| `POST` | `/api/auth/login` | Public + CSRF | Issue 15m Bearer access JWT + `HttpOnly` refresh cookie (verified active accounts only) |
| `POST` | `/api/auth/refresh` | Cookie + CSRF | Rotate refresh token inside session family; reuse triggers full family revocation |
| `POST` | `/api/auth/logout` | Cookie + CSRF | Revoke current session and clear refresh cookie |
| `POST` | `/api/auth/logout-all` | Bearer + CSRF | Increment `credentialVersion` and revoke all active sessions for the user |
| `POST` | `/api/auth/forgot-password` | Public + CSRF | Cooldown-limited password reset request (anti-enumeration generic response) |
| `POST` | `/api/auth/reset-password` | Public + CSRF | Reset password with single-use token, revoke all sessions, increment `credentialVersion` |
| `GET` | `/api/auth/me` | Bearer | Return live database profile for authenticated active user |

---

## 3. Public Catalog & Custom Pizza Builder (`/api`)

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/api/catalog/meta` | Public | Categories, item kinds, sort modes, price range, and active product counts |
| `GET` | `/api/pizzas` | Public | Active catalog listing with search, category, itemKind, vegetarian/featured filters, sorting, pagination, and live stock availability |
| `GET` | `/api/pizzas/:id` | Public | Active product detail with size options, recipe breakdown, and max orderable quantity |
| `GET` | `/api/ingredients` | Public | Active builder ingredients grouped by category (`base`, `sauce`, `cheese`, `vegetable`, `meat`) with live availability |
| `POST` | `/api/builder/quote` | Public | Server-authoritative custom pizza pricing (base + sauce + cheese + up to 5 veggies + up to 3 meats × size multiplier × quantity) and stock check |

---

## 4. Customer Commerce, Payments & Order Tracking (`/api/orders`, `/api/payments`)

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/api/orders/checkout` | Customer + CSRF | Server-authoritative pricing, atomic 15-minute inventory reservation, order creation, and Razorpay gateway order initialization (`Idempotency-Key` supported) |
| `GET` | `/api/orders` | Customer | Paginated customer orders (`scope=active|history|all`) |
| `GET` | `/api/orders/:id` | Owner / Admin | Order receipt detail with immutable price snapshots, payment summary, and reservation state |
| `GET` | `/api/orders/track/:orderNumber` | Owner / Admin | Live fulfillment progression timeline and server timestamps |
| `POST` | `/api/orders/:id/cancel` | Owner + CSRF | Safe unpaid order cancellation with transactional inventory release (blocks paid/captured orders) |
| `POST` | `/api/payments/verify` | Owner + CSRF | Constant-time Checkout HMAC-SHA256 verification + authoritative Razorpay capture fetch + atomic stock consumption |
| `POST` | `/api/payments/fail` | Owner + CSRF | Record hosted checkout dismissal or payment failure safely (never forces failure on dismissed modal) |

---

## 5. Payment Webhooks (`/api/webhooks`)

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/api/webhooks/razorpay` | Raw-Body HMAC (`X-Razorpay-Signature`) | Mounted before `express.json()`; validates exact wire bytes with distinct `RAZORPAY_WEBHOOK_SECRET`; handles `payment.captured`, `payment.failed`, `refund.processed`, `refund.failed`, late payments (Decision D-06), and duplicate secondary captures |

---

## 6. Admin Catalog & Inventory Management (`/api/admin`)

All `/api/admin/*` endpoints require a live database-verified `role: "admin"` active session (and CSRF on mutations).

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/admin/overview` | Global catalog & inventory KPIs (total/active/inactive products, ingredients, low-stock & out-of-stock counts) |
| `GET` | `/api/admin/pizzas` | Full admin pizza/product catalog (includes inactive items) |
| `POST` | `/api/admin/pizzas` | Create new pizza/product with validated sizes & ingredient recipe |
| `PATCH` | `/api/admin/pizzas/:id` | Update product pricing, details, recipe, or active status |
| `DELETE` | `/api/admin/pizzas/:id` | Soft-deactivate product (`isActive: false`) preserving order history references |
| `GET` | `/api/admin/ingredients` | List all ingredients with stock, reserved stock, thresholds, and alert states |
| `POST` | `/api/admin/ingredients` | Create ingredient with optional transactional initial restock ledger entry |
| `PATCH` | `/api/admin/ingredients/:id` | Update ingredient metadata, unit price, or low-stock threshold |
| `POST` | `/api/admin/ingredients/:id/restock` | Atomic restock with idempotency key and immutable `StockMovement('restock')` entry |
| `POST` | `/api/admin/ingredients/:id/adjust` | Atomic increase/decrease adjustment with `StockMovement('adjustment')` and post-commit low-stock alert evaluation |
| `GET` | `/api/admin/stock-movements` | Immutable inventory audit ledger with type (`restock`, `reserve`, `consume`, `release`, `adjustment`) and ingredient filters |

---

## 7. Admin Commerce, Fulfillment, Refunds & Reservations (`/api/admin`)

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/admin/commerce/overview` | Server-authoritative commerce KPIs (orders, paid revenue, refunded totals, active/expired reservations, reconciliation alerts) |
| `GET` | `/api/admin/orders` | Search & filter all customer orders by status, reconciliation state, or order number |
| `GET` | `/api/admin/orders/:id` | Full admin order inspection (snapshots, payments, reservation, stock movements, status history) |
| `PATCH` | `/api/admin/orders/:id/status` | Strict single-step fulfillment transition (`order_received -> in_kitchen -> sent_to_delivery -> delivered`) for paid orders only |
| `GET` | `/api/admin/payments` | Filter payments by verification status, refund status, reconciliation alert, or gateway |
| `POST` | `/api/admin/payments/:id/refund` | Idempotent controlled full primary refund (durable pre-call sentinel; preserves `delivered` history; zero automatic stock restocking) |
| `POST` | `/api/admin/payments/:id/reconcile` | Reconcile uncertain, late, or duplicate-capture payment states against authoritative gateway records |
| `GET` | `/api/admin/reservations` | Active/consumed/released reservation monitor with `expiredOnly` filter |
| `POST` | `/api/admin/reservations/sweep` | Opt-in bounded manual expiration sweep releasing expired unpaid reservations (defers uncertain in-flight payments) |
