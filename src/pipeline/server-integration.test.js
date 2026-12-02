'use strict';

/**
 * server-integration.test.js
 * ──────────────────────────
 * Unit tests verifying the integration contract between server.js and
 * the crawlMapExecute pipeline module.
 *
 * We test two key contracts:
 * 1. runCrawlMapExecute accepts the argument shape that server.js passes
 * 2. The result shape { summary, results, reportPaths } is compatible with
 *    downstream report handling in server.js
 *
 * Validates: Requirements 1.6, 1.7, 1.8
 */

// Mock logger to suppress console output during tests
vi.mock('../utils/logger', () => ({
  info: vi.fn()
}));

const { runCrawlMapExecute } = require('./crawlMapExecute');

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Create mock deps that simulate a full pipeline run without
 * requiring Playwright, AI, or file system access.
 */
function createMockDeps(overrides = {}) {
  const testCases = overrides._testCases || [
    { id: 'ADM-001', title: 'Admin Login', steps: 'Enter credentials', expectedResult: 'Login successful' },
    { id: 'ADM-002', title: 'View Dashboard', steps: 'Navigate to dashboard', expectedResult: 'Dashboard visible' }
  ];

  return {
    loadSuiteCases: vi.fn().mockResolvedValue(testCases),
    classifyAll: vi.fn().mockResolvedValue({
      classifications: testCases.map(tc => ({ label: 'ui', testCase: tc }))
    }),
    crawlSite: vi.fn().mockResolvedValue({
      pages: [
        { url: 'http://localhost:3000/login', title: 'Login', elements: [], navPath: [] },
        { url: 'http://localhost:3000/dashboard', title: 'Dashboard', elements: [], navPath: [] }
      ],
      metadata: { pageCount: 2, elementCount: 10, duration: 5000, baseUrl: 'http://localhost:3000' }
    }),
    mapTestCases: vi.fn().mockResolvedValue({
      success: true,
      mappings: testCases.map((tc, i) => ({
        testId: tc.id,
        pageUrl: i === 0 ? 'http://localhost:3000/login' : 'http://localhost:3000/dashboard',
        navInstructions: `Navigate to page ${i}`,
        confidence: 0.85
      }))
    }),
    executeUiTest: vi.fn().mockResolvedValue({ passed: true, steps: [], failures: [] }),
    parseSteps: vi.fn().mockReturnValue([]),
    createAiLayer: vi.fn().mockReturnValue({ provider: {} }),
    delay: vi.fn().mockResolvedValue(undefined),
    ...overrides
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('server.js integration contract', () => {

  describe('runCrawlMapExecute accepts server.js argument shape', () => {

    test('accepts the exact argument shape that server.js passes', async () => {
      // This replicates the exact call pattern from server.js line ~660:
      //   const { summary, results, reportPaths } = await runCrawlMapExecute({
      //     suiteDir: SUITES_DIR,
      //     config, runId, runtime, onLog: (line) => log(runId, line)
      //   });
      const deps = createMockDeps();

      const result = await runCrawlMapExecute({
        suiteDir: '/path/to/test_suites/admin',
        config: {
          baseUrl: 'http://localhost:3000',
          allowedDomains: ['localhost'],
          auth: {
            enabled: true,
            loginUrl: 'http://localhost:3000/login',
            username: 'admin@example.com',
            password: 'password123'
          },
          crawl: {
            maxDepth: 10,
            maxPages: 200,
            pacingDelay: 1000
          }
        },
        runId: '1781531770587',
        runtime: {
          bearerToken: 'eyJhbGciOiJIUzI1NiJ9.test-token',
          storageStatePath: '/path/to/reports/suite-storage-state-1781531770587.json',
          refreshToken: 'refresh-token-value',
          tempToken: 'temp-token-value'
        },
        onLog: () => {},
        _deps: deps
      });

      // Pipeline should complete without throwing
      expect(result).toBeDefined();
      expect(result.summary).toBeDefined();
      expect(result.results).toBeDefined();
      expect(result.reportPaths).toBeDefined();
    });

    test('accepts runtime with empty strings (unauthenticated mode)', async () => {
      // server.js sets runtime = { bearerToken: '', storageStatePath: '' }
      // when auth is disabled or credentials are absent
      const deps = createMockDeps();

      const result = await runCrawlMapExecute({
        suiteDir: '/path/to/test_suites/admin',
        config: {
          baseUrl: 'http://localhost:5173',
          allowedDomains: ['localhost'],
          auth: { enabled: false }
        },
        runId: Date.now().toString(),
        runtime: { bearerToken: '', storageStatePath: '' },
        onLog: () => {},
        _deps: deps
      });

      expect(result).toBeDefined();
      expect(result.summary).toBeDefined();
    });

    test('passes suiteDir correctly to loadSuiteCases', async () => {
      const deps = createMockDeps();
      const suiteDir = '/custom/path/to/test_suites/admin';

      await runCrawlMapExecute({
        suiteDir,
        config: { baseUrl: 'http://localhost:3000' },
        runId: 'run-123',
        runtime: { bearerToken: 'token', storageStatePath: '/tmp/state.json' },
        onLog: () => {},
        _deps: deps
      });

      expect(deps.loadSuiteCases).toHaveBeenCalledWith(suiteDir);
    });

    test('passes config and runtime to crawlSite', async () => {
      const deps = createMockDeps();
      const config = {
        baseUrl: 'http://10.10.9.123:5173',
        allowedDomains: ['10.10.9.123'],
        crawl: { maxDepth: 5, maxPages: 50, pacingDelay: 500 }
      };
      const runtime = {
        bearerToken: 'real-token',
        storageStatePath: '/reports/suite-storage-state-abc.json'
      };

      await runCrawlMapExecute({
        suiteDir: '/suites',
        config,
        runId: 'abc',
        runtime,
        onLog: () => {},
        _deps: deps
      });

      expect(deps.crawlSite).toHaveBeenCalledWith(
        expect.objectContaining({
          config,
          runtime,
          onLog: expect.any(Function)
        })
      );
    });

    test('passes onLog callback that can be invoked', async () => {
      const logMessages = [];
      const deps = createMockDeps();

      await runCrawlMapExecute({
        suiteDir: '/suites',
        config: { baseUrl: 'http://localhost:3000' },
        runId: 'log-test',
        runtime: { bearerToken: '', storageStatePath: '' },
        onLog: (line) => logMessages.push(line),
        _deps: deps
      });

      // Pipeline produces log messages during execution
      expect(logMessages.length).toBeGreaterThan(0);
      expect(logMessages.some(m => typeof m === 'string')).toBe(true);
    });
  });

  describe('result format compatibility with downstream report handling', () => {

    test('result can be destructured as { summary, results, reportPaths }', async () => {
      // server.js does:
      //   const { summary, results, reportPaths } = await runCrawlMapExecute({...});
      const deps = createMockDeps();

      const { summary, results, reportPaths } = await runCrawlMapExecute({
        suiteDir: '/suites',
        config: { baseUrl: 'http://localhost:3000', crawl: { pacingDelay: 0 } },
        runId: 'destructure-test',
        runtime: { bearerToken: 'token', storageStatePath: '/tmp/state.json' },
        onLog: () => {},
        _deps: deps
      });

      expect(summary).toBeDefined();
      expect(results).toBeDefined();
      expect(reportPaths).toBeDefined();
    });

    test('summary.passed and summary.failed are numeric (used for exit code)', async () => {
      // server.js does:
      //   exitCode: summary.failed > 0 ? 1 : 0
      const deps = createMockDeps();

      const { summary } = await runCrawlMapExecute({
        suiteDir: '/suites',
        config: { baseUrl: 'http://localhost:3000', crawl: { pacingDelay: 0 } },
        runId: 'numeric-test',
        runtime: { bearerToken: '', storageStatePath: '' },
        onLog: () => {},
        _deps: deps
      });

      expect(typeof summary.passed).toBe('number');
      expect(typeof summary.failed).toBe('number');
      expect(typeof summary.total).toBe('number');
      expect(typeof summary.skipped).toBe('number');

      // Verify the server.js exit code logic works
      const exitCode = summary.failed > 0 ? 1 : 0;
      expect(typeof exitCode).toBe('number');
      expect(exitCode === 0 || exitCode === 1).toBe(true);
    });

    test('summary fields support server.js log format string', async () => {
      // server.js does:
      //   log(runId, `[CODEGEN] COMPLETE — ${summary.passed} passed, ${summary.failed} failed`);
      const deps = createMockDeps();

      const { summary } = await runCrawlMapExecute({
        suiteDir: '/suites',
        config: { baseUrl: 'http://localhost:3000', crawl: { pacingDelay: 0 } },
        runId: 'format-test',
        runtime: { bearerToken: '', storageStatePath: '' },
        onLog: () => {},
        _deps: deps
      });

      const logLine = `[CODEGEN] COMPLETE — ${summary.passed} passed, ${summary.failed} failed`;
      expect(logLine).toMatch(/COMPLETE — \d+ passed, \d+ failed/);
    });

    test('completions object shape is valid (exitCode, report_url, runId, summary)', async () => {
      // server.js stores:
      //   completions[runId] = { exitCode: summary.failed > 0 ? 1 : 0, report_url, runId, summary };
      const deps = createMockDeps();
      const runId = '1781531770587';

      const { summary } = await runCrawlMapExecute({
        suiteDir: '/suites',
        config: { baseUrl: 'http://localhost:3000', crawl: { pacingDelay: 0 } },
        runId,
        runtime: { bearerToken: '', storageStatePath: '' },
        onLog: () => {},
        _deps: deps
      });

      // Simulate the completions object construction from server.js
      const completions = {};
      completions[runId] = {
        exitCode: summary.failed > 0 ? 1 : 0,
        report_url: null, // reportForRun(runId) may return null
        runId,
        summary
      };

      expect(completions[runId].exitCode).toBe(0);
      expect(completions[runId].runId).toBe(runId);
      expect(completions[runId].summary).toEqual(summary);
      expect(completions[runId].summary.total).toBe(
        completions[runId].summary.passed +
        completions[runId].summary.failed +
        completions[runId].summary.skipped
      );
    });

    test('result with failures produces exitCode 1', async () => {
      const deps = createMockDeps({
        executeUiTest: vi.fn().mockResolvedValue({ passed: false, steps: [], failures: ['Assertion failed'] })
      });

      const { summary } = await runCrawlMapExecute({
        suiteDir: '/suites',
        config: { baseUrl: 'http://localhost:3000', crawl: { pacingDelay: 0 } },
        runId: 'fail-test',
        runtime: { bearerToken: '', storageStatePath: '' },
        onLog: () => {},
        _deps: deps
      });

      expect(summary.failed).toBeGreaterThan(0);
      const exitCode = summary.failed > 0 ? 1 : 0;
      expect(exitCode).toBe(1);
    });

    test('reportPaths is always an array (even when empty)', async () => {
      const deps = createMockDeps();

      const { reportPaths } = await runCrawlMapExecute({
        suiteDir: '/suites',
        config: { baseUrl: 'http://localhost:3000', crawl: { pacingDelay: 0 } },
        runId: 'paths-test',
        runtime: { bearerToken: '', storageStatePath: '' },
        onLog: () => {},
        _deps: deps
      });

      expect(Array.isArray(reportPaths)).toBe(true);
    });

    test('result maintains contract when pipeline aborts early (empty site map)', async () => {
      const deps = createMockDeps({
        crawlSite: vi.fn().mockResolvedValue({
          pages: [],
          metadata: { pageCount: 0, elementCount: 0, duration: 0, baseUrl: 'http://localhost' }
        })
      });

      const { summary, results, reportPaths } = await runCrawlMapExecute({
        suiteDir: '/suites',
        config: { baseUrl: 'http://localhost:3000', crawl: { pacingDelay: 0 } },
        runId: 'abort-test',
        runtime: { bearerToken: '', storageStatePath: '' },
        onLog: () => {},
        _deps: deps
      });

      // Even on early abort, the result must be destructurable and valid
      expect(typeof summary.total).toBe('number');
      expect(typeof summary.passed).toBe('number');
      expect(typeof summary.failed).toBe('number');
      expect(typeof summary.skipped).toBe('number');
      expect(Array.isArray(results)).toBe(true);
      expect(Array.isArray(reportPaths)).toBe(true);
    });

    test('result maintains contract when pipeline throws (crawlSite crashes)', async () => {
      const deps = createMockDeps({
        crawlSite: vi.fn().mockRejectedValue(new Error('Browser launch failed'))
      });

      const { summary, results, reportPaths } = await runCrawlMapExecute({
        suiteDir: '/suites',
        config: { baseUrl: 'http://localhost:3000', crawl: { pacingDelay: 0 } },
        runId: 'crash-test',
        runtime: { bearerToken: '', storageStatePath: '' },
        onLog: () => {},
        _deps: deps
      });

      expect(typeof summary.total).toBe('number');
      expect(typeof summary.failed).toBe('number');
      expect(Array.isArray(results)).toBe(true);
      expect(Array.isArray(reportPaths)).toBe(true);
    });
  });

  describe('module exports', () => {

    test('crawlMapExecute module exports runCrawlMapExecute function', () => {
      const mod = require('./crawlMapExecute');
      expect(mod).toHaveProperty('runCrawlMapExecute');
      expect(typeof mod.runCrawlMapExecute).toBe('function');
    });
  });
});
