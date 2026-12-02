/**
 * Unit tests for postExecutionGraph.js
 *
 * Validates: Requirements 7.1, 7.3, 9.1, 9.4, 9.5
 * - 4xx responses route through algorithmic fix first, then AI fix if null
 * - 2xx responses route through chain extraction, then AI extraction if incomplete
 * - 5xx responses go directly to END without processing
 */

'use strict';

const {
  createPostExecutionGraph,
  checkErrorRoute,
  algorithmicFixRoute,
  extractChainRoute
} = require('./postExecutionGraph');

// ─── Mock Helpers ─────────────────────────────────────────────────────────────

function createMockDeps(overrides = {}) {
  return {
    aiLayer: {
      analyzeErrorForCorrection: vi.fn().mockResolvedValue({ data: null }),
      extractChainValues: vi.fn().mockResolvedValue({ data: null }),
      ...overrides.aiLayer
    },
    algorithmicFix: vi.fn().mockResolvedValue(null),
    algorithmicExtract: vi.fn().mockResolvedValue({ complete: true, values: {} }),
    ...overrides
  };
}

function createBaseState(overrides = {}) {
  return {
    result: { status: 200, body: { data: { id: '123' } }, headers: {} },
    endpoint: '/api/users',
    method: 'POST',
    requestBody: { name: 'test-user' },
    responseChain: { accessToken: null, refreshToken: null, resourceIds: {} },
    ...overrides
  };
}

// ─── Routing Function Tests ──────────────────────────────────────────────────

describe('postExecutionGraph — routing functions', () => {
  describe('checkErrorRoute', () => {
    it('returns "has_error" for 400 status', () => {
      expect(checkErrorRoute({ result: { status: 400 } })).toBe('has_error');
    });

    it('returns "has_error" for 422 status', () => {
      expect(checkErrorRoute({ result: { status: 422 } })).toBe('has_error');
    });

    it('returns "has_error" for 499 status', () => {
      expect(checkErrorRoute({ result: { status: 499 } })).toBe('has_error');
    });

    it('returns "success" for 200 status', () => {
      expect(checkErrorRoute({ result: { status: 200 } })).toBe('success');
    });

    it('returns "success" for 201 status', () => {
      expect(checkErrorRoute({ result: { status: 201 } })).toBe('success');
    });

    it('returns "success" for 299 status', () => {
      expect(checkErrorRoute({ result: { status: 299 } })).toBe('success');
    });

    it('returns "end" for 500 status', () => {
      expect(checkErrorRoute({ result: { status: 500 } })).toBe('end');
    });

    it('returns "end" for 503 status', () => {
      expect(checkErrorRoute({ result: { status: 503 } })).toBe('end');
    });

    it('returns "end" for 100 status', () => {
      expect(checkErrorRoute({ result: { status: 100 } })).toBe('end');
    });

    it('returns "end" for 301 redirect status', () => {
      expect(checkErrorRoute({ result: { status: 301 } })).toBe('end');
    });
  });

  describe('algorithmicFixRoute', () => {
    it('returns "fixed" when correctedBody is set', () => {
      expect(algorithmicFixRoute({ correctedBody: { name: 'fixed' } })).toBe('fixed');
    });

    it('returns "needs_ai" when correctedBody is null', () => {
      expect(algorithmicFixRoute({ correctedBody: null })).toBe('needs_ai');
    });

    it('returns "needs_ai" when correctedBody is undefined', () => {
      expect(algorithmicFixRoute({})).toBe('needs_ai');
    });
  });

  describe('extractChainRoute', () => {
    it('returns "complete" when algorithmicFixResult.complete is true', () => {
      expect(extractChainRoute({ algorithmicFixResult: { complete: true, values: {} } })).toBe('complete');
    });

    it('returns "needs_ai" when algorithmicFixResult.complete is false', () => {
      expect(extractChainRoute({ algorithmicFixResult: { complete: false, values: {} } })).toBe('needs_ai');
    });

    it('returns "needs_ai" when algorithmicFixResult is null', () => {
      expect(extractChainRoute({ algorithmicFixResult: null })).toBe('needs_ai');
    });
  });
});

// ─── Graph Creation Tests ────────────────────────────────────────────────────

describe('postExecutionGraph — createPostExecutionGraph', () => {
  it('creates a compiled graph successfully', () => {
    const deps = createMockDeps();
    const graph = createPostExecutionGraph(deps);
    expect(graph).toBeDefined();
    expect(typeof graph.invoke).toBe('function');
  });

  it('graph has invoke method', () => {
    const deps = createMockDeps();
    const graph = createPostExecutionGraph(deps);
    expect(graph.invoke).toBeInstanceOf(Function);
  });
});

// ─── 4xx Error Path Tests ────────────────────────────────────────────────────

