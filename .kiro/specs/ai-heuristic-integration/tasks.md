# Implementation Plan: AI Heuristic Integration

## Overview

This plan implements the confidence-gated AI fallback pattern across the TestEngine codegen pipeline using LangGraph orchestration. The approach is incremental: first build the foundational infrastructure (ConfidenceGate, PromptCache, CircuitBreaker), then the AI Layer methods, then the LangGraph orchestration graphs, then integrate into existing pipeline modules, and finally wire everything together in the suite runner.

## Tasks

- [x] 1. Set up foundational AI infrastructure
  - [x] 1.1 Create the PromptCache module (`src/ai/promptCache.js`)
    - Implement `createPromptCache(config)` returning `{ get, set, persist, load, hits, misses }`
    - Use SHA-256 hash of prompt string as cache key
    - Support in-memory storage with optional disk persistence via `persist(filePath)` and `load(filePath)`
    - Respect `ai.cache` and `ai.cachePath` config options
    - _Requirements: 10.1, 10.2, 10.5_

  - [x] 1.2 Create the CircuitBreaker module (`src/ai/circuitBreaker.js`)
    - Implement `createCircuitBreaker({ failureThreshold, windowMs })` returning `{ recordSuccess, recordFailure, isOpen, state }`
    - Track failures within a sliding time window (default 60s)
    - Transition to `open` state after 3 consecutive failures within the window
    - Once open, remain open for the rest of the run (no half-open recovery within a run)
    - _Requirements: 11.2, 11.3_

  - [x] 1.3 Create the ConfidenceGate module (`src/ai/confidenceGate.js`)
    - Implement `computeConfidence(algorithmicOutput, context, threshold)` returning `{ score, reason, shouldInvokeAi }`
    - Score range: 0.0–1.0 inclusive
    - Scoring factors: method default GET → 0.2, conflicting hints → 0.4, single match → 0.9; body empty → 0.1, generic `{ name: "test-..." }` → 0.3, endpoint-specific → 0.95; assertions only statusRange → 0.3, specific fields → 0.85; path params `"1"` → 0.1, resolved → 0.9
    - Penalize generic outputs (genericity as a scoring factor)
    - `shouldInvokeAi` = score < threshold (default 0.6)
    - _Requirements: 1.1, 1.2, 1.5, 12.5_

  - [x] 1.4 Write property tests for ConfidenceGate and CircuitBreaker
    - **Property 1: Confidence Score Bounds** — For any algorithmicOutput and context, `computeConfidence()` returns a score in [0.0, 1.0]
    - **Validates: Requirements 1.1**
    - **Property 9: Circuit Breaker Activation** — For any sequence with 3+ consecutive failures in 60s, breaker transitions to open and subsequent calls are skipped
    - **Validates: Requirements 11.2, 11.3**
    - **Property 10: Confidence Scoring Penalizes Genericity** — Generic body scores lower than specific body
    - **Validates: Requirements 12.5**

