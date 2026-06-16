# Requirements Document

## Introduction

This feature adds visual screenshot capture to the codegen test pipeline and introduces a live preview window in the frontend dashboard. For each test case, the system opens a browser page to capture a "before" screenshot and an "after" screenshot. These screenshots are embedded in the HTML report for visual evidence. Additionally, the frontend dashboard gains a live preview panel that streams the Playwright browser view in real-time as tests execute against the user's target website.

## Glossary

- **Screenshot_Capturer**: The module responsible for launching a browser context, navigating to the target page, and saving PNG screenshots before and after each test case execution.
- **Evidence_Server**: The Express static file serving layer that makes the evidence directory accessible to the frontend over HTTP.
- **Live_Preview_Panel**: The frontend UI component that displays a real-time stream of the Playwright browser as it navigates and tests the user's target website.
- **Codegen_Suite_Runner**: The existing orchestrator that iterates over test cases, generates scripts, and executes them sequentially.
- **Screenshot_Metadata**: A JSON object containing the file paths, timestamps, and test case IDs for all captured screenshots in a run.
- **HTML_Report**: The generated HTML file (`codegen-suite-report-{runId}.html`) that displays test results with expandable details per test case.
- **Preview_Stream**: The mechanism (periodic screenshot polling or WebSocket-based frame streaming) that delivers live browser frames to the frontend.

## Requirements

### Requirement 1: Before-Test Screenshot Capture

**User Story:** As a QA engineer, I want to see the state of the web page before each test case executes, so that I can understand the initial conditions of the test.

#### Acceptance Criteria

