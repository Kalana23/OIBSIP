# PHASE 02 — STEP 07: PIZZA RUSH Database Schema Design

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)
- **Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)
- **Database:** MongoDB Atlas Replica Set (`pizza_rush`, `atlas-chs1be-shard-0`)
- **ODM / Architecture:** Mongoose `9.13.6`, Node.js CommonJS (`server/models/`)
- **Date:** 2026-12-22

---

## 1. Database Architecture Overview

The PIZZA RUSH data layer is structured around **8 normalized-where-mutable, snapshot-where-historical** Mongoose collections designed for high-integrity e-commerce, real-time kitchen fulfillment, and inventory-safe checkout:

1. **Consistent Monetary Representation (Integer Minor Currency Units):**
   - Every monetary field across `Ingredient`, `Pizza`, `Order`, and `Payment` is stored as a **non-negative integer in minor currency units** (e.g., Indian paise where `29900` = ₹299.00 for `INR`).
   - Eliminates IEEE-754 floating-point precision bugs during tax, line-item, and payment-gateway reconciliation.
   - Currency codes use 3-letter uppercase ISO 4217 strings (default: `INR`).
2. **Historical Snapshot Immutability:**
   - `Order` stores embedded snapshots of item names, base prices, selected custom ingredients, unit/line totals, and delivery address at order-creation time so future catalog or price edits never corrupt past invoices.
3. **Separation of Concerns Between Payment & Fulfillment:**
   - `Order` separates `paymentStatus` from `fulfillmentStatus`. Unpaid orders default to `paymentStatus: "pending"` and `fulfillmentStatus: "awaiting_payment"` and are rejected at schema level if moved to confirmed kitchen/delivery states (`order_received`, `in_kitchen`, `sent_to_delivery`, `delivered`).
4. **Inventory Accounting & Explicit Reservation Lifecycle:**
   - `Ingredient` tracks `availableStock` (total physical stock on hand) and `reservedStock` (portion held by active pending orders), enforcing `0 <= reservedStock <= availableStock`. Sellable/unreserved stock is `availableStock - reservedStock`.
   - `Reservation` holds per-order reserved ingredient quantities with **no TTL index**, ensuring expired reservations are explicitly swept in a transaction that decrements `Ingredient.reservedStock` and records a `StockMovement` audit entry.
5. **Auditability & Idempotency:**
   - `StockMovement` records every stock mutation with a unique `idempotencyKey` to prevent duplicate deductions or releases under webhook or worker retries.

---

## 2. Entity Relationship Diagram (Mermaid)

```mermaid
erDiagram
    User ||--o{ AuthToken : "owns"
    User ||--o{ Order : "places"
    User ||--o{ StockMovement : "triggers (actor)"
    Pizza }o--|{ Ingredient : "recipe references"
    Order }o--o{ Pizza : "items reference"
    Order }o--o{ Ingredient : "customSelections reference"
    Order ||--o{ Payment : "settled by"
    Order ||--o| Reservation : "reserves stock via"
    Order ||--o{ StockMovement : "causes"
    Ingredient ||--o{ StockMovement : "audited by"
    Ingredient ||--o{ Reservation : "reserved in"

    User {
        ObjectId _id PK
        String fullName
        String email UK
        String passwordHash
        String role
        Boolean isEmailVerified
        Date emailVerifiedAt
        String accountStatus
        Date createdAt
        Date updatedAt
    }

    AuthToken {
        ObjectId _id PK
        ObjectId user FK
        String tokenHash UK
        String purpose
        Date expiresAt
        Date usedAt
        Date createdAt
        Date updatedAt
    }

    Ingredient {
        ObjectId _id PK
        String name UK
        String category UK
        Number priceAdjustment
        Number availableStock
        Number reservedStock
        Number lowStockThreshold
        String stockAlertState
        Date lastLowStockAlertAt
        Boolean isActive
        Date createdAt
        Date updatedAt
    }

    Pizza {
        ObjectId _id PK
        String name UK
        String description
        String image
        Array recipe
        Number basePrice
        String currency
        Boolean isActive
        Date createdAt
        Date updatedAt
    }

    Order {
        ObjectId _id PK
        String orderNumber UK
        ObjectId customer FK
        Array items
        Object deliveryAddress
        Number subtotalAmount
        Number taxAmount
        Number deliveryFeeAmount
        Number totalAmount
        String currency
        String paymentStatus
        String fulfillmentStatus
        Array statusHistory
        Date createdAt
        Date updatedAt
    }

    Payment {
        ObjectId _id PK
        ObjectId order FK
        String gateway
        String gatewayOrderId UK
        String gatewayPaymentId UK
        Boolean gatewaySignatureVerified
        Number amount
        String currency
        String verificationStatus
        Date verifiedAt
        Date failedAt
        Date refundedAt
        Date createdAt
        Date updatedAt
    }

    StockMovement {
        ObjectId _id PK
        ObjectId ingredient FK
        ObjectId order FK
        String movementType
        String adjustmentDirection
        Number quantity
        ObjectId actor FK
        String reason
        String idempotencyKey UK
        Date createdAt
        Date updatedAt
    }

    Reservation {
        ObjectId _id PK
        ObjectId order FK,UK
        Array items
        Date expiresAt
        String status
        Date consumedAt
        Date releasedAt
        String releaseReason
        Date createdAt
        Date updatedAt
    }
```

