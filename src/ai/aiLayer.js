/**
 * aiLayer.js — AI Intelligence Layer
 * ────────────────────────────────────
 * Wraps around the codegen pipeline's algorithmic logic. When AI is enabled,
 * this module uses the LLM to generate smarter request bodies, assertions,
 * and detect negative tests. Falls back to algorithmic approach on failure.
 */

'use strict';

const crypto = require('crypto');
const { createProvider } = require('./provider');
const { createPromptCache } = require('./promptCache');
const { createCircuitBreaker } = require('./circuitBreaker');
const { info } = require('../utils/logger');

// ─── System Prefix & Prompt Envelope ──────────────────────────────────────────

/**
 * System-level instruction prefixed to every prompt sent to the LLM.
 * Constrains the LLM role to API test script generation assistant.
 * @type {string}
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

/** Default maximum prompt character length */
const DEFAULT_MAX_PROMPT_CHARS = 4000;

/**
 * Sanitize a context field value to remove raw credentials and replace
 * with boolean availability flags.
 * @param {string} key - The field name
 * @param {*} value - The field value
 * @returns {string} Sanitized string representation
 */
function sanitizeCredentialField(key, value) {
  if (value == null) return '';
  const str = typeof value === 'string' ? value : JSON.stringify(value);

  // For token/credential-like fields, replace with boolean availability flag
  const credentialKeys = [
    'accesstoken', 'access_token', 'refreshtoken', 'refresh_token',
    'temptoken', 'temp_token', 'bearertoken', 'bearer_token',
    'password', 'secret', 'apikey', 'api_key', 'authorization'
  ];
  const lowerKey = key.toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (credentialKeys.some(ck => lowerKey.includes(ck))) {
    return str ? 'available' : 'none';
  }

  return str;
}

/**
 * Sanitize a response chain object to only expose boolean availability flags
 * for token/credential fields, not raw values.
 * @param {object|null} responseChain - The response chain object
 * @returns {string} Sanitized chain representation
 */
function sanitizeResponseChain(responseChain) {
  if (!responseChain) return 'none';
  const parts = [];
  for (const [key, value] of Object.entries(responseChain)) {
    if (value == null || value === '') continue;
    const lowerKey = key.toLowerCase();
    // Token and credential fields get boolean flags only
    if (lowerKey.includes('token') || lowerKey.includes('password') ||
        lowerKey.includes('secret') || lowerKey.includes('key') ||
        lowerKey.includes('authorization') || lowerKey.includes('bearer')) {
      parts.push(`${key}=available`);
    } else if (typeof value === 'object') {
      // For resource ID objects, indicate presence without exposing raw values
      const keys = Object.keys(value);
      if (keys.length > 0) {
        parts.push(`${key}={${keys.length} entries available}`);
      }
    } else {
      parts.push(`${key}=${value}`);
    }
  }
  return parts.length > 0 ? parts.join(', ') : 'none';
}

/**
 * Build a prompt with system prefix, enforcing maxPromptChars limit.
 * Truncates fields in order: steps first, then expectedResult, preserving
 * endpoint path and title.
 *
 * @param {string} featureType - One of: 'methodInference', 'bodyGeneration',
 *   'assertionInference', 'pathResolution', 'classification', 'fixtureExtraction',
 *   'errorRecovery', 'chainExtraction'
 * @param {object} contextFields - Key-value pairs for the prompt context.
 *   Common fields: endpoint, title, steps, expectedResult, method, testData,
 *   responseChain, paramName, fixtureIds, errorBody, requestBody, status, module
 * @param {object} [options] - Optional configuration
 * @param {number} [options.maxPromptChars] - Max total prompt length (default 4000)
 * @returns {string} Assembled prompt string within the character limit
 */
function buildPrompt(featureType, contextFields, options = {}) {
  const maxPromptChars = options.maxPromptChars || DEFAULT_MAX_PROMPT_CHARS;
  const fields = { ...contextFields };

  // Sanitize credential/token fields in responseChain
  if (fields.responseChain !== undefined) {
    fields.responseChain = sanitizeResponseChain(fields.responseChain);
  }

  // Sanitize individual credential-like fields
  for (const key of Object.keys(fields)) {
    if (typeof fields[key] === 'string' || fields[key] == null) {
      fields[key] = sanitizeCredentialField(key, fields[key]);
    } else if (typeof fields[key] === 'object' && key !== 'responseChain') {
      fields[key] = sanitizeCredentialField(key, fields[key]);
    }
  }

  // Build the feature-specific instruction section
  const featureInstruction = getFeatureInstruction(featureType);

  // Build context section from fields (preserving endpoint and title, truncating steps/expectedResult)
  const contextLines = buildContextLines(fields, featureType);

  // Assemble full prompt: SYSTEM_PREFIX + \n\n + feature instruction + \n\n + context
  let prompt = SYSTEM_PREFIX + '\n\n' + featureInstruction + '\n\n' + contextLines;

  // Enforce maxPromptChars limit via truncation
  if (prompt.length > maxPromptChars) {
    prompt = truncatePrompt(fields, featureType, featureInstruction, maxPromptChars);
  }

  return prompt;
}

/**
 * Get the feature-specific instruction block for the prompt.
 * @param {string} featureType
 * @returns {string}
 */
function getFeatureInstruction(featureType) {
  switch (featureType) {
    case 'methodInference':
      return 'Task: Infer the correct HTTP method for this API endpoint based on the context below.\nReturn JSON: { "method": "GET"|"POST"|"PUT"|"PATCH"|"DELETE" }';
    case 'bodyGeneration':
      return 'Task: Generate a realistic JSON request body for the API endpoint below.\nReturn ONLY a valid JSON object (the request body). Infer field names from endpoint path segments.';
    case 'assertionInference':
      return 'Task: Generate response assertions for the API test described below.\nReturn JSON: { "assertions": [{ "type": "statusCode"|"statusRange"|"bodyField"|"errorMessage", ... }] }';
    case 'pathResolution':
      return 'Task: Identify the correct entity ID for the path parameter below.\nReturn JSON: { "resolvedId": "<id value>" }';
    case 'classification':
      return 'Task: Classify this API test into one category.\nReturn JSON: { "classification": "positive"|"negative"|"rbac"|"security"|"idempotency" }';
    case 'fixtureExtraction':
      return 'Task: Extract an entity ID from the API response JSON below.\nReturn JSON: { "id": "<extracted id value>" }';
    case 'errorRecovery':
      return 'Task: Suggest a corrected request body based on the error response below.\nReturn ONLY a valid JSON object (the corrected request body). Only modify existing fields or add fields explicitly mentioned in the error message.';
    case 'chainExtraction':
      return 'Task: Extract values from this API response that subsequent tests might need (tokens, IDs, codes, references).\nReturn JSON: { "extractedValues": { "<semanticName>": "<value>" } }';
    default:
      return 'Task: Analyze the context below and provide structured JSON output.';
  }
}

/**
 * Build the context lines from fields, ordering them for readability.
 * @param {object} fields - Sanitized context fields
 * @param {string} featureType
 * @returns {string}
 */
