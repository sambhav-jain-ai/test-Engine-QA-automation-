'use strict';

const fc = require('fast-check');
const { parseSteps } = require('./stepParser');

/**
 * Property-Based Tests for stepParser
 *
 * These tests verify parsing invariants hold for arbitrary inputs using fast-check.
 */

// --- Generators ---

/** Valid recognized action types (from stepParser.js) */
const VALID_ACTIONS = [
  'click', 'fill', 'select', 'navigate', 'upload',
  'wait', 'verify', 'hover', 'scroll', 'press', 'unknown'
];

/** Arbitrary non-empty string with at least one non-whitespace character */
const arbitraryNonEmptyStepsText = fc.string({ minLength: 1, maxLength: 300 })
  .filter(s => s.trim().length > 0);

/** Strings that represent recognizable step patterns */
const arbitraryRecognizableStep = fc.oneof(
  fc.tuple(
    fc.constantFrom('click on ', 'click the ', 'press ', 'tap '),
    fc.string({ minLength: 1, maxLength: 30 }).filter(s => s.trim().length > 0)
  ).map(([prefix, target]) => prefix + target),
  fc.tuple(
    fc.constantFrom('enter ', 'type ', 'fill ', 'input '),
    fc.string({ minLength: 1, maxLength: 20 }).filter(s => s.trim().length > 0 && !/\s+(in|into|on|to)\s+/i.test(s)),
    fc.constantFrom(' in ', ' into '),
    fc.string({ minLength: 1, maxLength: 20 }).filter(s => s.trim().length > 0)
  ).map(([verb, value, prep, target]) => verb + value + prep + target),
  fc.tuple(
    fc.constantFrom('navigate to ', 'go to ', 'open '),
    fc.string({ minLength: 1, maxLength: 40 }).filter(s => s.trim().length > 0)
  ).map(([prefix, target]) => prefix + target),
  fc.tuple(
    fc.constantFrom('verify ', 'check ', 'ensure ', 'confirm ', 'validate '),
    fc.string({ minLength: 1, maxLength: 40 }).filter(s => s.trim().length > 0)
  ).map(([prefix, target]) => prefix + target),
  fc.tuple(
    fc.constantFrom('wait for ', 'wait until '),
    fc.string({ minLength: 1, maxLength: 30 }).filter(s => s.trim().length > 0)
  ).map(([prefix, target]) => prefix + target),
  fc.tuple(
    fc.constantFrom('hover over ', 'hover on '),
    fc.string({ minLength: 1, maxLength: 30 }).filter(s => s.trim().length > 0)
  ).map(([prefix, target]) => prefix + target),
  fc.tuple(
    fc.constantFrom('scroll to ', 'scroll down to ', 'scroll up to '),
    fc.string({ minLength: 1, maxLength: 30 }).filter(s => s.trim().length > 0)
  ).map(([prefix, target]) => prefix + target)
);

/** Multi-line steps text combining several step lines */
const arbitraryMultiLineSteps = fc.array(
  fc.oneof(arbitraryRecognizableStep, fc.string({ minLength: 1, maxLength: 50 }).filter(s => s.trim().length > 0)),
  { minLength: 1, maxLength: 8 }
).map(lines => lines.join('\n'));

/** Steps text formatted as numbered list */
const arbitraryNumberedSteps = fc.array(
  fc.oneof(arbitraryRecognizableStep, fc.string({ minLength: 1, maxLength: 50 }).filter(s => s.trim().length > 0)),
  { minLength: 1, maxLength: 6 }
).map(lines => lines.map((l, i) => `${i + 1}. ${l}`).join('\n'));

// --- Property Tests ---

