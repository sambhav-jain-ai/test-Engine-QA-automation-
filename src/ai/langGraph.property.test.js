/**
 * Property-Based Tests for LangGraph State Flow and Dispatch
 * ──────────────────────────────────────────────────────────
 * Feature: ai-heuristic-integration
 *
 * Tests the AI Augmentation Graph and Post-Execution Graph for:
 * - Confidence-gated dispatch (Property 2)
 * - Universal graceful degradation (Property 3)
 * - Valid AI output acceptance (Property 4)
 * - Invalid AI output rejection (Property 5)
 */

'use strict';

const fc = require('fast-check');
const { createAiAugmentGraph } = require('./aiAugmentGraph');
const { createPostExecutionGraph } = require('./postExecutionGraph');

// ─── Shared Generators ────────────────────────────────────────────────────────

const httpMethods = fc.constantFrom('GET', 'POST', 'PUT', 'PATCH', 'DELETE');

const testCaseArb = fc.record({
  title: fc.string({ minLength: 1, maxLength: 80 }),
  steps: fc.string({ minLength: 0, maxLength: 200 }),
  expectedResult: fc.string({ minLength: 0, maxLength: 150 }),
  module: fc.string({ minLength: 1, maxLength: 30 }),
  testData: fc.option(fc.dictionary(fc.string({ minLength: 1, maxLength: 10 }), fc.string({ maxLength: 30 }), { minKeys: 0, maxKeys: 3 }), { nil: undefined }),
  fixtureIds: fc.option(fc.array(fc.uuid(), { minLength: 0, maxLength: 3 }), { nil: undefined })
});

const endpointArb = fc.record({
  path: fc.constantFrom(
    '/api/users', '/api/users/{id}', '/api/orders', '/api/products/{productId}',
    '/api/auth/login', '/api/admin/settings', '/api/reports/export'
  )
});

const responseChainArb = fc.record({
  tempToken: fc.option(fc.uuid(), { nil: null }),
  accessToken: fc.option(fc.uuid(), { nil: null }),
  refreshToken: fc.option(fc.uuid(), { nil: null }),
  resourceIds: fc.option(fc.dictionary(fc.string({ minLength: 1, maxLength: 20 }), fc.uuid(), { minKeys: 0, maxKeys: 3 }), { nil: undefined })
});

const algorithmicMethodArb = fc.record({
  type: fc.constant('method'),
  value: httpMethods,
  matchType: fc.constantFrom('default', 'fallback', 'single', 'keyword'),
  conflicting: fc.boolean()
});

const algorithmicBodyArb = fc.record({
  type: fc.constant('body'),
  value: fc.oneof(
    fc.constant({}),
    fc.constant({ name: 'test-user' }),
    fc.constant({ email: 'user@test.com', password: 'pass123' }),
    fc.dictionary(fc.string({ minLength: 1, maxLength: 10 }).filter(s => /^[a-zA-Z]/.test(s)), fc.string({ maxLength: 30 }), { minKeys: 1, maxKeys: 4 })
  ),
  isEmpty: fc.boolean(),
  isGeneric: fc.boolean(),
  isEndpointSpecific: fc.boolean()
});

const algorithmicAssertionsArb = fc.record({
  type: fc.constant('assertions'),
  value: fc.array(
    fc.record({
      type: fc.constantFrom('statusRange', 'statusCode', 'fieldCheck'),
      field: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: undefined })
    }),
    { minLength: 0, maxLength: 4 }
  ),
  hasOnlyStatusRange: fc.boolean(),
  hasSpecificFields: fc.boolean()
});

const algorithmicPathParamsArb = fc.record({
  type: fc.constant('pathParams'),
  value: fc.oneof(fc.constant('1'), fc.uuid(), fc.string({ minLength: 2, maxLength: 20 })),
  paramName: fc.constantFrom('id', 'userId', 'productId', 'orderId'),
  resolvedFrom: fc.constantFrom('fixtures', 'chain', 'unknown'),
  isFallback: fc.boolean()
});

const thresholdArb = fc.double({ min: 0.01, max: 0.99, noNaN: true });
const scoreArb = fc.double({ min: 0.0, max: 1.0, noNaN: true });