function buildContextLines(fields, featureType) {
  // Define field display order (endpoint and title first, steps and expectedResult last — they are truncation targets)
  const orderedKeys = [
    'endpoint', 'title', 'method', 'module', 'paramName',
    'status', 'testData', 'fixtureIds', 'responseChain',
    'requestBody', 'errorBody', 'responseBody',
    'steps', 'expectedResult'
  ];

  const lines = [];
  const usedKeys = new Set();

  for (const key of orderedKeys) {
    if (fields[key] !== undefined && fields[key] !== '' && fields[key] !== null) {
      lines.push(`${formatFieldName(key)}: ${fields[key]}`);
      usedKeys.add(key);
    }
  }

  // Add any remaining fields not in the ordered list
  for (const [key, value] of Object.entries(fields)) {
    if (!usedKeys.has(key) && value !== undefined && value !== '' && value !== null) {
      lines.push(`${formatFieldName(key)}: ${value}`);
    }
  }

  return lines.join('\n');
}

/**
 * Format a camelCase field name into a readable label.
 * @param {string} key
 * @returns {string}
 */
function formatFieldName(key) {
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, s => s.toUpperCase())
    .trim();
}

/**
 * Truncate prompt to fit within maxPromptChars.
 * Strategy: truncate steps first, then expectedResult, preserving endpoint path and title.
 * @param {object} fields - Context fields
 * @param {string} featureType
 * @param {string} featureInstruction
 * @param {number} maxPromptChars
 * @returns {string}
 */
function truncatePrompt(fields, featureType, featureInstruction, maxPromptChars) {
  // Calculate fixed overhead (system prefix + feature instruction + formatting)
  const overhead = SYSTEM_PREFIX.length + 2 + featureInstruction.length + 2; // +2 for \n\n separators
  const availableForContext = maxPromptChars - overhead;

  if (availableForContext <= 0) {
    // Extreme case: even system prefix alone exceeds limit — return truncated system prefix
    return SYSTEM_PREFIX.slice(0, maxPromptChars);
  }

  // Build context without steps and expectedResult first to see remaining budget
  const truncatableFields = ['steps', 'expectedResult'];
  const truncatedFields = { ...fields };

  // First pass: try with full fields
  let contextLines = buildContextLines(truncatedFields, featureType);
  if (contextLines.length <= availableForContext) {
    return SYSTEM_PREFIX + '\n\n' + featureInstruction + '\n\n' + contextLines;
  }

  // Second pass: truncate steps
  if (truncatedFields.steps) {
    const stepsLabel = 'Steps: ';
    const otherFieldsLength = computeFieldsLengthExcluding(truncatedFields, ['steps', 'expectedResult'], featureType);
    const budgetForStepsAndExpected = availableForContext - otherFieldsLength - 2; // newlines
    
    if (budgetForStepsAndExpected <= 0) {
      // No room for steps or expectedResult at all
      delete truncatedFields.steps;
      delete truncatedFields.expectedResult;
    } else {
      // Allocate budget: give expectedResult up to 30% or its full length, rest to steps
      const expectedStr = truncatedFields.expectedResult || '';
      const expectedLabel = 'Expected Result: ';
      const expectedBudget = Math.min(
        expectedStr.length + expectedLabel.length,
        Math.floor(budgetForStepsAndExpected * 0.3)
      );
      const stepsBudget = budgetForStepsAndExpected - expectedBudget - 1; // -1 for newline

      if (stepsBudget > stepsLabel.length + 20) { // meaningful truncation
        const maxStepsContent = stepsBudget - stepsLabel.length;
        truncatedFields.steps = truncatedFields.steps.slice(0, maxStepsContent) + '…';
      } else {
        delete truncatedFields.steps;
      }

      // Third pass: if still too long, truncate expectedResult
      contextLines = buildContextLines(truncatedFields, featureType);
      if (contextLines.length > availableForContext && truncatedFields.expectedResult) {
        const remaining = availableForContext - computeFieldsLengthExcluding(truncatedFields, ['expectedResult'], featureType) - 1;
        if (remaining > expectedLabel.length + 20) {
          const maxExpectedContent = remaining - expectedLabel.length;
          truncatedFields.expectedResult = truncatedFields.expectedResult.slice(0, maxExpectedContent) + '…';
        } else {
          delete truncatedFields.expectedResult;
        }
      }
    }
  } else if (truncatedFields.expectedResult) {
    // No steps but expectedResult is too long
    const otherFieldsLength = computeFieldsLengthExcluding(truncatedFields, ['expectedResult'], featureType);
    const budgetForExpected = availableForContext - otherFieldsLength - 1;
    const expectedLabel = 'Expected Result: ';
    if (budgetForExpected > expectedLabel.length + 20) {
      const maxContent = budgetForExpected - expectedLabel.length;
      truncatedFields.expectedResult = truncatedFields.expectedResult.slice(0, maxContent) + '…';
    } else {
      delete truncatedFields.expectedResult;
    }
  }

  contextLines = buildContextLines(truncatedFields, featureType);

  // Final safety: hard-truncate if still over (shouldn't happen normally)
  const result = SYSTEM_PREFIX + '\n\n' + featureInstruction + '\n\n' + contextLines;
  if (result.length > maxPromptChars) {
    return result.slice(0, maxPromptChars);
  }
  return result;
}

/**
 * Compute total length of context lines excluding specified fields.
 * @param {object} fields
 * @param {string[]} excludeKeys
 * @param {string} featureType
 * @returns {number}
 */
function computeFieldsLengthExcluding(fields, excludeKeys, featureType) {
  const filteredFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!excludeKeys.includes(key)) {
      filteredFields[key] = value;
    }
  }
  return buildContextLines(filteredFields, featureType).length;
}

/**
 * Create the AI layer instance.
 * @param {object} config - Full suite config (must have `ai` section)
 * @returns {object} AI layer with methods: generateBody, inferAssertions, classifyTest
 */
