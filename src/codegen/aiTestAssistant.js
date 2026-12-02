'use strict';

/**
 * aiTestAssistant.js — AI Test Intelligence Fallback Module
 * ──────────────────────────────────────────────────────────
 * Encapsulates all AI fallback logic for the UI test executor.
 * Provides prompt construction, response parsing, and utility
 * functions for the six AI fallback decision points.
 *
 * Validates: Requirements 2, 4, 5, 6, 7, 8
 */

// ─── Vague Value Detection ────────────────────────────────────────────────────

/**
 * Patterns that indicate a test data value is a vague placeholder
 * rather than a concrete test value.
 * @type {RegExp[]}
 */
const VAGUE_PATTERNS = [
  /\bvalid\b/i,
  /\be\.?g\.?\b/i,
  /\bexample\b/i,
  /\bany\b/i,
  /\bsample\b/i,
  /\brandom\b/i,
  /X{3,}/,
  /\{.+\}/,
  /<.+>/
];

/**
 * Detect whether a test data value is vague/placeholder.
 * Returns true if the value matches any of the known vague patterns.
 *
 * @param {string} value - The test data value to check
 * @returns {boolean} True if the value matches a vague pattern
 *
 * Validates: Requirements 4.1
 */
function isVagueValue(value) {
  if (!value || typeof value !== 'string') return false;
  return VAGUE_PATTERNS.some(pattern => pattern.test(value));
}

// ─── Bounded Prompt Builder ───────────────────────────────────────────────────

/** Default maximum prompt character length */
const DEFAULT_MAX_CHARS = 4000;

/**
 * Format a single DOM element descriptor into a readable line for the prompt.
 *
 * @param {object} el - Element descriptor { tag, id, class, role, text, ariaLabel, placeholder, name, type }
 * @param {number} index - Element index in the snapshot
 * @returns {string} Formatted element line
 */
function formatSnapshotElement(el, index) {
  const parts = [`[${index}] <${el.tag}>`];
  if (el.id) parts.push(`id="${el.id}"`);
  if (el.role) parts.push(`role="${el.role}"`);
  if (el.ariaLabel) parts.push(`aria-label="${el.ariaLabel}"`);
  if (el.placeholder) parts.push(`placeholder="${el.placeholder}"`);
  if (el.name) parts.push(`name="${el.name}"`);
  if (el.type) parts.push(`type="${el.type}"`);
  if (el.text) parts.push(`text="${el.text}"`);
  return parts.join(' ');
}

/**
 * Build a bounded prompt string from parts, truncating snapshot if needed.
 * Assembles: role instruction + Page URL + Task description + DOM Snapshot.
 *
 * Truncation strategy (applied when total exceeds maxChars):
 * 1. Remove snapshot elements from the end
 * 2. If still over, truncate description to 200 chars
 *
 * @param {object} parts - Prompt components
 * @param {string} parts.role - Role instruction text
 * @param {string} parts.task - Task instruction text
 * @param {string} parts.pageUrl - Current page URL
 * @param {string} parts.description - Step description or query text
 * @param {Array<object>} parts.snapshot - DOM snapshot array of element descriptors
 * @param {number} [maxChars] - Maximum total prompt length (default 4000)
 * @returns {string} Assembled prompt string within the character limit
 *
 * Validates: Requirements 8.1, 8.3
 */
