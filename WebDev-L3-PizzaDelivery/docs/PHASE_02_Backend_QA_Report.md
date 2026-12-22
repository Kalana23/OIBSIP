# PHASE 02 — STEP 05B: Backend QA Verification Report

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)
- **Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)
- **Phase:** PHASE 02 — STEP 05B: Backend QA Verification
- **Project Directory:** `D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery`
- **Date:** 2026-12-22
- **Runtime Environment:** Windows (PowerShell 5.1), Node.js `v25.8.2`, Express `5.3.0`, Mongoose `9.13.6`, CORS `2.8.6`, dotenv `18.0.10`, Vite `8.4.5`
- **QA Role:** Senior Software Quality Assurance Engineer & MERN Stack Code Reviewer

---

## 1. Executive Summary

A full pre-MongoDB quality assurance review was conducted on the PIZZA RUSH backend server (`server/server.js`, `server/package.json`, `server/.env.example`), Git/environment security rules, runtime scripts (`npm run dev` and `npm start`), and frontend regression (`client/`).

During initial testing, **3 backend defects** (`DEF-01`, `DEF-02`, `DEF-03`) and **1 runtime environment issue** (`ENV-01`, frontend stopped after system restart) were identified. All confirmed defects were resolved within the approved backend server scope, the React frontend was restarted without modifying frontend source code, and every affected test case was re-executed and confirmed **PASS**.

- **Total Test Cases Executed:** 17
- **Initial Pass / Fail:** 13 PASS / 4 FAIL (initial run)
- **Post-Fix Pass / Fail / Not Tested:** 17 PASS / 0 FAIL / 0 NOT TESTED
- **Final QA Recommendation:** **GO**

---

## 2. QA Test Execution Matrix (Final Verified Results)

