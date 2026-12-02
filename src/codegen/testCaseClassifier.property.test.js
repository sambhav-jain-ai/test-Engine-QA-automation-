'use strict';

const fc = require('fast-check');
const { classifyTestCase, classifyAll, UI_KEYWORDS, ENDPOINT_PATTERNS } = require('./testCaseClassifier');

/**
 * Property-Based Tests for testCaseClassifier
 *
 * These tests verify invariants hold for arbitrary inputs using fast-check.
 */

// --- Generators ---

/** Arbitrary test case with random string fields */
const arbitraryTestCase = fc.record({
  id: fc.string({ minLength: 1, maxLength: 20 }),
  title: fc.string({ minLength: 0, maxLength: 100 }),
  steps: fc.string({ minLength: 0, maxLength: 200 }),
  endpoints: fc.string({ minLength: 0, maxLength: 100 }),
  testType: fc.oneof(
    fc.constant(''),
    fc.constant('UI'),
    fc.constant('Functional'),
    fc.constant('API'),
    fc.constant('Integration'),
    fc.string({ minLength: 0, maxLength: 20 })
  )
});

/** Arbitrary test case with a valid endpoint path (starts with /) */
const arbitraryTestCaseWithEndpoint = fc.record({
  id: fc.string({ minLength: 1, maxLength: 20 }),
  title: fc.string({ minLength: 0, maxLength: 100 }),
  steps: fc.string({ minLength: 0, maxLength: 200 }),
  endpoints: fc.tuple(
    fc.constantFrom('/', '/api/', '/v1/', '/v2/', '/v3/'),
    fc.string({ minLength: 1, maxLength: 50 }).map(s => s.replace(/\s/g, '-'))
  ).map(([prefix, path]) => prefix + path),
  testType: fc.oneof(
    fc.constant(''),
    fc.constant('UI'),
    fc.constant('Functional'),
    fc.constant('API'),
    fc.string({ minLength: 0, maxLength: 20 })
  )
});

/** Arbitrary test case with a UI keyword in steps and empty endpoints */
const arbitraryTestCaseWithUiKeyword = fc.record({
  id: fc.string({ minLength: 1, maxLength: 20 }),
  title: fc.string({ minLength: 0, maxLength: 50 }),
  steps: fc.tuple(
    fc.string({ minLength: 0, maxLength: 30 }),
    fc.constantFrom(...UI_KEYWORDS),
    fc.string({ minLength: 0, maxLength: 30 })
  ).map(([before, keyword, after]) => `${before} ${keyword} ${after}`),
  endpoints: fc.constant(''),
  testType: fc.oneof(
    fc.constant(''),
    fc.string({ minLength: 0, maxLength: 20 }).filter(s => {
      const norm = s.trim().toLowerCase();
      return norm !== 'ui' && norm !== 'functional';
    })
  )
});

/** Array of test cases with valid IDs for classifyAll */
const arbitraryTestCaseArray = fc.array(
  fc.record({
    id: fc.string({ minLength: 1, maxLength: 20 }).filter(s => s.trim() !== ''),
    title: fc.string({ minLength: 0, maxLength: 100 }),
    steps: fc.string({ minLength: 0, maxLength: 200 }),
    endpoints: fc.string({ minLength: 0, maxLength: 100 }),
    testType: fc.oneof(
      fc.constant(''),
      fc.constant('UI'),
      fc.constant('Functional'),
      fc.constant('API'),
      fc.string({ minLength: 0, maxLength: 20 })
    )
  }),
  { minLength: 0, maxLength: 30 }
);

// --- Property Tests ---

describe('testCaseClassifier - Property-Based Tests', () => {

  /**
   * **Validates: Requirements 1.1**
   * Property 2: Classification Label Validity
   * classifyTestCase always returns a valid label (one of 'ui', 'backend', 'mixed')
   */
  describe('2.1 Label Validity', () => {
    it('classifyTestCase always returns a valid label for arbitrary inputs', () => {
      fc.assert(
        fc.property(arbitraryTestCase, (testCase) => {
          const result = classifyTestCase(testCase);
          expect(['ui', 'backend', 'mixed']).toContain(result.label);
        }),
        { numRuns: 200 }
      );
    });
  });

  /**
   * **Validates: Requirements 1.7**
   * Property 3: Confidence Range Invariant
   * confidence is always in range [0.0, 1.0]
   */
  describe('2.2 Confidence Range', () => {
    it('confidence is always in range [0.0, 1.0] for arbitrary inputs', () => {
      fc.assert(
        fc.property(arbitraryTestCase, (testCase) => {
          const result = classifyTestCase(testCase);
          expect(result.confidence).toBeGreaterThanOrEqual(0.0);
          expect(result.confidence).toBeLessThanOrEqual(1.0);
        }),
        { numRuns: 200 }
      );
    });
  });

  /**
   * **Validates: Requirements 1.2, 1.8**
   * Property 1: Classification Completeness
   * classifyAll summary counts sum to input array length
   */
  describe('2.3 Summary Counts', () => {
    it('classifyAll summary counts (ui + backend + mixed) sum to classifications length', async () => {
      await fc.assert(
        fc.asyncProperty(arbitraryTestCaseArray, async (testCases) => {
          const result = await classifyAll(testCases);
          const { summary, classifications } = result;
          expect(summary.ui + summary.backend + summary.mixed).toBe(summary.total);
          expect(summary.total).toBe(classifications.length);
        }),
        { numRuns: 100 }
      );
    });
  });

  /**
   * **Validates: Requirements 1.3**
   * Property 4: Endpoint Signal Determinism
   * non-empty endpoints field with path pattern never produces pure "ui" label
   */
  describe('2.4 Endpoint Signal Determinism', () => {
    it('non-empty endpoints with path pattern never produces pure "ui" label', () => {
      fc.assert(
        fc.property(arbitraryTestCaseWithEndpoint, (testCase) => {
          const result = classifyTestCase(testCase);
          expect(result.label).not.toBe('ui');
          expect(['backend', 'mixed']).toContain(result.label);
        }),
        { numRuns: 200 }
      );
    });
  });

  /**
   * **Validates: Requirements 1.4**
   * Property 5: UI Keyword Signal Determinism
   * UI keywords in steps with empty endpoints always produces "ui" label
   */
  describe('2.5 UI Keyword Signal Determinism', () => {
    it('steps with UI keyword and empty endpoints always produces "ui" label', () => {
      fc.assert(
        fc.property(arbitraryTestCaseWithUiKeyword, (testCase) => {
          const result = classifyTestCase(testCase);
          expect(result.label).toBe('ui');
        }),
        { numRuns: 200 }
      );
    });
  });
});
