# Design Document: AI Heuristic Integration

## Overview

This design establishes a "confidence-gated AI fallback" architecture across the TestEngine codegen pipeline. The core pattern: deterministic algorithmic logic (regex, keyword matching, hardcoded templates) runs first because it's fast and predictable. When the algorithmic path produces low-confidence output — generic defaults, fallback values, or ambiguous results — the AI layer steps in automatically to produce smarter, context-aware alternatives.

The design preserves TestEngine's key strengths: full genericity (works with any web application), graceful degradation (works without AI), and isolation per test. AI is an enhancer, never a dependency.

### Design Rationale

The existing codegen pipeline has known limitations that AI can address:
- `endpointParser.inferMethod()` defaults to GET when no keyword matches — this is wrong for many endpoints with unconventional naming
- `scriptGenerator.buildRequestBody()` returns `{ name: "test-..." }` as a generic fallback — too generic to produce meaningful test results
- `inferAssertions()` often falls back to `statusRange 200-299` — validates nothing specific
- `resolvePathParams()` uses `"1"` when fixture lookup fails — rarely a real entity ID
- `fixtureResolver.js` has hardcoded field paths that miss non-standard API response structures
- `adaptiveRetry.analyzeAndCorrect()` has limited regex patterns that can't handle all error message formats

Each of these is a well-defined integration point where AI augmentation adds measurable value.

## Architecture

The AI orchestration uses **LangGraph** (`@langchain/langgraph` — already a project dependency) to structure the multi-step AI reasoning as a state machine graph. This provides:
- **Structured state flow**: Each AI augmentation step is a graph node with typed state transitions
- **Conditional routing**: The confidence gate acts as a conditional edge — routing to AI nodes or bypassing them
- **Built-in retry/fallback**: LangGraph's graph structure naturally expresses the "try AI → validate → fallback" pattern
- **Observability**: LangGraph's tracing surfaces exactly which path each test case took through the AI layer
- **Follow-up chains**: When one AI output informs the next (e.g., classification → body generation → assertion inference), LangGraph's state accumulation passes context forward cleanly

### High-Level Architecture

```mermaid
graph TD
    subgraph "Codegen Pipeline"
        A[XLSX Test Case] --> B[endpointParser]
        B --> C[scriptGenerator]
        C --> D[scriptRunner]
        D --> E[Result Collection]
        E --> F[adaptiveRetry]
        F -->|corrected body| D
    end

    subgraph "AI Orchestration Layer (LangGraph)"
        G[ConfidenceGate Node]
        H[PromptCache]
        I[Provider Adapter]
        J[ResponseParser Node]
        K[CircuitBreaker]
        L[AI Augment Graph]
    end

    B -.->|low confidence method| L
    C -.->|generic body/assertions| L
    E -.->|chain extraction| L
    F -.->|regex failed| L
    
    L --> G
    G -->|above threshold| M[Use Algorithmic Output]
    G -->|below threshold| H
    H -->|cache hit| J
    H -->|cache miss| I
    I --> J
    J --> N[Use AI Output]
    J -->|invalid| M
    
    K -->|3 failures in 60s| O[Disable AI for Run]
```

### LangGraph AI Augmentation Graph

Each test case passes through a LangGraph `StateGraph` that orchestrates the AI augmentation steps. The graph state accumulates context as it flows through nodes, enabling downstream AI calls to leverage upstream results.

```mermaid
graph LR
    subgraph "AiAugmentGraph (per test case)"
        START([Start]) --> CLASSIFY[Classify Test]
        CLASSIFY --> GATE_METHOD{Method\nConfident?}
        GATE_METHOD -->|yes| GATE_BODY{Body\nConfident?}
        GATE_METHOD -->|no| INFER_METHOD[AI Infer Method]
        INFER_METHOD --> GATE_BODY
        GATE_BODY -->|yes| GATE_ASSERT{Assertions\nConfident?}
        GATE_BODY -->|no| GEN_BODY[AI Generate Body]
        GEN_BODY --> GATE_ASSERT
        GATE_ASSERT -->|yes| RESOLVE_PARAMS{Params\nResolved?}
        GATE_ASSERT -->|no| INFER_ASSERT[AI Infer Assertions]
        INFER_ASSERT --> RESOLVE_PARAMS
        RESOLVE_PARAMS -->|yes| END_NODE([End])
        RESOLVE_PARAMS -->|no| AI_RESOLVE[AI Resolve Params]
        AI_RESOLVE --> END_NODE
    end
```