function buildBoundedPrompt(parts, maxChars) {
  const limit = (typeof maxChars === 'number' && maxChars > 0) ? maxChars : DEFAULT_MAX_CHARS;

  const role = parts.role || '';
  const task = parts.task || '';
  const pageUrl = parts.pageUrl || '';
  const description = parts.description || '';
  const snapshot = Array.isArray(parts.snapshot) ? parts.snapshot : [];

  // Build the fixed header (role + page URL + task description)
  const header = buildHeader(role, task, pageUrl, description);

  // If header alone exceeds limit, truncate description and return without snapshot
  if (header.length >= limit) {
    const truncatedDesc = description.slice(0, 200);
    const truncatedHeader = buildHeader(role, task, pageUrl, truncatedDesc);
    return truncatedHeader.slice(0, limit);
  }

  // Format all snapshot elements
  const snapshotLines = snapshot.map((el, i) => formatSnapshotElement(el, i));

  // Calculate available space for snapshot
  const snapshotSectionPrefix = '\n\nPage Elements (DOM Snapshot):\n';
  const availableForSnapshot = limit - header.length - snapshotSectionPrefix.length;

  if (availableForSnapshot <= 0 || snapshotLines.length === 0) {
    // No room for snapshot or no snapshot provided
    if (snapshotLines.length === 0) {
      return header;
    }
    // Try with truncated description
    const truncatedDesc = description.slice(0, 200);
    const truncatedHeader = buildHeader(role, task, pageUrl, truncatedDesc);
    const remainingSpace = limit - truncatedHeader.length - snapshotSectionPrefix.length;
    if (remainingSpace <= 0) {
      return truncatedHeader.slice(0, limit);
    }
    return assembleWithTruncatedSnapshot(truncatedHeader, snapshotSectionPrefix, snapshotLines, remainingSpace);
  }

  // Try fitting as many snapshot elements as possible
  const result = assembleWithTruncatedSnapshot(header, snapshotSectionPrefix, snapshotLines, availableForSnapshot);

  // If result still exceeds (shouldn't happen with correct logic), final safety truncation
  if (result.length > limit) {
    // Truncate description to 200 chars and retry
    const truncatedDesc = description.slice(0, 200);
    const truncatedHeader = buildHeader(role, task, pageUrl, truncatedDesc);
    const remainingSpace = limit - truncatedHeader.length - snapshotSectionPrefix.length;
    if (remainingSpace <= 0) {
      return truncatedHeader.slice(0, limit);
    }
    return assembleWithTruncatedSnapshot(truncatedHeader, snapshotSectionPrefix, snapshotLines, remainingSpace);
  }

  return result;
}

/**
 * Build the header portion of the prompt (role + URL + task description).
 *
 * @param {string} role - Role instruction
 * @param {string} task - Task instruction
 * @param {string} pageUrl - Current page URL
 * @param {string} description - Step description
 * @returns {string} Formatted header string
 */
function buildHeader(role, task, pageUrl, description) {
  const lines = [];
  if (role) lines.push(role);
  if (task) lines.push('');  // blank line separator
  if (task) lines.push(task);
  lines.push('');
  lines.push(`Page URL: ${pageUrl}`);
  lines.push(`Task: ${description}`);
  return lines.join('\n');
}

/**
 * Assemble the final prompt with as many snapshot elements as fit within the budget.
 * Removes elements from the end when space is insufficient.
 *
 * @param {string} header - The fixed header portion
 * @param {string} sectionPrefix - The snapshot section prefix text
 * @param {string[]} snapshotLines - Array of formatted snapshot element lines
 * @param {number} availableChars - Maximum chars available for snapshot content
 * @returns {string} Assembled prompt
 */
function assembleWithTruncatedSnapshot(header, sectionPrefix, snapshotLines, availableChars) {
  if (availableChars <= 0 || snapshotLines.length === 0) {
    return header;
  }

  // Add lines from the beginning until we run out of space
  const includedLines = [];
  let currentLength = 0;

  for (let i = 0; i < snapshotLines.length; i++) {
    const lineLength = snapshotLines[i].length + (i > 0 ? 1 : 0); // +1 for \n separator between lines
    if (currentLength + lineLength > availableChars) {
      break;
    }
    includedLines.push(snapshotLines[i]);
    currentLength += lineLength;
  }

  if (includedLines.length === 0) {
    return header;
  }

  return header + sectionPrefix + includedLines.join('\n');
}

// ─── Valid Actions ─────────────────────────────────────────────────────────────

/**
 * The set of valid action types that AI can return for step interpretation.
 * @type {Set<string>}
 */
const VALID_ACTIONS = new Set([
  'click', 'fill', 'select', 'navigate', 'upload',
  'hover', 'scroll', 'wait', 'verify', 'press'
]);

// ─── Step Interpretation ──────────────────────────────────────────────────────

/** Default AI call timeout in milliseconds */
const DEFAULT_TIMEOUT = 30000;

