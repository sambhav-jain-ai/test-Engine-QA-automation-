/**
 * Property-Based Tests for ConfidenceGate and CircuitBreaker
 * ──────────────────────────────────────────────────────────
 * Feature: ai-heuristic-integration
 *
 * Uses fast-check to validate universal correctness properties
 * across arbitrary inputs.
 */

'use strict';

const fc = require('fast-check');
const { computeConfidence } = require('./confidenceGate');
const { createCircuitBreaker } = require('./circuitBreaker');

/**
 * Generators for algorithmicOutput objects
 */
const methodMatchTypes = fc.oneof(
  fc.constant('default'),
  fc.constant('fallback'),
  fc.constant('pathRule'),
  fc.constant('single'),
  fc.constant('keyword'),
  fc.constant('unknown'),
  fc.string({ minLength: 1, maxLength: 20 })
);

const httpMethods = fc.oneof(
  fc.constant('GET'),
  fc.constant('POST'),
  fc.constant('PUT'),
  fc.constant('PATCH'),
  fc.constant('DELETE')
);

const methodOutput = fc.record({
  type: fc.constant('method'),
  value: httpMethods,
  matchType: methodMatchTypes,
  conflicting: fc.boolean()
});

const bodyValue = fc.oneof(
  fc.constant({}),
  fc.constant({ name: 'test-user' }),
  fc.constant({ name: 'test-something-123' }),
  fc.constant({ email: 'user@example.com', phone: '555-1234' }),
  fc.constant({ email: 'admin@test.com', password: 'pass123' }),
  fc.dictionary(
    fc.string({ minLength: 1, maxLength: 15 }).filter(s => /^[a-zA-Z]/.test(s)),
    fc.oneof(fc.string({ maxLength: 50 }), fc.integer(), fc.boolean()),
    { minKeys: 0, maxKeys: 5 }
  )
);

const bodyOutput = fc.record({
  type: fc.constant('body'),
  value: bodyValue,
  isEmpty: fc.boolean(),
  isGeneric: fc.boolean(),
  isEndpointSpecific: fc.boolean()
});

const assertionType = fc.oneof(
  fc.constant('statusRange'),
  fc.constant('statusCode'),
  fc.constant('fieldCheck'),
  fc.constant('bodyContains')
);

const assertionItem = fc.record({
  type: assertionType,
  field: fc.option(fc.string({ minLength: 1, maxLength: 30 }), { nil: undefined }),
  expected: fc.option(fc.oneof(fc.string({ maxLength: 30 }), fc.integer()), { nil: undefined }),
  min: fc.option(fc.integer({ min: 100, max: 599 }), { nil: undefined }),
  max: fc.option(fc.integer({ min: 100, max: 599 }), { nil: undefined })
});

const assertionsOutput = fc.record({
  type: fc.constant('assertions'),
  value: fc.array(assertionItem, { minLength: 0, maxLength: 5 }),
  hasOnlyStatusRange: fc.boolean(),
  hasSpecificFields: fc.boolean()
});

const pathParamResolvedFrom = fc.oneof(
  fc.constant('fixtures'),
  fc.constant('chain'),
  fc.constant('responseChain'),
  fc.constant('testData'),
  fc.constant('unknown'),
  fc.constant(undefined)
);

const pathParamValue = fc.oneof(
  fc.constant('1'),
  fc.constant(1),
  fc.string({ minLength: 2, maxLength: 36 }),
  fc.uuid()
);

const pathParamsOutput = fc.record({
  type: fc.constant('pathParams'),
  value: pathParamValue,
  resolvedFrom: pathParamResolvedFrom,
  isFallback: fc.boolean()
});

const anyAlgorithmicOutput = fc.oneof(
  methodOutput,
  bodyOutput,
  assertionsOutput,
  pathParamsOutput,
  // Unknown types
  fc.record({
    type: fc.string({ minLength: 1, maxLength: 20 }).filter(t => !['method', 'body', 'assertions', 'pathParams'].includes(t))
  }),
  // Edge cases: null-like objects
  fc.constant({}),
  fc.constant({ type: undefined })
);

const contextArb = fc.record({
  title: fc.string({ maxLength: 100 }),
  steps: fc.string({ maxLength: 200 }),
  endpoint: fc.string({ maxLength: 100 })
});

