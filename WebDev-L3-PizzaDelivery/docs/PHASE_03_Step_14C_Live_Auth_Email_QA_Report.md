# PHASE 03 — STEP 14C: Controlled Live Authentication & Email End-to-End Verification QA Report

- **Project:** PIZZA RUSH (*Hot. Fast. Delivered.*)
- **Internship:** Oasis Infobyte OIBSIP — Level 03 (Advanced Full-Stack Development)
- **Target Database:** MongoDB Atlas `pizza_rush` (Replica Set, `TLSv1.3`, `3` auth collections, `14` indexes)
- **Approved Controlled Test Mailbox:** `pizzarush.notifications+qa14c@gmail.com` *(developer ownership confirmed)*
- **Current Execution Stage:** **COMPLETE & SIGNED OFF (GO)** — All **25 / 25** live Atlas & Gmail E2E scenarios (`A-01`–`E-07`) passed, **3 / 3** real emails delivered & verified, scoped cleanup verified (`0` remaining docs, `3` collections, `14` indexes), **47 / 47** isolated test blocks passed, and restored local dev servers verified (`AUTH_ENABLED=false`, `EMAIL_ENABLED=false`)
- **Companion Docs:**
  - [PHASE_03_Atlas_Migration_and_Activation_Plan.md](./PHASE_03_Atlas_Migration_and_Activation_Plan.md)
  - [PHASE_03_Step_14B_Atlas_Provisioning_QA_Report.md](./PHASE_03_Step_14B_Atlas_Provisioning_QA_Report.md)
- **Date:** 2026-12-24 *(Final Sign-Off Completed 2026-12-25)*

---

## 1. Executive Summary

Built, validated in isolation, and executed a guarded, developer-controlled live authentication and email end-to-end verification workflow (`server/scripts/liveAuthEmailQa.js`) running in a **separate loopback-only ephemeral test backend process (`127.0.0.1`, OS-assigned port)** with **process-local overrides only**—leaving `server/.env`, the normal backend (`AUTH_ENABLED=false`, `EMAIL_ENABLED=false`), and the React frontend completely untouched.

- **Controlled Live Execution (`--execute-live --confirm-mailbox=pizzarush.notifications+qa14c@gmail.com`):** **`PASS`** (`appliedWrites: true`, `emailsSent: 3` -> `verification: 1`, `passwordReset: 1`, `passwordChanged: 1`). All **25 / 25** live scenarios (`A-01`–`E-07`) passed against live MongoDB Atlas `pizza_rush` (`TLSv1.3`) and real Gmail SMTP (`smtp.gmail.com:465`).
- **Scoped Cleanup & Post-Run Live Atlas Verification:** Ownership-verified cleanup deleted exactly `1` user, `2` auth tokens, and `4` auth sessions (`0` remaining records). Both the harness `postCleanupSchema` check and independent read-only post-run verification (`npm run qa:live-auth:preflight` + `db.stats()`) confirmed **3** collections (`users`, `authtokens`, `authsessions`), **14** total indexes, **0** documents, and **0** conflicts.
- **Isolated Automated Verification (`npm test`):** All **9** automated test suites passed (**47 / 47** test blocks, `0` failures, `42.37 s`, `LEFTOVER_TEMP_DIRS=0`), including **4 / 4** dedicated Step 14C harness and regression test blocks.
- **Normal Runtime & Safeguards Restored:** Local backend (`GET /`, `/api/health`, `/api/ready` -> `HTTP 200 READY`, `POST /api/auth/login` -> `HTTP 503 AUTH_DISABLED`) and React frontend (`http://localhost:5173/` -> `HTTP 200`) verified; all 5 safety flags remain `false` and `server/.env` remains untouched and Git-ignored.
- **Final Step 14C QA Totals:** **49 PASS / 0 FAIL / 0 NOT TESTED**.
- **Final Recommendation:** **GO — PHASE 03 STEP 14C COMPLETE & SIGNED OFF**; ready for explicit developer approval to proceed to **STEP 15**.

---

## 2. Files Created and Modified

| Action | File Path | Purpose |
| :--- | :--- | :--- |
| **Created** | `server/scripts/liveAuthEmailQa.js` | Guarded live E2E QA harness (`--preflight` read-only default; explicit `--execute-live --confirm-mailbox=...` gated mode; loopback ephemeral server; process-local config; 3-email guarded SMTP wrapper; hidden interactive token entry; ownership-verified scoped cleanup) |
| **Created** | `server/tests/liveAuthEmailQa.integration.test.js` | Isolated local MongoDB replica-set + in-memory transport QA suite testing approval guards, recipient lock, 3-email cap, all 25 E2E scenarios, secret redaction, failure-recovery cleanup, and ownership refusal |
| **Modified** | `server/package.json` | Added `test:live-qa-harness`, `qa:live-auth`, `qa:live-auth:preflight`, and included `liveAuthEmailQa.integration.test.js` in `npm test` (zero new dependencies added) |
| **Created** | `docs/PHASE_03_Step_14C_Live_Auth_Email_QA_Report.md` | This QA verification report and Windows CMD manual runbook |

*(Unmodified: `server/.env`, `server/server.js`, `server/app.js`, all models/routes/services/middleware, all frontend files, and live Atlas data.)*

---

## 3. Read-Only Pre-Flight Verification Results

