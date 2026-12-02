/**
 * Unit Tests for fixtureResolver.js — AI fixture ID extraction integration
 * ─────────────────────────────────────────────────────────────────────────
 * Feature: ai-heuristic-integration
 * Task: 5.3
 *
 * Validates: Requirements 6.1, 6.3, 6.4, 6.5
 * - When hardcoded patterns find an ID, AI is not invoked
 * - When hardcoded patterns fail and AI is available + enabled, AI is invoked
 * - When AI returns a valid ID, it's used
 * - When AI returns null, the function returns null (falls back to static)
 * - When AI throws, the function returns null gracefully
 * - When aiLayer is not provided, behavior is unchanged
 * - When fixtureDiscovery flag is false, AI is not invoked
 * - Response JSON is truncated to 2000 chars before passing to AI
 */

'use strict';

// Mock fetch globally before requiring the module
const mockFetch = vi.fn();
global.fetch = mockFetch;

// Mock the logger
vi.mock('../utils/logger', () => ({
  info: vi.fn()
}));

const { discoverFixtures } = require('./fixtureResolver');

describe('fixtureResolver — AI fixture ID extraction integration', () => {
  const baseConfig = {
    suites: {
      api: { baseUrl: 'http://localhost:3000/api' },
      fixtures: { userId: 'static-user-123' }
    }
  };

  const bearerToken = 'test-bearer-token';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('when aiLayer is not provided', () => {
    it('returns static fixtures for entities with non-standard response structures', async () => {
      // Response has no recognizable array structure or ID fields
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ result: { nested: { identifier: 'abc-123' } } })
      });

      const result = await discoverFixtures({
        config: baseConfig,
        bearerToken,
        onLog: () => {}
      });

      // Should fall back to static fixtures since no IDs were discovered algorithmically
      expect(result.userId).toBe('static-user-123');
    });
  });

  describe('when aiLayer is provided with fixtureDiscovery enabled', () => {
    let mockAiLayer;

    beforeEach(() => {
      mockAiLayer = {
        featureFlags: { fixtureDiscovery: true },
        extractFixtureId: vi.fn()
      };
    });

    it('does NOT invoke AI when hardcoded patterns successfully extract an ID', async () => {
      // Standard response structure with recognizable ID field
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ data: [{ id: 'found-via-pattern' }] })
      });

      await discoverFixtures({
        config: baseConfig,
        bearerToken,
        aiLayer: mockAiLayer,
        onLog: () => {}
      });

      // AI should not be called because hardcoded patterns succeeded
      expect(mockAiLayer.extractFixtureId).not.toHaveBeenCalled();
    });

    it('invokes AI when all hardcoded patterns are exhausted', async () => {
      // Non-standard response — no arrays, no standard ID fields
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ result: { entity: { identifier: 'ai-found-id' } } })
      });

      mockAiLayer.extractFixtureId.mockResolvedValue('ai-found-id');

      await discoverFixtures({
        config: baseConfig,
        bearerToken,
        aiLayer: mockAiLayer,
        onLog: () => {}
      });

      // AI should have been called for entity types where hardcoded failed
      expect(mockAiLayer.extractFixtureId).toHaveBeenCalled();

      // Verify AI was called with responseBody and entityType
      const firstCall = mockAiLayer.extractFixtureId.mock.calls[0][0];
      expect(firstCall).toHaveProperty('responseBody');
      expect(firstCall).toHaveProperty('entityType');
      expect(firstCall.responseBody.length).toBeLessThanOrEqual(2000);
    });

    it('uses the AI-extracted ID when AI returns a valid string', async () => {
      // Non-standard response
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ wrapped: { ref: 'non-standard-uuid-456' } })
      });

      mockAiLayer.extractFixtureId.mockResolvedValue('non-standard-uuid-456');

      const result = await discoverFixtures({
        config: baseConfig,
        bearerToken,
        aiLayer: mockAiLayer,
        onLog: () => {}
      });

      // At least one entity type should have the AI-extracted ID
      const values = Object.values(result);
      expect(values).toContain('non-standard-uuid-456');
    });

    it('falls back to static fixture when AI returns null', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ irrelevant: 'data' })
      });

      mockAiLayer.extractFixtureId.mockResolvedValue(null);

      const result = await discoverFixtures({
        config: baseConfig,
        bearerToken,
        aiLayer: mockAiLayer,
        onLog: () => {}
      });

      // Should still have the static fixture value
      expect(result.userId).toBe('static-user-123');
    });

    it('falls back gracefully when AI throws an error', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ irrelevant: 'data' })
      });

      mockAiLayer.extractFixtureId.mockRejectedValue(new Error('AI provider timeout'));

      const result = await discoverFixtures({
        config: baseConfig,
        bearerToken,
        aiLayer: mockAiLayer,
        onLog: () => {}
      });

      // Should still have the static fixture value — no crash
      expect(result.userId).toBe('static-user-123');
    });
  });

  describe('when fixtureDiscovery flag is disabled', () => {
    it('does NOT invoke AI even when hardcoded patterns fail', async () => {
      const mockAiLayer = {
        featureFlags: { fixtureDiscovery: false },
        extractFixtureId: vi.fn()
      };

      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ result: { nested: { identifier: 'abc-123' } } })
      });

      await discoverFixtures({
        config: baseConfig,
        bearerToken,
        aiLayer: mockAiLayer,
        onLog: () => {}
      });

      expect(mockAiLayer.extractFixtureId).not.toHaveBeenCalled();
    });
  });

  describe('when aiLayer has no featureFlags', () => {
    it('does NOT invoke AI (safe null check)', async () => {
      const mockAiLayer = {
        featureFlags: null,
        extractFixtureId: vi.fn()
      };

      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ irrelevant: 'data' })
      });

      await discoverFixtures({
        config: baseConfig,
        bearerToken,
        aiLayer: mockAiLayer,
        onLog: () => {}
      });

      expect(mockAiLayer.extractFixtureId).not.toHaveBeenCalled();
    });
  });

  describe('response truncation', () => {
    it('truncates response JSON to 2000 chars before passing to AI', async () => {
      const mockAiLayer = {
        featureFlags: { fixtureDiscovery: true },
        extractFixtureId: vi.fn().mockResolvedValue(null)
      };

      // Create a response body larger than 2000 chars
      const largeBody = { bigField: 'x'.repeat(3000) };
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => largeBody
      });

      await discoverFixtures({
        config: baseConfig,
        bearerToken,
        aiLayer: mockAiLayer,
        onLog: () => {}
      });

      // All calls to extractFixtureId should have responseBody <= 2000 chars
      expect(mockAiLayer.extractFixtureId).toHaveBeenCalled();
      for (const call of mockAiLayer.extractFixtureId.mock.calls) {
        expect(call[0].responseBody.length).toBeLessThanOrEqual(2000);
      }
    });
  });
});
