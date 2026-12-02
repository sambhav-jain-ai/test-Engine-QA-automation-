# Requirements Document

## Introduction

This feature deeply integrates AI heuristics throughout the TestEngine tool, establishing a "confidence-gated AI fallback" pattern. The algorithmic logic (regex, pattern matching, hardcoded templates) runs first as it is fast and deterministic. When the algorithm produces low-confidence output (generic defaults, fallback values, or ambiguous results), the AI layer automatically steps in to produce smarter, context-aware output. The tool remains fully generic (works with any web application) and degrades gracefully when AI is unavailable.

## Glossary

- **TestEngine**: The self-hosted autonomous QA framework that executes API tests from XLSX test case files
- **AI_Layer**: The module (`src/ai/aiLayer.js`) that wraps LLM calls and provides intelligent augmentation to the codegen pipeline
- **Confidence_Gate**: A mechanism that evaluates whether algorithmic output is trustworthy or requires AI augmentation, based on specificity scoring
- **Algorithmic_Path**: The existing deterministic logic (regex rules, keyword matching, hardcoded templates) that processes test cases without AI
- **Endpoint_Parser**: The module (`src/codegen/endpointParser.js`) that infers HTTP methods and resolves path parameters from XLSX endpoint cells
- **Script_Generator**: The module (`src/codegen/scriptGenerator.js`) that produces runnable Playwright test scripts with assertions and request bodies
- **Fixture_Resolver**: The module (`src/ai/fixtureResolver.js`) that discovers real entity IDs from the target API's list endpoints
- **Adaptive_Retry**: The module (`src/codegen/adaptiveRetry.js`) that analyzes 400/422 error responses and corrects request payloads for retry
- **Response_Chain**: The runtime object that accumulates tokens and resource IDs from test responses for use in subsequent tests
- **Provider**: The LLM adapter (`src/ai/provider.js`) supporting Gemini, OpenRouter, HuggingFace, and Ollama backends
- **Prompt_Cache**: An in-memory cache that stores AI responses keyed by prompt hash to avoid redundant LLM calls within a run

## Requirements

### Requirement 1: Confidence-Gated AI Dispatch

**User Story:** As a TestEngine user, I want the tool to automatically detect when its algorithmic logic produces low-confidence or generic output and delegate to AI, so that every test gets the best possible method inference, body, and assertions without manual intervention.

#### Acceptance Criteria

1. THE AI_Layer SHALL expose a `computeConfidence(algorithmicOutput, context)` method that returns a score between 0.0 and 1.0
2. WHEN the Confidence_Gate score for an algorithmic output falls below a configurable threshold (default 0.6), THE AI_Layer SHALL invoke the LLM to produce an alternative output
3. WHEN the AI_Layer produces a successful alternative, THE TestEngine SHALL use the AI output in place of the low-confidence algorithmic output
4. IF the AI_Layer call fails or times out, THEN THE TestEngine SHALL use the original algorithmic output unchanged
5. THE Confidence_Gate threshold SHALL be configurable via `ai.confidenceThreshold` in the suite config
6. WHILE AI is disabled in configuration, THE TestEngine SHALL use the Algorithmic_Path exclusively without invoking the Confidence_Gate

### Requirement 2: AI-Augmented HTTP Method Inference

**User Story:** As a TestEngine user, I want the tool to use AI to infer the correct HTTP method when keyword rules are ambiguous, so that tests hit the correct API verb even for unusual endpoint naming conventions.

#### Acceptance Criteria

1. WHEN the Endpoint_Parser matches multiple METHOD_HINTS with conflicting results for a single endpoint, THE AI_Layer SHALL infer the correct HTTP method from the full test case context
2. WHEN the Endpoint_Parser falls through to the default GET without matching any METHOD_HINT, THE AI_Layer SHALL analyze the test case title, steps, and expected result to infer the intended HTTP method
3. THE AI_Layer method inference prompt SHALL include the endpoint path, test case title, steps, expected result, and test data fields
4. WHEN the AI_Layer returns a valid HTTP method (GET, POST, PATCH, PUT, DELETE), THE Endpoint_Parser SHALL use the AI-inferred method
5. IF the AI_Layer returns an invalid or empty method, THEN THE Endpoint_Parser SHALL use the algorithmically determined method