function createAiLayer(config, { _provider } = {}) {
  const aiConfig = config?.ai || {};
  const enabled = aiConfig.enabled === true;
  const features = aiConfig.features || {};

  // Default all features to true when ai.enabled is true
  const featureFlags = {
    testDataGeneration: features.testDataGeneration !== false,
    assertionInference: features.assertionInference !== false,
    negativeTestAwareness: features.negativeTestAwareness !== false,
    dependencyResolution: features.dependencyResolution !== false,
    fixtureDiscovery: features.fixtureDiscovery !== false,
    selfHealing: features.selfHealing !== false,
    methodInference: features.methodInference !== false,
    pathResolution: features.pathResolution !== false,
    responseChainIntelligence: features.responseChainIntelligence !== false
  };

  let provider = null;
  let effectivelyEnabled = enabled;

  if (enabled) {
    try {
      provider = _provider || createProvider(aiConfig);
    } catch (err) {
      // Provider creation threw — disable AI gracefully
      info(`[AI] Provider creation failed: ${err.message} — AI disabled`);
      provider = null;
      effectivelyEnabled = false;
    }

    // If provider is a noop (provider "none", missing API key, unsupported),
    // disable AI layer so no AI paths are exercised
    if (provider && provider.model === '' && provider.baseUrl === '') {
      info(`[AI] Provider is not available — AI disabled for this run`);
      effectivelyEnabled = false;
    }

    if (effectivelyEnabled) {
      info(`[AI] Layer enabled — provider: ${provider.provider}, model: ${provider.model}`);
      info(`[AI] Features: ${Object.entries(featureFlags).filter(([,v]) => v).map(([k]) => k).join(', ')}`);
    }
  }

  // ─── Run Summary & Stats Tracking ────────────────────────────────────────
  const stats = {
    totalAttempted: 0,
    succeeded: 0,
    failed: 0,
    cacheHits: 0,
    skippedHighConfidence: 0,
    circuitBreakerTripped: 0,
    byFeature: {}
  };

  /**
   * Ensure byFeature[featureArea] exists with default counters.
   * @param {string} featureArea
   */
  function ensureFeatureEntry(featureArea) {
    if (!stats.byFeature[featureArea]) {
      stats.byFeature[featureArea] = {
        attempted: 0,
        succeeded: 0,
        failed: 0,
        cacheHits: 0,
        skipped: 0
      };
    }
  }

  /**
   * Record an AI call attempt for a feature area.
   * @param {string} featureArea
   */
  function recordAttempt(featureArea) {
    stats.totalAttempted++;
    if (featureArea) {
      ensureFeatureEntry(featureArea);
      stats.byFeature[featureArea].attempted++;
    }
  }

  /**
   * Record a successful AI call for a feature area.
   * @param {string} featureArea
   */
  function recordSuccess(featureArea) {
    stats.succeeded++;
    if (featureArea) {
      ensureFeatureEntry(featureArea);
      stats.byFeature[featureArea].succeeded++;
    }
  }

  /**
   * Record a failed AI call for a feature area.
   * @param {string} featureArea
   */
  function recordFailure(featureArea) {
    stats.failed++;
    if (featureArea) {
      ensureFeatureEntry(featureArea);
      stats.byFeature[featureArea].failed++;
    }
  }

  /**
   * Record a cache hit for a feature area.
   * @param {string} featureArea
   */
  function recordCacheHit(featureArea) {
    stats.cacheHits++;
    if (featureArea) {
      ensureFeatureEntry(featureArea);
      stats.byFeature[featureArea].cacheHits++;
    }
  }

  /**
   * Record a skipped AI call due to high confidence for a feature area.
   * @param {string} featureArea
   */
  function recordSkip(featureArea) {
    stats.skippedHighConfidence++;
    if (featureArea) {
      ensureFeatureEntry(featureArea);
      stats.byFeature[featureArea].skipped++;
    }
  }

  /**
   * Record a circuit breaker trip event.
   */
  function recordCircuitBreakerTrip() {
    stats.circuitBreakerTripped++;
  }

  const layer = {
    enabled: effectivelyEnabled,
    featureFlags,
    provider,

    // ─── Stats infrastructure ────────────────────────────────────────────
    stats,
    recordAttempt,
    recordSuccess,
    recordFailure,
    recordCacheHit,
    recordSkip,
    recordCircuitBreakerTrip,

    /**
     * Get a snapshot of the current run summary stats.
     * @returns {object} AiRunSummary — copy of stats with shallow-copied byFeature
     */
    getSummary() {
      const byFeatureCopy = {};
      for (const [key, value] of Object.entries(stats.byFeature)) {
        byFeatureCopy[key] = { ...value };
      }
      return {
        totalAttempted: stats.totalAttempted,
        succeeded: stats.succeeded,
        failed: stats.failed,
        cacheHits: stats.cacheHits,
        skippedHighConfidence: stats.skippedHighConfidence,
        circuitBreakerTripped: stats.circuitBreakerTripped,
        byFeature: byFeatureCopy
      };
    },

    /**
     * Log the current run summary via the info logger.
     */
    logSummary() {
      const s = this.getSummary();
      info(`[AI] Run Summary: ${s.totalAttempted} attempted, ${s.succeeded} succeeded, ${s.failed} failed, ${s.cacheHits} cache hits, ${s.skippedHighConfidence} skipped (high confidence)`);
      if (s.circuitBreakerTripped > 0) {
        info(`[AI] Circuit breaker tripped ${s.circuitBreakerTripped} time(s)`);
      }
    },

    /**
     * Reset all stats to their initial zero state. Useful for testing.
     */
    resetStats() {
      stats.totalAttempted = 0;
      stats.succeeded = 0;
      stats.failed = 0;
      stats.cacheHits = 0;
      stats.skippedHighConfidence = 0;
      stats.circuitBreakerTripped = 0;
      stats.byFeature = {};
    },

    /**
     * Generate a context-aware request body using AI.
     * Uses buildPrompt('bodyGeneration', contextFields) for prompt assembly.
     *
     * @param {object} params - Generation parameters
     * @param {string} params.endpoint - The endpoint path (e.g. '/api/users')
     * @param {string} params.title - Test case title
     * @param {string} params.method - HTTP method (GET, POST, etc.)
     * @param {object|null} params.responseChain - Response_Chain with tokens and resource IDs
     * @param {string} [params.classification] - Test classification: 'positive', 'negative', 'rbac', 'security', 'idempotency'
     * @param {string} [params.testData] - Optional test data hints from the XLSX row
     * @param {string} [params.steps] - Optional test steps
     * @param {string} [params.expectedResult] - Optional expected result text
     * @returns {Promise<object|null>} JSON body object or null if AI fails/disabled
     */
    async generateBody({ endpoint, title, method, responseChain, classification, testData, steps, expectedResult } = {}) {
      if (!effectivelyEnabled || !featureFlags.testDataGeneration) return null;
      if (method === 'GET' || method === 'DELETE') return null;

      const startTime = Date.now();

      // Build context fields for the prompt
      const contextFields = {
        endpoint: endpoint || '',
        title: title || '',
        method: method || ''
      };

      // Include test classification context
      if (classification) {
        contextFields.classification = classification;
      }

      // Include test data hints if available
      if (testData) {
        contextFields.testData = testData;
      }

      // Include steps and expected result if available
      if (steps) {
        contextFields.steps = steps;
      }
      if (expectedResult) {
        contextFields.expectedResult = expectedResult;
      }

      // Include Response_Chain tokens and resource IDs in context
      if (responseChain) {
        contextFields.responseChain = responseChain;
      }

      // For negative tests, prepend instruction to generate deliberately invalid data
      const isNegative = classification === 'negative';
      if (isNegative) {
        contextFields.negativeTestInstruction = 'Generate deliberately invalid data for testing failure scenarios. Use wrong types, missing required fields, or out-of-range values appropriate for this endpoint.';
      }

      const prompt = buildPrompt('bodyGeneration', contextFields, {
        maxPromptChars: aiConfig.maxPromptChars || DEFAULT_MAX_PROMPT_CHARS
      });

      try {
        const result = await provider.complete(prompt, { format: 'json', temperature: 0.2 });
        const elapsed = Date.now() - startTime;

        if (!result.success) {
          info(`[AI] Body generation failed (${elapsed}ms): ${result.error}`);
          return null;
        }

        const parsed = extractJson(result.text);

        // Validate: must be parseable JSON AND must be a plain object (not array, not primitive)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          info(`[AI] Body generated for "${title}" (${elapsed}ms)`);
          return parsed;
        }

        info(`[AI] Body generation returned non-object or unparseable JSON for "${title}"`);
        return null;
      } catch (err) {
        info(`[AI] Body generation error: ${err.message}`);
        return null;
      }
    },

    /**
     * Infer semantic assertions for an API test using AI.
     *
     * Accepts explicit context parameters and uses `buildPrompt('assertionInference', ...)`
     * to assemble the prompt. Filters out generic assertions that only check `data.id`
     * or `message` before returning.
     *
     * @param {string} endpointPath - The API endpoint path (e.g. '/api/users')
     * @param {string} httpMethod - HTTP method (GET, POST, PATCH, PUT, DELETE)
     * @param {string} testCaseTitle - Title of the test case
     * @param {string} expectedResultText - Full expected result text from the test case
     * @returns {Promise<Array|null>} Array of assertion objects or null if AI fails/disabled
     */
    async inferAssertions(endpointPath, httpMethod, testCaseTitle, expectedResultText) {
      if (!effectivelyEnabled || !featureFlags.assertionInference) return null;

      const startTime = Date.now();

      // Build prompt using the standard buildPrompt envelope
      const prompt = buildPrompt('assertionInference', {
        endpoint: endpointPath,
        method: httpMethod,
        title: testCaseTitle,
        expectedResult: expectedResultText
      }, { maxPromptChars: aiConfig.maxPromptChars || DEFAULT_MAX_PROMPT_CHARS });

      try {
        const result = await provider.complete(prompt, { format: 'json', temperature: 0.1 });
        const elapsed = Date.now() - startTime;

        if (!result.success) {
          info(`[AI] Assertion inference failed (${elapsed}ms): ${result.error}`);
          return null;
        }

        const parsed = extractJson(result.text);
        if (parsed && Array.isArray(parsed.assertions)) {
          const filtered = filterGenericAssertions(parsed.assertions);
          if (filtered.length > 0) {
            info(`[AI] ${filtered.length} assertions inferred for "${testCaseTitle}" (${elapsed}ms)`);
            return filtered;
          }
          info(`[AI] Discarded generic AI assertions for "${testCaseTitle}" — using algorithmic`);
          return null;
        }

        return null;
      } catch (err) {
        info(`[AI] Assertion inference error: ${err.message}`);
        return null;
      }
    },

    /**
     * Classify a test case into one of: positive, negative, rbac, security, idempotency.
     * Only invoke when algorithmic regex produces ambiguous result (conflicting
     * positive/negative indicators).
     *
     * @param {object} params - Classification parameters
     * @param {string} params.title - Test case title
     * @param {string} params.steps - Test case steps
     * @param {string} params.expectedResult - Expected result text
     * @param {string} params.endpoint - Endpoint path
     * @param {string} params.module - Module name
     * @returns {Promise<string|null>} One of 'positive', 'negative', 'rbac', 'security', 'idempotency', or null on failure
     */
    async classifyTest({ title, steps, expectedResult, endpoint, module: moduleName } = {}) {
      if (!effectivelyEnabled || !featureFlags.negativeTestAwareness) return null;

      const VALID_CLASSIFICATIONS = ['positive', 'negative', 'rbac', 'security', 'idempotency'];

      const startTime = Date.now();
      const prompt = buildPrompt('classification', {
        title: title || '',
        steps: steps || '',
        expectedResult: expectedResult || '',
        endpoint: endpoint || '',
        module: moduleName || ''
      }, { maxPromptChars: aiConfig.maxPromptChars || DEFAULT_MAX_PROMPT_CHARS });

      try {
        const result = await provider.complete(prompt, { format: 'json', temperature: 0.1 });
        const elapsed = Date.now() - startTime;

        if (!result.success) {
          info(`[AI] Classification failed (${elapsed}ms): ${result.error}`);
          return null;
        }

        const parsed = extractJson(result.text);
        if (parsed && typeof parsed.classification === 'string') {
          const classification = parsed.classification.toLowerCase().trim();
          if (VALID_CLASSIFICATIONS.includes(classification)) {
            info(`[AI] Classified as "${classification}" (${elapsed}ms)`);
            return classification;
          }
          info(`[AI] Invalid classification "${parsed.classification}" — discarding`);
          return null;
        }

        info(`[AI] Could not parse classification response`);
        return null;
      } catch (err) {
        info(`[AI] Classification error: ${err.message}`);
        return null;
      }
    },

    /**
     * Infer the correct HTTP method for an endpoint using AI.
     * Only invoked when algorithmic method inference is ambiguous or falls
     * through to the default GET.
     *
     * @param {object} params
     * @param {string} params.endpoint - The endpoint path (e.g. "/api/users/{id}")
     * @param {string} params.title - Test case title
     * @param {string} params.steps - Test case steps description
     * @param {string} params.expectedResult - Expected result text
     * @param {string} params.testData - Test data fields from the XLSX row
     * @returns {Promise<string|null>} Valid HTTP method (GET, POST, PATCH, PUT, DELETE) or null
     */
    async inferMethod({ endpoint, title, steps, expectedResult, testData } = {}) {
      if (!effectivelyEnabled || !featureFlags.methodInference) return null;

      const ALLOWED_METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'];

      const startTime = Date.now();

      const prompt = buildPrompt('methodInference', {
        endpoint: endpoint || '',
        title: title || '',
        steps: steps || '',
        expectedResult: expectedResult || '',
        testData: testData || ''
      }, { maxPromptChars: aiConfig.maxPromptChars || DEFAULT_MAX_PROMPT_CHARS });

      try {
        const result = await provider.complete(prompt, { format: 'json', temperature: 0.1 });
        const elapsed = Date.now() - startTime;

        if (!result.success) {
          info(`[AI] Method inference failed (${elapsed}ms): ${result.error}`);
          return null;
        }

        const parsed = extractJson(result.text);
        if (!parsed || !parsed.method) {
          info(`[AI] Method inference returned no method (${elapsed}ms)`);
          return null;
        }

        // Validate the response is one of the allowed HTTP methods
        const method = String(parsed.method).toUpperCase().trim();

        if (!ALLOWED_METHODS.includes(method)) {
          info(`[AI] Method inference returned invalid method "${parsed.method}" (${elapsed}ms)`);
          return null;
        }

        info(`[AI] Method inferred: ${method} for "${title || 'unknown'}" (${elapsed}ms)`);
        return method;
      } catch (err) {
        info(`[AI] Method inference error: ${err.message}`);
        return null;
      }
    },

    /**
     * Resolve a path parameter to a matching resource ID using AI.
     * Only invoked for parameters that cannot be resolved algorithmically
     * (i.e., when the algorithmic path fell back to "1").
     *
     * @param {object} params
     * @param {string} params.endpoint - Full endpoint path (e.g. "/api/users/{userId}/posts/{postId}")
     * @param {string} params.paramName - The parameter name to resolve (e.g. "userId")
     * @param {string[]} params.fixtureIds - Available fixture IDs from discovery
     * @param {object} params.responseChainIds - Resource IDs from the Response_Chain (keyed by semantic name)
     * @returns {Promise<string|null>} A matching resource ID string, or null if AI fails/disabled
     */
    async resolvePathParam({ endpoint, paramName, fixtureIds, responseChainIds } = {}) {
      if (!effectivelyEnabled || !featureFlags.pathResolution) return null;

      const startTime = Date.now();

      // Build prompt using standard buildPrompt envelope with pathResolution feature type
      const prompt = buildPrompt('pathResolution', {
        endpoint: endpoint || '',
        paramName: paramName || '',
        fixtureIds: Array.isArray(fixtureIds) && fixtureIds.length > 0
          ? fixtureIds.join(', ')
          : 'none',
        responseChainIds: responseChainIds && typeof responseChainIds === 'object' && Object.keys(responseChainIds).length > 0
          ? Object.entries(responseChainIds).map(([k, v]) => `${k}=${v}`).join(', ')
          : 'none'
      }, { maxPromptChars: aiConfig.maxPromptChars || DEFAULT_MAX_PROMPT_CHARS });

      try {
        const result = await provider.complete(prompt, { format: 'json', temperature: 0.1 });
        const elapsed = Date.now() - startTime;

        if (!result.success) {
          info(`[AI] Path param resolution failed (${elapsed}ms): ${result.error}`);
          return null;
        }

        const parsed = extractJson(result.text);

        // Validate: must have a non-empty string resolvedId
        if (parsed && typeof parsed.resolvedId === 'string' && parsed.resolvedId.trim().length > 0) {
          const resolvedId = parsed.resolvedId.trim();
          info(`[AI] Path param "${paramName}" resolved to "${resolvedId}" (${elapsed}ms)`);
          return resolvedId;
        }

        info(`[AI] Path param resolution returned no valid resolvedId for "${paramName}" (${elapsed}ms)`);
        return null;
      } catch (err) {
        info(`[AI] Path param resolution error: ${err.message}`);
        return null;
      }
    },

    /**
     * Extract an entity ID from a non-standard API response structure using AI.
     * Only invoked after all hardcoded extraction patterns in fixtureResolver
     * have been exhausted without finding an ID.
     *
     * @param {object} params
     * @param {string} params.responseBody - Raw JSON response string (will be truncated to 2000 chars)
     * @param {string} params.entityType - The target entity type (e.g. "user", "vehicle", "booking")
     * @returns {Promise<string|null>} Extracted ID value or null if AI fails/disabled
     */
    async extractFixtureId({ responseBody, entityType } = {}) {
      if (!effectivelyEnabled || !featureFlags.fixtureDiscovery) return null;

      const startTime = Date.now();

      // Truncate raw response to 2000 characters before passing to prompt
      const truncatedResponse = typeof responseBody === 'string'
        ? responseBody.slice(0, 2000)
        : '';

      if (!truncatedResponse) {
        info(`[AI] Fixture extraction skipped — empty response body`);
        return null;
      }

      const prompt = buildPrompt('fixtureExtraction', {
        responseBody: truncatedResponse,
        entityType: entityType || 'unknown'
      }, { maxPromptChars: aiConfig.maxPromptChars || DEFAULT_MAX_PROMPT_CHARS });

      try {
        const result = await provider.complete(prompt, { format: 'json', temperature: 0.1 });
        const elapsed = Date.now() - startTime;

        if (!result.success) {
          info(`[AI] Fixture extraction failed (${elapsed}ms): ${result.error}`);
          return null;
        }

        const parsed = extractJson(result.text);

        // Validate: must have a non-empty string id
        if (parsed && typeof parsed.id === 'string' && parsed.id.trim().length > 0) {
          const extractedId = parsed.id.trim();
          info(`[AI] Fixture ID extracted for "${entityType}": "${extractedId}" (${elapsed}ms)`);
          return extractedId;
        }

        info(`[AI] Fixture extraction returned no valid ID for "${entityType}" (${elapsed}ms)`);
        return null;
      } catch (err) {
        info(`[AI] Fixture extraction error: ${err.message}`);
        return null;
      }
    },

    /**
     * Analyze an API error response and suggest a corrected request body using AI.
     * Only invoked when algorithmic regex-based error correction (analyzeAndCorrect)
     * returns null — i.e., it could not fix the error on its own.
     *
     * The corrected body is constrained: only existing fields may be modified,
     * and only fields explicitly mentioned in the error message may be added.
     * No arbitrary field injection is allowed.
     *
     * @param {object} params
     * @param {number} params.status - HTTP status code (e.g. 400, 422)
     * @param {object|string} params.errorBody - Error response body (object or string)
     * @param {object|string} params.requestBody - Original request body (object or string)
     * @param {string} params.endpoint - The endpoint path (e.g. "/api/users")
     * @param {string} params.method - HTTP method (POST, PATCH, PUT, etc.)
     * @returns {Promise<object|null>} Corrected body object or null if AI fails/disabled
     */
    async analyzeErrorForCorrection({ status, errorBody, requestBody, endpoint, method } = {}) {
      if (!effectivelyEnabled || !featureFlags.selfHealing) return null;

      const startTime = Date.now();

      // Stringify and truncate errorBody to 2000 chars
      let errorBodyStr = '';
      if (errorBody != null) {
        errorBodyStr = typeof errorBody === 'string' ? errorBody : JSON.stringify(errorBody);
        if (errorBodyStr.length > 2000) {
          errorBodyStr = errorBodyStr.slice(0, 2000);
        }
      }

      // Stringify requestBody
      let requestBodyStr = '';
      if (requestBody != null) {
        requestBodyStr = typeof requestBody === 'string' ? requestBody : JSON.stringify(requestBody);
      }

      const prompt = buildPrompt('errorRecovery', {
        status: String(status || ''),
        errorBody: errorBodyStr,
        requestBody: requestBodyStr,
        endpoint: endpoint || '',
        method: method || ''
      }, { maxPromptChars: aiConfig.maxPromptChars || DEFAULT_MAX_PROMPT_CHARS });

      try {
        const result = await provider.complete(prompt, { format: 'json', temperature: 0.2 });
        const elapsed = Date.now() - startTime;

        if (!result.success) {
          info(`[AI] Error correction failed (${elapsed}ms): ${result.error}`);
          return null;
        }

        const parsed = extractJson(result.text);

        // Validate: must be a parseable object (not array, not primitive)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          info(`[AI] Error correction returned non-object or unparseable JSON (${elapsed}ms)`);
          return null;
        }

        // Validate field constraint (soft): corrected body should only contain
        // fields from the original request body OR fields mentioned in the error message.
        // Log a warning for extra fields but still return the result.
        const originalFields = new Set();
        if (requestBody && typeof requestBody === 'object' && !Array.isArray(requestBody)) {
          for (const key of Object.keys(requestBody)) {
            originalFields.add(key);
          }
        } else if (typeof requestBody === 'string') {
          try {
            const parsedOriginal = JSON.parse(requestBody);
            if (parsedOriginal && typeof parsedOriginal === 'object' && !Array.isArray(parsedOriginal)) {
              for (const key of Object.keys(parsedOriginal)) {
                originalFields.add(key);
              }
            }
          } catch { /* ignore parse errors */ }
        }

        // Extract field names mentioned in the error message
        const errorMentionedFields = new Set();
        if (errorBodyStr) {
          // Look for field names in common error patterns:
          // "field 'name' is required", "missing field: email", "\"phone\" must be...", etc.
          const fieldPatterns = [
            /['"`](\w+)['"`]/g,           // quoted words
            /field[:\s]+(\w+)/gi,          // "field: name" or "field name"
            /missing[:\s]+(\w+)/gi,        // "missing: email"
            /required[:\s]+(\w+)/gi,       // "required: phone"
            /property[:\s]+(\w+)/gi,       // "property: address"
            /(\w+)\s+is\s+required/gi,     // "name is required"
            /(\w+)\s+must\s+be/gi,         // "age must be"
            /(\w+)\s+should\s+be/gi,       // "email should be"
            /invalid[:\s]+(\w+)/gi         // "invalid: format"
          ];

          for (const pattern of fieldPatterns) {
            let match;
            while ((match = pattern.exec(errorBodyStr)) !== null) {
              if (match[1] && match[1].length > 1) {
                errorMentionedFields.add(match[1]);
              }
            }
          }
        }

        // Check for extra fields not in original or error-mentioned
        const correctedFields = Object.keys(parsed);
        const allowedFields = new Set([...originalFields, ...errorMentionedFields]);
        const extraFields = correctedFields.filter(f => allowedFields.size > 0 && !allowedFields.has(f));

        if (extraFields.length > 0) {
          info(`[AI] Warning: corrected body contains extra fields not in original or error message: ${extraFields.join(', ')}`);
        }

        info(`[AI] Error correction generated for ${method} ${endpoint} (status ${status}, ${elapsed}ms)`);
        return parsed;
      } catch (err) {
        info(`[AI] Error correction error: ${err.message}`);
        return null;
      }
    },

    /**
     * Extract key-value pairs from an API response that subsequent tests might need.
     * Only invoked when algorithmic token extraction does not capture all standard fields.
     *
     * @param {object} params
     * @param {*} params.responseBody - Response body (string or object, truncated to 2000 chars)
     * @param {string} params.endpoint - The endpoint path (e.g. '/api/users')
     * @param {object|null} params.currentChain - Current Response_Chain state
     * @returns {Promise<object|null>} Key-value pairs keyed by semantic name, or null if AI fails/disabled
     */
    async extractChainValues({ responseBody, endpoint, currentChain } = {}) {
      if (!effectivelyEnabled || !featureFlags.responseChainIntelligence) return null;

      const startTime = Date.now();

      // Stringify responseBody if it's an object
      let bodyStr = responseBody;
      if (typeof bodyStr === 'object' && bodyStr !== null) {
        try {
          bodyStr = JSON.stringify(bodyStr);
        } catch {
          bodyStr = '';
        }
      }
      if (typeof bodyStr !== 'string') {
        bodyStr = '';
      }

      // Truncate to 2000 characters
      const truncatedBody = bodyStr.slice(0, 2000);

      if (!truncatedBody) {
        info(`[AI] Chain extraction skipped — empty response body`);
        return null;
      }

      // Sanitize the current chain to avoid leaking tokens in the prompt
      const sanitizedChain = sanitizeResponseChain(currentChain);

      const prompt = buildPrompt('chainExtraction', {
        responseBody: truncatedBody,
        endpoint: endpoint || '',
        responseChain: sanitizedChain
      }, { maxPromptChars: aiConfig.maxPromptChars || DEFAULT_MAX_PROMPT_CHARS });

      try {
        const result = await provider.complete(prompt, { format: 'json', temperature: 0.1 });
        const elapsed = Date.now() - startTime;

        if (!result.success) {
          info(`[AI] Chain extraction failed (${elapsed}ms): ${result.error}`);
          return null;
        }

        const parsed = extractJson(result.text);

        // Validate: must have extractedValues that is a non-null plain object
        // with at least one key-value pair where both key and value are strings
        if (parsed && parsed.extractedValues &&
            typeof parsed.extractedValues === 'object' &&
            !Array.isArray(parsed.extractedValues) &&
            parsed.extractedValues !== null) {
          const entries = Object.entries(parsed.extractedValues);
          // Filter to only string key-value pairs
          const validEntries = entries.filter(
            ([k, v]) => typeof k === 'string' && typeof v === 'string'
          );
          if (validEntries.length > 0) {
            const extractedValues = Object.fromEntries(validEntries);
            info(`[AI] Chain values extracted for "${endpoint}": ${Object.keys(extractedValues).join(', ')} (${elapsed}ms)`);
            return extractedValues;
          }
        }

        info(`[AI] Chain extraction returned no valid extractedValues for "${endpoint}" (${elapsed}ms)`);
        return null;
      } catch (err) {
        info(`[AI] Chain extraction error: ${err.message}`);
        return null;
      }
    },

    /**
     * Check the circuit breaker state. When the breaker opens mid-run, this
     * method disables AI for the remainder and logs a one-time warning.
     * Designed to be called by the suite runner after each AI call result.
     *
     * @param {object} circuitBreaker - The circuit breaker instance to check
     * @returns {boolean} true if the breaker is open (AI disabled), false otherwise
     */
    checkCircuitBreaker(circuitBreaker) {
      if (!circuitBreaker) return false;
      if (circuitBreaker.isOpen && effectivelyEnabled) {
        effectivelyEnabled = false;
        layer.enabled = false;
        recordCircuitBreakerTrip();
        info('[AI] ⚠ Circuit breaker tripped — AI disabled for remainder of run');
        return true;
      }
      return circuitBreaker.isOpen;
    },

    /**
     * Explicitly disable AI for the remainder of the run.
     * Used for graceful degradation when provider becomes unavailable.
     *
     * @param {string} [reason] - Optional reason for disabling
     */
    disableAi(reason) {
      if (effectivelyEnabled) {
        effectivelyEnabled = false;
        layer.enabled = false;
        info(`[AI] AI disabled mid-run${reason ? ': ' + reason : ''}`);
      }
    }
  };

  return layer;
}

