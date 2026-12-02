/**
 * Unit Tests for AI Layer — inferMethod()
 * ─────────────────────────────────────────
 * Feature: ai-heuristic-integration, Task 2.3
 *
 * Tests the inferMethod() method which uses AI to infer the correct
 * HTTP method when algorithmic keyword matching is ambiguous or falls
 * through to the default GET.
 *
 * Requirements: 2.1, 2.2, 2.3, 2.4, 2.5
 */

'use strict';

const { createAiLayer } = require('./aiLayer');

// ─── Helper: create layer with injected mock provider ────────────────────────

function createMockProvider(responseText, success = true) {
  return {
    provider: 'mock',
    model: 'test-model',
    baseUrl: 'http://mock',
    complete: vi.fn().mockResolvedValue({
      text: responseText,
      provider: 'mock',
      success,
      error: success ? undefined : responseText
    })
  };
}

function createAiLayerWithMock(responseText, { success = true, features = {} } = {}) {
  const mockProvider = createMockProvider(responseText, success);

  const layer = createAiLayer(
    {
      ai: {
        enabled: true,
        provider: 'mock',
        model: 'test-model',
        maxPromptChars: 4000,
        features: {
          methodInference: true,
          ...features
        }
      }
    },
    { _provider: mockProvider }
  );

  return { layer, mockComplete: mockProvider.complete };
}

