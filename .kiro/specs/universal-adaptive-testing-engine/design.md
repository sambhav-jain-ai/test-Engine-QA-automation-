# Design Document: Universal Adaptive Testing Engine

## Architecture Overview

The Universal Adaptive Testing Engine replaces the three existing run modes with a single unified pipeline that flows through five sequential phases:

```
Request → Validate → Authenticate → Deep Crawl → Route Decision → Execute → Report
                                          │
                                          ▼
                                   Service Catalog
                                          │
                          ┌───────────────┼───────────────┐
                          ▼               ▼               ▼
                   XLSX Provided?    No XLSX?       Gap Analysis
                          │               │               │
                          ▼               ▼               ▼
                   Intent Mapper    Test Generator   Test Generator
                          │               │               │
                          └───────┬───────┘               │
                                  ▼                       ▼
                          Adaptive Runner          Adaptive Runner
                                  │                       │
                                  └───────────┬───────────┘
                                              ▼
                                     Unified Report
```

### Pipeline Phases

1. **Request Validation** — Parse and validate the unified `POST /api/v1/run` request body
2. **Configuration Merge** — Load base configs, merge user overrides unconditionally
3. **Authentication** — API bootstrap first, UI fallback; share credentials across all phases
4. **Deep Crawl Discovery** — Playwright browser session navigates the target, Network_Recorder intercepts traffic, produces Service_Catalog
5. **Route Decision** — If XLSX provided: Intent Mapper + Gap Analysis; else: full auto-generation
6. **Test Execution** — Adaptive Runner executes API tests (APIRequestContext) and UI tests (browser context)
7. **Reporting** — Single unified HTML report with all results grouped by origin and type

---

## Component Design

### 1. Unified Endpoint Controller (`src/engine/unifiedController.js`)

The single entry point that replaces all three legacy run routes.

```javascript
// src/engine/unifiedController.js
'use strict';

const { validateRunRequest } = require('./requestValidator');
const { buildUnifiedConfig } = require('./configMerger');
const { runAdaptivePipeline } = require('./adaptivePipeline');

/**
 * Handle POST /api/v1/run
 * Validates, builds config, launches the adaptive pipeline.
 */
async function handleRunRequest(req, res, { log, logStore, completions }) {
  const validation = validateRunRequest(req.body);
  if (!validation.valid) {
    return res.status(400).json({
      error: 'INVALID_REQUEST',
      message: validation.message,
      field: validation.field
    });
  }

  const runId = `${Date.now()}`;
  const config = buildUnifiedConfig(req.body, runId);

  res.json({ runId, status: 'started' });

  // Launch pipeline async (non-blocking)
  runAdaptivePipeline({ config, runId, payload: req.body, log: (line) => log(runId, line) })
    .then(result => { completions[runId] = { done: true, ...result }; })
    .catch(err => { completions[runId] = { done: true, error: err.message }; });
}

module.exports = { handleRunRequest };
```

### 2. Request Validator (`src/engine/requestValidator.js`)

Validates the incoming request body before any pipeline execution begins.

```javascript
// src/engine/requestValidator.js
'use strict';

/**
 * Validate the POST /api/v1/run request body.
 * Returns { valid: true } or { valid: false, message, field }.
 */
function validateRunRequest(body) {
  if (!body || typeof body !== 'object') {
    return { valid: false, message: 'Request body is required', field: 'body' };
  }

  const { target_url } = body;

  if (!target_url || typeof target_url !== 'string' || !target_url.trim()) {
    return { valid: false, message: 'target_url is required', field: 'target_url' };
  }

  // Validate URL format: must be http:// or https://
  const normalized = normalizeUrl(target_url);
  if (!isValidHttpUrl(normalized)) {
    return { valid: false, message: 'target_url must be a valid HTTP or HTTPS URL', field: 'target_url' };
  }

  // Validate crawlLimits if provided
  if (body.crawlLimits) {
    const { maxPages, maxDurationSeconds } = body.crawlLimits;
    if (maxPages !== undefined && (typeof maxPages !== 'number' || maxPages < 0)) {
      return { valid: false, message: 'crawlLimits.maxPages must be a non-negative integer', field: 'crawlLimits.maxPages' };
    }
    if (maxDurationSeconds !== undefined && (typeof maxDurationSeconds !== 'number' || maxDurationSeconds < 0)) {
      return { valid: false, message: 'crawlLimits.maxDurationSeconds must be a non-negative integer', field: 'crawlLimits.maxDurationSeconds' };
    }
  }

  return { valid: true };
}

function normalizeUrl(raw) {
  let url = (raw || '').trim();
  url = url.replace(/^(https?):\/([^/])/, '$1://$2');
  if (!/^https?:\/\//.test(url)) {
    url = 'http://' + url.replace(/^\/+/, '');
  }
  return url.replace(/\/$/, '');
}

function isValidHttpUrl(urlString) {
  try {
    const url = new URL(urlString);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

module.exports = { validateRunRequest, normalizeUrl, isValidHttpUrl };
```

### 3. Configuration Merger (`src/engine/configMerger.js`)

