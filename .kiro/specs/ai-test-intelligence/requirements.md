# Requirements Document

## Introduction

This feature integrates AI (LLM) as a synchronous inline fallback at every decision point in the UI test executor. When the algorithmic approach cannot determine what to do — resolve an element, interpret a step, infer a value, decide a navigation URL, evaluate an expected result, or recover from an error — the AI layer steps in to provide an intelligent answer. All six fallback points are governed by a single `ai.enabled` configuration flag. AI calls are synchronous (the test step waits for the response), and the AI receives a text-based DOM snapshot (up to 100 elements), the page URL, and the step description as context.

## Glossary

- **Executor**: The `uiTestExecutor.js` module that drives Playwright to execute UI-classified test cases step by step.
- **AI_Layer**: The `aiLayer.js` module that wraps around the LLM provider, created via `createAiLayer(config)` and exposing `provider.complete(prompt, opts)`.
- **Pipeline**: The `classifiedPipeline.js` orchestrator that loads test cases, classifies them, and delegates UI tests to the Executor.
- **DOM_Snapshot**: A text-based representation of up to 100 visible DOM elements including tag, id, class, role, text content, aria-label, placeholder, name, and type attributes.
- **Step_Action**: A parsed step object with fields `action`, `target`, `value`, and `raw`, produced by `stepParser.js`.
- **Fallback_Point**: A location in the Executor where algorithmic logic fails and the AI_Layer is invoked as an alternative decision-maker.
- **Corrective_Action**: An AI-suggested alternative action (re-targeting an element, adjusting a value, trying a different selector) used during error recovery.

## Requirements

### Requirement 1: AI Layer Activation in Pipeline

**User Story:** As a QA engineer, I want the pipeline to automatically create and pass a real AI_Layer instance to the Executor when AI is enabled, so that all AI fallback points are active without manual configuration.

#### Acceptance Criteria

1. WHEN `config.ai.enabled` is `true`, THE Pipeline SHALL create an AI_Layer instance via `createAiLayer(config)` and pass it as the `aiLayer` parameter to `executeUiTest`.
2. WHEN `config.ai.enabled` is `false` or the `ai` config block is absent, THE Pipeline SHALL pass `null` as the `aiLayer` parameter to `executeUiTest`.
3. THE Pipeline SHALL use the same AI_Layer instance for all UI and mixed test cases within a single pipeline run.

### Requirement 2: AI Step Interpretation Fallback

**User Story:** As a QA engineer, I want the Executor to ask AI to interpret natural-language steps that the parser marks as "unknown", so that ambiguous step descriptions still execute correctly.

#### Acceptance Criteria

1. WHEN a Step_Action has `action` equal to `"unknown"` and the AI_Layer is available, THE Executor SHALL send the step's `raw` text, the current page URL, and a DOM_Snapshot to the AI_Layer for interpretation.
2. WHEN the AI_Layer returns a valid action (one of: click, fill, select, navigate, upload, hover, scroll, wait, verify, press) with a target and optional value, THE Executor SHALL execute that interpreted action.
3. IF the AI_Layer returns an invalid response or fails to respond, THEN THE Executor SHALL fall back to the existing `executeUnknownStep` heuristic logic.
4. THE Executor SHALL log the AI interpretation result including the inferred action, target, and whether AI was used.

### Requirement 3: AI Element Resolution Fallback

**User Story:** As a QA engineer, I want the Executor to use AI to locate DOM elements when all standard selectors fail, so that tests pass even when elements have non-standard markup.

#### Acceptance Criteria

1. WHEN standard selector strategies (text, role, placeholder, label, aria-label) all fail to find an element and the AI_Layer is available, THE Executor SHALL invoke the `aiElementResolver.resolveElement` function with the page, element description, and AI_Layer.
2. WHEN `aiElementResolver` returns a valid CSS selector, THE Executor SHALL attempt to locate and interact with the element using that selector.
3. IF `aiElementResolver` returns null or the returned selector does not match any element on the page, THEN THE Executor SHALL report the element as not found.
4. THE Executor SHALL pass the AI_Layer (non-null) to `resolveElement` only when `config.ai.enabled` is `true`.

### Requirement 4: AI Value Inference Fallback

**User Story:** As a QA engineer, I want the Executor to ask AI to generate concrete test values when test data contains vague or example placeholders, so that form fields receive realistic data.

#### Acceptance Criteria

1. WHEN a test data value matches a vague pattern (contains "valid", "e.g.", "example", "any", "sample", "random", or placeholder patterns like "XXXXX"), THE Executor SHALL send the field key, vague value, page URL, and DOM_Snapshot to the AI_Layer for value inference.
2. WHEN the AI_Layer returns a concrete value, THE Executor SHALL use that value to fill the form field instead of the original vague placeholder.
3. IF the AI_Layer returns an empty response or fails, THEN THE Executor SHALL use the original vague value as-is.
4. THE Executor SHALL log each AI value inference including the field key, original value, and AI-generated replacement.

### Requirement 5: AI Navigation Decision Fallback

