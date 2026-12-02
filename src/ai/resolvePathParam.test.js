/**
 * Unit Tests for AI Layer — resolvePathParam()
 * ─────────────────────────────────────────────
 * Feature: ai-heuristic-integration
 *
 * Tests the resolvePathParam method which uses AI to identify the correct
 * entity ID for a path parameter when algorithmic resolution fails.
 *
 * Requirements: 5.1, 5.2, 5.3, 5.4, 5.5
 */

'use strict';

const { createAiLayer } = require('./aiLayer');

// ─────────────────────────────────────────────────────────────────────────────
// Helper to create an AI layer with an injected mock provider
// ─────────────────────────────────────────────────────────────────────────────

function createLayerWithMockProvider(mockComplete) {
  const mockProvider = {
    provider: 'mock',
    model: 'mock-model',
    baseUrl: '',
    complete: mockComplete
  };

  return createAiLayer(
    {
      ai: {
        enabled: true,
        provider: 'mock',
        model: 'mock-model',
        features: { pathResolution: true }
      }
    },
    { _provider: mockProvider }
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// resolvePathParam tests
// ─────────────────────────────────────────────────────────────────────────────

describe('resolvePathParam', () => {
  it('returns null when AI is disabled', async () => {
    const layer = createAiLayer({ ai: { enabled: false } });
    const result = await layer.resolvePathParam({
      endpoint: '/api/users/{userId}',
      paramName: 'userId',
      fixtureIds: ['abc-123'],
      responseChainIds: {}
    });
    expect(result).toBeNull();
  });

  it('returns null when pathResolution feature is disabled', async () => {
    const mockProvider = {
      provider: 'mock',
      model: 'mock-model',
      baseUrl: '',
      complete: vi.fn()
    };

    const layer = createAiLayer(
      {
        ai: {
          enabled: true,
          provider: 'mock',
          features: { pathResolution: false }
        }
      },
      { _provider: mockProvider }
    );

    const result = await layer.resolvePathParam({
      endpoint: '/api/users/{userId}',
      paramName: 'userId',
      fixtureIds: ['abc-123'],
      responseChainIds: {}
    });
    expect(result).toBeNull();
  });

  it('returns resolved ID when AI returns valid resolvedId', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: JSON.stringify({ resolvedId: 'user-42' }),
      provider: 'mock',
      success: true
    });

    const layer = createLayerWithMockProvider(mockComplete);
    const result = await layer.resolvePathParam({
      endpoint: '/api/users/{userId}/posts',
      paramName: 'userId',
      fixtureIds: ['user-42', 'user-99'],
      responseChainIds: { 'users.created.id': 'user-42' }
    });

    expect(result).toBe('user-42');
  });

  it('returns null when AI returns empty resolvedId', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: JSON.stringify({ resolvedId: '' }),
      provider: 'mock',
      success: true
    });

    const layer = createLayerWithMockProvider(mockComplete);
    const result = await layer.resolvePathParam({
      endpoint: '/api/users/{userId}',
      paramName: 'userId',
      fixtureIds: [],
      responseChainIds: {}
    });

    expect(result).toBeNull();
  });

  it('returns null when AI returns resolvedId that is not a string', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: JSON.stringify({ resolvedId: 123 }),
      provider: 'mock',
      success: true
    });

    const layer = createLayerWithMockProvider(mockComplete);
    const result = await layer.resolvePathParam({
      endpoint: '/api/users/{userId}',
      paramName: 'userId',
      fixtureIds: ['abc'],
      responseChainIds: {}
    });

    expect(result).toBeNull();
  });

  it('returns null when AI returns no resolvedId field', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: JSON.stringify({ id: 'abc-123' }),
      provider: 'mock',
      success: true
    });

    const layer = createLayerWithMockProvider(mockComplete);
    const result = await layer.resolvePathParam({
      endpoint: '/api/users/{userId}',
      paramName: 'userId',
      fixtureIds: ['abc-123'],
      responseChainIds: {}
    });

    expect(result).toBeNull();
  });

  it('returns null when AI call fails (success: false)', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: '',
      provider: 'mock',
      success: false,
      error: 'timeout'
    });

    const layer = createLayerWithMockProvider(mockComplete);
    const result = await layer.resolvePathParam({
      endpoint: '/api/users/{userId}',
      paramName: 'userId',
      fixtureIds: ['user-1'],
      responseChainIds: {}
    });

    expect(result).toBeNull();
  });

  it('returns null when provider throws an error', async () => {
    const mockComplete = vi.fn().mockRejectedValue(new Error('Network error'));

    const layer = createLayerWithMockProvider(mockComplete);
    const result = await layer.resolvePathParam({
      endpoint: '/api/users/{userId}',
      paramName: 'userId',
      fixtureIds: [],
      responseChainIds: {}
    });

    expect(result).toBeNull();
  });

  it('includes endpoint, paramName, fixtureIds, and responseChainIds in prompt', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: JSON.stringify({ resolvedId: 'item-7' }),
      provider: 'mock',
      success: true
    });

    const layer = createLayerWithMockProvider(mockComplete);
    await layer.resolvePathParam({
      endpoint: '/api/orders/{orderId}/items/{itemId}',
      paramName: 'itemId',
      fixtureIds: ['item-7', 'item-12'],
      responseChainIds: { 'orders.created.id': 'order-55', 'items.created.id': 'item-7' }
    });

    expect(mockComplete).toHaveBeenCalledTimes(1);
    const prompt = mockComplete.mock.calls[0][0];
    expect(prompt).toContain('/api/orders/{orderId}/items/{itemId}');
    expect(prompt).toContain('itemId');
    expect(prompt).toContain('item-7');
    expect(prompt).toContain('item-12');
    expect(prompt).toContain('orders.created.id=order-55');
    expect(prompt).toContain('items.created.id=item-7');
  });

  it('includes system prefix in the prompt', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: JSON.stringify({ resolvedId: 'abc' }),
      provider: 'mock',
      success: true
    });

    const layer = createLayerWithMockProvider(mockComplete);
    await layer.resolvePathParam({
      endpoint: '/api/users/{userId}',
      paramName: 'userId',
      fixtureIds: ['abc'],
      responseChainIds: {}
    });

    const prompt = mockComplete.mock.calls[0][0];
    expect(prompt).toContain('API test script generation assistant');
  });

  it('includes pathResolution feature instruction in the prompt', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: JSON.stringify({ resolvedId: 'abc' }),
      provider: 'mock',
      success: true
    });

    const layer = createLayerWithMockProvider(mockComplete);
    await layer.resolvePathParam({
      endpoint: '/api/users/{userId}',
      paramName: 'userId',
      fixtureIds: ['abc'],
      responseChainIds: {}
    });

    const prompt = mockComplete.mock.calls[0][0];
    expect(prompt).toContain('Identify the correct entity ID');
    expect(prompt).toContain('resolvedId');
  });

  it('trims whitespace from resolved ID', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: JSON.stringify({ resolvedId: '  user-42  ' }),
      provider: 'mock',
      success: true
    });

    const layer = createLayerWithMockProvider(mockComplete);
    const result = await layer.resolvePathParam({
      endpoint: '/api/users/{userId}',
      paramName: 'userId',
      fixtureIds: ['user-42'],
      responseChainIds: {}
    });

    expect(result).toBe('user-42');
  });

  it('handles response wrapped in markdown code fences', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: '```json\n{ "resolvedId": "entity-99" }\n```',
      provider: 'mock',
      success: true
    });

    const layer = createLayerWithMockProvider(mockComplete);
    const result = await layer.resolvePathParam({
      endpoint: '/api/entities/{entityId}',
      paramName: 'entityId',
      fixtureIds: ['entity-99'],
      responseChainIds: {}
    });

    expect(result).toBe('entity-99');
  });

  it('handles empty fixtureIds array gracefully', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: JSON.stringify({ resolvedId: 'fallback-id' }),
      provider: 'mock',
      success: true
    });

    const layer = createLayerWithMockProvider(mockComplete);
    const result = await layer.resolvePathParam({
      endpoint: '/api/items/{itemId}',
      paramName: 'itemId',
      fixtureIds: [],
      responseChainIds: {}
    });

    expect(result).toBe('fallback-id');
    const prompt = mockComplete.mock.calls[0][0];
    expect(prompt).toContain('none');
  });

  it('handles null/undefined parameters gracefully', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: JSON.stringify({ resolvedId: 'some-id' }),
      provider: 'mock',
      success: true
    });

    const layer = createLayerWithMockProvider(mockComplete);
    const result = await layer.resolvePathParam({
      endpoint: undefined,
      paramName: null,
      fixtureIds: null,
      responseChainIds: undefined
    });

    expect(result).toBe('some-id');
  });

  it('returns null when resolvedId is whitespace-only', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: JSON.stringify({ resolvedId: '   ' }),
      provider: 'mock',
      success: true
    });

    const layer = createLayerWithMockProvider(mockComplete);
    const result = await layer.resolvePathParam({
      endpoint: '/api/users/{userId}',
      paramName: 'userId',
      fixtureIds: [],
      responseChainIds: {}
    });

    expect(result).toBeNull();
  });

  it('returns null when AI returns null resolvedId', async () => {
    const mockComplete = vi.fn().mockResolvedValue({
      text: JSON.stringify({ resolvedId: null }),
      provider: 'mock',
      success: true
    });

    const layer = createLayerWithMockProvider(mockComplete);
    const result = await layer.resolvePathParam({
      endpoint: '/api/users/{userId}',
      paramName: 'userId',
      fixtureIds: ['id-1'],
      responseChainIds: {}
    });

    expect(result).toBeNull();
  });
});