/**
 * Interpret an unknown step using AI.
 * Builds a bounded prompt, calls the AI provider with a timeout,
 * and parses/validates the response.
 *
 * @param {Object} aiLayer - AI layer instance with provider.complete()
 * @param {Object} context - Page context { pageUrl, description, snapshot }
 * @param {string} rawStepText - The unparsed step text
 * @param {Object} config - Suite config (for ai.maxPromptChars, ai.timeout)
 * @returns {Promise<InterpretedAction|null>} Interpreted action or null on failure
 *
 * Validates: Requirements 2.1, 2.2, 2.3, 10.1, 10.2
 */
async function interpretStep(aiLayer, context, rawStepText, config) {
  if (!aiLayer || !aiLayer.provider) return null;

  const aiConfig = config && config.ai || {};
  const maxChars = aiConfig.maxPromptChars || DEFAULT_MAX_CHARS;
  const timeout = aiConfig.timeout || DEFAULT_TIMEOUT;

  // Build the prompt using the bounded prompt builder
  const prompt = buildBoundedPrompt({
    role: 'You are a UI test step interpreter. Given a natural-language test step and the current page state, determine the action to perform.',
    task: `Interpret the following test step and return a JSON object with exactly these fields:
{ "action": "<one of: click, fill, select, navigate, upload, hover, scroll, wait, verify, press>", "target": "<element description or selector>", "value": "<value if applicable, or null>" }

Only respond with valid JSON. Do not include any explanation.

Step to interpret: "${rawStepText}"`,
    pageUrl: context.pageUrl || '',
    description: context.description || rawStepText,
    snapshot: context.snapshot || []
  }, maxChars);

  try {
    // Call AI with Promise.race timeout (Requirement 10.2)
    const resultPromise = aiLayer.provider.complete(prompt, { temperature: 0.2 });
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('AI timeout')), timeout)
    );

    const result = await Promise.race([resultPromise, timeoutPromise]);

    // Parse the response — extract text from provider response object
    const responseText = extractResponseText(result);
    return parseInterpretStepResponse(responseText);
  } catch (err) {
    // Timeout or provider error — return null to fall back to heuristic
    return null;
  }
}

/**
 * Parse and validate the AI response for step interpretation.
 * Rejects unknown actions and empty targets.
 *
 * @param {string} responseText - Raw text response from the AI provider
 * @returns {InterpretedAction|null} Parsed action or null if invalid
 */
function parseInterpretStepResponse(responseText) {
  if (!responseText || typeof responseText !== 'string') return null;

  try {
    // Try to extract JSON from the response (handle cases where AI wraps in markdown code blocks)
    const jsonStr = extractJsonString(responseText);
    if (!jsonStr) return null;

    const parsed = JSON.parse(jsonStr);

    // Validate action is one of the valid types
    if (!parsed || typeof parsed.action !== 'string') return null;
    const action = parsed.action.toLowerCase().trim();
    if (!VALID_ACTIONS.has(action)) return null;

    // Validate target is non-empty
    if (!parsed.target || typeof parsed.target !== 'string' || parsed.target.trim() === '') return null;

    return {
      action,
      target: parsed.target.trim(),
      value: (parsed.value != null && typeof parsed.value === 'string' && parsed.value.trim() !== '')
        ? parsed.value.trim()
        : null
    };
  } catch (err) {
    return null;
  }
}

/**
 * Extract the text content from a provider response.
 * The provider.complete() returns { text, provider, success, error } — not a raw string.
 * This function normalizes both response shapes (object and string) for downstream parsers.
 *
 * @param {string|object} response - Raw AI response (string or provider response object)
 * @returns {string|null} The text content, or null if unavailable
 */
function extractResponseText(response) {
  if (!response) return null;
  // If it's already a string, return it directly (mock/test scenarios)
  if (typeof response === 'string') return response;
  // Provider response object: { text, success, error, provider }
  if (typeof response === 'object') {
    if (response.text && typeof response.text === 'string') return response.text;
    // If success is false and there's no text, return null
    return null;
  }
  return null;
}

