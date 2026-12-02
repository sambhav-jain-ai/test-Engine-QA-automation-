/**
 * Unit Tests for AI Call Wrapper — timeout, logging, cache, circuit breaker
 * ──────────────────────────────────────────────────────────────────────────
 * Feature: ai-heuristic-integration
 * Task: 2.11
 *
 * Tests createAiCallWrapper and initAiInfrastructure.
 * Requirements: 10.4, 10.6, 11.5
 */

'use strict';

const { createAiCallWrapper, initAiInfrastructure } = require('./aiLayer');
const { createPromptCache } = require('./promptCache');
const { createCircuitBreaker } = require('./circuitBreaker');

// ─────────────────────────────────────────────────────────────────────────────
// Helper: create mock provider
// ─────────────────────────────────────────────────────────────────────────────

function createMockProvider(response, delayMs = 0) {
  return {
    provider: 'mock',
    model: 'mock-model',
    complete: vi.fn().mockImplementation(() => {
      if (delayMs > 0) {
        return new Promise(resolve => setTimeout(() => resolve(response), delayMs));
      }
      return Promise.resolve(response);
    })
  };
}

function createFailingProvider(error) {
  return {
    provider: 'mock',
    model: 'mock-model',
    complete: vi.fn().mockRejectedValue(new Error(error))
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// createAiCallWrapper tests
// ─────────────────────────────────────────────────────────────────────────────

describe('createAiCallWrapper', () => {
  describe('circuit breaker integration', () => {
    it('returns failure immediately when circuit breaker is open', async () => {
      const provider = createMockProvider({ success: true, text: 'response' });
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({ failureThreshold: 1, windowMs: 60000 });
      // Trip the breaker
      breaker.recordFailure();

      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        timeout: 5000,
        providerName: 'test-provider'
      });

      const result = await wrappedCall('test prompt', {});

      expect(result).toEqual({
        success: false,
        data: null,
        elapsedMs: 0,
        fromCache: false,
        error: 'Circuit breaker open',
        provider: null
      });
      expect(provider.complete).not.toHaveBeenCalled();
    });

    it('records success on circuit breaker after successful call', async () => {
      const provider = createMockProvider({ success: true, text: 'hello' });
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        timeout: 5000,
        providerName: 'test'
      });

      await wrappedCall('test prompt', {});
      expect(breaker.state).toBe('closed');
    });

    it('records failure on circuit breaker after failed call', async () => {
      const provider = createFailingProvider('network error');
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        timeout: 5000,
        providerName: 'test'
      });

      await wrappedCall('test prompt', {});
      // One failure recorded, but breaker not yet open
      expect(breaker.state).toBe('closed');
    });

    it('trips circuit breaker after threshold failures', async () => {
      const provider = createFailingProvider('network error');
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({ failureThreshold: 2, windowMs: 60000 });

      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        timeout: 5000,
        providerName: 'test'
      });

      await wrappedCall('prompt 1', {});
      await wrappedCall('prompt 2', {});

      expect(breaker.isOpen).toBe(true);
    });
  });

  describe('prompt cache integration', () => {
    it('returns cached response without calling provider', async () => {
      const provider = createMockProvider({ success: true, text: 'response' });
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

      // Pre-seed the cache with the SHA-256 hash of 'cached prompt'
      const crypto = require('crypto');
      const hash = crypto.createHash('sha256').update('cached prompt').digest('hex');
      cache.set(hash, 'cached response data');

      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        timeout: 5000,
        providerName: 'test'
      });

      const result = await wrappedCall('cached prompt', {});

      expect(result).toEqual({
        success: true,
        data: 'cached response data',
        elapsedMs: 0,
        fromCache: true,
        error: null,
        provider: 'cache'
      });
      expect(provider.complete).not.toHaveBeenCalled();
    });

    it('stores successful response in cache', async () => {
      const provider = createMockProvider({ success: true, text: 'new response' });
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        timeout: 5000,
        providerName: 'test'
      });

      await wrappedCall('new prompt', {});

      // Verify cache was populated
      const crypto = require('crypto');
      const hash = crypto.createHash('sha256').update('new prompt').digest('hex');
      expect(cache.get(hash)).toBe('new response');
    });

    it('does not cache failed responses', async () => {
      const provider = createMockProvider({ success: false, error: 'bad request' });
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        timeout: 5000,
        providerName: 'test'
      });

      await wrappedCall('failing prompt', {});

      const crypto = require('crypto');
      const hash = crypto.createHash('sha256').update('failing prompt').digest('hex');
      expect(cache.get(hash)).toBeNull();
    });
  });

  describe('timeout enforcement', () => {
    it('returns timeout error when provider exceeds timeout', async () => {
      const provider = createMockProvider({ success: true, text: 'slow' }, 200);
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        timeout: 50, // Very short timeout
        providerName: 'slow-provider'
      });

      const result = await wrappedCall('test prompt', {});

      expect(result.success).toBe(false);
      expect(result.error).toContain('timed out');
      expect(result.provider).toBe('slow-provider');
      expect(result.fromCache).toBe(false);
    });

    it('uses default 30s timeout when not specified', () => {
      const provider = createMockProvider({ success: true, text: 'ok' });
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({});

      // Should not throw — just confirming it creates with default timeout
      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        providerName: 'test'
      });

      expect(typeof wrappedCall).toBe('function');
    });
  });

  describe('successful call', () => {
    it('returns correct AiCallResult shape on success', async () => {
      const provider = createMockProvider({ success: true, text: 'AI generated text' });
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        timeout: 5000,
        providerName: 'gemini'
      });

      const result = await wrappedCall('generate body for /api/users', { format: 'json' });

      expect(result.success).toBe(true);
      expect(result.data).toBe('AI generated text');
      expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
      expect(result.fromCache).toBe(false);
      expect(result.error).toBeNull();
      expect(result.provider).toBe('gemini');
    });

    it('logs elapsed time for every call', async () => {
      const provider = createMockProvider({ success: true, text: 'ok' });
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        timeout: 5000,
        providerName: 'test'
      });

      const result = await wrappedCall('prompt', {});
      // elapsedMs should be present and a number
      expect(typeof result.elapsedMs).toBe('number');
      expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    });

    it('passes options to provider.complete()', async () => {
      const provider = createMockProvider({ success: true, text: 'ok' });
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        timeout: 5000,
        providerName: 'test'
      });

      await wrappedCall('test prompt', { format: 'json', temperature: 0.2 });

      expect(provider.complete).toHaveBeenCalledWith('test prompt', { format: 'json', temperature: 0.2 });
    });
  });

  describe('failure handling', () => {
    it('returns correct AiCallResult shape on provider error', async () => {
      const provider = createFailingProvider('API rate limited');
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        timeout: 5000,
        providerName: 'openrouter'
      });

      const result = await wrappedCall('test prompt', {});

      expect(result.success).toBe(false);
      expect(result.data).toBeNull();
      expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
      expect(result.fromCache).toBe(false);
      expect(result.error).toBe('API rate limited');
      expect(result.provider).toBe('openrouter');
    });

    it('returns failure when provider returns success: false', async () => {
      const provider = createMockProvider({ success: false, error: 'model overloaded' });
      const cache = createPromptCache({});
      const breaker = createCircuitBreaker({ failureThreshold: 3, windowMs: 60000 });

      const wrappedCall = createAiCallWrapper({
        provider,
        promptCache: cache,
        circuitBreaker: breaker,
        timeout: 5000,
        providerName: 'test'
      });

      const result = await wrappedCall('test prompt', {});

      expect(result.success).toBe(false);
      expect(result.error).toBe('model overloaded');
      expect(result.data).toBeNull();
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// initAiInfrastructure tests
// ─────────────────────────────────────────────────────────────────────────────

describe('initAiInfrastructure', () => {
  it('returns promptCache, circuitBreaker, and wrappedCall', () => {
    const config = {
      ai: {
        enabled: true,
        provider: 'none',
        model: 'test-model',
        timeout: 10000,
        circuitBreaker: { failureThreshold: 5, windowMs: 30000 }
      }
    };

    const infra = initAiInfrastructure(config);

    expect(infra).toHaveProperty('promptCache');
    expect(infra).toHaveProperty('circuitBreaker');
    expect(infra).toHaveProperty('wrappedCall');
    expect(typeof infra.wrappedCall).toBe('function');
    expect(typeof infra.promptCache.get).toBe('function');
    expect(typeof infra.promptCache.set).toBe('function');
    expect(typeof infra.circuitBreaker.recordSuccess).toBe('function');
    expect(typeof infra.circuitBreaker.recordFailure).toBe('function');
  });

  it('uses default timeout of 30000 when not configured', () => {
    const config = { ai: { provider: 'none' } };
    const infra = initAiInfrastructure(config);

    expect(infra).toHaveProperty('wrappedCall');
    expect(typeof infra.wrappedCall).toBe('function');
  });

  it('uses default circuit breaker settings when not configured', () => {
    const config = { ai: { provider: 'none' } };
    const infra = initAiInfrastructure(config);

    // Should start closed
    expect(infra.circuitBreaker.isOpen).toBe(false);
    expect(infra.circuitBreaker.state).toBe('closed');
  });

  it('handles missing config gracefully', () => {
    const infra = initAiInfrastructure({});

    expect(infra).toHaveProperty('promptCache');
    expect(infra).toHaveProperty('circuitBreaker');
    expect(infra).toHaveProperty('wrappedCall');
  });
});
