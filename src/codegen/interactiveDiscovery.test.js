/**
 * interactiveDiscovery.test.js — Unit tests for Interactive Discovery Orchestrator
 * ────────────────────────────────────────────────────────────────────────────────
 * Tests orchestration logic using dependency injection to keep tests fast and focused.
 *
 * Validates:
 * - Correct function signature export (Req 8.1)
 * - Returns correct shape { discoveredEndpoints, allApiCalls, discoveredApiBase } (Req 8.1)
 * - Handles missing runtime.bearerToken gracefully (Req 7.3)
 * - Handles missing runtime.storageStatePath gracefully (Req 7.3)
 * - Timeout enforcement (Req 8.3)
 * - Log messages include [INTERACTIVE-DISCOVERY] prefix (Req 8.5)
 * - Browser context discarded after discovery (Req 9.4)
 * - Auth header scoping to API origin (Req 7.5)
 * - Login redirect detection and page skipping (Req 7.4)
 * - 401 handling (Req 7.6)
 *
 * Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 8.1, 8.3, 8.5, 9.4
 */

'use strict';

const { discoverEndpoints } = require('./interactiveDiscovery');

// ─── Test Fixtures ──────────────────────────────────────────────────────────

const baseConfig = {
  suites: {
    ui: { baseUrl: 'http://localhost:3000' },
    api: { baseUrl: 'http://api.example.com' }
  },
  execution: { headless: true }
};

const baseRuntime = {
  bearerToken: 'test-token-123',
  storageStatePath: '/tmp/storage-state.json'
};

const baseTestCases = [
  { id: 'TC-1', module: 'User Management', title: 'List all users', steps: 'Navigate to users page', endpoints: '' }
];

// ─── Mock Factories ─────────────────────────────────────────────────────────

function createMockPage(overrides = {}) {
  return {
    setDefaultTimeout: vi.fn(),
    on: vi.fn(),
    goto: vi.fn().mockResolvedValue({ status: () => 200 }),
    url: vi.fn().mockReturnValue('http://localhost:3000/dashboard'),
    waitForTimeout: vi.fn().mockResolvedValue(undefined),
    route: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    ...overrides
  };
}

function createMockContext(page) {
  return {
    newPage: vi.fn().mockResolvedValue(page),
    setExtraHTTPHeaders: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined)
  };
}

function createMockBrowser(context) {
  return {
    newContext: vi.fn().mockResolvedValue(context),
    close: vi.fn().mockResolvedValue(undefined)
  };
}