Extends the existing `buildConfig()` pattern to also incorporate discovery config and crawl limits into a single unified config object.

```javascript
// src/engine/configMerger.js
'use strict';

const fs = require('fs');
const path = require('path');

const CONFIGS_DIR = path.resolve(__dirname, '../../configs');
const TMP_DIR = path.resolve(CONFIGS_DIR, 'tmp');

/**
 * Build a unified config by:
 * 1. Loading suite-config.json as base
 * 2. Loading discovery-config.json for crawl settings
 * 3. Unconditionally overriding with user-provided values
 * 4. Applying crawlLimits from request body (overrides discovery-config)
 *
 * Returns the path to the written per-run config file.
 */
function buildUnifiedConfig(payload, runId) {
  const suiteBase = loadJsonSafe(path.join(CONFIGS_DIR, 'suite-config.json'));
  const discoveryBase = loadJsonSafe(path.join(CONFIGS_DIR, 'discovery-config.json'));

  // Merge discovery crawl settings into suiteBase
  suiteBase.discovery = {
    ...(discoveryBase.discovery || discoveryBase),
    ...(suiteBase.discovery || {})
  };

  // Unconditional override of host-specific fields (same as existing buildConfig)
  applyUserOverrides(suiteBase, payload);

  // Apply crawlLimits from request body (overrides discovery-config)
  applyCrawlLimits(suiteBase, payload.crawlLimits);

  // Write per-run config
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const cfgPath = path.join(TMP_DIR, `config-${runId}.json`);
  fs.writeFileSync(cfgPath, JSON.stringify(suiteBase, null, 2), 'utf8');

  return { configPath: cfgPath, config: suiteBase };
}

function applyUserOverrides(config, payload) {
  const { target_url, backend_url, auth = {} } = payload;
  const normalized = normalizeUrl(target_url);
  // ... same unconditional override logic as existing buildConfig()
}

function applyCrawlLimits(config, crawlLimits) {
  if (!crawlLimits) {
    // Use defaults: 100 pages, 300 seconds
    config.crawlLimits = { maxPages: 100, maxDurationSeconds: 300 };
    return;
  }
  config.crawlLimits = {
    maxPages: crawlLimits.maxPages !== undefined ? crawlLimits.maxPages : 100,
    maxDurationSeconds: crawlLimits.maxDurationSeconds !== undefined ? crawlLimits.maxDurationSeconds : 300
  };
}

module.exports = { buildUnifiedConfig, applyCrawlLimits };
```

### 4. Deep Crawl Discovery Engine (`src/engine/deepCrawler.js`)

Reuses the existing `src/discovery/networkRecorder.js`, `src/discovery/safeCrawler.js`, and `src/discovery/serviceCatalog.js` with an added crawl-limit enforcement layer.

```javascript
// src/engine/deepCrawler.js
'use strict';

const { createNetworkRecorder } = require('../discovery/networkRecorder');
const { buildServiceCatalog } = require('../discovery/serviceCatalog');

/**
 * Run a deep crawl of the target application.
 * Respects crawlLimits.maxPages and crawlLimits.maxDurationSeconds.
 *
 * @param {object} opts
 * @param {object} opts.page - Playwright page (already authenticated)
 * @param {object} opts.config - Unified config with crawlLimits
 * @param {function} opts.onLog - Log callback
 * @returns {Promise<{ serviceCatalog, pages, networkEvents, summary }>}
 */
async function runDeepCrawl({ page, config, onLog }) {
  const apiBase = config.suites?.api?.baseUrl || config.baseUrl;
  const recorder = createNetworkRecorder({ apiBaseUrl: apiBase, includeNonApi: false });
  recorder.attachToPage(page);

  const limits = config.crawlLimits || { maxPages: 100, maxDurationSeconds: 300 };
  const maxPages = limits.maxPages === 0 ? Infinity : (limits.maxPages || 100);
  const maxDurationMs = limits.maxDurationSeconds === 0
    ? Infinity
    : ((limits.maxDurationSeconds || 300) * 1000);

  const startTime = Date.now();
  const visited = new Set();
  const queue = [config.baseUrl || config.auth?.loginUrl];
  const pages = [];

  while (queue.length > 0 && visited.size < maxPages) {
    // Check time limit
    if (Date.now() - startTime >= maxDurationMs) {
      onLog(`[CRAWL] Time limit reached (${limits.maxDurationSeconds}s). Stopping.`);
      break;
    }

    const target = queue.shift();
    if (!target || visited.has(target) || !withinAllowedDomains(target, config)) continue;
    visited.add(target);

    // Navigate and collect (reuses safeCrawler pattern)
    const pageData = await crawlPage(page, target, config, recorder);
    pages.push(pageData);

    // Enqueue discovered links
    for (const link of pageData.discoveredLinks) {
      if (!visited.has(link) && withinAllowedDomains(link, config)) {
        queue.push(link);
      }
    }

    onLog(`[CRAWL] [${visited.size}/${maxPages}] ${target}`);
  }

  const networkEvents = recorder.getEvents();
  const serviceCatalog = buildServiceCatalog(networkEvents, apiBase);

  return {
    serviceCatalog,
    pages,
    networkEvents,
    summary: {
      pagesCrawled: pages.length,
      endpointsFound: serviceCatalog.length,
      durationMs: Date.now() - startTime,
      stoppedByPageLimit: visited.size >= maxPages,
      stoppedByTimeLimit: Date.now() - startTime >= maxDurationMs
    }
  };
}

module.exports = { runDeepCrawl };
```