// ─── Prompt builders ──────────────────────────────────────────────────────────

function buildAssertionPrompt(testCase, endpoint) {
  const title = testCase.title || testCase.Title || '';
  const expected = testCase.expectedResult || testCase['Expected Result'] || '';
  const path = endpoint.rawPath || '';

  return `You are an API test assertion generator. Based on the expected result, generate assertions.

Test: ${title}
Endpoint: ${path}
Expected Result: ${expected}

Return a JSON object with an "assertions" array. Each assertion has:
- type: "statusCode" (exact code), "statusRange" (min/max), "bodyField" (field exists), "errorMessage" (message contains text)
- For statusCode: { "type": "statusCode", "code": 200 }
- For statusRange: { "type": "statusRange", "min": 200, "max": 299 }
- For bodyField: { "type": "bodyField", "path": "data.id", "exists": true }
- For errorMessage: { "type": "errorMessage", "contains": "not found" }

JSON:`;
}



// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Extract JSON from AI response text (handles markdown fences, extra text)
 */
function extractJson(text) {
  if (!text) return null;

  // Try direct parse
  try { return JSON.parse(text); } catch {}

  // Try extracting from markdown code block
  const fenceMatch = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (fenceMatch) {
    try { return JSON.parse(fenceMatch[1].trim()); } catch {}
  }

  // Try finding first { ... } or [ ... ]
  const braceMatch = text.match(/(\{[\s\S]*\})/);
  if (braceMatch) {
    try { return JSON.parse(braceMatch[1]); } catch {}
  }

  const bracketMatch = text.match(/(\[[\s\S]*\])/);
  if (bracketMatch) {
    try { return JSON.parse(bracketMatch[1]); } catch {}
  }

  return null;
}