---

## 3. Collection Specifications (Fields, Types & Validation)

### 3.1 `users` (`server/models/User.js`)
Stores registered customers and administrators. No default admin account is seeded in this step.

| Field | Data Type | Required | Default | Constraints / Validation |
| :--- | :--- | :--- | :--- | :--- |
| `fullName` | `String` | Yes | — | `trim`, length `2..100` |
| `email` | `String` | Yes | — | `trim`, `lowercase`, max `254`, email regex, unique index |
| `passwordHash` | `String` | Yes | — | min length `20`, `select: false`, stripped in `toJSON`/`toObject` |
| `role` | `String` | Yes | `'customer'` | Enum: `['customer', 'admin']` |
| `isEmailVerified` | `Boolean` | Yes | `false` | Boolean |
| `emailVerifiedAt` | `Date` | No | `null` | Timestamp when verified |
| `accountStatus` | `String` | Yes | `'active'` | Enum: `['active', 'suspended', 'deactivated']` |
| `createdAt` / `updatedAt` | `Date` | Auto | — | Mongoose `timestamps: true` |

---

### 3.2 `authtokens` (`server/models/AuthToken.js`)
Stores cryptographic hashes of short-lived email verification, password reset, and refresh tokens. Plaintext tokens are never persisted.

| Field | Data Type | Required | Default | Constraints / Validation |
| :--- | :--- | :--- | :--- | :--- |
| `user` | `ObjectId` | Yes | — | Ref: `'User'` |
| `tokenHash` | `String` | Yes | — | `trim`, hex hash regex (`64..128` hex chars), `select: false`, stripped in `toJSON`, unique index |
| `purpose` | `String` | Yes | — | Enum: `['email_verification', 'password_reset', 'refresh_token']` |
| `expiresAt` | `Date` | Yes | — | Indexed with TTL `expireAfterSeconds: 0` |
| `usedAt` | `Date` | No | `null` | Single-use consumption timestamp |
| `createdAt` / `updatedAt` | `Date` | Auto | — | Mongoose `timestamps: true` |

---

### 3.3 `ingredients` (`server/models/Ingredient.js`)
Stores pizza builder components (bases, sauces, cheeses, vegetables, meats) and live inventory counters.

| Field | Data Type | Required | Default | Constraints / Validation |
| :--- | :--- | :--- | :--- | :--- |
| `name` | `String` | Yes | — | `trim`, length `2..100`, unique per `category` |
| `category` | `String` | Yes | — | Enum: `['base', 'sauce', 'cheese', 'vegetable', 'meat']` |
| `priceAdjustment` | `Number` | Yes | `0` | Non-negative integer minor currency units (`>= 0`) |
| `availableStock` | `Number` | Yes | `0` | Non-negative integer (total on-hand stock) |
| `reservedStock` | `Number` | Yes | `0` | Non-negative integer; validated `reservedStock <= availableStock` |
| `lowStockThreshold` | `Number` | Yes | `20` | Non-negative integer |
| `stockAlertState` | `String` | Yes | `'normal'` | Enum: `['normal', 'low_stock', 'out_of_stock']` |
| `lastLowStockAlertAt` | `Date` | No | `null` | Cooldown tracker to prevent alert spam |
| `isActive` | `Boolean` | Yes | `true` | Soft-disable without breaking order history |
| `unreservedStock` *(virtual)* | `Number` | — | — | Computed `Math.max(0, availableStock - reservedStock)` |
| `createdAt` / `updatedAt` | `Date` | Auto | — | Mongoose `timestamps: true` |