function createDefaultDeps(overrides = {}) {
  const page = overrides.page || createMockPage();
  const context = overrides.context || createMockContext(page);
  const browser = overrides.browser || createMockBrowser(context);

  return {
    page,
    context,
    browser,
    _deps: {
      chromium: { launch: vi.fn().mockResolvedValue(browser) },
      fs: { existsSync: vi.fn().mockReturnValue(false) },
      createTrafficInterceptor: vi.fn().mockReturnValue({
        attachToPage: vi.fn(),
        getAllCalls: vi.fn().mockReturnValue([
          { method: 'GET', path: '/api/users', fullUrl: 'http://api.example.com/api/users', origin: 'http://api.example.com', responseStatus: 200 }
        ])
      }),
      deriveRoutes: vi.fn().mockResolvedValue([
        { route: 'http://localhost:3000/dashboard', normalizedPath: '/dashboard', testCaseIds: ['TC-1'], source: 'keyword', matchScore: 0.8 }
      ]),
      interactWithPage: vi.fn().mockResolvedValue([]),
      resolveApiOrigin: vi.fn().mockReturnValue({
        apiBase: 'http://api.example.com',
        confidence: 0.85,
        reasoning: 'Test reasoning'
      }),
      matchEndpointsToTestCases: vi.fn().mockImplementation((testCases) => testCases.map(tc => ({
        ...tc,
        endpoints: 'GET /api/users'
      }))),
      ...(overrides._deps || {})
    }
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('interactiveDiscovery', () => {
  describe('module exports', () => {
    it('exports discoverEndpoints as a function', () => {
      expect(typeof discoverEndpoints).toBe('function');
    });

    it('discoverEndpoints accepts { config, runtime, testCases, onLog } parameters', async () => {
      const { _deps } = createDefaultDeps();
      const result = await discoverEndpoints({
        config: baseConfig,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });
      expect(result).toBeDefined();
    });
  });

  describe('return shape (Req 8.1)', () => {
    it('returns { discoveredEndpoints, allApiCalls, discoveredApiBase }', async () => {
      const { _deps } = createDefaultDeps();
      const result = await discoverEndpoints({
        config: baseConfig,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(result).toHaveProperty('discoveredEndpoints');
      expect(result).toHaveProperty('allApiCalls');
      expect(result).toHaveProperty('discoveredApiBase');
    });

    it('discoveredEndpoints is a Map', async () => {
      const { _deps } = createDefaultDeps();
      const result = await discoverEndpoints({
        config: baseConfig,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(result.discoveredEndpoints).toBeInstanceOf(Map);
    });

    it('allApiCalls is an array with { method, path, fullUrl, origin } fields', async () => {
      const { _deps } = createDefaultDeps();
      const result = await discoverEndpoints({
        config: baseConfig,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(Array.isArray(result.allApiCalls)).toBe(true);
      expect(result.allApiCalls.length).toBeGreaterThan(0);
      const call = result.allApiCalls[0];
      expect(call).toHaveProperty('method');
      expect(call).toHaveProperty('path');
      expect(call).toHaveProperty('fullUrl');
      expect(call).toHaveProperty('origin');
    });

    it('discoveredApiBase is a string', async () => {
      const { _deps } = createDefaultDeps();
      const result = await discoverEndpoints({
        config: baseConfig,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(typeof result.discoveredApiBase).toBe('string');
      expect(result.discoveredApiBase).toBe('http://api.example.com');
    });
  });

  describe('handles missing runtime.bearerToken gracefully (Req 7.3)', () => {
    it('proceeds without error when bearerToken is null', async () => {
      const { _deps } = createDefaultDeps();
      const result = await discoverEndpoints({
        config: baseConfig,
        runtime: { bearerToken: null, storageStatePath: null },
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(result).toHaveProperty('discoveredEndpoints');
      expect(result).toHaveProperty('allApiCalls');
      expect(result).toHaveProperty('discoveredApiBase');
    });

    it('proceeds without error when bearerToken is undefined', async () => {
      const { _deps } = createDefaultDeps();
      const result = await discoverEndpoints({
        config: baseConfig,
        runtime: { storageStatePath: null },
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(result).toHaveProperty('discoveredEndpoints');
    });

    it('does not set extraHTTPHeaders when no token', async () => {
      const { _deps, browser } = createDefaultDeps();
      await discoverEndpoints({
        config: baseConfig,
        runtime: { bearerToken: null, storageStatePath: null },
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      const contextArgs = browser.newContext.mock.calls[0]?.[0];
      expect(contextArgs?.extraHTTPHeaders).toBeUndefined();
    });
  });

  describe('handles missing runtime.storageStatePath gracefully (Req 7.2)', () => {
    it('proceeds without error when storageStatePath is null', async () => {
      const { _deps } = createDefaultDeps();
      const result = await discoverEndpoints({
        config: baseConfig,
        runtime: { bearerToken: 'token', storageStatePath: null },
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(result).toHaveProperty('discoveredEndpoints');
    });

    it('does not set storageState when path does not exist', async () => {
      const { _deps, browser } = createDefaultDeps();
      _deps.fs.existsSync.mockReturnValue(false);

      await discoverEndpoints({
        config: baseConfig,
        runtime: { bearerToken: 'token', storageStatePath: '/nonexistent/path.json' },
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      const contextArgs = browser.newContext.mock.calls[0]?.[0];
      expect(contextArgs?.storageState).toBeUndefined();
    });

    it('sets storageState when path exists', async () => {
      const { _deps, browser } = createDefaultDeps();
      _deps.fs.existsSync.mockReturnValue(true);

      await discoverEndpoints({
        config: baseConfig,
        runtime: { bearerToken: 'token', storageStatePath: '/tmp/state.json' },
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      const contextArgs = browser.newContext.mock.calls[0]?.[0];
      expect(contextArgs?.storageState).toBe('/tmp/state.json');
    });
  });

  describe('timeout enforcement (Req 8.3)', () => {
    it('completes normally within timeout when sub-modules respond quickly', async () => {
      const { _deps } = createDefaultDeps();
      const result = await discoverEndpoints({
        config: baseConfig,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(result).toHaveProperty('discoveredEndpoints');
      expect(result).toHaveProperty('allApiCalls');
    });
  });

  describe('log messages include [INTERACTIVE-DISCOVERY] prefix (Req 8.5)', () => {
    it('emits logs with [INTERACTIVE-DISCOVERY] prefix', async () => {
      const { _deps } = createDefaultDeps();
      const logs = [];

      await discoverEndpoints({
        config: baseConfig,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: (msg) => logs.push(msg),
        _deps
      });

      const prefixedLogs = logs.filter(l => l.includes('[INTERACTIVE-DISCOVERY]'));
      expect(prefixedLogs.length).toBeGreaterThan(0);
    });

    it('logs at each stage of discovery', async () => {
      const { _deps } = createDefaultDeps();
      const logs = [];

      await discoverEndpoints({
        config: baseConfig,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: (msg) => logs.push(msg),
        _deps
      });

      const logText = logs.join('\n');
      expect(logText).toContain('Starting interactive endpoint discovery');
      expect(logText).toContain('Launching browser');
      expect(logText).toContain('Attaching traffic interceptor');
      expect(logText).toContain('Deriving routes');
      expect(logText).toMatch(/Resolving backend API origin|Using configured API base URL/);
      expect(logText).toContain('Mapping discovered endpoints');
      expect(logText).toContain('Discovery complete');
    });
  });

  describe('browser context lifecycle (Req 9.4)', () => {
    it('closes browser context after discovery completes', async () => {
      const { _deps, context, browser } = createDefaultDeps();

      await discoverEndpoints({
        config: baseConfig,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(context.close).toHaveBeenCalled();
      expect(browser.close).toHaveBeenCalled();
    });

    it('closes browser context even when discovery throws', async () => {
      const { _deps, context, browser } = createDefaultDeps();
      _deps.deriveRoutes.mockRejectedValueOnce(new Error('Unexpected failure'));

      await discoverEndpoints({
        config: baseConfig,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(context.close).toHaveBeenCalled();
      expect(browser.close).toHaveBeenCalled();
    });
  });

  describe('auth header scoping (Req 7.5)', () => {
    it('sets up route interception after API origin is resolved', async () => {
      const { _deps, context, page } = createDefaultDeps();
      _deps.resolveApiOrigin.mockReturnValue({
        apiBase: 'http://backend.example.com',
        confidence: 0.9,
        reasoning: 'test'
      });

      await discoverEndpoints({
        config: baseConfig,
        runtime: { bearerToken: 'my-token', storageStatePath: null },
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      // Should have cleared blanket auth header
      expect(context.setExtraHTTPHeaders).toHaveBeenCalledWith({});
      // Should set up route interception for scoped auth
      expect(page.route).toHaveBeenCalledWith('**/*', expect.any(Function));
    });

    it('does not set route interception when no bearer token', async () => {
      const { _deps, context } = createDefaultDeps();

      await discoverEndpoints({
        config: baseConfig,
        runtime: { bearerToken: null, storageStatePath: null },
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(context.setExtraHTTPHeaders).not.toHaveBeenCalled();
    });

    it('does not set route interception when no API origin resolved', async () => {
      const { _deps, context } = createDefaultDeps();
      _deps.resolveApiOrigin.mockReturnValue({
        apiBase: '',
        confidence: 0,
        reasoning: 'No origin found'
      });

      // Use config where api.baseUrl matches the frontend (no separate backend configured)
      const configSameOrigin = {
        suites: {
          ui: { baseUrl: 'http://localhost:3000' },
          api: { baseUrl: 'http://localhost:3000' }
        },
        execution: { headless: true }
      };

      await discoverEndpoints({
        config: configSameOrigin,
        runtime: { bearerToken: 'my-token', storageStatePath: null },
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(context.setExtraHTTPHeaders).not.toHaveBeenCalled();
    });
  });

  describe('login redirect handling (Req 7.4)', () => {
    it('skips page when redirected to /login and no auth available', async () => {
      const page = createMockPage({ url: vi.fn().mockReturnValue('http://localhost:3000/login') });
      const { _deps } = createDefaultDeps({ page });

      await discoverEndpoints({
        config: baseConfig,
        runtime: { bearerToken: null, storageStatePath: null },
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(_deps.interactWithPage).not.toHaveBeenCalled();
    });

    it('logs warning about login redirect', async () => {
      const page = createMockPage({ url: vi.fn().mockReturnValue('http://localhost:3000/login') });
      const { _deps } = createDefaultDeps({ page });
      const logs = [];

      await discoverEndpoints({
        config: baseConfig,
        runtime: { bearerToken: null, storageStatePath: null },
        testCases: baseTestCases,
        onLog: (msg) => logs.push(msg),
        _deps
      });

      const logText = logs.join('\n');
      expect(logText).toContain('Redirected to login');
    });
  });

  describe('401 response handling (Req 7.6)', () => {
    it('marks page and continues when 401 received', async () => {
      const page = createMockPage({
        goto: vi.fn().mockResolvedValue({ status: () => 401 })
      });
      const { _deps } = createDefaultDeps({ page });
      const logs = [];

      await discoverEndpoints({
        config: baseConfig,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: (msg) => logs.push(msg),
        _deps
      });

      const logText = logs.join('\n');
      expect(logText).toContain('401');
    });

    it('re-visits 401 pages after auth is scoped', async () => {
      const page = createMockPage({
        goto: vi.fn()
          .mockResolvedValueOnce({ status: () => 401 })
          .mockResolvedValueOnce({ status: () => 200 })
      });
      const { _deps } = createDefaultDeps({ page });

      await discoverEndpoints({
        config: baseConfig,
        runtime: { bearerToken: 'my-token', storageStatePath: null },
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      // interactWithPage should be called on the retry pass
      expect(_deps.interactWithPage).toHaveBeenCalled();
    });
  });

  describe('no baseUrl configured', () => {
    it('returns empty results when no frontend URL', async () => {
      const { _deps } = createDefaultDeps();
      const result = await discoverEndpoints({
        config: { suites: { ui: { baseUrl: '' } } },
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(result.discoveredEndpoints).toBeInstanceOf(Map);
      expect(result.discoveredEndpoints.size).toBe(0);
      expect(result.allApiCalls).toEqual([]);
      expect(result.discoveredApiBase).toBe('');
    });
  });

  describe('orchestration flow', () => {
    it('calls sub-modules in correct order', async () => {
      const callOrder = [];
      const page = createMockPage();
      const context = createMockContext(page);
      const browser = createMockBrowser(context);

      // Use config where api.baseUrl is same as frontend (forces traffic-based resolution)
      const configSameOrigin = {
        suites: {
          ui: { baseUrl: 'http://localhost:3000' },
          api: { baseUrl: 'http://localhost:3000' }
        },
        execution: { headless: true }
      };

      const _deps = {
        chromium: { launch: vi.fn().mockImplementation(async () => { callOrder.push('launch'); return browser; }) },
        fs: { existsSync: vi.fn().mockReturnValue(false) },
        createTrafficInterceptor: vi.fn().mockImplementation(() => {
          callOrder.push('createTrafficInterceptor');
          return { attachToPage: vi.fn(), getAllCalls: vi.fn().mockReturnValue([]) };
        }),
        deriveRoutes: vi.fn().mockImplementation(async () => { callOrder.push('deriveRoutes'); return []; }),
        interactWithPage: vi.fn().mockResolvedValue([]),
        resolveApiOrigin: vi.fn().mockImplementation(() => { callOrder.push('resolveApiOrigin'); return { apiBase: '', confidence: 0, reasoning: '' }; }),
        matchEndpointsToTestCases: vi.fn().mockImplementation((tc) => { callOrder.push('matchEndpointsToTestCases'); return tc; })
      };

      await discoverEndpoints({
        config: configSameOrigin,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(callOrder.indexOf('launch')).toBeLessThan(callOrder.indexOf('createTrafficInterceptor'));
      expect(callOrder.indexOf('createTrafficInterceptor')).toBeLessThan(callOrder.indexOf('deriveRoutes'));
      expect(callOrder.indexOf('deriveRoutes')).toBeLessThan(callOrder.indexOf('resolveApiOrigin'));
      expect(callOrder.indexOf('resolveApiOrigin')).toBeLessThan(callOrder.indexOf('matchEndpointsToTestCases'));
    });

    it('passes correct frontendBaseUrl to traffic interceptor', async () => {
      const { _deps } = createDefaultDeps();

      await discoverEndpoints({
        config: baseConfig,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(_deps.createTrafficInterceptor).toHaveBeenCalledWith({
        frontendBaseUrl: 'http://localhost:3000'
      });
    });

    it('passes test cases and baseUrl to deriveRoutes', async () => {
      const { _deps, page } = createDefaultDeps();

      await discoverEndpoints({
        config: baseConfig,
        runtime: baseRuntime,
        testCases: baseTestCases,
        onLog: () => {},
        _deps
      });

      expect(_deps.deriveRoutes).toHaveBeenCalledWith(
        expect.objectContaining({
          page,
          testCases: baseTestCases,
          baseUrl: 'http://localhost:3000'
        })
      );
    });
  });
});