/**
 * Extract a JSON string from AI response text.
 * Handles responses that may be wrapped in markdown code blocks or contain extra text.
 *
 * @param {string} text - Raw AI response text
 * @returns {string|null} Extracted JSON string or null
 */
function extractJsonString(text) {
  if (!text || typeof text !== 'string') return null;

  const trimmed = text.trim();

  // Try direct parse first
  if (trimmed.startsWith('{')) {
    // Find the matching closing brace
    let braceCount = 0;
    for (let i = 0; i < trimmed.length; i++) {
      if (trimmed[i] === '{') braceCount++;
      if (trimmed[i] === '}') braceCount--;
      if (braceCount === 0) {
        return trimmed.slice(0, i + 1);
      }
    }
  }

  // Try extracting from markdown code blocks
  const codeBlockMatch = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  if (codeBlockMatch && codeBlockMatch[1]) {
    return codeBlockMatch[1].trim();
  }

  // Try finding JSON object anywhere in the text
  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    return jsonMatch[0];
  }

  return null;
}

// ─── Value Inference ──────────────────────────────────────────────────────────

/**
 * Infer a concrete value for a vague test data placeholder using AI.
 *
 * Builds a bounded prompt that provides the field name/label, the vague placeholder,
 * the page URL, and the DOM snapshot so the AI can generate a realistic concrete
 * test value appropriate for the field's context.
 *
 * @param {Object} aiLayer - AI layer instance with `provider.complete(prompt, opts)`
 * @param {Object} context - Page context
 * @param {string} context.pageUrl - Current page URL
 * @param {string} context.description - Step description or query text
 * @param {Array<Object>} context.snapshot - DOM snapshot (up to 100 elements)
 * @param {string} fieldKey - Form field name/label
 * @param {string} vagueValue - The vague placeholder value (e.g. "valid email", "any name")
 * @param {Object} config - Suite config
 * @returns {Promise<string|null>} Concrete value or null on failure/timeout
 *
 * Validates: Requirements 4.1, 4.2, 4.3
 */
async function inferValue(aiLayer, context, fieldKey, vagueValue, config) {
  if (!aiLayer || !aiLayer.provider) return null;

  const aiConfig = config && config.ai || {};
  const maxChars = aiConfig.maxPromptChars || DEFAULT_MAX_CHARS;
  const timeout = aiConfig.timeout || DEFAULT_TIMEOUT;

  // Build the prompt using the bounded prompt builder
  const prompt = buildBoundedPrompt({
    role: 'You are a QA test data generation assistant. Generate a concrete, realistic test value for a form field based on the field name/label and the surrounding form context visible in the DOM snapshot.',
    task: `Generate a concrete test value for the form field described below. The current value "${vagueValue}" is a vague placeholder and needs to be replaced with a realistic value.\n\nField: "${fieldKey}"\nPlaceholder value: "${vagueValue}"\n\nRespond with ONLY valid JSON: { "value": "concrete_value" }`,
    pageUrl: context.pageUrl || '',
    description: context.description || '',
    snapshot: context.snapshot || []
  }, maxChars);

  try {
    // Call AI with Promise.race timeout (Requirement 10.2)
    const resultPromise = aiLayer.provider.complete(prompt, { temperature: 0.3 });
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('AI timeout')), timeout)
    );

    const result = await Promise.race([resultPromise, timeoutPromise]);

    // Parse the response — extract text from provider response object
    const responseText = extractResponseText(result);
    return parseInferValueResponse(responseText);
  } catch (err) {
    // Timeout or provider error — return null to fall back to original value
    return null;
  }
}

/**
 * Parse and validate the AI response for value inference.
 * Expects a JSON object with a non-empty `value` string field.
 *
 * @param {string} responseText - Raw text response from the AI provider
 * @returns {string|null} The inferred concrete value, or null if invalid
 */
function parseInferValueResponse(responseText) {
  if (!responseText || typeof responseText !== 'string') return null;

  try {
    const jsonStr = extractJsonString(responseText);
    if (!jsonStr) return null;

    const parsed = JSON.parse(jsonStr);

    // Validate that value is a non-empty string
    if (parsed && typeof parsed.value === 'string' && parsed.value.trim().length > 0) {
      return parsed.value.trim();
    }

    return null;
  } catch (err) {
    return null;
  }
}