---

### 3.4 `pizzas` (`server/models/Pizza.js`)
Stores catalog pizzas, base prices, and ingredient recipes.

| Field | Data Type | Required | Default | Constraints / Validation |
| :--- | :--- | :--- | :--- | :--- |
| `name` | `String` | Yes | — | `trim`, length `2..120`, unique index |
| `description` | `String` | Yes | — | `trim`, length `5..500` |
| `image` | `String` | Yes | — | `trim`, max `500` |
| `recipe` | `[RecipeItem]` | Yes | — | Non-empty array; no duplicate `ingredient` ObjectIds |
| `recipe[].ingredient` | `ObjectId` | Yes | — | Ref: `'Ingredient'` |
| `recipe[].quantity` | `Number` | Yes | — | Positive integer (`>= 1`) |
| `basePrice` | `Number` | Yes | — | Non-negative integer minor currency units (`>= 0`) |
| `currency` | `String` | Yes | `'INR'` | Uppercase 3-letter ISO 4217 code |
| `isActive` | `Boolean` | Yes | `true` | Catalog visibility toggle |
| `createdAt` / `updatedAt` | `Date` | Auto | — | Mongoose `timestamps: true` |

---

### 3.5 `orders` (`server/models/Order.js`)
Stores customer orders, catalog/custom item & ingredient snapshots, delivery address snapshot, monetary totals, separated payment/fulfillment statuses, and status history.

| Field | Data Type | Required | Default | Constraints / Validation |
| :--- | :--- | :--- | :--- | :--- |
| `orderNumber` | `String` | No | — | `trim`, max `40`, unique sparse index |
| `customer` | `ObjectId` | Yes | — | Ref: `'User'` |
| `items` | `[OrderItem]` | Yes | — | Non-empty array (`>= 1`) |
| `items[].itemType` | `String` | Yes | `'catalog'` | Enum: `['catalog', 'custom']` |
| `items[].pizza` | `ObjectId` | Conditional | `null` | Ref: `'Pizza'`; required when `itemType === 'catalog'` |
| `items[].nameSnapshot` | `String` | Yes | — | `trim`, max `120` |
| `items[].basePriceSnapshot` | `Number` | Yes | — | Non-negative integer minor units |
| `items[].customSelections` | `[IngredientSnapshot]` | Conditional | `[]` | Required non-empty when `itemType === 'custom'`; snapshots `ingredient`, `nameSnapshot`, `categorySnapshot`, `unitPriceSnapshot`, `quantity` |
| `items[].quantity` | `Number` | Yes | — | Positive integer (`>= 1`) |
| `items[].unitTotalSnapshot` | `Number` | Yes | — | Non-negative integer minor units |
| `items[].lineTotalSnapshot` | `Number` | Yes | — | Non-negative integer; validated `=== unitTotalSnapshot * quantity` |
| `deliveryAddress` | `DeliveryAddress` | Yes | — | Embedded snapshot (`recipientName`, `phone`, `line1`, `line2`, `city`, `state`, `postalCode`, `country`) |
| `subtotalAmount` | `Number` | Yes | — | Non-negative integer minor units |
| `taxAmount` | `Number` | Yes | `0` | Non-negative integer minor units |
| `deliveryFeeAmount` | `Number` | Yes | `0` | Non-negative integer minor units |
| `totalAmount` | `Number` | Yes | — | Non-negative integer; validated `=== subtotalAmount + taxAmount + deliveryFeeAmount` |
| `currency` | `String` | Yes | `'INR'` | Uppercase 3-letter ISO 4217 code |
| `paymentStatus` | `String` | Yes | `'pending'` | Enum: `['pending', 'authorized', 'paid', 'failed', 'refunded']` |
| `fulfillmentStatus` | `String` | Yes | `'awaiting_payment'` | Enum: `['awaiting_payment', 'order_received', 'in_kitchen', 'sent_to_delivery', 'delivered', 'cancelled']`; confirmed states require `paymentStatus === 'paid'` (`delivered` allows `'paid'` or `'refunded'`) |
| `statusHistory` | `[StatusHistoryEntry]` | No | `[]` | Records `fulfillmentStatus`, `paymentStatus`, `changedBy` (`User`), `note`, `changedAt` |
| `createdAt` / `updatedAt` | `Date` | Auto | — | Mongoose `timestamps: true` |

