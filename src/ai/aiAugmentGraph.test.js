/**
 * Unit tests for aiAugmentGraph.js
 *
 * Validates: Requirements 1.2, 1.3, 1.4, 1.6, 2.1, 2.2, 3.1, 4.1, 5.1
 * - Graph can be created without errors
 * - High-confidence inputs skip all AI nodes
 * - Low-confidence inputs invoke AI nodes
 * - Graceful degradation when AI fails
 */

'use strict';

const { createAiAugmentGraph } = require('./aiAugmentGraph');

// ─── Mock Factories ───────────────────────────────────────────────────────────

/**
 * Creates a mock confidenceGate that returns configurable scores.
 * @param {object} overrides - Per-type score overrides { method, body, assertions, pathParams }
 */
function createMockConfidenceGate(overrides = {}) {
  const defaults = {
    method: { score: 0.9, reason: 'High confidence', shouldInvokeAi: false },
    body: { score: 0.9, reason: 'High confidence', shouldInvokeAi: false },
    assertions: { score: 0.9, reason: 'High confidence', shouldInvokeAi: false },
    pathParams: { score: 0.9, reason: 'High confidence', shouldInvokeAi: false }
  };

  const merged = { ...defaults, ...overrides };

  return {
    computeConfidence: vi.fn((algorithmicOutput, _context, _threshold) => {
      const type = algorithmicOutput && algorithmicOutput.type;
      if (type && merged[type]) {
        return merged[type];
      }
      // Default: high confidence (skip AI)
      return { score: 0.9, reason: 'Default high', shouldInvokeAi: false };
    })
  };
}

/**
 * Creates a mock AI layer with configurable return values.
 */
function createMockAiLayer(overrides = {}) {
  return {
    classifyTest: vi.fn().mockResolvedValue('classifyTest' in overrides ? overrides.classifyTest : 'positive'),
    inferMethod: vi.fn().mockResolvedValue('inferMethod' in overrides ? overrides.inferMethod : 'POST'),
    generateBody: vi.fn().mockResolvedValue('generateBody' in overrides ? overrides.generateBody : { email: 'test@example.com' }),
    inferAssertions: vi.fn().mockResolvedValue('inferAssertions' in overrides ? overrides.inferAssertions : [{ type: 'fieldCheck', field: 'data.id' }]),
    resolvePathParam: vi.fn().mockResolvedValue('resolvePathParam' in overrides ? overrides.resolvePathParam : 'abc-123')
  };
}

/**
 * Builds a standard test state input for the graph.
 */