### LangGraph State Schema

```javascript
const { StateGraph, Annotation } = require('@langchain/langgraph');

// State that flows through the AI augmentation graph
const AiAugmentState = Annotation.Root({
  // Input (immutable through the graph)
  testCase: Annotation({ reducer: (_, v) => v }),
  endpoint: Annotation({ reducer: (_, v) => v }),
  responseChain: Annotation({ reducer: (_, v) => v }),
  config: Annotation({ reducer: (_, v) => v }),

  // Algorithmic outputs (set before graph entry)
  algorithmicMethod: Annotation({ reducer: (_, v) => v }),
  algorithmicBody: Annotation({ reducer: (_, v) => v }),
  algorithmicAssertions: Annotation({ reducer: (_, v) => v }),
  algorithmicPathParams: Annotation({ reducer: (_, v) => v }),

  // AI-augmented outputs (set by graph nodes)
  classification: Annotation({ reducer: (_, v) => v, default: () => null }),
  finalMethod: Annotation({ reducer: (_, v) => v }),
  finalBody: Annotation({ reducer: (_, v) => v }),
  finalAssertions: Annotation({ reducer: (_, v) => v }),
  finalPathParams: Annotation({ reducer: (_, v) => v }),

  // Confidence scores (for observability)
  confidenceScores: Annotation({ reducer: (_, v) => v, default: () => ({}) }),

  // AI call metadata
  aiCallsMade: Annotation({ reducer: (prev, v) => [...(prev || []), ...v], default: () => [] })
});
```

### Confidence-Gated Dispatch Flow

```mermaid
sequenceDiagram
    participant Pipeline as Codegen Pipeline
    participant Graph as LangGraph State Machine
    participant Gate as ConfidenceGate Node
    participant Cache as PromptCache
    participant LLM as LLM Provider

    Pipeline->>Graph: invoke(testCase, algorithmicOutputs)
    Graph->>Gate: computeConfidence(algorithmicOutput, context)
    Gate-->>Graph: score (0.0 - 1.0)
    
    alt score >= threshold (default 0.6)
        Graph->>Graph: Route to next node (skip AI)
    else score < threshold
        Graph->>Cache: lookup(promptHash)
        alt cache hit
            Cache-->>Graph: cached AI response
        else cache miss
            Graph->>LLM: complete(prompt)
            LLM-->>Graph: AI response
            Graph->>Cache: store(promptHash, response)
        end
        alt AI response valid
            Graph->>Graph: Set finalOutput = AI output
        else AI failed/timeout
            Graph->>Graph: Set finalOutput = algorithmic output
        end
    end
    Graph-->>Pipeline: AiAugmentState (with final outputs)
```

### Post-Execution Follow-Up Graph (Error Recovery + Chain)

A separate LangGraph handles post-execution concerns — error recovery and response chain intelligence. These run after `scriptRunner` returns results.

```mermaid
graph LR
    subgraph "PostExecutionGraph"
        START2([Result]) --> CHECK_ERROR{4xx Error?}
        CHECK_ERROR -->|no| CHAIN[Extract Chain Values]
        CHECK_ERROR -->|yes| ALGO_FIX[Algorithmic Fix]
        ALGO_FIX -->|fixed| DONE([Retry with Fix])
        ALGO_FIX -->|null| AI_FIX[AI Error Recovery]
        AI_FIX -->|corrected| DONE
        AI_FIX -->|failed| SKIP([No Retry])
        CHAIN --> AI_CHAIN{Standard\nTokens Found?}
        AI_CHAIN -->|all found| DONE2([Update Chain])
        AI_CHAIN -->|partial| AI_EXTRACT[AI Extract Values]
        AI_EXTRACT --> DONE2
    end
```

### Design Decision: Why LangGraph Over Plain Functions

| Concern | Plain Functions | LangGraph |
|---------|----------------|-----------|
| State threading | Manual parameter passing between functions | Automatic state accumulation through Annotation |
| Conditional logic | Nested if/else in imperative code | Declarative conditional edges with named routes |
| Follow-up context | Must explicitly pass upstream results | State naturally carries all prior results to downstream nodes |
| Observability | Custom logging in each function | Built-in tracing of node execution, state transitions, edge routing |
| Error boundaries | Try/catch at each call site | Node-level error handling with fallback edges |
| Parallelism | Manual `Promise.all` grouping | Can model independent nodes for concurrent execution |
| Testability | Mock each function individually | Test individual nodes OR the full graph with fixed state |

## Components and Interfaces