**Fulfillment Status Mapping:**
- `awaiting_payment` -> Pre-payment draft/checkout hold (never confirmed)
- `order_received` -> **Order Received** (confirmed paid order)
- `in_kitchen` -> **In Kitchen**
- `sent_to_delivery` -> **Sent to Delivery**
- `delivered` -> Completed delivery
- `cancelled` -> Cancelled / expired before fulfillment

---

### 3.6 `payments` (`server/models/Payment.js`)
Tracks payment gateway transactions and server-side verification outcomes. Contains **zero** card number, expiry, or CVV fields.

| Field | Data Type | Required | Default | Constraints / Validation |
| :--- | :--- | :--- | :--- | :--- |
| `order` | `ObjectId` | Yes | — | Ref: `'Order'` |
| `gateway` | `String` | Yes | `'razorpay'` | Enum: `['razorpay', 'stripe']` |
| `gatewayOrderId` | `String` | Yes | — | `trim`, max `128`, unique per `gateway` |
| `gatewayPaymentId` | `String` | Conditional | — | `trim`, max `128`, partial unique per `gateway` (`$type: 'string'`); required when `verificationStatus === 'verified'` |
| `gatewaySignatureVerified` | `Boolean` | Yes | `false` | Records cryptographic signature verification |
| `amount` | `Number` | Yes | — | Non-negative integer minor currency units |
| `currency` | `String` | Yes | `'INR'` | Uppercase 3-letter ISO 4217 code |
| `verificationStatus` | `String` | Yes | `'created'` | Enum: `['created', 'pending', 'verified', 'failed', 'refunded']` |
| `verifiedAt` / `failedAt` / `refundedAt` | `Date` | No | `null` | Verification lifecycle timestamps |
| `createdAt` / `updatedAt` | `Date` | Auto | — | Mongoose `timestamps: true` |

---

### 3.7 `stockmovements` (`server/models/StockMovement.js`)
Append-only inventory audit ledger with idempotency protection.

| Field | Data Type | Required | Default | Constraints / Validation |
| :--- | :--- | :--- | :--- | :--- |
| `ingredient` | `ObjectId` | Yes | — | Ref: `'Ingredient'` |
| `order` | `ObjectId` | No | `null` | Ref: `'Order'` (populated for order-driven movements) |
| `movementType` | `String` | Yes | — | Enum: `['restock', 'reserve', 'release', 'consume', 'adjustment']` |
| `adjustmentDirection` | `String` | Conditional | — | Enum: `['increase', 'decrease']`; required when `movementType === 'adjustment'` |
| `quantity` | `Number` | Yes | — | Positive integer (`>= 1`) |
| `actor` | `ObjectId` | No | `null` | Ref: `'User'` (`null` for system background jobs) |
| `reason` | `String` | Yes | — | `trim`, length `3..300` |
| `idempotencyKey` | `String` | Yes | — | `trim`, length `8..128`, unique index |
| `createdAt` / `updatedAt` | `Date` | Auto | — | Mongoose `timestamps: true` |

---

### 3.8 `reservations` (`server/models/Reservation.js`)
Tracks temporary ingredient holds during customer checkout. **Intentionally excludes TTL deletion** so expired stock is always explicitly released back to `Ingredient.reservedStock`.

| Field | Data Type | Required | Default | Constraints / Validation |
| :--- | :--- | :--- | :--- | :--- |
| `order` | `ObjectId` | Yes | — | Ref: `'Order'`, unique index (1 reservation per order) |
| `items` | `[ReservationItem]` | Yes | — | Non-empty array; no duplicate `ingredient` ObjectIds; positive integer `quantity >= 1` |
| `expiresAt` | `Date` | Yes | — | Expiration deadline (non-TTL indexed with `status`) |
| `status` | `String` | Yes | `'active'` | Enum: `['active', 'consumed', 'released']` |
| `consumedAt` | `Date` | No | `null` | Set when payment succeeds and stock is consumed |
| `releasedAt` | `Date` | No | `null` | Set when expired/cancelled and stock is released |
| `releaseReason` | `String` | No | `''` | `trim`, max `200` |
| `createdAt` / `updatedAt` | `Date` | Auto | — | Mongoose `timestamps: true` |

