'use strict';

/**
 * crawlMapExecute.property12.test.js
 * ────────────────────────────────────
 * Property-based test for the Pipeline Orchestrator module.
 * Uses vitest + fast-check with dependency injection (_deps).
 *
 * Property 12: Phase transition logging
 * For any execution, `onLog` is called with messages for Phase 1 start,
 * Phase 1→2 transition, Phase 2→3 transition, and completion.
 *
 * **Validates: Requirements 7.5**
 */

// Mock logger to suppress console output during tests
vi.mock('../utils/logger', () => ({
  info: vi.fn()
}));

const fc = require('fast-check');
const { runCrawlMapExecute } = require('./crawlMapExecute');

// ─── Shared Helpers ──────────────────────────────────────────────────────────

function makeDeps(overrides = {}) {
  return {
    loadSuiteCases: vi.fn().mockResolvedValue([
      { id: 'TC-001', title: 'Test', steps: 'Do something', expectedResult: 'Done' }
    ]),
    classifyAll: vi.fn().mockResolvedValue({
      classifications: [
        { label: 'ui', testCase: { id: 'TC-001', title: 'Test', steps: 'Do something', expectedResult: 'Done' } }
      ]
    }),
    crawlSite: vi.fn().mockResolvedValue({
      pages: [{ url: 'http://localhost/', title: 'Home', elements: [], navPath: [] }],
      metadata: { pageCount: 1, elementCount: 0, duration: 0, baseUrl: 'http://localhost' }
    }),
    mapTestCases: vi.fn().mockResolvedValue({
      success: true,
      mappings: [{ testId: 'TC-001', pageUrl: 'http://localhost/', navInstructions: 'Go', confidence: 0.9 }]
    }),
    executeUiTest: vi.fn().mockResolvedValue({ passed: true, steps: [] }),
    parseSteps: vi.fn().mockReturnValue([]),
    createAiLayer: vi.fn().mockReturnValue({ provider: {} }),
    delay: vi.fn().mockResolvedValue(undefined),
    ...overrides
  };
}

// ─── Generators ──────────────────────────────────────────────────────────────

const testCaseIdArb = fc.tuple(
  fc.constantFrom('TC', 'ADM', 'USR', 'UI'),
  fc.integer({ min: 1, max: 999 }).map(n => String(n).padStart(3, '0'))
).map(([prefix, num]) => `${prefix}-${num}`);

const testCaseArb = testCaseIdArb.map(id => ({
  id,
  title: `Test ${id}`,
  steps: 'Step 1: Do something',
  expectedResult: 'Should work'
}));

const pageArb = fc.integer({ min: 1, max: 100 }).map(i => ({
  url: `http://localhost/page-${i}`,
  title: `Page ${i}`,
  elements: [],
  navPath: []
}));

// ============================================================================
// Property 12: Phase transition logging
// **Validates: Requirements 7.5**
// ============================================================================

