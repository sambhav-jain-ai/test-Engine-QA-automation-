# Implementation Plan: AI Test Intelligence

## Overview

Integrate the AI layer as a synchronous inline fallback at six decision points within `uiTestExecutor.js`. A new module `src/codegen/aiTestAssistant.js` encapsulates all AI prompt construction and response parsing. The pipeline (`classifiedPipeline.js`) is updated to pass a real `aiLayer` instance when `config.ai.enabled` is true. Element resolution (the 6th fallback point) already exists in `aiElementResolver.js`.

## Tasks

- [x] 1. Create `src/codegen/aiTestAssistant.js` — core AI fallback module
  - [x] 1.1 Implement `isVagueValue` and `buildBoundedPrompt` utility functions
    - Create `src/codegen/aiTestAssistant.js` with CommonJS exports
    - Implement `isVagueValue(value)` using the regex patterns from the design (valid, e.g., example, any, sample, random, XXXXX+, {…}, <…>)
    - Implement `buildBoundedPrompt(parts, maxChars)` that assembles role + task + pageUrl + description + snapshot into a string, truncating snapshot elements from the end if the total exceeds `maxChars`
    - _Requirements: 8.1, 8.3, 4.1_

  - [x] 1.2 Implement `interpretStep` function
    - Accept `(aiLayer, context, rawStepText, config)` parameters
    - Build a bounded prompt asking the AI to return JSON `{ action, target, value }` where action is one of the 10 valid types
    - Call `aiLayer.provider.complete(prompt, opts)` with `Promise.race` timeout from `config.ai.timeout`
    - Parse and validate the response: reject unknown actions, empty targets
    - Return `InterpretedAction` or `null` on failure
    - _Requirements: 2.1, 2.2, 2.3, 10.1, 10.2_

  - [x] 1.3 Implement `inferValue` function
    - Accept `(aiLayer, context, fieldKey, vagueValue, config)` parameters
    - Build a bounded prompt asking the AI to return JSON `{ value: "concrete_value" }` given field context and DOM snapshot
    - Call provider with timeout, parse response, return string or null
    - _Requirements: 4.1, 4.2, 4.3_

  - [x] 1.4 Implement `inferNavigationUrl` function
    - Accept `(aiLayer, context, navigationTarget, testCase, config)` parameters
    - Build a bounded prompt including test case preconditions and title
    - Call provider with timeout, parse response expecting `{ url: "/path" }`
    - Validate returned URL starts with `/` or `http`, return string or null
    - _Requirements: 5.1, 5.2, 5.3, 5.4_

  - [x] 1.5 Implement `evaluateSemantic` function
    - Accept `(aiLayer, expectedText, bodyText, pageUrl, alertText, config)` parameters
    - Build a bounded prompt with page body text (truncated to 2000 chars), expected text, URL, and alert text
    - Call provider with timeout, parse response expecting `{ matches: boolean, reason: string }`
    - Return structured result or null on failure
    - _Requirements: 6.1, 6.2, 6.3_

  - [x] 1.6 Implement `suggestRecovery` function
    - Accept `(aiLayer, context, failedStep, errorMessage, config)` parameters
    - Build a bounded prompt with the error message, failed step details, and DOM snapshot
    - Call provider with timeout, parse response expecting `{ action, target, value }`
    - Validate action is in the valid set, return `InterpretedAction` or null
    - _Requirements: 7.1, 7.2, 7.6_

  - [ ]* 1.7 Write unit tests for `isVagueValue`
    - Test with values containing "valid", "e.g.", "XXXXX", "{placeholder}", "<user>"
    - Test with values that should NOT match: "validate", "example.com" as a URL, "randomly"
    - _Requirements: 4.1_

  - [ ]* 1.8 Write unit tests for `buildBoundedPrompt`
    - Test that output length ≤ maxChars for various snapshot sizes
    - Test that truncation removes snapshot elements from the end
    - Test that role, task, pageUrl, and description are always present
    - _Requirements: 8.3_

  - [ ]* 1.9 Write unit tests for response parsers (interpretStep, inferValue, inferNavigationUrl, evaluateSemantic, suggestRecovery)
    - Test valid JSON responses are parsed correctly
    - Test malformed/empty/non-JSON responses return null
    - Test invalid action types return null for interpretStep
    - Test URL validation for inferNavigationUrl (rejects non-URL strings)
    - _Requirements: 2.2, 2.3, 5.3, 5.4_

- [x] 2. Checkpoint — Verify `aiTestAssistant.js` module
  - Ensure all tests pass, ask the user if questions arise.

