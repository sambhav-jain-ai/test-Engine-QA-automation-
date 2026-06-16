# Requirements Document

## Introduction

The Universal Adaptive Testing Engine replaces the three existing run modes (codegen, xlsx-suite, quick-crawl) with a single unified adaptive pipeline. The Engine always performs a deep crawl of the target application first, discovers APIs from both network traffic and UI pages, then executes UI and API tests. When an XLSX test suite is provided, the Engine maps test cases to discovered endpoints using a hybrid algorithmic-then-LLM strategy. When no XLSX is provided, the Engine auto-generates test cases from discovered endpoints and pages. Users configure crawl depth and time limits. A single server endpoint and a single frontend "Run" button replace the three existing ones.

## Glossary

- **Engine**: The Universal Adaptive Testing Engine — the unified test orchestration system that replaces the three legacy run modes
- **Deep_Crawl**: The initial phase where the Engine navigates the target application using Playwright, recording all network traffic and discovering UI pages and API endpoints
- **Network_Recorder**: The component that intercepts and catalogs HTTP requests/responses during Deep_Crawl using Playwright's page-level request/response events
- **Service_Catalog**: The structured registry of discovered API endpoints with their methods, paths, request/response schemas, and UI trigger context
- **Intent_Mapper**: The component that maps XLSX test cases to discovered endpoints using hybrid matching (algorithmic keyword scoring first, LLM fallback for unresolved cases)
- **Test_Generator**: The component that auto-generates test cases from discovered endpoints and pages when no XLSX is provided
- **Crawl_Limits**: User-configurable constraints on the Deep_Crawl phase, including maximum page count and maximum time duration
- **Hybrid_Matching**: The two-tier matching strategy: algorithmic keyword/path scoring runs first; cases that score below a confidence threshold are resolved by the LLM
- **Adaptive_Runner**: The component that executes both UI tests (Playwright browser) and API tests (Playwright APIRequestContext) within a single run
- **Unified_Endpoint**: The single Express server route (`POST /api/v1/run`) that replaces the three legacy routes (`run-codegen`, `run-xlsx-suite`, `run-quick`)

## Requirements

### Requirement 1: Unified Server Endpoint

**User Story:** As a user, I want a single API endpoint to start a test run, so that I do not need to choose between three different modes.

#### Acceptance Criteria

1. THE Engine SHALL expose a single `POST /api/v1/run` endpoint that accepts target URL, optional backend URL, optional XLSX file reference, auth credentials, and crawl limit parameters.
2. WHEN a request is received at `POST /api/v1/run`, THE Engine SHALL deprecate and disable the legacy endpoints `POST /api/v1/run-codegen`, `POST /api/v1/run-xlsx-suite`, and `POST /api/v1/run-quick` by returning HTTP 410 Gone with a migration message.
3. THE Engine SHALL validate that `target_url` is a well-formed HTTP or HTTPS URL before starting a run.
4. IF `target_url` is missing or malformed, THEN THE Engine SHALL return HTTP 400 with a descriptive error message identifying the invalid field.

### Requirement 2: Deep Crawl Discovery Phase

**User Story:** As a user, I want the engine to automatically discover all APIs and pages of my target application, so that testing covers the full application surface.

#### Acceptance Criteria

1. WHEN a run is started, THE Engine SHALL launch a Playwright browser session and perform a Deep_Crawl of the target application starting from `target_url`.
2. WHILE Deep_Crawl is active, THE Network_Recorder SHALL intercept all HTTP requests and responses made by the browser, excluding static assets (images, fonts, stylesheets, source maps).
3. WHILE Deep_Crawl is active, THE Engine SHALL navigate discovered links within `allowedDomains` to discover additional pages and trigger API calls.
4. WHEN Deep_Crawl completes, THE Engine SHALL produce a Service_Catalog containing each discovered endpoint's HTTP method, normalized path, sample request/response bodies, response status codes, and the UI page that triggered the call.
5. THE Engine SHALL discover API endpoints from both network traffic interception during page navigation AND by parsing visible UI elements (forms, buttons, links) on each crawled page.

### Requirement 3: User-Configurable Crawl Limits

**User Story:** As a user, I want to configure how deep and how long the crawl runs, so that I can balance discovery thoroughness with execution time.

#### Acceptance Criteria

