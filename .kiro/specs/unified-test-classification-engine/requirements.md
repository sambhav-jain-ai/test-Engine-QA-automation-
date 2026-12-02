# Requirements Document

## Introduction

The Unified Test Classification Engine adds an intelligent classification layer to the TestEngine pipeline. Before executing test cases from an uploaded Excel file, the engine analyzes every row and classifies each test case as either "UI-based" or "backend-based." It then reports the classification summary (counts by type) before execution begins. Backend tests continue through the existing codegen pipeline (direct API calls via Playwright APIRequestContext). UI tests are executed through a new AI-driven browser automation path that follows the Excel test steps on the actual UI, captures network requests triggered by each interaction, and validates responses against expected results.

## Glossary

- **Classification_Engine**: The module that reads XLSX test case rows and classifies each as UI-based or backend-based using heuristic rules applied to column values.
- **UI_Test_Executor**: The module that executes UI-classified test cases by driving a Playwright browser context, following test steps from the Excel, capturing triggered network requests, and validating expected results.
- **Backend_Test_Executor**: The existing codegen pipeline (`codegenSuiteRunner.js`) that executes backend-classified test cases via direct API calls using Playwright APIRequestContext.
- **Test_Case_Row**: A single normalized row from the XLSX file representing one test case, as produced by `suiteLoader.js`.
- **Classification_Result**: An object containing the classification label ("ui" or "backend"), the confidence score, and the signals that contributed to the decision.
- **Network_Capture**: The collection of HTTP requests and responses intercepted during a UI interaction via Playwright network event listeners.
- **Classification_Summary**: An aggregated report showing the count of UI-based tests, backend-based tests, and mixed/ambiguous tests before execution begins.
- **Mixed_Test**: A test case that contains both UI interaction signals and explicit API endpoint references, requiring sequential UI execution followed by network-level validation.

## Requirements

### Requirement 1: Test Case Classification

**User Story:** As a QA engineer, I want the system to automatically classify each test case in my Excel file as UI-based or backend-based, so that the appropriate execution strategy is applied without manual tagging.

#### Acceptance Criteria

1. WHEN an XLSX file is loaded, THE Classification_Engine SHALL read all Test_Case_Row entries and produce a Classification_Result for each row within 5 seconds per 100 rows.
2. WHEN a Test_Case_Row contains a non-empty "Endpoints" column with a value matching the pattern `/<segment>` (one or more path segments beginning with a forward slash, where each segment contains alphanumeric characters, hyphens, or path parameters in `{param}` notation), THE Classification_Engine SHALL classify that row as "backend" with a confidence score of 0.9 or higher.
3. WHEN a Test_Case_Row contains one or more UI interaction keywords (click, select, navigate, fill, upload, drag, dropdown, checkbox, radio, toggle, scroll, hover) in the "Steps" column or "Title" column (matched case-insensitively as whole words), AND the "Endpoints" column is empty, THE Classification_Engine SHALL classify that row as "ui" with a confidence score of 0.85 or higher.
4. WHEN a Test_Case_Row has a "Test Type" column value that case-insensitively equals "UI" or "Functional" AND has an empty "Endpoints" column, THE Classification_Engine SHALL classify that row as "ui" with a confidence score of 0.8 or higher.
5. WHEN a Test_Case_Row contains both a non-empty "Endpoints" column matching the valid API path pattern AND one or more UI interaction keywords in the "Steps" or "Title" columns, THE Classification_Engine SHALL classify that row as "mixed" with a confidence score between 0.6 and 0.8 inclusive.
6. WHEN a Test_Case_Row has an empty "Endpoints" column, zero UI interaction keywords in the "Steps" and "Title" columns, and a "Test Type" column that is empty or does not match "UI" or "Functional", THE Classification_Engine SHALL classify that row as "ui" with a confidence score between 0.1 and 0.4 inclusive.
7. THE Classification_Engine SHALL produce a classification confidence score as a decimal number between 0.0 and 1.0 inclusive (rounded to 2 decimal places) for each Test_Case_Row, where scores above 0.7 indicate high confidence and scores at or below 0.7 indicate low confidence.
8. THE Classification_Engine SHALL evaluate classification rules in the following precedence order: criterion 5 (mixed) first, then criterion 2 (backend), then criterion 4 (ui by Test Type), then criterion 3 (ui by keywords), then criterion 6 (ui fallback), and assign the classification from the first matching rule.
9. IF a Test_Case_Row has no "ID" value or the "ID" value is empty after trimming whitespace, THEN THE Classification_Engine SHALL skip that row and exclude it from classification results.

### Requirement 2: Pre-Execution Classification Summary

