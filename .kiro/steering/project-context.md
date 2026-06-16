# TestEngine — Project Context & Implementation Reference

## What This Project Is

TestEngine is a **self-hosted, autonomous QA framework** that runs on `http://127.0.0.1:8000`. It takes a target web application URL, login credentials, and an XLSX/CSV test case file — then autonomously authenticates (including OTP), executes every test case, and produces an HTML report. No cloud dependencies. Runs entirely on the local machine.

**Tech stack:** Node.js (CommonJS), Playwright, Express, XLSX, multer, dotenv, LangChain/LangGraph (optional, disabled by default).

**Start command:** `npm start` → runs `node server.js`

---

## Directory Structure

```
final-tool/
├── server.js                  ← Express API server, all HTTP routes, pipeline orchestration
├── package.json
├── .env                       ← API keys + SERVER_PORT (no real values committed)
├── .gitignore                 ← Ignores node_modules, .env, configs/tmp, reports, evidence, test_suites
├── frontend/
│   ├── index.html             ← Main dashboard UI (Tailwind CSS, Material Symbols, no framework)
│   ├── history.html           ← Report history page (search + filter)
│   └── main.js                ← Frontend logic — handles all button clicks, file upload, log polling
├── src/
│   ├── codegen/               ← NEW: Autonomous endpoint-driven pipeline (primary feature)
│   ├── suite/                 ← Test case loading, execution, auth, reporting
│   ├── discovery/             ← Playwright + Crawl4AI site crawler
│   ├── mapping/               ← XLSX case → API endpoint matching (fuzzy, legacy pipeline)
│   ├── openapi/               ← OpenAPI spec synthesis from discovered network events
│   ├── export/                ← Bruno collection exporter
│   ├── schemathesis/          ← Schemathesis property-based API test runner
│   ├── upgrade/               ← Post-discovery pipeline (OpenAPI → Bruno → Schemathesis)
│   └── utils/                 ← configLoader, logger, screenshot, etc.
├── configs/
│   ├── suite-config.json      ← Base config (all placeholder URLs, no real credentials)
│   ├── discovery-config.json  ← Base discovery config (placeholder URLs)
│   ├── discovery-config-controlled-template.json
│   ├── test-auth-manual-otp.json
│   ├── test-public-site.json
│   ├── test-safe-exploration.json
│   ├── service-seeds.json     ← Optional API service prefix hints
│   ├── private/               ← gitignored, user puts real configs here
│   └── tmp/                   ← gitignored, per-run configs written here by server
├── test_suites/admin/         ← gitignored, XLSX/CSV files uploaded by user go here
├── reports/                   ← gitignored, all HTML/JSON reports written here
└── evidence/                  ← gitignored, screenshots from test runs
```

---

## Three Run Modes (server routes + frontend buttons)

### 1. Autonomous Codegen Suite ← PRIMARY, RECOMMENDED
**Route:** `POST /api/v1/run-codegen`  
**Button:** "Run Autonomous Codegen Suite" (gradient green-blue, top button)  
**Agent:** `src/agent-codegen-suite.js`

This is the main pipeline we built. It reads the **Endpoints column directly from the XLSX** — no discovery or fuzzy matching needed. Flow:

1. User submits `target_url` + optional `backend_url` + credentials
2. `server.js` `buildConfig()` builds a complete per-run config in `configs/tmp/`
3. `agent-codegen-suite.js` authenticates via Playwright UI (OTP supported, prompted in terminal)
4. `codegenSuiteRunner.js` loads every XLSX row, parses the Endpoints cell
5. For each endpoint, `scriptGenerator.js` generates a complete Playwright `APIRequestContext` test script as a JS string
6. `scriptRunner.js` writes the script to a temp file and executes it as an isolated child process
7. Results collected, HTML report written by `codegenReporter.js`

**Report filename:** `codegen-suite-report-{runId}.html`

### 2. Full XLSX Pipeline (legacy, discovery-based)
**Route:** `POST /api/v1/run-xlsx-suite`  
**Button:** "Run Suite from XLSX" (blue, secondary)  
**4 sequential steps:**
- Step 1: `agent-discovery.js` → Playwright crawls the site, builds `discovery-catalog-{runId}.json`
- Step 2: `agent-upgrade.js` → synthesizes OpenAPI spec, exports Bruno collection, runs Schemathesis
- Step 3: `agent-map-services.js` → fuzzy-matches XLSX rows to discovered API endpoints
- Step 4: `agent-suite-mapped.js` → executes the mapped test cases

**Report filename:** `imported-suite-report-{runId}.html`

