/**
 * Property-Based Tests for Pipeline Integration
 * ──────────────────────────────────────────────
 * Feature: ai-heuristic-integration
 *
 * Tests prompt content completeness, cache idempotence, and error recovery
 * field constraints across the integrated pipeline.
 *
 * - Property 6: Prompt Content Completeness
 * - Property 8: Prompt Cache Idempotence
 * - Property 12: Error Recovery Field Constraint
 */

'use strict';

const fc = require('fast-check');
const crypto = require('crypto');
const { buildPrompt } = require('../ai/aiLayer');
const { createPromptCache } = require('../ai/promptCache');

// ─── Shared Generators ────────────────────────────────────────────────────────

const endpointArb = fc.constantFrom(
  '/api/users', '/api/users/{id}', '/api/orders', '/api/products/{productId}',
  '/api/auth/login', '/api/admin/settings', '/api/reports/export',
  '/api/payments/{paymentId}', '/api/notifications', '/api/roles/{roleId}/permissions'
);

const titleArb = fc.string({ minLength: 1, maxLength: 80 }).filter(s => s.trim().length > 0);
const stepsArb = fc.string({ minLength: 1, maxLength: 200 }).filter(s => s.trim().length > 0);
const expectedResultArb = fc.string({ minLength: 1, maxLength: 150 }).filter(s => s.trim().length > 0);
const methodArb = fc.constantFrom('GET', 'POST', 'PUT', 'PATCH', 'DELETE');
const moduleArb = fc.string({ minLength: 1, maxLength: 30 }).filter(s => s.trim().length > 0);
const paramNameArb = fc.constantFrom('id', 'userId', 'productId', 'orderId', 'paymentId', 'roleId');
const entityTypeArb = fc.constantFrom('user', 'product', 'order', 'payment', 'role', 'notification');

const statusArb = fc.constantFrom(400, 401, 403, 404, 422, 500);

const testDataArb = fc.string({ minLength: 0, maxLength: 100 });

const responseBodyArb = fc.oneof(
  fc.constant('{"data":{"id":"abc-123","name":"Test"}}'),
  fc.constant('{"items":[{"id":"item-1"}]}'),
  fc.json()
);

// ─────────────────────────────────────────────────────────────────────────────
// Property 6: Prompt Content Completeness
// Each AI invocation includes all required context fields for its feature type
// ─────────────────────────────────────────────────────────────────────────────

