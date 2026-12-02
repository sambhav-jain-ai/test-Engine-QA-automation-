# Design Document: Interactive Endpoint Discovery

## Overview

Interactive Endpoint Discovery replaces the passive-only `endpointDiscovery.js` with an active approach that navigates pages, interacts with UI elements (forms, wizards, modals, dropdowns), and captures the resulting network traffic to discover backend API endpoints. The current implementation simply navigates to pages and waits for network idle — it never clicks buttons or fills forms, so API calls hidden behind interactive elements (multi-step registration, form submissions, modal workflows) are never triggered.

The new system reuses existing infrastructure (`networkRecorder.js` for traffic capture, `interactionInventory.js` for element scanning) and exposes the **same interface** as the current `discoverEndpoints()` function so `codegenSuiteRunner.js` can use it as a drop-in replacement.

### Key Design Goals

- **Active discovery**: Click buttons, fill forms, advance wizards to trigger API calls that passive navigation misses
- **Multi-origin awareness**: Capture traffic to ALL origins (not just `/api/` paths) to find backend APIs behind CDNs
- **Safety**: Use clearly synthetic data, avoid destructive actions, limit form submissions per page
- **Framework-agnostic**: Work with any SPA framework using standard DOM queries and Playwright actions
- **Same interface**: Return `{ discoveredEndpoints, allApiCalls, discoveredApiBase }` for seamless integration

## Architecture

```mermaid
graph TD
    A[codegenSuiteRunner.js] -->|"discoverEndpoints({ config, runtime, testCases, onLog })"| B[interactiveDiscovery.js]
    B --> C[PageNavigator]
    B --> D[UIInteractor]
    B --> E[TrafficInterceptor]
    B --> F[APIOriginResolver]
    B --> G[EndpointMapper]

    C -->|derives routes from test cases + live nav links| H[Playwright Page]
    D -->|fills forms, clicks buttons, advances wizards| H
    E -->|captures all fetch/XHR| H
    D -->|generates field values| I[TestDataGenerator]
    D -->|scans for actionable elements| J[interactionInventory.js]
    E -->|wraps| K[networkRecorder.js]

    F -->|analyzes origins| E
    G -->|maps calls to test cases| A

    style B fill:#4CAF50,color:#fff
    style K fill:#2196F3,color:#fff
    style J fill:#2196F3,color:#fff
```

### Module Dependency Graph

```mermaid
graph LR
    subgraph "New Modules (src/codegen/)"
        ID[interactiveDiscovery.js]
        PN[pageNavigator.js]
        UI[uiInteractor.js]
        TI[trafficInterceptor.js]
        AOR[apiOriginResolver.js]
        EM[endpointMapper.js]
        TDG[testDataGenerator.js]
    end

    subgraph "Existing Modules (reused)"
        NR[src/discovery/networkRecorder.js]
        II[src/discovery/interactionInventory.js]
        CSR[src/codegen/codegenSuiteRunner.js]
    end

    ID --> PN
    ID --> UI
    ID --> TI
    ID --> AOR
    ID --> EM
    UI --> TDG
    UI --> II
    TI --> NR
    CSR --> ID
```

## Components and Interfaces

### 1. `interactiveDiscovery.js` — Orchestrator

The main entry point that coordinates all subcomponents. Exposes the same API as the current `endpointDiscovery.js`.

```javascript
/**
 * @param {object} opts
 * @param {object} opts.config - Full suite config
 * @param {object} opts.runtime - { bearerToken, storageStatePath }
 * @param {Array}  opts.testCases - Array of test case rows
 * @param {function} [opts.onLog] - Log callback
 * @returns {Promise<{ discoveredEndpoints: Map, allApiCalls: Array, discoveredApiBase: string }>}
 */
async function discoverEndpoints({ config, runtime, testCases, onLog })
```

**Orchestration flow:**
1. Launch browser, create context with auth (storage state + bearer token)
2. Create TrafficInterceptor and attach to page
3. Use PageNavigator to derive routes from test cases
4. For each route: navigate, use UIInteractor to interact, capture traffic
5. Use APIOriginResolver to determine the backend origin
6. Use EndpointMapper to associate calls with test cases
7. Return results in the expected format