// ─── Semantic Evaluation ──────────────────────────────────────────────────────

/** Maximum body text length for semantic evaluation prompts */
const BODY_TEXT_MAX_CHARS = 2000;

/**
 * Semantically evaluate whether the page state matches the expected outcome.
 * Builds a prompt with the expected text, visible page body (truncated to 2000 chars),
 * current URL, and any alert/toast text, then asks the AI to determine semantic equivalence.
 *
 * @param {Object} aiLayer - AI layer instance with provider.complete()
 * @param {string} expectedText - Expected result text from the test case
 * @param {string} bodyText - Visible page body text
 * @param {string} pageUrl - Current page URL
 * @param {string} alertText - Toast/alert text if any
 * @param {Object} config - Suite config (for ai.timeout)
 * @returns {Promise<{matches: boolean, reason: string}|null>} Evaluation result or null on failure
 *
 * Validates: Requirements 6.1, 6.2, 6.3
 */
async function evaluateSemantic(aiLayer, expectedText, bodyText, pageUrl, alertText, config) {
  if (!aiLayer || !aiLayer.provider) return null;

  const aiConfig = config && config.ai || {};
  const timeout = aiConfig.timeout || DEFAULT_TIMEOUT;

  // Truncate body text to 2000 chars
  const truncatedBody = (bodyText && typeof bodyText === 'string')
    ? bodyText.slice(0, BODY_TEXT_MAX_CHARS)
    : '';

  // Build the prompt
  const prompt = [
    'You are a QA test evaluator. Determine if the current page state SEMANTICALLY matches the expected outcome.',
    'Do not require an exact text match — assess whether the meaning and intent of the expected result is satisfied by the page content.',
    '',
    `Page URL: ${pageUrl || ''}`,
    '',
    `Expected Outcome: ${expectedText || ''}`,
    '',
    `Visible Page Content (up to 2000 chars):`,
    truncatedBody,
    '',
    `Toast/Alert Text: ${alertText || 'none'}`,
    '',
    'Respond with ONLY a JSON object in this format:',
    '{ "matches": true/false, "reason": "brief explanation" }',
    '',
    'Only respond with valid JSON. No explanation outside the JSON.'
  ].join('\n');

  try {
    // Call AI with Promise.race timeout (Requirement 10.2)
    const resultPromise = aiLayer.provider.complete(prompt, { temperature: 0.1 });
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('AI timeout')), timeout)
    );

    const result = await Promise.race([resultPromise, timeoutPromise]);

    // Parse the response — extract text from provider response object
    const responseText = extractResponseText(result);
    return parseSemanticResponse(responseText);
  } catch (err) {
    // Timeout or provider error — return null
    return null;
  }
}

/**
 * Parse and validate the AI response for semantic evaluation.
 * Expects a JSON object with { matches: boolean, reason: string }.
 *
 * @param {string} responseText - Raw text response from the AI provider
 * @returns {{matches: boolean, reason: string}|null} Parsed result or null if invalid
 */
function parseSemanticResponse(responseText) {
  if (!responseText || typeof responseText !== 'string') return null;

  try {
    const jsonStr = extractJsonString(responseText);
    if (!jsonStr) return null;

    const parsed = JSON.parse(jsonStr);

    // Validate matches is a boolean
    if (!parsed || typeof parsed.matches !== 'boolean') return null;

    // Validate reason is a string (allow empty string)
    const reason = (typeof parsed.reason === 'string') ? parsed.reason : '';

    return {
      matches: parsed.matches,
      reason
    };
  } catch (err) {
    return null;
  }
}

// ─── Navigation URL Inference ─────────────────────────────────────────────────

/**
 * Determine a navigation URL when algorithmic resolution fails.
 * Builds a bounded prompt including test case preconditions and title,
 * calls the AI provider with a timeout, and validates the response.
 *
 * @param {Object} aiLayer - AI layer instance with provider.complete()
 * @param {Object} context - Page context { pageUrl, description, snapshot }
 * @param {string} navigationTarget - The unresolved target text
 * @param {Object} testCase - Test case object { id, title, preconditions, steps, testData, expectedResult }
 * @param {Object} config - Suite config (for ai.timeout, ai.maxPromptChars)
 * @returns {Promise<string|null>} URL starting with / or http, or null
 *
 * Validates: Requirements 5.1, 5.2, 5.3, 5.4
 */