---

## 4. Index Design Matrix

| Model | Index Keys | Options | Purpose |
| :--- | :--- | :--- | :--- |
| `User` | `{ email: 1 }` | `{ unique: true }` | Prevent duplicate user accounts; fast login lookup |
| `User` | `{ role: 1, accountStatus: 1 }` | — | Admin user management & active-account filtering |
| `AuthToken` | `{ tokenHash: 1 }` | `{ unique: true }` | Fast O(log n) hashed token lookup; prevent collisions |
| `AuthToken` | `{ user: 1, purpose: 1, usedAt: 1 }` | — | Invalidate prior unused tokens per user & purpose |
| `AuthToken` | `{ expiresAt: 1 }` | `{ expireAfterSeconds: 0 }` | **TTL index** automatically purging expired auth tokens |
| `Ingredient` | `{ name: 1, category: 1 }` | `{ unique: true }` | Prevent duplicate ingredient names within a category |
| `Ingredient` | `{ category: 1, isActive: 1 }` | — | Fast pizza-builder menu queries by category |
| `Ingredient` | `{ stockAlertState: 1, isActive: 1 }` | — | Admin low-stock and out-of-stock alerting dashboard |
| `Pizza` | `{ name: 1 }` | `{ unique: true }` | Prevent duplicate catalog pizza names |
| `Pizza` | `{ isActive: 1, basePrice: 1 }` | — | Active menu listing & price sorting |
| `Order` | `{ orderNumber: 1 }` | `{ unique: true, sparse: true }` | Human-readable unique order reference when assigned |
| `Order` | `{ customer: 1, createdAt: -1 }` | — | Customer order history pagination |
| `Order` | `{ fulfillmentStatus: 1, paymentStatus: 1, createdAt: -1 }` | — | Admin kitchen queue & delivery tracking board |
| `Payment` | `{ gateway: 1, gatewayOrderId: 1 }` | `{ unique: true }` | Prevent duplicate gateway orders |
| `Payment` | `{ gateway: 1, gatewayPaymentId: 1 }` | `{ unique: true, partialFilterExpression: { gatewayPaymentId: { $type: 'string' } } }` | Prevent duplicate captured payment records while allowing multiple uncaptured `created` records |
| `Payment` | `{ order: 1, createdAt: -1 }` | — | Payment attempt history for an order |
| `StockMovement` | `{ idempotencyKey: 1 }` | `{ unique: true }` | Enforce exactly-once stock mutation under retries |
| `StockMovement` | `{ ingredient: 1, createdAt: -1 }` | — | Ingredient inventory audit timeline |
| `StockMovement` | `{ order: 1, movementType: 1 }` | — | Order-level stock reconciliation |
| `Reservation` | `{ order: 1 }` | `{ unique: true }` | Prevent duplicate reservations for the same order |
| `Reservation` | `{ status: 1, expiresAt: 1 }` | **No TTL** | Fast sweeper query for expired `active` reservations without silent document deletion |

---

## 5. Security Considerations

1. **Password Hash Protection (`User`):** `passwordHash` enforces `select: false` (excluded from default queries) and is stripped in both `toJSON` and `toObject` transforms as defense-in-depth.
2. **Hashed-Only Authentication Tokens (`AuthToken`):** Schema rejects plaintext tokens via cryptographic hex hash validation (`64..128` hex characters), protects `tokenHash` with `select: false`, strips it from `toJSON`, and auto-expires tokens via TTL.
3. **PCI-DSS Scope Avoidance (`Payment`):** Card numbers, expiry dates, CVV, and raw gateway secrets are absent from the schema, and `strict: true` strips any unexpected fields passed to the model.
4. **Preventing Unpaid Fulfillment (`Order`):** Schema validation blocks creating or saving any order in `order_received`, `in_kitchen`, `sent_to_delivery`, or `delivered` while `paymentStatus` is `pending`, `authorized`, or `failed`.
5. **No Default Admin Credentials:** No hardcoded or default admin accounts exist in code or schemas.
6. **Secret & Environment Protection:** `server/.env` remains excluded via `.gitignore` and is never logged or exposed.

---

