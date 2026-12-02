# Design Document: AI Test Intelligence

## Overview

This feature integrates the AI layer as a synchronous inline fallback at six decision points within `uiTestExecutor.js`. A new module `src/codegen/aiTestAssistant.js` encapsulates all AI prompt construction and response parsing for these fallback points, providing a consistent interface. The pipeline (`classifiedPipeline.js`) is updated to pass a real `aiLayer` instance when `config.ai.enabled` is true.

## Architecture

```
┌─────────────────────────────┐
│   classifiedPipeline.js     │
│  (creates aiLayer if enabled)│
└────────────┬────────────────┘
             │ aiLayer (or null)
             ▼
┌─────────────────────────────┐
│    uiTestExecutor.js        │
│  (orchestrates step flow)   │
│                             │
│  ┌───────────────────────┐  │
│  │  aiTestAssistant.js   │  │
│  │ (prompt build + parse)│  │
│  └───────────────────────┘  │
│                             │
│  ┌───────────────────────┐  │
│  │ aiElementResolver.js  │  │
│  │ (element resolution)  │  │
│  └───────────────────────┘  │
└─────────────────────────────┘
```

The `aiTestAssistant.js` module handles five of the six fallback points (step interpretation, value inference, navigation decision, expected result evaluation, error recovery). The sixth — element resolution — remains in the existing `aiElementResolver.js` which already accepts the `aiLayer` parameter.

## Testing Strategy

### Unit Tests
- Test `isVagueValue` with concrete examples: values containing "valid", "e.g.", "XXXXX", "{placeholder}", and values that should NOT match (like "validate" as a non-vague word)
- Test `buildBoundedPrompt` with specific snapshot sizes to verify truncation behavior
- Test response parsers for each fallback type with valid and malformed JSON
- Test that `interpretStep` correctly identifies valid vs invalid action types

### Property Tests
- Property tests for prompt size bounding (generate random snapshots of varying size, verify prompt ≤ maxPromptChars)
- Property tests for vague value detection (generate strings with/without vague patterns, verify correct classification)
- Property tests for navigation URL validation (generate random AI responses, verify correct accept/reject behavior)
- Property tests for the kill switch (run with ai.enabled=false, verify zero AI calls across all fallback types)

### Integration Tests
- End-to-end test with a mock AI provider: run a test case with an unknown step, verify AI is consulted and the interpreted action is executed
- Pipeline wiring test: verify the same aiLayer instance is passed to multiple test case executions
- Timeout test: mock a slow AI provider, verify fallback behavior after timeout

## Components and Interfaces

### 1. `src/codegen/aiTestAssistant.js` (New Module)

Encapsulates all AI fallback logic with consistent prompt formatting and response parsing. Each function:
- Accepts a standardized context object (page URL, step info, DOM snapshot)
- Builds a prompt bounded by `maxPromptChars` (default 4000)
- Calls `aiLayer.provider.complete(prompt, opts)` with a timeout
- Parses the response into a structured result
- Returns `null` on failure (letting callers fall back to algorithmic logic)

### 2. `src/pipeline/classifiedPipeline.js` (Modified)

Line ~486 changes from `aiLayer: null` to conditionally pass a real `aiLayer` instance created via `createAiLayer(config)` when `config.ai.enabled` is true.

### 3. `src/codegen/uiTestExecutor.js` (Modified)

The executor gains AI fallback calls at five additional decision points (element resolution already exists). Each call site follows the pattern:
1. Algorithmic approach attempts resolution
2. On failure, check `if (aiLayer)` 
3. Call the corresponding `aiTestAssistant` function
4. Use AI result if valid, otherwise fall back to existing behavior

### Interfaces: `aiTestAssistant.js` Exports

