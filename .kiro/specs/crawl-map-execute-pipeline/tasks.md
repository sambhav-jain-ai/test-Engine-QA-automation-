# Implementation Plan: Crawl-Map-Execute Pipeline

## Overview

Replace `classifiedPipeline` orchestration for UI-type tests with a three-phase pipeline: Deep Crawl → AI Mapping → Guided Execution. Three new modules are created in `src/pipeline/` (`crawlMapExecute.js`, `deepSiteCrawler.js`, `aiTestMapper.js`), reusing existing `uiTestExecutor`, `aiTestAssistant`, `aiLayer`, `suiteLoader`, and `testCaseClassifier`. Integration is done by updating `server.js` to call `runCrawlMapExecute` instead of `runClassifiedPipeline`.

## Tasks

- [x] 1. Create Deep Site Crawler module
  - [x] 1.1 Implement `src/pipeline/deepSiteCrawler.js` with BFS crawl algorithm
    - Export `crawlSite({ config, runtime, onLog, _deps })` function
    - Implement BFS queue with `visited` set tracking
    - Launch Playwright chromium with `storageState` from `runtime.storageStatePath`
    - Navigate to `config.baseUrl` and iterate through discovered links
    - Extract interactive elements per page using `page.evaluate()` (selectors: `a, button, input, select, textarea, [role="button"], [role="link"], [role="tab"]`)
    - Record each element with `tagName`, `textContent`, `accessibleName`, `role`, and `attributes` (`id`, `name`, `type`, `href`, `placeholder`)
    - Record `navPath` (sequence of link/click actions to reach each page)
    - Implement `isAllowedDomain(url, allowedDomains)` — filter URLs by configured `allowedDomains`
    - Implement `isDestructive(element)` — exclude elements matching `/logout/i, /sign.?out/i, /delete/i, /remove/i, /destroy/i, /deactivate/i, /unsubscribe/i`
    - Enforce `config.crawl.maxDepth` (default 10) and `config.crawl.maxPages` (default 200)
    - Handle navigation errors: log and continue to next page
    - Detect session expiry (401 or redirect to login): log warning and stop crawling
    - Produce `SiteMap` object with `pages` array and `metadata` (`pageCount`, `elementCount`, `duration`, `baseUrl`)
    - Accept `_deps` parameter for dependency injection (override `chromium`, page navigation)
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 3.1, 3.2, 3.3, 3.4, 6.2, 6.4_

  - [x] 1.2 Write property tests for domain filtering (Property 3)
    - **Property 3: Crawl domain filtering**
    - For any URL with a hostname NOT in `allowedDomains`, `isAllowedDomain` SHALL return false
    - **Validates: Requirements 2.5**

  - [x] 1.3 Write property tests for destructive action exclusion (Property 4)
    - **Property 4: Destructive action exclusion**
    - For any element whose text/href matches destructive patterns, `isDestructive` SHALL return true
    - **Validates: Requirements 2.6**

  - [x] 1.4 Write property tests for crawl limit enforcement (Property 6)
    - **Property 6: Crawl limit enforcement**
    - For any crawl execution, pages.length SHALL NOT exceed `maxPages` and no page depth > `maxDepth`
    - **Validates: Requirements 2.8, 2.9**

  - [x] 1.5 Write property tests for Site_Map structural integrity (Property 7)
    - **Property 7: Site_Map structural integrity**
    - For any produced Site_Map, every page entry has `url`, `title`, `elements`, `navPath`; every element has required fields; metadata has all required keys
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.4**

- [x] 2. Create AI Test Mapper module
  - [x] 2.1 Implement `src/pipeline/aiTestMapper.js` with batch mapping logic
    - Export `mapTestCases({ siteMap, testCases, aiLayer, config, onLog })` function
    - Build a single prompt containing complete Site_Map summary (page URL, title, top-20 elements per page) and all test cases (id, title, steps, expectedResult)
    - Send prompt to `aiLayer` via `provider.complete()` with JSON response format
    - Parse JSON response into `MappingResult` structure: `{ success, mappings: [{ testId, pageUrl, navInstructions, confidence }] }`
    - Implement retry logic: if AI response is unparseable JSON, retry once with simplified prompt (fewer elements, only test IDs and titles)
    - Return `{ success: false, error }` on AI error/timeout after retry
    - Accept `_deps` parameter for dependency injection
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8_

  - [x] 2.2 Write property tests for AI Mapper prompt completeness (Property 8)
    - **Property 8: AI Mapper prompt completeness**
    - For any site map and test case set, the constructed prompt SHALL contain every page's URL and title, and every test case's id, title, steps, and expectedResult
    - **Validates: Requirements 4.1, 4.7, 4.8**

  - [x] 2.3 Write property tests for Mapping_Result structural integrity (Property 9)
    - **Property 9: Mapping_Result structural integrity**
    - For any successfully parsed AI mapping response, every entry has `testId` (string), `pageUrl` (string), `navInstructions` (string), `confidence` (number 0.0–1.0)
    - **Validates: Requirements 4.3, 4.4**

