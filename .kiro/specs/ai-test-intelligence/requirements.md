# Requirements Document

## Introduction

This feature adds an AI-powered intelligence layer to the TestEngine codegen pipeline. Currently, the pipeline uses rule-based logic (regex keyword matching, hardcoded path-to-method mappings, placeholder request bodies) to generate and execute Playwright API test scripts. The AI layer wraps around the existing pipeline as a pluggable module — when enabled, it replaces the algorithmic heuristics with LLM-powered inference for test data generation, assertion creation, negative test crafting, dependency resolution, fixture discovery, and self-healing retries. When disabled, the framework falls back to the current algorithmic approach with zero behavioral change.

## Glossary

- **AI_Layer**: The pluggable AI module (`src/ai/`) that intercepts codegen pipeline calls and delegates to an LLM provider when AI is enabled in config
- **Provider_Adapter**: A normalized interface that wraps a specific LLM backend (OpenAI, Anthropic, Ollama, HuggingFace) and exposes a unified `complete(prompt, options)` method
- **Codegen_Pipeline**: The existing test generation system (`src/codegen/`) that parses endpoints, infers methods, generates scripts, and runs them
- **Response_Chain**: The in-memory object that accumulates tokens and data from previous test responses for use by subsequent tests
- **Test_Case**: A single normalized row from the XLSX/CSV file containing id, title, module, endpoints, preconditions, steps, testData, and expectedResult columns
- **Fixture_Resolver**: A component that queries the target API's list endpoints at runtime to discover real entity IDs instead of using hardcoded placeholder values
- **Self_Healer**: A component that analyzes failed test responses and automatically modifies the request for a retry attempt
- **AI_Cache**: An in-memory or file-based cache that stores AI inference results keyed by a hash of the input prompt to avoid redundant LLM calls

## Requirements

### Requirement 1: Multi-Provider LLM Adapter

**User Story:** As a QA engineer, I want to choose between multiple AI providers (OpenAI, Anthropic, Ollama, HuggingFace), so that I can use whichever LLM fits my infrastructure — including fully local models for air-gapped environments.

#### Acceptance Criteria

1. THE Provider_Adapter SHALL expose a unified `complete(prompt, options)` method that returns a structured response containing at minimum a `text` field (string with the generated content), a `provider` field (name of the provider used), and a `success` field (boolean indicating whether the LLM call succeeded), regardless of the underlying provider.
2. WHEN `ai.provider` in suite-config.json is set to "openai", THE AI_Layer SHALL use the OpenAI Chat Completions API with the API key from the `OPENAI_API_KEY` environment variable and the model specified in `ai.model` (defaulting to "gpt-4o-mini" if not set).
3. WHEN `ai.provider` is set to "anthropic", THE AI_Layer SHALL use the Anthropic Messages API with the API key from the `ANTHROPIC_API_KEY` environment variable and the model specified in `ai.model` (defaulting to "claude-3-haiku-20240307" if not set).
4. WHEN `ai.provider` is set to "ollama", THE AI_Layer SHALL connect to the local Ollama instance at the URL specified in `ai.baseUrl` (defaulting to `http://localhost:11434`) and the model specified in `ai.model` (defaulting to "llama3" if not set).
5. WHEN `ai.provider` is set to "huggingface", THE AI_Layer SHALL use the HuggingFace Inference API with the API key from the `HUGGINGFACE_API_KEY` environment variable and the model specified in `ai.model` (defaulting to "Qwen/Qwen2.5-7B-Instruct" if not set).
6. IF an API key is missing for the configured provider (openai, anthropic, or huggingface), THEN THE AI_Layer SHALL log a warning message indicating the missing key and provider name, and fall back to the algorithmic pipeline without interrupting the test run.
7. IF the LLM provider returns an error or does not respond within 30 seconds, THEN THE AI_Layer SHALL log the error details (provider name, error type) and return a response with `success: false`, falling back to the algorithmic result for that specific call.
8. THE AI_Layer SHALL read all API keys exclusively from environment variables and SHALL NOT read keys from config files or source code.
9. IF `ai.provider` is set to an unrecognized value (not one of "openai", "anthropic", "ollama", or "huggingface"), THEN THE AI_Layer SHALL log an error message indicating the invalid provider name and fall back to the algorithmic pipeline without interrupting the test run.