- [x] 2. Implement the enhanced AI Layer methods
  - [x] 2.1 Implement prompt envelope and system prefix in AI Layer (`src/ai/aiLayer.js`)
    - Add `SYSTEM_PREFIX` constant constraining LLM role to API test generation assistant
    - Add `buildPrompt(featureType, contextFields)` that assembles prompts with system prefix, enforces `maxPromptChars` limit, and truncates fields (steps first, then expected result) when exceeding limit
    - Ensure prompts never include raw credentials — only boolean flags like `accessToken=available`
    - Ensure no hardcoded domain-specific entity names in prompts
    - _Requirements: 13.1, 13.2, 13.3, 13.5, 13.6, 12.1, 12.2_

  - [x] 2.2 Implement `classifyTest()` method in AI Layer
    - Accept test case title, steps, expected result, endpoint path, module name
    - Return one of: `positive`, `negative`, `rbac`, `security`, `idempotency`
    - Only invoke when algorithmic regex produces ambiguous result (conflicting positive/negative indicators)
    - _Requirements: 8.1, 8.2_

  - [x] 2.3 Implement `inferMethod()` method in AI Layer
    - Accept endpoint path, test case title, steps, expected result, test data fields
    - Return valid HTTP method string (GET, POST, PATCH, PUT, DELETE) or null
    - Validate response is one of the allowed methods before returning
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5_

  - [x] 2.4 Implement `generateBody()` method in AI Layer
    - Accept endpoint path, title, method, response chain values, test classification
    - For negative tests, instruct LLM to generate deliberately invalid data
    - Include available Response_Chain tokens and resource IDs in context
    - Validate returned JSON is parseable and is an object
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.6_

  - [x] 2.5 Implement `inferAssertions()` method in AI Layer
    - Accept endpoint path, HTTP method, test case title, full expected result text
    - Return array of assertion objects checking specific response body fields
    - Filter out generic assertions (only checking `data.id` or `message`) before returning
    - _Requirements: 4.1, 4.2, 4.3, 4.5_

  - [x] 2.6 Implement `resolvePathParam()` method in AI Layer
    - Accept full endpoint path, parameter name, available fixture IDs, Response_Chain resource IDs
    - Return a matching resource ID string or null
    - Only invoked for params that cannot be resolved algorithmically
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_

  - [x] 2.7 Implement `extractFixtureId()` method in AI Layer
    - Accept raw JSON response (truncated to 2000 chars) and target entity type
    - Return extracted ID value from non-standard response structures
    - Only invoked after all hardcoded extraction patterns are exhausted
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5_

  - [x] 2.8 Implement `analyzeErrorForCorrection()` method in AI Layer
    - Accept HTTP status, error response body, original request body, endpoint path, HTTP method
    - Return corrected body with modifications limited to existing fields + fields mentioned in error message
    - No arbitrary field injection allowed
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5_

  - [x] 2.9 Implement `extractChainValues()` method in AI Layer
    - Accept response body (truncated to 2000 chars), endpoint path, current Response_Chain state
    - Return key-value pairs of extractable values keyed by semantic name
    - Only invoked when algorithmic token extraction does not capture all standard fields
    - _Requirements: 9.1, 9.2, 9.3, 9.5_

  - [x] 2.10 Implement response parsing and sanitization in AI Layer
    - Add `parseAiResponse(rawResponse, expectedFormat)` that strips non-functional content (explanations, markdown, disclaimers) and extracts structured output
    - Discard entire response if it contains instructions for actions outside test generation (file writes, network calls, data deletion)
    - Handle expected formats: `json`, `method`, `assertions`, `classification`, `id`
    - _Requirements: 13.4, 13.7_

  - [x] 2.11 Implement AI call wrapper with timeout, logging, and cache integration
    - Wrap every LLM call with `Promise.race([aiCall, timeout])` using configurable `ai.timeout` (default 30s)
    - Log elapsed time for every LLM call
    - Integrate PromptCache (check before calling, store after success)
    - Integrate CircuitBreaker (check before calling, record success/failure after)
    - Return `AiCallResult` shape: `{ success, data, elapsedMs, fromCache, error, provider }`
    - _Requirements: 10.4, 10.6, 11.5_

  - [x] 2.12 Implement run summary and stats tracking in AI Layer
    - Track: `totalAttempted`, `succeeded`, `failed`, `cacheHits`, `skippedHighConfidence`, `circuitBreakerTripped`
    - Track breakdown by feature area (`byFeature`)
    - Expose `getSummary()` method returning `AiRunSummary`
    - Log summary at end of each run
    - _Requirements: 11.4_

  - [x] 2.13 Write property tests for AI Layer prompt construction and response parsing
    - **Property 7: Prompt Security Constraints** — No hardcoded entity names, no raw credentials, respects maxPromptChars, has system prefix
    - **Validates: Requirements 12.1, 13.1, 13.3, 13.5, 13.6**
    - **Property 11: LLM Response Sanitization** — Extracts structured output from noisy responses; discards responses with out-of-scope instructions
    - **Validates: Requirements 13.4, 13.7**

