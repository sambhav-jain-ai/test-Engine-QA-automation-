'use strict';

/**
 * Unit tests for classifiedPipeline.js
 * Uses dependency injection (_deps) to isolate the orchestrator from real modules.
 */

// Mock logger to suppress console output during tests
vi.mock('../utils/logger', () => ({
  info: vi.fn()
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

function createMockDeps(overrides = {}) {
  return {
    loadSuiteCases: vi.fn(() => []),
    classifyAll: vi.fn(() => ({
      classifications: [],
      summary: { total: 0, ui: 0, backend: 0, mixed: 0, uiPercent: 0, backendPercent: 0, mixedPercent: 0 }
    })),
    parseSteps: vi.fn(() => [{ action: 'click', target: 'button', value: null, raw: 'click button' }]),
    executeUiTest: vi.fn(() => Promise.resolve({ passed: true, failures: [], steps: [], screenshots: [] })),
    runCodegenSuite: vi.fn(() => Promise.resolve({ summary: {}, results: [], reportPaths: [] })),
    launchBrowser: vi.fn(() => Promise.resolve(mockBrowser)),
    ...overrides
  };
}

// ─── Test Helpers ────────────────────────────────────────────────────────────

function createTestCase(overrides = {}) {
  return {
    id: 'TC-001',
    title: 'Test Case 1',
    steps: 'Click login button',
    endpoints: '',
    testData: '',
    expectedResult: 'Success',
    ...overrides
  };
}

function createClassification(testCase, label, confidence = 0.9) {
  return { testCase, label, confidence, signals: [] };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('runClassifiedPipeline', () => {
  let deps;

  const defaultOpts = () => ({
    suiteDir: '/test/suites',
    config: { baseUrl: 'http://localhost:3000', auth: {} },
    runId: 'test-run-001',
    runtime: { bearerToken: 'test-token', storageStatePath: '/tmp/state.json' },
    onLog: vi.fn(),
    _deps: deps
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockContext.newPage.mockResolvedValue(mockPage);
    mockBrowser.newContext.mockResolvedValue(mockContext);
    deps = createMockDeps();
  });

  // ─── 7.1: Exports runClassifiedPipeline ─────────────────────────────────

  test('exports runClassifiedPipeline as a function', () => {
    expect(typeof runClassifiedPipeline).toBe('function');
  });

  test('accepts { suiteDir, config, runId, runtime, onLog } and returns a promise', () => {
    const result = runClassifiedPipeline({ ...defaultOpts(), _deps: deps });
    expect(result).toBeInstanceOf(Promise);
    return result;
  });

  // ─── 7.2: Loads test cases via loadSuiteCases ──────────────────────────

  test('calls loadSuiteCases with suiteDir', async () => {
    await runClassifiedPipeline({ ...defaultOpts(), _deps: deps });
    expect(deps.loadSuiteCases).toHaveBeenCalledWith('/test/suites');
  });

  // ─── 7.3: Classifies all test cases and logs summary ───────────────────

  test('calls classifyAll with loaded test cases', async () => {
    const cases = [createTestCase({ id: 'TC-001' }), createTestCase({ id: 'TC-002' })];
    deps.loadSuiteCases.mockReturnValue(cases);

    await runClassifiedPipeline({ ...defaultOpts(), _deps: deps });
    expect(deps.classifyAll).toHaveBeenCalledWith(cases);
  });

  test('logs classification summary', async () => {
    deps.classifyAll.mockReturnValue({
      classifications: [],
      summary: { total: 5, ui: 2, backend: 2, mixed: 1, uiPercent: 40, backendPercent: 40, mixedPercent: 20 }
    });
    const opts = { ...defaultOpts(), _deps: deps };

    await runClassifiedPipeline(opts);

    const logCalls = opts.onLog.mock.calls.map(c => c[0]);
    expect(logCalls.some(l => l.includes('Classification Summary'))).toBe(true);
    expect(logCalls.some(l => l.includes('Backend: 2'))).toBe(true);
    expect(logCalls.some(l => l.includes('UI: 2'))).toBe(true);
    expect(logCalls.some(l => l.includes('Mixed: 1'))).toBe(true);
  });

  // ─── 7.4: Partitions into backend, UI, and mixed groups ────────────────

  test('partitions classifications into three groups and executes each', async () => {
    const backendCase = createTestCase({ id: 'B-001', endpoints: '/api/users' });
    const uiCase = createTestCase({ id: 'U-001', steps: 'Click button' });
    const mixedCase = createTestCase({ id: 'M-001', endpoints: '/api/data', steps: 'Click submit' });

    deps.loadSuiteCases.mockReturnValue([backendCase, uiCase, mixedCase]);
    deps.classifyAll.mockReturnValue({
      classifications: [
        createClassification(backendCase, 'backend'),
        createClassification(uiCase, 'ui'),
        createClassification(mixedCase, 'mixed')
      ],
      summary: { total: 3, ui: 1, backend: 1, mixed: 1, uiPercent: 33.3, backendPercent: 33.3, mixedPercent: 33.3 }
    });
    deps.runCodegenSuite.mockResolvedValue({ results: [{ id: 'B-001', status: 'passed' }] });

    await runClassifiedPipeline({ ...defaultOpts(), _deps: deps });

    expect(deps.runCodegenSuite).toHaveBeenCalled();
    expect(deps.executeUiTest).toHaveBeenCalled();
  });

  // ─── 7.5: Executes backend tests first using runCodegenSuite ────────────

  test('executes backend tests using runCodegenSuite with filtered config', async () => {
    const backendCase = createTestCase({ id: 'B-001', endpoints: '/api/users' });
    deps.loadSuiteCases.mockReturnValue([backendCase]);
    deps.classifyAll.mockReturnValue({
      classifications: [createClassification(backendCase, 'backend')],
      summary: { total: 1, ui: 0, backend: 1, mixed: 0, uiPercent: 0, backendPercent: 100, mixedPercent: 0 }
    });
    deps.runCodegenSuite.mockResolvedValue({
      results: [{ id: 'B-001', status: 'passed', title: 'Test' }],
      summary: { total: 1, passed: 1 }
    });

    const result = await runClassifiedPipeline({ ...defaultOpts(), _deps: deps });
    expect(deps.runCodegenSuite).toHaveBeenCalledWith(expect.objectContaining({
      suiteDir: '/test/suites',
      runId: 'test-run-001-backend',
      runtime: { bearerToken: 'test-token', storageStatePath: '/tmp/state.json' }
    }));
    expect(result.results[0].classificationLabel).toBe('backend');
  });

  // ─── 7.6: Creates shared authenticated browser context ─────────────────

  test('creates browser context with storageState for UI tests', async () => {
    const uiCase = createTestCase({ id: 'U-001' });
    deps.loadSuiteCases.mockReturnValue([uiCase]);
    deps.classifyAll.mockReturnValue({
      classifications: [createClassification(uiCase, 'ui')],
      summary: { total: 1, ui: 1, backend: 0, mixed: 0, uiPercent: 100, backendPercent: 0, mixedPercent: 0 }
    });

    await runClassifiedPipeline({ ...defaultOpts(), _deps: deps });

    expect(deps.launchBrowser).toHaveBeenCalled();
    expect(mockBrowser.newContext).toHaveBeenCalledWith(
      expect.objectContaining({ storageState: '/tmp/state.json' })
    );
  });

  // ─── 7.7: Executes UI tests using uiTestExecutor ───────────────────────

  test('calls executeUiTest for each UI-classified case', async () => {
    const uiCase1 = createTestCase({ id: 'U-001' });
    const uiCase2 = createTestCase({ id: 'U-002' });
    deps.loadSuiteCases.mockReturnValue([uiCase1, uiCase2]);
    deps.classifyAll.mockReturnValue({
      classifications: [
        createClassification(uiCase1, 'ui'),
        createClassification(uiCase2, 'ui')
      ],
      summary: { total: 2, ui: 2, backend: 0, mixed: 0, uiPercent: 100, backendPercent: 0, mixedPercent: 0 }
    });

    await runClassifiedPipeline({ ...defaultOpts(), _deps: deps });

    expect(deps.executeUiTest).toHaveBeenCalledTimes(2);
  });

  // ─── 7.8: Executes mixed tests with network validation ─────────────────

  test('executes mixed tests with UI execution and endpoint validation', async () => {
    const mixedCase = createTestCase({ id: 'M-001', endpoints: '/api/submit', steps: 'Click submit' });
    deps.loadSuiteCases.mockReturnValue([mixedCase]);
    deps.classifyAll.mockReturnValue({
      classifications: [createClassification(mixedCase, 'mixed')],
      summary: { total: 1, ui: 0, backend: 0, mixed: 1, uiPercent: 0, backendPercent: 0, mixedPercent: 100 }
    });

    const result = await runClassifiedPipeline({ ...defaultOpts(), _deps: deps });

    expect(deps.executeUiTest).toHaveBeenCalledTimes(1);
    expect(result.results[0].classificationLabel).toBe('mixed');
    expect(result.results[0]).toHaveProperty('endpointValidation');
  });

  // ─── 7.9: Merges results preserving execution order ────────────────────

  test('results ordered: backend → UI → mixed', async () => {
    const backendCase = createTestCase({ id: 'B-001', endpoints: '/api/users' });
    const uiCase = createTestCase({ id: 'U-001' });
    const mixedCase = createTestCase({ id: 'M-001', endpoints: '/api/data', steps: 'Click submit' });

    deps.loadSuiteCases.mockReturnValue([backendCase, uiCase, mixedCase]);
    deps.classifyAll.mockReturnValue({
      classifications: [
        createClassification(backendCase, 'backend'),
        createClassification(uiCase, 'ui'),
        createClassification(mixedCase, 'mixed')
      ],
      summary: { total: 3, ui: 1, backend: 1, mixed: 1, uiPercent: 33.3, backendPercent: 33.3, mixedPercent: 33.3 }
    });
    deps.runCodegenSuite.mockResolvedValue({
      results: [{ id: 'B-001', status: 'passed', title: 'Backend' }]
    });

    const result = await runClassifiedPipeline({ ...defaultOpts(), _deps: deps });

    expect(result.results[0].classificationGroup).toBe('backend');
    expect(result.results[1].classificationGroup).toBe('ui');
    expect(result.results[2].classificationGroup).toBe('mixed');
  });

  // ─── 7.10: Handles session expiry / browser failures ───────────────────

  test('UI tests run and produce results for all cases', async () => {
    const uiCase1 = createTestCase({ id: 'U-001' });
    const uiCase2 = createTestCase({ id: 'U-002' });

    deps.loadSuiteCases.mockReturnValue([uiCase1, uiCase2]);
    deps.classifyAll.mockReturnValue({
      classifications: [
        createClassification(uiCase1, 'ui'),
        createClassification(uiCase2, 'ui')
      ],
      summary: { total: 2, ui: 2, backend: 0, mixed: 0, uiPercent: 100, backendPercent: 0, mixedPercent: 0 }
    });

    const result = await runClassifiedPipeline({ ...defaultOpts(), _deps: deps });

    const uiResults = result.results.filter(r => r.classificationGroup === 'ui');
    expect(uiResults.length).toBe(2);
    expect(uiResults.every(r => r.status === 'passed')).toBe(true);
  });

  test('skips UI/mixed tests if browser cannot be launched', async () => {
    deps.launchBrowser.mockRejectedValueOnce(new Error('Browser not available'));

    const uiCase = createTestCase({ id: 'U-001' });
    deps.loadSuiteCases.mockReturnValue([uiCase]);
    deps.classifyAll.mockReturnValue({
      classifications: [createClassification(uiCase, 'ui')],
      summary: { total: 1, ui: 1, backend: 0, mixed: 0, uiPercent: 100, backendPercent: 0, mixedPercent: 0 }
    });

    const result = await runClassifiedPipeline({ ...defaultOpts(), _deps: deps });

    expect(result.results[0].status).toBe('skipped');
    expect(result.results[0].skipReason).toContain('unavailable');
  });

  // ─── 7.11: Logs start and completion of each group batch ───────────────

  test('logs start and completion for backend batch', async () => {
    const backendCase = createTestCase({ id: 'B-001', endpoints: '/api/users' });
    deps.loadSuiteCases.mockReturnValue([backendCase]);
    deps.classifyAll.mockReturnValue({
      classifications: [createClassification(backendCase, 'backend')],
      summary: { total: 1, ui: 0, backend: 1, mixed: 0, uiPercent: 0, backendPercent: 100, mixedPercent: 0 }
    });
    deps.runCodegenSuite.mockResolvedValue({ results: [{ id: 'B-001', status: 'passed' }] });

    const opts = { ...defaultOpts(), _deps: deps };
    await runClassifiedPipeline(opts);

    const logCalls = opts.onLog.mock.calls.map(c => c[0]);
    expect(logCalls.some(l => l.includes('Starting backend batch'))).toBe(true);
    expect(logCalls.some(l => l.includes('Backend batch complete'))).toBe(true);
  });

  test('logs skip message for empty groups', async () => {
    const opts = { ...defaultOpts(), _deps: deps };
    await runClassifiedPipeline(opts);

    const logCalls = opts.onLog.mock.calls.map(c => c[0]);
    expect(logCalls.some(l => l.includes('Skipping backend batch'))).toBe(true);
    expect(logCalls.some(l => l.includes('Skipping UI batch'))).toBe(true);
  });

  test('logs start and completion for UI and mixed batches', async () => {
    const uiCase = createTestCase({ id: 'U-001' });
    const mixedCase = createTestCase({ id: 'M-001', endpoints: '/api/x', steps: 'Click' });
    deps.loadSuiteCases.mockReturnValue([uiCase, mixedCase]);
    deps.classifyAll.mockReturnValue({
      classifications: [
        createClassification(uiCase, 'ui'),
        createClassification(mixedCase, 'mixed')
      ],
      summary: { total: 2, ui: 1, backend: 0, mixed: 1, uiPercent: 50, backendPercent: 0, mixedPercent: 50 }
    });

    const opts = { ...defaultOpts(), _deps: deps };
    await runClassifiedPipeline(opts);

    const logCalls = opts.onLog.mock.calls.map(c => c[0]);
    expect(logCalls.some(l => l.includes('Starting UI batch'))).toBe(true);
    expect(logCalls.some(l => l.includes('UI batch complete'))).toBe(true);
    expect(logCalls.some(l => l.includes('Starting mixed batch'))).toBe(true);
    expect(logCalls.some(l => l.includes('Mixed batch complete'))).toBe(true);
  });

  // ─── Additional: Return structure and error handling ────────────────────

  test('returns { summary, results, reportPaths }', async () => {
    const result = await runClassifiedPipeline({ ...defaultOpts(), _deps: deps });
    expect(result).toHaveProperty('summary');
    expect(result).toHaveProperty('results');
    expect(result).toHaveProperty('reportPaths');
    expect(result.summary).toHaveProperty('total');
    expect(result.summary).toHaveProperty('passed');
    expect(result.summary).toHaveProperty('failed');
    expect(result.summary).toHaveProperty('skipped');
    expect(result.summary).toHaveProperty('classification');
  });

  test('handles classification error by defaulting to backend (R8.8)', async () => {
    const testCase = createTestCase({ id: 'TC-001' });
    deps.loadSuiteCases.mockReturnValue([testCase]);
    deps.classifyAll.mockImplementation(() => { throw new Error('Classification failed'); });
    deps.runCodegenSuite.mockResolvedValue({
      results: [{ id: 'TC-001', status: 'passed' }]
    });

    const opts = { ...defaultOpts(), _deps: deps };
    const result = await runClassifiedPipeline(opts);

    expect(deps.runCodegenSuite).toHaveBeenCalled();
    const logCalls = opts.onLog.mock.calls.map(c => c[0]);
    expect(logCalls.some(l => l.includes('defaulting all to backend'))).toBe(true);
  });

  test('empty suite produces empty results with zero summary', async () => {
    const result = await runClassifiedPipeline({ ...defaultOpts(), _deps: deps });

    expect(result.results).toHaveLength(0);
    expect(result.summary.total).toBe(0);
    expect(result.summary.passed).toBe(0);
    expect(result.summary.failed).toBe(0);
  });
});