| Check ID | Verification Check | Expected Result | Actual Result | Status |
| :--- | :--- | :--- | :--- | :---: |
| `PRE-01` | Normal backend root (`GET http://localhost:5000/`) | HTTP `200` | HTTP `200` | **PASS** |
| `PRE-02` | Normal backend health (`GET http://localhost:5000/api/health`) | HTTP `200` | HTTP `200` | **PASS** |
| `PRE-03` | Normal backend readiness (`GET http://localhost:5000/api/ready`) | HTTP `200 READY` | HTTP `200 READY` (`database.status: "connected"`, `ping: "ok"`, `latencyMs: 1148`) | **PASS** |
| `PRE-04` | Frontend availability (`GET http://localhost:5173/`) | HTTP `200` | HTTP `200` | **PASS** |
| `PRE-05` | Live Atlas `pizza_rush` connectivity & topology | `pingOk: true`, `replicaSet`, `TLSv1.3` | `pingOk: true` (`175 ms`), `topology: "replicaSet"`, `transactionsSupported: true`, `TLSv1.3` (`authorized: true`) | **PASS** |
| `PRE-06` | Live Atlas schema state (`users`, `authtokens`, `authsessions`) | `3` collections, `14` indexes, `0` docs, `0` conflicts, `0` non-auth collections | `verifiedCollections: 3`, `verifiedAppIndexes: 11`, `verifiedDefaultIdIndexes: 3`, `totalVerifiedIndexes: 14`, `unexpectedDocuments: 0`, `conflicts: 0`, `nonAuthCollections: []` | **PASS** |
| `PRE-07` | Live SMTP verification (`npm run smtp:smoke` & `qa:live-auth:preflight`) | `verifyOk: true`, strict TLS, `emailsSent: 0` | `smtp.gmail.com:465`, `secure: true`, `tlsRejectUnauthorized: true`, `verifyOk: true` (`2352 ms`), `emailsSent: 0` | **PASS** |
| `PRE-08` | Normal backend safety flags preserved | All 5 flags `false` | `AUTH_ENABLED: false`, `EMAIL_ENABLED: false`, `COOKIE_ALLOW_INSECURE_HTTP: false`, `autoCreate: false`, `autoIndex: false` | **PASS** |
| `PRE-09` | Git environment-file protection | `server/.env` ignored & untouched | `.gitignore:69:.env` ignores `WebDev-L3-PizzaDelivery/server/.env`; untracked and unmodified | **PASS** |
| `PRE-10` | Auth route contracts & temporary loopback test server design | All 10 `/api/auth/*` endpoints + ephemeral `GET /api/qa/admin-only` RBAC probe; `Secure=true` cookies preserved even on loopback API calls | Verified in `app.js`, `authRoutes.js`, and isolated E2E test (`HARN-02`) | **PASS** |

---

## 4. Controlled E2E Test Matrix (`A-01`–`E-07`)

> **Verified Live & Isolated Coverage:** Every scenario below passed both in the **isolated local MongoDB replica-set suite** AND during the developer-executed **controlled live MongoDB Atlas (`pizza_rush`) + real Gmail SMTP (`smtp.gmail.com:465`)** run on `2026-12-25` (verified from the sanitized `--execute-live` JSON output).

