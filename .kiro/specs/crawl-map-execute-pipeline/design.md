# Technical Design: Crawl-Map-Execute Pipeline

## Overview

This document describes the technical design for the Crawl-Map-Execute pipeline, which replaces `classifiedPipeline` for UI-type test execution. The pipeline introduces a three-phase architecture that separates discovery, mapping, and execution into distinct, testable stages.

## Architecture

The Crawl-Map-Execute pipeline replaces `classifiedPipeline` for UI-type test execution. It introduces a three-phase architecture that separates concerns:

1. **Phase 1 — Deep Crawl**: Exhaustively discovers all pages and interactive elements using Playwright
2. **Phase 2 — AI Mapping**: Maps all test cases to discovered pages in a single batch AI call
3. **Phase 3 — Guided Execution**: Navigates directly to mapped pages and delegates step execution to the existing `uiTestExecutor`

```
┌─────────────────────────────────────────────────────────────────────┐
│                   crawlMapExecute.js (orchestrator)                  │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  ┌──────────────┐    ┌──────────────┐    ┌──────────────────────┐  │
│  │ Phase 1      │    │ Phase 2      │    │ Phase 3              │  │
│  │ deepSite     │───→│ aiTest       │───→│ Guided Executor      │  │
│  │ Crawler.js   │    │ Mapper.js    │    │ (inline)             │  │
│  └──────────────┘    └──────────────┘    └──────────────────────┘  │
│        │                    │                      │                │
│        ▼                    ▼                      ▼                │
│   Site_Map             Mapping_Result        uiTestExecutor.js     │
│                                              aiTestAssistant.js    │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

## Components and Interfaces

### New Modules

| Module | Path | Responsibility |
|--------|------|----------------|
| `crawlMapExecute.js` | `src/pipeline/crawlMapExecute.js` | Top-level orchestrator — loads tests, classifies, runs phases sequentially |
| `deepSiteCrawler.js` | `src/pipeline/deepSiteCrawler.js` | Phase 1 — Playwright crawling, element extraction, Site_Map production |
| `aiTestMapper.js` | `src/pipeline/aiTestMapper.js` | Phase 2 — Prompt construction, AI call, response parsing |

### Reused Modules (no modifications)

| Module | Path | Usage |
|--------|------|-------|
| `uiTestExecutor.js` | `src/codegen/uiTestExecutor.js` | Phase 3 step execution — field filling, clicking, semantic evaluation |
| `aiTestAssistant.js` | `src/codegen/aiTestAssistant.js` | AI helpers for value inference, step interpretation, recovery |
| `aiLayer.js` | `src/ai/aiLayer.js` | AI provider abstraction — `provider.complete()` API |
| `suiteLoader.js` | `src/suite/suiteLoader.js` | Loads XLSX test cases from suite directory |
| `testCaseClassifier.js` | `src/codegen/testCaseClassifier.js` | Classifies tests as UI/backend/mixed |

---

## Component Design

### 1. Pipeline Orchestrator — `crawlMapExecute.js`

```javascript
'use strict';

const { loadSuiteCases } = require('../suite/suiteLoader');
const { classifyAll } = require('../codegen/testCaseClassifier');
const { crawlSite } = require('./deepSiteCrawler');
const { mapTestCases } = require('./aiTestMapper');
const { executeUiTest } = require('../codegen/uiTestExecutor');
const { parseSteps } = require('../codegen/stepParser');
const { createAiLayer } = require('../ai/aiLayer');
const { info } = require('../utils/logger');

/**
 * Run the Crawl-Map-Execute pipeline.
 *
 * @param {object} opts
 * @param {string} opts.suiteDir - Path to test suite XLSX directory
 * @param {object} opts.config - Suite configuration
 * @param {string} opts.runId - Unique run identifier
 * @param {object} opts.runtime - { storageStatePath, bearerToken }
 * @param {function} opts.onLog - Log callback
 * @param {object} [opts._deps] - Dependency injection for testing
 * @returns {Promise<{ summary, results, reportPaths }>}
 */