- [x] 3. Wire AI layer in `classifiedPipeline.js`
  - [x] 3.1 Conditionally create and pass `aiLayer` to `executeUiTest`
    - Import `createAiLayer` from `../ai/aiLayer`
    - At the top of `runClassifiedPipeline`, create `const aiLayer = (config.ai && config.ai.enabled === true) ? createAiLayer(config) : null`
    - Replace `aiLayer: null` on the `executeUiTest` call with the created `aiLayer` variable
    - Ensure the same `aiLayer` instance is reused across all UI test executions within one pipeline run
    - _Requirements: 1.1, 1.2, 1.3, 9.1, 9.2_

  - [ ]* 3.2 Write unit test for pipeline AI layer wiring
    - Mock `createAiLayer` and verify it is called when `config.ai.enabled` is `true`
    - Verify `null` is passed when `config.ai.enabled` is `false` or `ai` block absent
    - Verify the same instance is passed to multiple `executeUiTest` calls
    - _Requirements: 1.1, 1.2, 1.3_

- [x] 4. Integrate AI step interpretation fallback in `uiTestExecutor.js`
  - [x] 4.1 Add AI fallback to `executeAction` for unknown steps
    - Import `interpretStep` from `./aiTestAssistant`
    - In the `default` case of `executeAction`, before calling `executeUnknownStep`, check `if (aiLayer)`
    - Take a DOM snapshot via `takeSnapshot(page)` from `aiElementResolver.js`
    - Call `interpretStep(aiLayer, { pageUrl: page.url(), description: step.raw, snapshot }, step.raw, config)`
    - If a valid action is returned, dispatch it via a recursive call to `executeAction` with the interpreted step
    - If null is returned, fall through to `executeUnknownStep` as before
    - Log the AI interpretation result
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 8.1, 8.2_

  - [ ]* 4.2 Write unit test for AI step interpretation integration
    - Mock `aiLayer` and `aiTestAssistant.interpretStep` to return a valid action
    - Verify the interpreted action is dispatched
    - Mock a null return and verify `executeUnknownStep` is still called
    - _Requirements: 2.2, 2.3_

- [x] 5. Integrate AI value inference fallback in `uiTestExecutor.js`
  - [x] 5.1 Add vague value detection and AI inference to form fill logic
    - Import `isVagueValue` and `inferValue` from `./aiTestAssistant`
    - In `fillTestData` and in the `fill` case of `executeAction`, check if the resolved value `isVagueValue(value)`
    - If vague and `aiLayer` is available, take snapshot, call `inferValue(aiLayer, context, fieldKey, value, config)`
    - If AI returns a concrete value, use it instead of the original vague placeholder
    - If AI returns null, use the original value as-is
    - Log each AI value inference (field key, original, replacement)
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 8.2_

  - [ ]* 5.2 Write unit test for AI value inference integration
    - Mock `isVagueValue` returning true for "valid email"
    - Mock `inferValue` returning "john@example.com"
    - Verify the inferred value is used for the fill
    - _Requirements: 4.2, 4.3_

- [x] 6. Integrate AI navigation decision fallback in `uiTestExecutor.js`
  - [x] 6.1 Add AI navigation URL inference
    - Import `inferNavigationUrl` from `./aiTestAssistant`
    - In `extractStartUrl`: if it returns null/empty and `aiLayer` is available, call `inferNavigationUrl` with the test case context
    - In the `navigate` case of `executeAction`: if `resolveNavigationUrl` returns a non-URL/unresolvable target and `aiLayer` is available, call `inferNavigationUrl`
    - Validate the AI URL (must start with `/` or `http`), use it or skip and log failure
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 8.2_

  - [ ]* 6.2 Write unit test for AI navigation integration
    - Mock `inferNavigationUrl` returning `/dashboard`
    - Verify `page.goto` is called with the resolved URL
    - Mock null return and verify navigation is skipped with log
    - _Requirements: 5.3, 5.4_

- [x] 7. Integrate AI expected result evaluation fallback in `uiTestExecutor.js`
  - [x] 7.1 Add semantic evaluation after algorithmic evaluation fails
    - Import `evaluateSemantic` from `./aiTestAssistant`
    - After `evaluateExpectedResult` returns `{ passed: false }`, check if `aiLayer` is available
    - Get page body text (truncated to 2000 chars), current URL, and alert/toast text
    - Call `evaluateSemantic(aiLayer, expectedResult, bodyText, pageUrl, alertText, config)`
    - If AI returns `{ matches: true, reason }`, override to `passed: true` with AI reason
    - If AI returns `matches: false` or null, keep original `passed: false`
    - Log the AI semantic evaluation decision
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 8.2_

  - [ ]* 7.2 Write unit test for AI semantic evaluation integration
    - Mock `evaluateSemantic` returning `{ matches: true, reason: "..." }`
    - Verify the test result is overridden to passed
    - Mock returning `{ matches: false }` and verify original failure is preserved
    - _Requirements: 6.2, 6.3_