### 1. AI Augmentation Graph (`src/ai/aiAugmentGraph.js`)

The LangGraph state machine that orchestrates all AI augmentation for a single test case.

```javascript
const { StateGraph, END } = require('@langchain/langgraph');

/**
 * Creates the AI augmentation graph.
 * @param {object} deps - { confidenceGate, aiLayer, promptCache, circuitBreaker }
 * @returns {CompiledGraph} LangGraph compiled graph with invoke(state) method
 */
function createAiAugmentGraph(deps)

/**
 * Creates the post-execution graph for error recovery and chain extraction.
 * @param {object} deps - { aiLayer, promptCache, circuitBreaker }
 * @returns {CompiledGraph} LangGraph compiled graph
 */
function createPostExecutionGraph(deps)
```

**Graph Nodes:**
- `classifyNode` — Classifies test as positive/negative/rbac/security/idempotency
- `methodGateNode` — Evaluates method confidence, routes to AI or passthrough
- `inferMethodNode` — AI method inference (only reached when confidence is low)
- `bodyGateNode` — Evaluates body confidence, routes to AI or passthrough
- `generateBodyNode` — AI body generation (only reached when confidence is low)
- `assertionGateNode` — Evaluates assertion confidence, routes to AI or passthrough
- `inferAssertionsNode` — AI assertion inference (only reached when confidence is low)
- `paramGateNode` — Evaluates path param confidence, routes to AI or passthrough
- `resolveParamsNode` — AI path parameter resolution (only reached when params unresolved)

**Conditional Edges:**
Each gate node returns a route string (`"invoke_ai"` or `"skip"`) that LangGraph uses to route to the next node.

### 2. ConfidenceGate (`src/ai/confidenceGate.js`)

Evaluates whether algorithmic output is trustworthy or requires AI augmentation.

```javascript
/**
 * @typedef {object} ConfidenceResult
 * @property {number} score - 0.0 to 1.0 confidence score
 * @property {string} reason - Human-readable explanation of the score
 * @property {boolean} shouldInvokeAi - Whether AI should be called
 */

/**
 * @param {object} algorithmicOutput - The output from the algorithmic path
 * @param {object} context - Test case context (title, steps, endpoint, etc.)
 * @param {number} threshold - Configurable threshold (default 0.6)
 * @returns {ConfidenceResult}
 */
function computeConfidence(algorithmicOutput, context, threshold = 0.6)
```

**Scoring factors:**
- Method inference: default GET without matches → 0.2; single clear match → 0.9; conflicting matches → 0.4
- Body generation: empty `{}` → 0.1; generic `{ name: "test-..." }` → 0.3; endpoint-specific body (login, OTP) → 0.95
- Assertions: only `statusRange 200-299` → 0.3; specific field checks → 0.85
- Path params: resolved to `"1"` → 0.1; resolved from fixtures/chain → 0.9

### 3. Enhanced AI Layer (`src/ai/aiLayer.js`)

Extends the existing `createAiLayer()` with new capabilities:

```javascript
/**
 * @typedef {object} AiLayer
 * @property {boolean} enabled
 * @property {object} featureFlags
 * @property {object} provider
 * @property {object} stats - { attempted, succeeded, failed, cached, skipped }
 * @property {function} generateBody - Context-aware body generation
 * @property {function} inferAssertions - Semantic assertion inference
 * @property {function} classifyTest - Test classification (positive/negative/rbac/security/idempotency)
 * @property {function} inferMethod - HTTP method inference from full context
 * @property {function} resolvePathParam - AI-powered path parameter resolution
 * @property {function} extractFixtureId - Non-standard response structure ID extraction
 * @property {function} analyzeErrorForCorrection - AI-driven error recovery
 * @property {function} extractChainValues - Response chain intelligence
 * @property {function} getSummary - End-of-run stats
 */
function createAiLayer(config)
```

### 4. PromptCache (`src/ai/promptCache.js`)

In-memory + optional disk-persisted cache for LLM responses.

```javascript
/**
 * @typedef {object} PromptCache
 * @property {function} get(promptHash) → cached response or null
 * @property {function} set(promptHash, response) → void
 * @property {function} persist(filePath) → writes cache to disk as JSON
 * @property {function} load(filePath) → loads cache from disk
 * @property {number} hits - Cache hit count
 * @property {number} misses - Cache miss count
 */
function createPromptCache(config)
```

**Keying strategy:** SHA-256 hash of the full prompt string. This ensures semantically identical requests (same test case context) produce cache hits even across different code paths.