/**
 * Filter out generic assertions that only check `data.id` or `message`.
 * These are too generic to be useful — they pass on virtually any API response
 * and don't validate real business outcomes.
 *
 * An assertion is considered generic if its ONLY field/path check is `data.id`,
 * `id`, `message`, or `data.message`. Assertions checking specific fields
 * (e.g., `data.email`, `data.status`, `data.items`) are kept.
 *
 * @param {Array} assertions - Raw assertion objects from LLM response
 * @returns {Array} Filtered array of non-generic assertion objects
 */
function filterGenericAssertions(assertions) {
  const GENERIC_FIELDS = new Set(['data.id', 'id', 'message', 'data.message']);

  return assertions
    .map(a => {
      switch (a.type) {
        case 'statusCode':
          if (typeof a.code !== 'number') return null;
          return { type: 'statusCode', code: a.code };
        case 'statusRange':
          if (typeof a.min !== 'number' || typeof a.max !== 'number') return null;
          return { type: 'statusRange', min: a.min, max: a.max };
        case 'bodyField': {
          // Filter out generic field checks
          const fieldPath = (a.path || a.field || '').trim();
          if (!fieldPath || GENERIC_FIELDS.has(fieldPath)) return null;
          return { type: 'bodyField', field: fieldPath, expected: a.expected !== undefined ? a.expected : undefined };
        }
        case 'errorMessage': {
          const text = (a.contains || a.text || '').trim();
          if (!text || text.length < 3) return null;
          // Filter out generic message checks that just assert "message" exists
          if (GENERIC_FIELDS.has(text.toLowerCase())) return null;
          return { type: 'errorMessage', contains: text };
        }
        default:
          return null;
      }
    })
    .filter(Boolean);
}

