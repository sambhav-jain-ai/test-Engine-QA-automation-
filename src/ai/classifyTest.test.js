/**
 * Unit Tests for AI Layer — classifyTest() method
 * ─────────────────────────────────────────────────
 * Feature: ai-heuristic-integration
 * Task: 2.2 Implement classifyTest() method in AI Layer
 *
 * Tests that classifyTest:
 * - Accepts title, steps, expectedResult, endpoint, module
 * - Returns one of: positive, negative, rbac, security, idempotency
 * - Uses buildPrompt('classification', ...) internally
 * - Validates AI response before returning
 * - Returns null on failure (graceful degradation)
 * - Only invokes when AI is enabled and feature flag is on
 *
 * Requirements: 8.1, 8.2
 */

'use strict';

const { createAiLayer } = require('./aiLayer');

// ─── Helper: create a layer with an injected mock provider ───────────────────

function createLayerWithMock(responseText, { success = true, features = {} } = {}) {
  const mockComplete = vi.fn().mockResolvedValue({
    text: responseText,
    provider: 'mock',
    success,
    error: success ? null : 'Provider error'
  });

  const mockProvider = {
    provider: 'mock',
    model: 'mock-model',
    baseUrl: '',
    complete: mockComplete
  };

  const layer = createAiLayer(
    {
      ai: {
        enabled: true,
        provider: 'mock',
        model: 'mock-model',
        features: {
          negativeTestAwareness: true,
          ...features
        },
        maxPromptChars: 4000
      }
    },
    { _provider: mockProvider }
  );

  return { layer, mockComplete };
}

function createLayerWithRejectingMock(error) {
  const mockComplete = vi.fn().mockRejectedValue(new Error(error));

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
        features: { negativeTestAwareness: true },
        maxPromptChars: 4000
      }
    },
    { _provider: mockProvider }
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// classifyTest — valid classification responses
// ─────────────────────────────────────────────────────────────────────────────

