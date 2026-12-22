# OIBSIP — PIZZA RUSH (*Hot. Fast. Delivered.*)

**Oasis Infobyte Internship (OIBSIP) — Level 03: Advanced Full-Stack Development**

This repository hosts **PIZZA RUSH**, a full-stack MERN pizza delivery application located in [`WebDev-L3-PizzaDelivery/`](WebDev-L3-PizzaDelivery/).

## Technology Stack

- **Frontend:** React 19, Vite 8 (`WebDev-L3-PizzaDelivery/client`)
- **Backend:** Node.js (CommonJS), Express 5, Mongoose 9, CORS, dotenv (`WebDev-L3-PizzaDelivery/server`)
- **Database:** MongoDB Atlas Replica Set (`pizza_rush`)
- **Testing:** Node.js built-in test runner (`node --test`)

## Current Development Status

- **Completed (Phase 02 Foundation):**
  - React + Vite frontend scaffold running on `http://localhost:5173`
  - Express backend server running on `http://localhost:5000` (`GET /`, `GET /api/health`, `GET /api/ready`, CORS, JSON error handling)
  - Live MongoDB Atlas replica-set integration (`pizza_rush`)
  - All 8 Mongoose models (`User`, `AuthToken`, `Ingredient`, `Pizza`, `Order`, `Payment`, `StockMovement`, `Reservation`)
  - Automated offline model validation tests and isolated local MongoDB replica-set integration tests (CRUD, indexes, TTL, transactions, concurrency, idempotency)
- **Not Yet Implemented (Upcoming Phases):**
  - Authentication routes & token workflows, menu/order/admin APIs, payment gateway integration, seed scripts, and frontend UI flows

## Quick Start

1. **Configure Environment (`WebDev-L3-PizzaDelivery/server/.env`):**
   Copy `server/.env.example` and replace placeholders (never commit `.env`):
   ```env
   PORT=5000
   MONGODB_URI=<your-mongodb-connection-string>
   ```
2. **Install & Run Backend:**
   ```powershell
   Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
   npm install
   npm run dev
   ```
3. **Install & Run Frontend:**
   ```powershell
   Set-Location D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\client
   npm install
   npm run dev
   ```
4. **Run Database Tests (from `WebDev-L3-PizzaDelivery/server`):**
   ```powershell
   npm run test:offline
   npm run test:integration
   ```

For full setup details, schema documentation, and Phase 02 QA reports, see [`WebDev-L3-PizzaDelivery/README.md`](WebDev-L3-PizzaDelivery/README.md).