### 5. Intent Mapper (`src/engine/intentMapper.js`)

Hybrid algorithmic-then-LLM matching strategy. Reuses scoring logic from `src/mapping/serviceMatcher.js` and the existing AI layer.

```javascript
// src/engine/intentMapper.js
'use strict';

const { familyForCase } = require('../mapping/serviceMatcher');
const { createAiLayer } = require('../ai/aiLayer');

const CONFIDENCE_THRESHOLD = 3;

/**
 * Map XLSX test cases to discovered Service_Catalog entries.
 * Strategy: algorithmic scoring first; LLM fallback for low-confidence matches.
 *
 * @param {Array} testCases - Normalized XLSX rows from suiteLoader
 * @param {Array} serviceCatalog - From deepCrawler
 * @param {object} config - Unified config (for AI layer)
 * @returns {Array<MappedTestCase>}
 */
async function mapTestCases(testCases, serviceCatalog, config) {
  const aiLayer = createAiLayer(config);
  const results = [];

  for (const testCase of testCases) {
    // Skip matching if Endpoints column is already populated
    if (hasExplicitEndpoints(testCase)) {
      results.push({
        ...testCase,
        mappingSource: 'explicit',
        mappedEndpoints: parseExplicitEndpoints(testCase),
        confidence: 10
      });
      continue;
    }

    // Algorithmic scoring against catalog
    const scored = scoreCaseAgainstCatalog(testCase, serviceCatalog);
    const topMatch = scored[0];

    if (topMatch && topMatch.score >= CONFIDENCE_THRESHOLD) {
      results.push({
        ...testCase,
        mappingSource: 'algorithmic',
        mappedEndpoints: [topMatch.endpoint],
        confidence: topMatch.score
      });
      continue;
    }

    // LLM fallback for low-confidence cases
    if (aiLayer.enabled) {
      const llmMatch = await aiLayer.resolveMapping(testCase, serviceCatalog);
      if (llmMatch) {
        results.push({
          ...testCase,
          mappingSource: 'llm',
          mappedEndpoints: [llmMatch],
          confidence: llmMatch.confidence || 5
        });
        continue;
      }
    }

    // Unmapped — no match found
    results.push({
      ...testCase,
      mappingSource: 'none',
      mappedEndpoints: [],
      confidence: 0,
      status: 'unmapped',
      reason: 'No endpoint matched (algorithmic score below threshold, LLM unavailable or no match)'
    });
  }

  return results;
}

/**
 * Score a single test case against all catalog entries.
 * Returns sorted array of { endpoint, score }.
 */
function scoreCaseAgainstCatalog(testCase, serviceCatalog) {
  const blob = buildMatchBlob(testCase);
  const family = familyForCase(testCase);

  return serviceCatalog
    .map(entry => ({ endpoint: entry, score: computeScore(blob, family, testCase, entry) }))
    .filter(r => r.score > 0)
    .sort((a, b) => b.score - a.score);
}

function computeScore(blob, family, testCase, entry) {
  let score = 0;
  const path = (entry.normalizedPath || '').toLowerCase();

  // Family prefix match (+4)
  if (path.startsWith(`/${family}/`) || path.includes(`/${family}/`)) score += 4;

  // Keyword overlap: tokens from test case title/module found in path (+1 each)
  const tokens = blob.split(/[^a-z0-9]+/).filter(t => t.length >= 4);
  for (const token of tokens) {
    if (path.includes(token)) score += 1;
  }

  // HTTP method inference match (+1)
  const inferredMethod = inferMethodFromCase(testCase);
  if (inferredMethod === entry.method) score += 1;

  return score;
}

module.exports = { mapTestCases, scoreCaseAgainstCatalog, CONFIDENCE_THRESHOLD };
```

### 6. Test Generator (`src/engine/testGenerator.js`)

Auto-generates test cases from Service_Catalog entries when no XLSX is provided, or for endpoints not covered by XLSX.