### 3. Quick Crawl
**Route:** `POST /api/v1/run-quick`  
**Button:** "Quick Crawl + Test" (black, tertiary)  
**Agent:** `src/agent-enhanced.js` — auto-discovers and tests, no XLSX needed.

---

## Config System

### How `buildConfig()` works (server.js)

Every time a run is started, `server.js` `buildConfig(payload, runId)` creates a fresh per-run config in `configs/tmp/config-{runId}.json` by:

1. Loading `configs/suite-config.json` as the base template
2. **Unconditionally overriding ALL host-specific values** from the user's form submission:
   - `base.baseUrl` ← `target_url` origin
   - `base.allowedDomains` ← hostname from `target_url`
   - `base.auth.loginUrl` ← `targetOrigin + /login`
   - `base.suites.ui.baseUrl` ← `targetOrigin`
   - `base.suites.api.baseUrl` ← `backend_url` if provided, else `target_url` origin
   - `base.auth.username` / `base.auth.password` ← from form
   - `base.suites.credentials.admin.*` ← same

**Important:** The override is unconditional — it does NOT check for placeholder values before overwriting. This was fixed after a bug where `auth.loginUrl` was stuck as `http://your-app.example.com/login`.

### Config files must stay generic

`configs/suite-config.json` and `configs/discovery-config.json` use placeholder values:
- URLs: `http://your-app.example.com` / `http://your-api.example.com/api`
- Credentials: `YOUR_USERNAME` / `YOUR_PASSWORD`

Real values are never committed. They only exist in `configs/tmp/` (gitignored) during a run.

---

## The Codegen Pipeline in Detail

### `src/suite/suiteLoader.js` — normalizeRow()

Handles any capitalization variant of column headers:
- `ID` / `id` / `Id` → `id`
- `Title` / `title` → `title`
- `Endpoints` / `endpoints` / `Endpoint` → `endpoints`
- `Test Data` / `testData` / `test_data` → `testData`
- `Expected Result` / `expectedResult` → `expectedResult`

Filters out rows with no `id` value. Attaches `sourceFile` and `sourceSheet` to each row.

### `src/codegen/endpointParser.js`

**Input:** a normalized test case row + config  
**Output:** array of `{ rawPath, path, method, url, parameterized }`

Key behaviours:
- Splits comma/newline-separated multi-endpoint cells (e.g. ADM-028 has two endpoints)
- **HTTP method inference** — two-tier: path segment rules first, then title/steps keywords
  - Path rules (highest priority): `/login`, `/verify-otp`, `/approve`, etc. → POST; `/export`, `/template` → GET
  - Keyword hints: "create", "upload" → POST; "update", "patch", "approve" → PATCH; "list", "get" → GET
- **Path param resolution**: `{vehicleId}` → looks up `testData`, then `config.suites.fixtures`, then `defaultId`
- **Test data as query params**: For GET endpoints, `page=1 and limit=20` → `?page=1&limit=20` (handles `and` separator)
- **URL deduplication**: If `apiBase` path = `/api` and endpoint = `/api/identity/...`, strips the leading `/api` to avoid `/api/api/...`

### `src/codegen/scriptGenerator.js`

**Input:** one test case + one endpoint + config + runtime (bearer token)  
**Output:** complete runnable Node.js script as a string

The generated script:
- Uses `playwright.request.newContext()` — no browser, pure API testing
- Passes `bearerToken` as `Authorization: Bearer ...` header if auth succeeded
- Uses `storageStatePath` (Playwright session storage JSON) if available
- Infers assertions from `expectedResult` text:
  - "access token", "tokens are returned" → 200-299 + body field check for `accessToken`
  - "forbidden", "403", "access denied" → status 401 or 403
  - "rate limit" → status 429/400/422
  - "validation error", "rejected" → 400-499
  - "export file", "template file" → 200-299 + non-empty body
  - "sanitized" → status not 500
  - default → 200-299
- Writes JSON result to a known temp path, then `process.exit(0/1)`

### `src/codegen/scriptRunner.js`

- Writes script to `configs/tmp/scripts/test-{caseId}-{ts}.js`
- Spawns as isolated `node` child process (`stdio: ['ignore', 'pipe', 'pipe']`)
- Enforces per-test timeout (default 30s from config)
- Reads back the JSON result file the script wrote
- Cleans up both script file and result file after collection

### `src/codegen/codegenSuiteRunner.js`

- Loads → dependency-orders → iterates test cases
- For each case: parse endpoints → generate script → run → collect
- 300ms pacing delay between endpoints within one test case
- Produces `{ summary, results, reportPaths }`

### `src/codegen/codegenReporter.js`