### 5. CircuitBreaker (`src/ai/circuitBreaker.js`)

Disables AI when the provider is clearly unhealthy.

```javascript
/**
 * @typedef {object} CircuitBreaker
 * @property {function} recordSuccess() → void
 * @property {function} recordFailure() → void
 * @property {boolean} isOpen - true when AI should be skipped
 * @property {string} state - 'closed' | 'open'
 */
function createCircuitBreaker({ failureThreshold = 3, windowMs = 60000 })
```

### 6. Integration Points

Each existing module gets a thin integration layer:

| Module | Integration Point | AI Trigger |
|--------|------------------|------------|
| `endpointParser.inferMethod()` | After keyword matching | Conflicting hints OR default GET fallthrough |
| `endpointParser.resolvePathParams()` | After fixture/chain lookup | Resolved to `"1"` fallback |
| `scriptGenerator.buildRequestBody()` | After template matching | Returns generic `{}` or `{ name: "test-..." }` |
| `scriptGenerator.inferAssertions()` | After regex matching | Only `statusRange 200-299` produced |
| `fixtureResolver.discoverFixtures()` | After hardcoded path extraction | All patterns exhausted, no ID found |
| `adaptiveRetry.analyzeAndCorrect()` | After regex correction | `correctedBody: null` returned |
| `codegenSuiteRunner` response handling | After token extraction | Standard fields captured OR successful response needs additional extraction |

## Data Models

### AI Configuration (extends `ai` section in suite-config.json)

```json
{
  "ai": {
    "enabled": true,
    "provider": "openrouter",
    "model": "nex-agi/nex-n2-pro:free",
    "timeout": 30000,
    "confidenceThreshold": 0.6,
    "maxPromptChars": 4000,
    "cache": true,
    "cachePath": "configs/tmp/ai-cache.json",
    "circuitBreaker": {
      "failureThreshold": 3,
      "windowMs": 60000
    },
    "fallbackProvider": "ollama",
    "fallbackModel": "qwen2.5:1.5b",
    "orchestration": {
      "enableGraph": true,
      "parallelNodes": true,
      "tracing": false
    },
    "features": {
      "testDataGeneration": true,
      "assertionInference": true,
      "negativeTestAwareness": true,
      "dependencyResolution": true,
      "fixtureDiscovery": true,
      "selfHealing": true,
      "methodInference": true,
      "pathResolution": true,
      "responseChainIntelligence": true,
      "errorRecovery": true
    }
  }
}
```

### AI Call Result (internal)

```javascript
/**
 * @typedef {object} AiCallResult
 * @property {boolean} success - Whether the AI produced a usable result
 * @property {*} data - The parsed, validated output (JSON body, method string, etc.)
 * @property {number} elapsedMs - Time taken for the LLM call
 * @property {boolean} fromCache - Whether the result came from cache
 * @property {string|null} error - Error message if failed
 * @property {string} provider - Which provider was used
 */
```

### AI Run Summary (logged at end of each run)

```javascript
/**
 * @typedef {object} AiRunSummary
 * @property {number} totalAttempted - All AI calls attempted
 * @property {number} succeeded - AI calls that produced usable output
 * @property {number} failed - AI calls that failed/timed out
 * @property {number} cacheHits - Calls served from cache
 * @property {number} skippedHighConfidence - Cases where algorithmic output was sufficient
 * @property {number} circuitBreakerTripped - Whether the breaker opened during this run
 * @property {object} byFeature - Breakdown by feature area (method, body, assertions, etc.)
 */
```

### Prompt Envelope (wraps all prompts)

```javascript
/**
 * Every prompt sent to the LLM is wrapped in this structure.
 * The system prefix constrains the LLM's role and prevents drift.
 */
const SYSTEM_PREFIX = `You are an API test script generation assistant for a QA automation framework.
Your role is strictly limited to:
- Inferring HTTP methods from endpoint paths and test descriptions
- Generating realistic JSON request bodies for API endpoints  
- Suggesting response assertions based on expected outcomes
- Classifying test types (positive, negative, RBAC, security)
- Identifying entity IDs and resource references

Rules:
- Only output structured data (JSON). No explanations or disclaimers.
- Never suggest actions outside test generation (no file writes, network calls, data deletion).
- Use generic, realistic test data values (proper email formats, phone numbers, dates).
- Infer field names from endpoint path segments — do not use hardcoded domain-specific names.`;
```

### Response Chain State (extended)

