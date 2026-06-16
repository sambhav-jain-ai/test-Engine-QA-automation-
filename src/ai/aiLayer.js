/**
 * aiLayer.js — AI Intelligence Layer
 * ────────────────────────────────────
 * Wraps around the codegen pipeline's algorithmic logic. When AI is enabled,
 * this module uses the LLM to generate smarter request bodies, assertions,
 * and detect negative tests. Falls back to algorithmic approach on failure.
 */

'use strict';

const { createProvider } = require('./provider');
const { info } = require('../utils/logger');

/**
 * Create the AI layer instance.
 * @param {object} config - Full suite config (must have `ai` section)
 * @returns {object} AI layer with methods: generateBody, inferAssertions, classifyTest
 */
function createAiLayer(config) {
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
    selfHealing: features.selfHealing !== false
  };

  let provider = null;
  if (enabled) {
    provider = createProvider(aiConfig);
    info(`[AI] Layer enabled — provider: ${provider.provider}, model: ${provider.model}`);
    info(`[AI] Features: ${Object.entries(featureFlags).filter(([,v]) => v).map(([k]) => k).join(', ')}`);
  }

  return {
    enabled,
    featureFlags,
    provider,

    /**
     * Generate a context-aware request body using AI.
     * @param {object} testCase - Normalized test case row
     * @param {string} method - HTTP method
     * @param {object} endpoint - { rawPath, method, url }
     * @param {object} responseChain - Tokens/data from previous tests
     * @returns {Promise<object|null>} JSON body or null if AI fails/disabled
     */
    async generateBody(testCase, method, endpoint, responseChain) {
      if (!enabled || !featureFlags.testDataGeneration) return null;
      if (method === 'GET' || method === 'DELETE') return null;

      const startTime = Date.now();
      const prompt = buildBodyPrompt(testCase, method, endpoint, responseChain);

      try {
        const result = await provider.complete(prompt, { format: 'json', temperature: 0.2 });
        const elapsed = Date.now() - startTime;

        if (!result.success) {
          info(`[AI] Body generation failed (${elapsed}ms): ${result.error}`);
          return null;
        }

        const parsed = extractJson(result.text);
        if (parsed) {
          info(`[AI] Body generated for ${testCase.id || testCase.ID} (${elapsed}ms)`);
          return parsed;
        }

        info(`[AI] Could not parse JSON from AI response for ${testCase.id || testCase.ID}`);
        return null;
      } catch (err) {
        info(`[AI] Body generation error: ${err.message}`);
        return null;
      }
    },

    /**
     * Generate assertions using AI.
     * @param {object} testCase - Normalized test case row
     * @param {object} endpoint - { rawPath, method, url }
     * @returns {Promise<Array|null>} Array of assertion objects or null
     */
    async inferAssertions(testCase, endpoint) {
      if (!enabled || !featureFlags.assertionInference) return null;

      const startTime = Date.now();
      const prompt = buildAssertionPrompt(testCase, endpoint);

      try {
        const result = await provider.complete(prompt, { format: 'json', temperature: 0.1 });
        const elapsed = Date.now() - startTime;

        if (!result.success) {
          info(`[AI] Assertion inference failed (${elapsed}ms): ${result.error}`);
          return null;
        }

        const parsed = extractJson(result.text);
        if (parsed && Array.isArray(parsed.assertions)) {
          const converted = convertAssertions(parsed.assertions);
          // Quality check: discard if AI just returned generic "data.id" assertions
          // (the 1.5B model tends to default to this for everything)
          const isGeneric = converted.length > 0 && converted.every(a =>
            a.type === 'bodyFieldAny' && a.fields?.length === 1 && a.fields[0] === 'data.id'
          );
          if (!isGeneric && converted.length > 0) {
            info(`[AI] ${converted.length} assertions inferred for ${testCase.id || testCase.ID} (${elapsed}ms)`);
            return converted;
          }
          info(`[AI] Discarded generic AI assertions for ${testCase.id || testCase.ID} — using algorithmic`);
          return null;
        }

        return null;
      } catch (err) {
        info(`[AI] Assertion inference error: ${err.message}`);
        return null;
      }
    },

    /**
     * Classify whether a test is negative (expects failure) using AI.
     * @param {object} testCase - Normalized test case row
     * @returns {Promise<{isNegative: boolean, reason: string}|null>}
     */
    async classifyTest(testCase) {
      if (!enabled || !featureFlags.negativeTestAwareness) return null;

      const prompt = buildClassifyPrompt(testCase);

      try {
        const result = await provider.complete(prompt, { format: 'json', temperature: 0.1 });
        if (!result.success) return null;

        const parsed = extractJson(result.text);
        if (parsed && typeof parsed.isNegative === 'boolean') {
          return parsed;
        }
        return null;
      } catch {
        return null;
      }
    }
  };
}

// ─── Prompt builders ──────────────────────────────────────────────────────────

function buildBodyPrompt(testCase, method, endpoint, responseChain) {
  const caseId = testCase.id || testCase.ID || '';
  const title = testCase.title || testCase.Title || '';
  const steps = testCase.steps || testCase.Steps || '';
  const expected = testCase.expectedResult || testCase['Expected Result'] || '';
  const testData = testCase.testData || testCase['Test Data'] || '';
  const path = endpoint.rawPath || '';

  return `You are an API test body generator. Generate a realistic JSON request body for this API test.

Test Case: ${caseId} — ${title}
HTTP Method: ${method}
Endpoint: ${path}
Steps: ${steps}
Test Data hints: ${testData}
Expected Result: ${expected}
Available tokens from previous tests: tempToken=${responseChain?.tempToken ? 'available' : 'none'}, accessToken=${responseChain?.accessToken ? 'available' : 'none'}, refreshToken=${responseChain?.refreshToken ? 'available' : 'none'}

Rules:
- Return ONLY a valid JSON object (the request body)
- Use realistic field names matching the endpoint path segments
- Use proper data types (strings, numbers, booleans)
- If this appears to be a negative/error test, generate deliberately invalid data
- If test data hints provide field names, include them
- Do NOT include explanation, only the JSON object

JSON:`;
}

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

function buildClassifyPrompt(testCase) {
  const title = testCase.title || testCase.Title || '';
  const expected = testCase.expectedResult || testCase['Expected Result'] || '';
  const steps = testCase.steps || testCase.Steps || '';

  return `Classify this API test as positive (expects success) or negative (expects error/failure).

Title: ${title}
Steps: ${steps}
Expected Result: ${expected}

Return JSON: { "isNegative": true/false, "reason": "brief explanation", "expectedStatus": "2xx" or "4xx" or "5xx" }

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

module.exports = { createAiLayer };