1. THE Engine SHALL accept a `crawlLimits` parameter containing optional `maxPages` (integer) and `maxDurationSeconds` (integer) fields.
2. WHILE Deep_Crawl is active, IF the number of crawled pages reaches `maxPages`, THEN THE Engine SHALL stop crawling and proceed to the test execution phase with the endpoints discovered so far.
3. WHILE Deep_Crawl is active, IF the elapsed crawl time reaches `maxDurationSeconds`, THEN THE Engine SHALL stop crawling and proceed to the test execution phase with the endpoints discovered so far.
4. IF `crawlLimits` is not provided, THE Engine SHALL use default limits of 100 pages and 300 seconds.
5. IF `maxPages` is set to 0 or `maxDurationSeconds` is set to 0, THEN THE Engine SHALL treat that specific limit as unlimited (no cap on that dimension).

### Requirement 4: Hybrid Intent Mapping (XLSX Provided)

**User Story:** As a user, I want my XLSX test cases automatically mapped to the discovered endpoints using intelligent matching, so that I do not need to manually specify exact endpoint paths.

#### Acceptance Criteria

1. WHEN an XLSX file is provided AND Deep_Crawl has completed, THE Intent_Mapper SHALL attempt algorithmic matching first by scoring each test case against the Service_Catalog using keyword overlap, path segment matching, HTTP method inference, and module-family classification.
2. WHEN algorithmic matching produces a confidence score above the threshold (score >= 3) for a test case, THE Intent_Mapper SHALL use the algorithmic match result without invoking the LLM.
3. WHEN algorithmic matching produces a confidence score below the threshold (score < 3) for a test case, THE Intent_Mapper SHALL invoke the LLM via the AI layer to resolve the mapping using the test case title, steps, expected result, and the full Service_Catalog as context.
4. IF the LLM is unavailable or returns no valid match, THEN THE Intent_Mapper SHALL mark the test case as "unmapped" and include it in the run report with status "skipped — no endpoint matched".
5. WHEN XLSX test cases contain an explicit `Endpoints` column value, THE Intent_Mapper SHALL use that value directly without performing any matching.

### Requirement 5: Auto-Generated Test Cases (No XLSX)

**User Story:** As a user, I want the engine to automatically generate test cases from discovered endpoints when I do not provide an XLSX file, so that I get immediate testing coverage without manual test case authoring.

#### Acceptance Criteria

1. WHEN no XLSX file is provided, THE Test_Generator SHALL produce at least one test case for each unique endpoint in the Service_Catalog.
2. THE Test_Generator SHALL generate positive test cases (expecting 2xx responses) for each discovered endpoint using sample request data observed during Deep_Crawl.
3. THE Test_Generator SHALL generate negative test cases (expecting 4xx responses) for POST and PATCH endpoints by sending requests with empty bodies and invalid field values.
4. THE Test_Generator SHALL infer appropriate HTTP methods for each generated test case based on the endpoint's observed usage during Deep_Crawl.
5. WHEN the Service_Catalog contains request/response body samples, THE Test_Generator SHALL use the observed field names and data types to construct realistic request payloads.

### Requirement 6: Combined UI and API Test Execution

**User Story:** As a user, I want both UI-level and API-level tests executed in a single run, so that I get comprehensive coverage of both presentation and backend logic.

#### Acceptance Criteria

1. THE Adaptive_Runner SHALL execute API tests using Playwright's `APIRequestContext` for each mapped or generated API endpoint test case.
2. THE Adaptive_Runner SHALL execute UI tests using a Playwright browser context for test cases that involve page navigation, form submission, or visual assertion.
3. WHEN a test case from the XLSX contains steps describing UI interactions (keywords: "navigate", "click", "fill", "select", "verify page", "screenshot"), THE Adaptive_Runner SHALL classify the test case as a UI test and execute it in a browser context.
4. WHEN a test case targets an API endpoint without UI interaction steps, THE Adaptive_Runner SHALL classify the test case as an API test and execute it using `APIRequestContext`.
5. THE Adaptive_Runner SHALL share authentication state (bearer token and storage state) between UI tests and API tests within the same run.

### Requirement 7: Additional Auto-Discovered Tests Beyond XLSX

**User Story:** As a user, I want the engine to test endpoints discovered during crawling that are not covered by my XLSX, so that I find issues beyond my manually authored test cases.