**User Story:** As a QA engineer, I want to see how many tests are UI-based and how many are backend-based before execution starts, so that I can verify the classification is reasonable and estimate execution time.

#### Acceptance Criteria

1. WHEN classification is complete, THE Classification_Engine SHALL return a Classification_Summary containing the count of "ui" tests, the count of "backend" tests, the count of "mixed" tests, and the total test case count, where the sum of the three category counts equals the total.
2. WHEN the Classification_Summary is produced, THE system SHALL log the summary to the run log stream as a human-readable message containing each classification label, its count, and its percentage of the total, and this log entry SHALL appear before any test execution log entries in the stream.
3. THE Classification_Summary SHALL include a percentage breakdown by classification type, where each percentage is rounded to one decimal place (e.g., "33.3%") and the percentages are calculated as (category count / total count) * 100.
4. IF the loaded test suite contains zero test cases, THEN THE Classification_Engine SHALL return a Classification_Summary with a total of 0, all category counts of 0, and all percentages of 0.0%.

### Requirement 3: Backend Test Execution Path

**User Story:** As a QA engineer, I want backend-classified tests to execute through the existing codegen pipeline, so that API-level testing remains unchanged and reliable.

#### Acceptance Criteria

1. WHEN a test case is classified as "backend," THE Backend_Test_Executor SHALL execute it using the existing codegen pipeline (Playwright APIRequestContext with generated scripts) with the per-test timeout defined in `config.execution.timeoutMs` (default 30 seconds).
2. THE Backend_Test_Executor SHALL pass the bearer token (as the Authorization header), the response chain (tempToken, accessToken, refreshToken, resourceIds), and the full suite config to each backend test script, so that generated scripts authenticate and resolve chained values identically to the pre-classification codegen pipeline.
3. WHEN a "mixed" test case completes its UI execution phase, THE Backend_Test_Executor SHALL compare each endpoint specified in the "Endpoints" column against the captured network requests by matching both the HTTP method and the URL path, and SHALL report each specified endpoint as either "called" or "not called."
4. IF a specified endpoint in a "mixed" test case was not called during the UI execution phase, THEN THE Backend_Test_Executor SHALL mark that endpoint validation as failed and include the missing endpoint path and method in the test case failure details.
5. IF a backend test case execution fails due to a connection error or timeout, THEN THE Backend_Test_Executor SHALL mark that test case as failed with a failure message indicating the error type, and SHALL continue executing the remaining backend test cases without interruption.

### Requirement 4: UI Test Execution via AI-Driven Browser Automation

**User Story:** As a QA engineer, I want UI-classified tests to be executed by an AI-guided browser that follows the test steps written in the Excel, so that functional UI flows are tested autonomously without any manual intervention.

#### Acceptance Criteria

1. WHEN a test case is classified as "ui," THE UI_Test_Executor SHALL open a Playwright browser context authenticated with the same session (storageState and bearer token) used for backend tests, reusing the storageStatePath produced by the authentication phase.
2. WHEN the UI_Test_Executor receives a Test_Case_Row, THE UI_Test_Executor SHALL parse the "Steps" column by splitting on newline or numbered-list delimiters and interpret each resulting step as exactly one browser action from the supported set: click, fill, select, navigate, upload, wait, hover, drag, scroll, switch tabs, press keys, and submit forms.
3. IF the UI_Test_Executor encounters a step that cannot be mapped to a specific element using standard selectors (id, name, data-testid, aria-label, or visible text), THEN THE UI_Test_Executor SHALL invoke AI inference (via the configured AI provider) with the current page DOM (truncated to the configured ai.maxPromptChars limit) and the step description to identify the target element, returning a selector and a confidence score.
4. IF the AI inference confidence score is below the configured ai.confidenceThreshold (default 0.6) or the AI provider returns no result, THEN THE UI_Test_Executor SHALL capture a screenshot, log the step as "element not resolved," and mark the step as failed without halting subsequent steps in the same test case.
5. THE UI_Test_Executor SHALL be capable of full form interaction including filling text inputs, selecting dropdown options (native and custom listbox/combobox), checking/unchecking checkboxes, selecting radio buttons, uploading files via file input elements, and submitting forms.
6. THE UI_Test_Executor SHALL handle multi-step UI flows including page navigation, modal dialogs (detected via `[role="dialog"]` or `[aria-modal="true"]`), dynamic content loading (awaiting network idle and no visible spinners), tab switching, accordion expansion, and wizard-style multi-page forms up to a maximum of 10 wizard steps per test case.
7. THE UI_Test_Executor SHALL capture all network requests and responses triggered during each step execution using Playwright network event listeners, storing method, URL, status code, and response body for each captured request.
8. WHEN all steps for a UI test case are completed, THE UI_Test_Executor SHALL compare the "Expected Result" column value against the observed page state using substring matching on: visible text content, element visibility (present in DOM and not display:none), current page URL, and toast/alert message text, and against captured network responses by verifying status codes and response body field presence. The test case SHALL be marked as passed only if at least one expected-result condition matches the observed state.
9. IF a UI step fails due to element not found, element not interactable, or a timeout exceeding the per-step limit, THEN THE UI_Test_Executor SHALL capture a screenshot named `{testCaseId}-step{stepNumber}-failure.png`, log the failure with the step description and error reason, and mark the test case as failed without stopping execution of the remaining test cases in the suite.
10. THE UI_Test_Executor SHALL enforce a per-step timeout of 30 seconds and a per-test-case timeout equal to the configured execution.timeoutMs value (default 45000 milliseconds). IF the per-test-case timeout is reached, THEN THE UI_Test_Executor SHALL abort remaining steps for that test case, capture a screenshot, log a timeout failure, and proceed to the next test case.
11. WHEN the "Test Data" column contains input values in `key=value` format (separated by `and` or newline), THE UI_Test_Executor SHALL map each key to the corresponding form field by matching against input labels, placeholders, name attributes, or aria-label attributes using case-insensitive substring matching, falling back to AI inference if no direct match is found.
12. THE UI_Test_Executor SHALL wait for page stability after each interaction before proceeding to the next step, where page stability is defined as: no in-flight network requests for 500 milliseconds and no DOM mutations for 500 milliseconds, subject to a maximum stability wait of 5 seconds after which execution proceeds regardless.
13. IF the AI provider is unavailable or the ai.circuitBreaker failure threshold (default 3 failures within 60 seconds) is reached, THEN THE UI_Test_Executor SHALL skip AI inference for subsequent steps, attempt element resolution using only standard selectors, and log a warning indicating AI fallback is disabled for the remainder of the test run.

