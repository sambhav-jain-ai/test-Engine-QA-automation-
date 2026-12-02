# Implementation Plan: Interactive Endpoint Discovery

## Overview

Replace the passive `endpointDiscovery.js` with an active Interactive Discovery Engine that navigates pages, fills forms, clicks buttons, advances wizards, and captures all resulting network traffic to discover backend API endpoints. The system comprises seven new modules in `src/codegen/` that integrate seamlessly with the existing `codegenSuiteRunner.js` auto-discovery path.

## Tasks

- [x] 1. Create test data generator and safety configuration
  - [x] 1.1 Implement `src/codegen/testDataGenerator.js`
    - Export `generateFieldValue(field)` accepting field metadata (type, name, label, placeholder, pattern, minlength, maxlength, min, max, step, accept, required)
    - Implement type-specific generators: email (`@test-discovery.example` domain), tel (10-digit), name (`TestDiscovery_` prefix), IEC code (10-char alphanumeric), PAN (`[A-Z]{5}[0-9]{4}[A-Z]`), select (first non-disabled non-empty option), file (1KB of accepted type or `.txt` default), unknown (8–20 char alphanumeric)
    - Respect HTML5 validation attributes (minlength, maxlength, pattern, min, max, step)
    - Mark all generated data as synthetic (email domain, name prefix, free-text includes "test")
    - Return `{ value, strategy }` for each generated field
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9_

  - [ ]* 1.2 Write property tests for testDataGenerator — constraint satisfaction
    - **Property 11: Generated values satisfy field constraints**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.9**
    - Create `tests/property/testDataGenerator.prop.test.js` using fast-check
    - Generate random field metadata with validation attributes, verify output satisfies all constraints

  - [ ]* 1.3 Write property tests for testDataGenerator — synthetic markers
    - **Property 12: Synthetic data markers**
    - **Validates: Requirements 6.8, 9.1**
    - Verify all generated values contain required synthetic markers (email domain, name prefix, "test" substring)

  - [x] 1.4 Define safety configuration constants
    - Create a `SAFETY_CONFIG` object within `src/codegen/interactiveDiscovery.js` or as a shared constant
    - Include destructive keywords list, payment field keywords, maxFormsPerRoute (3), maxWizardSteps (10), maxElementsPerPage (50), networkSettleTimeout (5000ms), pageReadyTimeout (10000ms), globalTimeout (120000ms)
    - _Requirements: 9.2, 9.5, 9.6_