```javascript
// src/engine/testGenerator.js
'use strict';

/**
 * Generate test cases from a Service_Catalog.
 *
 * @param {Array} serviceCatalog - Discovered endpoints from deep crawl
 * @param {object} opts
 * @param {string} opts.origin - 'auto-generated' or 'auto-discovered'
 * @returns {Array<GeneratedTestCase>}
 */
function generateTestCases(serviceCatalog, { origin = 'auto-generated' } = {}) {
  const cases = [];

  for (const entry of serviceCatalog) {
    // Positive test case: uses observed sample data, expects 2xx
    cases.push(buildPositiveCase(entry, origin));

    // Negative test cases: only for POST/PATCH (empty body, invalid fields)
    if (entry.method === 'POST' || entry.method === 'PATCH') {
      cases.push(buildNegativeEmptyBody(entry, origin));
      cases.push(buildNegativeInvalidFields(entry, origin));
    }
  }

  return cases;
}

function buildPositiveCase(entry, origin) {
  const sampleBody = extractSampleRequestBody(entry);
  return {
    id: `AUTO-${entry.method}-${slugify(entry.normalizedPath)}`,
    title: `${entry.method} ${entry.normalizedPath} — positive smoke test`,
    module: inferModule(entry.normalizedPath),
    endpoints: entry.normalizedPath,
    method: entry.method,
    testData: sampleBody ? JSON.stringify(sampleBody) : '',
    expectedResult: 'Should return 2xx success response',
    origin,
    testType: 'api',
    assertions: [{ type: 'statusRange', min: 200, max: 299 }]
  };
}

function buildNegativeEmptyBody(entry, origin) {
  return {
    id: `AUTO-${entry.method}-${slugify(entry.normalizedPath)}-empty`,
    title: `${entry.method} ${entry.normalizedPath} — empty body validation`,
    module: inferModule(entry.normalizedPath),
    endpoints: entry.normalizedPath,
    method: entry.method,
    testData: '{}',
    expectedResult: 'Should return 4xx validation error for empty body',
    origin,
    testType: 'api',
    assertions: [{ type: 'statusRange', min: 400, max: 499 }]
  };
}

function buildNegativeInvalidFields(entry, origin) {
  const invalidBody = buildInvalidPayload(entry);
  return {
    id: `AUTO-${entry.method}-${slugify(entry.normalizedPath)}-invalid`,
    title: `${entry.method} ${entry.normalizedPath} — invalid field values`,
    module: inferModule(entry.normalizedPath),
    endpoints: entry.normalizedPath,
    method: entry.method,
    testData: JSON.stringify(invalidBody),
    expectedResult: 'Should return 4xx error for invalid field values',
    origin,
    testType: 'api',
    assertions: [{ type: 'statusRange', min: 400, max: 499 }]
  };
}

/**
 * Extract field names from a catalog entry's observed request body sample.
 * Used to construct realistic payloads for generated tests.
 */
function extractSampleRequestBody(entry) {
  if (!entry.requestBody) return null;
  try {
    const parsed = typeof entry.requestBody === 'string'
      ? JSON.parse(entry.requestBody)
      : entry.requestBody;
    return parsed;
  } catch {
    return null;
  }
}

module.exports = { generateTestCases, buildPositiveCase, buildNegativeEmptyBody };
```

### 7. Adaptive Runner (`src/engine/adaptiveRunner.js`)

Executes both API and UI tests within a single run, sharing authentication state.

```javascript
// src/engine/adaptiveRunner.js
'use strict';

const { generateScript } = require('../codegen/scriptGenerator');
const { runScript } = require('../codegen/scriptRunner');

const UI_KEYWORDS = /\b(navigate|click|fill|select|verify page|screenshot|drag|hover|scroll)\b/i;

/**
 * Classify a test case as 'ui' or 'api' based on its steps/content.
 */
function classifyTestType(testCase) {
  const steps = (testCase.steps || testCase.Steps || '').toLowerCase();
  const title = (testCase.title || testCase.Title || '').toLowerCase();
  const blob = `${steps} ${title}`;

  if (UI_KEYWORDS.test(blob)) return 'ui';
  return 'api';
}

/**
 * Execute all test cases (mapped + generated) using the appropriate strategy.
 *
 * @param {object} opts
 * @param {Array} opts.testCases - All test cases to execute (mapped XLSX + auto-generated)
 * @param {object} opts.config - Unified config
 * @param {object} opts.runtime - { bearerToken, storageStatePath, page, context }
 * @param {function} opts.onLog - Log callback
 * @returns {Promise<Array<TestResult>>}
 */
async function runAdaptiveTests({ testCases, config, runtime, onLog }) {
  const results = [];
  const responseChain = {
    tempToken: runtime?.tempToken || '',
    accessToken: runtime?.bearerToken || '',
    refreshToken: runtime?.refreshToken || ''
  };

  // Execute XLSX-sourced tests first, then auto-generated
  const xlsxTests = testCases.filter(tc => tc.origin !== 'auto-discovered' && tc.origin !== 'auto-generated');
  const autoTests = testCases.filter(tc => tc.origin === 'auto-discovered' || tc.origin === 'auto-generated');
  const ordered = [...xlsxTests, ...autoTests];

  for (let i = 0; i < ordered.length; i++) {
    const testCase = ordered[i];
    const testType = testCase.testType || classifyTestType(testCase);

    onLog(`[RUNNER] [${i + 1}/${ordered.length}] ${testCase.id} — ${testCase.title} [${testType}]`);

    let result;
    if (testType === 'ui') {
      result = await executeUiTest(testCase, config, runtime, responseChain, onLog);
    } else {
      result = await executeApiTest(testCase, config, runtime, responseChain, onLog);
    }

    result.origin = testCase.origin || 'xlsx-mapped';
    result.testType = testType;
    results.push(result);

    // Update response chain with tokens from responses
    updateResponseChain(responseChain, result);

    // Pacing delay
    await new Promise(r => setTimeout(r, 2000));
  }

  return results;
}

module.exports = { runAdaptiveTests, classifyTestType };
```