| Case ID | Stage | Test Scenario | Expected Result | Isolated Harness Result | Live Atlas / Gmail Result |
| :--- | :---: | :--- | :--- | :---: | :---: |
| `A-01` | A | Customer registration (`POST /api/auth/register`) | HTTP `202` generic message, no JWT or raw token in response | **PASS** | **PASS** *(HTTP 202 generic)* |
| `A-02` | A | Registered DB user record & password hash | `role: "customer"`, `isEmailVerified: false`, `accountStatus: "active"`, `$scrypt$` hash (no plaintext) | **PASS** | **PASS** *(defaults + scrypt hash)* |
| `A-03` | A | Verification `AuthToken` persistence | Exactly 1 unused `email_verification` hashed token linked to tracked user ID | **PASS** | **PASS** *(1 unused hashed token)* |
| `B-01` | B | Real verification email dispatch | Exactly 1 verification email accepted by SMTP to `pizzarush.notifications+qa14c@gmail.com` only | **PASS** *(in-memory)* | **PASS** *(1 real SMTP email)* |
| `B-02` | B | Login rejected before email verification | HTTP `403 EMAIL_NOT_VERIFIED` | **PASS** | **PASS** *(HTTP 403)* |
| `B-03` | B | Manual Gmail inbox receipt & private token entry | Developer confirms email in Gmail and pastes token/link privately (no echo/log) | **PASS** *(simulated)* | **PASS** *(64-char hash matched)* |
| `B-04` | B | Password-bound verification rejects wrong password | HTTP `401`, account remains unverified | **PASS** | **PASS** *(HTTP 401)* |
| `B-05` | B | Password-bound verification succeeds (`POST /api/auth/verify-email`) | HTTP `200`, no JWT issued, `isEmailVerified: true` & `emailVerifiedAt` set in DB | **PASS** | **PASS** *(HTTP 200, no JWT)* |
| `B-06` | B | Verification token replay rejected | HTTP `400` on second submission of consumed token | **PASS** | **PASS** *(HTTP 400)* |
| `C-01` | C | Invalid credentials login rejected | HTTP `401` generic invalid-credentials response | **PASS** | **PASS** *(HTTP 401)* |
| `C-02` | C | Verified customer login (`POST /api/auth/login`) | HTTP `200`, `accessToken` in JSON, `refreshToken` absent from JSON, `Cache-Control: no-store` | **PASS** | **PASS** *(HTTP 200, `no-store`)* |
| `C-03` | C | Protected profile (`GET /api/auth/me`) | HTTP `200`, sanitized customer profile (`passwordHash` excluded) | **PASS** | **PASS** *(HTTP 200 sanitized)* |
| `C-04` | C | Customer denied admin-only resource (`GET /api/qa/admin-only`) | HTTP `403 FORBIDDEN` | **PASS** | **PASS** *(HTTP 403)* |
| `D-01` | D | Refresh cookie security attributes | `pizza_rush_rt` with `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/auth`, host-only (no `Domain=`) | **PASS** | **PASS** *(all attributes verified)* |
| `D-02` | D | Refresh token rotation (`POST /api/auth/refresh`) | HTTP `200`, new `accessToken`, rotated `pizza_rush_rt` distinct from prior cookie | **PASS** | **PASS** *(HTTP 200, rotated)* |
| `D-03` | D | Multiple independent sessions | Second login creates 2nd active `AuthSession` (`activeCount === 2`) | **PASS** | **PASS** *(2 active sessions)* |
| `D-04` | D | Single-session logout isolation (`POST /api/auth/logout`) | HTTP `200`, Session 1 `/me` & `/refresh` rejected (`401`), Session 2 `/me` remains `200` | **PASS** | **PASS** *(S1 401, S2 200)* |
| `D-05` | D | Logout-all devices (`POST /api/auth/logout-all`) | HTTP `200`, Session 2 `/me` & `/refresh` rejected (`401`) | **PASS** | **PASS** *(HTTP 200, S2 401)* |
| `E-01` | E | Forgot-password (`POST /api/auth/forgot-password`) & real reset email | HTTP `202` generic response; 1 password reset email accepted by SMTP | **PASS** *(in-memory)* | **PASS** *(HTTP 202, 1 real SMTP email)* |
| `E-02` | E | Manual Gmail reset email receipt & private token entry | Developer confirms email in Gmail and pastes reset token/link privately (no echo/log) | **PASS** *(simulated)* | **PASS** *(64-char hash matched)* |
| `E-03` | E | Password reset (`POST /api/auth/reset-password`) | HTTP `200`, no JWT issued, password updated & credential version incremented atomically | **PASS** | **PASS** *(HTTP 200, no JWT)* |
| `E-04` | E | Real password-changed security notification | 1 notification email sent and confirmed by developer in Gmail (`yes`) | **PASS** *(in-memory)* | **PASS** *(1 real SMTP email confirmed)* |
| `E-05` | E | Reset token replay rejected | HTTP `400` on second use of consumed reset token | **PASS** | **PASS** *(HTTP 400)* |
| `E-06` | E | Pre-reset sessions revoked after password reset | Prior active access JWT and refresh cookie both rejected (`401`) | **PASS** | **PASS** *(old JWT & cookie 401)* |
| `E-07` | E | Old password rejected & new password accepted | Old password login `401`; new password login & `/me` `200` | **PASS** | **PASS** *(old 401, new 200)* |

---

## 5. Isolated Automated Verification Results

Executed `npm test` in the sandboxed environment (zero outbound network access, zero Atlas writes, zero real emails):

### 5.1 Dedicated Step 14C Harness Suite (`npm run test:live-qa-harness`)

| Test ID | Test Block | Verified Controls | Status |
| :--- | :--- | :--- | :---: |
| `HARN-01` | Write approval guard, CLI restrictions, recipient lock & 3-email budget | Default `--preflight` read-only; rejects `--execute-live` without `--confirm-mailbox`; blocks `--token`/`--password`/`--secret` CLI args; rejects unapproved recipients & unowned `SMTP_USER`; enforces hard 1+1+1=3 email budget; non-zero CLI exit code | **PASS** |
| `HARN-02` | Isolated E2E Stages A–E, secret redaction, scoped cleanup & schema preservation | Runs all 25 E2E checks (`A-01`–`E-07`) with `emailsSent: 3`; verifies zero raw tokens/JWTs/`$scrypt$` hashes/SMTP pass in output; deletes exact test user + linked tokens/sessions; confirms 3 collections & 14 indexes preserved with `0` docs | **PASS** |
| `HARN-03` | Guardrails, failure-recovery cleanup & strict ownership-checked deletion | Rejects unprovisioned DB, wrong target DB, and unexpected pre-existing documents (`appliedWrites: false`, `emailsSent: 0`); simulated crash after Stage A still cleans up tracked user & token cleanly; ownership mismatch refuses deletion and leaves unrelated user untouched | **PASS** |
| `HARN-04` | Stage B-04 Regression — Gmail redirect links, wrapped URLs, Windows CMD hidden paste & stale token detection | Unwraps single/double-encoded Gmail redirect URLs (`?q=`), CRLF-wrapped URLs/tokens, angle-bracketed links, and Windows TTY bracketed-paste sequences; detects stale/malformed tokens at Stage B-03; full isolated E2E passes `B-04` (`HTTP 401`) through `E-07` | **PASS** |

### 5.2 Full 9-Suite Regression Verification (`npm test`)