1. WHEN a test case begins execution in the Codegen_Suite_Runner, THE Screenshot_Capturer SHALL navigate the browser to the target application base URL (as defined in `config.suites.ui.baseUrl`) using the `load` wait condition with a 10-second timeout, and capture a full-page PNG screenshot before any API test script runs for that case.
2. THE Screenshot_Capturer SHALL create the directory if it does not exist and save the before-screenshot to the path `evidence/codegen-suite/{runId}/{caseId}-before.png`.
3. IF the browser navigation fails or the page does not reach the `load` event within 10 seconds, THEN THE Screenshot_Capturer SHALL log a warning message that includes the caseId and the failure reason, skip the screenshot capture, and continue test execution without blocking.
4. IF the browser navigation succeeds but the screenshot capture itself fails, THEN THE Screenshot_Capturer SHALL log a warning message that includes the caseId and the error reason, and continue test execution without blocking.
5. THE Screenshot_Capturer SHALL use the authenticated browser context (cookies and storage state from the auth session's `storageStatePath`) when navigating and capturing screenshots.

### Requirement 2: After-Test Screenshot Capture

**User Story:** As a QA engineer, I want to see the state of the web page after each test case executes, so that I can verify the visual outcome of the test.

#### Acceptance Criteria

1. WHEN a test case finishes execution (passed or failed) in the Codegen_Suite_Runner, THE Screenshot_Capturer SHALL navigate the browser to the target application base URL with a navigation timeout of 10 seconds, wait until the page reaches DOM content loaded state, and capture a full-page PNG screenshot.
2. WHEN a test case passes, THE Screenshot_Capturer SHALL save the after-screenshot to the path `evidence/codegen-suite/{runId}/{caseId}-after.png`.
3. WHEN a test case fails, THE Screenshot_Capturer SHALL save the after-screenshot to the path `evidence/codegen-suite/{runId}/{caseId}-failure.png`.
4. IF the after-screenshot capture fails (due to navigation timeout, browser error, or file write error), THEN THE Screenshot_Capturer SHALL log a warning message containing the caseId and the failure reason via the run logger, and continue to the next test case without blocking the suite execution.
5. WHEN the Screenshot_Capturer saves a screenshot, THE Screenshot_Capturer SHALL create the evidence output directory `evidence/codegen-suite/{runId}/` if it does not already exist before writing the file.

### Requirement 3: Screenshots in HTML Report

**User Story:** As a QA engineer, I want to see before/after screenshots directly in the HTML test report, so that I can visually verify test outcomes alongside the test results.

#### Acceptance Criteria

1. THE HTML_Report SHALL include before and after screenshot images within each test case's expandable details section, positioned after the endpoint sub-results and before the "Test Case Details" metadata table.
2. THE HTML_Report SHALL display the before-screenshot with the label "Before" and the after-screenshot with the label "After" for passed tests or "Failure" for failed tests.
3. THE HTML_Report SHALL render screenshots as inline thumbnail images with a maximum width of 400px, and WHEN the user clicks a thumbnail, THE HTML_Report SHALL display the full-size image in a new browser tab.
4. IF a screenshot file does not exist at the expected path for a test case, THEN THE HTML_Report SHALL display the placeholder text "No screenshot captured" in place of the image.
5. THE HTML_Report SHALL reference screenshots using relative paths from the report file location to the evidence directory, following the pattern `../evidence/codegen-suite/{runId}/{caseId}-before.png` for before-screenshots and `../evidence/codegen-suite/{runId}/{caseId}-after.png` or `../evidence/codegen-suite/{runId}/{caseId}-failure.png` for after-screenshots depending on test outcome.
6. IF a screenshot image fails to load in the browser (e.g., file moved or corrupted), THEN THE HTML_Report SHALL display the alt text "{caseId} - {phase} screenshot" so the user can identify which image is missing.

### Requirement 4: Screenshot Metadata Generation

**User Story:** As the system, I want structured metadata about all screenshots in a run, so that the live preview panel and API can locate and serve them.

#### Acceptance Criteria

1. WHEN all test cases in a run have completed, THE Codegen_Suite_Runner SHALL write a JSON metadata file to `evidence/codegen-suite/{runId}/screenshots.json` within 5 seconds of the last test case completing.
2. THE Screenshot_Metadata file SHALL contain a JSON array of entries, one per executed test case, where each entry includes the fields: `caseId` (string), `title` (string, max 500 characters), `module` (string), `passed` (boolean), `beforePath` (string or null), `afterPath` (string or null), and `timestamp` (string in ISO 8601 format, e.g., `"2024-01-15T10:30:00.000Z"`).
3. THE Screenshot_Metadata SHALL use forward-slash relative paths from the evidence directory root (e.g., `codegen-suite/{runId}/{caseId}-before.png`).
4. IF a screenshot file does not exist for a test case (e.g., the test was skipped or the capture failed), THEN THE Screenshot_Metadata entry SHALL set the corresponding path field (`beforePath` or `afterPath`) to `null`.
5. IF the `evidence/codegen-suite/{runId}/` directory does not exist at the time of metadata generation, THEN THE Codegen_Suite_Runner SHALL create the directory before writing `screenshots.json`.

### Requirement 5: Evidence Directory Static Serving

**User Story:** As the frontend application, I want to access screenshot files and live preview frames over HTTP, so that I can display them in the browser.

#### Acceptance Criteria

1. THE Evidence_Server SHALL serve the `evidence/` directory at the URL path `/evidence/` via Express static middleware, restricting access to files within the `evidence/` directory tree only (no path traversal above the evidence root).
2. WHEN a request is made to `/evidence/{suite-type}/{runId}/{filename}.png` where the file exists on disk, THE Evidence_Server SHALL return the PNG file with the `Content-Type: image/png` header.
3. WHEN a request is made to `/evidence/{suite-type}/{runId}/screenshots.json` where the file exists on disk, THE Evidence_Server SHALL return the JSON metadata file with the `Content-Type: application/json` header.
4. IF a request is made to a path under `/evidence/` that does not correspond to an existing file, THEN THE Evidence_Server SHALL respond with HTTP status 404.

### Requirement 6: Screenshots API Endpoint

**User Story:** As the frontend, I want an API endpoint to retrieve screenshot metadata for a specific run, so that I can populate the report view and live preview panel.

#### Acceptance Criteria

1. WHEN a GET request is made to `/api/v1/screenshots/{runId}` with a valid runId, THE Evidence_Server SHALL return an HTTP 200 response containing a JSON object with a `runId` string field and a `screenshots` array where each element includes at minimum: `caseId` (string), `phase` (string, one of "before", "after", "failure", or "error"), `filePath` (string, relative path to the PNG file), and `evidenceValid` (boolean).
2. IF the screenshots.json file does not exist for the requested runId, THEN THE Evidence_Server SHALL return HTTP 404 with a JSON body containing an `error` field with a message indicating that no screenshot metadata was found for the given runId.
3. IF the runId path parameter is not a numeric string between 1 and 20 characters, THEN THE Evidence_Server SHALL return HTTP 400 with a JSON body containing an `error` field with a message indicating an invalid runId format.
4. WHEN a GET request is made to `/api/v1/screenshots/{runId}` and the screenshots.json file exists but contains malformed JSON, THEN THE Evidence_Server SHALL return HTTP 500 with a JSON body containing an `error` field with a message indicating a metadata read failure.

### Requirement 7: Live Preview Panel — Real-Time Browser View

**User Story:** As a QA engineer, I want to see a live preview of Playwright navigating and testing my website in real-time from the dashboard, so that I can watch the test execution as it happens.

#### Acceptance Criteria

1. WHEN a test run is in progress, THE Live_Preview_Panel SHALL display the latest browser frame captured by the Preview_Stream, updating the displayed image within 2 seconds of capture.
2. THE Live_Preview_Panel SHALL appear as a section in the frontend dashboard directly below or alongside the Live Agent Console, visible without requiring page navigation.
3. THE Preview_Stream SHALL deliver browser frames to the frontend by capturing periodic screenshots (at least once per second) from the Playwright page and serving them via a polling endpoint or WebSocket.
4. WHILE a test case is executing, THE Live_Preview_Panel SHALL display the current test case ID and title above the browser view, updating both values when the next test case begins execution.
5. WHEN no test run is active, THE Live_Preview_Panel SHALL display a placeholder message indicating that no live preview is available and SHALL hide the browser frame image element.
6. THE Live_Preview_Panel SHALL include a header showing the target website URL being tested, truncated with an ellipsis if it exceeds 80 characters.
7. IF the Live_Preview_Panel fails to fetch a new frame for more than 5 seconds during an active run, THEN THE Live_Preview_Panel SHALL display a visual indicator that the preview stream is stalled and SHALL retry fetching on the next polling interval.
8. THE Live_Preview_Panel SHALL render the browser frame as an image scaled to fit a maximum width of 100% of the panel container while preserving the original aspect ratio.

### Requirement 8: Live Preview Streaming Endpoint

**User Story:** As the frontend, I want an endpoint that provides the latest browser frame, so that I can continuously update the live preview image.

#### Acceptance Criteria

1. THE Evidence_Server SHALL expose a GET endpoint at `/api/v1/preview/{runId}/frame` that returns the latest PNG screenshot of the Playwright browser page with Content-Type `image/png` and Cache-Control `no-store` headers.
2. THE endpoint SHALL return the most recent frame captured by the Screenshot_Capturer during the active test run, where "most recent" means the last frame written to the evidence directory for the given runId.
3. IF the provided `runId` does not correspond to any known run, THEN THE endpoint SHALL return HTTP 404.
4. IF the test run identified by `runId` is not active or no frames have been captured yet for that run, THEN THE endpoint SHALL return HTTP 204 (No Content) with no response body.
5. WHILE a test case is executing, THE endpoint response SHALL include headers `X-Case-Id` containing the current test case identifier and `X-Case-Title` containing the current test case title.
6. IF no test case is currently executing during an active run (between test case transitions), THEN THE endpoint SHALL omit the `X-Case-Id` and `X-Case-Title` headers and still return the last captured frame.

### Requirement 9: Browser Context Lifecycle for Screenshots and Live Preview

**User Story:** As a system operator, I want the screenshot browser to be efficiently managed, so that it does not consume excessive resources or slow down test execution.

#### Acceptance Criteria

1. THE Screenshot_Capturer SHALL reuse a single browser instance and page across all test cases in a run, creating it once at the start of the codegen suite run and closing it only when the run ends or an unrecoverable error occurs.
2. WHEN the codegen suite run finishes (all test cases complete or the run is aborted), THE Screenshot_Capturer SHALL close the browser instance and release all associated resources within 5 seconds.
3. IF the browser process crashes or becomes unresponsive during a run, THEN THE Screenshot_Capturer SHALL attempt to relaunch the browser exactly once within 10 seconds and log an error if the relaunch fails.
4. IF the browser relaunch fails, THEN THE Screenshot_Capturer SHALL continue executing remaining test cases without screenshot capture and mark each subsequent test case's screenshot evidence as unavailable.
5. WHEN a test case is about to execute, THE Screenshot_Capturer SHALL capture the before-screenshot within 1 second prior to the API test script invocation, and capture the after-screenshot within 1 second after the script completes.
6. IF a single screenshot capture fails but the browser instance remains responsive, THEN THE Screenshot_Capturer SHALL log a warning, mark that screenshot as unavailable in the test results, and continue execution of the remaining test cases.
7. WHILE a test case API script is executing, THE Screenshot_Capturer SHALL capture live preview frames at a minimum rate of 1 frame per second and store each frame as a PNG file in the run's evidence directory, named with the test case ID and a sequential frame index.
8. IF a test case script execution exceeds 30 seconds, THEN THE Screenshot_Capturer SHALL stop capturing live preview frames for that test case and proceed to the after-screenshot capture.