## 6. Business Invariants Requiring Future Atomic Updates & MongoDB Transactions

Schema validation alone operates on **one document in memory** and cannot prevent race conditions or multi-collection partial writes. Because MongoDB Atlas (`atlas-chs1be-shard-0`) has verified Replica Set transaction support, the following invariants **must** be implemented using atomic MongoDB operators and multi-document ACID transactions in Phases 03–05:

| Business Workflow | Required Invariant | Why Schema Validation Alone Is Insufficient | Required Atomic / Transactional Implementation |
| :--- | :--- | :--- | :--- |
| **1. Checkout & Stock Reservation** | Concurrent orders must never oversell `Ingredient.availableStock - Ingredient.reservedStock` | Two simultaneous checkouts can both read `unreservedStock = 5` and pass single-document validation | Inside a MongoDB session/transaction: update each `Ingredient` using an atomic conditional filter `{ _id, isActive: true, $expr: { $gte: [{ $subtract: ['$availableStock', '$reservedStock'] }, qty] } }` with `$inc: { reservedStock: qty }`, create `Order` (`pending` / `awaiting_payment`), create `Reservation` (`active`), and insert `StockMovement('reserve')` with unique `idempotencyKey`. Abort entire transaction if any ingredient lacks sufficient unreserved stock. |
| **2. Payment Verification & Order Confirmation** | Verified payment must transition `Payment`, `Order`, `Reservation`, `Ingredient`, and `StockMovement` atomically and idempotently | Webhook retries and client callbacks can race, causing double stock deduction or paid orders stuck in `awaiting_payment` | Inside a transaction: atomically guard `Payment` transition to `verified` (unique `gatewayPaymentId`), verify `Payment.amount === Order.totalAmount` and matching `currency`, update `Order` (`paymentStatus: 'paid'`, `fulfillmentStatus: 'order_received'`, push `statusHistory`), transition `Reservation` from `active -> consumed` (`consumedAt`), atomically `$inc: { availableStock: -qty, reservedStock: -qty }` on each `Ingredient`, update `stockAlertState` (`out_of_stock` / `low_stock`), and insert idempotent `StockMovement('consume')`. |
| **3. Expired Reservation Release / Order Cancellation** | Expired `active` reservations must release `Ingredient.reservedStock` exactly once | A concurrent payment callback and expiration sweeper could race on the same reservation | Inside a transaction: atomically claim the reservation with `findOneAndUpdate({ _id, status: 'active', expiresAt: { $lte: now } }, { $set: { status: 'released', releasedAt: now, releaseReason } })`; only if matched, decrement `Ingredient.reservedStock` (`$inc: { reservedStock: -qty }` guarded by `reservedStock: { $gte: qty }`), insert idempotent `StockMovement('release')`, and mark `Order.fulfillmentStatus = 'cancelled'`. |
| **4. Admin Restock & Manual Stock Adjustment** | Inventory edits must keep `availableStock`, `reservedStock`, `stockAlertState`, and `StockMovement` ledger consistent | Direct updates can violate `reservedStock <= availableStock` or drop audit entries on partial failure | Inside a transaction: for decreases, guard `{ _id, $expr: { $gte: [{ $subtract: ['$availableStock', qty] }, '$reservedStock'] } }`; atomically `$inc: { availableStock: delta }`, recompute `stockAlertState`, and write `StockMovement('restock' | 'adjustment')` with unique `idempotencyKey`. |
| **5. Single-Use AuthToken Consumption** | Verification and password-reset tokens must be usable at most once before `expiresAt` | Two parallel requests with the same token could both read `usedAt: null` | Use atomic `findOneAndUpdate({ tokenHash, purpose, usedAt: null, expiresAt: { $gt: now } }, { $set: { usedAt: now } })` inside a transaction paired with the `User` update (`isEmailVerified: true` or new `passwordHash`). |
| **6. Order Monetary Integrity** | `Order.subtotalAmount` must equal the sum of `items[].lineTotalSnapshot` computed strictly from server-side catalog/ingredient prices | Client payloads cannot be trusted; schema validates arithmetic consistency (`total === subtotal + tax + deliveryFee`) but not live catalog prices | Server-side checkout service must fetch authoritative `Pizza` and `Ingredient` prices from MongoDB inside the checkout flow and compute all snapshots and totals server-side. |