| Suite | File (`server/tests/`) | Test Blocks | Passed | Failed | Status |
| :--- | :--- | :---: | :---: | :---: | :---: |
| Offline Models | `models.offline.test.js` | 9 | 9 | 0 | **PASS** |
| DB Integration | `models.integration.test.js` | 5 | 5 | 0 | **PASS** |
| Auth & RBAC | `auth.integration.test.js` | 6 | 6 | 0 | **PASS** |
| Email Verification | `emailVerification.integration.test.js` | 5 | 5 | 0 | **PASS** |
| SMTP Safety | `smtpSafety.test.js` | 4 | 4 | 0 | **PASS** |
| Password Reset | `passwordReset.integration.test.js` | 5 | 5 | 0 | **PASS** |
| Session Management | `session.integration.test.js` | 5 | 5 | 0 | **PASS** |
| Auth Schema Provisioning | `provisionAuthSchema.integration.test.js` | 4 | 4 | 0 | **PASS** |
| Live Auth/Email QA Harness | `liveAuthEmailQa.integration.test.js` | 4 | 4 | 0 | **PASS** |
| **TOTAL** | **All 9 Automated Suites** | **47** | **47** | **0** | **PASS (`42.37 s`, `LEFTOVER_TEMP_DIRS=0`)** |

---

## 6. Manual Execution Instructions for Windows CMD (`cmd.exe`)

> **Approval Gate:** Do NOT run Step 2 below until you have confirmed ownership of `pizzarush.notifications@gmail.com` (which receives `+qa14c` alias mail) and explicitly approve sending **3** real test emails and writing temporary test records to `pizza_rush`.

### Step 1 — Optional Read-Only Preflight Confirmation (Zero Writes, Zero Emails)
```cmd
cd /d D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
npm run qa:live-auth:preflight
```
Confirm exit code `0`, `"status": "PASS"`, `"appliedWrites": false`, `"emailsSent": 0`, `"verifiedCollections": 3`, `"totalVerifiedIndexes": 14`, and `"verifyOk": true`.

### Step 2 — Controlled Live End-to-End Execution (Manual Developer Command)
```cmd
cd /d D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
npm run qa:live-auth -- --execute-live --confirm-mailbox=pizzarush.notifications+qa14c@gmail.com
```

### Step 3 — Manual Email Confirmation & Private Token Entry Workflow
During execution, the script pauses privately at three points:
1. **Verification Email (`Verify your PIZZA RUSH account`):**
   - Open Gmail for `pizzarush.notifications@gmail.com` and locate the message sent to `pizzarush.notifications+qa14c@gmail.com`.
   - Copy the verification link (or only the raw token after `#token=`) and paste it into the CMD prompt, then press `Enter`. **Input is hidden (no terminal echo).**
2. **Password Reset Email (`Reset your PIZZA RUSH password`):**
   - Locate the password reset message in Gmail.
   - Copy the reset link (or raw token after `#token=`), paste it into the hidden CMD prompt, and press `Enter`.
3. **Password Changed Security Notification (`Your PIZZA RUSH password has been changed`):**
   - Confirm the third email arrived in Gmail with **no passwords or tokens** in its content, then type `yes` and press `Enter`.

> **Strict Handling Rules:**
> - **NEVER** paste raw verification tokens, reset tokens, JWTs, or cookies into AI chat, screenshots, logs, QA reports, command-line arguments, or Git.
> - Only share the **sanitized final JSON summary** printed by the script (which automatically redacts all secrets and tokens).
> - Total real emails sent by a single run are strictly capped at **3** (`1` verification + `1` password reset + `1` password-changed notification).

### Step 4 — Post-Run Read-Only Verification
After completion, confirm the database is back to `0` documents and all 3 collections / 14 indexes remain intact:
```cmd
npm run qa:live-auth:preflight
```

---

## 7. Scoped Cleanup & Failure Recovery Plan

- **Ownership-Verified Deletion:** Immediately upon user registration, the harness records the exact MongoDB `_id` (`trackedUserId`). Before deleting anything, `cleanupScopedTestRecords()` re-reads the user document and verifies **both** `email === "pizzarush.notifications+qa14c@gmail.com"` AND `fullName === "Pizza Rush QA14C Customer"`, and verifies every `AuthToken` and `AuthSession` document to be removed has `user === trackedUserId`. If ownership cannot be confirmed, cleanup **aborts and reports** instead of deleting.
- **Exact Delete Filters Only:** Deletes ONLY `{ user: trackedUserId }` from `authtokens` and `authsessions`, and ONLY `{ _id: trackedUserId, email: approvedTestEmail }` from `users`. Never performs broad deletes and never drops collections, databases, or indexes.
- **Guaranteed Cleanup on Error / Ctrl+C:** Cleanup executes automatically inside the `catch` path on any mid-run error or `Ctrl+C` prompt cancellation, and the `finally` block unconditionally drains the email dispatcher, closes the temporary loopback HTTP server, and closes the isolated Mongoose connection.
- **Normal Backend Protection:** Because overrides are strictly process-local, `server/.env` and the running normal backend (`AUTH_ENABLED=false`, `EMAIL_ENABLED=false`, `COOKIE_ALLOW_INSECURE_HTTP=false`) are never altered.

---

## 8. Final Step 14C QA Summary (`PASS / FAIL / NOT TESTED`)