**User Story:** As a QA engineer, I want the Executor to ask AI to determine the correct navigation URL when algorithmic resolution fails, so that navigation steps succeed for ambiguous destinations.

#### Acceptance Criteria

1. WHEN `extractStartUrl` returns null or an empty string and the AI_Layer is available, THE Executor SHALL send the test case preconditions, title, step description, page URL, and DOM_Snapshot to the AI_Layer for URL inference.
2. WHEN `resolveNavigationUrl` cannot produce a valid URL from a navigate step target (target is not a path or full URL) and the AI_Layer is available, THE Executor SHALL send the navigation target, current page URL, and DOM_Snapshot to the AI_Layer for route suggestion.
3. WHEN the AI_Layer returns a URL string starting with `/` or `http`, THE Executor SHALL use that URL for navigation.
4. IF the AI_Layer returns an empty response, a non-URL string, or fails, THEN THE Executor SHALL skip the navigation step and log the failure.

### Requirement 6: AI Expected Result Evaluation Fallback

**User Story:** As a QA engineer, I want the Executor to ask AI to semantically evaluate whether the page state matches the expected outcome when text-matching logic fails, so that tests with subjective or paraphrased expectations can still pass.

#### Acceptance Criteria

1. WHEN `evaluateExpectedResult` determines the expected result text is not found on the page (returns `passed: false`) and the AI_Layer is available, THE Executor SHALL send the expected result text, the visible page body text (truncated to 2000 characters), the current page URL, and any alert/toast text to the AI_Layer for semantic evaluation.
2. WHEN the AI_Layer returns a structured response indicating the page state semantically matches the expected outcome (with a boolean `matches` field set to `true`), THE Executor SHALL override the evaluation to `passed: true` with a reason indicating AI semantic match.
3. IF the AI_Layer returns `matches: false` or fails to respond, THEN THE Executor SHALL keep the original `passed: false` evaluation result.
4. THE Executor SHALL log the AI semantic evaluation decision including whether AI overrode the algorithmic result.

### Requirement 7: AI Error Recovery with Auto-Retry

**User Story:** As a QA engineer, I want the Executor to ask AI to suggest a corrective action when a step fails, then auto-retry once, so that transient or resolvable failures are recovered automatically.

#### Acceptance Criteria

1. WHEN a step execution throws an error and the AI_Layer is available, THE Executor SHALL send the error message, the failed step's action and target, the current page URL, and a DOM_Snapshot to the AI_Layer for error recovery analysis.
2. WHEN the AI_Layer returns a corrective action (a modified step with action, target, and optional value), THE Executor SHALL retry the step once using the AI-suggested corrective action.
3. WHEN the retry succeeds, THE Executor SHALL mark the step as `passed` and log that AI recovery was used.
4. WHEN the retry fails, THE Executor SHALL mark the step as `failed` with the original error and log that AI recovery was attempted but unsuccessful.
5. THE Executor SHALL attempt AI error recovery at most once per failed step.
6. IF the AI_Layer returns an empty response or fails to provide a corrective action, THEN THE Executor SHALL keep the step marked as failed without retrying.

### Requirement 8: AI Context Payload

**User Story:** As a QA engineer, I want each AI fallback call to receive a consistent, bounded context payload, so that AI responses are grounded in the actual page state without exceeding prompt size limits.

#### Acceptance Criteria

1. THE Executor SHALL include in every AI fallback prompt: the current page URL, the step description or query, and a DOM_Snapshot of up to 100 visible elements.
2. THE Executor SHALL capture the DOM_Snapshot using the existing `takeSnapshot` function from `aiElementResolver.js`.
3. THE Executor SHALL limit the total AI prompt payload to 4000 characters (matching the `maxPromptChars` config default), truncating the DOM_Snapshot if necessary.
4. THE Executor SHALL exclude screenshot data from all AI fallback prompts.

### Requirement 9: Single Feature Toggle

**User Story:** As a QA engineer, I want a single `ai.enabled` switch to control all six AI fallback points, so that I can enable or disable AI assistance globally without per-point configuration.

#### Acceptance Criteria

1. WHEN `config.ai.enabled` is `true`, THE Pipeline SHALL activate all six AI fallback points (step interpretation, element resolution, value inference, navigation decisions, expected result evaluation, error recovery).
2. WHEN `config.ai.enabled` is `false`, THE Executor SHALL skip all AI fallback calls and rely solely on algorithmic logic at every decision point.
3. THE Executor SHALL not expose per-fallback-point toggle configuration for these six UI test AI features.

### Requirement 10: Synchronous Inline Execution

**User Story:** As a QA engineer, I want AI fallback calls to execute synchronously inline with the test step, so that the step waits for the AI response before proceeding.

#### Acceptance Criteria

1. THE Executor SHALL await each AI_Layer call inline within the step execution flow, blocking the step until the AI response is received or the call times out.
2. WHEN an AI_Layer call exceeds the configured `ai.timeout` duration (default 30000ms), THE Executor SHALL treat the call as failed and proceed with the non-AI fallback behavior.
3. THE Executor SHALL not execute AI fallback calls in parallel with step actions or other AI calls.
