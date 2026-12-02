# Implementation Tasks

## Task 1: Create Test Case Classifier Module

### Description
Build `src/codegen/testCaseClassifier.js` — the core classification engine that analyzes each XLSX row and assigns a label of "ui", "backend", or "mixed" with a confidence score.

### Files to Create/Modify
- Create: `src/codegen/testCaseClassifier.js`

### Acceptance Criteria
- [x] 1.1 Exports `classifyTestCase(testCase)` returning `{ label, confidence, signals }`
- [x] 1.2 Exports `classifyAll(testCases)` returning `{ classifications, summary }`
- [x] 1.3 Detects backend classification when `endpoints` field contains path-like strings And overall, the tool can fill any kind of form, only the things such as  (starting with `/` or containing `/api/`, `/v1/`, etc.)
- [x] 1.4 Detects UI classification when `steps` or `title` contain UI keywords from the built-in dictionary
- [x] 1.5 Detects mixed classification when both endpoint and UI signals are present
- [x] 1.6 Defaults to "ui" with confidence 0.4 when no signals detected
- [x] 1.7 Confidence score always between 0.0 and 1.0
- [x] 1.8 Summary counts (ui + backend + mixed) always equal total test case count

## Task 2: Create Test Case Classifier Property Tests

### Description
Write property-based tests for the classifier to verify invariants hold for arbitrary inputs.

### Files to Create/Modify
- Create: `src/codegen/testCaseClassifier.property.test.js`

### Acceptance Criteria
- [x] 2.1 Property: classifyTestCase always returns a valid label (one of 'ui', 'backend', 'mixed')
- [x] 2.2 Property: confidence is always in range [0.0, 1.0]
- [x] 2.3 Property: classifyAll summary counts sum to input array length
- [x] 2.4 Property: non-empty endpoints field never produces pure "ui" label (must be "backend" or "mixed")
- [x] 2.5 Property: UI keywords in steps with empty endpoints always produces "ui" label

## Task 3: Create Step Parser Module

### Description
Build `src/codegen/stepParser.js` — parses the free-text "Steps" column from Excel into structured action objects that the UI executor can interpret.

### Files to Create/Modify
- Create: `src/codegen/stepParser.js`

### Acceptance Criteria
- [x] 3.1 Exports `parseSteps(stepsText)` returning `Array<StepAction>`
- [x] 3.2 Splits multi-line text by newlines, numbered lists (1. 2. 3.), or bullet points
- [x] 3.3 Recognizes click actions: "click on", "click the", "press", "tap"
- [x] 3.4 Recognizes fill actions: "enter", "type", "fill", "input" with value and target
- [x] 3.5 Recognizes select actions: "select X from Y", "choose X in Y"
- [x] 3.6 Recognizes navigate actions: "navigate to", "go to", "open"
- [x] 3.7 Recognizes upload actions: "upload X to Y", "attach file"
- [x] 3.8 Recognizes verify actions: "verify", "check", "ensure", "confirm", "validate"
- [x] 3.9 Every StepAction has a non-empty `raw` field containing the original step text
- [x] 3.10 Returns at least one StepAction for any non-empty input (with action 'unknown' for unrecognized patterns)

## Task 4: Create Step Parser Property Tests

### Description
Write property-based tests for the step parser to verify parsing invariants.

### Files to Create/Modify
- Create: `src/codegen/stepParser.property.test.js`

### Acceptance Criteria
- [x] 4.1 Property: parseSteps on non-empty string always returns array with length >= 1
- [x] 4.2 Property: every StepAction.raw is a non-empty substring of the input text
- [x] 4.3 Property: StepAction.action is always one of the recognized action types or 'unknown'

## Task 5: Create AI Element Resolver Module

### Description
Build `src/codegen/aiElementResolver.js` — uses the AI provider to locate DOM elements that cannot be found by standard selectors, given a natural-language description from the test steps.

### Files to Create/Modify
- Create: `src/codegen/aiElementResolver.js`

### Acceptance Criteria
- [x] 5.1 Exports `resolveElement({ page, description, aiLayer })` returning a CSS selector string or null
- [x] 5.2 Takes a minimal DOM snapshot (visible elements: text, role, tag, id, class, up to 100 elements)
- [x] 5.3 Sends snapshot + description to AI with prompt asking for CSS selector
- [x] 5.4 Validates returned selector exists on the page before returning it
- [x] 5.5 Returns null if AI is unavailable, returns invalid selector, or element not found
- [x] 5.6 Implements a cache keyed by (page URL + description) to avoid repeated AI calls for the same element

## Task 6: Create UI Test Executor Module

### Description
Build `src/codegen/uiTestExecutor.js` — the core module that drives Playwright to execute UI-classified test cases by following parsed step actions.

### Files to Create/Modify
- Create: `src/codegen/uiTestExecu And overall, the tool can fill any kind of form, only the things such as tor.js`