| Category | PASS | FAIL | NOT TESTED | Notes |
| :--- | :---: | :---: | :---: | :--- |
| Read-Only Preflight & Security (`PRE-01`–`PRE-10`) | 10 | 0 | 0 | Backend, frontend, Atlas `pizza_rush`, 3 collections / 14 indexes, SMTP `verifyOk: true`, `.env` & safety flags |
| Isolated Step 14C Harness Suite (`HARN-01`–`HARN-04`) | 4 | 0 | 0 | Approval guards, recipient/budget lock, 25 isolated E2E checks, secret redaction, failure recovery, ownership cleanup, Gmail/CMD paste regression |
| Full Regression Suites (`npm test`, 9 suites) | 9 | 0 | 0 | **47 / 47** test blocks passed (`42.37 s`, `LEFTOVER_TEMP_DIRS=0`) |
| Post-Execution Read-Only Atlas & Dev Server Verification | 1 | 0 | 0 | `qa:live-auth:preflight` `PASS`, `db.stats()` `3` collections / `14` indexes / `0` docs, restored dev servers `HTTP 200`, `POST /api/auth/login` `503` |
| Controlled Live Atlas & Gmail E2E Scenarios (`A-01`–`E-07`) | 25 | 0 | 0 | All 25 scenarios verified `PASS`, `emailsSent: 3` (`1+1+1`), scoped cleanup verified (`1` user, `2` tokens, `4` sessions deleted; `0` remaining) |
| **TOTAL** | **49** | **0** | **0** | **100% PASS — Zero failures, zero untested scenarios** |

---

## 9. Remaining Risks & Final Recommendation

### Remaining Risks
- **Transient Network / Gmail Delivery Latency:** Gmail delivery typically takes 3–15 seconds; if a message arrives in Spam/Promotions or is delayed, the developer can wait briefly before pasting the token without affecting the 60m/15m token windows.
- **Process Termination via Hard Kill (`SIGKILL`):** Normal errors and `Ctrl+C` trigger automatic scoped cleanup; a hard OS termination (`taskkill /F`) mid-run could leave the single fictional test user (`pizzarush.notifications+qa14c@gmail.com`) in `users`, which subsequent preflight runs will immediately detect (`unexpectedDocuments > 0`) and report without overwriting.
- **Future Browser Cookie Jar Note:** This API-level harness preserves `Secure=true` cookies (`COOKIE_ALLOW_INSECURE_HTTP=false`) on loopback HTTP because it inspects `Set-Cookie` headers directly; future browser-based local HTTP testing with React on `http://localhost:5173` will still require either local HTTPS or explicitly scoped non-production loopback `COOKIE_ALLOW_INSECURE_HTTP=true`.

### Final Recommendation
- **PHASE 03 — STEP 14C Final Sign-Off (2026-12-25):** **GO (COMPLETE & SIGNED OFF)** — **49 PASS / 0 FAIL / 0 NOT TESTED**. All 25 live E2E scenarios (`A-01`–`E-07`), all 3 real Gmail email flows (`1` verification, `1` password reset, `1` password-changed notification), ownership-verified scoped cleanup (`0` remaining docs, `3` collections, `14` indexes), all 47 isolated test blocks, and normal dev server safeguards are verified.
- **PHASE 03 — STEP 15 (Frontend Authentication UI & Secure Session Integration):** **GO — Ready for Explicit Developer Approval** (not yet started).

---

## 10. TLS Connectivity Failure Diagnosis & Safe Recovery Addendum (2026-12-25)

### 10.1 Observed Failure
After the system restart on `2026-12-25`, manual execution of both `npm run qa:live-auth:preflight` and `npm run qa:live-auth -- --execute-live ...` failed closed before any database writes or emails:
- **Error:** `SSL routines:ssl3_read_bytes:tlsv1 alert internal error` (`SSL alert number 80`, OpenSSL code `0A000438`, Node code `ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR`)
- **Safety State Verified:** `tls.authorized: false`, `tls.protocol: null`, `appliedWrites: false`, `emailsSent: 0`, all 5 normal safety flags preserved (`false`).

### 10.2 Systematic Root-Cause Evidence

| Diagnostic Area | Method / Command | Observed Evidence | Finding |
| :--- | :--- | :--- | :--- |
| **1. TLS Code Comparison** | Line-by-line review of `liveAuthEmailQa.js` vs `provisionAuthSchema.js` + running `npm run db:provision:auth:dry-run` | Both scripts share identical `ensureSrvDnsResolvers()`, `probeShardTls()` (`rejectUnauthorized: true`, `minVersion: TLSv1.2`, `servername: shard.name`), and `verifyAtlasTlsHandshake()`. Re-running `npm run db:provision:auth:dry-run` (which passed on 2026-12-24) failed with the **exact same** `SSL alert number 80` (`0A000438`). | **No code regression or defect** |
| **2. Runtime & Driver Compatibility** | Inspected versions & OpenSSL stack | `Node.js v25.8.2`, `OpenSSL 3.5.5`, `mongoose 9.13.6`, `mongodb 7.9.1` (`win32 x64`) — identical to 2026-12-24 when Atlas connected over `TLSv1.3` (`authorized: true`). | **Compatible (unchanged)** |
| **3. Gmail SMTP Independence** | `npm run smtp:smoke` (verify-only, 0 emails sent) | `status: "PASS"`, `smtp.gmail.com:465`, `secure: true`, `tlsRejectUnauthorized: true`, `tlsMinVersion: TLSv1.2`, `verify.ok: true` (`2603 ms`), `emailSent: false`. | **PASS — OpenSSL/TLS & SMTP healthy** |
| **4. Atlas DNS/SRV & TCP** | Read-only SRV lookup + TCP probe on port `27017` | Initial loopback DNS `["127.0.0.1"]` switched cleanly to `["1.1.1.1", "8.8.8.8"]`; `_mongodb._tcp.<cluster>` resolved **3** shards; all **3/3** shards resolved IPv4 and accepted raw TCP connections (`258 ms`, `224 ms`, `214 ms`). | **PASS — DNS & port 27017 open** |
| **5. Per-Shard TLS & Official Driver** | Direct `tls.connect` (with SNI) on all 3 shards + read-only `mongoose.createConnection` ping | All **3/3** shards returned `ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR` (`SSL alert number 80`). Official MongoDB driver threw `MongooseServerSelectionError` (`ReplicaSetNoPrimary`) explicitly citing **Atlas IP whitelist rejection**. | **FAIL — Atlas edge proxy rejected client IP at TLS SNI** |
| **6. Public IP After Restart** | Read-only public IP check (`https://api.ipify.org`) | Current public IPv4 address: **`<developer-public-ip>`** *(redacted for Git privacy)* (HTTPS TLS succeeded cleanly). | **Dynamic ISP IPv4 changed / not allowlisted on Atlas** |