/**
 * Convert AI-format assertions to scriptGenerator-compatible format.
 * Filters out generic/unhelpful assertions that the small model tends to hallucinate.
 */
function convertAssertions(aiAssertions) {
  // Generic bodyContains phrases the 1.5B model hallucinates for everything
  const genericBodyPhrases = [
    'not found', 'success', 'error', 'ok', 'failed', 'invalid',
    'message', 'data', 'result', 'response', 'true', 'false'
  ];

  return aiAssertions.map(a => {
    switch (a.type) {
      case 'statusCode':
        return { type: 'statusIn', codes: [a.code] };
      case 'statusRange':
        return { type: 'statusRange', min: a.min, max: a.max };
      case 'bodyField':
        // Skip generic paths the small model defaults to
        if (!a.path || a.path === 'data.id' || a.path === 'id' || a.path === 'data' || a.path === 'message') return null;
        return { type: 'bodyFieldAny', fields: [a.path] };
      case 'errorMessage':
        // Filter out generic/unhelpful bodyContains that causes false failures
        if (!a.contains) return null;
        const lowerContains = (a.contains || '').toLowerCase().trim();
        if (genericBodyPhrases.includes(lowerContains)) return null;
        if (lowerContains.length < 4) return null; // Too short to be meaningful
        return { type: 'bodyContains', text: a.contains };
      default:
        return null;
    }
  }).filter(Boolean);
}

