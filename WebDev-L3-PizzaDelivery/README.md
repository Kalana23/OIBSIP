# PIZZA RUSH — *Hot. Fast. Delivered.*

**Oasis Infobyte Internship (OIBSIP) — Level 03: Advanced Full-Stack Development**

PIZZA RUSH is a full-stack MERN pizza delivery web application being built in structured engineering phases with security, inventory integrity, and automated verification from the ground up.

---

## Technology Stack

- **Frontend (`client/`):** React `19`, Vite `8`
- **Backend (`server/`):** Node.js (CommonJS), Express `5`, CORS, `dotenv`
- **Database & ODM:** MongoDB Atlas (Replica Set, database `pizza_rush`), Mongoose `9`
- **Testing:** Node.js built-in test runner (`node --test`) for offline schema validation and isolated temporary local MongoDB replica-set integration testing

---

## Current Development Status (Phase 02 Foundation Complete)

### Implemented & Verified
- **Frontend Scaffold:** React + Vite development server running on `http://localhost:5173`.
- **Express Backend Server (`server/server.js`):**
  - `GET /` — API metadata endpoint
  - `GET /api/health` — Process liveness endpoint
  - `GET /api/ready` — Live MongoDB readiness probe (`HTTP 200` when connected & pingable; `HTTP 503` when unavailable)
  - Strict CORS allowlist (`http://localhost:5173`) and centralized JSON `404` / `400` / `500` error handling
- **Database Layer (`server/config/db.js`):** Reusable Mongoose connection manager with timeout handling, duplicate-connection guard, credential-redacted logging, ping, and topology checks.
- **Database Schemas & Models (`server/models/`):**
  - `User`, `AuthToken`, `Ingredient`, `Pizza`, `Order`, `Payment`, `StockMovement`, `Reservation`
  - Consistent integer minor currency units, inventory constraints, separated payment/fulfillment statuses, and index definitions
- **Automated Database Test Suites (`server/tests/`):**
  - Offline schema/validation suite (`models.offline.test.js`)
  - Isolated local MongoDB replica-set CRUD, index, TTL, transaction commit/rollback, concurrency, and idempotency suite (`models.integration.test.js`)

### Planned for Upcoming Phases (Not Yet Implemented)
- User authentication routes, email verification, and password reset flows
- Pizza catalog, custom pizza builder, cart, order placement, and admin inventory APIs
- Payment gateway integration (Razorpay / Stripe webhook & signature verification)
- Automated reservation-expiration sweeper job and low-stock email notifications
- Database seeding scripts and full frontend UI integration

---

## Project Structure

```text
WebDev-L3-PizzaDelivery/
├── client/          # React + Vite frontend
├── server/          # Express + Mongoose backend
│   ├── config/      # Database connection module (db.js)
│   ├── models/      # 8 Mongoose schemas & models
│   ├── tests/       # Offline and isolated replica-set integration tests
│   ├── .env.example # Environment variable template (placeholders only)
│   └── server.js    # Express server entry point
├── docs/            # Architecture and Phase 02 QA verification reports
└── screenshots/     # Project screenshots (reserved for UI phases)
```

---

## Local Installation

### Prerequisites
- Node.js (v20+ recommended; verified on `v25.8.2`)
- npm
- A MongoDB Atlas cluster (free M0 replica set recommended) for live backend connectivity
- Local `mongod` executable installed for running isolated replica-set integration tests

### 1. Install Backend Dependencies
```powershell
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
npm install
```

### 2. Install Frontend Dependencies
```powershell
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\client
npm install
```

---

## Environment Variable Setup

Copy `server/.env.example` to `server/.env` and replace the placeholders with your own values. **Never commit `server/.env` or real credentials to Git.**

```env
PORT=5000
MONGODB_URI=<your-mongodb-connection-string>
```

Example placeholder format for MongoDB Atlas targeting the `pizza_rush` database:

```env
PORT=5000
MONGODB_URI=mongodb+srv://<username>:<password>@<cluster-host>/pizza_rush?retryWrites=true&w=majority
```

---

## Running the Application

### Start Backend Server (`http://localhost:5000`)
```powershell
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
npm run dev      # Development mode (node --watch server.js)
# or
npm start        # Standard mode (node server.js)
```

### Start Frontend Dev Server (`http://localhost:5173`)
```powershell
Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\client
npm run dev
```

---

## Database Test Commands

Run from `WebDev-L3-PizzaDelivery/server`:

```powershell
# 1. Offline schema, validation, security & index definition tests (no DB required)
npm run test:offline

# 2. Isolated local MongoDB replica-set CRUD, index, TTL, transaction & concurrency tests
#    (Spins up a temporary local mongod on a dynamic port; never connects to Atlas)
npm run test:integration

# 3. Run both test suites
npm test
```

---

## Phase 02 Documentation & QA Reports

- [Backend QA Report](docs/PHASE_02_Backend_QA_Report.md)
- [MongoDB Integration Report](docs/PHASE_02_MongoDB_Integration_Report.md)
- [Database Schema Design](docs/PHASE_02_Database_Schema_Design.md)
- [Database Models QA Report](docs/PHASE_02_Database_Models_QA_Report.md)
- [Database Integration QA Report](docs/PHASE_02_Database_Integration_QA_Report.md)