### Requirement 2: AI-Enabled Feature Toggle

**User Story:** As a QA engineer, I want AI features to be optional and configurable per-capability, so that I can selectively enable AI for specific parts of the pipeline without committing to full AI dependence.

#### Acceptance Criteria

1. WHEN `ai.enabled` is set to `false` in suite-config.json, THE Codegen_Pipeline SHALL execute using only algorithmic logic (endpoint parsing, script generation, assertion inference) and SHALL make zero outbound calls to any LLM provider during the entire run.
2. WHEN `ai.enabled` is set to `true`, THE AI_Layer SHALL intercept codegen pipeline calls for each capability whose corresponding `ai.features.*` flag is `true` and SHALL delegate those calls to the LLM provider specified in `ai.provider`.
3. IF `ai.enabled` is `true` and `ai.provider` is missing or references an unsupported provider, THEN THE AI_Layer SHALL log an error and fall back to the algorithmic pipeline without interrupting the test run.
4. THE AI_Layer SHALL support granular feature flags within the `ai` config section: `ai.features.testDataGeneration`, `ai.features.assertionInference`, `ai.features.negativeTestAwareness`, `ai.features.dependencyResolution`, `ai.features.fixtureDiscovery`, `ai.features.selfHealing`.
5. WHEN a specific `ai.features.*` flag is set to `false`, THE AI_Layer SHALL use the existing algorithmic approach for that specific capability only, and SHALL log which execution path (AI or algorithmic) was selected for each capability at the start of the run.
6. WHERE `ai.features` is not defined in config, THE AI_Layer SHALL default all feature flags to `true` when `ai.enabled` is `true`.
7. IF an unrecognized key is present in the `ai.features` section, THEN THE AI_Layer SHALL ignore the unrecognized key and SHALL log a warning message indicating the unsupported feature flag name.

### Requirement 3: Smart Test Data Generation

**User Story:** As a QA engineer, I want AI to generate realistic, context-aware request bodies by reading the test case title, steps, expected result, and endpoint path, so that my tests use proper field names, valid values, and correct data types instead of hardcoded placeholders.

#### Acceptance Criteria

1. IF AI is enabled in the suite configuration and the test case endpoint uses an HTTP method that accepts a body (POST, PUT, PATCH), THEN THE AI_Layer SHALL send the test case title, steps, expected result, endpoint path, and HTTP method to the LLM and return a syntactically valid JSON object as the request body within 15 seconds.
2. THE AI_Layer SHALL produce request bodies where field names are inferred from the endpoint path segments and test case context (title, steps, expected result), resulting in a parseable JSON object containing only string, number, boolean, array, or nested object value types.
3. WHEN the test case `testData` column contains key-value pairs (in `key=value` or `key=value and key2=value2` format) or a JSON object, THE AI_Layer SHALL perform a shallow merge where `testData` values override any AI-generated fields with the same key name, preserving all non-conflicting AI-generated fields.
4. IF the AI provider fails to return a parseable JSON object within 15 seconds, or returns an empty response, or returns a non-JSON response, THEN THE AI_Layer SHALL fall back to the existing `buildRequestBody()` algorithmic output and log a warning indicating the fallback reason.
5. WHEN AI is enabled and the test case is identified as a negative test (expectedResult or title contains keywords such as "invalid", "wrong", "fail", "error", "rejected", or "denied"), THE AI_Layer SHALL generate request bodies with deliberately invalid or malformed values appropriate to the failure scenario described in the test case title and expected result.

### Requirement 4: Intelligent Assertion Inference

**User Story:** As a QA engineer, I want AI to understand what a test expects from natural language descriptions and generate precise assertions, so that tests validate the correct status codes, response body fields, and error messages instead of relying on regex keyword matching.