### Requirement 5: Network Request Capture During UI Execution

**User Story:** As a QA engineer, I want the system to capture the backend API calls triggered by each UI interaction, so that I can validate the full request-response cycle including the URLs invoked behind the scenes.

#### Acceptance Criteria

1. WHILE the UI_Test_Executor is executing a UI test case, THE system SHALL attach network interception listeners to the Playwright page to capture all fetch/XHR requests, excluding navigation requests for HTML documents.
2. WHEN a UI interaction triggers a network request, THE Network_Capture SHALL record the HTTP method, full URL, request headers, request body (for POST/PUT/PATCH methods), response status code, and response body (truncated to 8000 characters for text/JSON responses).
3. THE Network_Capture SHALL exclude static assets (files ending in .js, .css, .png, .jpg, .jpeg, .gif, .svg, .woff, .woff2, .ttf, .eot, .ico, .map) and analytics/tracking requests using the same filtering logic as the existing trafficInterceptor module.
4. WHEN a "mixed" test case specifies endpoints in the "Endpoints" column, THE system SHALL match captured network requests to those specified endpoints by comparing the URL path (ignoring query parameters) and HTTP method, and SHALL report each expected endpoint as either "called" or "not called."
5. THE Network_Capture SHALL associate each captured request with the specific test step that triggered it using interaction correlation (startInteraction/stopInteraction), where a request is attributed to the most recently started interaction at the time the request was initiated.
6. THE Network_Capture SHALL enforce a maximum of 1000 captured requests per test case. IF the limit is reached, THE system SHALL log a warning and stop capturing additional requests for that test case while continuing test execution.
7. WHEN a network request fails (connection refused, timeout, DNS failure), THE Network_Capture SHALL record the request with a failure reason rather than discarding it, so that failed API calls are visible in the report.
8. AFTER each UI step completes, THE system SHALL wait for network idle (no in-flight requests for 500ms) before finalizing the network capture for that step, subject to a maximum wait of 5 seconds.

### Requirement 6: Unified Report Integration

**User Story:** As a QA engineer, I want a single HTML report that shows results for both UI and backend tests with their classification labels, so that I have a complete view of the test run.

#### Acceptance Criteria