async function runCrawlMapExecute({ suiteDir, config, runId, runtime, onLog, _deps }) {
  // ...
}

module.exports = { runCrawlMapExecute };
```

**Orchestration flow:**

1. Load test cases via `suiteLoader.loadSuiteCases(suiteDir)`
2. Classify via `testCaseClassifier.classifyAll(testCases)`
3. Filter to UI-classified tests only (label === 'ui')
4. If no UI tests → return empty result `{ summary: { total: 0, ... }, results: [], reportPaths: [] }`
5. Create AI layer via `createAiLayer(config)`
6. **Phase 1**: Call `crawlSite({ config, runtime, onLog })`
7. If Site_Map is empty (pages.length === 0) → abort with error result
8. **Phase 2**: Call `mapTestCases({ siteMap, testCases: uiTests, aiLayer, config, onLog })`
9. If Mapping_Result has zero mappings → abort with error result
10. **Phase 3**: Execute tests sequentially using mapped URLs
11. Return unified `{ summary, results, reportPaths }`

**Input contract** (matches `runClassifiedPipeline`):
```javascript
{ suiteDir, config, runId, runtime, onLog }
```

**Output contract:**
```javascript
{
  summary: {
    total: number,
    passed: number,
    failed: number,
    skipped: number,
    phases: { crawl: { pages, elements, duration }, mapping: { mapped, unmapped } }
  },
  results: Array<{
    id: string,
    title: string,
    status: 'passed' | 'failed' | 'skipped',
    steps?: Array,
    failures?: Array<string>,
    mappedUrl?: string,
    confidence?: number,
    skipReason?: string,
    error?: string
  }>,
  reportPaths: string[]
}
```

---

### 2. Deep Site Crawler — `deepSiteCrawler.js`

```javascript
'use strict';

const { info } = require('../utils/logger');
let chromium;
try { chromium = require('playwright').chromium; } catch (e) { chromium = null; }

/**
 * Crawl the target application and produce a Site_Map.
 *
 * @param {object} opts
 * @param {object} opts.config - Suite configuration (baseUrl, allowedDomains, crawl settings)
 * @param {object} opts.runtime - { storageStatePath, bearerToken }
 * @param {function} opts.onLog - Log callback
 * @param {object} [opts._deps] - Dependency injection (launchBrowser, chromium)
 * @returns {Promise<SiteMap>}
 */
async function crawlSite({ config, runtime, onLog, _deps }) {
  // ...
}

module.exports = { crawlSite };
```

**Crawl algorithm (BFS):**

```
queue = [{ url: baseUrl, depth: 0, navPath: [] }]
visited = Set()
pages = []

while queue is not empty AND pages.length < maxPages:
  { url, depth, navPath } = queue.dequeue()
  if visited.has(url) OR depth > maxDepth: continue
  visited.add(url)

  navigate to url
  if session expired (401 / login redirect): log warning, break
  if navigation error: log error, continue

  title = page.title()
  elements = extractInteractiveElements(page)
  pages.push({ url, title, elements, navPath })

  discoveredLinks = extractLinks(page)
  for each link in discoveredLinks:
    if isAllowedDomain(link) AND !isDestructive(link) AND !visited.has(link):
      queue.enqueue({ url: link, depth: depth + 1, navPath: [...navPath, { type: 'link', url: link }] })

  discoveredButtons = extractClickableElements(page)
  for each button in discoveredButtons:
    if !isDestructive(button):
      click button
      if URL changed AND !visited.has(newUrl):
        queue.enqueue({ url: newUrl, depth: depth + 1, navPath: [...navPath, { type: 'click', text: button.text }] })
      navigate back
```

**Domain filtering:**
```javascript
function isAllowedDomain(url, allowedDomains) {
  try {
    const hostname = new URL(url).hostname;
    return allowedDomains.some(d => hostname === d || hostname.endsWith('.' + d));
  } catch { return false; }
}
```

**Destructive action exclusion:**
```javascript
const DESTRUCTIVE_PATTERNS = [
  /logout/i, /sign.?out/i, /log.?out/i,
  /delete/i, /remove/i, /destroy/i,
  /unsubscribe/i, /deactivate/i
];