#### Acceptance Criteria

1. WHEN AI is enabled, THE AI_Layer SHALL analyze the `expectedResult` text and generate a JSON array of structured assertion objects, where each object contains a `type` field (one of: "statusCode", "statusRange", "bodyField", "bodyContains", "errorMessage") and the corresponding check parameters.
2. THE AI_Layer SHALL infer specific HTTP status codes rather than broad ranges when the expected result text is unambiguous (e.g., "returns 201 Created" produces `{ type: "statusCode", code: 201 }`).
3. THE AI_Layer SHALL generate response body field assertions that check for specific field names and optionally values when described in the expected result (e.g., "user ID returned" produces `{ type: "bodyField", path: "data.id", exists: true }`).
4. WHEN the expected result describes an error message pattern (e.g., "validation error returned", "missing field error"), THE AI_Layer SHALL generate an assertion that validates the `message` or `error.message` field in the response body contains the relevant substring.
5. IF the AI provider fails to generate a valid JSON array of assertions within 15 seconds, THEN THE AI_Layer SHALL fall back to the existing `inferAssertions()` algorithmic output and log a warning.
6. THE AI_Layer SHALL generate assertions compatible with the existing assertion code format in scriptGenerator.js (statusRange, statusIn, statusNotIn, bodyFieldAny, hasBody types).

### Requirement 5: Negative Test Awareness

**User Story:** As a QA engineer, I want AI to detect when a test case is a negative/failure scenario and automatically craft invalid request data (missing fields, wrong types, bad credentials) to trigger the expected error, so that negative tests actually exercise failure paths.

#### Acceptance Criteria

1. WHEN AI is enabled, THE AI_Layer SHALL analyze the test case title, steps, and expected result to classify the test as either "positive" (expects success/2xx) or "negative" (expects failure/4xx/5xx) and return this classification as a boolean `isNegative` field.
2. WHEN a test is classified as negative and the expected failure is "missing fields" or "validation error", THE AI_Layer SHALL generate a request body that deliberately omits one or more required fields or sets them to empty/null values.
3. WHEN a test is classified as negative and the expected failure is "unauthorized" or "forbidden", THE AI_Layer SHALL generate a request with missing or invalid authentication headers/credentials.
4. WHEN a test is classified as negative and the expected failure is "invalid format" or "wrong type", THE AI_Layer SHALL generate a request body with values of incorrect types (e.g., string where number expected, malformed email, negative quantities).
5. WHEN a negative test expects a specific error code (e.g., "MISSING_CREDENTIALS", "VALIDATION_ERROR"), THE AI_Layer SHALL generate an assertion that checks for that exact error code in the response body.
6. IF the AI provider fails to classify the test or generate appropriate negative data within 15 seconds, THEN THE AI_Layer SHALL fall back to the existing keyword-based negative test detection in `buildRequestBody()`.

### Requirement 6: Test Dependency Resolution

**User Story:** As a QA engineer, I want AI to understand that certain tests depend on data produced by earlier tests (e.g., refresh-token depends on verify-OTP which depends on login) and automatically chain response values, so that dependent tests use real tokens and IDs without hardcoded placeholders.

#### Acceptance Criteria