### Acceptance Criteria
- [x] 6.1 Exports `executeUiTest({ page, testCase, steps, trafficInterceptor, aiLayer, config, onLog })`
- [x] 6.2 Navigates to starting UR And overall, the tool can fill any kind of form, only the things such as L from preconditions or config baseUrl
- [x] 6.3 For each step: maps targ And overall, the tool can fill any kind of form, only the things such as et description to DOM element using text/role/label selectors
- [x] 6.4 Falls back to `aiElementResolver` when standard selectors fail
- [x] 6.5 Executes actions: click, fill (with value from Test Data), select, navigate, upload, hover, scroll, wait
- [x] 6.6 Starts/stops interaction correlation on traffic interceptor for each step
- [x] 6.7 Waits for page stabilit And overall, the tool can fill any kind of form, only the things such as y (networkidle + 500ms) after each interaction
- [x] 6.8 Captures screenshot on step failure
- [x] 6.9 Evaluates pass/fail by comparing Expected Result against page state (text, visibility, URL, toasts)
- [x] 6.10 Enforces per-step timeout of 30 seconds
- [x] 6.11 Continues execution after individual step failure (does not abort remaining steps)
- [x] 6.12 Maps Test Data column values to form fields using key-value matching against labels/placeholders

## Task 7: Create Classified Pipeline Orchestrator

### Description
Build `src/pipeline/classifiedPipeline.js` — orchestrates the full classified flow: load → classify → report → execute backend → execute UI → execute mixed → merge results.
 And overall, the tool can fill any kind of form, only the things such as 
### Files to Create/Modify
- Create: `src/pipeline/classifiedPipeline.js`

### Acceptance Criteria
- [x] 7.1 Exports `runClassifiedPipeline({ suiteDir, config, runId, runtime, onLog })`
- [x] 7.2 Loads test cases via `loadSuiteCases(suiteDir)`
- [x] 7.3 Classifies all test cas And overall, the tool can fill any kind of form, only the things such as es and logs the classification summary
- [x] 7.4 Partitions into backend, UI, and mixed groups
- [x] 7.5 Executes backend tests first using `runCodegenSuite` with only backend-classified cases
- [x] 7.6 Creates shared authenticated Playwright browser context for all UI tests
- [x] 7.7 Executes UI tests using `uiTestExecutor` with shared context
- [x] 7.8 Executes mixed tests: UI execution + network validation against expected endpoints
- [x] 7.9 Merges all results into unified result set preserving execution order (backend → UI → mixed)
- [x] 7.10 Handles session expiry during UI tests by attempting token/session renewal
- [x] 7.11 Logs start and completion of each classification group batch

## Task 8: Create Classified Reporter

### Description
Build `src/codegen/classifiedReporter.js` — extends the existing HTML report template with classification badges, breakdown summary, and network capture sections for UI tests.

### Files to Create/Modify
- Create: `src/codegen/classifiedReporter.js`

### Acceptance Criteria
- [x] 8.1 Exports `writeClassifiedReport({ runId, config, results, summary, classifications })`
- [x] 8.2 Produces HTML with classification badge per test case (Backend=green, UI=blue, Mixed=purple)
- [x] 8.3 Summary section shows counts and percentages broken down by classification type
- [x] 8.4 UI test results include expandable "Network Capture" section with method, URL, status
- [x] 8.5 UI test results include step-by-step execution log
- [x] 8.6 Screenshots (before/after/failure) embedded for UI tests
- [x] 8.7 Report file written to `reports/classified-report-{runId}.html`

## Task 9: Integrate Classified Pipeline with Server

### Description
Modify `server.js` to route `POST /api/v1/run-codegen` and `POST /api/v1/run-unified` through the new classified pipeline.

### Files to Create/Modify
- Modify: `server.js`
- Modify: `src/pipeline/unifiedPipeline.js`

### Acceptance Criteria
- [x] 9.1 `POST /api/v1/run-codegen` calls `runClassifiedPipeline` instead of directly spawning agent-codegen-suite
- [x] 9.2 `POST /api/v1/run-unified` Phase 2 uses classified pipeline
- [x] 9.3 Classification summary appears in the frontend log stream before execution starts
- [x] 9.4 Report URL returned by completion endpoint points to the classified report
- [x] 9.5 Existing backend-only behavior preserved when all tests classify as backend (no regression)
- [x] 9.6 OTP flow remains functional for both UI and backend auth

## Task 10: AI Classification Fallback Integration

### Description
Wire the AI escalation path for ambiguous classifications — when heuristic confidence is below 0.5, send the test case to the AI provider for classification.

### Files to Create/Modify
- Modify: `src/codegen/testCaseClassifier.js`
- Modify: `src/ai/aiLayer.js`

### Acceptance Criteria
- [x] 10.1 `classifyTestCase` accepts optional `aiLayer` parameter for AI-assisted classification
- [x] 10.2 AI is only called when heuristic confidence < 0.5
- [x] 10.3 AI prompt includes title, steps, expected result, and test type
- [x] 10.4 AI response parsed to extract classification label
- [x] 10.5 If AI is unavailable (circuit breaker tripped, provider error), heuristic result used as-is
- [x] 10.6 AI call count capped at 10 per classification batch to avoid excessive API usage

## Task 11: End-to-End Integration Test

### Description
Write integration tests verifying the full classified pipeline flow with mock test cases.

### Files to Create/Modify
- Create: `src/pipeline/classifiedPipeline.test.js`

### Acceptance Criteria
- [x] 11.1 Test: array of mixed UI/backend tes And overall, the tool can fill any kind of form, only the things such as t cases classifies correctly
- [x] 11.2 Test: classification summary logged before execution
- [x] 11.3 Test: backend tests routed to codegen pipeline
- [x] 11.4 Test: UI tests produce step execution results
- [x] 11.5 Test: mixed tests include both UI execution and network validation
- [x] 11.6 Test: empty XLSX produces empty results with zero summary
- [x] 11.7 Test: all-backend XLSX behaves identically to pre-classification behavior