- [x] 2. Implement traffic interception and API origin resolution
  - [x] 2.1 Implement `src/codegen/trafficInterceptor.js`
    - Export `createTrafficInterceptor({ frontendBaseUrl, excludedHostnames })` returning an object with `attachToPage`, `startInteraction`, `stopInteraction`, `getAllCalls`, `getCallsForInteraction` methods
    - Wrap existing `src/discovery/networkRecorder.js` with broader capture rules
    - Capture ALL fetch/XHR regardless of origin, do NOT filter by `/api/` or `/rest/` path substrings
    - Exclude static assets by extension (`.js`, `.css`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.svg`, `.woff`, `.woff2`, `.ttf`, `.eot`, `.ico`, `.map`)
    - Exclude analytics hostnames (google-analytics.com, googletagmanager.com, www.facebook.com/tr, connect.facebook.net, hotjar.com, sentry.io, cdn.segment.com)
    - Record failed requests with failure reason (don't discard)
    - Record method, full URL, request headers, request body (POST/PUT/PATCH), response status, response headers (content-type), response body for each captured request
    - Support interaction correlation via `startInteraction`/`stopInteraction` markers
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7_

  - [ ]* 2.2 Write property tests for trafficInterceptor — filtering correctness
    - **Property 4: Traffic filtering correctness**
    - **Validates: Requirements 3.3, 3.4, 3.5, 3.6**
    - Create `tests/property/trafficInterceptor.prop.test.js` using fast-check
    - Generate random URLs with extensions, hostnames, paths; verify inclusion/exclusion rules

  - [ ]* 2.3 Write property tests for trafficInterceptor — request completeness
    - **Property 5: Captured request data completeness**
    - **Validates: Requirements 3.2**
    - Generate random request/response objects, verify all required fields are recorded

  - [x] 2.4 Implement `src/codegen/apiOriginResolver.js`
    - Export `resolveApiOrigin(allCalls, frontendOrigin)` returning `{ apiBase, confidence, reasoning }`
    - Group calls by origin (scheme + hostname + port)
    - Exclude known non-API origins (analytics, CDN-heavy origins with >90% static content)
    - Score remaining origins by: count of non-GET requests + count of JSON-returning responses
    - Select highest-scoring origin; tiebreaker: highest total request count
    - Single-origin fallback: use it if it has ≥1 JSON response or non-GET request
    - Return empty `apiBase` if no candidate qualifies, log warning
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7_

  - [ ]* 2.5 Write property tests for apiOriginResolver — scoring
    - **Property 6: API origin resolution scoring**
    - **Validates: Requirements 4.1, 4.2, 4.4**
    - Create `tests/property/apiOriginResolver.prop.test.js` using fast-check
    - Generate multi-origin traffic with varying JSON/non-GET counts, verify correct selection

  - [ ]* 2.6 Write property tests for apiOriginResolver — exclusion
    - **Property 7: Non-API origin exclusion**
    - **Validates: Requirements 4.3**
    - Generate traffic including analytics + static-heavy origins, verify they are never selected

  - [ ]* 2.7 Write property tests for apiOriginResolver — single-origin fallback
    - **Property 8: Single-origin fallback**
    - **Validates: Requirements 4.6**
    - Generate single-origin traffic with/without qualifying requests, verify correct fallback behavior

- [x] 3. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Implement page navigation and route derivation
  - [x] 4.1 Implement `src/codegen/pageNavigator.js`
    - Export `deriveRoutes({ page, testCases, baseUrl, onLog })` returning array of `{ route, normalizedPath, testCaseIds, source, matchScore }`
    - Navigate to authenticated landing page and scan all `<a>`, `<nav>`, `[role="navigation"]` elements for available routes
    - Extract keywords from each test case (module, title, steps)
    - Score discovered routes against test case keywords (keyword overlap matching)
    - Deduplicate by normalized URL path (lowercase, no trailing slash, no query params)
    - Include `/register` route when test case keywords contain "registration", "register", "sign up"
    - Fall back to crawling nav links (depth 2, max 50 unique internal links) if no keyword matches
    - Abort with warning if no routes resolved within 60 seconds
    - Complete route inspection within 30 seconds per page visited
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6_

  - [ ]* 4.2 Write property tests for pageNavigator — keyword matching
    - **Property 1: Route keyword matching produces relevant results**
    - **Validates: Requirements 1.1, 1.2**
    - Create `tests/property/pageNavigator.prop.test.js` using fast-check
    - Generate random test cases with keyword-rich titles/modules + random route sets with text labels

  - [ ]* 4.3 Write property tests for pageNavigator — URL deduplication
    - **Property 2: URL normalization produces unique routes**
    - **Validates: Requirements 1.5**
    - Generate random URL lists with deliberate duplicates (case, slashes, query params), verify uniqueness after normalization

- [x] 5. Implement UI interaction engine
  - [x] 5.1 Implement `src/codegen/uiInteractor.js`
    - Export `interactWithPage({ page, trafficInterceptor, safetyConfig, onLog })` returning array of `InteractionRecord` objects
    - Use `src/discovery/interactionInventory.js` (`getInteractionInventory()`) to scan for actionable elements (max 50 per page)
    - Identify elements using standard DOM queries (tag names, roles, ARIA attributes, CSS selectors) — no framework-specific selectors
    - Filter out dangerous elements (text matching destructive keywords, payment forms)
    - Detect wizard/multi-step patterns (Next/Continue/Proceed buttons with step indicators, max 10 steps)
    - Interaction order: fill all visible form fields first, then trigger action buttons
    - Use TestDataGenerator to generate values for form fields
    - Wait up to 5 seconds after each interaction for network requests to settle
    - Handle modals: interact with actionable elements inside, then dismiss
    - Track form submission count per route (max 3)
    - Skip elements that are obscured, detached, or unresponsive within 5 seconds
    - Wait for SPA route transitions (no DOM mutations for 500ms + no pending network requests, max 10s)
    - Traverse open shadow roots to discover elements in web components
    - Handle custom dropdowns (role="listbox", role="combobox", aria-expanded) with 3s wait for options
    - Use Playwright built-in actions (click, fill, selectOption) for real user event simulation
    - Handle native dialogs (window.confirm/alert/prompt) by dismissing without confirming
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 9.2, 9.3, 9.5, 9.6, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6_

  - [ ]* 5.2 Write property tests for uiInteractor — interaction ordering
    - **Property 3: Interaction ordering invariant — fills before clicks**
    - **Validates: Requirements 2.4**
    - Create `tests/property/uiInteractor.prop.test.js` using fast-check
    - Generate random element inventories mixing form fields and buttons, verify fills appear before clicks

  - [ ]* 5.3 Write property tests for uiInteractor — safety filtering
    - **Property 15: Safety filtering excludes dangerous interactions**
    - **Validates: Requirements 9.2, 9.5**
    - Generate random element inventories with destructive/payment keywords, verify none are interacted with

  - [ ]* 5.4 Write property tests for uiInteractor — form submission rate limit
    - **Property 16: Form submission rate limit per route**
    - **Validates: Requirements 9.6**
    - Generate random pages with many forms, verify no more than 3 submissions per route

- [x] 6. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Implement endpoint mapping and orchestrator
  - [x] 7.1 Implement `src/codegen/endpointMapper.js`
    - Export `matchEndpointsToTestCases(testCases, allApiCalls, config)` returning test cases with populated `endpoints` field
    - Score by: keyword overlap (test case title/steps vs interaction context), route match (page route vs module), HTTP method alignment (action keywords vs observed method)
    - Add keyword-match bonus for action keywords (e.g., "verify IEC", "upload document", "submit registration")
    - Minimum confidence threshold: 0.5 normalized (0–1 scale)
    - Assign only the highest-scoring endpoint when multiple exceed threshold
    - Leave endpoint empty if none exceeds 0.5
    - Allow same endpoint to be assigned to multiple test cases independently
    - Assign both endpoint path and inferred HTTP method; default to observed method if inference fails
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7_

  - [ ]* 7.2 Write property tests for endpointMapper — matching correctness
    - **Property 9: Endpoint-to-test-case matching correctness**
    - **Validates: Requirements 5.2, 5.5, 5.6**
    - Create `tests/property/endpointMapper.prop.test.js` using fast-check
    - Generate random test cases + random endpoint sets with interaction context, verify threshold and single-assignment rules

  - [ ]* 7.3 Write property tests for endpointMapper — multi-assignment independence
    - **Property 10: Same endpoint multi-assignment independence**
    - **Validates: Requirements 5.7**
    - Generate multiple test cases matching one endpoint, verify independent assignment

  - [x] 7.4 Implement `src/codegen/interactiveDiscovery.js` — Orchestrator
    - Export `discoverEndpoints({ config, runtime, testCases, onLog })` returning `{ discoveredEndpoints, allApiCalls, discoveredApiBase }`
    - Each item in `allApiCalls` must contain `{ method, path, fullUrl, origin }` for downstream consumption
    - Launch browser, create context with auth (storage state + bearer token from `runtime`)
    - Set `Authorization: Bearer` header only on requests matching the resolved backend API origin
    - Load storage state from `runtime.storageStatePath` if available
    - Create TrafficInterceptor and attach to page
    - Use PageNavigator to derive routes
    - For each route: navigate, use UIInteractor to interact, capture traffic
    - Use APIOriginResolver to determine backend origin
    - Use EndpointMapper to associate calls with test cases
    - Handle auth redirects (detect `/login` redirect, skip page if no token)
    - Handle 401 responses (mark page, log warning, continue)
    - Proceed without token/storage state on public pages (registration, login)
    - Enforce 120-second global timeout
    - Emit progress log messages via `onLog` at each stage with `[INTERACTIVE-DISCOVERY]` prefix
    - Discard browser context after discovery completes (no persistent client state)
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 8.1, 8.3, 8.5, 9.4_

  - [ ]* 7.5 Write property tests for interactiveDiscovery — auth header scoping
    - **Property 13: Auth header origin scoping**
    - **Validates: Requirements 7.5**
    - Generate random request origins with one designated API origin, verify header presence/absence

- [x] 8. Integrate with codegenSuiteRunner and add trigger logic
  - [x] 8.1 Update `src/codegen/codegenSuiteRunner.js` to invoke interactive discovery
    - Modify the existing auto-discovery block (around line 335) to invoke `interactiveDiscovery.discoverEndpoints` instead of `endpointDiscovery.discoverEndpoints` when >50% of test cases have empty/whitespace-only endpoints
    - If interactive discovery throws, returns zero `allApiCalls`, or exceeds 120s timeout, fall back to existing passive `endpointDiscovery.js`
    - Emit warning via `onLog` indicating failure reason on fallback
    - Update `config.suites.api.baseUrl` with `discoveredApiBase` when non-empty
    - _Requirements: 8.2, 8.4, 8.6_

  - [ ]* 8.2 Write property tests for trigger threshold logic
    - **Property 14: Discovery trigger threshold**
    - **Validates: Requirements 8.2**
    - Create `tests/property/triggerThreshold.prop.test.js` using fast-check
    - Generate random test case arrays with varying empty-endpoint ratios, verify correct trigger/no-trigger decision

- [x] 9. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document using fast-check
- Unit tests validate specific examples and edge cases
- All new modules use Node.js CommonJS (`module.exports` / `require`)
- Existing modules reused: `src/discovery/networkRecorder.js` (traffic capture), `src/discovery/interactionInventory.js` (element scanning)
- The integration point in `codegenSuiteRunner.js` (lines ~335-360) already has the conditional check and fallback structure — modification is minimal

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.4", "2.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.2", "2.3", "2.4"] },
    { "id": 2, "tasks": ["2.5", "2.6", "2.7", "4.1"] },
    { "id": 3, "tasks": ["4.2", "4.3", "5.1"] },
    { "id": 4, "tasks": ["5.2", "5.3", "5.4", "7.1"] },
    { "id": 5, "tasks": ["7.2", "7.3", "7.4"] },
    { "id": 6, "tasks": ["7.5", "8.1"] },
    { "id": 7, "tasks": ["8.2"] }
  ]
}
```
