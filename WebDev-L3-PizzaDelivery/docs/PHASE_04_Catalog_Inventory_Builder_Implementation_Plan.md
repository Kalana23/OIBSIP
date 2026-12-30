# PIZZA RUSH — PHASE 04 IMPLEMENTATION PLAN
## Real Pizza Catalog, Inventory & Interactive Custom Pizza Builder

**Status:** **PROPOSAL — AWAITING DEVELOPER APPROVAL (NOT IMPLEMENTED YET)**  
**Prerequisite:** Phase 03 Final Authentication Sign-Off (**GO**)  
**Design Baseline:** Preserve *Cinematic Inferno* UI/UX and all Phase 03 authentication/security controls.

---

## 1. Architecture Audit Findings (Existing Codebase)

Audited backend models (`Pizza.js`, `Ingredient.js`, `StockMovement.js`, `Reservation.js`, `Order.js`), Express wiring (`app.js`, `authMiddleware.js`), and frontend modules (`MenuPage.jsx`, `BuildPizzaPage.jsx`, `RealisticPizzaStage.jsx`, `ProductDetailModal.jsx`, `CartContext.jsx`, `AdminDashboardPage.jsx`):

### What Already Exists & Aligns Cleanly
- **`Ingredient.js`:** Already enforces the exact 5 OIBSIP categories (`base`, `sauce`, `cheese`, `vegetable`, `meat`), integer minor-unit `priceAdjustment`, `availableStock`, `reservedStock` (`<= availableStock`), `lowStockThreshold`, `stockAlertState` (`normal`, `low_stock`, `out_of_stock`), `unreservedStock` virtual, and unique `{ name, category }` index.
- **`Pizza.js`:** Already enforces unique `name`, `description`, `image`, non-empty duplicate-free `recipe` referencing `Ingredient` with integer `quantity >= 1`, integer minor-unit `basePrice`, ISO `currency` (`INR`), and `isActive`.
- **`StockMovement.js`:** Already implements an immutable audit ledger (`restock`, `reserve`, `release`, `consume`, `adjustment`), `adjustmentDirection` (`increase` / `decrease`), `actor` (`User` ref), `reason`, and unique `idempotencyKey`.
- **`Reservation.js` & `Order.js`:** Already prepared for Phase 05 atomic checkout/reservations (no TTL on `Reservation`; separate `paymentStatus` & `fulfillmentStatus` with unpaid-order guard in `Order`).
- **`app.js` & `authMiddleware.js`:** Already supports clean dependency-injected model/router factories, `authenticate`, `authorizeRoles('admin')`, exact-origin CORS, CSRF origin + `X-CSRF-Protection: 1`, `rejectNoSqlInjection`, and centralized JSON `errorHandler`.
- **`AdminDashboardPage.jsx` & `RealisticPizzaStage.jsx`:** Already structured around the exact 10 admin modules and 5-category multi-layer 3D pizza builder (`Assembled` / `Exploded Layers`).

### Confirmed Schema & Contract Gaps to Address Additively in Phase 04
1. **`Pizza.js` Catalog Metadata & Server-Controlled Sizes (Additive, Backward-Compatible):**
   - Currently lacks `category` (`classic`, `chicken`, `meat-lovers`, `vegetarian`, `spicy`, `sides`, `drinks`, `desserts`), `tags`, `heatLevel` (`None`, `Mild`, `Medium`, `Hot`, `Extra Hot`), `itemKind` (`pizza` vs `side` / `drink` / `dessert`), `featured` flag, and server-controlled `sizeOptions` (e.g., `regular` `+0`, `medium` `+14000`, `large` `+26000` paise, plus recipe stock multiplier if applicable).
   - Adding these with safe defaults preserves 100% compatibility with all existing Phase 02 offline & integration tests (`models.offline.test.js` & `models.integration.test.js`).
2. **`Ingredient.js` Builder Visual Metadata (Additive, Optional):**
   - Adding an optional `visualMeta` subdocument (`sprite`, `crustTone`, `rimShade`, `sauceTint`, `sauceDeep`, `cheeseTint`, `cheeseBlister`, `note`) allows `BuildPizzaPage.jsx` and `RealisticPizzaStage.jsx` to render every ingredient straight from MongoDB with zero hardcoded fixture lookups while keeping all existing model tests passing.
3. **Authoritative Real-Time Stock Availability Computation:**
   - A catalog pizza is only `inStock: true` when `pizza.isActive === true` AND every ingredient in `pizza.recipe` has `isActive === true` and `unreservedStock >= recipeItem.quantity * sizeMultiplier`.
   - A builder ingredient is only selectable when `isActive === true` and `unreservedStock >= 1`.
4. **Server-Authoritative Cart & Builder Pricing:**
   - Replace `previewCatalog.js` price calculations in `MenuPage.jsx`, `ProductDetailModal.jsx`, `BuildPizzaPage.jsx`, and `CartContext.jsx` with live API responses and server-side custom pizza quotes (`POST /api/builder/quote`), storing canonical database IDs (`pizzaId`, `sizeId`, `ingredientIds`) in cart items so Phase 05 checkout can verify prices and reserve stock seamlessly.