function isDestructive(element) {
  const text = (element.textContent || '').toLowerCase();
  const href = (element.href || '').toLowerCase();
  return DESTRUCTIVE_PATTERNS.some(p => p.test(text) || p.test(href));
}
```

**Element extraction:**
```javascript
async function extractInteractiveElements(page) {
  return page.evaluate(() => {
    const selectors = 'a, button, input, select, textarea, [role="button"], [role="link"], [role="tab"]';
    const elements = document.querySelectorAll(selectors);
    return Array.from(elements).map(el => ({
      tagName: el.tagName.toLowerCase(),
      textContent: (el.textContent || '').trim().slice(0, 100),
      accessibleName: el.getAttribute('aria-label') || el.getAttribute('title') || (el.textContent || '').trim().slice(0, 60),
      role: el.getAttribute('role') || el.tagName.toLowerCase(),
      attributes: {
        id: el.id || null,
        name: el.getAttribute('name') || null,
        type: el.getAttribute('type') || null,
        href: el.getAttribute('href') || null,
        placeholder: el.getAttribute('placeholder') || null
      }
    }));
  });
}
```

**Configuration defaults:**
```javascript
const DEFAULTS = {
  maxDepth: 10,
  maxPages: 200,
  pageTimeout: 15000,
  stabilityWait: 2000
};
```

---

### 3. AI Test Mapper — `aiTestMapper.js`

```javascript
'use strict';

/**
 * Map test cases to discovered pages using a single batch AI call.
 *
 * @param {object} opts
 * @param {SiteMap} opts.siteMap - Output from Phase 1
 * @param {Array} opts.testCases - UI-classified test cases
 * @param {object} opts.aiLayer - AI layer instance
 * @param {object} opts.config - Suite configuration
 * @param {function} opts.onLog - Log callback
 * @returns {Promise<MappingResult>}
 */
async function mapTestCases({ siteMap, testCases, aiLayer, config, onLog }) {
  // ...
}

module.exports = { mapTestCases };
```

**Prompt construction:**

The mapper builds a single prompt containing:
1. System instruction (role: test-to-page mapper)
2. Complete Site_Map summary (page URL, title, top-N elements per page)
3. All test cases (id, title, steps, expectedResult)
4. Response format instruction (JSON array)

```javascript
function buildMappingPrompt(siteMap, testCases) {
  const pageSummaries = siteMap.pages.map(p => ({
    url: p.url,
    title: p.title,
    elements: p.elements.slice(0, 20).map(e => `${e.tagName}: ${e.accessibleName || e.textContent}`)
  }));

  const testSummaries = testCases.map(tc => ({
    id: tc.id,
    title: tc.title,
    steps: tc.steps,
    expectedResult: tc.expectedResult
  }));

  return [
    'You are a QA test-to-page mapping assistant.',
    'Given the discovered pages of a web application and a list of test cases,',
    'map each test case to the most appropriate page where it should be executed.',
    '',
    '## Discovered Pages',
    JSON.stringify(pageSummaries, null, 2),
    '',
    '## Test Cases',
    JSON.stringify(testSummaries, null, 2),
    '',
    'Return a JSON array where each element has:',
    '{ "testId": "...", "pageUrl": "...", "navInstructions": "...", "confidence": 0.0-1.0 }',
    '',
    'Only respond with valid JSON array. No explanation.'
  ].join('\n');
}
```

**Retry logic:**

If the first response is unparseable JSON, the mapper retries once with a simplified prompt (fewer elements per page, only test IDs and titles).

**MappingResult structure:**
```javascript
// Success
{
  success: true,
  mappings: [
    { testId: 'ADM-001', pageUrl: '/dashboard', navInstructions: 'Navigate to admin dashboard', confidence: 0.9 },
    // ...
  ]
}