### 2. `pageNavigator.js` — Route Derivation

Derives frontend routes by analyzing test case content and live navigation elements.

```javascript
/**
 * @param {object} opts
 * @param {object} opts.page - Playwright page (authenticated)
 * @param {Array}  opts.testCases - Test cases to derive routes from
 * @param {string} opts.baseUrl - Frontend base URL
 * @param {function} [opts.onLog] - Log callback
 * @returns {Promise<Array<{ route: string, testCaseIds: string[] }>>}
 */
async function deriveRoutes({ page, testCases, baseUrl, onLog })
```

**Algorithm:**
1. Navigate to the authenticated landing page
2. Scan all `<a>`, `<nav>`, `[role="navigation"]` elements for available routes
3. Extract keywords from each test case (module, title, steps)
4. Score each discovered route against test case keywords
5. Deduplicate by normalized URL path
6. Fall back to crawling nav links (depth 2, max 50) if no keyword matches
7. Abort with warning if no routes resolved within 60 seconds

### 3. `uiInteractor.js` — Active Element Interaction

Identifies and interacts with page elements in logical order.

```javascript
/**
 * @param {object} opts
 * @param {object} opts.page - Playwright page
 * @param {object} opts.trafficInterceptor - To correlate interactions with API calls
 * @param {object} opts.safetyConfig - Destructive keyword list, max forms per page
 * @param {function} [opts.onLog] - Log callback
 * @returns {Promise<Array<InteractionRecord>>}
 */
async function interactWithPage({ page, trafficInterceptor, safetyConfig, onLog })

/**
 * @typedef {Object} InteractionRecord
 * @property {string} elementSelector - CSS selector or description of element
 * @property {string} elementText - Visible text of the interacted element
 * @property {string} interactionType - 'fill' | 'click' | 'select' | 'upload'
 * @property {number} stepIndex - Step index within wizard (0 if not a wizard)
 * @property {string} pageRoute - URL when interaction occurred
 * @property {Array} triggeredApiCalls - API calls triggered by this interaction
 */
```

**Interaction order:**
1. Scan for all actionable elements using `getInteractionInventory()` (max 50)
2. Filter out dangerous elements (destructive keywords, payment forms)
3. Detect wizard/multi-step patterns (Next/Continue/Proceed buttons with step indicators)
4. For each page/step:
   a. Identify and fill all form fields (via TestDataGenerator)
   b. Click action buttons (submit, continue, next)
   c. Wait up to 5 seconds for network activity to settle
   d. Handle modals (interact inside, then dismiss)
5. Track form submission count per route (max 3)

### 4. `trafficInterceptor.js` — Network Capture Wrapper

Wraps `networkRecorder.js` with broader capture rules (no path-based filtering).

```javascript
/**
 * @param {object} opts
 * @param {string} opts.frontendBaseUrl - To identify the frontend origin
 * @param {Array} [opts.excludedHostnames] - Analytics/tracking hostnames to exclude
 * @returns {TrafficInterceptor}
 */
function createTrafficInterceptor({ frontendBaseUrl, excludedHostnames })

/**
 * @typedef {Object} TrafficInterceptor
 * @property {function} attachToPage - Attach listeners to a Playwright page
 * @property {function} startInteraction - Mark start of an interaction (returns interactionId)
 * @property {function} stopInteraction - Mark end of an interaction
 * @property {function} getAllCalls - Get all captured API calls
 * @property {function} getCallsForInteraction - Get calls for a specific interaction
 */
```