describe('Property 12: Phase transition logging', () => {
  test('logs all 4 phase transition messages in order for successful executions', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(testCaseArb, { minLength: 1, maxLength: 5 }),
        fc.array(pageArb, { minLength: 1, maxLength: 5 }),
        fc.integer({ min: 1, max: 5 }),
        async (testCases, pages, mappingCount) => {
          const logMessages = [];
          const onLog = (msg) => logMessages.push(msg);

          const classifications = testCases.map(tc => ({ label: 'ui', testCase: tc }));
          const actualMappingCount = Math.min(mappingCount, testCases.length);
          const mappings = testCases.slice(0, actualMappingCount).map(tc => ({
            testId: tc.id,
            pageUrl: pages[0].url,
            navInstructions: 'Navigate there',
            confidence: 0.9
          }));

          const deps = makeDeps({
            loadSuiteCases: vi.fn().mockResolvedValue(testCases),
            classifyAll: vi.fn().mockResolvedValue({ classifications }),
            crawlSite: vi.fn().mockResolvedValue({
              pages,
              metadata: { pageCount: pages.length, elementCount: 0, duration: 100, baseUrl: 'http://localhost' }
            }),
            mapTestCases: vi.fn().mockResolvedValue({ success: true, mappings }),
            executeUiTest: vi.fn().mockResolvedValue({ passed: true, steps: [] })
          });

          await runCrawlMapExecute({
            suiteDir: '/fake/suite',
            config: { crawl: { pacingDelay: 0 } },
            runId: 'test-run',
            runtime: {},
            onLog,
            _deps: deps
          });

          const hasPhase1Start = logMessages.some(m => m.includes('Phase 1: Deep crawl starting'));
          const hasPhase1to2 = logMessages.some(m => m.includes('Site map produced'));
          const hasPhase2to3 = logMessages.some(m => m.includes('Mappings ready'));
          const hasCompletion = logMessages.some(m => m.includes('Pipeline complete'));

          expect(hasPhase1Start).toBe(true);
          expect(hasPhase1to2).toBe(true);
          expect(hasPhase2to3).toBe(true);
          expect(hasCompletion).toBe(true);

          const idxPhase1Start = logMessages.findIndex(m => m.includes('Phase 1: Deep crawl starting'));
          const idxPhase1to2 = logMessages.findIndex(m => m.includes('Site map produced'));
          const idxPhase2to3 = logMessages.findIndex(m => m.includes('Mappings ready'));
          const idxCompletion = logMessages.findIndex(m => m.includes('Pipeline complete'));

          expect(idxPhase1Start).toBeLessThan(idxPhase1to2);
          expect(idxPhase1to2).toBeLessThan(idxPhase2to3);
          expect(idxPhase2to3).toBeLessThan(idxCompletion);
        }
      ),
      { numRuns: 50 }
    );
  });

  test('logs Phase 1 start but not subsequent phases when Phase 1 crashes', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(testCaseArb, { minLength: 1, maxLength: 5 }),
        fc.string({ minLength: 1, maxLength: 30 }).filter(s => s.trim().length > 0),
        async (testCases, errorMessage) => {
          const logMessages = [];
          const onLog = (msg) => logMessages.push(msg);

          const classifications = testCases.map(tc => ({ label: 'ui', testCase: tc }));

          const deps = makeDeps({
            loadSuiteCases: vi.fn().mockResolvedValue(testCases),
            classifyAll: vi.fn().mockResolvedValue({ classifications }),
            crawlSite: vi.fn().mockRejectedValue(new Error(errorMessage))
          });

          await runCrawlMapExecute({
            suiteDir: '/fake/suite',
            config: { crawl: { pacingDelay: 0 } },
            runId: 'test-run',
            runtime: {},
            onLog,
            _deps: deps
          });

          const hasPhase1Start = logMessages.some(m => m.includes('Phase 1: Deep crawl starting'));
          expect(hasPhase1Start).toBe(true);

          const hasPhase1to2 = logMessages.some(m => m.includes('Site map produced'));
          expect(hasPhase1to2).toBe(false);

          const hasPhase2to3 = logMessages.some(m => m.includes('Mappings ready'));
          expect(hasPhase2to3).toBe(false);

          const hasCompletion = logMessages.some(m => m.includes('Pipeline complete'));
          expect(hasCompletion).toBe(false);
        }
      ),
      { numRuns: 50 }
    );
  });

  test('logs Phase 1 start but not Phase 2→3 or completion when site map is empty', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(testCaseArb, { minLength: 1, maxLength: 5 }),
        async (testCases) => {
          const logMessages = [];
          const onLog = (msg) => logMessages.push(msg);

          const classifications = testCases.map(tc => ({ label: 'ui', testCase: tc }));

          const deps = makeDeps({
            loadSuiteCases: vi.fn().mockResolvedValue(testCases),
            classifyAll: vi.fn().mockResolvedValue({ classifications }),
            crawlSite: vi.fn().mockResolvedValue({
              pages: [],
              metadata: { pageCount: 0, elementCount: 0, duration: 0, baseUrl: 'http://localhost' }
            })
          });

          await runCrawlMapExecute({
            suiteDir: '/fake/suite',
            config: { crawl: { pacingDelay: 0 } },
            runId: 'test-run',
            runtime: {},
            onLog,
            _deps: deps
          });

          const hasPhase1Start = logMessages.some(m => m.includes('Phase 1: Deep crawl starting'));
          expect(hasPhase1Start).toBe(true);

          const hasPhase2to3 = logMessages.some(m => m.includes('Mappings ready'));
          expect(hasPhase2to3).toBe(false);

          const hasCompletion = logMessages.some(m => m.includes('Pipeline complete'));
          expect(hasCompletion).toBe(false);
        }
      ),
      { numRuns: 50 }
    );
  });

  test('logs Phase 1→2 but not Phase 2→3 or completion when AI mapper crashes', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(testCaseArb, { minLength: 1, maxLength: 5 }),
        fc.array(pageArb, { minLength: 1, maxLength: 3 }),
        fc.string({ minLength: 1, maxLength: 30 }).filter(s => s.trim().length > 0),
        async (testCases, pages, errorMessage) => {
          const logMessages = [];
          const onLog = (msg) => logMessages.push(msg);

          const classifications = testCases.map(tc => ({ label: 'ui', testCase: tc }));

          const deps = makeDeps({
            loadSuiteCases: vi.fn().mockResolvedValue(testCases),
            classifyAll: vi.fn().mockResolvedValue({ classifications }),
            crawlSite: vi.fn().mockResolvedValue({
              pages,
              metadata: { pageCount: pages.length, elementCount: 0, duration: 50, baseUrl: 'http://localhost' }
            }),
            mapTestCases: vi.fn().mockRejectedValue(new Error(errorMessage))
          });

          await runCrawlMapExecute({
            suiteDir: '/fake/suite',
            config: { crawl: { pacingDelay: 0 } },
            runId: 'test-run',
            runtime: {},
            onLog,
            _deps: deps
          });

          const hasPhase1Start = logMessages.some(m => m.includes('Phase 1: Deep crawl starting'));
          expect(hasPhase1Start).toBe(true);

          const hasPhase1to2 = logMessages.some(m => m.includes('Site map produced'));
          expect(hasPhase1to2).toBe(true);

          const hasPhase2to3 = logMessages.some(m => m.includes('Mappings ready'));
          expect(hasPhase2to3).toBe(false);

          const hasCompletion = logMessages.some(m => m.includes('Pipeline complete'));
          expect(hasCompletion).toBe(false);
        }
      ),
      { numRuns: 50 }
    );
  });

  test('phase transition messages include correct page and mapping counts', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(testCaseArb, { minLength: 1, maxLength: 5 }),
        fc.array(pageArb, { minLength: 1, maxLength: 5 }),
        async (testCases, pages) => {
          const logMessages = [];
          const onLog = (msg) => logMessages.push(msg);

          const classifications = testCases.map(tc => ({ label: 'ui', testCase: tc }));
          const mappings = testCases.map(tc => ({
            testId: tc.id,
            pageUrl: pages[0].url,
            navInstructions: 'Go',
            confidence: 0.9
          }));

          const deps = makeDeps({
            loadSuiteCases: vi.fn().mockResolvedValue(testCases),
            classifyAll: vi.fn().mockResolvedValue({ classifications }),
            crawlSite: vi.fn().mockResolvedValue({
              pages,
              metadata: { pageCount: pages.length, elementCount: 0, duration: 100, baseUrl: 'http://localhost' }
            }),
            mapTestCases: vi.fn().mockResolvedValue({ success: true, mappings }),
            executeUiTest: vi.fn().mockResolvedValue({ passed: true, steps: [] })
          });

          await runCrawlMapExecute({
            suiteDir: '/fake/suite',
            config: { crawl: { pacingDelay: 0 } },
            runId: 'test-run',
            runtime: {},
            onLog,
            _deps: deps
          });

          const phase1to2Msg = logMessages.find(m => m.includes('Site map produced'));
          expect(phase1to2Msg).toBeDefined();
          expect(phase1to2Msg).toContain(`${pages.length} page`);

          const phase2to3Msg = logMessages.find(m => m.includes('Mappings ready'));
          expect(phase2to3Msg).toBeDefined();
          expect(phase2to3Msg).toContain(`${mappings.length} mapping`);
        }
      ),
      { numRuns: 50 }
    );
  });
});
