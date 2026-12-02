# Requirements Document

## Introduction

Restructure the UI test execution pipeline into a three-phase architecture: Deep Crawl → AI Mapping → Guided Execution. This replaces the existing `classifiedPipeline` orchestration for UI tests with a flow that first comprehensively discovers all pages and interactive elements via Playwright crawling, then uses a single batch AI call to map all test cases to discovered pages, and finally executes tests by navigating directly to mapped pages with AI assistance for field filling and result evaluation.

## Glossary

- **Pipeline**: The top-level orchestrator module (`crawlMapExecutePipeline.js`) that coordinates the three sequential phases
- **Deep_Crawler**: The unified crawler module that combines deep crawling and UI crawling capabilities to exhaustively discover pages, buttons, links, and interactive elements on the target application
- **Site_Map**: The in-memory data structure produced by the Deep_Crawler containing all discovered pages, their URLs, interactive elements, navigation paths, and relationships
- **AI_Mapper**: The module responsible for sending the entire Site_Map and all test cases to the AI layer in a single batch call to produce test-to-page mappings
- **Mapping_Result**: The output of the AI_Mapper containing assignments of each test case to one or more discovered pages with navigation instructions
- **Guided_Executor**: The execution engine that navigates directly to mapped pages and uses the existing `uiTestExecutor` and `aiTestAssistant` modules for field interaction and semantic evaluation
- **Test_Case**: A normalized row from the XLSX test suite loaded by `suiteLoader.js`
- **AI_Layer**: The existing `aiLayer.js` module that wraps LLM provider calls via `provider.complete()`

## Requirements

### Requirement 1: Pipeline Orchestration

**User Story:** As a QA engineer, I want the UI test execution to follow a structured three-phase pipeline (Deep Crawl → AI Mapping → Guided Execution), so that test execution is more reliable and deterministic.

#### Acceptance Criteria

1. WHEN the Pipeline is invoked, THE Pipeline SHALL execute Phase 1 (Deep Crawl), Phase 2 (AI Mapping), and Phase 3 (Guided Execution) in strict sequential order
2. WHEN Phase 1 completes successfully, THE Pipeline SHALL pass the Site_Map to Phase 2 as input
3. WHEN Phase 2 completes successfully, THE Pipeline SHALL pass the Mapping_Result to Phase 3 as input
4. IF Phase 1 produces an empty Site_Map, THEN THE Pipeline SHALL abort execution and return an error result indicating no pages were discovered
5. IF Phase 2 returns zero mapped test cases, THEN THE Pipeline SHALL abort execution and return an error result indicating mapping failure
6. THE Pipeline SHALL replace the existing `classifiedPipeline` orchestration for UI-type tests
7. THE Pipeline SHALL accept the same input contract as `runClassifiedPipeline` (suiteDir, config, runId, runtime, onLog)
8. WHEN the Pipeline completes, THE Pipeline SHALL return a unified result object containing summary, per-test results, and report paths

### Requirement 2: Deep Crawl Phase

**User Story:** As a QA engineer, I want Playwright to crawl all pages of the target application and record every interactive element, so that the AI has complete knowledge of the application structure for mapping.

#### Acceptance Criteria

1. WHEN Phase 1 starts, THE Deep_Crawler SHALL launch a Playwright browser using the authenticated session from `runtime.storageStatePath`
2. THE Deep_Crawler SHALL navigate to the configured base URL and discover all reachable pages by following links and navigation elements
3. THE Deep_Crawler SHALL click all discoverable buttons, links, menu items, and navigation elements on each page to discover additional pages and routes
4. WHEN the Deep_Crawler visits a page, THE Deep_Crawler SHALL record the page URL, page title, and all interactive elements (buttons, links, inputs, selects, textareas) with their attributes
5. THE Deep_Crawler SHALL avoid navigating to URLs outside the configured `allowedDomains`
6. THE Deep_Crawler SHALL avoid triggering destructive actions (logout links, delete buttons) during crawling by excluding elements matching common destructive patterns (logout, sign-out, delete, remove)
7. IF the Deep_Crawler encounters a navigation error or timeout on a specific page, THEN THE Deep_Crawler SHALL log the error and continue crawling remaining pages
8. THE Deep_Crawler SHALL enforce a maximum crawl depth limit configurable via `config.crawl.maxDepth` (default: 10 levels)
9. THE Deep_Crawler SHALL enforce a maximum page count configurable via `config.crawl.maxPages` (default: 200 pages)
10. WHEN Phase 1 completes, THE Deep_Crawler SHALL produce the Site_Map as an in-memory data structure without persisting to disk
11. THE Deep_Crawler SHALL perform a fresh crawl on every pipeline run without relying on cached data

### Requirement 3: Site Map Structure

**User Story:** As a developer, I want the site map to contain structured information about every discovered page and element, so that the AI can accurately map test cases to pages.

#### Acceptance Criteria