### 8. Unified Report Generator (`src/engine/unifiedReporter.js`)

Produces a single HTML report consolidating all test results.

```javascript
// src/engine/unifiedReporter.js
'use strict';

const fs = require('fs');
const path = require('path');

const REPORTS_DIR = path.resolve(__dirname, '../../reports');

/**
 * Write the unified adaptive run report.
 *
 * @param {object} opts
 * @param {string} opts.runId
 * @param {object} opts.crawlSummary - Pages crawled, endpoints found, duration
 * @param {Array} opts.serviceCatalog - Full catalog for summary stats
 * @param {Array} opts.results - All test results
 * @returns {{ html: string }}
 */
function writeUnifiedReport({ runId, crawlSummary, serviceCatalog, results }) {
  const grouped = groupResults(results);
  const stats = computeStats(results);
  const catalogSummary = buildCatalogSummary(serviceCatalog);

  const html = renderHtml({ runId, crawlSummary, catalogSummary, grouped, stats });

  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  const reportPath = path.join(REPORTS_DIR, `adaptive-run-report-${runId}.html`);
  fs.writeFileSync(reportPath, html, 'utf8');

  return { html: reportPath };
}

/**
 * Group results by origin ('xlsx-mapped', 'auto-discovered') and test type ('api', 'ui').
 */
function groupResults(results) {
  return {
    byOrigin: {
      'xlsx-mapped': results.filter(r => r.origin === 'xlsx-mapped'),
      'auto-discovered': results.filter(r => r.origin === 'auto-discovered' || r.origin === 'auto-generated')
    },
    byType: {
      api: results.filter(r => r.testType === 'api'),
      ui: results.filter(r => r.testType === 'ui')
    }
  };
}

function buildCatalogSummary(serviceCatalog) {
  const byMethod = {};
  for (const entry of serviceCatalog) {
    byMethod[entry.method] = (byMethod[entry.method] || 0) + 1;
  }
  return { totalEndpoints: serviceCatalog.length, byMethod };
}

module.exports = { writeUnifiedReport, groupResults, buildCatalogSummary };
```

---

## Data Models

### Service Catalog Entry Schema

```javascript
/**
 * A single entry in the Service_Catalog produced by Deep Crawl.
 * Extends the existing buildServiceCatalog() output shape.
 */
const ServiceCatalogEntry = {
  method: 'GET',                    // HTTP method
  normalizedPath: '/admin/:id',     // Path with IDs/UUIDs replaced by placeholders
  statuses: { '200': 3, '404': 1 }, // Status code frequency map
  pages: ['http://target/admin'],   // UI pages that triggered this endpoint
  triggers: ['View Details'],       // UI elements that triggered this call
  sampleCount: 4,                   // Total observations during crawl
  samples: [/* up to 5 raw samples */],
  requestBody: null,                // Best observed request body (POST/PATCH)
  responseSample: { /* ... */ }     // Best observed response body
};
```

### Mapped Test Case Schema

```javascript
/**
 * A test case after Intent Mapping (XLSX case matched to catalog entry).
 */
const MappedTestCase = {
  // Original XLSX fields
  id: 'ADM-001',
  module: 'Auth',
  title: 'Verify login with valid credentials',
  endpoints: '/api/identity/admin/auth/login',
  preconditions: 'Valid admin account exists',
  steps: 'Submit login form with valid credentials',
  testData: 'email=admin@test.com; password=valid',
  expectedResult: 'Access token returned, 200 OK',

  // Mapping metadata
  mappingSource: 'algorithmic',      // 'explicit' | 'algorithmic' | 'llm' | 'none'
  mappedEndpoints: [ServiceCatalogEntry],
  confidence: 6,                      // Algorithmic score (0-10+)
  status: undefined,                  // 'unmapped' if no match found
  reason: undefined                   // Reason for unmapped status
};
```

### Generated Test Case Schema

```javascript
/**
 * A test case auto-generated from a Service_Catalog entry.
 */
const GeneratedTestCase = {
  id: 'AUTO-POST-admin-auth-login',
  title: 'POST /admin/auth/login — positive smoke test',
  module: 'identity',
  endpoints: '/admin/auth/login',
  method: 'POST',
  testData: '{"email":"sample@test.com","password":"test"}',
  expectedResult: 'Should return 2xx success response',
  origin: 'auto-generated',          // 'auto-generated' | 'auto-discovered'
  testType: 'api',                    // 'api' | 'ui'
  assertions: [{ type: 'statusRange', min: 200, max: 299 }]
};
```

### Test Result Schema