function buildTestState(overrides = {}) {
  return {
    testCase: {
      title: 'Create a new user',
      steps: 'Submit user creation form',
      expectedResult: 'User is created successfully',
      module: 'Users',
      testData: 'email=test@example.com',
      fixtureIds: { users: 'fixture-user-1' }
    },
    endpoint: { path: '/api/users' },
    responseChain: { accessToken: 'token-123', resourceIds: { 'users.created.id': 'user-99' } },
    config: { ai: { confidenceThreshold: 0.6 } },
    algorithmicMethod: { type: 'method', value: 'GET', matchType: 'default' },
    algorithmicBody: { type: 'body', value: { name: 'test-user' }, isGeneric: true },
    algorithmicAssertions: { type: 'assertions', value: [{ type: 'statusRange', range: '200-299' }], hasOnlyStatusRange: true },
    algorithmicPathParams: { type: 'pathParams', value: '1', isFallback: true, paramName: 'userId' },
    ...overrides
  };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('aiAugmentGraph — createAiAugmentGraph', () => {
  describe('graph creation', () => {
    it('creates a compiled graph without errors', () => {
      const graph = createAiAugmentGraph({
        confidenceGate: createMockConfidenceGate(),
        aiLayer: createMockAiLayer(),
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      expect(graph).toBeDefined();
      expect(typeof graph.invoke).toBe('function');
    });

    it('works with missing config (defaults to threshold 0.6)', () => {
      const graph = createAiAugmentGraph({
        confidenceGate: createMockConfidenceGate(),
        aiLayer: createMockAiLayer(),
        config: null
      });

      expect(graph).toBeDefined();
      expect(typeof graph.invoke).toBe('function');
    });

    it('works with empty config object', () => {
      const graph = createAiAugmentGraph({
        confidenceGate: createMockConfidenceGate(),
        aiLayer: createMockAiLayer(),
        config: {}
      });

      expect(graph).toBeDefined();
    });
  });

  describe('high-confidence path (all gates skip AI)', () => {
    it('skips all AI nodes when all algorithmic outputs have high confidence', async () => {
      const aiLayer = createMockAiLayer();
      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.9, reason: 'Single clear match', shouldInvokeAi: false },
        body: { score: 0.95, reason: 'Endpoint-specific body', shouldInvokeAi: false },
        assertions: { score: 0.85, reason: 'Has specific field checks', shouldInvokeAi: false },
        pathParams: { score: 0.9, reason: 'Resolved from fixtures', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const state = buildTestState();
      const result = await graph.invoke(state);

      // AI method/body/assertions/params nodes should NOT have been called
      expect(aiLayer.inferMethod).not.toHaveBeenCalled();
      expect(aiLayer.generateBody).not.toHaveBeenCalled();
      expect(aiLayer.inferAssertions).not.toHaveBeenCalled();
      expect(aiLayer.resolvePathParam).not.toHaveBeenCalled();

      // Classification always runs
      expect(aiLayer.classifyTest).toHaveBeenCalled();

      // Final outputs should be the algorithmic outputs (passed through by gate)
      expect(result.finalMethod).toEqual(state.algorithmicMethod);
      expect(result.finalBody).toEqual(state.algorithmicBody);
      expect(result.finalAssertions).toEqual(state.algorithmicAssertions);
      expect(result.finalPathParams).toEqual(state.algorithmicPathParams);
    });

    it('records confidence scores for all gates', async () => {
      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        body: { score: 0.95, reason: 'High', shouldInvokeAi: false },
        assertions: { score: 0.85, reason: 'High', shouldInvokeAi: false },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer: createMockAiLayer(),
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const result = await graph.invoke(buildTestState());

      expect(result.confidenceScores).toBeDefined();
      expect(result.confidenceScores.method).toBe(0.9);
      expect(result.confidenceScores.body).toBe(0.95);
      expect(result.confidenceScores.assertions).toBe(0.85);
      expect(result.confidenceScores.pathParams).toBe(0.9);
    });
  });

  describe('low-confidence path (gates invoke AI)', () => {
    it('invokes inferMethod when method confidence is low', async () => {
      const aiLayer = createMockAiLayer({ inferMethod: 'POST' });
      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.2, reason: 'Default GET', shouldInvokeAi: true },
        body: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        assertions: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const result = await graph.invoke(buildTestState());

      expect(aiLayer.inferMethod).toHaveBeenCalled();
      expect(result.finalMethod).toBe('POST');
    });

    it('invokes generateBody when body confidence is low', async () => {
      const aiBody = { email: 'user@example.com', name: 'John Doe' };
      const aiLayer = createMockAiLayer({ generateBody: aiBody });
      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        body: { score: 0.3, reason: 'Generic body', shouldInvokeAi: true },
        assertions: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const result = await graph.invoke(buildTestState());

      expect(aiLayer.generateBody).toHaveBeenCalled();
      expect(result.finalBody).toEqual(aiBody);
    });

    it('invokes inferAssertions when assertion confidence is low', async () => {
      const aiAssertions = [{ type: 'fieldCheck', field: 'data.email', expected: 'test@example.com' }];
      const aiLayer = createMockAiLayer({ inferAssertions: aiAssertions });
      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        body: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        assertions: { score: 0.3, reason: 'Only statusRange', shouldInvokeAi: true },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const result = await graph.invoke(buildTestState());

      expect(aiLayer.inferAssertions).toHaveBeenCalled();
      expect(result.finalAssertions).toEqual(aiAssertions);
    });

    it('invokes resolvePathParam when path param confidence is low', async () => {
      const aiLayer = createMockAiLayer({ resolvePathParam: 'real-user-id-42' });
      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        body: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        assertions: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        pathParams: { score: 0.1, reason: 'Fallback "1"', shouldInvokeAi: true }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const result = await graph.invoke(buildTestState());

      expect(aiLayer.resolvePathParam).toHaveBeenCalled();
      expect(result.finalPathParams).toBe('real-user-id-42');
    });

    it('invokes all AI nodes when all confidences are low', async () => {
      const aiLayer = createMockAiLayer({
        inferMethod: 'POST',
        generateBody: { email: 'ai@example.com' },
        inferAssertions: [{ type: 'fieldCheck', field: 'data.id' }],
        resolvePathParam: 'ai-param-123'
      });
      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.2, reason: 'Low', shouldInvokeAi: true },
        body: { score: 0.1, reason: 'Low', shouldInvokeAi: true },
        assertions: { score: 0.3, reason: 'Low', shouldInvokeAi: true },
        pathParams: { score: 0.1, reason: 'Low', shouldInvokeAi: true }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const result = await graph.invoke(buildTestState());

      expect(aiLayer.classifyTest).toHaveBeenCalled();
      expect(aiLayer.inferMethod).toHaveBeenCalled();
      expect(aiLayer.generateBody).toHaveBeenCalled();
      expect(aiLayer.inferAssertions).toHaveBeenCalled();
      expect(aiLayer.resolvePathParam).toHaveBeenCalled();

      expect(result.finalMethod).toBe('POST');
      expect(result.finalBody).toEqual({ email: 'ai@example.com' });
      expect(result.finalAssertions).toEqual([{ type: 'fieldCheck', field: 'data.id' }]);
      expect(result.finalPathParams).toBe('ai-param-123');
    });
  });

  describe('graceful degradation (AI failures)', () => {
    it('uses algorithmic method when inferMethod throws', async () => {
      const aiLayer = createMockAiLayer();
      aiLayer.inferMethod.mockRejectedValue(new Error('LLM timeout'));

      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.2, reason: 'Low', shouldInvokeAi: true },
        body: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        assertions: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const state = buildTestState();
      const result = await graph.invoke(state);

      // Falls back to algorithmic output
      expect(result.finalMethod).toEqual(state.algorithmicMethod);
    });

    it('uses algorithmic body when generateBody throws', async () => {
      const aiLayer = createMockAiLayer();
      aiLayer.generateBody.mockRejectedValue(new Error('Network error'));

      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        body: { score: 0.1, reason: 'Low', shouldInvokeAi: true },
        assertions: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const state = buildTestState();
      const result = await graph.invoke(state);

      expect(result.finalBody).toEqual(state.algorithmicBody);
    });

    it('uses algorithmic assertions when inferAssertions throws', async () => {
      const aiLayer = createMockAiLayer();
      aiLayer.inferAssertions.mockRejectedValue(new Error('Provider error'));

      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        body: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        assertions: { score: 0.3, reason: 'Low', shouldInvokeAi: true },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const state = buildTestState();
      const result = await graph.invoke(state);

      expect(result.finalAssertions).toEqual(state.algorithmicAssertions);
    });

    it('uses algorithmic path params when resolvePathParam throws', async () => {
      const aiLayer = createMockAiLayer();
      aiLayer.resolvePathParam.mockRejectedValue(new Error('Timeout'));

      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        body: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        assertions: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        pathParams: { score: 0.1, reason: 'Low', shouldInvokeAi: true }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const state = buildTestState();
      const result = await graph.invoke(state);

      expect(result.finalPathParams).toEqual(state.algorithmicPathParams);
    });

    it('uses algorithmic method when inferMethod returns null', async () => {
      const aiLayer = createMockAiLayer({ inferMethod: null });

      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.2, reason: 'Low', shouldInvokeAi: true },
        body: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        assertions: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const state = buildTestState();
      const result = await graph.invoke(state);

      expect(result.finalMethod).toEqual(state.algorithmicMethod);
    });

    it('uses algorithmic body when generateBody returns null', async () => {
      const aiLayer = createMockAiLayer({ generateBody: null });

      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        body: { score: 0.1, reason: 'Low', shouldInvokeAi: true },
        assertions: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const state = buildTestState();
      const result = await graph.invoke(state);

      expect(result.finalBody).toEqual(state.algorithmicBody);
    });

    it('uses algorithmic assertions when inferAssertions returns empty array', async () => {
      const aiLayer = createMockAiLayer({ inferAssertions: [] });

      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        body: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        assertions: { score: 0.3, reason: 'Low', shouldInvokeAi: true },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const state = buildTestState();
      const result = await graph.invoke(state);

      expect(result.finalAssertions).toEqual(state.algorithmicAssertions);
    });

    it('handles classifyTest failure gracefully', async () => {
      const aiLayer = createMockAiLayer();
      aiLayer.classifyTest.mockRejectedValue(new Error('Classification failed'));

      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        body: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        assertions: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const result = await graph.invoke(buildTestState());

      // Graph should still complete successfully
      expect(result.classification).toBeNull();
    });
  });

  describe('AI call tracking (aiCallsMade)', () => {
    it('tracks classifyTest call in aiCallsMade', async () => {
      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        body: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        assertions: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer: createMockAiLayer(),
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const result = await graph.invoke(buildTestState());

      expect(result.aiCallsMade).toContain('classifyTest');
    });

    it('tracks all AI calls when all gates route to AI', async () => {
      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.2, reason: 'Low', shouldInvokeAi: true },
        body: { score: 0.1, reason: 'Low', shouldInvokeAi: true },
        assertions: { score: 0.3, reason: 'Low', shouldInvokeAi: true },
        pathParams: { score: 0.1, reason: 'Low', shouldInvokeAi: true }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer: createMockAiLayer(),
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const result = await graph.invoke(buildTestState());

      expect(result.aiCallsMade).toContain('classifyTest');
      expect(result.aiCallsMade).toContain('inferMethod');
      expect(result.aiCallsMade).toContain('generateBody');
      expect(result.aiCallsMade).toContain('inferAssertions');
      expect(result.aiCallsMade).toContain('resolvePathParam');
    });

    it('tracks failed AI calls with :failed suffix', async () => {
      const aiLayer = createMockAiLayer();
      aiLayer.inferMethod.mockRejectedValue(new Error('timeout'));

      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.2, reason: 'Low', shouldInvokeAi: true },
        body: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        assertions: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const result = await graph.invoke(buildTestState());

      expect(result.aiCallsMade).toContain('inferMethod:failed');
    });
  });

  describe('classification pass-through', () => {
    it('sets classification from aiLayer.classifyTest result', async () => {
      const aiLayer = createMockAiLayer({ classifyTest: 'negative' });
      const confidenceGate = createMockConfidenceGate({
        method: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        body: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        assertions: { score: 0.9, reason: 'High', shouldInvokeAi: false },
        pathParams: { score: 0.9, reason: 'High', shouldInvokeAi: false }
      });

      const graph = createAiAugmentGraph({
        confidenceGate,
        aiLayer,
        config: { ai: { confidenceThreshold: 0.6 } }
      });

      const result = await graph.invoke(buildTestState());

      expect(result.classification).toBe('negative');
    });
  });
});