1. WHEN the unified pipeline completes execution, THE system SHALL produce a single HTML report file at `reports/classified-report-{runId}.html` containing results from both UI tests and backend tests.
2. THE report SHALL display each test case with its classification label ("UI", "Backend", or "Mixed") as a non-overlapping colored badge (Backend=green, UI=blue, Mixed=purple) adjacent to the test case identifier, with minimum dimensions of 20×14 pixels and a contrast ratio of at least 3:1 against the badge background.
3. THE report SHALL include a summary section showing total count, passed count, failed count, and skipped count broken down by each classification type ("UI", "Backend", "Mixed"), where classification types with zero test cases display a count of 0 rather than being omitted.
4. WHEN a UI test case result includes captured network requests, THE report SHALL display up to 200 intercepted API calls in an expandable section under that test case, showing for each call: the HTTP method, the request URL, and the response status code.
5. WHEN a UI test case includes screenshots (before, after, or failure), THE report SHALL embed those screenshots inline as base64-encoded images within the HTML file, each rendered at a maximum width of 420 pixels with preserved aspect ratio.
6. IF the unified pipeline completes execution but produces zero test results, THEN THE system SHALL still produce the HTML report file containing the summary section with all counts showing 0 and an empty test results section.
7. IF a screenshot file referenced by a UI test case is missing or unreadable, THEN THE report SHALL display a placeholder indicating no screenshot is available for that capture point rather than failing report generation.

### Requirement 7: Autonomous Classification Intelligence

**User Story:** As a QA engineer, I want the classification to work automatically without any manual configuration, so that I only need to provide the URL and the Excel file.

#### Acceptance Criteria

1. THE Classification_Engine SHALL operate autonomously using built-in heuristic rules without requiring any user-provided classification configuration.
2. THE Classification_Engine SHALL maintain a built-in keyword dictionary for UI interactions containing: click, select, navigate, fill, upload, drag, dropdown, checkbox, radio, toggle, scroll, hover, submit, browse, open, close, expand, collapse, type, enter, tab, switch, press, tap. THE Classification_Engine SHALL match keywords case-insensitively against the "Steps" and "Title" columns using whole-word boundary matching.
3. THE Classification_Engine SHALL recognize API endpoint patterns autonomously by detecting strings in the "Endpoints" column that start with "/" or contain "/api/", "/v1/", "/v2/", "/v3/", or contain HTTP method keywords (GET, POST, PUT, PATCH, DELETE) as case-insensitive tokens.
4. IF the built-in heuristics produce a confidence score below the configured `ai.confidenceThreshold` (default 0.6), THEN THE Classification_Engine SHALL use the configured AI provider to analyze the test case title, steps, and expected result to determine the correct classification, sending a prompt of no more than `ai.maxPromptChars` characters with a timeout of `ai.timeout` milliseconds.
5. IF the AI provider is unavailable or `ai.enabled` is false when AI fallback is needed, THEN THE Classification_Engine SHALL retain the heuristic classification result as-is and log a warning indicating the low-confidence classification was not AI-refined.
6. WHEN a Test_Case_Row has an empty or absent "Endpoints" column value AND the "Steps" or "Title" column contains at least one keyword from the built-in UI keyword dictionary, THE Classification_Engine SHALL classify that row as "ui" with a confidence score of 0.75 or higher.
7. WHEN a Test_Case_Row has an empty or absent "Endpoints" column value AND the "Steps" and "Title" columns contain zero keywords from the built-in UI keyword dictionary, THE Classification_Engine SHALL classify that row as "ui" with a confidence score of 0.4, triggering AI fallback if available.

### Requirement 8: Pipeline Integration and Execution Orchestration

**User Story:** As a QA engineer, I want the classification-based execution to be triggered from the existing "Run" button in the dashboard, so that the workflow remains seamless.

#### Acceptance Criteria

1. WHEN the user triggers a test run via `POST /api/v1/run-codegen` or `POST /api/v1/run-unified`, THE system SHALL run classification on all loaded test cases and produce the classification summary in the run log stream before any test execution begins.
2. THE system SHALL execute backend-classified tests first, then UI-classified tests, then mixed-classified tests, in that fixed order.
3. IF a classification group contains zero test cases, THEN THE system SHALL skip that group and log that it was skipped with a count of zero, proceeding to the next group without error.
4. THE system SHALL create a single authenticated Playwright browser context before the UI batch begins and reuse it for all UI-classified and mixed-classified test cases, closing it only after the mixed batch completes.
5. IF the authenticated session expires during UI test execution (detected by receiving an HTTP 401 response or a redirect to the login page), THEN THE system SHALL attempt session renewal using the same OTP/auth mechanism used during initial authentication, for a maximum of 2 renewal attempts per run.
6. IF session renewal fails after the maximum 2 attempts, THEN THE system SHALL mark all remaining UI and mixed tests as skipped with a reason indicating session loss, and proceed to finalize the run report.
7. THE system SHALL log the start and completion of each classification group batch to the run log stream, including the group name (backend, UI, or mixed) and the count of test cases in that batch.
8. IF classification fails for any test case (the classifier throws an error or returns no label), THEN THE system SHALL default that test case to the "backend" group and log a warning indicating the fallback was applied.