```javascript
/**
 * @typedef {Object} AiContext
 * @property {string} pageUrl - Current page URL
 * @property {string} description - Step description or query text
 * @property {Array<Object>} snapshot - DOM snapshot (up to 100 elements)
 */

/**
 * @typedef {Object} InterpretedAction
 * @property {string} action - One of: click, fill, select, navigate, upload, hover, scroll, wait, verify, press
 * @property {string} target - Element or navigation target
 * @property {string|null} value - Optional value for fill/select actions
 */

/**
 * Interpret an unknown step using AI.
 * @param {Object} aiLayer - AI layer instance
 * @param {AiContext} context - Page context
 * @param {string} rawStepText - The unparsed step text
 * @param {Object} config - Suite config (for maxPromptChars, timeout)
 * @returns {Promise<InterpretedAction|null>}
 */
function interpretStep(aiLayer, context, rawStepText, config) {}

/**
 * Infer a concrete value for a vague test data placeholder.
 * @param {Object} aiLayer - AI layer instance
 * @param {AiContext} context - Page context
 * @param {string} fieldKey - Form field name/label
 * @param {string} vagueValue - The vague placeholder value
 * @param {Object} config - Suite config
 * @returns {Promise<string|null>} Concrete value or null
 */
function inferValue(aiLayer, context, fieldKey, vagueValue, config) {}

/**
 * Determine a navigation URL when algorithmic resolution fails.
 * @param {Object} aiLayer - AI layer instance
 * @param {AiContext} context - Page context
 * @param {string} navigationTarget - The unresolved target text
 * @param {Object} testCase - Test case object (for preconditions/title)
 * @param {Object} config - Suite config
 * @returns {Promise<string|null>} URL starting with / or http, or null
 */
function inferNavigationUrl(aiLayer, context, navigationTarget, testCase, config) {}

/**
 * Semantically evaluate whether page state matches expected outcome.
 * @param {Object} aiLayer - AI layer instance
 * @param {string} expectedText - Expected result text
 * @param {string} bodyText - Visible page body text (truncated to 2000 chars)
 * @param {string} pageUrl - Current page URL
 * @param {string} alertText - Toast/alert text if any
 * @param {Object} config - Suite config
 * @returns {Promise<{matches: boolean, reason: string}|null>}
 */
function evaluateSemantic(aiLayer, expectedText, bodyText, pageUrl, alertText, config) {}

/**
 * Suggest a corrective action for a failed step.
 * @param {Object} aiLayer - AI layer instance
 * @param {AiContext} context - Page context
 * @param {Object} failedStep - The step that failed {action, target, value, raw}
 * @param {string} errorMessage - The error that was thrown
 * @param {Object} config - Suite config
 * @returns {Promise<InterpretedAction|null>}
 */
function suggestRecovery(aiLayer, context, failedStep, errorMessage, config) {}

/**
 * Detect whether a test data value is vague/placeholder.
 * @param {string} value - The test data value to check
 * @returns {boolean} True if the value matches a vague pattern
 */
function isVagueValue(value) {}

/**
 * Build a bounded prompt string from parts, truncating snapshot if needed.
 * @param {Object} parts - { role, task, pageUrl, description, snapshot }
 * @param {number} maxChars - Maximum total prompt length
 * @returns {string}
 */
function buildBoundedPrompt(parts, maxChars) {}

module.exports = {
  interpretStep,
  inferValue,
  inferNavigationUrl,
  evaluateSemantic,
  suggestRecovery,
  isVagueValue,
  buildBoundedPrompt
};
```

### Interface: Pipeline AI Layer Wiring

```javascript
// In classifiedPipeline.js — runClassifiedPipeline()
const { createAiLayer } = require('../ai/aiLayer');

// Create AI layer once per pipeline run
const aiLayer = (config.ai && config.ai.enabled === true)
  ? createAiLayer(config)
  : null;

// Pass to each UI test execution
const uiResult = await deps.executeUiTest({
  page,
  testCase,
  steps,
  trafficInterceptor,
  aiLayer, // non-null when AI enabled
  config,
  onLog
});
```

## Data Models

### DOM Snapshot Element Descriptor

Already defined in `aiElementResolver.js`. Each element in the snapshot array:

```javascript
{
  tag: 'button',        // HTML tag name
  id: 'submit-btn',    // id attribute or null
  class: 'btn-primary',// className or null
  role: 'button',      // ARIA role or null
  text: 'Submit',      // textContent (truncated to 80 chars) or null
  ariaLabel: null,     // aria-label or null
  placeholder: null,   // placeholder or null
  name: null,          // name attribute or null
  type: 'submit'       // type attribute or null
}
```

### AI Prompt Payload Structure

Every AI fallback prompt follows this template:

```
[Role instruction — specific to fallback type]

Page URL: {currentUrl}
Task: {step description or query}

Page Elements (DOM Snapshot):
[0] <button> id="submit-btn" role="button" text="Submit"
[1] <input> type="email" placeholder="Enter email" name="email"
...

[Output format instruction]
```

Total payload bounded by `config.ai.maxPromptChars` (default: 4000). Truncation order:
1. DOM snapshot elements removed from the end
2. Step description truncated (preserving first 200 chars)

### Vague Value Pattern Detection

```javascript
const VAGUE_PATTERNS = [
  /\bvalid\b/i,
  /\be\.?g\.?\b/i,
  /\bexample\b/i,
  /\bany\b/i,
  /\bsample\b/i,
  /\brandom\b/i,
  /X{3,}/,           // XXXXX placeholder patterns
  /\{.+\}/,          // {placeholder} patterns
  /<.+>/,            // <placeholder> patterns
];
```

### AI Response Schemas