1. WHEN AI is enabled and `ai.features.dependencyResolution` is true, THE AI_Layer SHALL analyze all test case titles, preconditions, endpoint paths, and testData columns in a single batch LLM call at the start of the run, producing a dependency map of `{ testId: [dependsOnTestId, ...] }` format.
2. THE AI_Layer SHALL identify which response fields from earlier tests satisfy the input requirements of later tests (e.g., login produces `data.tempToken` which feeds into verify-OTP's `tempToken` body field) and output a field mapping: `{ targetTestId: { bodyField: "sourceTestId.responsePath" } }`.
3. WHEN generating a request body for a dependent test, THE AI_Layer SHALL look up the field mapping and substitute values from the Response_Chain collected during earlier test executions.
4. THE AI_Layer SHALL extend the existing Response_Chain capture logic to store additional response fields beyond tokens (entity IDs, codes, references) as specified by the AI dependency map, capturing them from any 2xx response.
5. IF the AI dependency resolution LLM call fails or times out, THEN THE AI_Layer SHALL fall back to the existing `dependencyResolver.js` keyword-based topological sort approach.
6. THE AI_Layer SHALL validate the dependency map does not contain circular dependencies; IF a cycle is detected, THEN it SHALL log a warning and exclude the cyclic edges.

### Requirement 7: Dynamic Fixture Resolution

**User Story:** As a QA engineer, I want the framework to discover real entity IDs from the target API (by calling list endpoints) instead of using fixture ID "1" for everything, so that tests operate on actual data and avoid false 404 errors.

#### Acceptance Criteria

1. WHILE `ai.features.fixtureDiscovery` is set to true in the configuration, WHEN test execution begins, THE Fixture_Resolver SHALL send GET requests to the target API's list endpoints for each entity type defined in `config.suites.fixtures` to discover real entity IDs before any test case scripts are executed.
2. THE Fixture_Resolver SHALL include the authenticated bearer token from the auth session as an `Authorization: Bearer` header on every discovery request.
3. WHEN a list endpoint returns a 2xx response containing a JSON array or a JSON object with a `data` array property, THE Fixture_Resolver SHALL extract the `id` field (or `_id` field) from the first item in the array and store it in the fixture map keyed by the corresponding entity type name (e.g., `riderId`, `bookingId`, `vehicleId`).
4. WHEN a test case endpoint contains path parameters (e.g., `{vehicleId}`), THE Codegen_Pipeline SHALL resolve them using the Fixture_Resolver's discovered IDs in preference to the static `config.suites.fixtures` values.
5. IF a discovery request returns no results (empty array), returns a non-2xx HTTP status, or does not complete within 10 seconds, THEN THE Fixture_Resolver SHALL fall back to the corresponding static fixture value from `config.suites.fixtures` for that entity type.
6. THE Fixture_Resolver SHALL cache all discovered IDs in memory for the duration of a single test run and SHALL issue at most one discovery request per entity type per run.
7. THE Fixture_Resolver SHALL determine the list endpoint path for each entity type by applying the pluralized entity type name (e.g., entity type `riderId` maps to a list request at the path containing `riders`) combined with the configured `config.suites.api.baseUrl`, and SHALL query no more than 20 entity types per run.

### Requirement 8: Self-Healing Test Retry

**User Story:** As a QA engineer, I want the framework to analyze test failures (404 not found, 400 validation errors) and automatically fix the request for a retry, so that transient data issues or missing required fields do not cause permanent test failures.

#### Acceptance Criteria

1. WHEN a test fails with HTTP 404 and the response body is valid JSON containing a message field that includes the substring "not found" (case-insensitive), THE Self_Healer SHALL extract the path parameter name from the failed endpoint URL, query the corresponding list endpoint via Fixture_Resolver or an authenticated GET to the resource's collection path, select the first available entity ID from the response, and retry the request once with the corrected ID within 10 seconds of the original failure.
2. WHEN a test fails with HTTP 400 or 422 and the response body is valid JSON containing a field-level error array or object (identifying missing fields or invalid types by field name), THE Self_Healer SHALL use the AI_Layer (when enabled) or field-name heuristics (when AI is disabled) to generate a corrected request body that includes the missing fields with type-appropriate values, and retry the request once within 10 seconds of the original failure.
3. THE Self_Healer SHALL retry a failed test at most one time per endpoint per test case execution to avoid infinite retry loops.
4. IF a test fails with HTTP status 5xx, a network connection error, or a timeout, THEN THE Self_Healer SHALL NOT attempt a retry and SHALL report the original failure directly.
5. IF the failed response body is not valid JSON or does not contain parseable error details (no "not found" substring for 404, no field-level error structure for 400/422), THEN THE Self_Healer SHALL NOT attempt a retry and SHALL report the original failure directly.
6. WHEN a retry succeeds, THE Self_Healer SHALL mark the test result as "passed (healed)" and include both the original failure details (status code, response body, endpoint) and the successful retry details (corrected request, status code, response body) in the report.
7. WHEN a retry also fails, THE Self_Healer SHALL mark the test as failed with both the original and retry failure details (status codes, response bodies, endpoints) included in the report.
8. IF `ai.features.selfHealing` is set to `false`, THEN THE Codegen_Pipeline SHALL not attempt any retries and SHALL report the original failure directly.
9. IF the Self_Healer's resolution attempt (Fixture_Resolver query or corrected body generation) exceeds 10 seconds, THEN THE Self_Healer SHALL abort the healing attempt and report the original failure directly.

### Requirement 9: AI Response Caching

**User Story:** As a QA engineer, I want AI inference results to be cached so that repeated runs with the same test cases do not make redundant LLM calls, keeping costs low and execution fast.

#### Acceptance Criteria

1. THE AI_Cache SHALL store LLM responses keyed by a SHA-256 hash computed from the concatenation of the system prompt template, the test case ID, the endpoint path, and the test case expected result text.
2. WHEN the AI_Layer prepares a prompt whose SHA-256 hash matches an existing cache entry, THE AI_Layer SHALL return the cached result without making an LLM call.
3. WHEN the AI_Cache stores or updates an entry, THE AI_Cache SHALL write the complete cache state to the file `configs/tmp/ai-cache-{runId}.json` within 1 second so that results persist across process restarts within the same run.
4. WHEN the AI_Layer prepares a prompt whose hash does not match any existing cache entry, THE AI_Cache SHALL treat the prompt as uncached and allow the LLM call to proceed.
5. IF `ai.cache` is set to `false` in config, THEN THE AI_Layer SHALL bypass cache lookup and storage and make a fresh LLM call for every inference request.
6. IF `ai.cache` is not explicitly set in config, THEN THE AI_Layer SHALL default to cache enabled (`true`).
7. IF the cache file `configs/tmp/ai-cache-{runId}.json` is missing or contains invalid JSON, THEN THE AI_Cache SHALL start with an empty cache and log a warning without interrupting the test run.

### Requirement 10: Performance and Non-Blocking Execution

**User Story:** As a QA engineer, I want AI calls to not unacceptably slow down test execution, so that enabling AI does not turn a 2-minute suite into a 20-minute suite.

#### Acceptance Criteria

1. WHEN a test case requires multiple AI inference tasks (body generation, assertion inference, and negative detection), THE AI_Layer SHALL batch them into a single LLM call, unless any individual task's prompt exceeds 4000 tokens, in which case that task SHALL be issued as a separate call.
2. THE AI_Layer SHALL enforce a per-call timeout of 15 seconds for each LLM request.
3. IF an LLM request exceeds the 15-second timeout, THEN THE AI_Layer SHALL cancel the pending request, fall back to the rule-based heuristic result produced by scriptGenerator for that task, and log a warning indicating the timed-out task name and the test case ID.
4. WHEN fixture discovery is enabled, THE Fixture_Resolver SHALL execute all list endpoint queries in parallel before the test suite begins, with a maximum combined wait time of 30 seconds for all fixture queries to complete.
5. IF one or more fixture queries do not respond within 30 seconds, THEN THE Fixture_Resolver SHALL proceed with the fixtures that have already resolved and log a warning for each timed-out fixture query including the endpoint path.
6. THE AI_Layer SHALL record the cumulative time in milliseconds spent on AI inference for each test case and include it as a numeric `aiDurationMs` field in that test case's result object, separate from the `durationMs` field that measures API call execution time.
7. THE AI_Layer SHALL NOT add more than 20 seconds of total AI overhead per individual test case; IF AI inference for a single test case exceeds 20 seconds cumulative, THEN THE AI_Layer SHALL cancel any remaining AI tasks for that case and use rule-based heuristic results for the cancelled tasks.
