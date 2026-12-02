'use strict';

/**
 * Integration tests for classifiedPipeline.js
 * ─────────────────────────────────────────────
 * Verifies the FULL end-to-end flow: classification → routing → execution → result merging
 * using realistic mock test case arrays injected via _deps.
 */

// Mock logger to suppress console output during tests
vi.mock('../utils/logger', () => ({
  info: vi.fn()
}));

// Mock the classifiedReporter to avoid file system writes
vi.mock('../codegen/classifiedReporter', () => ({
  writeClassifiedReport: vi.fn(() => Promise.resolve({ reportPath: '/reports/report-test.html' }))
}));

const { runClassifiedPipeline } = require('./classifiedPipeline');

// ─── Mock Factories ──────────────────────────────────────────────────────────

const mockPage = {
  on: vi.fn(),
  removeListener: vi.fn(),
  close: vi.fn(() => Promise.resolve())
};
const mockContext = {
  newPage: vi.fn(() => Promise.resolve(mockPage)),
  close: vi.fn(() => Promise.resolve())
};
const mockBrowser = {
  newContext: vi.fn(() => Promise.resolve(mockContext)),
  close: vi.fn(() => Promise.resolve())
};

// ─── Realistic Test Case Data ────────────────────────────────────────────────

function makeBackendCase(id, title, endpoints) {
  return {
    id,
    title,
    steps: '',
    endpoints: endpoints || '/api/users',
    testData: '',
    expectedResult: 'Success',
    testType: 'API'
  };
}

function makeUiCase(id, title, steps) {
  return {
    id,
    title: title || 'UI Test Case',
    steps: steps || 'Click login button\nFill username field\nClick submit',
    endpoints: '',
    testData: '',
    expectedResult: 'Page loads successfully',
    testType: 'UI'
  };
}

function makeMixedCase(id, title, steps, endpoints) {
  return {
    id,
    title: title || 'Mixed Test Case',
    steps: steps || 'Click submit button',
    endpoints: endpoints || '/api/submit',
    testData: '',
    expectedResult: 'Data saved'
  };
}

// ─── Dependency Builder ──────────────────────────────────────────────────────

function createIntegrationDeps(testCases, overrides = {}) {
  // Use the REAL classifyAll logic by importing the classifier
  // But for integration tests we still mock external I/O (browser, codegen runner)
  const { classifyAll } = require('../codegen/testCaseClassifier');

  return {
    loadSuiteCases: vi.fn(() => testCases),
    classifyAll: vi.fn((cases) => classifyAll(cases)),
    parseSteps: vi.fn((text) => {
      const { parseSteps } = require('../codegen/stepParser');
      return parseSteps(text);
    }),
    executeUiTest: vi.fn(() => Promise.resolve({
      passed: true,
      failures: [],
      steps: [{ action: 'click', target: 'button', status: 'passed' }],
      screenshots: []
    })),
    runCodegenSuite: vi.fn(() => Promise.resolve({
      summary: { total: 0, passed: 0, failed: 0 },
      results: [],
      reportPaths: []
    })),
    launchBrowser: vi.fn(() => Promise.resolve(mockBrowser)),
    ...overrides
  };
}

function defaultOpts(deps) {
  return {
    suiteDir: '/test/integration-suites',
    config: { baseUrl: 'http://localhost:3000', auth: {} },
    runId: 'integration-run-001',
    runtime: { bearerToken: 'int-test-token', storageStatePath: '/tmp/state.json' },
    onLog: vi.fn(),
    _deps: deps
  };
}

// ─── Integration Tests ───────────────────────────────────────────────────────