function createAiLayerWithRejectingMock(error) {
  const mockProvider = {
    provider: 'mock',
    model: 'test-model',
    baseUrl: 'http://mock',
    complete: vi.fn().mockRejectedValue(new Error(error))
  };

  return createAiLayer(
    {
      ai: {
        enabled: true,
        provider: 'mock',
        model: 'test-model',
        maxPromptChars: 4000,
        features: { methodInference: true }
      }
    },
    { _provider: mockProvider }
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// inferMethod — basic functionality
// ─────────────────────────────────────────────────────────────────────────────

describe('inferMethod', () => {
  describe('returns valid HTTP methods', () => {
    it('returns GET when AI infers GET', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ method: 'GET' }));
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'List all users',
        steps: 'Send request to list users endpoint',
        expectedResult: 'Returns list of users',
        testData: ''
      });
      expect(result).toBe('GET');
    });

    it('returns POST when AI infers POST', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ method: 'POST' }));
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'Create new user',
        steps: 'Submit user details',
        expectedResult: 'User created successfully',
        testData: 'name=John and email=john@test.com'
      });
      expect(result).toBe('POST');
    });

    it('returns PATCH when AI infers PATCH', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ method: 'PATCH' }));
      const result = await layer.inferMethod({
        endpoint: '/api/users/{id}',
        title: 'Update user profile',
        steps: 'Send updated fields',
        expectedResult: 'Profile updated',
        testData: 'name=Updated'
      });
      expect(result).toBe('PATCH');
    });

    it('returns PUT when AI infers PUT', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ method: 'PUT' }));
      const result = await layer.inferMethod({
        endpoint: '/api/users/{id}',
        title: 'Replace user record',
        steps: 'Send complete user object',
        expectedResult: 'User replaced',
        testData: ''
      });
      expect(result).toBe('PUT');
    });

    it('returns DELETE when AI infers DELETE', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ method: 'DELETE' }));
      const result = await layer.inferMethod({
        endpoint: '/api/users/{id}',
        title: 'Remove user account',
        steps: 'Delete user by ID',
        expectedResult: 'User deleted',
        testData: ''
      });
      expect(result).toBe('DELETE');
    });
  });

  describe('normalizes method casing', () => {
    it('uppercases lowercase method from AI', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ method: 'post' }));
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'Create user',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBe('POST');
    });

    it('uppercases mixed-case method from AI', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ method: 'Patch' }));
      const result = await layer.inferMethod({
        endpoint: '/api/users/{id}',
        title: 'Update user',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBe('PATCH');
    });
  });

  describe('returns null for invalid responses', () => {
    it('returns null when AI returns invalid method string', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ method: 'INVALID' }));
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'Test endpoint',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBeNull();
    });

    it('returns null when AI returns OPTIONS (not in allowed list)', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ method: 'OPTIONS' }));
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'Test',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBeNull();
    });

    it('returns null when AI returns HEAD (not in allowed list)', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ method: 'HEAD' }));
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'Test',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBeNull();
    });

    it('returns null when AI response has no method field', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ verb: 'POST' }));
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'Create user',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBeNull();
    });

    it('returns null when AI returns empty method string', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ method: '' }));
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'Test',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBeNull();
    });

    it('returns null when AI response is not parseable JSON', async () => {
      const { layer } = createAiLayerWithMock('This is not JSON at all');
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'Test',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBeNull();
    });

    it('returns null when AI returns empty response', async () => {
      const { layer } = createAiLayerWithMock('');
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'Test',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBeNull();
    });
  });

  describe('handles AI failures gracefully', () => {
    it('returns null when provider reports failure', async () => {
      const { layer } = createAiLayerWithMock('Provider unavailable', { success: false });
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'Test',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBeNull();
    });

    it('returns null when provider throws an error', async () => {
      const layer = createAiLayerWithRejectingMock('Network timeout');
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'Test',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBeNull();
    });
  });

  describe('respects feature flags and enabled state', () => {
    it('returns null when AI is disabled', async () => {
      const layer = createAiLayer({ ai: { enabled: false } });
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'Test',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBeNull();
    });

    it('returns null when methodInference feature is disabled', async () => {
      const { layer, mockComplete } = createAiLayerWithMock(
        JSON.stringify({ method: 'POST' }),
        { features: { methodInference: false } }
      );
      const result = await layer.inferMethod({
        endpoint: '/api/users',
        title: 'Create user',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBeNull();
      expect(mockComplete).not.toHaveBeenCalled();
    });
  });

  describe('passes correct context to prompt', () => {
    it('includes all context fields in the prompt sent to provider', async () => {
      const { layer, mockComplete } = createAiLayerWithMock(JSON.stringify({ method: 'POST' }));

      await layer.inferMethod({
        endpoint: '/api/orders/{orderId}/items',
        title: 'Add item to order',
        steps: '1. Select item\n2. Add to cart\n3. Submit',
        expectedResult: 'Item added to order, returns updated order',
        testData: 'itemId=42 and quantity=2'
      });

      expect(mockComplete).toHaveBeenCalledTimes(1);
      const promptArg = mockComplete.mock.calls[0][0];

      expect(promptArg).toContain('/api/orders/{orderId}/items');
      expect(promptArg).toContain('Add item to order');
      expect(promptArg).toContain('Select item');
      expect(promptArg).toContain('Item added to order');
      expect(promptArg).toContain('itemId=42');
    });

    it('uses methodInference feature type instruction', async () => {
      const { layer, mockComplete } = createAiLayerWithMock(JSON.stringify({ method: 'GET' }));

      await layer.inferMethod({
        endpoint: '/api/users',
        title: 'List users',
        steps: '',
        expectedResult: '',
        testData: ''
      });

      const promptArg = mockComplete.mock.calls[0][0];
      expect(promptArg).toContain('Infer the correct HTTP method');
      expect(promptArg).toContain('"method"');
    });
  });

  describe('handles JSON extraction from noisy responses', () => {
    it('extracts method from markdown-wrapped JSON response', async () => {
      const noisyResponse = '```json\n{ "method": "PUT" }\n```';
      const { layer } = createAiLayerWithMock(noisyResponse);
      const result = await layer.inferMethod({
        endpoint: '/api/users/{id}',
        title: 'Replace user',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBe('PUT');
    });

    it('extracts method from response with surrounding text', async () => {
      const noisyResponse = 'Based on the context, the method should be:\n{"method": "DELETE"}\nThis is because...';
      const { layer } = createAiLayerWithMock(noisyResponse);
      const result = await layer.inferMethod({
        endpoint: '/api/users/{id}',
        title: 'Remove user',
        steps: '',
        expectedResult: '',
        testData: ''
      });
      expect(result).toBe('DELETE');
    });
  });

  describe('handles edge cases in input', () => {
    it('handles undefined/missing params gracefully', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ method: 'GET' }));
      const result = await layer.inferMethod({});
      expect(result).toBe('GET');
    });

    it('handles being called with no arguments', async () => {
      const { layer } = createAiLayerWithMock(JSON.stringify({ method: 'GET' }));
      const result = await layer.inferMethod();
      expect(result).toBe('GET');
    });
  });
});