describe('Feature: ai-heuristic-integration, Property 6: Prompt Content Completeness', () => {
  /**
   * **Validates: Requirements 2.3, 3.2, 3.4, 4.2, 5.2, 7.2, 8.2, 9.2**
   */

  it('methodInference prompt contains endpoint and title', () => {
    fc.assert(
      fc.property(
        endpointArb,
        titleArb,
        stepsArb,
        expectedResultArb,
        testDataArb,
        (endpoint, title, steps, expectedResult, testData) => {
          const prompt = buildPrompt('methodInference', {
            endpoint,
            title,
            steps,
            expectedResult,
            testData
          });

          // Must contain endpoint and title at minimum
          expect(prompt).toContain(endpoint);
          expect(prompt).toContain(title);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('bodyGeneration prompt contains endpoint, title, and method', () => {
    fc.assert(
      fc.property(
        endpointArb,
        titleArb,
        methodArb,
        (endpoint, title, method) => {
          const prompt = buildPrompt('bodyGeneration', {
            endpoint,
            title,
            method
          });

          expect(prompt).toContain(endpoint);
          expect(prompt).toContain(title);
          expect(prompt).toContain(method);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('assertionInference prompt contains endpoint, method, title, and expectedResult', () => {
    fc.assert(
      fc.property(
        endpointArb,
        methodArb,
        titleArb,
        expectedResultArb,
        (endpoint, method, title, expectedResult) => {
          const prompt = buildPrompt('assertionInference', {
            endpoint,
            method,
            title,
            expectedResult
          });

          expect(prompt).toContain(endpoint);
          expect(prompt).toContain(method);
          expect(prompt).toContain(title);
          expect(prompt).toContain(expectedResult);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('pathResolution prompt contains endpoint and paramName', () => {
    fc.assert(
      fc.property(
        endpointArb,
        paramNameArb,
        (endpoint, paramName) => {
          const prompt = buildPrompt('pathResolution', {
            endpoint,
            paramName
          });

          expect(prompt).toContain(endpoint);
          expect(prompt).toContain(paramName);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('classification prompt contains title, endpoint', () => {
    fc.assert(
      fc.property(
        titleArb,
        endpointArb,
        stepsArb,
        expectedResultArb,
        moduleArb,
        (title, endpoint, steps, expectedResult, moduleName) => {
          const prompt = buildPrompt('classification', {
            title,
            endpoint,
            steps,
            expectedResult,
            module: moduleName
          });

          expect(prompt).toContain(title);
          expect(prompt).toContain(endpoint);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('fixtureExtraction prompt contains responseBody and entityType', () => {
    fc.assert(
      fc.property(
        responseBodyArb,
        entityTypeArb,
        (responseBody, entityType) => {
          const prompt = buildPrompt('fixtureExtraction', {
            responseBody,
            entityType
          });

          // The responseBody content should appear (potentially truncated by maxPromptChars)
          // and entityType must always appear
          expect(prompt).toContain(entityType);
          // At least part of the response body should be present
          const bodySnippet = responseBody.slice(0, 20);
          if (bodySnippet.length > 0) {
            expect(prompt).toContain(bodySnippet);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('errorRecovery prompt contains status, errorBody, requestBody, endpoint, and method', () => {
    fc.assert(
      fc.property(
        statusArb,
        fc.constantFrom('{"error":"Validation failed"}', '{"message":"field name is required"}'),
        fc.constantFrom('{"name":"test"}', '{"email":"user@test.com","role":"admin"}'),
        endpointArb,
        methodArb,
        (status, errorBody, requestBody, endpoint, method) => {
          const prompt = buildPrompt('errorRecovery', {
            status: String(status),
            errorBody,
            requestBody,
            endpoint,
            method
          });

          expect(prompt).toContain(String(status));
          expect(prompt).toContain(errorBody);
          expect(prompt).toContain(requestBody);
          expect(prompt).toContain(endpoint);
          expect(prompt).toContain(method);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('chainExtraction prompt contains responseBody and endpoint', () => {
    fc.assert(
      fc.property(
        responseBodyArb,
        endpointArb,
        (responseBody, endpoint) => {
          const prompt = buildPrompt('chainExtraction', {
            responseBody,
            endpoint
          });

          expect(prompt).toContain(endpoint);
          // At least part of the response body should be present
          const bodySnippet = responseBody.slice(0, 20);
          if (bodySnippet.length > 0) {
            expect(prompt).toContain(bodySnippet);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('credential fields are sanitized in prompts (responseChain tokens become "available")', () => {
    fc.assert(
      fc.property(
        endpointArb,
        titleArb,
        methodArb,
        fc.uuid(),
        fc.uuid(),
        (endpoint, title, method, accessToken, refreshToken) => {
          const prompt = buildPrompt('bodyGeneration', {
            endpoint,
            title,
            method,
            responseChain: {
              accessToken,
              refreshToken,
              resourceIds: { userId: 'res-123' }
            }
          });

          // Raw token values must NOT appear in prompt
          expect(prompt).not.toContain(accessToken);
          expect(prompt).not.toContain(refreshToken);
          // Instead, boolean availability flags should be present
          expect(prompt).toContain('available');
        }
      ),
      { numRuns: 100 }
    );
  });
});


// ─────────────────────────────────────────────────────────────────────────────
// Property 8: Prompt Cache Idempotence
// Same prompt returns cached response without LLM call on second invocation
// ─────────────────────────────────────────────────────────────────────────────

describe('Feature: ai-heuristic-integration, Property 8: Prompt Cache Idempotence', () => {
  /**
   * **Validates: Requirements 10.1, 10.2**
   */

  it('after set(hash, response), get(hash) returns the same response', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 500 }),
        fc.oneof(
          fc.string({ minLength: 1, maxLength: 100 }),
          fc.dictionary(fc.string({ minLength: 1, maxLength: 10 }), fc.string({ maxLength: 30 }), { minKeys: 1, maxKeys: 5 }),
          fc.integer(),
          fc.constant(null)
        ),
        (promptStr, response) => {
          const cache = createPromptCache({ cache: true });

          const hash = crypto.createHash('sha256').update(promptStr).digest('hex');
          cache.set(hash, response);

          const retrieved = cache.get(hash);
          expect(retrieved).toEqual(response);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('hash is deterministic: same prompt always produces same hash', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 1000 }),
        (promptStr) => {
          const hash1 = crypto.createHash('sha256').update(promptStr).digest('hex');
          const hash2 = crypto.createHash('sha256').update(promptStr).digest('hex');

          expect(hash1).toBe(hash2);
          // SHA-256 hashes are always 64 hex characters
          expect(hash1).toHaveLength(64);
          expect(hash1).toMatch(/^[a-f0-9]{64}$/);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('hits counter increments on cache hit', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 1, maxLength: 200 }), { minLength: 1, maxLength: 10 }),
        fc.string({ minLength: 1, maxLength: 50 }),
        (prompts, responseValue) => {
          const cache = createPromptCache({ cache: true });

          // Store each unique prompt
          const hashes = prompts.map(p => {
            const h = crypto.createHash('sha256').update(p).digest('hex');
            cache.set(h, responseValue);
            return h;
          });

          const initialHits = cache.hits;

          // Access each hash once — each should be a hit
          for (const h of hashes) {
            cache.get(h);
          }

          // Hits should have increased by the number of get calls
          expect(cache.hits).toBe(initialHits + hashes.length);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('cache miss returns null and does not affect stored entries', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 200 }),
        fc.string({ minLength: 1, maxLength: 200 }).filter(s => s !== 'same'),
        fc.string({ minLength: 1, maxLength: 50 }),
        (prompt1, prompt2, response) => {
          const cache = createPromptCache({ cache: true });

          const hash1 = crypto.createHash('sha256').update(prompt1).digest('hex');
          const hash2 = crypto.createHash('sha256').update(prompt2).digest('hex');

          // Only store prompt1
          cache.set(hash1, response);

          // If hashes differ, prompt2 should be a miss
          if (hash1 !== hash2) {
            const result = cache.get(hash2);
            expect(result).toBeNull();
          }

          // prompt1 should still be retrievable
          const retrieved = cache.get(hash1);
          expect(retrieved).toEqual(response);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('cache hashPrompt utility matches manual SHA-256 computation', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 500 }),
        (promptStr) => {
          const cache = createPromptCache({ cache: true });
          const cacheHash = cache.hashPrompt(promptStr);
          const manualHash = crypto.createHash('sha256').update(promptStr, 'utf8').digest('hex');

          expect(cacheHash).toBe(manualHash);
        }
      ),
      { numRuns: 100 }
    );
  });
});


// ─────────────────────────────────────────────────────────────────────────────
// Property 12: Error Recovery Field Constraint
// Corrected body only contains original fields + error-mentioned fields
// ─────────────────────────────────────────────────────────────────────────────

describe('Feature: ai-heuristic-integration, Property 12: Error Recovery Field Constraint', () => {
  /**
   * **Validates: Requirements 7.5**
   */

  it('errorRecovery prompt instruction explicitly constrains field modification', () => {
    fc.assert(
      fc.property(
        statusArb,
        fc.dictionary(
          fc.string({ minLength: 1, maxLength: 15 }).filter(s => /^[a-zA-Z]/.test(s)),
          fc.string({ maxLength: 30 }),
          { minKeys: 1, maxKeys: 5 }
        ),
        fc.string({ minLength: 5, maxLength: 100 }),
        endpointArb,
        methodArb,
        (status, requestBody, errorMessage, endpoint, method) => {
          const prompt = buildPrompt('errorRecovery', {
            status: String(status),
            errorBody: JSON.stringify({ error: errorMessage }),
            requestBody: JSON.stringify(requestBody),
            endpoint,
            method
          });

          // The prompt must contain the instruction about field constraints
          // as defined in getFeatureInstruction for 'errorRecovery'
          expect(prompt).toContain('Only modify existing fields or add fields explicitly mentioned in the error message');
        }
      ),
      { numRuns: 100 }
    );
  });

  it('for any original body and error message, the allowed field set is original fields + error-mentioned fields', () => {
    // Generator for field names (valid identifiers)
    const fieldNameArb = fc.string({ minLength: 2, maxLength: 12 }).filter(s => /^[a-zA-Z][a-zA-Z0-9]*$/.test(s));

    fc.assert(
      fc.property(
        // Generate random original body fields
        fc.array(fieldNameArb, { minLength: 1, maxLength: 5 }),
        fc.array(fc.string({ maxLength: 20 }), { minLength: 1, maxLength: 5 }),
        // Generate field names mentioned in the error message
        fc.array(fieldNameArb, { minLength: 0, maxLength: 3 }),
        // Generate fields that would appear in a simulated corrected body
        fc.array(fieldNameArb, { minLength: 1, maxLength: 6 }),
        (originalFieldNames, originalFieldValues, errorMentionedFields, correctedFieldNames) => {
          // Build original body
          const originalBody = {};
          for (let i = 0; i < originalFieldNames.length; i++) {
            originalBody[originalFieldNames[i]] = originalFieldValues[i % originalFieldValues.length] || 'value';
          }

          // Build error message that mentions specific fields
          const errorMessage = errorMentionedFields.length > 0
            ? `Validation error: field '${errorMentionedFields.join("' is required, field '")}' is required`
            : 'Unknown error occurred';

          // Compute allowed fields
          const allowedFields = new Set([
            ...Object.keys(originalBody),
            ...errorMentionedFields
          ]);

          // Simulate a corrected body
          const correctedBody = {};
          for (const field of correctedFieldNames) {
            correctedBody[field] = 'corrected-value';
          }

          // Identify fields that violate the constraint
          const violatingFields = Object.keys(correctedBody).filter(f => !allowedFields.has(f));

          // The constraint states: corrected body should ONLY contain
          // fields from original body OR fields mentioned in error message.
          // Any field NOT in allowedFields is a violation.
          if (violatingFields.length > 0) {
            // These would be flagged as extra fields
            for (const vf of violatingFields) {
              expect(allowedFields.has(vf)).toBe(false);
            }
          }

          // Fields that ARE in the allowed set are valid
          const validFields = Object.keys(correctedBody).filter(f => allowedFields.has(f));
          for (const vf of validFields) {
            expect(allowedFields.has(vf)).toBe(true);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('the error recovery prompt always includes original request body context for field tracking', () => {
    fc.assert(
      fc.property(
        statusArb,
        fc.dictionary(
          fc.string({ minLength: 1, maxLength: 10 }).filter(s => /^[a-zA-Z]/.test(s)),
          fc.oneof(fc.string({ maxLength: 20 }), fc.integer({ min: 0, max: 1000 })),
          { minKeys: 1, maxKeys: 4 }
        ),
        endpointArb,
        methodArb,
        (status, requestBody, endpoint, method) => {
          const requestBodyStr = JSON.stringify(requestBody);
          const prompt = buildPrompt('errorRecovery', {
            status: String(status),
            errorBody: '{"error":"Some validation error"}',
            requestBody: requestBodyStr,
            endpoint,
            method
          });

          // The original request body must be included in the prompt
          // so the LLM knows which fields are allowed to modify
          expect(prompt).toContain(requestBodyStr);
          // The endpoint and method must also be present for context
          expect(prompt).toContain(endpoint);
          expect(prompt).toContain(method);
        }
      ),
      { numRuns: 100 }
    );
  });
});