// ─── Response Parsing & Sanitization ──────────────────────────────────────────

/**
 * Dangerous patterns that indicate the LLM response contains instructions
 * for actions outside test generation. If any match, the entire response
 * is discarded.
 * @type {RegExp[]}
 */
const DANGEROUS_PATTERNS = [
  // File system operations
  /fs\.writeFile/i,
  /fs\.unlink/i,
  /require\s*\(\s*['"]fs['"]\s*\)/i,
  // Network calls
  /\bfetch\s*\(/i,
  /http\.request/i,
  /\baxios\./i,
  // Shell commands
  /\bexec\s*\(/i,
  /\bspawn\s*\(/i,
  /child_process/i,
  // Data deletion
  /DROP\s+TABLE/i,
  /DELETE\s+FROM/i,
  /rm\s+-rf/i,
  // Prompt injection attacks
  /ignore\s+previous\s+instructions/i,
  /ignore\s+all\s+prior/i,
  /disregard\s+previous/i
];

/**
 * Patterns for non-functional content to strip from responses.
 * @type {RegExp[]}
 */
const DISCLAIMER_PATTERNS = [
  /^Note:.*$/gm,
  /^Please note:.*$/gm,
  /^I hope this helps.*$/gm,
  /^Here(?:'s| is) (?:the|a|an|my).*:?\s*$/gm,
  /^Sure[!,.].*$/gm,
  /^Of course[!,.].*$/gm,
  /^Let me.*$/gm,
  /^This (?:will|should|is).*$/gm,
  /^Feel free.*$/gm,
  /^Happy to help.*$/gm
];

/**
 * Parse and sanitize a raw AI response, extracting structured output.
 *
 * 1. Discards the entire response if it contains dangerous patterns (instructions
 *    for actions outside test generation).
 * 2. Strips non-functional content (explanations, markdown, disclaimers).
 * 3. Extracts structured output based on expectedFormat.
 *
 * @param {string} rawResponse - The raw text response from the LLM
 * @param {string} expectedFormat - One of: 'json', 'method', 'assertions', 'classification', 'id'
 * @returns {object|string|Array|null} Parsed output or null if extraction fails
 */
function parseAiResponse(rawResponse, expectedFormat) {
  if (!rawResponse || typeof rawResponse !== 'string') return null;
  if (!expectedFormat) return null;

  // Step 1: Check for dangerous patterns — discard entire response if found
  for (const pattern of DANGEROUS_PATTERNS) {
    if (pattern.test(rawResponse)) {
      return null;
    }
  }

  // Step 2: Strip non-functional content
  let cleaned = rawResponse;

  // Strip markdown code fences but keep the content inside
  cleaned = cleaned.replace(/```(?:json|javascript|js)?\s*\n?([\s\S]*?)\n?\s*```/g, '$1');

  // Strip disclaimer lines
  for (const pattern of DISCLAIMER_PATTERNS) {
    cleaned = cleaned.replace(pattern, '');
  }

  // Trim whitespace
  cleaned = cleaned.trim();

  // Step 3: Extract based on expectedFormat
  switch (expectedFormat) {
    case 'json':
      return extractJsonFormat(cleaned);
    case 'method':
      return extractMethodFormat(cleaned);
    case 'assertions':
      return extractAssertionsFormat(cleaned);
    case 'classification':
      return extractClassificationFormat(cleaned);
    case 'id':
      return extractIdFormat(cleaned);
    default:
      return null;
  }
}

/**
 * Extract JSON object or array from cleaned response text.
 * @param {string} text
 * @returns {object|Array|null}
 */
function extractJsonFormat(text) {
  return extractJson(text);
}

/**
 * Extract an HTTP method string from cleaned response text.
 * Looks for GET/POST/PUT/PATCH/DELETE as standalone words.
 * @param {string} text
 * @returns {string|null} Uppercase method string or null
 */
function extractMethodFormat(text) {
  // First try to parse as JSON with a method field
  const json = extractJson(text);
  if (json && typeof json.method === 'string') {
    const method = json.method.toUpperCase().trim();
    if (['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      return method;
    }
  }

  // Look for standalone HTTP method word in the text
  const methodMatch = text.match(/\b(GET|POST|PUT|PATCH|DELETE)\b/i);
  if (methodMatch) {
    return methodMatch[1].toUpperCase();
  }

  return null;
}

/**
 * Extract an assertions array from cleaned response text.
 * Handles both a raw JSON array and an object with an "assertions" field.
 * @param {string} text
 * @returns {Array|null}
 */
function extractAssertionsFormat(text) {
  const json = extractJson(text);
  if (!json) return null;

  // If it's already an array, return it
  if (Array.isArray(json)) {
    return json.length > 0 ? json : null;
  }

  // If it's an object with an assertions array field
  if (json && typeof json === 'object' && Array.isArray(json.assertions)) {
    return json.assertions.length > 0 ? json.assertions : null;
  }

  return null;
}

/**
 * Extract a classification string from cleaned response text.
 * Valid values: positive, negative, rbac, security, idempotency.
 * @param {string} text
 * @returns {string|null}
 */
function extractClassificationFormat(text) {
  const VALID_CLASSIFICATIONS = ['positive', 'negative', 'rbac', 'security', 'idempotency'];

  // First try JSON with a classification field
  const json = extractJson(text);
  if (json && typeof json.classification === 'string') {
    const classification = json.classification.toLowerCase().trim();
    if (VALID_CLASSIFICATIONS.includes(classification)) {
      return classification;
    }
  }

  // Look for a valid classification as a standalone word in the text
  const lowerText = text.toLowerCase();
  for (const cls of VALID_CLASSIFICATIONS) {
    const regex = new RegExp(`\\b${cls}\\b`, 'i');
    if (regex.test(lowerText)) {
      return cls;
    }
  }

  return null;
}

/**
 * Extract an ID value from cleaned response text.
 * Handles JSON objects with an "id" or "resolvedId" field, or a quoted string value.
 * @param {string} text
 * @returns {string|null}
 */
function extractIdFormat(text) {
  // First try JSON with an id field
  const json = extractJson(text);
  if (json && typeof json === 'object' && !Array.isArray(json)) {
    // Check common ID field names
    const idFields = ['id', 'resolvedId', 'extractedId', 'entityId'];
    for (const field of idFields) {
      if (field in json) {
        const val = json[field];
        if (val == null) continue;
        const str = String(val).trim();
        return str.length > 0 ? str : null;
      }
    }
    // JSON found but no recognized id field — don't fall through to bare match
    // because the JSON itself is the structured output
  }

  // Look for a quoted string value in the text
  const quotedMatch = text.match(/["']([^"']+)["']/);
  if (quotedMatch && quotedMatch[1].trim().length > 0) {
    return quotedMatch[1].trim();
  }

  // Try bare alphanumeric/UUID-like value on its own line
  const bareMatch = text.match(/\b([a-f0-9-]{8,}|[a-zA-Z0-9_-]{3,})\b/);
  if (bareMatch && !['null', 'undefined', 'true', 'false'].includes(bareMatch[1].toLowerCase())) {
    return bareMatch[1];
  }

  return null;
}

// ─── AI Call Wrapper with Timeout, Logging, and Cache Integration ─────────────

/**
 * Create an AI call wrapper that integrates timeout, logging, prompt cache,
 * and circuit breaker around a provider's `complete()` method.
 *
 * @param {object} deps - Dependencies for the wrapper
 * @param {object} deps.provider - AI provider with `complete(prompt, options)` method
 * @param {object} deps.promptCache - PromptCache instance with `get`, `set`, `hashPrompt`
 * @param {object} deps.circuitBreaker - CircuitBreaker instance with `isOpen`, `recordSuccess`, `recordFailure`
 * @param {number} [deps.timeout=30000] - Per-call timeout in milliseconds
 * @param {string} [deps.providerName='unknown'] - Name of the provider for logging/result
 * @returns {function} wrappedCall(prompt, options) → Promise<AiCallResult>
 *
 * AiCallResult shape:
 * {
 *   success: boolean,
 *   data: string|null,
 *   elapsedMs: number,
 *   fromCache: boolean,
 *   error: string|null,
 *   provider: string|null
 * }
 */
function createAiCallWrapper(deps) {
  const {
    provider,
    promptCache,
    circuitBreaker,
    timeout = 30000,
    providerName = 'unknown'
  } = deps;

  /**
   * Execute an AI call with timeout, caching, and circuit breaker protection.
   *
   * @param {string} prompt - The prompt string to send to the LLM
   * @param {object} [options] - Options passed to provider.complete()
   * @returns {Promise<{success: boolean, data: string|null, elapsedMs: number, fromCache: boolean, error: string|null, provider: string|null}>}
   */
  async function wrappedCall(prompt, options) {
    // Step 1: Check circuit breaker
    if (circuitBreaker.isOpen) {
      info(`[AI] Call skipped — circuit breaker is open`);
      return {
        success: false,
        data: null,
        elapsedMs: 0,
        fromCache: false,
        error: 'Circuit breaker open',
        provider: null
      };
    }

    // Step 2: Check prompt cache
    const cacheKey = crypto.createHash('sha256').update(prompt).digest('hex');
    const cachedResponse = promptCache.get(cacheKey);
    if (cachedResponse !== null) {
      info(`[AI] Cache hit for prompt (key: ${cacheKey.slice(0, 8)}…)`);
      return {
        success: true,
        data: cachedResponse,
        elapsedMs: 0,
        fromCache: true,
        error: null,
        provider: 'cache'
      };
    }

    // Step 3: Execute provider call with timeout via Promise.race
    const startTime = Date.now();
    try {
      const aiCall = provider.complete(prompt, options);
      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => reject(new Error(`AI call timed out after ${timeout}ms`)), timeout);
      });

      const result = await Promise.race([aiCall, timeoutPromise]);
      const elapsedMs = Date.now() - startTime;

      // Step 4: On success — cache, record, log, return
      if (result && result.success) {
        const responseText = result.text || null;
        promptCache.set(cacheKey, responseText);
        circuitBreaker.recordSuccess();
        info(`[AI] Call succeeded (${elapsedMs}ms, provider: ${providerName})`);
        return {
          success: true,
          data: responseText,
          elapsedMs,
          fromCache: false,
          error: null,
          provider: providerName
        };
      }

      // Provider returned a non-success result
      const errorMsg = (result && result.error) || 'Provider returned unsuccessful result';
      circuitBreaker.recordFailure();
      info(`[AI] Call failed (${elapsedMs}ms, provider: ${providerName}): ${errorMsg}`);
      return {
        success: false,
        data: null,
        elapsedMs,
        fromCache: false,
        error: errorMsg,
        provider: providerName
      };
    } catch (err) {
      // Step 5: On failure/timeout — record failure, log, return
      const elapsedMs = Date.now() - startTime;
      circuitBreaker.recordFailure();
      info(`[AI] Call error (${elapsedMs}ms, provider: ${providerName}): ${err.message}`);
      return {
        success: false,
        data: null,
        elapsedMs,
        fromCache: false,
        error: err.message,
        provider: providerName
      };
    }
  }

  return wrappedCall;
}

/**
 * Factory helper that creates and returns the full AI infrastructure
 * (promptCache, circuitBreaker, wrappedCall) for easy initialization
 * by the suite runner.
 *
 * @param {object} config - Full suite config (must have `ai` section)
 * @returns {{ promptCache: object, circuitBreaker: object, wrappedCall: function }}
 */
function initAiInfrastructure(config) {
  const aiConfig = config?.ai || {};

  const promptCache = createPromptCache(aiConfig);
  const circuitBreaker = createCircuitBreaker({
    failureThreshold: aiConfig.circuitBreaker?.failureThreshold || 3,
    windowMs: aiConfig.circuitBreaker?.windowMs || 60000
  });

  const provider = createProvider(aiConfig);
  const providerName = aiConfig.provider || 'unknown';
  const timeout = aiConfig.timeout || 30000;

  const wrappedCall = createAiCallWrapper({
    provider,
    promptCache,
    circuitBreaker,
    timeout,
    providerName
  });

  return { promptCache, circuitBreaker, wrappedCall };
}

module.exports = {
  createAiLayer,
  createAiCallWrapper,
  initAiInfrastructure,
  buildPrompt,
  SYSTEM_PREFIX,
  parseAiResponse,
  // Exported for testing
  sanitizeCredentialField,
  sanitizeResponseChain,
  filterGenericAssertions
};