- [x] 8. Checkpoint — Verify all fallback integrations
  - Ensure all tests pass, ask the user if questions arise.

- [x] 9. Integrate AI error recovery with single-retry in `uiTestExecutor.js`
  - [x] 9.1 Add error recovery logic to the step execution catch block
    - Import `suggestRecovery` from `./aiTestAssistant`
    - Import `_takeSnapshot as takeSnapshot` from `./aiElementResolver`
    - In the `catch` block of the step execution loop (after `stepResult.status = 'failed'`), check if `aiLayer` is available and `recoveryAttempted` flag is false for this step
    - Set `recoveryAttempted = true` for the current step
    - Take a DOM snapshot, call `suggestRecovery(aiLayer, context, failedStep, err.message, config)`
    - If AI returns a corrective action, retry the step once with the suggested action
    - If retry succeeds: override `stepResult.status = 'passed'`, clear failure, log AI recovery success
    - If retry fails: keep `stepResult.status = 'failed'` with the **original** error, log that recovery was attempted but unsuccessful
    - If AI returns null: keep the step marked as failed without retry
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 10.3_

  - [ ]* 9.2 Write unit test for error recovery integration
    - Mock `suggestRecovery` returning a corrective action
    - Verify the step is retried once
    - Verify `recoveryAttempted` flag prevents a second recovery call
    - Verify the original error is preserved on retry failure
    - _Requirements: 7.3, 7.4, 7.5_

- [x] 10. Checkpoint — Verify error recovery and full integration
  - Ensure all tests pass, ask the user if questions arise.

- [ ]* 11. Write property-based tests
  - [ ]* 11.1 Property test: Prompt size bounded
    - **Property 2: Prompt size bounded**
    - Generate random snapshots (0–100 elements, arbitrarily long text), call `buildBoundedPrompt`, verify output length ≤ maxChars
    - **Validates: Requirements 8.3**

  - [ ]* 11.2 Property test: Vague value detection
    - **Property 5: Vague value detection**
    - Generate strings containing known vague patterns, verify `isVagueValue` returns true
    - Generate strings without vague patterns, verify returns false
    - **Validates: Requirements 4.1**

  - [ ]* 11.3 Property test: Navigation URL validation
    - **Property 6: Navigation URL validation**
    - Generate random AI responses: those starting with `/` or `http` should be accepted; all others rejected
    - **Validates: Requirements 5.3, 5.4**

  - [ ]* 11.4 Property test: Feature toggle kill switch
    - **Property 8: Feature toggle kill switch**
    - Run with `config.ai.enabled = false`, verify zero AI provider calls across all fallback types
    - Use a spy on `provider.complete` and execute steps that would trigger all 6 fallback points
    - **Validates: Requirements 9.2**

  - [ ]* 11.5 Property test: Single recovery attempt per step
    - **Property 7: Single recovery attempt per step**
    - Mock a step that always fails, verify only one recovery call is made regardless of execution
    - **Validates: Requirements 7.5**

- [x] 12. Final checkpoint — Full integration verification
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design
- Unit tests validate specific examples and edge cases
- The implementation language is JavaScript (CommonJS, Node.js) matching the existing codebase
- Test runner is vitest — all test files should use `import { describe, it, expect } from 'vitest'` or CommonJS equivalent
- Element resolution (Requirement 3) is already implemented in `aiElementResolver.js` — only the pipeline wiring to pass a real `aiLayer` is needed

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4", "1.5", "1.6"] },
    { "id": 2, "tasks": ["1.7", "1.8", "1.9", "3.1"] },
    { "id": 3, "tasks": ["3.2", "4.1"] },
    { "id": 4, "tasks": ["4.2", "5.1", "6.1"] },
    { "id": 5, "tasks": ["5.2", "6.2", "7.1"] },
    { "id": 6, "tasks": ["7.2", "9.1"] },
    { "id": 7, "tasks": ["9.2", "11.1", "11.2", "11.3"] },
    { "id": 8, "tasks": ["11.4", "11.5"] }
  ]
}
```