| Test Case ID | Category | Test Scenario | Expected Result | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-01** | Project Structure | Verify project directory layout under `D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery` | Contains `client/`, `server/`, `docs/`, and `screenshots/` | Verified `client`, `docs`, `screenshots`, and `server` present | **PASS** |
| **TC-02** | Project Structure | Inspect `server/` contents and `server/package.json` configuration | `main: "server.js"`, `type: "commonjs"`, `dev: "node --watch server.js"`, `start: "node server.js"` | Exact match verified in `server/package.json`; `server.js`, `.env.example`, `package-lock.json`, and `node_modules/` present | **PASS** |
| **TC-03** | Project Structure | Confirm all required backend dependencies are installed and resolvable | `express`, `mongoose`, `cors`, `dotenv` installed in `server/node_modules` | Resolved via Node.js: `express@5.3.0`, `mongoose@9.13.6`, `cors@2.8.6`, `dotenv@18.0.10` | **PASS** |
| **TC-04** | Code Quality | Validate `server/server.js` syntax, structure, and error handling | Zero syntax errors; clean CommonJS Express setup; `EADDRINUSE` handling; JSON 404 & global error middleware | `node --check server.js` exited `0` (`SYNTAX_OK`); structured CommonJS setup with 404, malformed JSON 400, 500, and server error handlers | **PASS** |
| **TC-05** | Code Quality | Verify environment-based `PORT` configuration (default `5000` + custom override) | Defaults to `5000` when `PORT` unset; binds to custom `PORT` when set | Default started on `http://localhost:5000`; `PORT=5001` started on `http://localhost:5001` and returned HTTP `200` on `/api/health` | **PASS** |
| **TC-06** | Backend API | `GET http://localhost:5000/` | HTTP `200`, JSON with `success: true`, `project: "PIZZA RUSH"`, `version: "1.0.0"`, `message: "PIZZA RUSH API is running!"` | HTTP `200`, `application/json; charset=utf-8`, body `{"success":true,"project":"PIZZA RUSH","version":"1.0.0","message":"PIZZA RUSH API is running!"}` | **PASS** |
| **TC-07** | Backend API | `GET http://localhost:5000/api/health` | HTTP `200`, JSON health payload with `success`, `status`, `service`, `uptime`, `timestamp` | HTTP `200`, `application/json; charset=utf-8`, body `{"success":true,"status":"OK","service":"PIZZA RUSH API","uptime":28,"timestamp":"2026-12-22T05:49:34.028Z"}` | **PASS** |
| **TC-08** | Backend API | `GET http://localhost:5000/api/unknown-route` (unknown endpoint) | HTTP `404` with consistent JSON error payload | HTTP `404`, `application/json; charset=utf-8`, body `{"success":false,"message":"Route not found: GET /api/unknown-route"}` *(passed after DEF-02 fix)* | **PASS** |
| **TC-09** | Backend API | `POST http://localhost:5000/api/health` with malformed JSON `{invalid json` | HTTP `400` with sanitized JSON error payload (no HTML stack trace) | HTTP `400`, `application/json; charset=utf-8`, body `{"success":false,"message":"Invalid JSON payload."}` *(passed after DEF-03 fix)* | **PASS** |
| **TC-10** | CORS Testing | `GET` & `OPTIONS` preflight with allowed origin `Origin: http://localhost:5173` | Allowed; `Access-Control-Allow-Origin: http://localhost:5173` and `Access-Control-Allow-Credentials: true` present | `GET /` (`200`), `GET /api/health` (`200`), and `OPTIONS /api/health` (`204`) all returned `ACAO: http://localhost:5173`, `ACAC: true`, `Vary: Origin` | **PASS** |
| **TC-11** | CORS Testing | `GET` & `OPTIONS` preflight with unauthorized origin `Origin: http://unauthorized.example.com` | Not granted CORS access; `Access-Control-Allow-Origin` header absent | Both `GET /api/health` (`200`) and `OPTIONS /api/health` (`204`) omitted `Access-Control-Allow-Origin` *(passed after DEF-01 fix)* | **PASS** |
| **TC-12** | Frontend Regression | Verify React + Vite frontend on `http://localhost:5173/` without modifying frontend code | Frontend responds HTTP `200` and serves React modules cleanly | Restarted `npm run dev` in `client/` after system restart; `GET /`, `GET /src/main.jsx`, and `GET /src/App.jsx` all returned HTTP `200` *(passed after ENV-01 resolution)* | **PASS** |
| **TC-13** | Git & Security | Verify `node_modules` and `.env` / `.env.*` files are ignored by Git | `git check-ignore` confirms exclusion for `server/node_modules`, `server/.env`, `server/.env.local`, `client/node_modules`, `client/.env` | Confirmed via `git check-ignore -v` matching `.gitignore` rules (`node_modules/`, `.env`, `.env.*`) | **PASS** |
| **TC-14** | Git & Security | Verify `server/.env.example` is NOT ignored and contains no secrets | Negated by `!.env.example`; contains only `PORT=5000` | `git check-ignore -v` confirmed `!.env.example` negation; file content is strictly `PORT=5000` | **PASS** |
| **TC-15** | Git & Security | Inspect `git status` for unintended files or leaked credentials | Only intended project files appear; no `node_modules` or real `.env` files listed | `git status --untracked-files=all --short WebDev-L3-PizzaDelivery` lists only `client/` source/config files and `server/.env.example`, `package.json`, `package-lock.json`, `server.js` | **PASS** |
| **TC-16** | Runtime Verification | Verify `npm run dev` (`node --watch server.js`) startup and watch reload | Starts cleanly on port `5000` and automatically reloads on `server.js` save | Started cleanly on `http://localhost:5000` and auto-restarted (`Restarting 'server.js'`) upon editing `server.js` | **PASS** |
| **TC-17** | Runtime Verification | Verify `npm start` (`node server.js`) without duplicate backend processes | Starts cleanly on port `5000`, serves `GET /` and `GET /api/health` with HTTP `200`, and stops cleanly | Verified `npm start` on `5000` (`GET /` -> `200`, `GET /api/health` -> `200`) and `PORT=5001` (`GET /api/health` -> `200`) after temporarily stopping dev task; zero duplicate processes | **PASS** |

---

## 3. Identified Defects

| Defect ID | Severity | Related Test(s) | Description |
| :--- | :--- | :--- | :--- |
| **DEF-01** | Medium | TC-11 | In `server/server.js`, CORS was configured with a static string (`origin: 'http://localhost:5173'`). As a result, `cors` unconditionally emitted `Access-Control-Allow-Origin: http://localhost:5173` on every response—including `GET` and `OPTIONS` requests sent with an unauthorized `Origin: http://unauthorized.example.com` header—instead of withholding the `Access-Control-Allow-Origin` header for disallowed origins. |
| **DEF-02** | Low | TC-08 | Requests to unknown endpoints (e.g., `GET /api/unknown-route`) fell through to Express's default HTML 404 handler (`Content-Type: text/html; charset=utf-8`) instead of returning a structured JSON 404 response consistent with a REST API. |
| **DEF-03** | Medium | TC-09 | Malformed JSON request bodies (`POST` with `Content-Type: application/json` and invalid JSON) hit Express's default HTML 400 error handler and logged an unhandled `SyntaxError` stack trace, with no centralized JSON error-handling middleware in place. |
| **ENV-01** | Operational (Non-Code) | TC-12 | The React + Vite dev server on `http://localhost:5173` had stopped following the system restart (`Unable to connect to the remote server`). |