1. THE Site_Map SHALL contain an array of page entries, where each entry includes the page URL, page title, and a list of interactive elements
2. THE Site_Map SHALL record each interactive element with its tag name, text content, accessible name (aria-label or visible text), element role, and key attributes (id, name, type, href, placeholder)
3. THE Site_Map SHALL record the navigation path taken to reach each page (sequence of clicks or URL navigations from the base URL)
4. THE Site_Map SHALL include metadata containing total page count, total element count, crawl duration, and the base URL used

### Requirement 4: AI Mapping Phase

**User Story:** As a QA engineer, I want the AI to map all test cases to discovered pages in a single batch call, so that mapping is fast and context-aware across the entire application.

#### Acceptance Criteria

1. WHEN Phase 2 starts, THE AI_Mapper SHALL construct a single prompt containing the complete Site_Map and all loaded Test_Cases
2. THE AI_Mapper SHALL send the prompt to the AI_Layer via a single `provider.complete()` call with JSON response format
3. WHEN the AI_Layer returns the mapping response, THE AI_Mapper SHALL parse the JSON response into a structured Mapping_Result
4. THE Mapping_Result SHALL contain an entry for each Test_Case with the mapped page URL, navigation instructions, and a confidence score (0.0 to 1.0)
5. IF the AI_Layer returns an error or times out, THEN THE AI_Mapper SHALL return a failure result with the error details
6. IF the AI_Layer response contains unparseable JSON, THEN THE AI_Mapper SHALL retry once with a simplified prompt before reporting failure
7. THE AI_Mapper SHALL include test case ID, title, steps, and expected result in the prompt for each Test_Case
8. THE AI_Mapper SHALL include page URL, page title, and element summaries for each page in the prompt

### Requirement 5: Guided Execution Phase

**User Story:** As a QA engineer, I want Playwright to navigate directly to mapped pages and use AI assistance for field filling and evaluation, so that test execution is fast and reliable.

#### Acceptance Criteria

1. WHEN Phase 3 starts, THE Guided_Executor SHALL create a Playwright browser context using the authenticated session from `runtime.storageStatePath`
2. WHEN executing a Test_Case, THE Guided_Executor SHALL navigate directly to the page URL from the Mapping_Result instead of discovering the page at runtime
3. WHEN the Guided_Executor reaches the mapped page, THE Guided_Executor SHALL delegate step execution to the existing `uiTestExecutor.executeUiTest()` function
4. THE Guided_Executor SHALL pass the AI_Layer instance to the `uiTestExecutor` for field value inference and semantic evaluation
5. WHEN a Test_Case has no mapped page (confidence below 0.3), THE Guided_Executor SHALL mark the test as skipped with reason "No confident page mapping found"
6. IF navigation to a mapped page fails, THEN THE Guided_Executor SHALL mark the test as failed with the navigation error details
7. THE Guided_Executor SHALL execute test cases sequentially with a configurable pacing delay between tests (default: 1000ms)
8. WHEN all test cases complete, THE Guided_Executor SHALL return the aggregated results in the same format as `runClassifiedPipeline` results

### Requirement 6: Authentication Integration

**User Story:** As a QA engineer, I want the pipeline to reuse the existing authentication session, so that crawling and execution access protected pages without re-authenticating.

#### Acceptance Criteria

1. THE Pipeline SHALL receive the authenticated session via `runtime.storageStatePath` and `runtime.bearerToken` from the calling agent
2. WHEN the Deep_Crawler launches Playwright, THE Deep_Crawler SHALL load the storage state from `runtime.storageStatePath` to access authenticated pages
3. WHEN the Guided_Executor creates a browser context, THE Guided_Executor SHALL load the storage state from `runtime.storageStatePath`
4. IF session expiry is detected during crawling (401 response or redirect to login), THEN THE Deep_Crawler SHALL log a warning and stop crawling additional pages

### Requirement 7: Error Handling and Resilience

**User Story:** As a QA engineer, I want the pipeline to handle errors gracefully at each phase, so that partial results are still available when individual components fail.

#### Acceptance Criteria

1. IF the Playwright browser fails to launch, THEN THE Pipeline SHALL return an error result without throwing an unhandled exception
2. IF the Deep_Crawler encounters an unrecoverable error, THEN THE Pipeline SHALL include the error in the result and skip remaining phases
3. IF the AI_Mapper fails after retry, THEN THE Pipeline SHALL mark all test cases as skipped with reason "AI mapping unavailable"
4. IF the Guided_Executor encounters an error on a single test case, THEN THE Guided_Executor SHALL record the failure and continue executing remaining test cases
5. THE Pipeline SHALL log progress messages for each phase transition using the provided `onLog` callback

### Requirement 8: Test Case Loading

**User Story:** As a QA engineer, I want test cases loaded from the XLSX suite directory using the existing loader, so that the pipeline is compatible with the current upload workflow.

#### Acceptance Criteria

1. THE Pipeline SHALL load test cases using the existing `suiteLoader.loadSuiteCases(suiteDir)` function
2. WHEN test cases are loaded, THE Pipeline SHALL filter to only UI-classified test cases using the existing `testCaseClassifier`
3. IF no UI test cases are found after classification, THEN THE Pipeline SHALL return an empty result with zero total count