- [x] 3. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Build LangGraph orchestration graphs
  - [x] 4.1 Create the AI Augmentation Graph (`src/ai/aiAugmentGraph.js`)
    - Define `AiAugmentState` using LangGraph `Annotation.Root` with input fields (testCase, endpoint, responseChain, config), algorithmic outputs, AI-augmented outputs, confidence scores, and aiCallsMade metadata
    - Implement graph nodes: `classifyNode`, `methodGateNode`, `inferMethodNode`, `bodyGateNode`, `generateBodyNode`, `assertionGateNode`, `inferAssertionsNode`, `paramGateNode`, `resolveParamsNode`
    - Each gate node calls `computeConfidence()` and returns route string (`"invoke_ai"` or `"skip"`)
    - Wire conditional edges so AI nodes are only reached when confidence is low
    - Export `createAiAugmentGraph(deps)` returning compiled StateGraph
    - _Requirements: 1.2, 1.3, 1.4, 1.6, 2.1, 2.2, 3.1, 4.1, 5.1_

  - [x] 4.2 Create the Post-Execution Graph (`src/ai/postExecutionGraph.js`)
    - Define state schema for post-execution (result, error info, response body, chain state)
    - Implement nodes: `checkErrorNode`, `algorithmicFixNode`, `aiFixNode`, `extractChainNode`, `aiExtractNode`
    - Route 4xx errors through algorithmic fix first, then AI fix if null returned
    - Route successful responses through token extraction, then AI extraction if standard tokens not all found
    - Export `createPostExecutionGraph(deps)` returning compiled StateGraph
    - _Requirements: 7.1, 7.3, 9.1, 9.4, 9.5_

  - [x] 4.3 Write property tests for LangGraph state flow and dispatch
    - **Property 2: Confidence-Gated Dispatch** — When score < threshold, AI is invoked and valid response is used
    - **Validates: Requirements 1.2, 1.3**
    - **Property 3: Universal Graceful Degradation** — When AI fails, algorithmic output is used unchanged
    - **Validates: Requirements 1.4, 3.6, 4.6, 5.4, 7.4, 8.6, 9.6**
    - **Property 4: Valid AI Output Acceptance** — Valid AI responses replace algorithmic output
    - **Validates: Requirements 2.4, 3.1, 4.3, 5.3, 7.3, 9.3**
    - **Property 5: Invalid AI Output Rejection** — Invalid AI responses are discarded
    - **Validates: Requirements 2.5, 4.5, 3.6**

- [x] 5. Integrate AI augmentation into existing pipeline modules
  - [x] 5.1 Integrate into `endpointParser.js` — method inference and path param resolution
    - Modify `inferMethod()` to detect conflicting hints or default GET fallthrough, then invoke AI augmentation graph's method inference when confidence is low
    - Modify `resolvePathParams()` to detect fallback to `"1"` and invoke AI path resolution
    - Preserve existing algorithmic logic as primary path
    - Respect `ai.features.methodInference` and `ai.features.pathResolution` flags
    - _Requirements: 2.1, 2.2, 2.4, 2.5, 5.1, 5.3, 5.4, 5.5_

  - [x] 5.2 Integrate into `scriptGenerator.js` — body generation, assertions, and classification
    - Modify `buildRequestBody()` to detect generic fallback output and invoke AI body generation
    - Modify `inferAssertions()` to detect generic statusRange-only assertions and invoke AI assertion inference
    - Add classification-driven behavior: RBAC → invalid bearer token, security → injection payloads, negative → invalid data
    - Preserve algorithmic priority for endpoint-specific bodies (login, OTP, refresh token)
    - When algorithmic detects negative test (4xx expected), use algorithmic assertions without AI override
    - Respect feature flags: `testDataGeneration`, `assertionInference`, `negativeTestAwareness`
    - _Requirements: 3.1, 3.5, 4.1, 4.4, 4.6, 8.3, 8.4, 8.5_

  - [x] 5.3 Integrate into `fixtureResolver.js` — AI fixture ID extraction
    - After all hardcoded extraction patterns are exhausted, invoke AI `extractFixtureId()` with raw response JSON (truncated to 2000 chars)
    - Fall back to static fixture from config if AI cannot identify an ID
    - Respect `ai.features.fixtureDiscovery` flag
    - _Requirements: 6.1, 6.3, 6.4, 6.5_

  - [x] 5.4 Integrate into `adaptiveRetry.js` — AI error recovery
    - When `analyzeAndCorrect()` returns `correctedBody: null`, invoke AI `analyzeErrorForCorrection()`
    - If AI returns valid corrected body, use it for retry
    - If AI fails, do not retry the request
    - Respect `ai.features.errorRecovery` and `ai.features.selfHealing` flags
    - _Requirements: 7.1, 7.3, 7.4_

  - [x] 5.5 Integrate into `codegenSuiteRunner.js` — orchestration wiring
    - Initialize AI infrastructure (aiLayer, promptCache, circuitBreaker, graphs) at run start based on config
    - Pass the AI augment graph into the per-test-case loop
    - Invoke post-execution graph after each test result for error recovery and chain extraction
    - Run independent AI calls in parallel via `Promise.all` where possible
    - Log AI run summary at end of run
    - When AI is disabled or provider not configured, bypass all AI paths silently
    - Persist prompt cache to disk at run end if `ai.cache` is true
    - _Requirements: 1.6, 10.3, 10.5, 11.1, 11.3, 11.4_

  - [x] 5.6 Write property tests for pipeline integration
    - **Property 6: Prompt Content Completeness** — Each AI invocation includes all required context fields for its feature type
    - **Validates: Requirements 2.3, 3.2, 3.4, 4.2, 5.2, 7.2, 8.2, 9.2**
    - **Property 8: Prompt Cache Idempotence** — Same prompt returns cached response without LLM call on second invocation
    - **Validates: Requirements 10.1, 10.2**
    - **Property 12: Error Recovery Field Constraint** — Corrected body only contains original fields + error-mentioned fields
    - **Validates: Requirements 7.5**