### 10.3 Verified Root Cause
**External Environment Blocker (Not a Code Defect):** After the system restart / new ISP lease, the developer workstation's current public IPv4 address (**`<developer-public-ip>`**) is not allowlisted in **MongoDB Atlas Network Access** (or the Atlas cluster is paused). On MongoDB Atlas shared/multi-tenant proxy infrastructure, TCP port `27017` accepts the initial socket, reads the client's TLS `ClientHello` SNI hostname to identify the tenant cluster, and immediately aborts the handshake with **TLS Alert 80 (`tlsv1 alert internal error`)** when the source IP is blocked by the cluster's IP Access List. Both our preflight script and the official MongoDB driver failed closed identically without performing writes or sending emails.

### 10.4 Code Changes & Verification Results (2026-12-25)
- **Code Changes Applied:** **None** (no code defect was confirmed; strict TLS verification, fail-closed error handling, and secret redaction functioned exactly as intended).
- **Isolated Regression Suite (`npm test`):** **46 / 46** test blocks passed across all **9** suites (`0` failures, `35.59 s`, `LEFTOVER_TEMP_DIRS=0`).
- **Live Read-Only Preflight (`npm run qa:live-auth:preflight`):** **FAIL / BLOCKED** (`SSL alert number 80`, `appliedWrites: false`, `emailsSent: 0`, all 5 safety flags `false`).
- **Git & Environment Security:** `.gitignore:69:.env` verified; `server/.env` untouched; zero commits or pushes.

### 10.5 Required Safe Manual Remediation (Developer Action)
1. Sign in to **MongoDB Atlas** -> select the **PIZZA RUSH** project -> **Security -> Network Access**.
2. Confirm the Atlas cluster status is **Active** (not paused).
3. Add **only your current specific public IPv4 address** (`<developer-public-ip>/32` — **do NOT use `0.0.0.0/0`**) and wait until its status shows **Active**.
4. Re-run the read-only preflight check from Windows CMD:
   ```cmd
   cd /d D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
   npm run qa:live-auth:preflight
   ```
5. Only after `qa:live-auth:preflight` returns `"status": "PASS"` (`"authorized": true`, `"protocol": "TLSv1.3"`, `"verifiedCollections": 3`, `"totalVerifiedIndexes": 14`, `"verifyOk": true`), proceed with the approved manual live E2E command in Section 6.

---

## 11. Live Email Verification Stage B-04 Failure Diagnosis & Recovery Addendum (2026-12-25)

### 11.1 Live Run #1 Observation (After Atlas IP Allowlist Recovery)
After updating the Atlas IP Access List, read-only preflight passed (`TLSv1.3`, `3` collections, `14` indexes, `0` conflicts, Gmail SMTP `verifyOk: true`). During manual live execution:
- **Passed:** `A-01`, `A-02`, `A-03`, `B-01` (real verification email delivered to Gmail), `B-02` (`403 EMAIL_NOT_VERIFIED`), and `B-03`.
- **Failed at `B-04`:** `"Stage B4 failed: wrong password during verification returned 400, expected 401."`
- **Automatic Scoped Cleanup:** Verified **PASS** (`users: 1`, `authtokens: 1`, `authsessions: 0` deleted; `0` remaining records; post-cleanup preflight passed).

### 11.2 Verified Root Cause
- **Backend Auth Pipeline (`/api/auth/verify-email`):** **Zero defects confirmed.**
  - `wrongPassword` (`Qa14cWrong!A9#<24hex>z`, 39 chars) satisfies `verifyEmailSchema`.
  - `authService.verifyEmail()` intentionally checks the SHA-256 hash of `token` in `authtokens` *before* checking the password (`HTTP 400 INVALID_VERIFICATION_TOKEN` if the token does not match an active token, `HTTP 401 INVALID_CREDENTIALS` when the active token matches and the password is wrong).
  - The expected `HTTP 401` assertion in Stage B-04 is correct and was **not** weakened or changed.
