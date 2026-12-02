# Design Document

## Overview

The Unified Test Classification Engine introduces a classification layer that reads the entire XLSX test suite, categorizes each test case as "ui", "backend", or "mixed", reports the breakdown, and then routes each test to the appropriate executor. Backend tests continue through the existing `codegenSuiteRunner`. UI tests are executed via a new AI-driven browser automation module that interprets Excel step descriptions and drives Playwright interactions. Mixed tests combine both approaches.

## Architecture

### System Components

```
┌──────────────────────────────────────────────────────────────────┐
│                        server.js (Express)                        │
│  POST /api/v1/run-codegen  |  POST /api/v1/run-unified           │
└──────────────────────┬───────────────────────────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────────────────────────┐
│                   classifiedPipeline.js                           │
│  1. Load XLSX → 2. Classify → 3. Report Summary → 4. Execute    │
└─────┬──────────────────┬──────────────────────┬──────────────────┘
      │                  │                      │
      ▼                  ▼                      ▼
┌───────────┐   ┌────────────────┐    ┌─────────────────────┐
│ testCase  │   │ Classification │    │  Execution Router   │
│ Classifier│   │   Summary      │    │                     │
│ .js       │   │   Reporter     │    │ backend → codegen   │
│           │   │                │    │ ui → uiTestExecutor │
│           │   │                │    │ mixed → both        │
└───────────┘   └────────────────┘    └─────────────────────┘
                                              │
                      ┌───────────────────────┼───────────────┐
                      ▼                       ▼               ▼
          ┌─────────────────┐    ┌────────────────────┐   ┌──────────────┐
          │ codegenSuite    │    │ uiTestExecutor.js  │   │ unified      │
          │ Runner.js       │    │ (NEW)              │   │ Reporter.js  │
          │ (existing)      │    │                    │   │ (enhanced)   │
          └─────────────────┘    └──────────┬─────────┘   └──────────────┘
                                            │
                              ┌─────────────┼─────────────┐
                              ▼             ▼             ▼
                    ┌────────────┐  ┌────────────┐  ┌──────────────┐
                    │ stepParser │  │ AI Element │  │ trafficInter │
                    │ .js (NEW)  │  │ Resolver   │  │ ceptor.js    │
                    │            │  │ .js (NEW)  │  │ (existing)   │
                    └────────────┘  └────────────┘  └──────────────┘
```

### New Modules

| Module | Path | Responsibility |
|--------|------|----------------|
| `testCaseClassifier.js` | `src/codegen/testCaseClassifier.js` | Classifies test case rows as ui/backend/mixed using heuristics + AI fallback |
| `classifiedPipeline.js` | `src/pipeline/classifiedPipeline.js` | Orchestrates: load → classify → report → execute (backend → UI → mixed) |
| `uiTestExecutor.js` | `src/codegen/uiTestExecutor.js` | Drives Playwright browser for UI-classified tests, follows Excel steps |
| `stepParser.js` | `src/codegen/stepParser.js` | Parses "Steps" column text into structured action objects |
| `aiElementResolver.js` | `src/codegen/aiElementResolver.js` | Uses AI to locate ambiguous DOM elements when step mapping fails |
| `classifiedReporter.js` | `src/codegen/classifiedReporter.js` | Extends codegenReporter with classification badges and network capture sections |

### Modified Modules

| Module | Change |
|--------|--------|
| `server.js` | Route handler calls `classifiedPipeline` instead of `runCodegenSuite` directly |
| `src/pipeline/unifiedPipeline.js` | Phase 2 uses classified execution instead of raw codegen |
| `src/suite/suiteLoader.js` | No changes needed (already provides normalized rows) |

---

## Detailed Design

### 1. Test Case Classifier (`testCaseClassifier.js`)

```javascript
/**
 * @param {object} testCase - Normalized row from suiteLoader
 * @returns {ClassificationResult} { label: 'ui'|'backend'|'mixed', confidence: number, signals: string[] }
 */
function classifyTestCase(testCase) { ... }

/**
 * @param {Array} testCases - All normalized rows
 * @returns {{ classifications: ClassificationResult[], summary: ClassificationSummary }}
 */
function classifyAll(testCases) { ... }
```