### Requirement 3: Context-Aware Generic Body Generation

**User Story:** As a TestEngine user, I want the tool to generate realistic request bodies for any API endpoint on any application, so that tests produce meaningful results without requiring app-specific body templates.

#### Acceptance Criteria

1. WHEN the Script_Generator `buildRequestBody()` would return a generic fallback body (empty object or `{ name: "test-..." }`), THE AI_Layer SHALL generate a context-aware body based on the endpoint path, test title, steps, and expected result
2. THE AI_Layer body generation prompt SHALL instruct the LLM to infer field names from the endpoint path segments and resource type
3. WHEN a test is classified as negative, THE AI_Layer SHALL generate deliberately invalid data appropriate to the test scenario
4. THE AI_Layer SHALL include available Response_Chain tokens and resource IDs in the body generation context so the LLM can reference real runtime values
5. WHEN the algorithmic body builder produces an endpoint-specific body (login credentials, OTP payload, refresh token body), THE TestEngine SHALL prefer the algorithmic body over AI output
6. IF the AI_Layer returns unparseable or empty JSON, THEN THE Script_Generator SHALL use the algorithmic fallback body

### Requirement 4: Semantic Assertion Inference

**User Story:** As a TestEngine user, I want the tool to use AI to understand what a test expects and generate precise assertions, so that tests validate real business outcomes instead of just checking generic status codes.

#### Acceptance Criteria

1. WHEN the Script_Generator `inferAssertions()` produces only a generic `statusRange 200-299` assertion for a positive test, THE AI_Layer SHALL generate additional semantic assertions based on the expected result text
2. THE AI_Layer assertion inference prompt SHALL include the endpoint path, HTTP method, test case title, and the full expected result text
3. THE AI_Layer SHALL generate assertions that check specific response body fields relevant to the endpoint's resource type
4. WHEN the algorithmic assertion inference detects a negative test (4xx expected), THE TestEngine SHALL use the algorithmic assertions without AI override
5. THE AI_Layer SHALL filter out generic assertions (checking only `data.id` or `message`) before returning results to the Script_Generator
6. IF the AI_Layer produces no valid assertions, THEN THE Script_Generator SHALL use the algorithmically inferred assertions

### Requirement 5: AI-Powered Path Parameter Resolution

**User Story:** As a TestEngine user, I want the tool to use AI to understand which entity a path parameter references when pattern matching fails, so that parameterized endpoints resolve to real IDs instead of the fallback value "1".

#### Acceptance Criteria

1. WHEN the Endpoint_Parser `resolvePathParams()` falls through to the default value "1" for a path parameter, THE AI_Layer SHALL analyze the endpoint path and test context to determine the correct entity type
2. THE AI_Layer path resolution prompt SHALL include the full endpoint path, the parameter name, available fixture IDs, and the Response_Chain resource IDs
3. WHEN the AI_Layer identifies a matching resource ID from the Response_Chain or fixtures, THE Endpoint_Parser SHALL use that ID for the path parameter
4. IF the AI_Layer cannot determine an appropriate ID, THEN THE Endpoint_Parser SHALL use the algorithmic fallback value
5. THE AI_Layer path resolution SHALL execute only for parameters that cannot be resolved algorithmically (to avoid unnecessary LLM calls)

### Requirement 6: Intelligent Fixture Discovery

**User Story:** As a TestEngine user, I want the tool to use AI to understand varied API response structures and extract entity IDs, so that fixture discovery works with any API regardless of its response format.

#### Acceptance Criteria

