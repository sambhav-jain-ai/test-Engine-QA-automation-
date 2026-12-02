'use strict';

/**
 * crawlMapExecute.property13.test.js
 * ────────────────────────────────────
 * Property-based test for the Pipeline Orchestrator module.
 * Uses vitest + fast-check with dependency injection (_deps).
 *
 * Property 13: UI-only test filtering
 * Only tests classified as 'ui' are passed to crawl/map/execute phases;
 * 'backend' and 'mixed' labels are excluded.
 *
 * **Validates: Requirements 8.2**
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
    loadSuiteCases: vi.fn(),
    classifyAll: vi.fn(),
    crawlSite: vi.fn().mockResolvedValue({
      pages: [{ url: 'http://localhost/', title: 'Home', elements: [], navPath: [] }],
      metadata: { pageCount: 1, elementCount: 0, duration: 0, baseUrl: 'http://localhost' }
    }),
    mapTestCases: vi.fn(),
    executeUiTest: vi.fn().mockResolvedValue({ passed: true, steps: [] }),
    parseSteps: vi.fn().mockReturnValue([]),
    createAiLayer: vi.fn().mockReturnValue({ provider: {} }),
    delay: vi.fn().mockResolvedValue(undefined),
    ...overrides
  };
}

// ─── Generators ──────────────────────────────────────────────────────────────

const testCaseIdArb = fc.tuple(
  fc.constantFrom('TC', 'ADM', 'USR', 'UI', 'BE', 'MIX'),
  fc.integer({ min: 1, max: 999 }).map(n => String(n).padStart(3, '0'))
).map(([prefix, num]) => `${prefix}-${num}`);

const arbLabel = fc.constantFrom('ui', 'backend', 'mixed');

const testCaseArb = testCaseIdArb.map(id => ({
  id,
  title: `Test ${id}`,
  steps: 'Step 1: Do something',
  expectedResult: 'Should work'
}));

// Generate a test case with an explicit label for classification
const testCaseWithLabelArb = fc.tuple(testCaseArb, arbLabel).map(([tc, label]) => ({
  testCase: tc,
  label
}));

// ============================================================================
// Property 13: UI-only test filtering
// **Validates: Requirements 8.2**
// ============================================================================

describe('Property 13: UI-only test filtering', () => {
  test('only UI-classified tests are passed to mapTestCases (Phase 2)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(testCaseWithLabelArb, { minLength: 1, maxLength: 10 })
          .map(arr => {
            // Deduplicate by ID to ensure each test case has exactly one label
            const seen = new Set();
            return arr.filter(item => {
              if (seen.has(item.testCase.id)) return false;
              seen.add(item.testCase.id);
              return true;
            });
          })
          .filter(arr => arr.length > 0 && arr.some(item => item.label === 'ui')),
        async (testCasesWithLabels) => {
          const testCases = testCasesWithLabels.map(item => item.testCase);
          const classifications = testCasesWithLabels.map(item => ({
            label: item.label,
            testCase: item.testCase
          }));

          const uiTestIds = testCasesWithLabels
            .filter(item => item.label === 'ui')
            .map(item => item.testCase.id);

          // Set up mapTestCases to capture the testCases argument
          let capturedTestCases = null;
          const mapTestCasesMock = vi.fn().mockImplementation(({ testCases: passedTests }) => {
            capturedTestCases = passedTests;
            return Promise.resolve({
              success: true,
              mappings: passedTests.map(tc => ({
                testId: tc.id,
                pageUrl: 'http://localhost/',
                navInstructions: 'Go',
                confidence: 0.9
              }))
            });
          });

          const deps = makeDeps({
            loadSuiteCases: vi.fn().mockResolvedValue(testCases),
            classifyAll: vi.fn().mockResolvedValue({ classifications }),
            mapTestCases: mapTestCasesMock
          });

          await runCrawlMapExecute({
            suiteDir: '/fake/suite',
            config: { crawl: { pacingDelay: 0 } },
            runId: 'test-run',
            runtime: {},
            onLog: vi.fn(),
            _deps: deps
          });

          // Verify mapTestCases was called
          expect(mapTestCasesMock).toHaveBeenCalled();

          // The testCases passed to mapTestCases should only contain UI tests
          expect(capturedTestCases).not.toBeNull();
          const capturedIds = capturedTestCases.map(tc => tc.id);

          // All captured test IDs should be UI test IDs
          for (const id of capturedIds) {
            expect(uiTestIds).toContain(id);
          }

          // No backend or mixed tests should be present
          const nonUiIds = testCasesWithLabels
            .filter(item => item.label !== 'ui')
            .map(item => item.testCase.id);

          for (const id of nonUiIds) {
            expect(capturedIds).not.toContain(id);
          }

          // Count should match
          expect(capturedTestCases.length).toBe(uiTestIds.length);
        }
      ),
      { numRuns: 100 }
    );
  });

  test('only UI-classified tests are passed to executeUiTest (Phase 3)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(testCaseWithLabelArb, { minLength: 1, maxLength: 8 })
          .map(arr => {
            // Deduplicate by ID to ensure each test case has exactly one label
            const seen = new Set();
            return arr.filter(item => {
              if (seen.has(item.testCase.id)) return false;
              seen.add(item.testCase.id);
              return true;
            });
          })
          .filter(arr => arr.length > 0 && arr.some(item => item.label === 'ui')),
        async (testCasesWithLabels) => {
          const testCases = testCasesWithLabels.map(item => item.testCase);
          const classifications = testCasesWithLabels.map(item => ({
            label: item.label,
            testCase: item.testCase
          }));

          const uiTestIds = testCasesWithLabels
            .filter(item => item.label === 'ui')
            .map(item => item.testCase.id);

          // Track which test cases are executed
          const executedTestIds = [];
          const executeUiTestMock = vi.fn().mockImplementation(({ testCase }) => {
            executedTestIds.push(testCase.id);
            return Promise.resolve({ passed: true, steps: [] });
          });

          const deps = makeDeps({
            loadSuiteCases: vi.fn().mockResolvedValue(testCases),
            classifyAll: vi.fn().mockResolvedValue({ classifications }),
            mapTestCases: vi.fn().mockImplementation(({ testCases: uiTests }) => {
              return Promise.resolve({
                success: true,
                mappings: uiTests.map(tc => ({
                  testId: tc.id,
                  pageUrl: 'http://localhost/',
                  navInstructions: 'Go',
                  confidence: 0.9
                }))
              });
            }),
            executeUiTest: executeUiTestMock
          });

          await runCrawlMapExecute({
            suiteDir: '/fake/suite',
            config: { crawl: { pacingDelay: 0 } },
            runId: 'test-run',
            runtime: {},
            onLog: vi.fn(),
            _deps: deps
          });

          // Every executed test should be a UI test
          for (const id of executedTestIds) {
            expect(uiTestIds).toContain(id);
          }

          // No backend or mixed tests should have been executed
          const nonUiIds = testCasesWithLabels
            .filter(item => item.label !== 'ui')
            .map(item => item.testCase.id);

          for (const id of nonUiIds) {
            expect(executedTestIds).not.toContain(id);
          }

          // All UI tests should have been executed (with high-confidence mappings)
          expect(executedTestIds.length).toBe(uiTestIds.length);
        }
      ),
      { numRuns: 100 }
    );
  });

  test('when all tests are backend or mixed, pipeline returns empty result without calling crawlSite/mapTestCases', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(testCaseArb, { minLength: 1, maxLength: 8 }),
        fc.constantFrom('backend', 'mixed'),
        async (testCases, nonUiLabel) => {
          // All tests classified as non-UI
          const classifications = testCases.map(tc => ({
            label: nonUiLabel,
            testCase: tc
          }));

          const crawlSiteMock = vi.fn();
          const mapTestCasesMock = vi.fn();

          const deps = makeDeps({
            loadSuiteCases: vi.fn().mockResolvedValue(testCases),
            classifyAll: vi.fn().mockResolvedValue({ classifications }),
            crawlSite: crawlSiteMock,
            mapTestCases: mapTestCasesMock
          });

          const result = await runCrawlMapExecute({
            suiteDir: '/fake/suite',
            config: { crawl: { pacingDelay: 0 } },
            runId: 'test-run',
            runtime: {},
            onLog: vi.fn(),
            _deps: deps
          });

          // crawlSite and mapTestCases should NOT have been called
          expect(crawlSiteMock).not.toHaveBeenCalled();
          expect(mapTestCasesMock).not.toHaveBeenCalled();

          // Result should indicate empty / zero total
          expect(result.summary.total).toBe(0);
          expect(result.results).toHaveLength(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  test('mixed sets: only ui tests reach Phase 2/3, backend/mixed are excluded', async () => {
    await fc.assert(
      fc.asyncProperty(
        // Generate at least one UI and at least one non-UI test
        fc.tuple(
          fc.array(testCaseArb, { minLength: 1, maxLength: 5 }),
          fc.array(testCaseArb, { minLength: 1, maxLength: 5 })
        ),
        async ([uiTestCases, nonUiTestCases]) => {
          // Deduplicate IDs between the two sets
          const usedIds = new Set(uiTestCases.map(tc => tc.id));
          const dedupedNonUi = nonUiTestCases.filter(tc => !usedIds.has(tc.id));
          if (dedupedNonUi.length === 0) return; // skip degenerate case

          const allTestCases = [...uiTestCases, ...dedupedNonUi];

          // Assign labels: first set = ui, second set = backend or mixed
          const classifications = [
            ...uiTestCases.map(tc => ({ label: 'ui', testCase: tc })),
            ...dedupedNonUi.map((tc, i) => ({
              label: i % 2 === 0 ? 'backend' : 'mixed',
              testCase: tc
            }))
          ];

          const uiIds = new Set(uiTestCases.map(tc => tc.id));
          let capturedMapTestCases = null;
          const executedIds = [];

          const deps = makeDeps({
            loadSuiteCases: vi.fn().mockResolvedValue(allTestCases),
            classifyAll: vi.fn().mockResolvedValue({ classifications }),
            mapTestCases: vi.fn().mockImplementation(({ testCases: passedTests }) => {
              capturedMapTestCases = passedTests;
              return Promise.resolve({
                success: true,
                mappings: passedTests.map(tc => ({
                  testId: tc.id,
                  pageUrl: 'http://localhost/',
                  navInstructions: 'Go',
                  confidence: 0.9
                }))
              });
            }),
            executeUiTest: vi.fn().mockImplementation(({ testCase }) => {
              executedIds.push(testCase.id);
              return Promise.resolve({ passed: true, steps: [] });
            })
          });

          await runCrawlMapExecute({
            suiteDir: '/fake/suite',
            config: { crawl: { pacingDelay: 0 } },
            runId: 'test-run',
            runtime: {},
            onLog: vi.fn(),
            _deps: deps
          });

          // Phase 2: only UI tests passed to mapTestCases
          expect(capturedMapTestCases).not.toBeNull();
          for (const tc of capturedMapTestCases) {
            expect(uiIds.has(tc.id)).toBe(true);
          }
          expect(capturedMapTestCases.length).toBe(uiTestCases.length);

          // Phase 3: only UI tests executed
          for (const id of executedIds) {
            expect(uiIds.has(id)).toBe(true);
          }
          expect(executedIds.length).toBe(uiTestCases.length);
        }
      ),
      { numRuns: 100 }
    );
  });
});