#### Acceptance Criteria

1. WHEN an XLSX file is provided, THE Engine SHALL identify endpoints in the Service_Catalog that have no matching XLSX test case after the Intent_Mapper completes.
2. WHEN uncovered endpoints are identified, THE Test_Generator SHALL produce auto-generated test cases for those endpoints using the same strategy as Requirement 5.
3. THE Engine SHALL label auto-generated test cases with a distinct origin marker ("auto-discovered") in the test report to differentiate them from XLSX-sourced test cases.
4. THE Engine SHALL execute auto-generated tests after completing all XLSX-sourced test cases.

### Requirement 8: Unified Frontend Run Button

**User Story:** As a user, I want a single "Run" button in the frontend that starts the adaptive pipeline, so that the UI is simple and I do not need to choose a mode.

#### Acceptance Criteria

1. THE frontend SHALL display a single "Run" button that submits to `POST /api/v1/run`.
2. THE frontend SHALL remove the three legacy mode buttons ("Run Autonomous Codegen Suite", "Run Suite from XLSX", "Quick Crawl + Test").
3. WHEN an XLSX file has been uploaded, THE frontend SHALL include the file reference in the run request body.
4. WHEN no XLSX file has been uploaded, THE frontend SHALL submit the run request without a file reference, and the Engine SHALL proceed with auto-generated tests only.
5. THE frontend SHALL display crawl limit configuration fields (max pages, max duration) with default values of 100 pages and 300 seconds.

### Requirement 9: Consolidated Reporting

**User Story:** As a user, I want a single unified report that includes results from crawl discovery, mapped XLSX tests, auto-generated tests, and both UI and API test results, so that I have a complete view of the test run.

#### Acceptance Criteria

1. THE Engine SHALL produce a single HTML report per run containing: discovery summary (pages crawled, endpoints found, duration), XLSX-mapped test results, auto-generated test results, and overall pass/fail statistics.
2. THE Engine SHALL group report results by origin: "xlsx-mapped", "auto-discovered", and by test type: "api", "ui".
3. THE Engine SHALL include the Service_Catalog summary (endpoint count by method, top modules) in the report header.
4. WHEN a test case is marked as "unmapped" or "inconclusive", THE Engine SHALL display the reason in the report alongside the test case details.
5. THE Engine SHALL write the report to `reports/adaptive-run-report-{runId}.html`.

### Requirement 10: Authentication Continuity

**User Story:** As a user, I want the unified engine to authenticate once and share credentials across all phases (crawl, UI tests, API tests), so that I only enter OTP once per run.

#### Acceptance Criteria

1. WHEN authentication is enabled, THE Engine SHALL authenticate before the Deep_Crawl phase and reuse the obtained session for all subsequent phases.
2. THE Engine SHALL attempt API bootstrap authentication first (direct login + OTP API calls), falling back to browser-based UI authentication when API bootstrap fails.
3. WHEN authentication succeeds, THE Engine SHALL propagate the bearer token and Playwright storage state to the Deep_Crawl phase, the Adaptive_Runner API tests, and the Adaptive_Runner UI tests.
4. IF authentication fails after both bootstrap and UI fallback attempts, THEN THE Engine SHALL abort the run and return an error with a descriptive message indicating the authentication failure reason.
5. WHILE a run is in progress, THE Engine SHALL refresh the bearer token using the response chain mechanism when a token refresh endpoint is available in the Service_Catalog.

### Requirement 11: Backward-Compatible Configuration

**User Story:** As a user, I want existing configurations (suite-config.json, discovery-config.json) to continue working with the new unified mode, so that I do not need to rewrite my setup.

#### Acceptance Criteria

1. THE Engine SHALL accept the existing `suite-config.json` structure and extract relevant fields (auth, api.baseUrl, fixtures, execution settings) for the unified pipeline.
2. THE Engine SHALL accept the existing `discovery-config.json` structure and use its crawl settings (allowedDomains, maxDepth, excludePatterns) for the Deep_Crawl phase.
3. WHEN the `POST /api/v1/run` endpoint receives a request body, THE Engine SHALL merge user-provided values into the base config using the same unconditional override strategy as the existing `buildConfig()` function.
4. THE Engine SHALL accept an optional `crawlLimits` field in the request body that overrides discovery-config crawl settings for the current run.
