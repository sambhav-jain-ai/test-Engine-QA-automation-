/**
 * Integration Tests for Graceful Degradation Safeguards
 * ──────────────────────────────────────────────────────
 * Feature: ai-heuristic-integration
 * Task: 7.2
 *
 * Verifies that the AI layer degrades gracefully when:
 * - ai.enabled is false
 * - ai.provider is "none"
 * - No API key is configured
 * - Circuit breaker trips mid-run
 * - Timeout enforcement (slow provider returns null within configured timeout)
 *
 * Requirements: 11.1, 11.2, 11.3, 11.5
 */

'use strict';

const { createAiLayer, createAiCallWrapper } = require('./aiLayer');
const { createProvider } = require('./provider');
const { createPromptCache } = require('./promptCache');
const { createCircuitBreaker } = require('./circuitBreaker');

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function createSlowProvider(delayMs) {
  return {
    provider: 'slow-mock',
    model: 'slow-model',
    baseUrl: 'http://localhost:9999',
    async complete() {
      return new Promise(resolve => {
        setTimeout(() => resolve({ success: true, text: '{"result": "too late"}' }), delayMs);
      });
    }
  };
}

function createFailingMockProvider() {
  return {
    provider: 'failing-mock',
    model: 'fail-model',
    baseUrl: 'http://localhost:9999',
    async complete() {
      return { success: false, text: '', error: 'Simulated failure' };
    }
  };
}