**Capture rules:**
- Capture ALL fetch/XHR regardless of origin
- Exclude static assets by extension (`.js`, `.css`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.svg`, `.woff`, `.woff2`, `.ttf`, `.eot`, `.ico`, `.map`)
- Exclude analytics hostnames (configurable list with sensible defaults)
- Do NOT filter by `/api/` or `/rest/` path substrings
- Record failed requests with failure reason (don't discard)

### 5. `apiOriginResolver.js` — Backend Origin Detection

Analyzes captured traffic to identify the real backend API base URL.

```javascript
/**
 * @param {Array} allCalls - All captured network calls
 * @param {string} frontendOrigin - The known frontend origin (to exclude)
 * @returns {{ apiBase: string, confidence: number, reasoning: string }}
 */
function resolveApiOrigin(allCalls, frontendOrigin)
```

**Resolution algorithm:**
1. Group all calls by origin (scheme + hostname + port)
2. Exclude known non-API origins (analytics, CDN-heavy origins with >90% static content)
3. Score each remaining origin:
   - Count of non-GET requests
   - Count of JSON-returning responses
   - Presence of REST-like path patterns
4. Select the highest-scoring origin as the API base
5. Tiebreaker: highest total request count
6. Single-origin fallback: use it if it has ≥1 JSON response or non-GET request

### 6. `endpointMapper.js` — Test Case Matching

Maps discovered API calls back to test cases using contextual scoring.

```javascript
/**
 * @param {Array} testCases - Test cases to match
 * @param {Array} allApiCalls - All discovered calls with interaction context
 * @param {object} config - Suite config
 * @returns {Array} Test cases with populated `endpoints` field
 */
function matchEndpointsToTestCases(testCases, allApiCalls, config)
```

**Scoring factors:**
- Keyword overlap: test case title/steps vs interaction context (element text, form action)
- Route match: page route where call was triggered vs test case module
- HTTP method alignment: action keywords in test case vs observed method
- Minimum confidence threshold: 0.5 (normalized 0–1 scale)
- If multiple endpoints exceed threshold: assign highest-scoring only

### 7. `testDataGenerator.js` — Synthetic Form Data

Generates plausible synthetic data for form fields.

```javascript
/**
 * @param {object} field - Field metadata (type, name, label, placeholder, validation attrs)
 * @returns {{ value: string|File, strategy: string }}
 */
function generateFieldValue(field)

/**
 * @typedef {Object} FieldMetadata
 * @property {string} type - Input type (text, email, tel, number, file, select, etc.)
 * @property {string} name - Field name attribute
 * @property {string} label - Associated label text
 * @property {string} placeholder - Placeholder text
 * @property {string} pattern - Validation pattern regex
 * @property {number} minlength
 * @property {number} maxlength
 * @property {number} min
 * @property {number} max
 * @property {number} step
 * @property {string} accept - For file inputs
 * @property {boolean} required
 */
```

**Generation rules:**
| Field type | Generated value |
|---|---|
| email | `testdiscovery_{random}@test-discovery.example` |
| tel | 10-digit numeric string |
| name (by name/label) | `TestDiscovery_{random}` (4–50 chars) |
| IEC code (by name/label) | 10-char alphanumeric |
| PAN (by name/label) | `[A-Z]{5}[0-9]{4}[A-Z]` pattern |
| select | First non-disabled, non-empty option |
| file (with accept) | 1KB file of the accepted type |
| file (no accept) | 1KB plain text file |
| unknown | 8–20 char alphanumeric respecting minlength/maxlength |

All generated data is marked as synthetic (email domain `@test-discovery.example`, name prefix `TestDiscovery_`, free-text includes "test").

## Data Models

### Discovery Result (return value)

```javascript
{
  discoveredEndpoints: Map<string, string[]>,  // route → array of API paths
  allApiCalls: [
    {
      method: 'POST',
      path: '/api/identity/admin/auth/register',
      fullUrl: 'https://api.example.com/api/identity/admin/auth/register',
      origin: 'https://api.example.com',
      // Extended fields for interaction context:
      interactionId: 'abc123',
      pageRoute: '/register',
      triggerElement: 'Submit Registration',
      stepIndex: 2,
      status: 200,
      contentType: 'application/json'
    }
  ],
  discoveredApiBase: 'https://api.example.com'
}
```

### Interaction Context (internal)

```javascript
{
  interactionId: string,
  pageRoute: string,          // URL path where interaction occurred
  elementSelector: string,    // CSS selector
  elementText: string,        // Button text, label, etc.
  interactionType: string,    // 'fill' | 'click' | 'select' | 'upload'
  stepIndex: number,          // Wizard step (0 if not wizard)
  timestamp: number,
  apiCallIds: string[]        // IDs of API calls triggered by this interaction
}
```

### Route Derivation Result (internal)

```javascript
{
  route: string,              // Full URL to visit
  normalizedPath: string,     // Normalized path for deduplication
  testCaseIds: string[],      // Test case IDs that map to this route
  source: 'keyword' | 'nav-crawl' | 'fallback',
  matchScore: number          // How confident we are this route is relevant
}
```

### Safety Configuration

```javascript
{
  destructiveKeywords: [
    'delete', 'remove', 'destroy', 'purge', 'deactivate',
    'terminate', 'cancel subscription', 'revoke', 'reset',
    'drop', 'unsubscribe'
  ],
  paymentFieldKeywords: [
    'card number', 'credit card', 'debit card', 'cvv', 'cvc',
    'expiry date', 'expiration date', 'cardholder', 'billing address'
  ],
  maxFormsPerRoute: 3,
  maxWizardSteps: 10,
  maxElementsPerPage: 50,
  networkSettleTimeout: 5000,  // ms to wait for network after interaction
  pageReadyTimeout: 10000,    // ms to wait for SPA route transition
  globalTimeout: 120000       // ms total discovery timeout
}
```



## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Route keyword matching produces relevant results

*For any* set of test cases with keyword-rich titles/modules and any set of discovered routes with text content, when the PageNavigator derives routes, every returned route must share at least one keyword with the input test cases that mapped to it.

**Validates: Requirements 1.1, 1.2**

### Property 2: URL normalization produces unique routes

*For any* list of URL paths (with varying trailing slashes, case, and query parameters), after normalization and deduplication, no two entries in the output should have the same normalized form (lowercase, no trailing slash, no query params).

**Validates: Requirements 1.5**

### Property 3: Interaction ordering invariant — fills before clicks

*For any* set of actionable elements on a page (containing both form fields and action buttons), the UI_Interactor's ordered interaction sequence shall have ALL fill-type interactions (form field inputs) appear before ALL click-type interactions (button clicks, submits).

**Validates: Requirements 2.4**

### Property 4: Traffic filtering correctness

*For any* network request URL, the TrafficInterceptor shall:
- EXCLUDE the request if its file extension matches a static asset (`.js`, `.css`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.svg`, `.woff`, `.woff2`, `.ttf`, `.eot`, `.ico`, `.map`)
- EXCLUDE the request if its hostname matches the analytics exclusion list
- INCLUDE the request regardless of whether the path contains `/api/` or `/rest/`
- INCLUDE the request regardless of whether the origin differs from the frontend base URL