**Classification Algorithm:**

1. **Signal Collection:**
   - Check `endpoints` field: if non-empty and contains path-like strings → `+backend` signal
   - Check `steps` + `title` for UI keywords (built-in dictionary) → `+ui` signal
   - Check `testType` column: "UI" or "Functional" → `+ui` signal
   - Check `testType` column: "API" or "Integration" with endpoints → `+backend` signal

2. **Decision Matrix:**
   - Only backend signals → `"backend"` (confidence: 0.9)
   - Only UI signals → `"ui"` (confidence: 0.85)
   - Both backend AND UI signals → `"mixed"` (confidence: 0.8)
   - No clear signals → `"ui"` (confidence: 0.4) — default, escalate to AI if available

3. **AI Escalation (confidence < 0.5):**
   - Send title + steps + expected result to AI provider
   - Prompt: "Classify this test case as UI-based or backend-based..."
   - Parse AI response → override label if AI confidence > algorithmic confidence

**Built-in UI Keywords Dictionary:**
```javascript
const UI_KEYWORDS = [
  'click', 'select', 'navigate', 'fill', 'upload', 'drag', 'dropdown',
  'checkbox', 'radio', 'toggle', 'scroll', 'hover', 'submit', 'browse',
  'open', 'close', 'expand', 'collapse', 'type', 'enter', 'tab',
  'switch', 'press', 'tap', 'form', 'button', 'link', 'modal',
  'dialog', 'menu', 'popup', 'page', 'screen', 'field', 'input',
  'verify.*displayed', 'verify.*visible', 'should.*appear', 'redirected',
  'toast', 'notification', 'alert', 'error.*message.*displayed'
];
```

**Endpoint Pattern Detection:**
```javascript
const ENDPOINT_PATTERNS = [
  /^\//, // Starts with /
  /\/api\//, // Contains /api/
  /\/v[1-9]\//, // Contains /v1/, /v2/, etc.
  /^(GET|POST|PUT|PATCH|DELETE)\s+\//i, // Explicit method + path
  /\.(json|xml)$/, // Ends with data format extension
];
```

### 2. Step Parser (`stepParser.js`)

Parses free-text step descriptions from the Excel "Steps" column into structured actions.

```javascript
/**
 * @param {string} stepsText - Raw text from Steps column (may be multi-line, numbered)
 * @returns {Array<StepAction>}
 *
 * StepAction = { 
 *   action: 'click'|'fill'|'select'|'navigate'|'upload'|'wait'|'verify'|'hover'|'scroll'|'press',
 *   target: string,      // element description (e.g., "Register button", "Email field")
 *   value: string|null,  // value to enter (for fill/select)
 *   raw: string          // original step text
 * }
 */
function parseSteps(stepsText) { ... }
```

**Parsing Strategy:**
1. Split by newlines, numbered lists (`1.`, `2.`), or bullet points
2. For each step line, match against action patterns:
   - `click on/click the/press {target}` → `{ action: 'click', target }`
   - `enter/type/fill/input {value} in/into {target}` → `{ action: 'fill', target, value }`
   - `select {value} from {target}` → `{ action: 'select', target, value }`
   - `navigate to/go to/open {url_or_page}` → `{ action: 'navigate', target }`
   - `upload {file} to/in {target}` → `{ action: 'upload', target, value: file }`
   - `wait for/until {condition}` → `{ action: 'wait', target: condition }`
   - `verify/check/ensure {assertion}` → `{ action: 'verify', target: assertion }`
   - `hover over {target}` → `{ action: 'hover', target }`
   - `scroll to/down/up {target}` → `{ action: 'scroll', target }`

### 3. UI Test Executor (`uiTestExecutor.js`)

```javascript
/**
 * Execute a single UI test case in the browser.
 *
 * @param {object} opts
 * @param {object} opts.page - Authenticated Playwright page
 * @param {object} opts.testCase - Normalized row
 * @param {Array<StepAction>} opts.steps - Parsed step actions
 * @param {object} opts.trafficInterceptor - Network capture instance
 * @param {object} opts.aiLayer - AI inference layer
 * @param {object} opts.config - Suite config
 * @param {function} opts.onLog - Log callback
 * @returns {Promise<UiTestResult>}
 */
async function executeUiTest({ page, testCase, steps, trafficInterceptor, aiLayer, config, onLog }) { ... }
```

