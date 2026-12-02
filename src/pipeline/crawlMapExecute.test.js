'use strict';

/**
 * crawlMapExecute.test.js
 * ────────────────────────
 * Property-based tests for the Pipeline Orchestrator module.
 * Uses vitest + fast-check with dependency injection (_deps) to mock all dependencies.
 *
 * Property 10: Low-confidence mapping produces skip
 * For any test case with mapping confidence < 0.3 or no mapping,
 * status SHALL be 'skipped' with skipReason 'No confident page mapping found'.
 *
 * **Validates: Requirements 5.5**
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
// Property 10: Low-confidence mapping produces skip
// For any test case with mapping confidence < 0.3 or no mapping,
// status SHALL be 'skipped' with skipReason 'No confident page mapping found'.
//
// **Validates: Requirements 5.5**
// ============================================================================

describe('Property 10: Low-confidence mapping produces skip', () => {
  /**
   * **Validates: Requirements 5.5**
   */

  it('test cases with confidence < 0.3 are marked as skipped with correct skipReason', async () => {
    await fc.assert(
      fc.asyncProperty(
        testCaseArb,
        fc.double({ min: 0, max: 0.29999, noNaN: true }),
        async (testCase, confidence) => {
          const testCases = [testCase];
          const classifications = testCases.map(tc => ({ label: 'ui', testCase: tc }));
          const mappings = [{
            testId: testCase.id,
            pageUrl: 'http://localhost/page',
            navInstructions: 'Navigate to page',
            confidence
          }];

          const deps = makeDeps({
            loadSuiteCases: vi.fn().mockResolvedValue(testCases),
            classifyAll: vi.fn().mockResolvedValue({ classifications }),
            mapTestCases: vi.fn().mockResolvedValue({ success: true, mappings }),
            executeUiTest: vi.fn().mockResolvedValue({ passed: true, steps: [] })
          });

          const result = await runCrawlMapExecute({
            suiteDir: '/fake/suite',
            config: {},
            runId: 'test-run',
            runtime: {},
            onLog: () => {},
            _deps: deps
          });

          // The test case should be skipped
          expect(result.results).toHaveLength(1);
          expect(result.results[0].status).toBe('skipped');
          expect(result.results[0].skipReason).toBe('No confident page mapping found');
          expect(result.results[0].id).toBe(testCase.id);

          // Summary should reflect the skip
          expect(result.summary.skipped).toBe(1);
          expect(result.summary.passed).toBe(0);
          expect(result.summary.failed).toBe(0);

          // executeUiTest should NOT be called for skipped tests
          expect(deps.executeUiTest).not.toHaveBeenCalled();
        }
      ),
      { numRuns: 100 }
    );
  });

  it('test cases with NO mapping (testId not in mappings) are marked as skipped', async () => {
    await fc.assert(
      fc.asyncProperty(
        testCaseArb,
        async (testCase) => {
          const testCases = [testCase];
          const classifications = testCases.map(tc => ({ label: 'ui', testCase: tc }));
          // Provide mappings that don't match the test case ID
          const mappings = [{
            testId: 'NOMATCH-999',
            pageUrl: 'http://localhost/other',
            navInstructions: 'Navigate to other page',
            confidence: 0.95
          }];

          const deps = makeDeps({
            loadSuiteCases: vi.fn().mockResolvedValue(testCases),
            classifyAll: vi.fn().mockResolvedValue({ classifications }),
            mapTestCases: vi.fn().mockResolvedValue({ success: true, mappings }),
            executeUiTest: vi.fn().mockResolvedValue({ passed: true, steps: [] })
          });

          const result = await runCrawlMapExecute({
            suiteDir: '/fake/suite',
            config: {},
            runId: 'test-run',
            runtime: {},
            onLog: () => {},
            _deps: deps
          });

          // The test case should be skipped because it has no mapping
          expect(result.results).toHaveLength(1);
          expect(result.results[0].status).toBe('skipped');
          expect(result.results[0].skipReason).toBe('No confident page mapping found');
          expect(result.results[0].id).toBe(testCase.id);

          // Summary should reflect the skip
          expect(result.summary.skipped).toBe(1);

          // executeUiTest should NOT be called
          expect(deps.executeUiTest).not.toHaveBeenCalled();
        }
      ),
      { numRuns: 100 }
    );
  });

  it('mixed scenario: low-confidence tests skipped, high-confidence tests executed', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(testCaseArb, { minLength: 2, maxLength: 5 }),
        async (testCases) => {
          // Deduplicate test case IDs to avoid collisions
          const uniqueTestCases = [];
          const seenIds = new Set();
          for (const tc of testCases) {
            if (!seenIds.has(tc.id)) {
              seenIds.add(tc.id);
              uniqueTestCases.push(tc);
            }
          }
          if (uniqueTestCases.length < 2) return; // need at least 2 unique test cases

          const classifications = uniqueTestCases.map(tc => ({ label: 'ui', testCase: tc }));

          // First test case gets low confidence (0.1), rest get high confidence (0.8)
          const mappings = uniqueTestCases.map((tc, i) => ({
            testId: tc.id,
            pageUrl: `http://localhost/page${i}`,
            navInstructions: `Navigate to page ${i}`,
            confidence: i === 0 ? 0.1 : 0.8
          }));

          const deps = makeDeps({
            loadSuiteCases: vi.fn().mockResolvedValue(uniqueTestCases),
            classifyAll: vi.fn().mockResolvedValue({ classifications }),
            mapTestCases: vi.fn().mockResolvedValue({ success: true, mappings }),
            executeUiTest: vi.fn().mockResolvedValue({ passed: true, steps: [] })
          });

          const result = await runCrawlMapExecute({
            suiteDir: '/fake/suite',
            config: {},
            runId: 'test-run',
            runtime: {},
            onLog: () => {},
            _deps: deps
          });

          expect(result.results).toHaveLength(uniqueTestCases.length);

          // First test case should be skipped (confidence 0.1 < 0.3)
          const skippedResult = result.results.find(r => r.id === uniqueTestCases[0].id);
          expect(skippedResult.status).toBe('skipped');
          expect(skippedResult.skipReason).toBe('No confident page mapping found');

          // Remaining test cases should NOT be skipped (confidence 0.8 >= 0.3)
          const executedResults = result.results.filter(r => r.id !== uniqueTestCases[0].id);
          for (const r of executedResults) {
            expect(r.status).not.toBe('skipped');
          }

          // executeUiTest should be called for each high-confidence test only
          expect(deps.executeUiTest).toHaveBeenCalledTimes(uniqueTestCases.length - 1);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('confidence exactly at 0.3 is NOT skipped (threshold is strictly < 0.3)', async () => {
    await fc.assert(
      fc.asyncProperty(
        testCaseArb,
        async (testCase) => {
          const testCases = [testCase];
          const classifications = testCases.map(tc => ({ label: 'ui', testCase: tc }));
          const mappings = [{
            testId: testCase.id,
            pageUrl: 'http://localhost/page',
            navInstructions: 'Navigate to page',
            confidence: 0.3  // Exactly at threshold — should NOT be skipped
          }];

          const deps = makeDeps({
            loadSuiteCases: vi.fn().mockResolvedValue(testCases),
            classifyAll: vi.fn().mockResolvedValue({ classifications }),
            mapTestCases: vi.fn().mockResolvedValue({ success: true, mappings }),
            executeUiTest: vi.fn().mockResolvedValue({ passed: true, steps: [] })
          });

          const result = await runCrawlMapExecute({
            suiteDir: '/fake/suite',
            config: {},
            runId: 'test-run',
            runtime: {},
            onLog: () => {},
            _deps: deps
          });

          // Test case at exactly 0.3 should be executed, NOT skipped
          expect(result.results).toHaveLength(1);
          expect(result.results[0].status).not.toBe('skipped');

          // executeUiTest should be called
          expect(deps.executeUiTest).toHaveBeenCalledTimes(1);
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ─── Mock Factories ──────────────────────────────────────────────────────────

function createTestCase(id, title) {
  return {
    id: id || 'TC-001',
    title: title || 'Test Case',
    steps: 'Click login button',
    endpoints: '',
    testData: '',
    expectedResult: 'Success'
  };
}

function createSiteMap(pageCount) {
  const pages = [];
  for (let i = 0; i < pageCount; i++) {
    pages.push({
      url: `http://localhost:3000/page-${i}`,
      title: `Page ${i}`,
      elements: [{ tagName: 'button', textContent: 'Submit', accessibleName: 'Submit', role: 'button', attributes: { id: `btn-${i}`, name: null, type: 'submit', href: null, placeholder: null } }],
      navPath: [{ type: 'link', url: `http://localhost:3000/page-${i}` }]
    });
  }
  return {
    pages,
    metadata: { pageCount, elementCount: pageCount, duration: 1000, baseUrl: 'http://localhost:3000' }
  };
}

function createMappingResult(testCases) {
  return {
    success: true,
    mappings: testCases.map((tc, i) => ({
      testId: tc.id,
      pageUrl: `http://localhost:3000/page-${i % 2}`,
      navInstructions: `Navigate to page ${i}`,
      confidence: 0.85
    }))
  };
}

function createBaseDeps(overrides = {}) {
  const testCases = overrides._testCases || [createTestCase('TC-001', 'Test 1')];
  return {
    loadSuiteCases: vi.fn(() => testCases),
    classifyAll: vi.fn((cases) => ({
      classifications: cases.map(tc => ({ testCase: tc, label: 'ui', confidence: 0.9 })),
      summary: { total: cases.length, ui: cases.length, backend: 0, mixed: 0 }
    })),
    crawlSite: vi.fn(() => Promise.resolve(createSiteMap(2))),
    mapTestCases: vi.fn(() => Promise.resolve(createMappingResult(testCases))),
    executeUiTest: vi.fn(() => Promise.resolve({ passed: true, failures: [], steps: [] })),
    parseSteps: vi.fn(() => [{ action: 'click', target: 'button', value: null }]),
    createAiLayer: vi.fn(() => ({ provider: { complete: vi.fn() } })),
    delay: vi.fn(() => Promise.resolve()),
    ...overrides
  };
}

function defaultOpts(deps) {
  return {
    suiteDir: '/test/suites',
    config: { baseUrl: 'http://localhost:3000', crawl: { pacingDelay: 0 } },
    runId: 'test-run-001',
    runtime: { storageStatePath: '/tmp/state.json', bearerToken: 'test-token' },
    onLog: vi.fn(),
    _deps: deps
  };
}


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

// ============================================================================
// Property 2: Pipeline result structure invariant
// ============================================================================

describe('Property 2: Pipeline result structure invariant', () => {

  function assertResultStructure(result) {
    expect(result).toHaveProperty('summary');
    expect(typeof result.summary).toBe('object');
    expect(result.summary).not.toBeNull();
    expect(typeof result.summary.total).toBe('number');
    expect(typeof result.summary.passed).toBe('number');
    expect(typeof result.summary.failed).toBe('number');
    expect(typeof result.summary.skipped).toBe('number');
    expect(result.summary.total).toBeGreaterThanOrEqual(0);
    expect(result.summary.passed).toBeGreaterThanOrEqual(0);
    expect(result.summary.failed).toBeGreaterThanOrEqual(0);
    expect(result.summary.skipped).toBeGreaterThanOrEqual(0);
    expect(result.summary.total).toBe(
      result.summary.passed + result.summary.failed + result.summary.skipped
    );
    expect(result).toHaveProperty('results');
    expect(Array.isArray(result.results)).toBe(true);
    expect(result).toHaveProperty('reportPaths');
    expect(Array.isArray(result.reportPaths)).toBe(true);
  }

  it('holds for normal successful execution with varying test counts', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 20 }), async (testCount) => {
        const testCases = Array.from({ length: testCount }, (_, i) =>
          createTestCase(`TC-${String(i + 1).padStart(3, '0')}`, `Test ${i + 1}`)
        );
        const deps = createBaseDeps({
          _testCases: testCases,
          loadSuiteCases: vi.fn(() => testCases),
          classifyAll: vi.fn((cases) => ({
            classifications: cases.map(tc => ({ testCase: tc, label: 'ui', confidence: 0.9 })),
            summary: { total: cases.length, ui: cases.length, backend: 0, mixed: 0 }
          })),
          crawlSite: vi.fn(() => Promise.resolve(createSiteMap(3))),
          mapTestCases: vi.fn(() => Promise.resolve(createMappingResult(testCases))),
          executeUiTest: vi.fn(() => Promise.resolve({ passed: true, failures: [], steps: [] })),
          delay: vi.fn(() => Promise.resolve())
        });
        const result = await runCrawlMapExecute(defaultOpts(deps));
        assertResultStructure(result);
      }),
      { numRuns: 30 }
    );
  });

  it('holds with varying pass/fail ratios', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 10 }),
        fc.float({ min: 0, max: 1, noNaN: true }),
        async (testCount, failRatio) => {
          const testCases = Array.from({ length: testCount }, (_, i) =>
            createTestCase(`TC-${String(i + 1).padStart(3, '0')}`, `Test ${i + 1}`)
          );
          let callIndex = 0;
          const deps = createBaseDeps({
            _testCases: testCases,
            loadSuiteCases: vi.fn(() => testCases),
            classifyAll: vi.fn((cases) => ({
              classifications: cases.map(tc => ({ testCase: tc, label: 'ui', confidence: 0.9 })),
              summary: { total: cases.length, ui: cases.length, backend: 0, mixed: 0 }
            })),
            crawlSite: vi.fn(() => Promise.resolve(createSiteMap(3))),
            mapTestCases: vi.fn(() => Promise.resolve(createMappingResult(testCases))),
            executeUiTest: vi.fn(() => {
              const shouldFail = (callIndex++ / testCount) < failRatio;
              return Promise.resolve(shouldFail
                ? { passed: false, failures: ['assertion failed'], steps: [] }
                : { passed: true, failures: [], steps: [] }
              );
            }),
            delay: vi.fn(() => Promise.resolve())
          });
          const result = await runCrawlMapExecute(defaultOpts(deps));
          assertResultStructure(result);
        }
      ),
      { numRuns: 30 }
    );
  });

  it('holds when Phase 1 (crawlSite) throws', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 50 }), async (errorMessage) => {
        const testCases = [createTestCase('TC-001', 'Test 1')];
        const deps = createBaseDeps({
          _testCases: testCases,
          loadSuiteCases: vi.fn(() => testCases),
          classifyAll: vi.fn((cases) => ({
            classifications: cases.map(tc => ({ testCase: tc, label: 'ui', confidence: 0.9 })),
            summary: { total: cases.length, ui: cases.length, backend: 0, mixed: 0 }
          })),
          crawlSite: vi.fn(() => Promise.reject(new Error(errorMessage))),
          delay: vi.fn(() => Promise.resolve())
        });
        const result = await runCrawlMapExecute(defaultOpts(deps));
        assertResultStructure(result);
      }),
      { numRuns: 30 }
    );
  });

  it('holds when Phase 2 returns success: false', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 50 }), async (errorMsg) => {
        const testCases = [createTestCase('TC-001', 'Test 1'), createTestCase('TC-002', 'Test 2')];
        const deps = createBaseDeps({
          _testCases: testCases,
          loadSuiteCases: vi.fn(() => testCases),
          classifyAll: vi.fn((cases) => ({
            classifications: cases.map(tc => ({ testCase: tc, label: 'ui', confidence: 0.9 })),
            summary: { total: cases.length, ui: cases.length, backend: 0, mixed: 0 }
          })),
          crawlSite: vi.fn(() => Promise.resolve(createSiteMap(2))),
          mapTestCases: vi.fn(() => Promise.resolve({ success: false, error: errorMsg })),
          delay: vi.fn(() => Promise.resolve())
        });
        const result = await runCrawlMapExecute(defaultOpts(deps));
        assertResultStructure(result);
      }),
      { numRuns: 30 }
    );
  });

  it('holds when site map is empty (no pages discovered)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 10 }), async (testCount) => {
        const testCases = Array.from({ length: testCount }, (_, i) =>
          createTestCase(`TC-${String(i + 1).padStart(3, '0')}`, `Test ${i + 1}`)
        );
        const deps = createBaseDeps({
          _testCases: testCases,
          loadSuiteCases: vi.fn(() => testCases),
          classifyAll: vi.fn((cases) => ({
            classifications: cases.map(tc => ({ testCase: tc, label: 'ui', confidence: 0.9 })),
            summary: { total: cases.length, ui: cases.length, backend: 0, mixed: 0 }
          })),
          crawlSite: vi.fn(() => Promise.resolve({ pages: [], metadata: { pageCount: 0, elementCount: 0, duration: 0, baseUrl: 'http://localhost:3000' } })),
          delay: vi.fn(() => Promise.resolve())
        });
        const result = await runCrawlMapExecute(defaultOpts(deps));
        assertResultStructure(result);
      }),
      { numRuns: 20 }
    );
  });

  it('holds when no UI tests after classification', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 10 }), async (testCount) => {
        const testCases = Array.from({ length: testCount }, (_, i) =>
          createTestCase(`TC-${String(i + 1).padStart(3, '0')}`, `Test ${i + 1}`)
        );
        const deps = createBaseDeps({
          _testCases: testCases,
          loadSuiteCases: vi.fn(() => testCases),
          classifyAll: vi.fn((cases) => ({
            classifications: cases.map(tc => ({ testCase: tc, label: 'backend', confidence: 0.9 })),
            summary: { total: cases.length, ui: 0, backend: cases.length, mixed: 0 }
          })),
          delay: vi.fn(() => Promise.resolve())
        });
        const result = await runCrawlMapExecute(defaultOpts(deps));
        assertResultStructure(result);
      }),
      { numRuns: 20 }
    );
  });

  it('holds when individual tests throw execution errors in Phase 3', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 8 }),
        fc.integer({ min: 0, max: 7 }),
        async (testCount, failingIndex) => {
          const safeIdx = failingIndex % testCount;
          const testCases = Array.from({ length: testCount }, (_, i) =>
            createTestCase(`TC-${String(i + 1).padStart(3, '0')}`, `Test ${i + 1}`)
          );
          let callIdx = 0;
          const deps = createBaseDeps({
            _testCases: testCases,
            loadSuiteCases: vi.fn(() => testCases),
            classifyAll: vi.fn((cases) => ({
              classifications: cases.map(tc => ({ testCase: tc, label: 'ui', confidence: 0.9 })),
              summary: { total: cases.length, ui: cases.length, backend: 0, mixed: 0 }
            })),
            crawlSite: vi.fn(() => Promise.resolve(createSiteMap(3))),
            mapTestCases: vi.fn(() => Promise.resolve(createMappingResult(testCases))),
            executeUiTest: vi.fn(() => {
              if (callIdx++ === safeIdx) {
                return Promise.reject(new Error('Execution crashed'));
              }
              return Promise.resolve({ passed: true, failures: [], steps: [] });
            }),
            delay: vi.fn(() => Promise.resolve())
          });
          const result = await runCrawlMapExecute(defaultOpts(deps));
          assertResultStructure(result);
        }
      ),
      { numRuns: 30 }
    );
  });

  it('holds when Phase 2 (mapTestCases) throws an exception', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 50 }), async (errorMsg) => {
        const testCases = [createTestCase('TC-001', 'Test 1')];
        const deps = createBaseDeps({
          _testCases: testCases,
          loadSuiteCases: vi.fn(() => testCases),
          classifyAll: vi.fn((cases) => ({
            classifications: cases.map(tc => ({ testCase: tc, label: 'ui', confidence: 0.9 })),
            summary: { total: cases.length, ui: cases.length, backend: 0, mixed: 0 }
          })),
          crawlSite: vi.fn(() => Promise.resolve(createSiteMap(2))),
          mapTestCases: vi.fn(() => Promise.reject(new Error(errorMsg))),
          delay: vi.fn(() => Promise.resolve())
        });
        const result = await runCrawlMapExecute(defaultOpts(deps));
        assertResultStructure(result);
      }),
      { numRuns: 20 }
    );
  });

  it('holds when loadSuiteCases returns empty array', async () => {
    const deps = createBaseDeps({
      loadSuiteCases: vi.fn(() => []),
      delay: vi.fn(() => Promise.resolve())
    });
    const result = await runCrawlMapExecute(defaultOpts(deps));
    assertResultStructure(result);
  });

  it('holds when loadSuiteCases throws', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 50 }), async (errorMsg) => {
        const deps = createBaseDeps({
          loadSuiteCases: vi.fn(() => { throw new Error(errorMsg); }),
          delay: vi.fn(() => Promise.resolve())
        });
        const result = await runCrawlMapExecute(defaultOpts(deps));
        assertResultStructure(result);
      }),
      { numRuns: 20 }
    );
  });

  it('holds when classifyAll throws', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 50 }), async (errorMsg) => {
        const testCases = [createTestCase('TC-001', 'Test 1')];
        const deps = createBaseDeps({
          _testCases: testCases,
          loadSuiteCases: vi.fn(() => testCases),
          classifyAll: vi.fn(() => { throw new Error(errorMsg); }),
          delay: vi.fn(() => Promise.resolve())
        });
        const result = await runCrawlMapExecute(defaultOpts(deps));
        assertResultStructure(result);
      }),
      { numRuns: 20 }
    );
  });
});