**Validates: Requirements 3.3, 3.4, 3.5, 3.6**

### Property 5: Captured request data completeness

*For any* non-excluded network request captured by the TrafficInterceptor, the recorded entry shall contain all required fields: HTTP method, full URL, request headers, request body (for POST/PUT/PATCH), response status, response headers, and response body.

**Validates: Requirements 3.2**

### Property 6: API origin resolution scoring

*For any* set of captured network requests from multiple origins, the API_Origin_Resolver shall select the origin with the highest count of non-GET JSON-returning requests. If two or more origins tie on that count, the origin with the highest total request count shall be selected.

**Validates: Requirements 4.1, 4.2, 4.4**

### Property 7: Non-API origin exclusion

*For any* set of captured requests, origins that are known analytics services OR origins where more than 90% of responses have static content types shall never be selected as the API base, regardless of their request counts.

**Validates: Requirements 4.3**

### Property 8: Single-origin fallback

*For any* set of captured requests where all requests target a single origin, that origin shall be selected as the API base if and only if it has at least one JSON-returning response or at least one non-GET request.

**Validates: Requirements 4.6**

### Property 9: Endpoint-to-test-case matching correctness

*For any* test case and set of discovered endpoints with interaction context, the Endpoint_Mapper shall assign an endpoint only if its normalized match score exceeds 0.5, and shall assign only the highest-scoring endpoint when multiple exceed the threshold. If no endpoint exceeds 0.5, the test case's endpoint field shall remain empty.

**Validates: Requirements 5.2, 5.5, 5.6**

### Property 10: Same endpoint multi-assignment independence

*For any* discovered endpoint and multiple test cases that each score above the 0.5 threshold for that endpoint, the endpoint shall be independently assignable to each qualifying test case without mutual exclusion.

**Validates: Requirements 5.7**