// Failure
{
  success: false,
  error: 'AI mapping error: ...'
}
```

---

### 4. Guided Execution (Phase 3) — inline in `crawlMapExecute.js`

Phase 3 is implemented inline in the orchestrator since it primarily coordinates existing modules:

```javascript
async function executeGuidedTests({ mappingResult, testCases, config, runtime, aiLayer, onLog }) {
  const results = [];
  const pacingDelay = config?.crawl?.pacingDelay || 1000;

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    storageState: runtime.storageStatePath || undefined
  });

  for (const testCase of testCases) {
    const mapping = mappingResult.mappings.find(m => m.testId === testCase.id);

    // Skip low-confidence mappings
    if (!mapping || mapping.confidence < 0.3) {
      results.push({
        id: testCase.id,
        title: testCase.title,
        status: 'skipped',
        skipReason: 'No confident page mapping found',
        confidence: mapping?.confidence || 0
      });
      continue;
    }

    const page = await context.newPage();
    try {
      // Navigate directly to mapped page
      await page.goto(mapping.pageUrl, { waitUntil: 'networkidle', timeout: 15000 });

      // Delegate to existing executor
      const steps = parseSteps(testCase.steps || '');
      const result = await executeUiTest({ page, testCase, steps, aiLayer, config, onLog });

      results.push({
        id: testCase.id,
        title: testCase.title,
        status: result.passed ? 'passed' : 'failed',
        steps: result.steps,
        failures: result.failures,
        mappedUrl: mapping.pageUrl,
        confidence: mapping.confidence
      });
    } catch (err) {
      results.push({
        id: testCase.id,
        title: testCase.title,
        status: 'failed',
        error: `Navigation/execution error: ${err.message}`,
        mappedUrl: mapping.pageUrl,
        confidence: mapping.confidence
      });
    } finally {
      await page.close().catch(() => {});
    }

    // Pacing delay
    if (pacingDelay > 0) {
      await new Promise(r => setTimeout(r, pacingDelay));
    }
  }

  await context.close().catch(() => {});
  await browser.close().catch(() => {});
  return results;
}
```

---

## Data Models

### SiteMap

```javascript
/**
 * @typedef {object} SiteMap
 * @property {PageEntry[]} pages - All discovered pages
 * @property {SiteMapMetadata} metadata - Crawl metadata
 */

/**
 * @typedef {object} PageEntry
 * @property {string} url - Full page URL
 * @property {string} title - Document title
 * @property {ElementEntry[]} elements - Interactive elements on the page
 * @property {NavStep[]} navPath - Navigation path to reach this page
 */

/**
 * @typedef {object} ElementEntry
 * @property {string} tagName - HTML tag name (lowercase)
 * @property {string} textContent - Visible text (truncated to 100 chars)
 * @property {string} accessibleName - aria-label or title or visible text
 * @property {string} role - ARIA role or tag name
 * @property {object} attributes - Key attributes { id, name, type, href, placeholder }
 */

/**
 * @typedef {object} NavStep
 * @property {string} type - 'link' | 'click' | 'initial'
 * @property {string} [url] - Target URL (for link type)
 * @property {string} [text] - Clicked element text (for click type)
 */

/**
 * @typedef {object} SiteMapMetadata
 * @property {number} pageCount - Total pages discovered
 * @property {number} elementCount - Total interactive elements across all pages
 * @property {number} duration - Crawl duration in milliseconds
 * @property {string} baseUrl - Starting URL
 */
```

### MappingResult

```javascript
/**
 * @typedef {object} MappingResult
 * @property {boolean} success - Whether mapping succeeded
 * @property {TestMapping[]} [mappings] - Array of test-to-page mappings (when success=true)
 * @property {string} [error] - Error message (when success=false)
 */

/**
 * @typedef {object} TestMapping
 * @property {string} testId - Test case ID
 * @property {string} pageUrl - Mapped page URL
 * @property {string} navInstructions - Human-readable navigation instructions
 * @property {number} confidence - Mapping confidence (0.0 to 1.0)
 */
