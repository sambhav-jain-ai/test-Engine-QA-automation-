# Requirements Document

## Introduction

This feature merges the current three-button system (Run Autonomous Codegen Suite, Run Suite from XLSX, Quick Crawl) into a single "Start Test" button that runs a unified 3-phase pipeline: UI Crawl & Discovery → API Testing → AI-Assisted Retry. The pipeline produces a single consolidated HTML report covering all phases, with automatic screenshot capture throughout.

## Glossary

- **Pipeline_Orchestrator**: The server-side module that coordinates the sequential execution of all three pipeline phases within a single run
- **UI_Crawler**: The Playwright-based component that navigates the target application's frontend, clicking all discoverable interactive elements and documenting frontend routes
- **API_Test_Runner**: The component that reads the XLSX Endpoints column and executes API tests against the backend_url
- **Deep_Crawler**: The network interception layer that captures all backend URLs and network requests observed during API testing
- **AI_Retry_Agent**: The AI-powered component that analyzes failed tests, uses Deep Crawler data to correct endpoint paths and test data, regenerates Playwright scripts, and reruns failed tests
- **Unified_Report_Generator**: The component that produces a single HTML report combining results from all three pipeline phases
- **Start_Test_Button**: The single frontend button that replaces the existing three run buttons and triggers the unified pipeline
- **Target_Application**: The web application under test, accessed via the user-provided target_url
- **XLSX_File**: The uploaded spreadsheet containing test case definitions with an Endpoints column specifying API paths
- **Run_Config**: The per-run configuration object built by buildConfig() in server.js from user-submitted form data

## Requirements

### Requirement 1: Single Start Test Button

**User Story:** As a tester, I want a single "Start Test" button that triggers the entire pipeline, so that I do not need to decide which of three separate buttons to press.

#### Acceptance Criteria

1. THE Start_Test_Button SHALL replace the existing three run buttons ("Run Autonomous Codegen Suite", "Run Suite from XLSX", "Quick Crawl") in the frontend UI
2. WHEN the Start_Test_Button is clicked, THE Pipeline_Orchestrator SHALL execute Phase 1, Phase 2, and Phase 3 in sequential order within a single run
3. WHEN the Start_Test_Button is clicked without a target_url value, THE Frontend SHALL display a validation error and prevent the run from starting
4. WHEN the Start_Test_Button is clicked without a previously uploaded XLSX file, THE Frontend SHALL display an error message and prevent the run from starting

### Requirement 2: Unified Pipeline Server Endpoint

**User Story:** As the frontend client, I want a single API endpoint to trigger the unified pipeline, so that one HTTP request starts all three phases.

#### Acceptance Criteria

1. THE Server SHALL expose a POST endpoint at `/api/v1/run-unified` that accepts `target_url`, optional `backend_url`, and `auth` credentials in the request body
2. WHEN a POST request is received at `/api/v1/run-unified`, THE Pipeline_Orchestrator SHALL generate a unique runId and return it immediately with status "started" and a poll_url
3. WHEN a POST request is received at `/api/v1/run-unified` without a `target_url` field, THE Server SHALL respond with HTTP 400 and an error message
4. THE Pipeline_Orchestrator SHALL use the existing `buildConfig()` function to create a per-run configuration in `configs/tmp/`

### Requirement 3: Phase 1 — UI Crawl and Discovery

**User Story:** As a tester, I want the pipeline to automatically crawl the target application's UI after login, so that all frontend routes and interactive elements are documented without manual test case creation.

#### Acceptance Criteria

1. WHEN Phase 1 begins, THE Pipeline_Orchestrator SHALL authenticate against the Target_Application using the existing `authenticateViaUi` or `bootstrapApiAuth` methods (with OTP support)
2. WHEN authentication succeeds, THE UI_Crawler SHALL wait 5 seconds on the post-login dashboard page before starting element discovery
3. WHILE the UI_Crawler is active, THE UI_Crawler SHALL identify and interact with all clickable elements including buttons, links, and navigation items on each discovered page
4. THE UI_Crawler SHALL record all frontend URLs and routes discovered during the crawl
5. THE UI_Crawler SHALL generate UI test results documenting which elements are clickable, which interactions succeed, and which produce errors
6. IF the UI_Crawler encounters an unresponsive page or navigation timeout on a specific element, THEN THE UI_Crawler SHALL log the error and continue crawling remaining elements
7. IF the UI_Crawler discovers zero clickable elements and zero routes after the initial dashboard wait, THEN THE Pipeline_Orchestrator SHALL abort the run and report an error indicating the target website is unreachable or incomplete
8. THE UI_Crawler SHALL capture screenshots at key interaction points during the crawl

### Requirement 4: Phase 2 — API Testing

**User Story:** As a tester, I want the pipeline to execute all API tests defined in the XLSX file, so that every endpoint is verified against the running backend.

#### Acceptance Criteria

1. WHEN Phase 2 begins, THE API_Test_Runner SHALL read the Endpoints column from the uploaded XLSX_File
2. WHEN a backend_url is provided in the Run_Config, THE API_Test_Runner SHALL execute API tests against that backend_url
3. WHEN no backend_url is provided, THE API_Test_Runner SHALL execute API tests against the target_url origin
4. WHILE the API_Test_Runner executes tests, THE Deep_Crawler SHALL capture all backend URLs and network requests observed during testing
5. THE API_Test_Runner SHALL record a pass or fail result for each endpoint test
6. THE API_Test_Runner SHALL use the authenticated bearer token obtained during Phase 1 for all API requests

### Requirement 5: Phase 3 — AI-Assisted Retry