1. WHEN the Fixture_Resolver fails to extract an ID from a list endpoint response using its hardcoded field path patterns (`body.data.items[0].id`, `body.data[0].id`, etc.), THE AI_Layer SHALL analyze the raw response JSON to locate the entity ID
2. THE AI_Layer fixture extraction prompt SHALL include the raw JSON response (truncated to 2000 characters) and the target entity type
3. WHEN the AI_Layer identifies an ID value from a non-standard response structure, THE Fixture_Resolver SHALL use that ID as the discovered fixture
4. IF the AI_Layer cannot identify an ID in the response, THEN THE Fixture_Resolver SHALL use the static fixture value from config
5. THE Fixture_Resolver SHALL pass the full response structure to the AI_Layer only after all hardcoded extraction patterns have been exhausted

### Requirement 7: AI-Driven Adaptive Error Recovery

**User Story:** As a TestEngine user, I want the tool to use AI to understand API error messages and suggest payload corrections, so that tests can self-heal from validation failures on any API without hardcoded regex patterns.

#### Acceptance Criteria

1. WHEN the Adaptive_Retry `analyzeAndCorrect()` cannot fix a 400/422 error using its regex patterns (returns `correctedBody: null`), THE AI_Layer SHALL analyze the error response and original request body to suggest corrections
2. THE AI_Layer error recovery prompt SHALL include the HTTP status, error response body, original request body, endpoint path, and HTTP method
3. WHEN the AI_Layer returns a corrected body, THE Adaptive_Retry SHALL use the AI-corrected body for the retry attempt
4. IF the AI_Layer cannot produce a valid correction, THEN THE Adaptive_Retry SHALL not retry the request
5. THE AI_Layer error recovery SHALL limit the corrected body to modifying existing fields or adding fields mentioned in the error message (no arbitrary field injection)

### Requirement 8: AI Test Classification

**User Story:** As a TestEngine user, I want the tool to use AI to classify tests as positive, negative, RBAC, or security before generating scripts, so that the generated scripts use appropriate test strategies for each category.

#### Acceptance Criteria

1. WHEN the algorithmic negative test detection regex produces an ambiguous result (keywords present in both positive and negative indicators), THE AI_Layer SHALL classify the test case into one of: positive, negative, rbac, security, or idempotency
2. THE AI_Layer classification prompt SHALL include the test case title, steps, expected result, endpoint path, and module name
3. WHEN the AI_Layer classifies a test as "rbac", THE Script_Generator SHALL use an invalid bearer token for the request
4. WHEN the AI_Layer classifies a test as "security", THE Script_Generator SHALL generate injection payloads appropriate to the test scenario
5. WHEN the AI_Layer classifies a test as "negative", THE Script_Generator SHALL generate deliberately invalid request data
6. IF the AI_Layer classification fails, THEN THE Script_Generator SHALL use the algorithmic regex-based detection

### Requirement 9: Response Chain Intelligence

**User Story:** As a TestEngine user, I want the tool to use AI to understand which data from API responses is useful for subsequent tests, so that the response chain captures the right values from any API structure.

#### Acceptance Criteria

1. WHEN a test receives a successful (2xx) API response, THE AI_Layer SHALL analyze the response body to identify values that subsequent tests might need (tokens, IDs, codes, references)
2. THE AI_Layer response analysis prompt SHALL include the response body (truncated to 2000 characters), the endpoint path, and the current Response_Chain state
3. WHEN the AI_Layer identifies extractable values, THE Response_Chain SHALL store them keyed by a semantic name derived from the field path
4. THE algorithmic token extraction (accessToken, refreshToken, tempToken) SHALL execute first and take priority over AI extraction
5. WHEN the algorithmic extraction captures all standard token fields successfully, THE AI_Layer response analysis SHALL be skipped for that response
6. IF the AI_Layer response analysis fails, THEN THE Response_Chain SHALL retain only the algorithmically extracted values

### Requirement 10: AI Call Optimization

**User Story:** As a TestEngine user, I want AI calls to be fast and efficient, so that the test suite runtime is not significantly increased by AI augmentation.

#### Acceptance Criteria