Writes `reports/codegen-suite-report-{runId}.html` with:
- Summary stat cards (total / passed / failed / skipped / pass rate)
- Module-level aggregation table
- Per-test expandable `<details>` cards showing:
  - Per-endpoint: method badge, path, HTTP status, duration, failures, response body
  - Test case metadata table (preconditions, steps, test data, expected result)

---

## Authentication

### `src/suite/uiAuth.js` — `authenticateViaUi()`

Handles full browser login via Playwright:
1. Opens `config.auth.loginUrl` in a Chromium context
2. Finds and fills username/password inputs using selector arrays from config
3. Clicks submit
4. If `config.auth.otp.enabled`: prompts in terminal (`readline`) for OTP code
5. Handles both multi-box OTP (e.g. 6 individual digit boxes) and single-input OTP
6. Verifies auth success via URL change or authenticated selectors
7. Saves `storageState` (cookies + localStorage) to `reports/suite-storage-state-{runId}.json`
8. Extracts bearer token from localStorage/sessionStorage (regex: `access.?token`, `auth`, `jwt`, `bearer`)
9. Returns `{ context, page, storageStatePath, bearerToken, finalUrl, title }`

The codegen pipeline uses `bearerToken` and `storageStatePath` from this session to authenticate all generated API test scripts.

---

## Frontend (index.html + main.js)

- **No framework** — vanilla JS + Tailwind CSS (CDN) + Material Symbols
- Three run buttons wired to `executeRun('codegen' | 'suite' | 'quick')`
- "Add backend API URL" toggle — shows a second URL input for the API base
- XLSX drag-and-drop upload zone → `POST /api/v1/upload-suite`
- Pipeline step indicators (4 steps, shown for XLSX suite mode)
- Live console panel — polls `GET /api/v1/status/{runId}?since=N` every 2s
- Report link shown when `GET /api/v1/complete/{runId}` returns `done: true`
- Server status pill in header — polls `/health` every 8s

---

## Key Design Decisions & Rules

### Generic by design
The tool must work with any web application. No hardcoded hostnames, credentials, or app-specific paths belong in source files or base configs. All target-specific values flow in from the user's form submission at runtime.

### XLSX Endpoints column is the source of truth
The `Endpoints` column in the test case spreadsheet contains exact API paths (e.g. `/api/identity/admin/auth/login`). The codegen pipeline reads these directly — no discovery crawl needed. The user provides the base URL; the tool assembles full URLs at runtime.

### Expected column names in XLSX
The tool accepts these column headers (case-insensitive):
- `ID` — test case identifier (e.g. ADM-001)
- `Module` — module/feature group
- `Title` — test case name
- `Endpoints` — one or more API paths (comma-separated for multiple)
- `Preconditions` — setup requirements
- `Steps` — test execution steps
- `Test Data` — input data (supports `key=value`, `key=value and key2=value2`, JSON)
- `Expected Result` — what should happen (drives assertion inference)

### No real credentials in git
`.env`, `configs/tmp/`, `configs/private/`, `reports/`, `evidence/`, `test_suites/` are all gitignored.

### Config override is unconditional
`buildConfig()` always overwrites all host/credential fields from the user's form input. It never relies on checking for placeholder values before overwriting.

### Isolation per test
Each generated Playwright script runs in its own child process. A crash or timeout in one test does not affect others.

### OTP is terminal-only
OTP codes are entered by typing in the terminal where `npm start` is running. The browser UI does not prompt for OTP — this is intentional and documented.

---

## API Endpoints (server.js)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/health` | Server health check |
| GET | `/api/v1/status/:runId?since=N` | Poll live log lines for a running job |
| GET | `/api/v1/complete/:runId` | Check if a job finished + get report URL |
| GET | `/api/v1/reports` | List all HTML/JSON reports in reports/ |
| POST | `/api/v1/upload-suite` | Upload XLSX/CSV (multipart, field: `suite_file`) |
| POST | `/api/v1/run-codegen` | Start autonomous codegen suite (primary) |
| POST | `/api/v1/run-xlsx-suite` | Start full 4-step discovery pipeline |
| POST | `/api/v1/run-quick` | Start quick crawl (no XLSX) |

**Request body for run endpoints:**
```json
{
  "target_url": "http://10.10.9.123:5173",
  "backend_url": "http://10.10.9.123:8091/api",
  "auth": {
    "username": "admin@example.com",
    "password": "yourpassword"
  }
}
```

`backend_url` is optional. If omitted, the API base defaults to `target_url` origin.

---

## API Bootstrap Authentication (`src/codegen/apiBootstrapAuth.js`)

An alternative auth method that bypasses the browser entirely. Instead of UI login + localStorage token extraction, it directly calls the login + OTP-verify API endpoints programmatically.