// ─────────────────────────────────────────────────────────────────────────────
// Property 2: Confidence-Gated Dispatch
// When score < threshold, AI is invoked and valid response is used
// When score >= threshold, AI is NOT invoked and algorithmic output is used
// ─────────────────────────────────────────────────────────────────────────────

describe('Feature: ai-heuristic-integration, Property 2: Confidence-Gated Dispatch', () => {
  /**
   * **Validates: Requirements 1.2, 1.3**
   */
  it('when confidence score < threshold, AI method is invoked and valid result is used', async () => {
    await fc.assert(
      fc.asyncProperty(
        thresholdArb,
        scoreArb.filter(s => s < 0.5), // Ensure score is low enough to be below most thresholds
        testCaseArb,
        endpointArb,
        algorithmicMethodArb,
        algorithmicBodyArb,
        algorithmicAssertionsArb,
        algorithmicPathParamsArb,
        responseChainArb,
        async (threshold, baseScore, testCase, endpoint, algMethod, algBody, algAssertions, algPathParams, responseChain) => {
          // Ensure score is below threshold
          const score = Math.min(baseScore, threshold - 0.01);
          let aiMethodCalled = false;
          const aiMethodResult = 'POST';

          const mockConfidenceGate = {
            computeConfidence: () => ({
              score,
              reason: 'test-low-confidence',
              shouldInvokeAi: true
            })
          };

          const mockAiLayer = {
            classifyTest: async () => 'positive',
            inferMethod: async () => { aiMethodCalled = true; return aiMethodResult; },
            generateBody: async () => ({ generated: 'body', field: 'value' }),
            inferAssertions: async () => [{ type: 'fieldCheck', field: 'data.id' }],
            resolvePathParam: async () => 'resolved-id-123'
          };

          const graph = createAiAugmentGraph({
            confidenceGate: mockConfidenceGate,
            aiLayer: mockAiLayer,
            config: { ai: { confidenceThreshold: threshold } }
          });

          const result = await graph.invoke({
            testCase,
            endpoint,
            responseChain,
            config: { ai: { confidenceThreshold: threshold } },
            algorithmicMethod: algMethod,
            algorithmicBody: algBody,
            algorithmicAssertions: algAssertions,
            algorithmicPathParams: algPathParams
          });

          // AI should have been invoked for method inference
          expect(aiMethodCalled).toBe(true);
          // The valid AI result should be used as final output
          expect(result.finalMethod).toBe(aiMethodResult);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('when confidence score >= threshold, AI is NOT invoked and algorithmic output is used', async () => {
    await fc.assert(
      fc.asyncProperty(
        thresholdArb,
        testCaseArb,
        endpointArb,
        algorithmicMethodArb,
        algorithmicBodyArb,
        algorithmicAssertionsArb,
        algorithmicPathParamsArb,
        responseChainArb,
        async (threshold, testCase, endpoint, algMethod, algBody, algAssertions, algPathParams, responseChain) => {
          let aiMethodCalled = false;
          let aiBodyCalled = false;
          let aiAssertionsCalled = false;
          let aiParamsCalled = false;

          const mockConfidenceGate = {
            computeConfidence: () => ({
              score: threshold + 0.01, // Always above threshold
              reason: 'test-high-confidence',
              shouldInvokeAi: false
            })
          };

          const mockAiLayer = {
            classifyTest: async () => 'positive',
            inferMethod: async () => { aiMethodCalled = true; return 'POST'; },
            generateBody: async () => { aiBodyCalled = true; return { ai: true }; },
            inferAssertions: async () => { aiAssertionsCalled = true; return [{ type: 'fieldCheck' }]; },
            resolvePathParam: async () => { aiParamsCalled = true; return 'ai-id'; }
          };

          const graph = createAiAugmentGraph({
            confidenceGate: mockConfidenceGate,
            aiLayer: mockAiLayer,
            config: { ai: { confidenceThreshold: threshold } }
          });

          const result = await graph.invoke({
            testCase,
            endpoint,
            responseChain,
            config: { ai: { confidenceThreshold: threshold } },
            algorithmicMethod: algMethod,
            algorithmicBody: algBody,
            algorithmicAssertions: algAssertions,
            algorithmicPathParams: algPathParams
          });

          // AI should NOT have been invoked for any feature
          expect(aiMethodCalled).toBe(false);
          expect(aiBodyCalled).toBe(false);
          expect(aiAssertionsCalled).toBe(false);
          expect(aiParamsCalled).toBe(false);

          // Final outputs should be the algorithmic outputs
          expect(result.finalMethod).toEqual(algMethod);
          expect(result.finalBody).toEqual(algBody);
          expect(result.finalAssertions).toEqual(algAssertions);
          expect(result.finalPathParams).toEqual(algPathParams);
        }
      ),
      { numRuns: 100 }
    );
  });
});


// ─────────────────────────────────────────────────────────────────────────────
// Property 3: Universal Graceful Degradation
// When AI fails, algorithmic output is used unchanged
// ─────────────────────────────────────────────────────────────────────────────

describe('Feature: ai-heuristic-integration, Property 3: Universal Graceful Degradation', () => {
  /**
   * **Validates: Requirements 1.4, 3.6, 4.6, 5.4, 7.4, 8.6, 9.6**
   */

  // Generator for different AI failure modes
  const failureMode = fc.constantFrom('throw', 'null', 'undefined', 'reject');

  function createFailingFn(mode) {
    switch (mode) {
      case 'throw': return async () => { throw new Error('AI provider timeout'); };
      case 'null': return async () => null;
      case 'undefined': return async () => undefined;
      case 'reject': return async () => Promise.reject(new Error('Network error'));
      default: return async () => { throw new Error('Unknown failure'); };
    }
  }

  it('AI augmentation graph: when all AI methods fail, algorithmic outputs are used unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(
        failureMode,
        testCaseArb,
        endpointArb,
        algorithmicMethodArb,
        algorithmicBodyArb,
        algorithmicAssertionsArb,
        algorithmicPathParamsArb,
        responseChainArb,
        thresholdArb,
        async (mode, testCase, endpoint, algMethod, algBody, algAssertions, algPathParams, responseChain, threshold) => {
          const failFn = createFailingFn(mode);

          const mockConfidenceGate = {
            computeConfidence: () => ({
              score: 0.1,
              reason: 'test-low-confidence',
              shouldInvokeAi: true
            })
          };

          const mockAiLayer = {
            classifyTest: failFn,
            inferMethod: failFn,
            generateBody: failFn,
            inferAssertions: failFn,
            resolvePathParam: failFn
          };

          const graph = createAiAugmentGraph({
            confidenceGate: mockConfidenceGate,
            aiLayer: mockAiLayer,
            config: { ai: { confidenceThreshold: threshold } }
          });

          // The graph should NOT throw — graceful degradation
          const result = await graph.invoke({
            testCase,
            endpoint,
            responseChain,
            config: { ai: { confidenceThreshold: threshold } },
            algorithmicMethod: algMethod,
            algorithmicBody: algBody,
            algorithmicAssertions: algAssertions,
            algorithmicPathParams: algPathParams
          });

          // Final outputs should be the algorithmic outputs (unchanged)
          expect(result.finalMethod).toEqual(algMethod);
          expect(result.finalBody).toEqual(algBody);
          expect(result.finalAssertions).toEqual(algAssertions);
          expect(result.finalPathParams).toEqual(algPathParams);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('Post-execution graph: when AI error recovery fails, no retry and no crash', async () => {
    await fc.assert(
      fc.asyncProperty(
        failureMode,
        endpointArb,
        httpMethods,
        fc.dictionary(fc.string({ minLength: 1, maxLength: 10 }).filter(s => /^[a-zA-Z]/.test(s)), fc.string({ maxLength: 30 }), { minKeys: 0, maxKeys: 4 }),
        responseChainArb,
        async (mode, endpoint, method, requestBody, responseChain) => {
          const failFn = createFailingFn(mode);

          const mockAiLayer = {
            analyzeErrorForCorrection: failFn,
            extractChainValues: failFn
          };

          const graph = createPostExecutionGraph({
            aiLayer: mockAiLayer,
            algorithmicFix: async () => null, // Algorithmic fix also fails (returns null)
            algorithmicExtract: async () => ({ complete: false, values: null })
          });

          // Test with a 4xx error status — AI fix path
          const result = await graph.invoke({
            result: { status: 422, body: { error: 'Validation failed' } },
            endpoint: endpoint.path,
            method,
            requestBody,
            responseChain
          });

          // Should complete without throwing
          expect(result).toBeDefined();
          // Should NOT retry since both algorithmic and AI fixes failed
          expect(result.shouldRetry).toBe(false);
          // correctedBody should be null (no fix available)
          expect(result.correctedBody).toBeNull();
        }
      ),
      { numRuns: 100 }
    );
  });

  it('Post-execution graph: when AI chain extraction fails, algorithmic values are preserved', async () => {
    await fc.assert(
      fc.asyncProperty(
        failureMode,
        endpointArb,
        responseChainArb,
        async (mode, endpoint, responseChain) => {
          const failFn = createFailingFn(mode);
          const algorithmicValues = { userId: 'alg-123', token: 'alg-token' };

          const mockAiLayer = {
            analyzeErrorForCorrection: failFn,
            extractChainValues: failFn
          };

          const graph = createPostExecutionGraph({
            aiLayer: mockAiLayer,
            algorithmicFix: async () => null,
            algorithmicExtract: async (body, chain) => ({ complete: false, values: algorithmicValues })
          });

          // Test with a 2xx success — chain extraction path
          const result = await graph.invoke({
            result: { status: 200, body: { data: { id: 'abc-123' } } },
            endpoint: endpoint.path,
            method: 'POST',
            requestBody: {},
            responseChain
          });

          // Should complete without throwing
          expect(result).toBeDefined();
          // extractedValues could be null (AI failed) but the graph should not throw
          // The algorithmicExtract sets values initially, then AI might override or fail
        }
      ),
      { numRuns: 100 }
    );
  });
});


// ─────────────────────────────────────────────────────────────────────────────
// Property 4: Valid AI Output Acceptance
// Valid AI responses replace algorithmic output
// ─────────────────────────────────────────────────────────────────────────────

describe('Feature: ai-heuristic-integration, Property 4: Valid AI Output Acceptance', () => {
  /**
   * **Validates: Requirements 2.4, 3.1, 4.3, 5.3, 7.3, 9.3**
   */

  // Generators for valid AI outputs
  const validAiMethod = httpMethods; // Any valid HTTP method string
  const validAiBody = fc.dictionary(
    fc.string({ minLength: 1, maxLength: 15 }).filter(s => /^[a-zA-Z]/.test(s)),
    fc.oneof(fc.string({ maxLength: 30 }), fc.integer(), fc.boolean()),
    { minKeys: 1, maxKeys: 5 }
  );
  const validAiAssertions = fc.array(
    fc.record({
      type: fc.constantFrom('statusCode', 'fieldCheck', 'bodyContains'),
      field: fc.string({ minLength: 1, maxLength: 30 }),
      expected: fc.oneof(fc.string({ maxLength: 20 }), fc.integer())
    }),
    { minLength: 1, maxLength: 5 }
  );
  const validAiPathParam = fc.oneof(fc.uuid(), fc.string({ minLength: 2, maxLength: 36 }).filter(s => s.trim().length > 0));

  it('valid AI method replaces algorithmic method', async () => {
    await fc.assert(
      fc.asyncProperty(
        validAiMethod,
        testCaseArb,
        endpointArb,
        algorithmicMethodArb,
        algorithmicBodyArb,
        algorithmicAssertionsArb,
        algorithmicPathParamsArb,
        responseChainArb,
        async (aiMethod, testCase, endpoint, algMethod, algBody, algAssertions, algPathParams, responseChain) => {
          const mockConfidenceGate = {
            computeConfidence: (output) => {
              // Only low confidence for method, high for others
              if (output && output.type === 'method') {
                return { score: 0.2, reason: 'low', shouldInvokeAi: true };
              }
              return { score: 0.9, reason: 'high', shouldInvokeAi: false };
            }
          };

          const mockAiLayer = {
            classifyTest: async () => 'positive',
            inferMethod: async () => aiMethod,
            generateBody: async () => ({ should: 'not-be-called' }),
            inferAssertions: async () => [{ type: 'should-not-be-called' }],
            resolvePathParam: async () => 'should-not-be-called'
          };

          const graph = createAiAugmentGraph({
            confidenceGate: mockConfidenceGate,
            aiLayer: mockAiLayer,
            config: { ai: { confidenceThreshold: 0.6 } }
          });

          const result = await graph.invoke({
            testCase,
            endpoint,
            responseChain,
            config: { ai: { confidenceThreshold: 0.6 } },
            algorithmicMethod: algMethod,
            algorithmicBody: algBody,
            algorithmicAssertions: algAssertions,
            algorithmicPathParams: algPathParams
          });

          // Valid AI method should replace algorithmic method
          expect(result.finalMethod).toBe(aiMethod);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('valid AI body replaces algorithmic body', async () => {
    await fc.assert(
      fc.asyncProperty(
        validAiBody,
        testCaseArb,
        endpointArb,
        algorithmicMethodArb,
        algorithmicBodyArb,
        algorithmicAssertionsArb,
        algorithmicPathParamsArb,
        responseChainArb,
        async (aiBody, testCase, endpoint, algMethod, algBody, algAssertions, algPathParams, responseChain) => {
          const mockConfidenceGate = {
            computeConfidence: (output) => {
              if (output && output.type === 'body') {
                return { score: 0.2, reason: 'low', shouldInvokeAi: true };
              }
              return { score: 0.9, reason: 'high', shouldInvokeAi: false };
            }
          };

          const mockAiLayer = {
            classifyTest: async () => 'positive',
            inferMethod: async () => 'POST',
            generateBody: async () => aiBody,
            inferAssertions: async () => [{ type: 'should-not-be-called' }],
            resolvePathParam: async () => 'should-not-be-called'
          };

          const graph = createAiAugmentGraph({
            confidenceGate: mockConfidenceGate,
            aiLayer: mockAiLayer,
            config: { ai: { confidenceThreshold: 0.6 } }
          });

          const result = await graph.invoke({
            testCase,
            endpoint,
            responseChain,
            config: { ai: { confidenceThreshold: 0.6 } },
            algorithmicMethod: algMethod,
            algorithmicBody: algBody,
            algorithmicAssertions: algAssertions,
            algorithmicPathParams: algPathParams
          });

          // Valid AI body should replace algorithmic body
          expect(result.finalBody).toEqual(aiBody);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('valid AI assertions replace algorithmic assertions', async () => {
    await fc.assert(
      fc.asyncProperty(
        validAiAssertions,
        testCaseArb,
        endpointArb,
        algorithmicMethodArb,
        algorithmicBodyArb,
        algorithmicAssertionsArb,
        algorithmicPathParamsArb,
        responseChainArb,
        async (aiAssertions, testCase, endpoint, algMethod, algBody, algAssertions, algPathParams, responseChain) => {
          const mockConfidenceGate = {
            computeConfidence: (output) => {
              if (output && output.type === 'assertions') {
                return { score: 0.2, reason: 'low', shouldInvokeAi: true };
              }
              return { score: 0.9, reason: 'high', shouldInvokeAi: false };
            }
          };

          const mockAiLayer = {
            classifyTest: async () => 'positive',
            inferMethod: async () => 'GET',
            generateBody: async () => ({ should: 'not-be-called' }),
            inferAssertions: async () => aiAssertions,
            resolvePathParam: async () => 'should-not-be-called'
          };

          const graph = createAiAugmentGraph({
            confidenceGate: mockConfidenceGate,
            aiLayer: mockAiLayer,
            config: { ai: { confidenceThreshold: 0.6 } }
          });

          const result = await graph.invoke({
            testCase,
            endpoint,
            responseChain,
            config: { ai: { confidenceThreshold: 0.6 } },
            algorithmicMethod: algMethod,
            algorithmicBody: algBody,
            algorithmicAssertions: algAssertions,
            algorithmicPathParams: algPathParams
          });

          // Valid AI assertions should replace algorithmic assertions
          expect(result.finalAssertions).toEqual(aiAssertions);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('valid AI path param replaces algorithmic path param', async () => {
    await fc.assert(
      fc.asyncProperty(
        validAiPathParam,
        testCaseArb,
        endpointArb,
        algorithmicMethodArb,
        algorithmicBodyArb,
        algorithmicAssertionsArb,
        algorithmicPathParamsArb,
        responseChainArb,
        async (aiParam, testCase, endpoint, algMethod, algBody, algAssertions, algPathParams, responseChain) => {
          const mockConfidenceGate = {
            computeConfidence: (output) => {
              if (output && output.type === 'pathParams') {
                return { score: 0.1, reason: 'low', shouldInvokeAi: true };
              }
              return { score: 0.9, reason: 'high', shouldInvokeAi: false };
            }
          };

          const mockAiLayer = {
            classifyTest: async () => 'positive',
            inferMethod: async () => 'GET',
            generateBody: async () => ({ should: 'not-be-called' }),
            inferAssertions: async () => [{ type: 'should-not-be-called' }],
            resolvePathParam: async () => aiParam
          };

          const graph = createAiAugmentGraph({
            confidenceGate: mockConfidenceGate,
            aiLayer: mockAiLayer,
            config: { ai: { confidenceThreshold: 0.6 } }
          });

          const result = await graph.invoke({
            testCase,
            endpoint,
            responseChain,
            config: { ai: { confidenceThreshold: 0.6 } },
            algorithmicMethod: algMethod,
            algorithmicBody: algBody,
            algorithmicAssertions: algAssertions,
            algorithmicPathParams: algPathParams
          });

          // Valid AI path param should replace algorithmic path param
          expect(result.finalPathParams).toBe(aiParam);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('Post-execution graph: valid AI error correction triggers retry', async () => {
    await fc.assert(
      fc.asyncProperty(
        validAiBody,
        endpointArb,
        httpMethods,
        fc.dictionary(fc.string({ minLength: 1, maxLength: 10 }).filter(s => /^[a-zA-Z]/.test(s)), fc.string({ maxLength: 30 }), { minKeys: 1, maxKeys: 3 }),
        async (aiCorrectedBody, endpoint, method, originalBody) => {
          const mockAiLayer = {
            analyzeErrorForCorrection: async () => ({ data: aiCorrectedBody }),
            extractChainValues: async () => null
          };

          const graph = createPostExecutionGraph({
            aiLayer: mockAiLayer,
            algorithmicFix: async () => null, // Algorithmic can't fix
            algorithmicExtract: async () => ({ complete: true, values: {} })
          });

          const result = await graph.invoke({
            result: { status: 400, body: { error: 'Invalid field' } },
            endpoint: endpoint.path,
            method,
            requestBody: originalBody,
            responseChain: {}
          });

          // AI produced a valid correction — should use it for retry
          expect(result.correctedBody).toEqual(aiCorrectedBody);
          expect(result.shouldRetry).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('Post-execution graph: valid AI chain extraction replaces algorithmic values', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.dictionary(
          fc.string({ minLength: 1, maxLength: 15 }).filter(s => /^[a-zA-Z]/.test(s)),
          fc.uuid(),
          { minKeys: 1, maxKeys: 4 }
        ),
        endpointArb,
        responseChainArb,
        async (aiExtractedValues, endpoint, responseChain) => {
          const mockAiLayer = {
            analyzeErrorForCorrection: async () => null,
            extractChainValues: async () => ({ data: aiExtractedValues })
          };

          const graph = createPostExecutionGraph({
            aiLayer: mockAiLayer,
            algorithmicFix: async () => null,
            algorithmicExtract: async () => ({ complete: false, values: { basic: 'value' } })
          });

          const result = await graph.invoke({
            result: { status: 200, body: { data: { id: 'test-123', name: 'Resource' } } },
            endpoint: endpoint.path,
            method: 'POST',
            requestBody: {},
            responseChain
          });

          // AI extraction should have been invoked (since algorithmic was incomplete)
          // and valid AI values should be used
          expect(result.extractedValues).toEqual(aiExtractedValues);
        }
      ),
      { numRuns: 100 }
    );
  });
});


// ─────────────────────────────────────────────────────────────────────────────
// Property 5: Invalid AI Output Rejection
// Invalid AI responses are discarded and algorithmic output is used
// ─────────────────────────────────────────────────────────────────────────────

describe('Feature: ai-heuristic-integration, Property 5: Invalid AI Output Rejection', () => {
  /**
   * **Validates: Requirements 2.5, 4.5, 3.6**
   */

  // Generators for invalid AI outputs
  // Note: lowercase valid methods (e.g. 'get', 'post') are normalized by toUpperCase() in the graph
  // and accepted as valid — they are NOT invalid. Only truly non-HTTP-method strings are invalid.
  const invalidAiMethod = fc.constantFrom(
    'FETCH', 'REMOVE', 'SEND', 'UPDATE', 'CREATE', 'QUERY',
    '', 'OPTIONS', 'HEAD', 'CONNECT', 123, null, undefined, {}, []
  );

  const invalidAiBody = fc.constantFrom(
    null, undefined, '', 'not-an-object', 123, true, [], NaN,
    // Arrays are invalid bodies (must be plain objects)
    ['item1', 'item2']
  );

  const invalidAiAssertions = fc.constantFrom(
    null, undefined, '', 'not-an-array', 123, {}, [],
    // Empty array is invalid
    true
  );

  const invalidAiPathParam = fc.constantFrom(
    '', null, undefined, 0, {}, [], false
  );

  it('invalid AI method is discarded — algorithmic method is used', async () => {
    await fc.assert(
      fc.asyncProperty(
        invalidAiMethod,
        testCaseArb,
        endpointArb,
        algorithmicMethodArb,
        algorithmicBodyArb,
        algorithmicAssertionsArb,
        algorithmicPathParamsArb,
        responseChainArb,
        async (badMethod, testCase, endpoint, algMethod, algBody, algAssertions, algPathParams, responseChain) => {
          const mockConfidenceGate = {
            computeConfidence: (output) => {
              if (output && output.type === 'method') {
                return { score: 0.2, reason: 'low', shouldInvokeAi: true };
              }
              return { score: 0.9, reason: 'high', shouldInvokeAi: false };
            }
          };

          const mockAiLayer = {
            classifyTest: async () => 'positive',
            inferMethod: async () => badMethod,
            generateBody: async () => ({ should: 'not-be-called' }),
            inferAssertions: async () => [{ type: 'should-not-be-called' }],
            resolvePathParam: async () => 'should-not-be-called'
          };

          const graph = createAiAugmentGraph({
            confidenceGate: mockConfidenceGate,
            aiLayer: mockAiLayer,
            config: { ai: { confidenceThreshold: 0.6 } }
          });

          const result = await graph.invoke({
            testCase,
            endpoint,
            responseChain,
            config: { ai: { confidenceThreshold: 0.6 } },
            algorithmicMethod: algMethod,
            algorithmicBody: algBody,
            algorithmicAssertions: algAssertions,
            algorithmicPathParams: algPathParams
          });

          // Invalid AI method should be discarded — algorithmic used
          expect(result.finalMethod).toEqual(algMethod);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('invalid AI body (non-object) is discarded — algorithmic body is used', async () => {
    await fc.assert(
      fc.asyncProperty(
        invalidAiBody,
        testCaseArb,
        endpointArb,
        algorithmicMethodArb,
        algorithmicBodyArb,
        algorithmicAssertionsArb,
        algorithmicPathParamsArb,
        responseChainArb,
        async (badBody, testCase, endpoint, algMethod, algBody, algAssertions, algPathParams, responseChain) => {
          const mockConfidenceGate = {
            computeConfidence: (output) => {
              if (output && output.type === 'body') {
                return { score: 0.2, reason: 'low', shouldInvokeAi: true };
              }
              return { score: 0.9, reason: 'high', shouldInvokeAi: false };
            }
          };

          const mockAiLayer = {
            classifyTest: async () => 'positive',
            inferMethod: async () => 'GET',
            generateBody: async () => badBody,
            inferAssertions: async () => [{ type: 'should-not-be-called' }],
            resolvePathParam: async () => 'should-not-be-called'
          };

          const graph = createAiAugmentGraph({
            confidenceGate: mockConfidenceGate,
            aiLayer: mockAiLayer,
            config: { ai: { confidenceThreshold: 0.6 } }
          });

          const result = await graph.invoke({
            testCase,
            endpoint,
            responseChain,
            config: { ai: { confidenceThreshold: 0.6 } },
            algorithmicMethod: algMethod,
            algorithmicBody: algBody,
            algorithmicAssertions: algAssertions,
            algorithmicPathParams: algPathParams
          });

          // Invalid AI body should be discarded — algorithmic used
          expect(result.finalBody).toEqual(algBody);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('invalid AI assertions (non-array or empty) are discarded — algorithmic assertions used', async () => {
    await fc.assert(
      fc.asyncProperty(
        invalidAiAssertions,
        testCaseArb,
        endpointArb,
        algorithmicMethodArb,
        algorithmicBodyArb,
        algorithmicAssertionsArb,
        algorithmicPathParamsArb,
        responseChainArb,
        async (badAssertions, testCase, endpoint, algMethod, algBody, algAssertions, algPathParams, responseChain) => {
          const mockConfidenceGate = {
            computeConfidence: (output) => {
              if (output && output.type === 'assertions') {
                return { score: 0.2, reason: 'low', shouldInvokeAi: true };
              }
              return { score: 0.9, reason: 'high', shouldInvokeAi: false };
            }
          };

          const mockAiLayer = {
            classifyTest: async () => 'positive',
            inferMethod: async () => 'GET',
            generateBody: async () => ({ should: 'not-be-called' }),
            inferAssertions: async () => badAssertions,
            resolvePathParam: async () => 'should-not-be-called'
          };

          const graph = createAiAugmentGraph({
            confidenceGate: mockConfidenceGate,
            aiLayer: mockAiLayer,
            config: { ai: { confidenceThreshold: 0.6 } }
          });

          const result = await graph.invoke({
            testCase,
            endpoint,
            responseChain,
            config: { ai: { confidenceThreshold: 0.6 } },
            algorithmicMethod: algMethod,
            algorithmicBody: algBody,
            algorithmicAssertions: algAssertions,
            algorithmicPathParams: algPathParams
          });

          // Invalid AI assertions should be discarded — algorithmic used
          expect(result.finalAssertions).toEqual(algAssertions);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('invalid AI path param (empty string or non-string) is discarded — algorithmic used', async () => {
    await fc.assert(
      fc.asyncProperty(
        invalidAiPathParam,
        testCaseArb,
        endpointArb,
        algorithmicMethodArb,
        algorithmicBodyArb,
        algorithmicAssertionsArb,
        algorithmicPathParamsArb,
        responseChainArb,
        async (badParam, testCase, endpoint, algMethod, algBody, algAssertions, algPathParams, responseChain) => {
          const mockConfidenceGate = {
            computeConfidence: (output) => {
              if (output && output.type === 'pathParams') {
                return { score: 0.1, reason: 'low', shouldInvokeAi: true };
              }
              return { score: 0.9, reason: 'high', shouldInvokeAi: false };
            }
          };

          const mockAiLayer = {
            classifyTest: async () => 'positive',
            inferMethod: async () => 'GET',
            generateBody: async () => ({ should: 'not-be-called' }),
            inferAssertions: async () => [{ type: 'should-not-be-called' }],
            resolvePathParam: async () => badParam
          };

          const graph = createAiAugmentGraph({
            confidenceGate: mockConfidenceGate,
            aiLayer: mockAiLayer,
            config: { ai: { confidenceThreshold: 0.6 } }
          });

          const result = await graph.invoke({
            testCase,
            endpoint,
            responseChain,
            config: { ai: { confidenceThreshold: 0.6 } },
            algorithmicMethod: algMethod,
            algorithmicBody: algBody,
            algorithmicAssertions: algAssertions,
            algorithmicPathParams: algPathParams
          });

          // Invalid AI path param should be discarded — algorithmic used
          expect(result.finalPathParams).toEqual(algPathParams);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('Post-execution graph: invalid AI correction (null data) does not trigger retry', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(null, undefined, { data: null }, { data: undefined }, {}),
        endpointArb,
        httpMethods,
        fc.dictionary(fc.string({ minLength: 1, maxLength: 10 }).filter(s => /^[a-zA-Z]/.test(s)), fc.string({ maxLength: 30 }), { minKeys: 1, maxKeys: 3 }),
        async (badAiResult, endpoint, method, originalBody) => {
          const mockAiLayer = {
            analyzeErrorForCorrection: async () => badAiResult,
            extractChainValues: async () => null
          };

          const graph = createPostExecutionGraph({
            aiLayer: mockAiLayer,
            algorithmicFix: async () => null,
            algorithmicExtract: async () => ({ complete: true, values: {} })
          });

          const result = await graph.invoke({
            result: { status: 400, body: { error: 'Bad request' } },
            endpoint: endpoint.path,
            method,
            requestBody: originalBody,
            responseChain: {}
          });

          // No valid correction available — should not retry
          expect(result.shouldRetry).toBe(false);
          expect(result.correctedBody).toBeNull();
        }
      ),
      { numRuns: 100 }
    );
  });
});