describe('postExecutionGraph — 4xx error path', () => {
  it('routes 4xx through algorithmicFix first', async () => {
    const algorithmicFix = vi.fn().mockResolvedValue({ email: 'fixed@test.com' });
    const deps = createMockDeps({ algorithmicFix });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 400, body: { error: 'email is required' }, headers: {} }
    });

    const result = await graph.invoke(state);

    expect(algorithmicFix).toHaveBeenCalledWith(
      state.result,
      state.requestBody,
      state.endpoint,
      state.method
    );
    expect(result.correctedBody).toEqual({ email: 'fixed@test.com' });
    expect(result.shouldRetry).toBe(true);
  });

  it('does NOT call AI fix when algorithmicFix succeeds', async () => {
    const aiLayer = {
      analyzeErrorForCorrection: vi.fn().mockResolvedValue({ data: { x: 1 } }),
      extractChainValues: vi.fn().mockResolvedValue({ data: null })
    };
    const algorithmicFix = vi.fn().mockResolvedValue({ name: 'corrected' });
    const deps = createMockDeps({ aiLayer, algorithmicFix });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 422, body: { error: 'validation failed' }, headers: {} }
    });

    await graph.invoke(state);

    expect(algorithmicFix).toHaveBeenCalled();
    expect(aiLayer.analyzeErrorForCorrection).not.toHaveBeenCalled();
  });

  it('calls AI fix when algorithmicFix returns null', async () => {
    const aiLayer = {
      analyzeErrorForCorrection: vi.fn().mockResolvedValue({ data: { email: 'ai-fix@test.com' } }),
      extractChainValues: vi.fn().mockResolvedValue({ data: null })
    };
    const algorithmicFix = vi.fn().mockResolvedValue(null);
    const deps = createMockDeps({ aiLayer, algorithmicFix });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 400, body: { message: 'email required' }, headers: {} }
    });

    const result = await graph.invoke(state);

    expect(algorithmicFix).toHaveBeenCalled();
    expect(aiLayer.analyzeErrorForCorrection).toHaveBeenCalledWith({
      status: 400,
      errorBody: { message: 'email required' },
      requestBody: state.requestBody,
      endpoint: state.endpoint,
      method: state.method
    });
    expect(result.correctedBody).toEqual({ email: 'ai-fix@test.com' });
    expect(result.shouldRetry).toBe(true);
  });

  it('sets shouldRetry=false when both algorithmicFix and AI fix fail', async () => {
    const aiLayer = {
      analyzeErrorForCorrection: vi.fn().mockResolvedValue({ data: null }),
      extractChainValues: vi.fn().mockResolvedValue({ data: null })
    };
    const algorithmicFix = vi.fn().mockResolvedValue(null);
    const deps = createMockDeps({ aiLayer, algorithmicFix });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 400, body: { error: 'unknown error' }, headers: {} }
    });

    const result = await graph.invoke(state);

    expect(result.shouldRetry).toBe(false);
    expect(result.correctedBody).toBeNull();
  });

  it('handles AI fix throwing an error gracefully', async () => {
    const aiLayer = {
      analyzeErrorForCorrection: vi.fn().mockRejectedValue(new Error('LLM timeout')),
      extractChainValues: vi.fn().mockResolvedValue({ data: null })
    };
    const algorithmicFix = vi.fn().mockResolvedValue(null);
    const deps = createMockDeps({ aiLayer, algorithmicFix });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 400, body: { error: 'bad request' }, headers: {} }
    });

    const result = await graph.invoke(state);

    expect(result.shouldRetry).toBe(false);
    expect(result.correctedBody).toBeNull();
    expect(result.aiCallsMade).toContainEqual(
      expect.objectContaining({ feature: 'errorRecovery', success: false })
    );
  });

  it('records AI call metadata for successful AI fix', async () => {
    const aiLayer = {
      analyzeErrorForCorrection: vi.fn().mockResolvedValue({ data: { fixed: true } }),
      extractChainValues: vi.fn().mockResolvedValue({ data: null })
    };
    const algorithmicFix = vi.fn().mockResolvedValue(null);
    const deps = createMockDeps({ aiLayer, algorithmicFix });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 400, body: { error: 'bad' }, headers: {} }
    });

    const result = await graph.invoke(state);

    expect(result.aiCallsMade).toContainEqual(
      expect.objectContaining({ feature: 'errorRecovery', success: true })
    );
  });
});

// ─── 2xx Success Path Tests ──────────────────────────────────────────────────