---

## 4. Fixes Applied

All fixes were strictly scoped to `server/server.js` and runtime recovery, with zero changes to frontend source code and no out-of-scope features (no MongoDB, authentication, or payments added):

1. **Fixed `DEF-01` in `server/server.js`:**
   - Replaced static string `origin: 'http://localhost:5173'` with an explicit allowlist array `const ALLOWED_ORIGINS = ['http://localhost:5173'];` passed as `origin: ALLOWED_ORIGINS` to `cors(...)`.
   - Verified that `Access-Control-Allow-Origin: http://localhost:5173` is now emitted **only** when the request's `Origin` matches `http://localhost:5173`, and omitted for unauthorized origins and requests without an `Origin` header.
2. **Fixed `DEF-02` in `server/server.js`:**
   - Added a 404 catch-all middleware returning HTTP `404` JSON:
     `{ "success": false, "message": "Route not found: <METHOD> <URL>" }`.
3. **Fixed `DEF-03` in `server/server.js`:**
   - Added a centralized Express error-handling middleware (`(err, req, res, next)`) returning sanitized JSON HTTP `400` (`{ "success": false, "message": "Invalid JSON payload." }`) for malformed JSON bodies and sanitized JSON HTTP `500` for unexpected errors.
4. **Resolved `ENV-01`:**
   - Restarted only the project's React frontend (`npm run dev` in `client/`) in its own background terminal on `http://localhost:5173/` without modifying any frontend files.

---

## 5. Retest Results

Every test case impacted by the fixes and runtime recovery was re-executed after saving `server/server.js`:

| Defect / Env ID | Retested Case(s) | Post-Fix Verification Evidence | Retest Status |
| :--- | :--- | :--- | :--- |
| **DEF-01** | TC-10, TC-11 | `Origin: http://localhost:5173` -> `GET /` (`200`), `GET /api/health` (`200`), `OPTIONS /api/health` (`204`) all returned `Access-Control-Allow-Origin: http://localhost:5173`. `Origin: http://unauthorized.example.com` -> `GET /api/health` (`200`) and `OPTIONS /api/health` (`204`) returned empty/absent `Access-Control-Allow-Origin`. | **PASS** |
| **DEF-02** | TC-08 | `GET http://localhost:5000/api/unknown-route` returned `HTTP/1.1 404 Not Found`, `Content-Type: application/json; charset=utf-8`, body `{"success":false,"message":"Route not found: GET /api/unknown-route"}`. | **PASS** |
| **DEF-03** | TC-09 | `POST http://localhost:5000/api/health` with `{invalid json` returned `HTTP/1.1 400 Bad Request`, `Content-Type: application/json; charset=utf-8`, body `{"success":false,"message":"Invalid JSON payload."}`. | **PASS** |
| **ENV-01** | TC-12 | `GET http://localhost:5173/` (`200`), `GET /src/main.jsx` (`200`), `GET /src/App.jsx` (`200`); Vite `v8.4.5` ready in `1204 ms` with zero frontend code modifications. | **PASS** |
| **Regression** | TC-04, TC-05, TC-06, TC-07, TC-16, TC-17 | `node --check server.js` (`SYNTAX_OK`), `npm run dev` auto-reloaded cleanly, `npm start` verified on port `5000` and `PORT=5001`. | **PASS** |

---

## 6. Remaining Issues

- **Blocking Issues:** None.
- **Non-Blocking Observations (for future phases):**
  1. `server/package.json` still retains the default npm placeholder `"test"` script (`echo "Error: no test specified" && exit 1`), which is expected until automated unit/integration tests are introduced in a later phase.
  2. `X-Powered-By: Express` header is currently enabled by default; `app.disable('x-powered-by')` or `helmet` can be added during security hardening in a future phase.
  3. `ALLOWED_ORIGINS` is currently hardcoded to `['http://localhost:5173']` per Phase 02 requirements; it can be extended with `process.env.CLIENT_URL` during environment/deployment configuration in later phases.

---

## 7. Final QA Recommendation

### **GO**

The PIZZA RUSH backend server meets all Phase 02 architectural, functional, CORS, runtime, and Git/security requirements, with all 17 QA test cases verified **PASS** and zero remaining blockers. The project is approved to proceed to MongoDB integration upon user confirmation.