- [x] 3. Checkpoint — Verify Phase 1 and Phase 2 modules
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Create Pipeline Orchestrator module
  - [x] 4.1 Implement `src/pipeline/crawlMapExecute.js` orchestrator
    - Export `runCrawlMapExecute({ suiteDir, config, runId, runtime, onLog, _deps })` function
    - Load test cases via `suiteLoader.loadSuiteCases(suiteDir)`
    - Classify via `testCaseClassifier.classifyAll(testCases)` and filter to `label === 'ui'` only
    - Return empty result `{ summary: { total: 0, passed: 0, failed: 0, skipped: 0 }, results: [], reportPaths: [] }` if no UI tests
    - Create AI layer via `createAiLayer(config)`
    - Call Phase 1: `crawlSite({ config, runtime, onLog })` — abort with error if Site_Map empty
    - Call Phase 2: `mapTestCases({ siteMap, testCases: uiTests, aiLayer, config, onLog })` — abort with error if zero mappings
    - Call Phase 3: `executeGuidedTests(...)` inline — iterate mapped tests, navigate to mapped URL, delegate to `executeUiTest`
    - Implement low-confidence skip: if mapping confidence < 0.3, mark test as skipped with reason
    - Implement pacing delay between tests (configurable via `config.crawl.pacingDelay`, default 1000ms)
    - Log phase transitions via `onLog` callback (start Phase 1, Phase 1→2 transition, Phase 2→3 transition, completion)
    - Handle errors: Playwright launch failure → error result; Phase 1 crash → abort; AI mapper failure → all tests skipped; single test error → record and continue
    - Return unified result `{ summary, results, reportPaths }` matching `runClassifiedPipeline` output format
    - Accept `_deps` parameter for full dependency injection
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 6.1, 6.3, 7.1, 7.2, 7.3, 7.4, 7.5, 8.1, 8.2, 8.3_

  - [x] 4.2 Write property tests for pipeline phase ordering (Property 1)
    - **Property 1: Pipeline phase ordering and data flow**
    - For any invocation, Phase 1 completes before Phase 2, Phase 2 before Phase 3; Site_Map passed as-is to Phase 2, Mapping_Result passed as-is to Phase 3
    - **Validates: Requirements 1.1, 1.2, 1.3**

  - [x] 4.3 Write property tests for pipeline result structure (Property 2)
    - **Property 2: Pipeline result structure invariant**
    - For any pipeline execution (success, failure, early abort), result always has `summary` with numeric fields, `results` array, `reportPaths` array
    - **Validates: Requirements 1.8, 5.8**

  - [x] 4.4 Write property tests for low-confidence mapping skip (Property 10)
    - **Property 10: Low-confidence mapping produces skip**
    - For any test case with mapping confidence < 0.3 or no mapping, status SHALL be 'skipped' with appropriate skipReason
    - **Validates: Requirements 5.5**

  - [x] 4.5 Write property tests for execution resilience (Property 11)
    - **Property 11: Execution resilience — continue after failure**
    - For any test case that throws, executor records failure and continues executing remaining test cases
    - **Validates: Requirements 7.4**

  - [x] 4.6 Write property tests for phase transition logging (Property 12)
    - **Property 12: Phase transition logging**
    - For any execution, `onLog` is called with messages for Phase 1 start, Phase 1→2 transition, Phase 2→3 transition, and completion
    - **Validates: Requirements 7.5**

  - [x] 4.7 Write property tests for UI-only test filtering (Property 13)
    - **Property 13: UI-only test filtering**
    - Only tests classified as 'ui' are passed to crawl/map/execute phases; 'backend' and 'mixed' labels are excluded
    - **Validates: Requirements 8.2**

  - [x] 4.8 Write property tests for crawl error resilience (Property 5)
    - **Property 5: Crawl error resilience**
    - For any page that throws a navigation error, crawler logs error and continues processing remaining pages
    - **Validates: Requirements 2.7**

- [x] 5. Checkpoint — Verify orchestrator and all properties
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Integrate pipeline into server.js
  - [x] 6.1 Update `server.js` to call `runCrawlMapExecute` instead of `runClassifiedPipeline`
    - Replace `require('./src/pipeline/classifiedPipeline')` with `require('./src/pipeline/crawlMapExecute')`
    - Replace `runClassifiedPipeline({...})` call with `runCrawlMapExecute({...})` using the same arguments (`suiteDir`, `config`, `runId`, `runtime`, `onLog`)
    - Verify output destructuring `{ summary, results, reportPaths }` remains compatible
    - _Requirements: 1.6, 1.7_

  - [x] 6.2 Write unit tests for server.js integration
    - Verify `runCrawlMapExecute` is called with correct arguments
    - Verify result format compatibility with downstream report handling
    - _Requirements: 1.6, 1.7, 1.8_

- [x] 7. Final checkpoint — Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document
- Unit tests validate specific examples and edge cases
- All new modules use `_deps` parameter for dependency injection, enabling testability without Playwright or AI provider
- Test runner: vitest (CommonJS mode)
- The pipeline reuses existing `uiTestExecutor.executeUiTest()` without modification

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4", "1.5", "2.2", "2.3"] },
    { "id": 2, "tasks": ["4.1"] },
    { "id": 3, "tasks": ["4.2", "4.3", "4.4", "4.5", "4.6", "4.7", "4.8"] },
    { "id": 4, "tasks": ["6.1"] },
    { "id": 5, "tasks": ["6.2"] }
  ]
}
```