describe('postExecutionGraph — 2xx success path (chain extraction)', () => {
  it('routes 2xx through algorithmicExtract', async () => {
    const algorithmicExtract = vi.fn().mockResolvedValue({ complete: true, values: { accessToken: 'abc' } });
    const deps = createMockDeps({ algorithmicExtract });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 200, body: { data: { accessToken: 'abc' } }, headers: {} }
    });

    const result = await graph.invoke(state);

    expect(algorithmicExtract).toHaveBeenCalledWith(
      state.result.body,
      state.responseChain
    );
    expect(result.extractedValues).toEqual({ accessToken: 'abc' });
  });

  it('skips AI extraction when algorithmic extraction is complete', async () => {
    const aiLayer = {
      analyzeErrorForCorrection: vi.fn().mockResolvedValue({ data: null }),
      extractChainValues: vi.fn().mockResolvedValue({ data: { extra: 'value' } })
    };
    const algorithmicExtract = vi.fn().mockResolvedValue({ complete: true, values: { token: 'xyz' } });
    const deps = createMockDeps({ aiLayer, algorithmicExtract });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 201, body: { token: 'xyz' }, headers: {} }
    });

    await graph.invoke(state);

    expect(algorithmicExtract).toHaveBeenCalled();
    expect(aiLayer.extractChainValues).not.toHaveBeenCalled();
  });

  it('calls AI extraction when algorithmic extraction is incomplete', async () => {
    const aiLayer = {
      analyzeErrorForCorrection: vi.fn().mockResolvedValue({ data: null }),
      extractChainValues: vi.fn().mockResolvedValue({ data: { userId: '456', role: 'admin' } })
    };
    const algorithmicExtract = vi.fn().mockResolvedValue({ complete: false, values: { accessToken: 'abc' } });
    const deps = createMockDeps({ aiLayer, algorithmicExtract });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 200, body: { data: { accessToken: 'abc', userId: '456', role: 'admin' } }, headers: {} }
    });

    const result = await graph.invoke(state);

    expect(aiLayer.extractChainValues).toHaveBeenCalledWith({
      responseBody: state.result.body,
      endpoint: state.endpoint,
      currentChain: state.responseChain
    });
    expect(result.extractedValues).toEqual({ userId: '456', role: 'admin' });
  });

  it('handles AI extraction failure gracefully', async () => {
    const aiLayer = {
      analyzeErrorForCorrection: vi.fn().mockResolvedValue({ data: null }),
      extractChainValues: vi.fn().mockRejectedValue(new Error('provider unavailable'))
    };
    const algorithmicExtract = vi.fn().mockResolvedValue({ complete: false, values: { partial: 'val' } });
    const deps = createMockDeps({ aiLayer, algorithmicExtract });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 200, body: { something: 'here' }, headers: {} }
    });

    const result = await graph.invoke(state);

    expect(result.extractedValues).toBeNull();
    expect(result.aiCallsMade).toContainEqual(
      expect.objectContaining({ feature: 'chainExtraction', success: false })
    );
  });

  it('records AI call metadata for successful AI extraction', async () => {
    const aiLayer = {
      analyzeErrorForCorrection: vi.fn().mockResolvedValue({ data: null }),
      extractChainValues: vi.fn().mockResolvedValue({ data: { sessionId: 'sess-1' } })
    };
    const algorithmicExtract = vi.fn().mockResolvedValue({ complete: false, values: {} });
    const deps = createMockDeps({ aiLayer, algorithmicExtract });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 200, body: { sessionId: 'sess-1' }, headers: {} }
    });

    const result = await graph.invoke(state);

    expect(result.aiCallsMade).toContainEqual(
      expect.objectContaining({ feature: 'chainExtraction', success: true })
    );
  });
});

// ─── 5xx and Other Status Tests ──────────────────────────────────────────────

describe('postExecutionGraph — 5xx and other status codes', () => {
  it('5xx responses go directly to END without processing', async () => {
    const aiLayer = {
      analyzeErrorForCorrection: vi.fn().mockResolvedValue({ data: null }),
      extractChainValues: vi.fn().mockResolvedValue({ data: null })
    };
    const algorithmicFix = vi.fn().mockResolvedValue(null);
    const algorithmicExtract = vi.fn().mockResolvedValue({ complete: true, values: {} });
    const deps = createMockDeps({ aiLayer, algorithmicFix, algorithmicExtract });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 500, body: { error: 'Internal Server Error' }, headers: {} }
    });

    const result = await graph.invoke(state);

    expect(algorithmicFix).not.toHaveBeenCalled();
    expect(algorithmicExtract).not.toHaveBeenCalled();
    expect(aiLayer.analyzeErrorForCorrection).not.toHaveBeenCalled();
    expect(aiLayer.extractChainValues).not.toHaveBeenCalled();
    expect(result.shouldRetry).toBe(false);
    expect(result.correctedBody).toBeNull();
  });

  it('503 responses go directly to END', async () => {
    const algorithmicFix = vi.fn().mockResolvedValue(null);
    const algorithmicExtract = vi.fn().mockResolvedValue({ complete: true, values: {} });
    const deps = createMockDeps({ algorithmicFix, algorithmicExtract });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 503, body: { error: 'Service Unavailable' }, headers: {} }
    });

    await graph.invoke(state);

    expect(algorithmicFix).not.toHaveBeenCalled();
    expect(algorithmicExtract).not.toHaveBeenCalled();
  });

  it('301 redirect responses go directly to END', async () => {
    const algorithmicFix = vi.fn().mockResolvedValue(null);
    const algorithmicExtract = vi.fn().mockResolvedValue({ complete: true, values: {} });
    const deps = createMockDeps({ algorithmicFix, algorithmicExtract });
    const graph = createPostExecutionGraph(deps);

    const state = createBaseState({
      result: { status: 301, body: null, headers: { location: '/new-path' } }
    });

    await graph.invoke(state);

    expect(algorithmicFix).not.toHaveBeenCalled();
    expect(algorithmicExtract).not.toHaveBeenCalled();
  });
});