- [x] 6. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Configuration and graceful degradation
  - [x] 7.1 Extend suite config schema with AI configuration
    - Add full `ai` section to `configs/suite-config.json` with all fields from design (enabled, provider, model, timeout, confidenceThreshold, maxPromptChars, cache, cachePath, circuitBreaker, fallbackProvider, fallbackModel, orchestration, features)
    - Default `ai.enabled` to `false` so existing behavior is unchanged until user opts in
    - Ensure `configLoader.js` reads and validates the AI config section
    - _Requirements: 1.5, 1.6, 11.1_

  - [x] 7.2 Implement graceful degradation safeguards
    - When `ai.enabled` is false or provider is `"none"` or no API key configured, bypass all AI paths
    - When circuit breaker trips mid-run, disable AI for remainder and log warning
    - Enforce per-call timeout via `Promise.race`; return null on timeout (no blocking)
    - _Requirements: 11.1, 11.2, 11.3, 11.5_

  - [x] 7.3 Write unit tests for configuration loading and degradation paths
    - Test AI disabled → no AI calls made
    - Test missing API key → algorithmic path used exclusively
    - Test circuit breaker trip → remaining tests use algorithmic path
    - Test timeout enforcement → null returned within configured timeout
    - _Requirements: 11.1, 11.2, 11.3, 11.5_

- [x] 8. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document
- Unit tests validate specific examples and edge cases
- The project uses Node.js CommonJS (`require`/`module.exports`) — all new modules must follow this convention
- LangGraph is already a project dependency (`@langchain/langgraph`)
- All AI calls must degrade gracefully — the tool must work identically to today when AI is disabled
- No real LLM calls in automated tests — use mocked providers for determinism and speed

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3"] },
    { "id": 1, "tasks": ["1.4", "2.1"] },
    { "id": 2, "tasks": ["2.2", "2.3", "2.4", "2.5", "2.6", "2.7", "2.8", "2.9", "2.10"] },
    { "id": 3, "tasks": ["2.11", "2.12"] },
    { "id": 4, "tasks": ["2.13"] },
    { "id": 5, "tasks": ["4.1", "4.2"] },
    { "id": 6, "tasks": ["4.3", "7.1"] },
    { "id": 7, "tasks": ["5.1", "5.2", "5.3", "5.4"] },
    { "id": 8, "tasks": ["5.5", "7.2"] },
    { "id": 9, "tasks": ["5.6", "7.3"] }
  ]
}
```