async function inferNavigationUrl(aiLayer, context, navigationTarget, testCase, config) {
  if (!aiLayer || !aiLayer.provider) return null;

  const aiConfig = config && config.ai ? config.ai : {};
  const timeout = aiConfig.timeout || DEFAULT_TIMEOUT;
  const maxChars = aiConfig.maxPromptChars || DEFAULT_MAX_CHARS;

  // Extract test case context for richer prompt
  const preconditions = (testCase && testCase.preconditions) || '';
  const title = (testCase && testCase.title) || '';
  const testId = (testCase && testCase.id) || '';
  const module = (testCase && testCase.module) || '';

  // Build a bounded prompt with navigation context
  const prompt = buildBoundedPrompt({
    role: 'You are a UI test navigation assistant. Given a test case context, determine the correct URL path the browser should navigate to. Analyze the test case ID, title, and preconditions to infer which page of the application this test belongs to.',
    task: `Determine the URL path for this test case.\n\nTest ID: ${testId}\nModule: ${module}\nTitle: ${title}\nPreconditions: ${preconditions}\nNavigation target: "${navigationTarget || ''}"\n\nReturn ONLY valid JSON: { "url": "/path" }`,
    pageUrl: (context && context.pageUrl) || '',
    description: (context && context.description) || navigationTarget || '',
    snapshot: (context && context.snapshot) || []
  }, maxChars);

  try {
    // Call AI with Promise.race timeout (Requirement 10.2)
    const resultPromise = aiLayer.provider.complete(prompt, { temperature: 0.2 });
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('AI navigation inference timed out after ' + timeout + 'ms')), timeout)
    );

    const result = await Promise.race([resultPromise, timeoutPromise]);

    // Parse the response — extract text from provider response object
    const responseText = extractResponseText(result);
    return parseNavigationUrlResponse(responseText);
  } catch (err) {
    // Timeout or provider error — return null to fall back to algorithmic logic
    return null;
  }
}

/**
 * Parse and validate the AI response for navigation URL inference.
 * Expects a JSON object with { url: "/path" } or { url: "http..." }.
 * Validates the URL starts with "/" or "http".
 *
 * @param {string} responseText - Raw text response from the AI provider
 * @returns {string|null} Valid URL string or null if invalid
 */
function parseNavigationUrlResponse(responseText) {
  if (!responseText || typeof responseText !== 'string') return null;

  try {
    const jsonStr = extractJsonString(responseText);
    if (!jsonStr) return null;

    const parsed = JSON.parse(jsonStr);

    // Validate url field is a string
    if (!parsed || typeof parsed.url !== 'string') return null;

    const url = parsed.url.trim();
    if (!url) return null;

    // Validate URL starts with "/" or "http" (Requirement 5.3)
    if (url.startsWith('/') || url.startsWith('http')) {
      return url;
    }

    // Invalid URL format — reject (Requirement 5.4)
    return null;
  } catch (err) {
    return null;
  }
}

// ─── Error Recovery ───────────────────────────────────────────────────────────

/**
 * Suggest a corrective action for a failed step using AI.
 * Builds a bounded prompt explaining what step failed and why (error message),
 * shows the current DOM state, and asks AI to suggest an alternative action
 * that might succeed (different selector, different approach, etc.).
 *
 * @param {Object} aiLayer - AI layer instance with provider.complete()
 * @param {Object} context - Page context { pageUrl, description, snapshot }
 * @param {Object} failedStep - The step that failed { action, target, value, raw }
 * @param {string} errorMessage - The error message from the failure
 * @param {Object} config - Suite config (for ai.maxPromptChars, ai.timeout)
 * @returns {Promise<InterpretedAction|null>} Corrective action or null on failure
 *
 * Validates: Requirements 7.1, 7.2, 7.6
 */