function createSuccessProvider(responseText = '{"method": "POST"}') {
  return {
    provider: 'success-mock',
    model: 'success-model',
    baseUrl: 'http://localhost:9999',
    async complete() {
      return { success: true, text: responseText };
    }
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Test: ai.enabled = false → all methods return null
// ─────────────────────────────────────────────────────────────────────────────

describe('Graceful Degradation — ai.enabled = false', () => {
  it('creates an AI layer with enabled: false', () => {
    const layer = createAiLayer({ ai: { enabled: false } });
    expect(layer.enabled).toBe(false);
  });

  it('generateBody returns null', async () => {
    const layer = createAiLayer({ ai: { enabled: false } });
    const result = await layer.generateBody({ endpoint: '/api/users', title: 'Create user', method: 'POST' });
    expect(result).toBeNull();
  });

  it('inferAssertions returns null', async () => {
    const layer = createAiLayer({ ai: { enabled: false } });
    const result = await layer.inferAssertions('/api/users', 'GET', 'List users', 'Returns user list');
    expect(result).toBeNull();
  });

  it('classifyTest returns null', async () => {
    const layer = createAiLayer({ ai: { enabled: false } });
    const result = await layer.classifyTest({ title: 'Test login', steps: 'Step 1', expectedResult: 'Success' });
    expect(result).toBeNull();
  });

  it('inferMethod returns null', async () => {
    const layer = createAiLayer({ ai: { enabled: false } });
    const result = await layer.inferMethod({ endpoint: '/api/users', title: 'Create user' });
    expect(result).toBeNull();
  });

  it('resolvePathParam returns null', async () => {
    const layer = createAiLayer({ ai: { enabled: false } });
    const result = await layer.resolvePathParam({ endpoint: '/api/users/{id}', paramName: 'id' });
    expect(result).toBeNull();
  });

  it('extractFixtureId returns null', async () => {
    const layer = createAiLayer({ ai: { enabled: false } });
    const result = await layer.extractFixtureId({ responseBody: '{"data": {"id": "abc123"}}', entityType: 'user' });
    expect(result).toBeNull();
  });

  it('analyzeErrorForCorrection returns null', async () => {
    const layer = createAiLayer({ ai: { enabled: false } });
    const result = await layer.analyzeErrorForCorrection({ status: 400, errorBody: 'Bad request', requestBody: '{}', endpoint: '/api/users', method: 'POST' });
    expect(result).toBeNull();
  });

  it('extractChainValues returns null', async () => {
    const layer = createAiLayer({ ai: { enabled: false } });
    const result = await layer.extractChainValues({ responseBody: '{"accessToken": "abc"}', endpoint: '/api/auth/login' });
    expect(result).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: ai.provider = "none" → AI layer disabled
// ─────────────────────────────────────────────────────────────────────────────

describe('Graceful Degradation — ai.provider = "none"', () => {
  it('creates an AI layer with enabled: false when provider is "none"', () => {
    const layer = createAiLayer({ ai: { enabled: true, provider: 'none' } });
    expect(layer.enabled).toBe(false);
  });

  it('all methods return null when provider is "none"', async () => {
    const layer = createAiLayer({ ai: { enabled: true, provider: 'none' } });

    expect(await layer.generateBody({ endpoint: '/api/users', title: 'Create', method: 'POST' })).toBeNull();
    expect(await layer.inferAssertions('/api/users', 'GET', 'List', 'Returns list')).toBeNull();
    expect(await layer.classifyTest({ title: 'Test', steps: 'Step' })).toBeNull();
    expect(await layer.inferMethod({ endpoint: '/api/users', title: 'Create' })).toBeNull();
    expect(await layer.resolvePathParam({ endpoint: '/api/users/{id}', paramName: 'id' })).toBeNull();
    expect(await layer.extractFixtureId({ responseBody: '{"id":"x"}', entityType: 'user' })).toBeNull();
    expect(await layer.analyzeErrorForCorrection({ status: 400 })).toBeNull();
    expect(await layer.extractChainValues({ responseBody: '{"token":"x"}', endpoint: '/api/login' })).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: No API key configured → AI layer disabled
// ─────────────────────────────────────────────────────────────────────────────

describe('Graceful Degradation — no API key configured', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    // Clear all AI-related API key env vars
    process.env = { ...originalEnv };
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.HF_API_TOKEN;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('Gemini provider without API key results in disabled AI layer', () => {
    const layer = createAiLayer({ ai: { enabled: true, provider: 'gemini' } });
    expect(layer.enabled).toBe(false);
  });

  it('OpenRouter provider without API key results in disabled AI layer', () => {
    const layer = createAiLayer({ ai: { enabled: true, provider: 'openrouter' } });
    expect(layer.enabled).toBe(false);
  });

  it('HuggingFace provider without API key results in disabled AI layer', () => {
    const layer = createAiLayer({ ai: { enabled: true, provider: 'huggingface' } });
    expect(layer.enabled).toBe(false);
  });

  it('all methods return null when no API key is configured', async () => {
    const layer = createAiLayer({ ai: { enabled: true, provider: 'gemini' } });

    expect(await layer.generateBody({ endpoint: '/api/users', title: 'Create', method: 'POST' })).toBeNull();
    expect(await layer.inferMethod({ endpoint: '/api/users', title: 'Create' })).toBeNull();
    expect(await layer.classifyTest({ title: 'Test' })).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: createProvider with "none" returns noop
// ─────────────────────────────────────────────────────────────────────────────

describe('Graceful Degradation — createProvider("none")', () => {
  it('returns a noop provider that always fails gracefully', async () => {
    const provider = createProvider({ provider: 'none' });
    expect(provider.provider).toBe('none');
    expect(provider.model).toBe('');
    expect(provider.baseUrl).toBe('');

    const result = await provider.complete('test prompt');
    expect(result.success).toBe(false);
    expect(result.error).toBe('Provider not available');
    expect(result.text).toBe('');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: Circuit breaker trips mid-run → disables AI for remainder
// ─────────────────────────────────────────────────────────────────────────────

describe('Graceful Degradation — circuit breaker mid-run disable', () => {
  it('disables AI layer when circuit breaker opens', () => {
    const mockProvider = createSuccessProvider();
    const layer = createAiLayer(
      { ai: { enabled: true, provider: 'gemini' } },
      { _provider: mockProvider }
    );

    expect(layer.enabled).toBe(true);

    // Create and trip a circuit breaker
    const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.isOpen).toBe(true);

    // Check circuit breaker — should disable AI
    const tripped = layer.checkCircuitBreaker(breaker);
    expect(tripped).toBe(true);
    expect(layer.enabled).toBe(false);
  });

  it('subsequent AI calls return null after circuit breaker trips', async () => {
    const mockProvider = createSuccessProvider('{"method": "POST"}');
    const layer = createAiLayer(
      { ai: { enabled: true, provider: 'gemini' } },
      { _provider: mockProvider }
    );

    // AI should work initially
    expect(layer.enabled).toBe(true);

    // Trip the circuit breaker
    const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordFailure();
    layer.checkCircuitBreaker(breaker);

    // Now all methods should return null
    expect(await layer.generateBody({ endpoint: '/api/users', title: 'Create', method: 'POST' })).toBeNull();
    expect(await layer.inferMethod({ endpoint: '/api/users', title: 'Create' })).toBeNull();
    expect(await layer.inferAssertions('/api/users', 'GET', 'List', 'Returns')).toBeNull();
    expect(await layer.classifyTest({ title: 'Test' })).toBeNull();
    expect(await layer.resolvePathParam({ endpoint: '/api/users/{id}', paramName: 'id' })).toBeNull();
    expect(await layer.extractFixtureId({ responseBody: '{"id":"x"}', entityType: 'user' })).toBeNull();
    expect(await layer.analyzeErrorForCorrection({ status: 400 })).toBeNull();
    expect(await layer.extractChainValues({ responseBody: '{"token":"x"}', endpoint: '/api/login' })).toBeNull();
  });

  it('records circuit breaker trip in stats', () => {
    const mockProvider = createSuccessProvider();
    const layer = createAiLayer(
      { ai: { enabled: true, provider: 'gemini' } },
      { _provider: mockProvider }
    );

    const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordFailure();

    layer.checkCircuitBreaker(breaker);

    const summary = layer.getSummary();
    expect(summary.circuitBreakerTripped).toBe(1);
  });

  it('checkCircuitBreaker returns false when breaker is closed', () => {
    const mockProvider = createSuccessProvider();
    const layer = createAiLayer(
      { ai: { enabled: true, provider: 'gemini' } },
      { _provider: mockProvider }
    );

    const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
    // Only 1 failure — not enough to trip
    breaker.recordFailure();

    const tripped = layer.checkCircuitBreaker(breaker);
    expect(tripped).toBe(false);
    expect(layer.enabled).toBe(true);
  });

  it('checkCircuitBreaker handles null gracefully', () => {
    const mockProvider = createSuccessProvider();
    const layer = createAiLayer(
      { ai: { enabled: true, provider: 'gemini' } },
      { _provider: mockProvider }
    );

    const tripped = layer.checkCircuitBreaker(null);
    expect(tripped).toBe(false);
    expect(layer.enabled).toBe(true);
  });

  it('does not trip again once already disabled', () => {
    const mockProvider = createSuccessProvider();
    const layer = createAiLayer(
      { ai: { enabled: true, provider: 'gemini' } },
      { _provider: mockProvider }
    );

    const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordFailure();

    // First trip
    layer.checkCircuitBreaker(breaker);
    expect(layer.getSummary().circuitBreakerTripped).toBe(1);

    // Second check — already disabled, should not increment
    layer.checkCircuitBreaker(breaker);
    expect(layer.getSummary().circuitBreakerTripped).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: Timeout enforcement via createAiCallWrapper
// ─────────────────────────────────────────────────────────────────────────────

describe('Graceful Degradation — timeout enforcement', () => {
  it('returns null/failure within configured timeout for slow provider', async () => {
    const slowProvider = createSlowProvider(5000); // Responds after 5s
    const cache = createPromptCache({});
    const breaker = createCircuitBreaker({});

    const wrappedCall = createAiCallWrapper({
      provider: slowProvider,
      promptCache: cache,
      circuitBreaker: breaker,
      timeout: 100, // 100ms timeout — much shorter than provider delay
      providerName: 'slow-mock'
    });

    const startTime = Date.now();
    const result = await wrappedCall('test prompt');
    const elapsed = Date.now() - startTime;

    // Should fail due to timeout
    expect(result.success).toBe(false);
    expect(result.error).toContain('timed out');
    expect(result.data).toBeNull();

    // Should complete within a reasonable time (much less than 5s)
    expect(elapsed).toBeLessThan(1000);
  });

  it('returns success when provider responds within timeout', async () => {
    const fastProvider = createSlowProvider(10); // Responds after 10ms
    // Override to return success
    fastProvider.complete = async () => {
      await new Promise(r => setTimeout(r, 10));
      return { success: true, text: '{"method": "POST"}' };
    };

    const cache = createPromptCache({});
    const breaker = createCircuitBreaker({});

    const wrappedCall = createAiCallWrapper({
      provider: fastProvider,
      promptCache: cache,
      circuitBreaker: breaker,
      timeout: 5000, // 5s timeout — much longer than provider delay
      providerName: 'fast-mock'
    });

    const result = await wrappedCall('test prompt');
    expect(result.success).toBe(true);
    expect(result.data).toBe('{"method": "POST"}');
  });

  it('circuit breaker records failure on timeout', async () => {
    const slowProvider = createSlowProvider(5000);
    const cache = createPromptCache({});
    const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

    const wrappedCall = createAiCallWrapper({
      provider: slowProvider,
      promptCache: cache,
      circuitBreaker: breaker,
      timeout: 50,
      providerName: 'slow-mock'
    });

    // Trigger 3 timeouts to trip the breaker
    await wrappedCall('prompt 1');
    await wrappedCall('prompt 2');
    await wrappedCall('prompt 3');

    expect(breaker.isOpen).toBe(true);

    // Subsequent calls return immediately without waiting
    const startTime = Date.now();
    const result = await wrappedCall('prompt 4');
    const elapsed = Date.now() - startTime;

    expect(result.success).toBe(false);
    expect(result.error).toBe('Circuit breaker open');
    expect(elapsed).toBeLessThan(50); // Near-instant
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: disableAi() method
// ─────────────────────────────────────────────────────────────────────────────

describe('Graceful Degradation — disableAi()', () => {
  it('disables AI with a reason', () => {
    const mockProvider = createSuccessProvider();
    const layer = createAiLayer(
      { ai: { enabled: true, provider: 'gemini' } },
      { _provider: mockProvider }
    );

    expect(layer.enabled).toBe(true);
    layer.disableAi('provider became unavailable');
    expect(layer.enabled).toBe(false);
  });

  it('all methods return null after disableAi()', async () => {
    const mockProvider = createSuccessProvider();
    const layer = createAiLayer(
      { ai: { enabled: true, provider: 'gemini' } },
      { _provider: mockProvider }
    );

    layer.disableAi();

    expect(await layer.generateBody({ endpoint: '/api/users', title: 'Create', method: 'POST' })).toBeNull();
    expect(await layer.inferMethod({ endpoint: '/api/users', title: 'Create' })).toBeNull();
  });

  it('calling disableAi() multiple times is idempotent', () => {
    const mockProvider = createSuccessProvider();
    const layer = createAiLayer(
      { ai: { enabled: true, provider: 'gemini' } },
      { _provider: mockProvider }
    );

    layer.disableAi('first call');
    layer.disableAi('second call'); // Should not throw
    expect(layer.enabled).toBe(false);
  });
});