- **Confirmed Defects Strictly Inside `server/scripts/liveAuthEmailQa.js`:**
  1. **`extractTokenInput()` failed on real-world Gmail links & wrapped pastes:**
     - Gmail HTML button links (`https://www.google.com/url?q=http://localhost:5173/verify-email%23token%3D...&source=gmail...`) percent-encode `#` as `%23` and `=` as `%3D`, so `/#token=([^&\s]+)/i` failed to match and passed the entire Gmail redirect URL into `/api/auth/verify-email`.
     - Multi-line wrapped links copied from Gmail (`\r\n` inside the 64-char hex token) were truncated at the first whitespace character.
     - Enclosing delimiters (`<...>`, quotes) and ANSI bracketed-paste sequences (`\x1b[200~...\x1b[201~`) were captured as part of the token string.
  2. **`promptHiddenLine()` raw TTY paste handling on Windows CMD / Terminal:**
     - Appended raw ANSI escape sequences (`\x1b[200~` / `\x1b[201~`) and control bytes into `buffer`, truncated multi-line pastes at the first `\r`/`\n`, and did not ignore stray leading `\n` from CRLF pairs.
  3. **Weak Stage B-03 / E-02 token validation:**
     - Checked only `token.length < 16`, allowing Gmail-wrapped, truncated, ANSI-polluted, or stale tokens to falsely mark Stage B-03 as `PASS` and then fail with an unexplained `HTTP 400` at Stage B-04.
  4. **Missing API error code in Stage B-04 error output:**
     - Did not surface the safe JSON `code` (`VALIDATION_ERROR` vs `INVALID_VERIFICATION_TOKEN`).

### 11.3 Isolated Reproduction (Before Fix)
Reproduced identically against an isolated local MongoDB replica set by feeding a synthetic Gmail redirect URL (`https://www.google.com/url?q=http://localhost:5173/verify-email%23token%3D<64hex>&source=gmail`) into `runLiveAuthEmailQa`:
- Reproduced exact failure: `A-01..B-03: PASS`, then `"Stage B4 failed: wrong password during verification returned 400, expected 401."`, with `cleanupVerified: true`.

### 11.4 Minimal Corrective Fix & Regression Tests
- **Modified:** `server/scripts/liveAuthEmailQa.js` ONLY *(backend auth routes, controllers, services, validators, and `server/.env` untouched)*:
  - Added `stripTerminalEscapeSequences()` and `isValidRawHexToken()` (strict 64-char hex matching `crypto.randomBytes(32).toString('hex')`).
  - Hardened `extractTokenInput()` to unwrap Gmail/Google redirect URLs (`?q=` single/double percent-encoded), tolerate CRLF/line wraps inside `#token=` or raw tokens, and strip angle brackets/quotes/ANSI sequences.
  - Hardened `promptHiddenLine()` to strip ANSI/bracketed-paste sequences, ignore stray leading newlines, coalesce multi-line Windows CMD paste bursts via an 80 ms debounce, and remain strictly hidden (zero terminal echo).
  - Added `acquireVerifiedToken()` in Stage B-03 and Stage E-02 to verify strict 64-char hex format and active SHA-256 hash match against `AuthToken` (without exposing tokens or hashes), offering up to 2 clean interactive retries on accidental bad/stale paste.
  - Surfaced safe JSON error `code` in Stage B-04 failure messages while keeping expected status strictly `HTTP 401`.
- **Modified:** `server/tests/liveAuthEmailQa.integration.test.js`:
  - Added targeted regression test block **`STEP 14C Regression — Gmail redirect links, wrapped URLs, Windows CMD hidden paste, and stale token detection`** covering Gmail redirect URLs (single & double encoded), CRLF-wrapped URLs/tokens, angle-bracketed URLs, simulated Windows TTY bracketed multi-line paste bursts, stale token detection at Stage B-03, and full isolated E2E (`A-01`–`E-07`) passing `B-04` (`HTTP 401`) through `E-07` (`HTTP 200`).

### 11.5 Post-Fix Verification Results (2026-12-25)
- **Full Isolated Regression Suite (`npm test`):** **47 / 47** test blocks passed across all **9** suites (`0` failures, `41.29 s`, `LEFTOVER_TEMP_DIRS=0`).
- **Live Read-Only Preflight (`npm run qa:live-auth:preflight`):** **`PASS`** (`exit code 0`, `appliedWrites: false`, `emailsSent: 0`, `TLSv1.3` `authorized: true` `406 ms`, `pingOk: true` `89 ms`, `3` collections, `14` indexes, `0` unexpected documents, `0` conflicts, `smtp.gmail.com:465` `verifyOk: true` `1805 ms`, all 5 normal safety flags `false`).
- **Git & Environment Security:** `.gitignore:69:.env` verified; `server/.env` untouched; zero commits or pushes.

### 11.6 Recommended Manual Retest Procedure (Windows CMD)
1. *(Optional)* Delete or ignore the old verification email from Live Run #1 so you do not accidentally copy the stale token from that deleted run.
2. Confirm clean preflight and run the controlled live verification from Windows CMD:
   ```cmd
   cd /d D:\Projects\OIBSIP\WebDev-L3-PizzaDelivery\server
   npm run qa:live-auth:preflight
   npm run qa:live-auth -- --execute-live --confirm-mailbox=pizzarush.notifications+qa14c@gmail.com
   ```
3. When prompted for the **verification** link/token (and later the **password reset** link/token):
   - Open the **newest** email just delivered to `pizzarush.notifications@gmail.com`.
   - You may paste **either** the copied "Verify Email Address" button link (even if Gmail-wrapped), the plain-text link (even if line-wrapped), or the raw 64-character hex token, then press `Enter`. Input remains hidden; if a stale/malformed paste occurs, the prompt will safely report the sanitized reason and allow up to 2 retries.