**Step Interpretation Response:**
```json
{ "action": "click", "target": "Submit button", "value": null }
```

**Value Inference Response:**
```json
{ "value": "john.doe@example.com" }
```

**Navigation URL Response:**
```json
{ "url": "/dashboard" }
```

**Semantic Evaluation Response:**
```json
{ "matches": true, "reason": "Page shows success message equivalent to expected outcome" }
```

**Error Recovery Response:**
```json
{ "action": "click", "target": "#alt-submit-btn", "value": null }
```

## Error Handling

1. **AI timeout**: Each `provider.complete()` call is wrapped with `Promise.race` against a timeout (`config.ai.timeout`, default 30000ms). On timeout, the call is treated as failed and the non-AI fallback is used.

2. **AI invalid response**: Each response parser validates the structure (correct fields, valid action types, URL format). Invalid responses are treated as `null` — triggering algorithmic fallback.

3. **AI provider unavailable**: If `aiLayer.provider` is null or `aiLayer.enabled` is false (provider creation failed gracefully), all fallback checks short-circuit via the `if (aiLayer)` guard.

4. **Error recovery retry failure**: When AI suggests a corrective action and the retry also throws, the step is marked as failed with the **original** error. The retry error is logged but does not replace the original.

5. **Single retry constraint**: A boolean flag `recoveryAttempted` is set per step. Even if multiple errors occur during retry, no further AI recovery calls are made for that step.

## Execution Flow Per Step

```
Step dispatched
    │
    ▼
┌─ Algorithmic execution ─┐
│  (existing logic)        │
└────────┬─────────────────┘
         │ success → mark passed
         │ failure ↓
         ▼
    aiLayer available?
         │ no → mark failed
         │ yes ↓
         ▼
┌─ AI Error Recovery ──────┐
│  suggestRecovery()       │
│  └─ returns action?      │
│     no → mark failed     │
│     yes ↓                │
│  Retry with AI action    │
│  └─ success → passed     │
│     failure → mark failed│
│     (original error)     │
└──────────────────────────┘
```

## Configuration

No new configuration fields are introduced. The feature uses the existing `config.ai` block:

```json
{
  "ai": {
    "enabled": true,
    "provider": "openai",
    "model": "gpt-4o-mini",
    "apiKey": "...",
    "maxPromptChars": 4000,
    "timeout": 30000
  }
}
```

The single `ai.enabled` flag controls all six fallback points. No per-point toggles are exposed.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Prompt context completeness

*For any* AI fallback invocation (any of the six fallback types), the prompt sent to `provider.complete()` SHALL contain the current page URL, a step description or query string, and a DOM snapshot — and SHALL NOT contain any screenshot or binary image data.

**Validates: Requirements 8.1, 8.4**

### Property 2: Prompt size bounded

*For any* DOM snapshot of any size (0 to 100 elements with arbitrarily long text content), the total prompt string sent to `provider.complete()` SHALL have length less than or equal to `config.ai.maxPromptChars` (default 4000).

**Validates: Requirements 8.3**

### Property 3: Valid AI action dispatch

*For any* AI step interpretation response containing an action in the set {click, fill, select, navigate, upload, hover, scroll, wait, verify, press} with a non-empty target string, the executor SHALL dispatch that action (not fall back to the heuristic).

**Validates: Requirements 2.2**

### Property 4: Invalid AI response fallback

*For any* AI step interpretation response that does not contain a recognized action from the valid set, or has an empty/missing target, the executor SHALL invoke the existing `executeUnknownStep` heuristic logic.

**Validates: Requirements 2.3**

### Property 5: Vague value detection

*For any* test data value string containing one of the patterns ("valid", "e.g.", "example", "any", "sample", "random", "XXXXX+", "{...}", "<...>"), the `isVagueValue` function SHALL return `true`, triggering AI value inference when the AI layer is available.

**Validates: Requirements 4.1**

### Property 6: Navigation URL validation

*For any* AI navigation response, if the returned string starts with `/` or `http`, the executor SHALL use it as the navigation URL. For any response that does not start with `/` or `http` (or is empty/null), the executor SHALL skip navigation and log the failure.

**Validates: Requirements 5.3, 5.4**

### Property 7: Single recovery attempt per step

*For any* step that fails and triggers AI error recovery, the executor SHALL attempt at most one retry regardless of whether the retry succeeds or fails. No second AI recovery call SHALL be made for the same step.

**Validates: Requirements 7.5**

### Property 8: Feature toggle kill switch

*For any* test execution where `config.ai.enabled` is `false` (or the `ai` config block is absent), zero AI provider calls SHALL be made across all steps, regardless of how many fallback points would otherwise be triggered.

**Validates: Requirements 9.2**