```javascript
/**
 * Result of executing a single test case.
 */
const TestResult = {
  id: 'ADM-001',
  title: 'Verify login with valid credentials',
  module: 'Auth',
  endpoint: '/api/identity/admin/auth/login',
  method: 'POST',
  url: 'http://target:8091/api/identity/admin/auth/login',
  status: 200,                        // HTTP response status
  passed: true,
  failures: [],                       // Array of failure reason strings
  body: { /* response body */ },
  reqBody: { /* request body sent */ },
  durationMs: 234,
  origin: 'xlsx-mapped',              // 'xlsx-mapped' | 'auto-discovered'
  testType: 'api',                    // 'api' | 'ui'
  inconclusive: false,
  healed: false
};
```

---

## API Design

### Unified Endpoint Schema

#### `POST /api/v1/run` — Start Adaptive Test Run

**Request Body:**
```json
{
  "target_url": "http://10.10.9.123:5173/login",
  "backend_url": "http://10.10.9.123:8091/api",
  "auth": {
    "username": "admin@example.com",
    "password": "secretpassword"
  },
  "xlsx_file": "suite_upload_1781501064409.xlsx",
  "crawlLimits": {
    "maxPages": 50,
    "maxDurationSeconds": 180
  }
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `target_url` | string | Yes | Target application URL (HTTP/HTTPS) |
| `backend_url` | string | No | Separate API base URL (defaults to target_url origin) |
| `auth` | object | No | Login credentials `{ username, password }` |
| `auth.username` | string | No | Login username/email |
| `auth.password` | string | No | Login password |
| `xlsx_file` | string | No | Previously uploaded XLSX filename (if omitted, auto-generates tests) |
| `crawlLimits` | object | No | Crawl constraints (defaults: 100 pages, 300 seconds) |
| `crawlLimits.maxPages` | integer | No | Maximum pages to crawl (0 = unlimited) |
| `crawlLimits.maxDurationSeconds` | integer | No | Maximum crawl duration in seconds (0 = unlimited) |

**Success Response (202):**
```json
{
  "runId": "1781591751348",
  "status": "started"
}
```

**Validation Error (400):**
```json
{
  "error": "INVALID_REQUEST",
  "message": "target_url must be a valid HTTP or HTTPS URL",
  "field": "target_url"
}
```

#### Legacy Endpoints — HTTP 410 Gone

`POST /api/v1/run-codegen`, `POST /api/v1/run-xlsx-suite`, `POST /api/v1/run-quick`

All return:
```json
{
  "error": "DEPRECATED",
  "message": "This endpoint has been replaced by POST /api/v1/run. Please update your client.",
  "migration": "POST /api/v1/run"
}
```

#### `GET /api/v1/status/:runId` — Poll Live Logs (unchanged)

#### `GET /api/v1/complete/:runId` — Check Completion (unchanged)

#### `GET /api/v1/reports` — List Reports (unchanged)

---

## Integration with Existing Code

### Components to Reuse (As-Is or With Minimal Adaptation)

| Existing Module | Reuse Strategy | Changes Needed |
|-----------------|---------------|----------------|
| `src/discovery/networkRecorder.js` | Direct reuse | None — `createNetworkRecorder()` and `attachToPage()` work unchanged |
| `src/discovery/serviceCatalog.js` | Direct reuse | None — `buildServiceCatalog()` output shape is the catalog schema |
| `src/discovery/safeCrawler.js` | Adapt | Add page-count and time-limit enforcement to the crawl loop |
| `src/discovery/interactionInventory.js` | Direct reuse | None — UI element extraction unchanged |
| `src/codegen/scriptGenerator.js` | Direct reuse | None — generates API test scripts for both mapped and auto-generated cases |
| `src/codegen/scriptRunner.js` | Direct reuse | None — isolated child process execution unchanged |
| `src/codegen/endpointParser.js` | Direct reuse | None — parses explicit Endpoints column values |
| `src/codegen/codegenReporter.js` | Reference only | New unified reporter replaces it; reuse HTML template patterns |
| `src/codegen/adaptiveRetry.js` | Direct reuse | None — retry-on-400/422 logic still applies |
| `src/suite/suiteLoader.js` | Direct reuse | None — XLSX loading + normalizeRow() unchanged |
| `src/suite/uiAuth.js` | Direct reuse | None — browser-based auth with OTP still used as fallback |
| `src/codegen/apiBootstrapAuth.js` | Direct reuse | None — API bootstrap auth still primary strategy |
| `src/mapping/serviceMatcher.js` | Adapt | Extract `familyForCase()` and `scoreService()` into Intent Mapper |
| `src/ai/aiLayer.js` | Extend | Add `resolveMapping()` method for LLM-based intent mapping fallback |
| `server.js` | Modify | Add new route, deprecate old routes, keep status/complete/reports/upload unchanged |
| `frontend/main.js` | Modify | Replace three buttons with one, add crawl-limit fields |
| `frontend/index.html` | Modify | UI simplification — single run button, crawl config panel |

### Components to Replace

| Legacy Module | Replaced By | Reason |
|---------------|-------------|--------|
| `src/agent-codegen-suite.js` | `src/engine/adaptivePipeline.js` | Unified pipeline replaces mode-specific agents |
| `src/agent-discovery.js` | `src/engine/deepCrawler.js` | Integrated into unified pipeline (not standalone agent) |
| `src/agent-map-services.js` | `src/engine/intentMapper.js` | Hybrid matching replaces pure fuzzy matching |
| `src/agent-enhanced.js` | `src/engine/testGenerator.js` + `adaptiveRunner.js` | Auto-generation now built into unified pipeline |
| Three `POST /api/v1/run-*` routes | Single `POST /api/v1/run` | Requirement 1 |

### New Modules to Create

| Module | Purpose |
|--------|---------|
| `src/engine/unifiedController.js` | Request handler for `POST /api/v1/run` |
| `src/engine/requestValidator.js` | Input validation (URL, crawlLimits) |
| `src/engine/configMerger.js` | Unified config builder (suite + discovery + overrides) |
| `src/engine/adaptivePipeline.js` | Top-level orchestrator: auth → crawl → map/generate → run → report |
| `src/engine/deepCrawler.js` | Deep crawl with limit enforcement |
| `src/engine/intentMapper.js` | Hybrid algorithmic + LLM matching |
| `src/engine/testGenerator.js` | Auto-generate test cases from catalog |
| `src/engine/adaptiveRunner.js` | Execute mixed API + UI tests |
| `src/engine/unifiedReporter.js` | Single consolidated HTML report |
| `src/engine/gapAnalyzer.js` | Identify uncovered endpoints after mapping |

---

## Error Handling

| Phase | Error Scenario | Behavior |
|-------|---------------|----------|
| Validation | Missing/malformed `target_url` | Return 400 with field identification, do not start pipeline |
| Config | Base config files missing | Use empty defaults, log warning |
| Auth | API bootstrap fails | Fall back to UI auth |
| Auth | Both auth strategies fail | Abort run, return error with reason |
| Crawl | Page navigation timeout | Skip page, continue crawl with remaining queue |
| Crawl | Page limit or time limit hit | Stop crawl gracefully, proceed with partial catalog |
| Mapping | LLM unavailable | Mark case as unmapped, continue with other cases |
| Execution | Individual test timeout/crash | Record failure, continue with next test (isolation) |
| Execution | Connection refused | Mark as inconclusive, continue |
| Reporting | File write failure | Log error, attempt alternative path |

---

## Adaptive Pipeline Orchestrator (`src/engine/adaptivePipeline.js`)

```javascript
// src/engine/adaptivePipeline.js
'use strict';