---

## 2. Detailed Phase 04 Implementation Roadmap

### Step 16 — Additive Schema Enhancements, Indexing & Safe Idempotent Seeding
- **Backend:**
  - Extend `server/models/Pizza.js` and `server/models/Ingredient.js` with backward-compatible optional fields (`category`, `tags`, `heatLevel`, `isPizza`, `featured`, `sizeOptions` on `Pizza`; `visualMeta` on `Ingredient`) and compound catalog query indexes (`{ category: 1, isActive: 1 }`, `{ featured: 1, isActive: 1 }`).
  - Create `server/scripts/provisionCatalogSchema.js` (same strict `--dry-run` / `--apply` safety pattern as `provisionAuthSchema.js`, honoring `autoCreate=false` and `autoIndex=false`).
  - Create idempotent seed script `server/scripts/seedCatalog.js` (`--dry-run` default, explicit `--apply` flag, local dev database target by default; refuses live Atlas unless separately approved) seeding the 5 ingredient categories (`base`, `sauce`, `cheese`, `vegetable`, `meat`) and signature PIZZA RUSH catalog items mapped to our verified local studio images, plus initial `StockMovement` (`restock`) audit entries with deterministic idempotency keys.
  - Extend `devAuthServer.js` so local dev mode ensures catalog collections/indexes and mounts Phase 04 routes cleanly alongside Phase 03 auth.

### Step 17 — Public Read Catalog & Ingredient APIs
- **New Backend Modules:**
  - `server/validators/catalogValidators.js` (Zod strict query/param/body schemas)
  - `server/services/catalogService.js`
  - `server/controllers/catalogController.js`
  - `server/routes/catalogRoutes.js`
- **Public Endpoints:**
  - `GET /api/pizzas` — Supports `category`, `search`, `featured`, `heatLevel`, `sort` (`featured`, `price_asc`, `price_desc`, `name`), `includeUnavailable`, and pagination; populates recipe ingredients and computes live `isAvailable` and `maxOrderableQuantity` from real `unreservedStock`.
  - `GET /api/pizzas/:id` — Detailed single pizza/item view with full recipe breakdown, live per-ingredient availability, and server-controlled size pricing table.
  - `GET /api/ingredients` — Grouped by the 5 categories (`base`, `sauce`, `cheese`, `vegetable`, `meat`) with `priceAdjustment`, `isAvailable`, `unreservedStock` (bounded/safe customer view), `stockAlertState`, and `visualMeta`.
  - `GET /api/catalog/meta` — Canonical categories, server-controlled pizza size tiers (`regular`, `medium`, `large`), currency (`INR`), and builder rules (e.g., `1` base, `1` sauce, `1` cheese, up to `6` vegetables, up to `4` meats).

### Step 18 — Server-Side Custom Pizza Validation & Real-Time Price Quote Engine
- **Endpoint:** `POST /api/builder/quote` (rate-limited, strict Zod validation, `rejectNoSqlInjection`)
- **Request:** `{ sizeId, baseId, sauceId, cheeseId, vegetableIds: [], meatIds: [], quantity }`
- **Server-Side Enforcement:**
  - Rejects unknown, duplicate, inactive, or wrong-category `ObjectId`s (`400` / `409`).
  - Rejects any ingredient where `availableStock - reservedStock < requiredQuantity` (`409 OUT_OF_STOCK` with specific unavailable ingredient IDs so the UI highlights them immediately).
  - Computes authoritative integer minor-unit INR breakdown (`sizeDelta`, `basePrice`, `saucePrice`, `cheesePrice`, `toppingsPrice`, `unitTotal`, `lineTotal`) strictly on the server—never trusting any client-submitted price.

### Step 19 — Admin Product, Ingredient & Inventory Management APIs
- **All Admin Endpoints Protected By:** `authenticate` + `authorizeRoles('admin')` + `csrfProtection` (on mutations) + strict Zod validation + `Cache-Control: no-store`.
- **Admin Endpoints (`server/routes/adminCatalogRoutes.js`):**
  - **Pizza Catalog CRUD:**
    - `GET /api/admin/pizzas` (includes inactive items & stock diagnostics)
    - `POST /api/admin/pizzas` (validates all referenced `recipe` ingredients exist & are active)
    - `PATCH /api/admin/pizzas/:id` (edit name, description, category, basePrice, sizeOptions, recipe, `isActive`)
    - `DELETE /api/admin/pizzas/:id` (safe soft-deactivation `isActive: false` to preserve historical `Order` integrity!)
  - **Ingredient & Atomic Inventory Management:**
    - `GET /api/admin/ingredients` (full `availableStock`, `reservedStock`, `unreservedStock`, `lowStockThreshold`, `stockAlertState`)
    - `POST /api/admin/ingredients` (creates ingredient + optional initial `restock` `StockMovement` in one replica-set transaction)
    - `PATCH /api/admin/ingredients/:id` (updates name, priceAdjustment, lowStockThreshold, visualMeta, `isActive` — disallows raw unlogged stock edits!)
    - `POST /api/admin/inventory/:id/restock` (transactional atomic `$inc: { availableStock: qty }`, recalculates `stockAlertState`, writes `StockMovement` with `movementType: 'restock'`, `actor: req.user.id`, and required `idempotencyKey`)
    - `POST /api/admin/inventory/:id/adjust` (transactional atomic `increase` or `decrease` with guard `availableStock - qty >= reservedStock` so adjustments can NEVER break reserved stock invariants, recalculates `stockAlertState`, writes `StockMovement` with `movementType: 'adjustment'`)
    - `GET /api/admin/stock-movements` (paginated, filterable ledger by ingredient, movementType, and date range, populated with ingredient & actor names)