**Flow:**
1. POST `{apiBase}{loginRoute}` with credentials → get `tempToken`
2. Prompt user for OTP in terminal
3. POST `{verifyUrl}` with `{ otp, tempToken }` → get `accessToken` + `refreshToken`

**Integration in `agent-codegen-suite.js`:**
- API bootstrap is attempted **first** (primary auth strategy)
- If it fails or returns no token, falls back to browser-based UI auth via `uiAuth.js`
- This dual-strategy ensures token capture even if the SPA doesn't store tokens predictably

**Generic design:**
- Login route is derived from `config.suites.api.routeTemplates['auth-login-otp']` (default: `/admin/auth/login`)
- Additional path prefixes can be configured via `config.suites.api.pathPrefixes` array (e.g. `["/api/identity"]`)
- No hardcoded path segments in source — all derived from config

---

## Response Chaining (`codegenSuiteRunner.js`)

The `responseChain` object collects tokens from API responses as tests execute:
- `tempToken` — captured from login responses (used by OTP verify, resend-otp)
- `accessToken` — captured from OTP verify / refresh responses (used as Bearer token for subsequent tests)
- `refreshToken` — captured from OTP verify responses (used by refresh-token tests)

The chain updates after every successful response (2xx), so later test cases automatically use fresh tokens from earlier ones. The `scriptGenerator` receives `responseChain` and uses it to:
- Override the Bearer token with the latest `accessToken` (fresher than the initial auth token)
- Populate request bodies for `verify-otp`, `resend-otp`, `refresh-token` endpoints with real chained values

---

## Network Interception for Token Capture (`uiAuth.js`)

Added `page.on('response')` listener during browser-based UI auth:
- Monitors all 2xx JSON responses for token fields (`accessToken`, `access_token`, `token`, `data.accessToken`, etc.)
- Stores the intercepted token as fallback
- Used when localStorage/sessionStorage extraction (`pickBearerToken()`) returns nothing
- This covers SPAs that store tokens only in memory or in HttpOnly cookies

---

## Negative Test Detection (`scriptGenerator.js`)

`buildRequestBody()` detects negative tests by scanning `expectedResult` and `title` for keywords like "invalid", "wrong", "fail", "error", "rejected", etc. When detected:
- Login tests send deliberately wrong credentials (`invalid-user@nonexistent.com`)
- OTP tests send `000000` + expired token
- This ensures negative test cases actually test the failure path, not accidentally pass with valid data

---

## Known Issues Fixed

1. **`auth.loginUrl` not updated** — `buildConfig()` previously only updated it if the hostname was literally `your-app.example.com`. Now it always overwrites unconditionally.
2. **URL double-prefix** (`/api/api/...`) — `endpointParser.buildUrl()` strips the shared path prefix between `apiBase` and the endpoint path.
3. **`agent-codegen-suite.js` auto-executing on require** — Added `require.main === module` guard so the agent only runs when called directly.
4. **Test data parsing** — `parseTestData()` now handles `key=value and key2=value2` format (splits on `\s+and\s+`).
5. **Rate limiting (429) and request body issues** — Fixed in Task 7:
   - Increased pacing delay between endpoints from 300ms to 2000ms (2 seconds)
   - Added 1-second delay between test cases
   - Fixed `buildRequestBody()` to use actual credentials from config instead of placeholders
   - Request bodies now correctly populated for login, OTP verification, and other POST/PATCH endpoints
6. **Test count explosion (29 cases → 500+ executions)** — `loadSuiteCases()` was loading ALL XLSX files in the directory. Each upload created a new timestamped file without removing old ones, so 8 uploads × 83 endpoints = 664 executions. Fixed by:
   - `suiteLoader.js`: `loadSuiteCases()` now only loads the most recently modified file (by mtime)
   - `server.js`: Upload handler now deletes older suite files when a new one is uploaded
7. **Genericity cleanup** — Removed hardcoded `/api/identity` path prefix from `apiBootstrapAuth.js` (now uses configurable `pathPrefixes`). Removed app-specific body stubs (booking/rider) from `buildRequestBody()` — replaced with a generic `{ name }` fallback for create/add endpoints. Real data should come from the XLSX `Test Data` column.

---

## What Is NOT Yet Built

- Settings page (nav link exists but points to `#`)
- Logs page (nav link exists but points to `#`)
- TOTP auto-OTP (secret can be set in `.env` as `TEST_TOTP_SECRET` but the provider logic is not wired to codegen pipeline)
- UI test execution in codegen pipeline (all generated scripts are API-only; the `ui` executorType from the old classifier is not used in codegen)
- Parallel test execution (currently sequential with 300ms pacing)
- Re-run failed cases only
- Test case filtering by status/module before running