const { authenticateViaUi } = require('../suite/uiAuth');
const { runApiBootstrapAuth } = require('../codegen/apiBootstrapAuth');
const { runDeepCrawl } = require('./deepCrawler');
const { mapTestCases } = require('./intentMapper');
const { generateTestCases } = require('./testGenerator');
const { runAdaptiveTests, classifyTestType } = require('./adaptiveRunner');
const { findUncoveredEndpoints } = require('./gapAnalyzer');
const { writeUnifiedReport } = require('./unifiedReporter');
const { loadSuiteCases } = require('../suite/suiteLoader');

async function runAdaptivePipeline({ config, runId, payload, log }) {
  // Phase 1: Authentication
  log('[PIPELINE] Phase 1: Authentication');
  const runtime = await authenticate(config, runId, log);
  if (!runtime) {
    return { error: 'Authentication failed after all strategies exhausted' };
  }

  // Phase 2: Deep Crawl
  log('[PIPELINE] Phase 2: Deep Crawl Discovery');
  const crawlResult = await runDeepCrawl({ page: runtime.page, config, onLog: log });
  log(`[PIPELINE] Crawl complete: ${crawlResult.summary.pagesCrawled} pages, ${crawlResult.summary.endpointsFound} endpoints`);

  // Phase 3: Route Decision + Test Case Assembly
  log('[PIPELINE] Phase 3: Test Case Assembly');
  let allTestCases = [];

  if (payload.xlsx_file) {
    // XLSX provided: map cases, then fill gaps
    const xlsxCases = loadSuiteCases(config.suiteDir || 'test_suites/admin');
    const mappedCases = await mapTestCases(xlsxCases, crawlResult.serviceCatalog, config);
    allTestCases.push(...mappedCases);

    // Gap analysis: find endpoints not covered by XLSX
    const uncovered = findUncoveredEndpoints(crawlResult.serviceCatalog, mappedCases);
    if (uncovered.length > 0) {
      log(`[PIPELINE] ${uncovered.length} endpoints not covered by XLSX — auto-generating tests`);
      const autoTests = generateTestCases(uncovered, { origin: 'auto-discovered' });
      allTestCases.push(...autoTests);
    }
  } else {
    // No XLSX: auto-generate all tests from catalog
    const autoTests = generateTestCases(crawlResult.serviceCatalog, { origin: 'auto-generated' });
    allTestCases.push(...autoTests);
  }

  log(`[PIPELINE] ${allTestCases.length} total test cases assembled`);

  // Phase 4: Adaptive Test Execution
  log('[PIPELINE] Phase 4: Test Execution');
  const results = await runAdaptiveTests({
    testCases: allTestCases,
    config,
    runtime,
    onLog: log
  });

  // Phase 5: Reporting
  log('[PIPELINE] Phase 5: Report Generation');
  const reportPaths = writeUnifiedReport({
    runId,
    crawlSummary: crawlResult.summary,
    serviceCatalog: crawlResult.serviceCatalog,
    results
  });

  log(`[PIPELINE] ✓ Complete — Report: ${reportPaths.html}`);
  return { reportPaths, summary: computeSummary(results) };
}