**Execution Flow per Test Case:**
1. Navigate to the starting URL (from test case preconditions or config base URL)
2. Attach traffic interceptor to page
3. For each parsed step:
   a. Start interaction correlation in traffic interceptor
   b. Map step target to DOM element:
      - Try text-based selectors (`text=`, `role=`, `placeholder=`)
      - Try label association (`label[for=]`)
      - If no match → call `aiElementResolver` with page snapshot + step description
   c. Execute the action (click, fill, select, etc.)
   d. Wait for page stability (network idle + 500ms DOM settle)
   e. Stop interaction correlation → capture triggered network requests
   f. On timeout/failure → screenshot + log + mark step failed
4. After all steps: evaluate pass/fail using Expected Result comparison
5. Return `{ passed, failures, steps: [...stepResults], networkCapture, screenshots }`

### 4. AI Element Resolver (`aiElementResolver.js`)

```javascript
/**
 * Use AI to locate a DOM element matching a natural-language description.
 *
 * @param {object} opts
 * @param {object} opts.page - Playwright page
 * @param {string} opts.description - Natural language element description (e.g., "Register button")
 * @param {object} opts.aiLayer - AI layer instance
 * @returns {Promise<string|null>} CSS selector or null
 */
async function resolveElement({ page, description, aiLayer }) { ... }
```

**Strategy:**
1. Take a minimal DOM snapshot (visible elements, their text, roles, labels, up to 100 elements)
2. Send to AI: "Given this page structure, provide the CSS selector for: {description}"
3. Validate the returned selector exists on the page
4. Cache successful resolutions for the same page route + description

### 5. Classified Pipeline (`classifiedPipeline.js`)

```javascript
/**
 * Run the full classified pipeline.
 *
 * @param {object} opts
 * @param {string} opts.suiteDir
 * @param {object} opts.config
 * @param {string} opts.runId
 * @param {object} opts.runtime - { bearerToken, storageStatePath }
 * @param {function} opts.onLog
 * @returns {Promise<{summary, reportPaths}>}
 */
async function runClassifiedPipeline({ suiteDir, config, runId, runtime, onLog }) { ... }
```

**Orchestration Flow:**
1. Load test cases via `loadSuiteCases(suiteDir)`
2. Classify all via `classifyAll(testCases)` → get classifications + summary
3. Log classification summary to run stream
4. Partition into 3 groups: `backendTests`, `uiTests`, `mixedTests`
5. **Execute backend tests** → call existing `runCodegenSuite()` with only backend-classified cases
6. **Execute UI tests** → create shared browser context → iterate UI cases → call `executeUiTest()` for each
7. **Execute mixed tests** → UI execution first, then validate captured network against expected endpoints
8. Merge all results into a unified result set
9. Generate classified report via `classifiedReporter`
10. Return summary + report paths

### 6. Classified Reporter (`classifiedReporter.js`)

Extends the existing `codegenReporter.js` HTML template with:
- Classification badge per test case (colored: green=backend, blue=UI, purple=mixed)
- Summary section with pie chart or bar showing breakdown
- For UI tests: expandable "Network Capture" section showing intercepted API calls
- For UI tests: step-by-step execution log with screenshots

### 7. Integration with server.js

The `POST /api/v1/run-codegen` handler changes minimally:

```javascript
// Before: directly runs codegen suite
const { runCodegenSuite } = require('./src/codegen/codegenSuiteRunner');

// After: uses classified pipeline (which internally calls codegen for backend tests)
const { runClassifiedPipeline } = require('./src/pipeline/classifiedPipeline');
```

The classified pipeline is a superset — when all tests are backend-only, it behaves identically to the current flow.

---

## Data Flow

```
XLSX File
    │
    ▼
loadSuiteCases() → Array<NormalizedRow>
    │
    ▼
classifyAll() → { classifications: [...], summary: { ui: N, backend: M, mixed: K } }
    │
    ├─── Log summary to run stream
    │
    ▼
Partition by label
    │
    ├── backend[] ──→ runCodegenSuite() ──→ BackendResult[]
    │
    ├── ui[] ──→ For each:
    │              parseSteps() → StepAction[]
    │              executeUiTest() → UiTestResult
    │           ──→ UiResult[]
    │
    └── mixed[] ──→ executeUiTest() + validate network vs endpoints ──→ MixedResult[]
    │
    ▼
Merge all results → classifiedReporter → HTML report
```