describe('classifiedPipeline — Integration Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockContext.newPage.mockResolvedValue(mockPage);
    mockBrowser.newContext.mockResolvedValue(mockContext);
  });

  // ─── 11.1: Mixed UI/backend test cases classify correctly ───────────────

  describe('11.1 array of mixed UI/backend test cases classifies correctly', () => {
    it('classifies a mixed array and routes each to the correct executor', async () => {
      const testCases = [
        makeBackendCase('B-001', 'Login API', '/api/auth/login'),
        makeBackendCase('B-002', 'Get Users', '/api/users'),
        makeUiCase('U-001', 'Click register button', 'Click the register button'),
        makeUiCase('U-002', 'Fill login form', 'Fill username\nFill password\nClick submit'),
        makeMixedCase('M-001', 'Submit form triggers API', 'Click submit button', '/api/forms/submit')
      ];

      const deps = createIntegrationDeps(testCases, {
        runCodegenSuite: vi.fn(() => Promise.resolve({
          results: [
            { id: 'B-001', status: 'passed', title: 'Login API' },
            { id: 'B-002', status: 'passed', title: 'Get Users' }
          ]
        }))
      });

      const result = await runClassifiedPipeline(defaultOpts(deps));

      // Verify classification produced correct routing
      const backendResults = result.results.filter(r => r.classificationGroup === 'backend');
      const uiResults = result.results.filter(r => r.classificationGroup === 'ui');
      const mixedResults = result.results.filter(r => r.classificationGroup === 'mixed');

      expect(backendResults.length).toBe(2);
      expect(uiResults.length).toBe(2);
      expect(mixedResults.length).toBe(1);
      expect(result.summary.total).toBe(5);
    });

    it('assigns correct labels to each classified result', async () => {
      const testCases = [
        makeBackendCase('B-010', 'Fetch data', '/api/data'),
        makeUiCase('U-010', 'Navigate to dashboard', 'Navigate to dashboard page'),
        makeMixedCase('M-010', 'Upload triggers save', 'Upload file to form', '/api/upload')
      ];

      const deps = createIntegrationDeps(testCases, {
        runCodegenSuite: vi.fn(() => Promise.resolve({
          results: [{ id: 'B-010', status: 'passed', title: 'Fetch data' }]
        }))
      });

      const result = await runClassifiedPipeline(defaultOpts(deps));

      expect(result.results.find(r => r.id === 'B-010').classificationLabel).toBe('backend');
      expect(result.results.find(r => r.id === 'U-010').classificationLabel).toBe('ui');
      expect(result.results.find(r => r.id === 'M-010').classificationLabel).toBe('mixed');
    });
  });

  // ─── 11.2: Classification summary logged before execution ─────────────

  describe('11.2 classification summary logged before execution', () => {
    it('logs summary BEFORE any execution start messages', async () => {
      const testCases = [
        makeBackendCase('B-020', 'API test', '/api/test'),
        makeUiCase('U-020', 'UI click test', 'Click button')
      ];

      const deps = createIntegrationDeps(testCases, {
        runCodegenSuite: vi.fn(() => Promise.resolve({
          results: [{ id: 'B-020', status: 'passed' }]
        }))
      });

      const opts = defaultOpts(deps);
      await runClassifiedPipeline(opts);

      const logs = opts.onLog.mock.calls.map(c => c[0]);
      const summaryIdx = logs.findIndex(l => l.includes('Classification Summary'));
      const backendStartIdx = logs.findIndex(l => l.includes('Starting backend batch'));
      const uiStartIdx = logs.findIndex(l => l.includes('Starting UI batch'));

      // Summary must appear before execution starts
      expect(summaryIdx).toBeGreaterThan(-1);
      expect(summaryIdx).toBeLessThan(backendStartIdx);
      expect(summaryIdx).toBeLessThan(uiStartIdx);
    });

    it('summary contains correct counts for mixed workload', async () => {
      const testCases = [
        makeBackendCase('B-021', 'API 1', '/api/a'),
        makeBackendCase('B-022', 'API 2', '/api/b'),
        makeUiCase('U-021', 'UI test', 'Click button'),
        makeMixedCase('M-021', 'Mixed test', 'Click submit', '/api/submit')
      ];

      const deps = createIntegrationDeps(testCases, {
        runCodegenSuite: vi.fn(() => Promise.resolve({
          results: [
            { id: 'B-021', status: 'passed' },
            { id: 'B-022', status: 'passed' }
          ]
        }))
      });

      const opts = defaultOpts(deps);
      await runClassifiedPipeline(opts);

      const logs = opts.onLog.mock.calls.map(c => c[0]);
      expect(logs.some(l => l.includes('Backend: 2'))).toBe(true);
      expect(logs.some(l => l.includes('UI: 1'))).toBe(true);
      expect(logs.some(l => l.includes('Mixed: 1'))).toBe(true);
      expect(logs.some(l => l.includes('Total: 4'))).toBe(true);
    });
  });

  // ─── 11.3: Backend tests routed to codegen pipeline ─────────────────────

  describe('11.3 backend tests routed to codegen pipeline', () => {
    it('calls runCodegenSuite with backend-classified test IDs', async () => {
      const testCases = [
        makeBackendCase('B-030', 'Get users', '/api/users'),
        makeBackendCase('B-031', 'Create user', '/api/users/create'),
        makeUiCase('U-030', 'Click UI', 'Click register button')
      ];

      const deps = createIntegrationDeps(testCases, {
        runCodegenSuite: vi.fn(() => Promise.resolve({
          results: [
            { id: 'B-030', status: 'passed' },
            { id: 'B-031', status: 'failed', error: 'timeout' }
          ]
        }))
      });

      await runClassifiedPipeline(defaultOpts(deps));

      // runCodegenSuite must be called
      expect(deps.runCodegenSuite).toHaveBeenCalledTimes(1);

      // The config passed should include _classifiedFilter with backend IDs only
      const callArgs = deps.runCodegenSuite.mock.calls[0][0];
      expect(callArgs.config._classifiedFilter).toContain('B-030');
      expect(callArgs.config._classifiedFilter).toContain('B-031');
      expect(callArgs.config._classifiedFilter).not.toContain('U-030');
    });

    it('backend results carry classificationLabel and classificationGroup', async () => {
      const testCases = [
        makeBackendCase('B-032', 'Delete user', '/api/users/delete')
      ];

      const deps = createIntegrationDeps(testCases, {
        runCodegenSuite: vi.fn(() => Promise.resolve({
          results: [{ id: 'B-032', status: 'passed', title: 'Delete user' }]
        }))
      });

      const result = await runClassifiedPipeline(defaultOpts(deps));

      expect(result.results[0].classificationLabel).toBe('backend');
      expect(result.results[0].classificationGroup).toBe('backend');
    });
  });

  // ─── 11.4: UI tests produce step execution results ──────────────────────

  describe('11.4 UI tests produce step execution results', () => {
    it('UI-classified tests are executed with executeUiTest and produce step results', async () => {
      const testCases = [
        makeUiCase('U-040', 'Login UI flow', 'Click login button\nFill username\nClick submit')
      ];

      const deps = createIntegrationDeps(testCases, {
        executeUiTest: vi.fn(() => Promise.resolve({
          passed: true,
          failures: [],
          steps: [
            { action: 'click', target: 'login button', status: 'passed' },
            { action: 'fill', target: 'username', status: 'passed' },
            { action: 'click', target: 'submit', status: 'passed' }
          ],
          screenshots: ['screenshot1.png']
        }))
      });

      const result = await runClassifiedPipeline(defaultOpts(deps));

      // executeUiTest was called for the UI test
      expect(deps.executeUiTest).toHaveBeenCalledTimes(1);

      // Result includes step execution details
      const uiResult = result.results.find(r => r.id === 'U-040');
      expect(uiResult.status).toBe('passed');
      expect(uiResult.classificationLabel).toBe('ui');
      expect(uiResult.steps).toHaveLength(3);
      expect(uiResult.steps[0].action).toBe('click');
      expect(uiResult.screenshots).toContain('screenshot1.png');
    });

    it('failed UI step marks test as failed with failure details', async () => {
      const testCases = [
        makeUiCase('U-041', 'Broken flow', 'Click nonexistent element')
      ];

      const deps = createIntegrationDeps(testCases, {
        executeUiTest: vi.fn(() => Promise.resolve({
          passed: false,
          failures: ['Element not found: nonexistent element'],
          steps: [{ action: 'click', target: 'nonexistent element', status: 'failed' }],
          screenshots: ['U-041-failure.png']
        }))
      });

      const result = await runClassifiedPipeline(defaultOpts(deps));
      const uiResult = result.results.find(r => r.id === 'U-041');

      expect(uiResult.status).toBe('failed');
      expect(uiResult.failures).toContain('Element not found: nonexistent element');
    });
  });

  // ─── 11.5: Mixed tests include both UI execution and network validation ─

  describe('11.5 mixed tests include both UI execution and network validation', () => {
    it('mixed tests execute UI steps AND validate endpoints', async () => {
      const testCases = [
        makeMixedCase('M-050', 'Submit form calls API', 'Click submit button', 'POST /api/forms/submit')
      ];

      const deps = createIntegrationDeps(testCases, {
        executeUiTest: vi.fn(() => Promise.resolve({
          passed: true,
          failures: [],
          steps: [{ action: 'click', target: 'submit button', status: 'passed' }],
          screenshots: []
        }))
      });

      const result = await runClassifiedPipeline(defaultOpts(deps));

      // Mixed test was executed via UI executor
      expect(deps.executeUiTest).toHaveBeenCalledTimes(1);

      // Result includes endpoint validation info
      const mixedResult = result.results.find(r => r.id === 'M-050');
      expect(mixedResult.classificationLabel).toBe('mixed');
      expect(mixedResult.classificationGroup).toBe('mixed');
      expect(mixedResult).toHaveProperty('endpointValidation');
    });

    it('mixed test with missing endpoint call is marked failed', async () => {
      const testCases = [
        makeMixedCase('M-051', 'Click triggers save', 'Click save button', 'POST /api/data/save')
      ];

      // executeUiTest passes (UI works) but no network traffic is captured
      // Since the mock page doesn't emit responses, getCaptures() returns []
      // So the endpoint won't be found → validation fails
      const deps = createIntegrationDeps(testCases, {
        executeUiTest: vi.fn(() => Promise.resolve({
          passed: true,
          failures: [],
          steps: [{ action: 'click', target: 'save button', status: 'passed' }],
          screenshots: []
        }))
      });

      const result = await runClassifiedPipeline(defaultOpts(deps));
      const mixedResult = result.results.find(r => r.id === 'M-051');

      // Endpoint not captured → test fails due to network validation
      expect(mixedResult.status).toBe('failed');
      expect(mixedResult.failures.some(f => f.includes('/api/data/save'))).toBe(true);
    });
  });

  // ─── 11.6: Empty XLSX produces empty results with zero summary ──────────

  describe('11.6 empty XLSX produces empty results with zero summary', () => {
    it('zero test cases returns empty results and all-zero summary', async () => {
      const deps = createIntegrationDeps([]);
      const result = await runClassifiedPipeline(defaultOpts(deps));

      expect(result.results).toHaveLength(0);
      expect(result.summary.total).toBe(0);
      expect(result.summary.passed).toBe(0);
      expect(result.summary.failed).toBe(0);
      expect(result.summary.skipped).toBe(0);
      expect(result.summary.classification.total).toBe(0);
      expect(result.summary.classification.ui).toBe(0);
      expect(result.summary.classification.backend).toBe(0);
      expect(result.summary.classification.mixed).toBe(0);
    });

    it('logs zero summary percentages', async () => {
      const deps = createIntegrationDeps([]);
      const opts = defaultOpts(deps);
      await runClassifiedPipeline(opts);

      const logs = opts.onLog.mock.calls.map(c => c[0]);
      expect(logs.some(l => l.includes('Total: 0'))).toBe(true);
    });

    it('does not call runCodegenSuite or executeUiTest for empty suite', async () => {
      const deps = createIntegrationDeps([]);
      await runClassifiedPipeline(defaultOpts(deps));

      expect(deps.runCodegenSuite).not.toHaveBeenCalled();
      expect(deps.executeUiTest).not.toHaveBeenCalled();
      expect(deps.launchBrowser).not.toHaveBeenCalled();
    });
  });

  // ─── 11.7: All-backend XLSX behaves identically to pre-classification ───

  describe('11.7 all-backend XLSX behaves identically to pre-classification behavior', () => {
    it('all-backend suite only calls runCodegenSuite, never launches browser', async () => {
      const testCases = [
        makeBackendCase('B-070', 'Auth login', '/api/auth/login'),
        makeBackendCase('B-071', 'Get profile', '/api/profile'),
        makeBackendCase('B-072', 'Update settings', '/api/settings'),
        makeBackendCase('B-073', 'Delete account', '/api/account/delete')
      ];

      const deps = createIntegrationDeps(testCases, {
        runCodegenSuite: vi.fn(() => Promise.resolve({
          results: [
            { id: 'B-070', status: 'passed' },
            { id: 'B-071', status: 'passed' },
            { id: 'B-072', status: 'failed', error: '403 Forbidden' },
            { id: 'B-073', status: 'passed' }
          ]
        }))
      });

      const result = await runClassifiedPipeline(defaultOpts(deps));

      // Only backend executor called
      expect(deps.runCodegenSuite).toHaveBeenCalledTimes(1);
      expect(deps.launchBrowser).not.toHaveBeenCalled();
      expect(deps.executeUiTest).not.toHaveBeenCalled();

      // All results are backend-labeled
      expect(result.results.every(r => r.classificationLabel === 'backend')).toBe(true);
      expect(result.results.every(r => r.classificationGroup === 'backend')).toBe(true);

      // Summary reflects all-backend
      expect(result.summary.classification.backend).toBe(4);
      expect(result.summary.classification.ui).toBe(0);
      expect(result.summary.classification.mixed).toBe(0);
    });

    it('backend results pass through status correctly from codegen runner', async () => {
      const testCases = [
        makeBackendCase('B-074', 'Passing test', '/api/v1/users'),
        makeBackendCase('B-075', 'Failing test', '/api/v1/orders')
      ];

      const deps = createIntegrationDeps(testCases, {
        runCodegenSuite: vi.fn(() => Promise.resolve({
          results: [
            { id: 'B-074', status: 'passed', title: 'Passing test' },
            { id: 'B-075', status: 'failed', title: 'Failing test', error: 'Status 500' }
          ]
        }))
      });

      const result = await runClassifiedPipeline(defaultOpts(deps));

      expect(result.summary.passed).toBe(1);
      expect(result.summary.failed).toBe(1);
      expect(result.results[0].status).toBe('passed');
      expect(result.results[1].status).toBe('failed');
    });

    it('logs skip message for UI and mixed batches when all-backend', async () => {
      const testCases = [
        makeBackendCase('B-076', 'Only backend', '/api/test')
      ];

      const deps = createIntegrationDeps(testCases, {
        runCodegenSuite: vi.fn(() => Promise.resolve({
          results: [{ id: 'B-076', status: 'passed' }]
        }))
      });

      const opts = defaultOpts(deps);
      await runClassifiedPipeline(opts);

      const logs = opts.onLog.mock.calls.map(c => c[0]);
      expect(logs.some(l => l.includes('Skipping UI batch'))).toBe(true);
      expect(logs.some(l => l.includes('Skipping mixed batch'))).toBe(true);
    });
  });
});