module.exports = { runAdaptivePipeline };
```

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: URL Validation Round-Trip

For any string that passes `isValidHttpUrl()`, the string must have protocol `http:` or `https:` and a parseable hostname. For any string that fails `isValidHttpUrl()`, the unified endpoint must return HTTP 400 with `field: 'target_url'`.

**Validates: Requirements 1.3, 1.4**

### Property 2: Legacy Endpoint Deprecation

For any HTTP method and any request body sent to `/api/v1/run-codegen`, `/api/v1/run-xlsx-suite`, or `/api/v1/run-quick`, the response status SHALL be 410 and the response body SHALL contain a `migration` field pointing to `POST /api/v1/run`.

**Validates: Requirements 1.2**

### Property 3: Static Asset Filtering

For any URL string matching image, font, stylesheet, or source map patterns (`.png`, `.jpg`, `.woff2`, `.css`, `.map`, etc.), the Network_Recorder SHALL exclude it from recorded events. For any URL matching an API path pattern, the Network_Recorder SHALL include it.

**Validates: Requirements 2.2**

### Property 4: Domain Scope Enforcement

For any URL and any `allowedDomains` configuration array, the Deep Crawler SHALL navigate to the URL only if its hostname is contained in the `allowedDomains` list. For any URL whose hostname is NOT in `allowedDomains`, the crawler SHALL not navigate to it.

**Validates: Requirements 2.3**

### Property 5: Service Catalog Completeness

For any set of network events produced during a crawl, the Service_Catalog built from those events SHALL contain at least one entry for every unique `(method, normalizedPath)` pair observed in the events. Each catalog entry SHALL include the fields: `method`, `normalizedPath`, `statuses`, `pages`, and `sampleCount`.

**Validates: Requirements 2.4**

### Property 6: Crawl Page Limit Enforcement

For any `maxPages` value greater than 0, the Deep Crawler SHALL visit at most `maxPages` unique pages before stopping. The number of entries in the `pages` output array SHALL be less than or equal to `maxPages`.

**Validates: Requirements 3.2**

### Property 7: Intent Mapper Threshold Decision

For any test case and Service_Catalog, if the algorithmic score of the top match is >= 3 (the confidence threshold), the Intent_Mapper SHALL assign `mappingSource: 'algorithmic'` and SHALL NOT invoke the LLM. If the top score is < 3, the Intent_Mapper SHALL attempt LLM resolution (setting `mappingSource: 'llm'` on success or `mappingSource: 'none'` on failure).

**Validates: Requirements 4.2, 4.3**

### Property 8: Explicit Endpoints Bypass Matching

For any test case where the `endpoints` field is non-empty, the Intent_Mapper SHALL set `mappingSource: 'explicit'` and SHALL use the explicit value directly without computing any algorithmic scores or invoking the LLM.

**Validates: Requirements 4.5**

### Property 9: Test Generation Coverage Invariant

For any Service_Catalog with N unique endpoints, the Test_Generator SHALL produce at least N test cases (one per endpoint). For any POST or PATCH endpoint, at least one additional negative test case SHALL be produced.

**Validates: Requirements 5.1, 5.2, 5.3**

### Property 10: Generated Test Payload Uses Observed Fields

For any Service_Catalog entry that has a non-null `requestBody` sample, the positive test case generated for that entry SHALL include a `testData` field containing the same top-level field names as observed in the sample.

**Validates: Requirements 5.5**

### Property 11: Test Type Classification Correctness

For any test case whose `steps` or `title` contain one of the UI keywords ("navigate", "click", "fill", "select", "verify page", "screenshot"), `classifyTestType()` SHALL return `'ui'`. For any test case whose `steps` and `title` do NOT contain any UI keywords, `classifyTestType()` SHALL return `'api'`.

**Validates: Requirements 6.3, 6.4**

### Property 12: Gap Analysis Identifies Uncovered Endpoints

For any Service_Catalog and any set of mapped test cases, the gap analyzer SHALL produce a list containing every catalog entry whose `normalizedPath` does not appear in any mapped test case's `mappedEndpoints`. The uncovered set SHALL be the exact set difference.

**Validates: Requirements 7.1**

### Property 13: Auto-Discovered Origin Labeling

For any test case produced by the Test_Generator with `origin: 'auto-discovered'`, that label SHALL persist through execution and appear in the final TestResult's `origin` field unchanged.

**Validates: Requirements 7.3**

### Property 14: Execution Order — XLSX Before Auto-Generated

For any execution run containing both XLSX-sourced and auto-generated test cases, all XLSX-sourced test results SHALL appear before all auto-generated test results in the results array. Formally: for all indices i < j where results[j].origin is 'xlsx-mapped', results[i].origin SHALL also be 'xlsx-mapped'.

**Validates: Requirements 7.4**