### Property 11: Generated values satisfy field constraints

*For any* form field with validation attributes (type, pattern, minlength, maxlength, min, max, step), the Test_Data_Generator shall produce a value that: has length between minlength and maxlength (inclusive), matches the pattern regex if specified, falls within min/max bounds for numeric fields, and conforms to the expected format for known field types (email, tel, name).

**Validates: Requirements 6.1, 6.2, 6.3, 6.9**

### Property 12: Synthetic data markers

*For any* value generated by the Test_Data_Generator, the output shall be identifiable as synthetic: email fields use the `@test-discovery.example` domain, name fields are prefixed with `TestDiscovery_`, and free-text fields contain the substring "test".

**Validates: Requirements 6.8, 9.1**

### Property 13: Auth header origin scoping

*For any* outgoing request during an authenticated discovery session, the `Authorization: Bearer` header shall be present if and only if the request's origin (scheme + host + port) matches the resolved backend API origin.

**Validates: Requirements 7.5**

### Property 14: Discovery trigger threshold

*For any* set of test cases, the Interactive_Discovery_Engine shall be invoked if and only if more than 50% of test cases have an empty or whitespace-only endpoints value (after trimming).

**Validates: Requirements 8.2**

### Property 15: Safety filtering excludes dangerous interactions

*For any* element whose visible text, aria-label, title, or value contains a destructive keyword (delete, remove, destroy, purge, deactivate, terminate, cancel subscription, revoke, reset, drop, unsubscribe — matched case-insensitively) OR any form containing payment-related fields (card number, credit card, CVV, etc.), the UI_Interactor shall NOT interact with that element or form.

**Validates: Requirements 9.2, 9.5**

### Property 16: Form submission rate limit per route

*For any* discovery session and any unique page route, the total number of form submissions on that route shall not exceed 3.

**Validates: Requirements 9.6**

## Error Handling

### Error Categories and Recovery Strategies

| Error Type | Source | Recovery Action |
|---|---|---|
| Navigation timeout | Page fails to load within 15s | Skip page, log warning, continue to next route |
| Element interaction failure | Element obscured/detached/unresponsive | Skip element, log failure, continue to next element |
| Network capture failure | Request errors/timeouts | Record with failure status, don't discard |
| Auth redirect detected | Page redirects to `/login` | Mark page as auth-required, skip if no token, continue |
| 401 response | Token expired or invalid | Mark page, log warning, continue remaining pages |
| Wizard step overflow | >10 steps without completion | Stop advancing, log warning, move to next interaction |
| No routes resolved | Timeout after 60s of derivation | Return empty route list, log warning |
| Overall timeout | Discovery exceeds 120s | Abort, return partial results or empty, caller falls back to passive |
| Uncaught exception | Any unhandled error | Propagate to caller, which falls back to passive discovery |

### Fallback Chain

```mermaid
graph TD
    A[Interactive Discovery Attempt] -->|Success| B[Return Results]
    A -->|Throws / Timeout / Zero Results| C[codegenSuiteRunner catches error]
    C --> D[Fall back to Passive Discovery]
    D -->|Success| E[Return Passive Results]
    D -->|Fails| F[Log warning - tests without endpoints skipped]
```

### Logging Strategy

All errors and warnings are emitted via the `onLog` callback for real-time visibility:
- `[INTERACTIVE-DISCOVERY]` prefix for all messages
- Progress messages at each stage: route derivation, page navigation, interaction start/end, endpoint count
- Warning messages for: skipped elements, timeout, auth issues, no routes found
- Error messages for: uncaught exceptions (before re-throwing)

### Dialog Handling

- Native `window.confirm` / `window.alert` / `window.prompt`: Return `false` / dismiss automatically via Playwright's `page.on('dialog')` handler
- Custom modal dialogs (confirm/cancel button pairs): Click the cancel/close button to dismiss without confirming

## Testing Strategy

### Unit Tests (Example-Based)

Unit tests cover specific scenarios, edge cases, and integration points:

| Module | Test Cases |
|---|---|
| `pageNavigator.js` | Specific keyword-to-route mappings (registration → /register), timeout behavior, empty test case handling |
| `uiInteractor.js` | Wizard detection heuristics, modal detection, element skip on failure |
| `trafficInterceptor.js` | Failed request recording, specific exclusion patterns |
| `apiOriginResolver.js` | No-candidate scenario returns empty, single-origin with no qualifying requests |
| `endpointMapper.js` | Zero-score scenario, exact keyword match examples |
| `testDataGenerator.js` | File upload with no accept attribute, all-disabled select options |
| `interactiveDiscovery.js` | Fallback to passive on timeout, config update on success |

### Property-Based Tests

Property-based testing validates universal correctness across randomly generated inputs. Uses [fast-check](https://github.com/dubzzz/fast-check) as the PBT library for Node.js.

**Configuration:**
- Minimum 100 iterations per property test
- Each test references its design document property
- Tag format: `Feature: interactive-endpoint-discovery, Property {N}: {title}`

**Properties to implement:**

| # | Property | Module Under Test | Generator Strategy |
|---|---|---|---|
| 1 | Route keyword matching | `pageNavigator.js` | Random test cases (module/title with word lists) + random route sets (paths with text labels) |
| 2 | URL deduplication | `pageNavigator.js` | Random URL lists with deliberate duplicates (case, slashes, query params) |
| 3 | Interaction ordering | `uiInteractor.js` | Random element inventories mixing form fields and buttons |
| 4 | Traffic filtering | `trafficInterceptor.js` | Random URLs with extensions, hostnames, paths |
| 5 | Captured request completeness | `trafficInterceptor.js` | Random request/response objects |
| 6 | API origin resolution scoring | `apiOriginResolver.js` | Random multi-origin traffic with varying JSON/non-GET counts |
| 7 | Non-API origin exclusion | `apiOriginResolver.js` | Traffic including analytics + static-heavy origins |
| 8 | Single-origin fallback | `apiOriginResolver.js` | Single-origin traffic with/without qualifying requests |
| 9 | Endpoint matching correctness | `endpointMapper.js` | Random test cases + random endpoint sets with interaction context |
| 10 | Multi-assignment independence | `endpointMapper.js` | Multiple test cases matching one endpoint |
| 11 | Generated values satisfy constraints | `testDataGenerator.js` | Random field metadata with validation attributes |
| 12 | Synthetic data markers | `testDataGenerator.js` | Random field types |
| 13 | Auth header origin scoping | `interactiveDiscovery.js` | Random request origins with one designated API origin |
| 14 | Discovery trigger threshold | `codegenSuiteRunner.js` (integration point) | Random test case arrays with varying empty-endpoint ratios |
| 15 | Safety filtering | `uiInteractor.js` | Random element inventories with destructive/payment keywords |
| 16 | Form submission rate limit | `uiInteractor.js` | Random pages with many forms |

### Integration Tests

Integration tests verify end-to-end behavior with a mock web application:

1. **Full discovery session** — Spin up a local Express app with forms, wizards, and multi-origin API calls. Run interactive discovery end-to-end. Verify endpoints are discovered and mapped.
2. **Auth flow** — Test with and without bearer token. Verify auth-required pages are detected and skipped gracefully.
3. **Safety** — Test against a page with delete buttons, payment forms, and confirmation dialogs. Verify none are triggered.
4. **Fallback** — Test that `codegenSuiteRunner.js` falls back to passive discovery when interactive fails.
5. **Pipeline integration** — Verify the return value shape is consumed correctly by `matchEndpointsToTestCases`.

### Test File Organization

```
tests/
├── unit/
│   ├── pageNavigator.test.js
│   ├── uiInteractor.test.js
│   ├── trafficInterceptor.test.js
│   ├── apiOriginResolver.test.js
│   ├── endpointMapper.test.js
│   └── testDataGenerator.test.js
├── property/
│   ├── pageNavigator.prop.test.js
│   ├── trafficInterceptor.prop.test.js
│   ├── apiOriginResolver.prop.test.js
│   ├── endpointMapper.prop.test.js
│   ├── testDataGenerator.prop.test.js
│   ├── uiInteractor.prop.test.js
│   └── triggerThreshold.prop.test.js
└── integration/
    ├── fullDiscovery.integration.test.js
    ├── authFlow.integration.test.js
    └── safetyGuards.integration.test.js
```