1. THE AI_Layer SHALL cache LLM responses in a Prompt_Cache keyed by a hash of the prompt content within a single test run
2. WHEN a cached response exists for a given prompt hash, THE AI_Layer SHALL return the cached result without making an LLM call
3. THE AI_Layer SHALL execute independent AI calls (body generation, assertion inference, classification) in parallel using `Promise.all` when they do not depend on each other's results
4. THE AI_Layer SHALL enforce a per-call timeout (configurable via `ai.timeout`, default 30 seconds) and return null on timeout
5. WHEN the `ai.cache` config option is set to true, THE AI_Layer SHALL persist the Prompt_Cache to disk between test runs for repeated suites
6. THE AI_Layer SHALL log the elapsed time for every LLM call to enable performance monitoring

### Requirement 11: Graceful Degradation

**User Story:** As a TestEngine user, I want the tool to work fully without AI when the LLM provider is unavailable or not configured, so that I can still run tests reliably in all environments.

#### Acceptance Criteria

1. WHILE the AI provider is not configured (no API key, provider set to "none"), THE TestEngine SHALL execute the entire pipeline using only the Algorithmic_Path
2. IF the AI provider returns consecutive failures (3 or more within 60 seconds), THEN THE AI_Layer SHALL disable itself for the remainder of the run and log a warning
3. WHEN the AI_Layer disables itself mid-run, THE TestEngine SHALL continue executing all remaining tests using the Algorithmic_Path
4. THE TestEngine SHALL log a summary at the end of each run indicating how many AI augmentations were attempted, succeeded, and fell back to algorithmic
5. WHILE the AI provider is available, THE TestEngine SHALL not block test execution waiting for AI responses longer than the configured timeout

### Requirement 12: Genericity Preservation

**User Story:** As a TestEngine user, I want all AI prompts to be application-agnostic, so that the tool works with any web application without modifications.

#### Acceptance Criteria

1. THE AI_Layer prompts SHALL NOT contain hardcoded application-specific entity names (no references to "bookings", "riders", "vehicles", or any specific domain)
2. THE AI_Layer prompts SHALL derive all context from the test case data (title, endpoint path, steps, expected result, test data column) and the runtime Response_Chain
3. WHEN generating request bodies, THE AI_Layer SHALL infer field names from the endpoint path resource segments (e.g., `/users` implies user-related fields) rather than from a static lookup table
4. THE AI_Layer SHALL instruct the LLM to use generic, realistic test data values (proper email formats, phone numbers, dates) rather than domain-specific constants
5. THE Confidence_Gate scoring logic SHALL evaluate output genericity as a factor (a body containing only `{ name: "test-..." }` scores lower than one with resource-specific fields)

### Requirement 13: AI Context Boundary Control

**User Story:** As a TestEngine developer, I want the AI to operate strictly within the boundaries of QA test generation, so that LLM responses stay focused on the tool's purpose and never drift into unrelated domains.

#### Acceptance Criteria

1. THE AI_Layer SHALL prefix every prompt with a system-level instruction that constrains the LLM role to "API test script generation assistant for a QA automation framework"
2. THE AI_Layer prompts SHALL only provide the LLM with information directly relevant to the current test case: endpoint path, HTTP method, test title, steps, expected result, test data, and available runtime IDs
3. THE AI_Layer SHALL NOT send application business logic, user credentials, full API response bodies (beyond truncated context), or configuration secrets to the LLM
4. WHEN the LLM response contains content outside the expected output format (explanations, disclaimers, suggestions unrelated to the test), THE AI_Layer SHALL strip non-functional content and extract only the structured output (JSON body, assertions array, or method string)
5. THE AI_Layer SHALL enforce maximum prompt size limits (configurable via `ai.maxPromptChars`, default 4000 characters) to prevent context overload and keep LLM responses focused
6. THE AI_Layer SHALL NOT pass raw user credentials or bearer tokens in prompts — only indicate their availability as boolean flags (e.g., "accessToken=available")
7. IF the LLM response instructs the tool to perform actions outside test generation (network calls, file writes, data deletion), THEN THE AI_Layer SHALL discard the response and use the algorithmic fallback