```javascript
/**
 * @typedef {object} ResponseChain
 * @property {string|null} tempToken
 * @property {string|null} accessToken
 * @property {string|null} refreshToken
 * @property {Object<string, string>} resourceIds - Keyed by semantic name (e.g., "users.created.id")
 * @property {Object<string, string>} extractedValues - AI-extracted values keyed by field path
 */
```



## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Confidence Score Bounds

*For any* algorithmic output object and any test case context, `computeConfidence(algorithmicOutput, context)` SHALL return a numeric score in the range [0.0, 1.0] inclusive.

**Validates: Requirements 1.1**

### Property 2: Confidence-Gated Dispatch

*For any* algorithmic output and test case context where `computeConfidence()` returns a score below the configured threshold, the AI provider SHALL be invoked; and when the AI produces a valid response, that response SHALL be used as the pipeline output instead of the algorithmic output.

**Validates: Requirements 1.2, 1.3**

### Property 3: Universal Graceful Degradation

*For any* AI invocation across any feature (method inference, body generation, assertion inference, path resolution, fixture extraction, error recovery, response chain analysis, classification) that fails (timeout, network error, invalid response, or provider disabled), the pipeline SHALL use the original algorithmic output unchanged.

**Validates: Requirements 1.4, 3.6, 4.6, 5.4, 7.4, 8.6, 9.6**

### Property 4: Valid AI Output Acceptance

*For any* AI response that passes format validation (valid HTTP method string, parseable JSON body, valid assertion array, valid resource ID, valid corrected body, valid extracted values), the pipeline SHALL use that AI output in place of the algorithmic output for the corresponding feature.

**Validates: Requirements 2.4, 3.1, 4.3, 5.3, 7.3, 9.3**

### Property 5: Invalid AI Output Rejection

*For any* AI response that fails format validation (invalid method string, unparseable JSON, generic-only assertions checking only `data.id` or `message`, empty responses), the pipeline SHALL discard it and use the algorithmic output unchanged.

**Validates: Requirements 2.5, 4.5, 3.6**

### Property 6: Prompt Content Completeness

*For any* AI invocation, the prompt sent to the LLM SHALL contain all context fields required by that feature: for method inference (endpoint path, title, steps, expected result, test data); for body generation (endpoint path, title, method, response chain values); for assertions (endpoint path, method, title, expected result); for path resolution (full path, param name, fixture IDs, chain IDs); for error recovery (status, error body, request body, path, method); for classification (title, steps, expected result, endpoint, module).

**Validates: Requirements 2.3, 3.2, 3.4, 4.2, 5.2, 7.2, 8.2, 9.2**

### Property 7: Prompt Security Constraints

*For any* prompt generated by the AI_Layer: (a) it SHALL NOT contain hardcoded application-specific entity names ("bookings", "riders", "vehicles"), (b) it SHALL NOT contain raw credentials, bearer token values, or configuration secrets — only boolean availability flags, (c) it SHALL NOT exceed the configured `maxPromptChars` limit, and (d) it SHALL be prefixed with the system-level role constraint.

**Validates: Requirements 12.1, 13.1, 13.3, 13.5, 13.6**

### Property 8: Prompt Cache Idempotence

*For any* prompt string P, calling the AI layer with P followed by calling it again with P SHALL return the same response on the second call without invoking the LLM provider, and the cache key SHALL be a deterministic hash of the prompt content.

**Validates: Requirements 10.1, 10.2**

### Property 9: Circuit Breaker Activation

*For any* sequence of AI call results within a 60-second window, if 3 or more consecutive failures occur, the circuit breaker SHALL transition to the open state, and all subsequent AI calls for the remainder of the run SHALL be skipped (returning null immediately).

**Validates: Requirements 11.2, 11.3**

### Property 10: Confidence Scoring Penalizes Genericity

*For any* two algorithmic body outputs where one is generic (empty `{}` or `{ name: "test-..." }`) and the other contains resource-specific fields, `computeConfidence()` SHALL assign a lower score to the generic body than to the specific body.

**Validates: Requirements 12.5**

### Property 11: LLM Response Sanitization

*For any* LLM response that contains non-functional content (explanations, disclaimers, markdown formatting) alongside structured output (JSON body, method string, assertions array), the AI_Layer SHALL extract only the structured portion; and *for any* LLM response that instructs actions outside test generation (file writes, network calls, data deletion), the AI_Layer SHALL discard the entire response.

**Validates: Requirements 13.4, 13.7**

### Property 12: Error Recovery Field Constraint