async function suggestRecovery(aiLayer, context, failedStep, errorMessage, config) {
  if (!aiLayer || !aiLayer.provider) return null;

  const aiConfig = config && config.ai || {};
  const maxChars = aiConfig.maxPromptChars || DEFAULT_MAX_CHARS;
  const timeout = aiConfig.timeout || DEFAULT_TIMEOUT;

  // Build description of the failed step for prompt context
  const failedStepDesc = [
    `Action: ${failedStep.action || 'unknown'}`,
    `Target: ${failedStep.target || 'none'}`,
    failedStep.value ? `Value: ${failedStep.value}` : null,
    `Raw step: ${failedStep.raw || ''}`
  ].filter(Boolean).join('\n');

  // Build the prompt using the bounded prompt builder
  const prompt = buildBoundedPrompt({
    role: 'You are a UI test error recovery assistant. A test step has failed. Based on the error, the failed step details, and the current page state, suggest an alternative action that might succeed.',
    task: `A test step failed with the following error:
Error: ${errorMessage}

Failed step details:
${failedStepDesc}

Analyze the error and the current DOM state. Suggest a corrective action — for example, a different selector, a different approach to the same goal, or an alternative element that achieves the same intent.

Return a JSON object with exactly these fields:
{ "action": "<one of: click, fill, select, navigate, upload, hover, scroll, wait, verify, press>", "target": "<element description or selector>", "value": "<value if applicable, or null>" }

Only respond with valid JSON. Do not include any explanation.`,
    pageUrl: context.pageUrl || '',
    description: context.description || (failedStep.raw || ''),
    snapshot: context.snapshot || []
  }, maxChars);

  try {
    // Call AI with Promise.race timeout (Requirement 10.2)
    const resultPromise = aiLayer.provider.complete(prompt, { temperature: 0.3 });
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('AI timeout')), timeout)
    );

    const result = await Promise.race([resultPromise, timeoutPromise]);

    // Parse the response — extract text from provider response object
    const responseText = extractResponseText(result);
    return parseRecoveryResponse(responseText);
  } catch (err) {
    // Timeout or provider error — return null (step stays failed)
    return null;
  }
}

/**
 * Parse and validate the AI response for error recovery.
 * Rejects unknown actions and empty targets.
 *
 * @param {string} responseText - Raw text response from the AI provider
 * @returns {InterpretedAction|null} Parsed corrective action or null if invalid
 */
function parseRecoveryResponse(responseText) {
  if (!responseText || typeof responseText !== 'string') return null;

  try {
    const jsonStr = extractJsonString(responseText);
    if (!jsonStr) return null;

    const parsed = JSON.parse(jsonStr);

    // Validate action is one of the valid types
    if (!parsed || typeof parsed.action !== 'string') return null;
    const action = parsed.action.toLowerCase().trim();
    if (!VALID_ACTIONS.has(action)) return null;

    // Validate target is non-empty
    if (!parsed.target || typeof parsed.target !== 'string' || parsed.target.trim() === '') return null;

    return {
      action,
      target: parsed.target.trim(),
      value: (parsed.value != null && typeof parsed.value === 'string' && parsed.value.trim() !== '')
        ? parsed.value.trim()
        : null
    };
  } catch (err) {
    return null;
  }
}

// ─── Module Exports ───────────────────────────────────────────────────────────

module.exports = {
  isVagueValue,
  buildBoundedPrompt,
  interpretStep,
  inferValue,
  inferNavigationUrl,
  evaluateSemantic,
  suggestRecovery,
  // Internal exports for testing
  _VAGUE_PATTERNS: VAGUE_PATTERNS,
  _VALID_ACTIONS: VALID_ACTIONS,
  _formatSnapshotElement: formatSnapshotElement,
  _buildHeader: buildHeader,
  _parseInterpretStepResponse: parseInterpretStepResponse,
  _parseInferValueResponse: parseInferValueResponse,
  _parseNavigationUrlResponse: parseNavigationUrlResponse,
  _parseSemanticResponse: parseSemanticResponse,
  _parseRecoveryResponse: parseRecoveryResponse,
  _extractJsonString: extractJsonString,
  _BODY_TEXT_MAX_CHARS: BODY_TEXT_MAX_CHARS
};