4. Type `yes` when prompted to confirm receipt of **`Your PIZZA RUSH password has been changed`**.
5. After completion, verify clean post-run state (`0` documents, `3` collections, `14` indexes):
   ```cmd
   npm run qa:live-auth:preflight
   ```

---

## 12. Final Live Execution Sign-Off & Post-Execution Verification Addendum (2026-12-25)

### 12.1 Prior Incident Resolution Summary
- **Incident 1 (Atlas TLS `SSL alert number 80`):** Root cause confirmed as dynamic ISP public IPv4 change (`<developer-public-ip>`) after restart; resolved by updating MongoDB Atlas Network Access IP Access List (`TLSv1.3`, `authorized: true` restored).
- **Incident 2 (Stage `B-04` `HTTP 400` vs `401`):** Root cause confirmed strictly inside `liveAuthEmailQa.js` (`extractTokenInput` failing on Gmail redirect / wrapped links, raw TTY paste handling, weak B-03 check); fixed in `liveAuthEmailQa.js` and covered by targeted regression tests (`HARN-04`) without altering `/api/auth/verify-email` or weakening expected `HTTP 401`.

### 12.2 Verified Controlled Live Execution Summary (`--execute-live`)
Reviewed developer-provided sanitized JSON output (`status: "PASS"`, `mode: "execute-live"`, zero secrets/tokens exposed):
- **Live Preflight Inside Run:** `pizza_rush` (`pingOk: true` `144 ms`, `replicaSet`, `TLSv1.3` `authorized: true` `271 ms`, `3` collections, `14` indexes, `0` unexpected docs, `0` conflicts), Gmail SMTP (`smtp.gmail.com:465`, `tlsRejectUnauthorized: true`, `verifyOk: true` `2905 ms`).
- **Real Email Delivery Verified (`emailsSent: 3` to `pizzarush.notifications+qa14c@gmail.com` ONLY):**
  - Verification email: `1` (token received & verified privately in `B-03`–`B-05`)
  - Password reset email: `1` (token received & verified privately in `E-02`–`E-03`)
  - Password-changed security notification: `1` (receipt confirmed by developer in `E-04`)
- **All 25 Live E2E Scenarios Verified `PASS`:** `A-01`, `A-02`, `A-03`, `B-01`, `B-02`, `B-03`, `B-04`, `B-05`, `B-06`, `C-01`, `C-02`, `C-03`, `C-04`, `D-01`, `D-02`, `D-03`, `D-04`, `D-05`, `E-01`, `E-02`, `E-03`, `E-04`, `E-05`, `E-06`, `E-07`.
- **Scoped Cleanup Verified:** `attempted: true`, `verified: true`, `aborted: false`, `deleted: { users: 1, authtokens: 2, authsessions: 4 }`, `remainingForTestUser: { users: 0, authtokens: 0, authsessions: 0 }`, `postCleanupSchema: { verifiedCollections: 3, totalVerifiedIndexes: 14, totalDocuments: 0 }`.

### 12.3 Independently Verified Post-Execution Checks (2026-12-25 — Strictly Read-Only)

| Check ID | Verification Check | Actual Verified Result | Status |
| :--- | :--- | :--- | :---: |
| `POST-14C-01` | Read-only live preflight (`npm run qa:live-auth:preflight`) | Exit `0`, `status: "PASS"`, `TLSv1.3` (`authorized: true`), `pingOk: true` (`103 ms` / `206 ms`), `verifiedCollections: 3`, `totalVerifiedIndexes: 14`, `unexpectedDocuments: 0`, `nonAuthCollections: []`, `conflicts: 0`, `smtp.gmail.com:465` `verifyOk: true` (`2406 ms` / `1791 ms`), `appliedWrites: false`, `emailsSent: 0` | **PASS** |
| `POST-14C-02` | Direct read-only Atlas `db.stats()` & index audit | `pizza_rush` (`MongoDB 8.0.40-patch-1d3ae863dea`, `replicaSet`, `readWrite@pizza_rush`): `collections: 3` (`users`, `authtokens`, `authsessions`), `objects: 0`, `dataSizeBytes: 0`, `indexes: 14` | **PASS** |
| `POST-14C-03` | Full 9-suite isolated regression (`npm test`) | **47 / 47** test blocks passed (`0` failures, `42.37 s`, `LEFTOVER_TEMP_DIRS=0`) | **PASS** |
| `POST-14C-04` | Normal backend & frontend dev servers restored | Backend: `GET /` `200`, `GET /api/health` `200`, `GET /api/ready` `200 READY` (`1452 ms`), `POST /api/auth/login` `503 AUTH_DISABLED`; Frontend: `GET http://localhost:5173/` `200` | **PASS** |
| `POST-14C-05` | Environment & Git security | `.gitignore:69:.env` ignores `WebDev-L3-PizzaDelivery/server/.env`; all 5 safety flags confirmed `false`; zero commits or pushes | **PASS** |
| `POST-14C-06` | Individual live E2E JSON summary (`A-01`–`E-07`, `emailCounts`, `cleanup`) | Reviewed sanitized `--execute-live` JSON output: **25 / 25** scenarios `PASS`, `emailCounts: 1+1+1=3`, `cleanup.verified: true`, zero secrets exposed | **PASS** |

### 12.4 Final Signed-Off QA Totals
- **Final Totals:** **49 PASS / 0 FAIL / 0 NOT TESTED**
- **Final Gate Decision:** **GO — PHASE 03 STEP 14C COMPLETE & SIGNED OFF.** Ready for explicit developer approval before starting **STEP 15**.