### Step 20 — Frontend Real API Integration (Preserving *Cinematic Inferno* Design)
- **New Frontend API Clients:**
  - `client/src/services/catalogClient.js` (public catalog, ingredients, and `POST /api/builder/quote`)
  - `client/src/services/adminCatalogClient.js` (authenticated admin CRUD & inventory adjustments via `authClient.authorizedFetch` with automatic memory-only token & single-flight refresh!)
- **Page & Component Upgrades (Zero Visual Regression):**
  - **`HomePage.jsx`:** Loads live featured pizzas & categories from `GET /api/pizzas?featured=true` with skeleton loading and graceful fallback UI (retains exact 6-scene *Cinematic Inferno* layout).
  - **`MenuPage.jsx` & `ProductDetailModal.jsx`:** Replaces `PREVIEW_MENU_ITEMS` with live `GET /api/pizzas` filtering/sorting, real stock badges (`Available` / `Low Stock` / `Out of Stock`), and server-controlled size pricing.
  - **`BuildPizzaPage.jsx` & `RealisticPizzaStage.jsx`:** Loads live ingredients from `GET /api/ingredients`, disables out-of-stock ingredients in real time, calls debounced `POST /api/builder/quote` for server-verified real-time INR totals, and preserves the exact realistic culinary 3D `Assembled` / `Exploded Layers` canvas.
  - **`CartContext.jsx`:** Stores canonical database IDs (`pizzaId`, `sizeId`, `customSelections`) alongside server-quoted totals; removes `isPreviewItem` labels for live catalog items while keeping Checkout payment clearly gated for Phase 05.
  - **`AdminDashboardPage.jsx`:** Connects `Overview` (live active/low-stock/out-of-stock counts), `Pizza Management` (create/edit/toggle active), `Ingredient Inventory` (create/edit/restock/adjust with idempotency keys & low-stock alert badges), and `Stock Movements` (live paginated ledger). Unimplemented Phase 05 tabs (`Orders`, `Payments`, `Reservations`) remain honestly marked pending.
- **Asset Mapping Strategy:** Map stored relative asset keys (e.g., `pizza-pepperoni.jpg`, `pizza-spicy-chicken.jpg`) cleanly to bundled Vite assets on the frontend so zero external URLs or broken images occur.

### Step 21 — Automated Testing, Security Verification & Visual QA
- **Backend Isolated Replica-Set Integration Tests:**
  - `server/tests/catalog.integration.test.js`: public menu filtering/sorting, recipe-derived stock unavailability, `POST /api/builder/quote` price calculation, tampering rejection (negative/wrong-category/out-of-stock/inactive IDs), NoSQL injection rejection.
  - `server/tests/adminCatalog.integration.test.js`: RBAC enforcement (`401` unauthenticated, `403` customer, `200/201` admin), CSRF enforcement on mutations, atomic `restock`/`adjust` transactions, concurrent adjustment guard (`availableStock >= reservedStock`), duplicate `idempotencyKey` rejection, and `stockAlertState` transitions (`normal` ↔ `low_stock` ↔ `out_of_stock`).
  - Full regression pass over all existing `47/47` Phase 02–03 backend tests.
- **Frontend Unit, Integration & Real Headless Chrome QA:**
  - Vitest + React Testing Library suites for live `MenuPage`, `BuildPizzaPage` (server quote + out-of-stock disable), and `AdminDashboardPage` (admin inventory restock/pizza create + customer 403).
  - Headless Chrome responsive verification (`360px`, `390px`, `768px`, `1024px`, `1440px`, `1920px`), `0` console/page errors, `0` broken images, `0` web-storage auth tokens.

---

## 3. Approval Checklist Before Starting Phase 04

Please confirm if you approve proceeding with **Phase 04** under this plan (starting with **Step 16–19 Backend** followed by **Step 20–21 Frontend & QA**), and let me know:
1. Should Phase 04 development and seeding continue targeting the **local persistent MongoDB replica set (`pizza_rush_local_dev`)** first (keeping live Atlas untouched until you fix IPv4 DNS and explicitly approve Atlas provisioning)? *(Recommended)*
2. Should `npm run dev:auth` (local capture mailbox) remain the default daily development command while `npm run dev:auth:gmail` stays reserved for explicitly approved real-email tests? *(Recommended)*