describe('classifyTest()', () => {
  describe('returns valid classifications', () => {
    it('returns "positive" when AI classifies as positive', async () => {
      const { layer } = createLayerWithMock(
        JSON.stringify({ classification: 'positive' })
      );

      const result = await layer.classifyTest({
        title: 'Login with valid credentials',
        steps: 'Submit correct username and password',
        expectedResult: 'Access token is returned',
        endpoint: '/api/auth/login',
        module: 'Auth'
      });

      expect(result).toBe('positive');
    });

    it('returns "negative" when AI classifies as negative', async () => {
      const { layer } = createLayerWithMock(
        JSON.stringify({ classification: 'negative' })
      );

      const result = await layer.classifyTest({
        title: 'Login with invalid credentials',
        steps: 'Submit wrong password',
        expectedResult: 'Returns 401 unauthorized',
        endpoint: '/api/auth/login',
        module: 'Auth'
      });

      expect(result).toBe('negative');
    });

    it('returns "rbac" when AI classifies as rbac', async () => {
      const { layer } = createLayerWithMock(
        JSON.stringify({ classification: 'rbac' })
      );

      const result = await layer.classifyTest({
        title: 'Non-admin user attempts admin action',
        steps: 'Call admin endpoint with user role token',
        expectedResult: 'Returns 403 forbidden',
        endpoint: '/api/admin/users',
        module: 'Admin'
      });

      expect(result).toBe('rbac');
    });

    it('returns "security" when AI classifies as security', async () => {
      const { layer } = createLayerWithMock(
        JSON.stringify({ classification: 'security' })
      );

      const result = await layer.classifyTest({
        title: 'SQL injection in search field',
        steps: 'Send malicious SQL in query parameter',
        expectedResult: 'Input is sanitized, no SQL error',
        endpoint: '/api/search',
        module: 'Security'
      });

      expect(result).toBe('security');
    });

    it('returns "idempotency" when AI classifies as idempotency', async () => {
      const { layer } = createLayerWithMock(
        JSON.stringify({ classification: 'idempotency' })
      );

      const result = await layer.classifyTest({
        title: 'Duplicate approval request',
        steps: 'Send approve twice quickly',
        expectedResult: 'Second request is ignored or returns same result',
        endpoint: '/api/orders/{id}/approve',
        module: 'Orders'
      });

      expect(result).toBe('idempotency');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // classifyTest — case normalization
  // ─────────────────────────────────────────────────────────────────────────

  describe('normalizes classification to lowercase', () => {
    it('handles uppercase response from LLM', async () => {
      const { layer } = createLayerWithMock(
        JSON.stringify({ classification: 'RBAC' })
      );

      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBe('rbac');
    });

    it('handles mixed case response from LLM', async () => {
      const { layer } = createLayerWithMock(
        JSON.stringify({ classification: 'Security' })
      );

      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBe('security');
    });

    it('handles whitespace-padded response', async () => {
      const { layer } = createLayerWithMock(
        JSON.stringify({ classification: '  negative  ' })
      );

      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBe('negative');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // classifyTest — invalid responses → null
  // ─────────────────────────────────────────────────────────────────────────

  describe('returns null for invalid classifications', () => {
    it('returns null when classification is not a valid category', async () => {
      const { layer } = createLayerWithMock(
        JSON.stringify({ classification: 'performance' })
      );

      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBeNull();
    });

    it('returns null when response has no classification field', async () => {
      const { layer } = createLayerWithMock(
        JSON.stringify({ type: 'negative' })
      );

      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBeNull();
    });

    it('returns null when response is not valid JSON', async () => {
      const { layer } = createLayerWithMock('This is not JSON at all');

      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBeNull();
    });

    it('returns null when classification field is numeric', async () => {
      const { layer } = createLayerWithMock(
        JSON.stringify({ classification: 42 })
      );

      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBeNull();
    });

    it('returns null when classification is empty string', async () => {
      const { layer } = createLayerWithMock(
        JSON.stringify({ classification: '' })
      );

      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // classifyTest — graceful degradation (returns null)
  // ─────────────────────────────────────────────────────────────────────────

  describe('graceful degradation', () => {
    it('returns null when provider fails', async () => {
      const { layer } = createLayerWithMock('', { success: false });

      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBeNull();
    });

    it('returns null when provider throws an exception', async () => {
      const layer = createLayerWithRejectingMock('Connection refused');

      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBeNull();
    });

    it('returns null when AI is disabled', async () => {
      const layer = createAiLayer({
        ai: {
          enabled: false,
          provider: 'mock',
          features: { negativeTestAwareness: true }
        }
      });
      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBeNull();
    });

    it('returns null when negativeTestAwareness feature is disabled', async () => {
      const { layer } = createLayerWithMock(
        JSON.stringify({ classification: 'positive' }),
        { features: { negativeTestAwareness: false } }
      );

      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // classifyTest — prompt construction (uses buildPrompt)
  // ─────────────────────────────────────────────────────────────────────────

  describe('prompt construction', () => {
    it('passes all context fields to the provider', async () => {
      const { layer, mockComplete } = createLayerWithMock(
        JSON.stringify({ classification: 'positive' })
      );

      await layer.classifyTest({
        title: 'Create a new user',
        steps: 'POST to users endpoint with valid data',
        expectedResult: 'User is created, 201 returned',
        endpoint: '/api/users',
        module: 'User Management'
      });

      expect(mockComplete).toHaveBeenCalledTimes(1);
      const promptArg = mockComplete.mock.calls[0][0];
      expect(promptArg).toContain('Create a new user');
      expect(promptArg).toContain('POST to users endpoint with valid data');
      expect(promptArg).toContain('User is created, 201 returned');
      expect(promptArg).toContain('/api/users');
      expect(promptArg).toContain('User Management');
    });

    it('includes the classification feature instruction in the prompt', async () => {
      const { layer, mockComplete } = createLayerWithMock(
        JSON.stringify({ classification: 'negative' })
      );

      await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      const promptArg = mockComplete.mock.calls[0][0];
      expect(promptArg).toContain('Classify this API test');
      expect(promptArg).toContain('positive');
      expect(promptArg).toContain('negative');
      expect(promptArg).toContain('rbac');
      expect(promptArg).toContain('security');
      expect(promptArg).toContain('idempotency');
    });

    it('includes the SYSTEM_PREFIX in the prompt', async () => {
      const { layer, mockComplete } = createLayerWithMock(
        JSON.stringify({ classification: 'positive' })
      );

      await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      const promptArg = mockComplete.mock.calls[0][0];
      expect(promptArg).toContain('API test script generation assistant');
    });

    it('handles missing optional fields gracefully', async () => {
      const { layer, mockComplete } = createLayerWithMock(
        JSON.stringify({ classification: 'positive' })
      );

      const result = await layer.classifyTest({
        title: 'Minimal test'
      });

      expect(result).toBe('positive');
      expect(mockComplete).toHaveBeenCalledTimes(1);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // classifyTest — handles JSON in markdown fences
  // ─────────────────────────────────────────────────────────────────────────

  describe('handles varied response formats', () => {
    it('extracts classification from markdown-fenced JSON', async () => {
      const { layer } = createLayerWithMock(
        '```json\n{ "classification": "rbac" }\n```'
      );

      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBe('rbac');
    });

    it('extracts classification from response with extra text', async () => {
      const { layer } = createLayerWithMock(
        'Here is the classification: {"classification": "security"} based on my analysis'
      );

      const result = await layer.classifyTest({
        title: 'Test',
        steps: 'Steps',
        expectedResult: 'Expected',
        endpoint: '/api/test',
        module: 'Module'
      });

      expect(result).toBe('security');
    });
  });
});