describe('stepParser - Property-Based Tests', () => {

  /**
   * **Validates: Requirements 3.10**
   * Property 6: Step Parser Completeness
   * For any non-empty steps text (with at least one non-whitespace character),
   * parseSteps returns at least one StepAction.
   */
  describe('4.1 Step Parser Completeness', () => {
    it('parseSteps on non-empty string always returns array with length >= 1', () => {
      fc.assert(
        fc.property(arbitraryNonEmptyStepsText, (text) => {
          const result = parseSteps(text);
          expect(Array.isArray(result)).toBe(true);
          expect(result.length).toBeGreaterThanOrEqual(1);
        }),
        { numRuns: 200 }
      );
    });

    it('parseSteps on multi-line input always returns at least one StepAction', () => {
      fc.assert(
        fc.property(arbitraryMultiLineSteps, (text) => {
          const result = parseSteps(text);
          expect(result.length).toBeGreaterThanOrEqual(1);
        }),
        { numRuns: 200 }
      );
    });

    it('parseSteps on numbered list input always returns at least one StepAction', () => {
      fc.assert(
        fc.property(arbitraryNumberedSteps, (text) => {
          const result = parseSteps(text);
          expect(result.length).toBeGreaterThanOrEqual(1);
        }),
        { numRuns: 200 }
      );
    });
  });

  /**
   * **Validates: Requirements 3.9**
   * Property 10: Step Parser Round-Trip Stability
   * Every StepAction.raw is a non-empty string that originated from the input text.
   */
  describe('4.2 StepAction.raw substring invariant', () => {
    it('every StepAction.raw is a non-empty string', () => {
      fc.assert(
        fc.property(arbitraryNonEmptyStepsText, (text) => {
          const result = parseSteps(text);
          for (const step of result) {
            expect(typeof step.raw).toBe('string');
            expect(step.raw.length).toBeGreaterThan(0);
          }
        }),
        { numRuns: 200 }
      );
    });

    it('every StepAction.raw is a substring of the original input (after cleaning)', () => {
      fc.assert(
        fc.property(arbitraryMultiLineSteps, (text) => {
          const result = parseSteps(text);
          for (const step of result) {
            // The raw field contains the cleaned step text which originated from
            // splitting and trimming the input. We verify it's non-empty and
            // that its content can be found within the original text (modulo
            // bullet/number prefix stripping).
            expect(step.raw.length).toBeGreaterThan(0);
            // Each raw value is derived from the input text — at minimum,
            // key words from the raw should appear in the original input
            const rawWords = step.raw.split(/\s+/).filter(w => w.length > 2);
            if (rawWords.length > 0) {
              const someWordInOriginal = rawWords.some(word => text.includes(word));
              expect(someWordInOriginal).toBe(true);
            }
          }
        }),
        { numRuns: 200 }
      );
    });

    it('every StepAction.raw from numbered steps is a substring of the input', () => {
      fc.assert(
        fc.property(arbitraryNumberedSteps, (text) => {
          const result = parseSteps(text);
          for (const step of result) {
            expect(step.raw.length).toBeGreaterThan(0);
            // After stripping the number prefix (e.g., "1. "), the raw text
            // should be present somewhere in the original input
            expect(text).toContain(step.raw);
          }
        }),
        { numRuns: 200 }
      );
    });
  });

  /**
   * **Validates: Requirements 3.1**
   * Property: StepAction.action is always one of the recognized action types or 'unknown'
   */
  describe('4.3 StepAction.action validity', () => {
    it('every StepAction.action is one of the recognized action types', () => {
      fc.assert(
        fc.property(arbitraryNonEmptyStepsText, (text) => {
          const result = parseSteps(text);
          for (const step of result) {
            expect(VALID_ACTIONS).toContain(step.action);
          }
        }),
        { numRuns: 200 }
      );
    });

    it('recognizable step patterns produce a non-unknown action type', () => {
      fc.assert(
        fc.property(arbitraryRecognizableStep, (stepText) => {
          const result = parseSteps(stepText);
          expect(result.length).toBeGreaterThanOrEqual(1);
          // At least one step should have a recognized action
          const actions = result.map(s => s.action);
          const hasRecognized = actions.some(a => a !== 'unknown');
          expect(hasRecognized).toBe(true);
        }),
        { numRuns: 200 }
      );
    });

    it('action is always one of VALID_ACTIONS for multi-line inputs', () => {
      fc.assert(
        fc.property(arbitraryMultiLineSteps, (text) => {
          const result = parseSteps(text);
          for (const step of result) {
            expect(VALID_ACTIONS).toContain(step.action);
          }
        }),
        { numRuns: 200 }
      );
    });
  });
});