```

---

## Error Handling

| Failure Point | Behavior | Result |
|---------------|----------|--------|
| Playwright launch fails | Return error result, no phases execute | `{ summary: { total: 0 }, results: [], error: '...' }` |
| Phase 1 produces empty Site_Map | Abort, return error | `{ error: 'No pages discovered' }` |
| Phase 1 unrecoverable crash | Abort, return error, skip Phase 2 & 3 | Error in result |
| Session expired during crawl | Log warning, stop crawling, return partial Site_Map | Crawl stops early |
| AI provider error in Phase 2 | Retry once (simplified prompt), then fail | All tests marked skipped |
| Unparseable AI JSON in Phase 2 | Retry once with simplified prompt | If retry fails, all tests skipped |
| Phase 2 returns zero mappings | Abort Phase 3, return error | `{ error: 'AI mapping failed' }` |
| Single test navigation failure | Record failure, continue next test | Individual test marked failed |
| Single test execution error | Record failure, continue next test | Individual test marked failed |

---

## Configuration

The pipeline reads from existing config structure with new `crawl` section:

```javascript
{
  // Existing fields
  "baseUrl": "http://target-app.example.com",
  "allowedDomains": ["target-app.example.com"],
  "ai": { "enabled": true, ... },

  // New crawl section
  "crawl": {
    "maxDepth": 10,
    "maxPages": 200,
    "pageTimeout": 15000,
    "stabilityWait": 2000,
    "pacingDelay": 1000
  }
}
```

If `config.crawl` is absent, defaults are used.

---

## Integration Points

### Replacing classifiedPipeline

The `crawlMapExecute` pipeline is invoked instead of `classifiedPipeline` for UI tests. The server route or agent code calls:

```javascript
const { runCrawlMapExecute } = require('./pipeline/crawlMapExecute');

const result = await runCrawlMapExecute({
  suiteDir,
  config,
  runId,
  runtime,  // { storageStatePath, bearerToken }
  onLog
});
```

The output format matches `runClassifiedPipeline` so downstream reporting works without changes.

### Authentication Flow

```
uiAuth.js → runtime = { storageStatePath, bearerToken }
                │
                ├──→ deepSiteCrawler.js (Phase 1) — uses storageStatePath for browser context
                │
                └──→ Guided Executor (Phase 3) — uses storageStatePath for browser context