**User Story:** As a tester, I want the pipeline to intelligently retry failed tests with corrected parameters, so that transient failures caused by wrong IDs, missing data, or incorrect endpoints are automatically resolved.

#### Acceptance Criteria

1. WHEN Phase 3 begins, THE AI_Retry_Agent SHALL read the XLSX_File to identify which tests failed in Phase 2
2. THE AI_Retry_Agent SHALL analyze the failure reasons for each failed test (wrong resource IDs, missing data, incorrect endpoint paths)
3. THE AI_Retry_Agent SHALL use Deep_Crawler captured URLs to identify correct endpoint paths for failed tests
4. THE AI_Retry_Agent SHALL regenerate Playwright scripts with corrected data for each failed test
5. THE AI_Retry_Agent SHALL execute only the previously failed tests with the corrected scripts
6. IF no tests failed in Phase 2, THEN THE Pipeline_Orchestrator SHALL proceed directly to report generation

### Requirement 6: Screenshot Capture

**User Story:** As a tester, I want screenshots captured automatically throughout all pipeline phases, so that I have visual evidence of the application state during testing.

#### Acceptance Criteria

1. WHILE Phase 1 is active, THE UI_Crawler SHALL capture a screenshot after each significant interaction (page navigation, button click, error encountered)
2. WHILE Phase 2 is active, THE API_Test_Runner SHALL capture screenshots using the existing screenshotCapturer pattern (before and after each test case)
3. WHILE Phase 3 is active, THE AI_Retry_Agent SHALL capture screenshots before and after each retried test
4. THE Pipeline_Orchestrator SHALL store all screenshots in the `evidence/` directory organized by runId

### Requirement 7: Unified HTML Report

**User Story:** As a tester, I want a single HTML report covering all pipeline phases, so that I can review the complete test run results in one document.

#### Acceptance Criteria

1. WHEN all phases complete, THE Unified_Report_Generator SHALL produce a single HTML file at `reports/unified-report-{runId}.html`
2. THE Unified_Report_Generator SHALL include a Phase 1 section showing: discovered routes, clickable elements found, interaction results, and errors encountered
3. THE Unified_Report_Generator SHALL include a test results section listing every test with a status of either "pass" or "fail" (no skip or inconclusive statuses)
4. WHEN a test passes during Phase 2, THE Unified_Report_Generator SHALL display that test with a "Pass" indicator and a "Phase 2" label highlighting that it was resolved by the API testing phase
5. WHEN a test fails in Phase 2 but passes after Phase 3 retry, THE Unified_Report_Generator SHALL display that test with a "Pass" indicator and a "Phase 3" label highlighting that it was resolved by the AI-assisted retry phase
6. WHEN a test fails in both Phase 2 and Phase 3, THE Unified_Report_Generator SHALL display that test with a "Fail" indicator and include the failure details from both attempts
7. THE Unified_Report_Generator SHALL include a summary section with aggregate statistics: total tests across all phases, pass count, fail count, and overall pass rate
8. WHEN a test has a "Fail" status, THE Unified_Report_Generator SHALL include a brief AI-generated explanation of why that specific test failed (e.g., endpoint not found, authentication expired, invalid request body)
9. THE Unified_Report_Generator SHALL include an AI-generated summary section at the bottom of the report listing all failed tests with a concise explanation of each failure reason
10. THE Unified_Report_Generator SHALL embed or link to captured screenshots within the relevant report sections

### Requirement 8: Live Progress Feedback

**User Story:** As a tester, I want real-time progress updates in the frontend during the unified pipeline run, so that I know which phase is active and what the pipeline is doing.

#### Acceptance Criteria

1. WHILE the pipeline is running, THE Frontend SHALL display a 3-phase progress indicator showing which phase is currently active
2. WHILE the pipeline is running, THE Frontend SHALL poll the existing `/api/v1/status/{runId}` endpoint and display live log lines in the console panel
3. WHEN a phase transition occurs, THE Pipeline_Orchestrator SHALL emit a log line containing the phase number and name so the Frontend can update the progress indicator
4. WHEN the pipeline completes, THE Frontend SHALL display the report link and update the progress indicator to show all phases as done

### Requirement 9: OTP Support in Unified Pipeline

**User Story:** As a tester, I want OTP authentication to work seamlessly within the unified pipeline, so that applications requiring two-factor auth can be tested without interruption.

#### Acceptance Criteria

1. WHEN the Target_Application requires OTP during Phase 1 authentication, THE Pipeline_Orchestrator SHALL trigger the existing OTP modal in the frontend for user input
2. WHEN the user submits an OTP code via the frontend modal, THE Pipeline_Orchestrator SHALL forward it to the authentication module using the existing file-based OTP signal mechanism
3. THE Pipeline_Orchestrator SHALL reuse the authenticated session (bearer token and storage state) from Phase 1 across Phase 2 and Phase 3 without re-authenticating

### Requirement 10: Backward-Compatible Configuration

**User Story:** As a developer, I want the unified pipeline to use the existing config system, so that no changes to config files or the buildConfig function are needed.

#### Acceptance Criteria

1. THE Pipeline_Orchestrator SHALL use the existing `buildConfig()` function to create per-run configurations
2. THE Pipeline_Orchestrator SHALL accept the same request body schema as the existing `/api/v1/run-codegen` endpoint (target_url, backend_url, auth)
3. THE Server SHALL continue to serve the existing individual run endpoints (`/api/v1/run-codegen`, `/api/v1/run-xlsx-suite`, `/api/v1/run-quick`) for backward compatibility until they are explicitly deprecated