const thresholdArb = fc.double({ min: 0.0, max: 1.0, noNaN: true });

// ─────────────────────────────────────────────────────────────────────────────
// Property 1: Confidence Score Bounds
// For any algorithmicOutput and context, computeConfidence() returns a score
// in [0.0, 1.0]
// ─────────────────────────────────────────────────────────────────────────────

describe('Feature: ai-heuristic-integration, Property 1: Confidence Score Bounds', () => {
  /**
   * **Validates: Requirements 1.1**
   */
  it('computeConfidence() always returns a score in [0.0, 1.0] for any valid output and context', () => {
    fc.assert(
      fc.property(
        anyAlgorithmicOutput,
        contextArb,
        thresholdArb,
        (algorithmicOutput, context, threshold) => {
          const result = computeConfidence(algorithmicOutput, context, threshold);

          // Score must be a number
          expect(typeof result.score).toBe('number');
          // Score must be in [0.0, 1.0]
          expect(result.score).toBeGreaterThanOrEqual(0.0);
          expect(result.score).toBeLessThanOrEqual(1.0);
          // Must return a reason string
          expect(typeof result.reason).toBe('string');
          // shouldInvokeAi must be a boolean
          expect(typeof result.shouldInvokeAi).toBe('boolean');
          // shouldInvokeAi must be consistent with score and threshold
          expect(result.shouldInvokeAi).toBe(result.score < threshold);
        }
      ),
      { numRuns: 200 }
    );
  });

  it('computeConfidence() returns score in [0.0, 1.0] even for null/undefined inputs', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(null), fc.constant(undefined), fc.constant(0), fc.constant('')),
        contextArb,
        (badInput, context) => {
          const result = computeConfidence(badInput, context);

          expect(result.score).toBeGreaterThanOrEqual(0.0);
          expect(result.score).toBeLessThanOrEqual(1.0);
          expect(typeof result.shouldInvokeAi).toBe('boolean');
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Property 9: Circuit Breaker Activation
// For any sequence with 3+ consecutive failures in 60s, breaker transitions to
// open and subsequent calls are skipped
// ─────────────────────────────────────────────────────────────────────────────

describe('Feature: ai-heuristic-integration, Property 9: Circuit Breaker Activation', () => {
  /**
   * **Validates: Requirements 11.2, 11.3**
   */
  it('transitions to open after 3+ consecutive failures within 60s window', () => {
    fc.assert(
      fc.property(
        // Generate a sequence of actions: at least 3 failures followed by optional more
        fc.integer({ min: 3, max: 20 }),
        (failureCount) => {
          const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

          // Breaker starts closed
          expect(breaker.state).toBe('closed');
          expect(breaker.isOpen).toBe(false);

          // Record consecutive failures (all within 60s since they're immediate)
          for (let i = 0; i < failureCount; i++) {
            breaker.recordFailure();
          }

          // After 3+ consecutive failures, breaker must be open
          expect(breaker.state).toBe('open');
          expect(breaker.isOpen).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('remains closed with fewer than threshold consecutive failures', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 2 }),
        (failureCount) => {
          const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

          for (let i = 0; i < failureCount; i++) {
            breaker.recordFailure();
          }

          // With fewer than 3 failures, breaker stays closed
          expect(breaker.state).toBe('closed');
          expect(breaker.isOpen).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('once open, subsequent recordSuccess/recordFailure calls do not change state', () => {
    fc.assert(
      fc.property(
        fc.array(fc.oneof(fc.constant('success'), fc.constant('failure')), { minLength: 1, maxLength: 20 }),
        (subsequentActions) => {
          const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

          // Trip the breaker
          breaker.recordFailure();
          breaker.recordFailure();
          breaker.recordFailure();
          expect(breaker.isOpen).toBe(true);

          // Any subsequent actions should not change state
          for (const action of subsequentActions) {
            if (action === 'success') {
              breaker.recordSuccess();
            } else {
              breaker.recordFailure();
            }
          }

          // Still open — once open, stays open for the rest of the run
          expect(breaker.state).toBe('open');
          expect(breaker.isOpen).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('a success resets the consecutive failure count (breaker stays closed)', () => {
    fc.assert(
      fc.property(
        // Generate sequences of 1-2 failures interspersed with successes
        fc.array(
          fc.tuple(
            fc.integer({ min: 1, max: 2 }), // failures before success
            fc.constant('success')
          ),
          { minLength: 1, maxLength: 10 }
        ),
        (sequences) => {
          const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

          for (const [failCount] of sequences) {
            for (let i = 0; i < failCount; i++) {
              breaker.recordFailure();
            }
            breaker.recordSuccess();
          }

          // Never reached 3 consecutive failures — breaker stays closed
          expect(breaker.state).toBe('closed');
          expect(breaker.isOpen).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('respects configurable failureThreshold', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        (threshold) => {
          const breaker = createCircuitBreaker({ failureThreshold: threshold, windowMs: 60000 });

          // Record exactly threshold failures
          for (let i = 0; i < threshold; i++) {
            breaker.recordFailure();
          }

          expect(breaker.isOpen).toBe(true);

          // Record threshold - 1 failures on a fresh breaker (should stay closed)
          const breaker2 = createCircuitBreaker({ failureThreshold: threshold, windowMs: 60000 });
          for (let i = 0; i < threshold - 1; i++) {
            breaker2.recordFailure();
          }

          expect(breaker2.isOpen).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Property 10: Confidence Scoring Penalizes Genericity
// Generic body scores lower than specific body
// ─────────────────────────────────────────────────────────────────────────────

describe('Feature: ai-heuristic-integration, Property 10: Confidence Scoring Penalizes Genericity', () => {
  /**
   * **Validates: Requirements 12.5**
   */

  // Generator for generic bodies: either empty or { name: "test-..." }
  const genericBodyOutput = fc.oneof(
    fc.constant({ type: 'body', value: {}, isEmpty: true }),
    fc.record({
      type: fc.constant('body'),
      value: fc.constantFrom(
        { name: 'test-user' },
        { name: 'test-item-123' },
        { name: 'test-resource' },
        { name: 'test-abc' }
      ),
      isGeneric: fc.constant(true)
    })
  );

  // Generator for specific bodies: multiple resource-specific fields
  const specificBodyOutput = fc.record({
    type: fc.constant('body'),
    value: fc.constantFrom(
      { email: 'user@example.com', phone: '+1234567890', role: 'admin' },
      { firstName: 'John', lastName: 'Doe', age: 30, address: '123 Main St' },
      { username: 'testuser', password: 'secret123', confirmPassword: 'secret123' },
      { title: 'New Post', content: 'Body content here', category: 'tech' },
      { amount: 100, currency: 'USD', recipient: 'user-456' }
    ),
    isEndpointSpecific: fc.constant(false)
  });

  it('generic body always scores lower than specific body', () => {
    fc.assert(
      fc.property(
        genericBodyOutput,
        specificBodyOutput,
        contextArb,
        (genericOutput, specificOutput, context) => {
          const genericResult = computeConfidence(genericOutput, context);
          const specificResult = computeConfidence(specificOutput, context);

          // Generic must score strictly lower than specific
          expect(genericResult.score).toBeLessThan(specificResult.score);
        }
      ),
      { numRuns: 200 }
    );
  });

  it('empty body {} scores lower than generic { name: "test-..." } body', () => {
    fc.assert(
      fc.property(
        contextArb,
        fc.constantFrom('test-user', 'test-item', 'test-resource-456', 'test-abc'),
        (context, testName) => {
          const emptyOutput = { type: 'body', value: {}, isEmpty: true };
          const genericOutput = { type: 'body', value: { name: testName }, isGeneric: true };

          const emptyResult = computeConfidence(emptyOutput, context);
          const genericResult = computeConfidence(genericOutput, context);

          // Empty (0.1) must score lower than generic (0.3)
          expect(emptyResult.score).toBeLessThan(genericResult.score);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('endpoint-specific body scores higher than generic body', () => {
    fc.assert(
      fc.property(
        contextArb,
        (context) => {
          const genericOutput = { type: 'body', value: { name: 'test-item' }, isGeneric: true };
          const specificOutput = {
            type: 'body',
            value: { email: 'admin@test.com', password: 'pass123' },
            isEndpointSpecific: true
          };

          const genericResult = computeConfidence(genericOutput, context);
          const specificResult = computeConfidence(specificOutput, context);

          // Endpoint-specific (0.95) must score higher than generic (0.3)
          expect(specificResult.score).toBeGreaterThan(genericResult.score);
        }
      ),
      { numRuns: 100 }
    );
  });
});