```

The pipeline does NOT handle authentication itself. It receives pre-authenticated `runtime` from the calling agent.

---

## Dependency Injection for Testing

All three modules accept a `_deps` parameter for dependency injection:

```javascript
// crawlMapExecute.js
async function runCrawlMapExecute({ suiteDir, config, runId, runtime, onLog, _deps }) {
  const deps = {
    loadSuiteCases,
    classifyAll,
    crawlSite,
    mapTestCases,
    executeUiTest,
    parseSteps,
    createAiLayer,
    launchBrowser: chromium ? () => chromium.launch({ headless: true }) : null,
    ..._deps
  };
  // ...
}
```

This allows unit tests to mock Playwright, AI calls, and file I/O.

---

## Testing Strategy

**Unit tests** (vitest): Each module is tested in isolation using dependency injection (`_deps` parameter). Mocked Playwright, mocked AI provider, and controlled inputs verify behavior without requiring a real browser or AI service.

**Property-based tests** (vitest + fast-check): The 13 correctness properties below are validated with 100+ random inputs each — verifying structural invariants (Site_Map shape, result format), filtering logic (domain filtering, destructive exclusion, UI-only filtering), and resilience (error continuation, phase ordering).

**Integration tests**: End-to-end crawl against a local test fixture (static HTML site served by a simple HTTP server) validates the full Phase 1→2→3 flow with real Playwright interactions.

**Test isolation**: All modules use dependency injection, allowing unit tests to run without Playwright, network access, or AI provider credentials.

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Pipeline phase ordering and data flow

*For any* pipeline invocation with valid inputs, Phase 1 (crawlSite) SHALL complete before Phase 2 (mapTestCases) is called, and Phase 2 SHALL complete before Phase 3 (executeGuidedTests) is called. The Site_Map produced by Phase 1 SHALL be passed as-is to Phase 2, and the Mapping_Result from Phase 2 SHALL be passed as-is to Phase 3.

**Validates: Requirements 1.1, 1.2, 1.3**

### Property 2: Pipeline result structure invariant

*For any* pipeline execution (whether it succeeds, fails, or aborts early), the returned result object SHALL always contain a `summary` object with numeric `total`, `passed`, `failed`, `skipped` fields, a `results` array, and a `reportPaths` array.

**Validates: Requirements 1.8, 5.8**

### Property 3: Crawl domain filtering

*For any* URL encountered during crawling, if the URL's hostname is not included in the configured `allowedDomains` list, the crawler SHALL NOT navigate to that URL nor include it in the Site_Map.

**Validates: Requirements 2.5**

### Property 4: Destructive action exclusion

*For any* interactive element discovered during crawling whose text content or href matches a destructive pattern (logout, sign-out, delete, remove, destroy, deactivate, unsubscribe), the crawler SHALL NOT click that element.

**Validates: Requirements 2.6**

### Property 5: Crawl error resilience

*For any* page that throws a navigation error or timeout during crawling, the crawler SHALL log the error and continue processing remaining pages in the queue without terminating the entire crawl.

**Validates: Requirements 2.7**

### Property 6: Crawl limit enforcement

*For any* crawl execution, the number of pages in the produced Site_Map SHALL NOT exceed `config.crawl.maxPages` (default 200), and no page at a depth greater than `config.crawl.maxDepth` (default 10) SHALL be visited.

**Validates: Requirements 2.8, 2.9**

### Property 7: Site_Map structural integrity

*For any* Site_Map produced by the crawler, every page entry SHALL contain a non-empty `url` string, a `title` string, an `elements` array, and a `navPath` array. Every element SHALL contain `tagName`, `textContent`, `accessibleName`, `role`, and `attributes` (with `id`, `name`, `type`, `href`, `placeholder` keys). The metadata SHALL contain `pageCount`, `elementCount`, `duration`, and `baseUrl`.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4**

### Property 8: AI Mapper prompt completeness

*For any* site map and test case set provided to the AI Mapper, the constructed prompt SHALL contain every page's URL and title, element summaries for each page, and every test case's id, title, steps, and expectedResult.

**Validates: Requirements 4.1, 4.7, 4.8**

### Property 9: Mapping_Result structural integrity

*For any* successfully parsed AI mapping response, every entry in the Mapping_Result SHALL contain a `testId` string, a `pageUrl` string, a `navInstructions` string, and a `confidence` number in the range [0.0, 1.0].

**Validates: Requirements 4.3, 4.4**

### Property 10: Low-confidence mapping produces skip

*For any* test case whose mapping confidence is below 0.3 (or has no mapping), the Guided Executor SHALL mark the test result as `status: 'skipped'` with `skipReason: 'No confident page mapping found'`.

**Validates: Requirements 5.5**

### Property 11: Execution resilience — continue after failure

*For any* test case that throws an error during guided execution, the executor SHALL record the failure for that test and continue executing all remaining test cases in the queue.

**Validates: Requirements 7.4**

### Property 12: Phase transition logging

*For any* pipeline execution, the `onLog` callback SHALL be invoked with messages indicating the start of Phase 1, the transition from Phase 1 to Phase 2, the transition from Phase 2 to Phase 3, and pipeline completion.

**Validates: Requirements 7.5**

### Property 13: UI-only test filtering

*For any* set of loaded test cases, only those classified as `label: 'ui'` by the testCaseClassifier SHALL be passed to the crawl-map-execute phases. Test cases classified as 'backend' or 'mixed' SHALL NOT appear in the Phase 2 or Phase 3 inputs.

**Validates: Requirements 8.2**