*For any* AI-generated corrected body, it SHALL only contain fields that existed in the original request body OR fields explicitly mentioned in the error response message — no arbitrary field injection is permitted.

**Validates: Requirements 7.5**

## Error Handling

### AI Provider Errors

| Error Type | Handling |
|-----------|----------|
| Network timeout | Return null from AI call, use algorithmic fallback, increment circuit breaker |
| HTTP 4xx from provider | Log error, return null, increment circuit breaker |
| HTTP 5xx from provider | Log error, return null, increment circuit breaker |
| Invalid/unparseable response | Log warning, return null (does NOT increment circuit breaker — LLM is reachable) |
| Provider not configured | Silently bypass all AI, use algorithmic path exclusively |
| Circuit breaker open | Skip AI call immediately, log once per feature area |

### Prompt Errors

| Error Type | Handling |
|-----------|----------|
| Test case missing required fields | Build prompt with available fields, mark as degraded context |
| Prompt exceeds maxPromptChars | Truncate test case fields (steps first, then expected result) preserving endpoint path and title |
| Response_Chain empty | Omit chain section from prompt, note "no prior context available" |

### Pipeline Integration Errors

| Error Type | Handling |
|-----------|----------|
| AI returns method not in [GET, POST, PATCH, PUT, DELETE] | Discard, use algorithmic method |
| AI body JSON has wrong schema (not an object) | Discard, use algorithmic body |
| AI assertions array contains malformed entries | Filter out malformed entries, use remaining valid ones |
| AI path param resolution returns non-string | Discard, use algorithmic fallback |
| Cache read/write error (disk persistence) | Log warning, continue with in-memory cache only |

### Concurrency and Performance

- All AI calls are wrapped in `Promise.race([aiCall, timeout])` to enforce the timeout
- Independent calls (body + assertions + classification for the same test case) run in parallel via `Promise.all`
- Sequential dependencies (path resolution needs method first) execute in order
- The pacing delay between tests (2000ms) provides natural backpressure for rate-limited LLM providers

## Testing Strategy

### Property-Based Tests

Property-based testing is well-suited for this feature because:
- Core logic (confidence scoring, prompt construction, response validation, cache keying) is pure or near-pure
- Input space is large (arbitrary test case content, varied response structures, diverse endpoint paths)
- Universal properties hold across all inputs (bounds, degradation, security constraints)

**Library:** [fast-check](https://github.com/dubzzz/fast-check) (JavaScript property-based testing)

**Configuration:** Minimum 100 iterations per property test.

**Tag format:** `Feature: ai-heuristic-integration, Property {N}: {property_text}`

Each correctness property (1–12) maps to one property-based test.

### Unit Tests (Example-Based)

| Test Area | Examples |
|-----------|----------|
| Confidence scoring | Specific body patterns → known scores (login body → 0.95, empty → 0.1) |
| Classification bypass | RBAC test → invalid token; security test → injection payloads |
| Algorithmic priority | Login endpoint → algorithmic body preferred over AI |
| Parallel execution | 3 independent AI calls complete concurrently |
| Cache persistence | Write cache, reload, verify entries survive |
| Run summary logging | Verify summary contains attempted/succeeded/failed counts |
| Feature flag isolation | Disable single feature, verify others still work |

### Integration Tests

| Test Area | Approach |
|-----------|----------|
| Full pipeline with AI enabled | Run 3-5 real test cases through codegen pipeline with a live provider (or mock server), verify output quality improvement |
| Graceful degradation end-to-end | Start pipeline with valid provider, kill provider mid-run, verify remaining tests complete |
| Cache warm-up and reuse | Run same suite twice, verify second run has near-zero LLM calls |
| Circuit breaker recovery across runs | Trip breaker, verify next run starts with breaker closed |
| LangGraph state flow | Invoke the augmentation graph with fixed inputs, verify state accumulates correctly through nodes |
| LangGraph conditional routing | Provide high-confidence algorithmic outputs, verify AI nodes are skipped (conditional edges route to passthrough) |
| LangGraph follow-up context | Run classification → body generation in sequence, verify body prompt uses classification result from upstream state |

### Test Execution

- Unit and property tests: `npm test` (via Vitest or Jest with fast-check)
- Integration tests: Separate command with mock LLM server (a simple Express server returning canned JSON responses)
- LangGraph tests: Use `graph.invoke()` with mocked node implementations to test state flow and edge routing
- No real LLM calls in automated tests — all tests use mocked providers to ensure determinism and speed