---

## Correctness Properties

### Property 1: Classification Completeness
For any array of N test case rows passed to `classifyAll()`, the returned `classifications` array SHALL have exactly N entries, and `summary.ui + summary.backend + summary.mixed` SHALL equal N.

### Property 2: Classification Label Validity
For any test case row, `classifyTestCase(row).label` SHALL be one of exactly three values: `"ui"`, `"backend"`, or `"mixed"`.

### Property 3: Confidence Range Invariant
For any test case row, `classifyTestCase(row).confidence` SHALL be a number in the range [0.0, 1.0] inclusive.

### Property 4: Endpoint Signal Determinism
For any test case row where the `endpoints` field is a non-empty string containing at least one path starting with `/`, the classification SHALL include `"backend"` signal (label is either `"backend"` or `"mixed"`, never pure `"ui"`).

### Property 5: UI Keyword Signal Determinism
For any test case row where the `steps` field contains at least one recognized UI keyword from the built-in dictionary AND the `endpoints` field is empty, the classification SHALL be `"ui"`.

### Property 6: Step Parser Completeness
For any non-empty steps text, `parseSteps(text)` SHALL return at least one StepAction object (even if action is 'unknown' for unrecognized patterns).

### Property 7: Execution Ordering Invariant
In the final results array produced by `runClassifiedPipeline()`, all backend-classified results SHALL appear before UI-classified results, and all UI-classified results SHALL appear before mixed-classified results.

### Property 8: Summary Percentage Consistency
For any classification summary, `(summary.uiPercent + summary.backendPercent + summary.mixedPercent)` SHALL equal 100 (with rounding tolerance of ±1).

### Property 9: Network Capture Non-Interference
The traffic interceptor attached during UI test execution SHALL NOT capture static assets (files ending in .js, .css, .png, .jpg, .gif, .svg, .woff, .woff2, .ttf, .ico, .map) regardless of the request URL.

### Property 10: Step Parser Round-Trip Stability
For any array of StepAction objects produced by `parseSteps(text)`, each StepAction SHALL contain a non-empty `raw` field that is a substring of the original input text.

---

## Error Handling

| Scenario | Behavior |
|----------|----------|
| XLSX has 0 test cases | Pipeline returns empty results with classification summary of all zeros |
| AI provider unavailable during classification | Falls back to heuristic-only (lower confidence, no escalation) |
| UI step element not found after AI resolution | Mark step failed, capture screenshot, continue to next step |
| Browser crash during UI test | Log error, mark test as failed, attempt to re-launch browser for next test |
| Network capture exceeds memory limit | Cap at 1000 captured requests per test case, log warning |
| Mixed test: expected endpoint not captured | Mark as partial failure with specific message about uncaptured endpoint |
| Session/token expired during UI execution | Attempt session renewal via existing OTP mechanism |

---

## Performance Considerations

- **Classification phase** is CPU-only (string matching) — completes in < 100ms for 100 test cases
- **AI escalation** only triggers for low-confidence cases (< 50% estimated), bounded to max 10 AI calls per batch
- **Browser context** is shared across all UI tests (single launch, no per-test browser overhead)
- **Network capture** uses Playwright built-in events (zero overhead vs external proxy)
- **Backend tests run first** to complete quickly and maximize valid token time for UI tests
- **Per-step timeout** of 30s prevents hung UI tests from blocking the pipeline

---

## File Structure (New Files)

```
src/
├── codegen/
│   ├── testCaseClassifier.js      ← NEW: Classification logic
│   ├── stepParser.js              ← NEW: Steps column → action objects
│   ├── uiTestExecutor.js          ← NEW: AI-driven UI test execution
│   ├── aiElementResolver.js       ← NEW: AI-powered element location
│   └── classifiedReporter.js      ← NEW: Enhanced HTML report
├── pipeline/
│   └── classifiedPipeline.js      ← NEW: Orchestrator
```
