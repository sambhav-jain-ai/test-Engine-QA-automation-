'use strict';

const { inferMethod, resolvePathParams, parseEndpoints, buildUrl } = require('./endpointParser');

// ─── Tests for existing behavior (no aiLayer) ───────────────────────────────

describe('endpointParser — existing behavior without aiLayer', () => {
  describe('inferMethod()', () => {
    it('returns POST for path-based login rule', () => {
      const result = inferMethod('/api/identity/admin/auth/login', {});
      expect(result).toBe('POST');
    });

    it('returns GET for path-based export rule', () => {
      const result = inferMethod('/api/core/admin/reports/export', {});
      expect(result).toBe('GET');
    });

    it('returns POST when title contains "create"', () => {
      const result = inferMethod('/api/core/admin/users', { title: 'Create a new user' });
      expect(result).toBe('POST');
    });

    it('returns GET as fallback when no keywords match', () => {
      const result = inferMethod('/api/core/admin/something', { title: 'Something happens' });
      expect(result).toBe('GET');
    });

    it('returns the first match when multiple keywords agree', () => {
      const result = inferMethod('/api/core/admin/items', { title: 'Create and add new item' });
      expect(result).toBe('POST');
    });
  });

  describe('resolvePathParams()', () => {
    it('resolves from testData', () => {
      const result = resolvePathParams(
        '/api/users/{userId}',
        { testData: 'userId=abc-123' },
        { suites: { fixtures: {} } },
        {}
      );
      expect(result).toBe('/api/users/abc-123');
    });

    it('resolves from fixtures', () => {
      const result = resolvePathParams(
        '/api/users/{userId}',
        {},
        { suites: { fixtures: { userId: 'fixture-id-42' } } },
        {}
      );
      expect(result).toBe('/api/users/fixture-id-42');
    });

    it('falls back to "1" when nothing matches', () => {
      const result = resolvePathParams(
        '/api/widgets/{widgetId}',
        {},
        { suites: { fixtures: {} } },
        {}
      );
      expect(result).toBe('/api/widgets/1');
    });
  });

  describe('parseEndpoints()', () => {
    it('returns empty for empty endpoints cell', () => {
      const result = parseEndpoints({ endpoints: '' }, {}, {});
      expect(result).toEqual([]);
    });

    it('parses a single endpoint', () => {
      const result = parseEndpoints(
        { endpoints: '/api/identity/admin/auth/login', title: 'Admin login' },
        { suites: { api: { baseUrl: 'http://localhost:8091/api' }, fixtures: {} } },
        {}
      );
      expect(result).toHaveLength(1);
      expect(result[0].method).toBe('POST');
      expect(result[0].rawPath).toBe('/api/identity/admin/auth/login');
    });
  });
});

// ─── Tests for AI integration ────────────────────────────────────────────────

describe('endpointParser — AI integration', () => {
  describe('inferMethod() with aiLayer', () => {
    it('does NOT call AI when path rule matches (high confidence)', async () => {
      const mockAiLayer = {
        featureFlags: { methodInference: true },
        inferMethod: vi.fn()
      };

      const result = inferMethod('/api/identity/admin/auth/login', {}, mockAiLayer);
      // Path rule matched → sync return, no AI call
      expect(result).toBe('POST');
      expect(mockAiLayer.inferMethod).not.toHaveBeenCalled();
    });

    it('does NOT call AI when single keyword match (high confidence)', async () => {
      const mockAiLayer = {
        featureFlags: { methodInference: true },
        inferMethod: vi.fn()
      };

      const result = inferMethod('/api/core/admin/users', { title: 'Create a new user' }, mockAiLayer);
      // Single keyword match → high confidence → no AI call
      expect(result).toBe('POST');
      expect(mockAiLayer.inferMethod).not.toHaveBeenCalled();
    });

    it('calls AI when no keywords match (default GET fallthrough)', async () => {
      const mockAiLayer = {
        featureFlags: { methodInference: true },
        inferMethod: vi.fn().mockResolvedValue('POST')
      };

      const result = inferMethod('/api/core/admin/something', { title: 'Something happens' }, mockAiLayer);
      // No keyword match → low confidence → should be a Promise
      expect(result).toBeInstanceOf(Promise);
      const resolved = await result;
      expect(resolved).toBe('POST');
      expect(mockAiLayer.inferMethod).toHaveBeenCalledWith(
        expect.objectContaining({ endpoint: '/api/core/admin/something' })
      );
    });

    it('calls AI when conflicting keyword hints', async () => {
      const mockAiLayer = {
        featureFlags: { methodInference: true },
        inferMethod: vi.fn().mockResolvedValue('PATCH')
      };

      // "update" → PATCH, "list" → GET — conflicting
      const result = inferMethod('/api/core/items', {
        title: 'Update and list items'
      }, mockAiLayer);

      expect(result).toBeInstanceOf(Promise);
      const resolved = await result;
      expect(resolved).toBe('PATCH');
      expect(mockAiLayer.inferMethod).toHaveBeenCalled();
    });

    it('falls back to algorithmic result when AI returns null', async () => {
      const mockAiLayer = {
        featureFlags: { methodInference: true },
        inferMethod: vi.fn().mockResolvedValue(null)
      };

      const result = inferMethod('/api/core/admin/something', { title: 'Something happens' }, mockAiLayer);
      const resolved = await result;
      expect(resolved).toBe('GET'); // Algorithmic fallback
    });

    it('falls back to algorithmic result when AI throws', async () => {
      const mockAiLayer = {
        featureFlags: { methodInference: true },
        inferMethod: vi.fn().mockRejectedValue(new Error('timeout'))
      };

      const result = inferMethod('/api/core/admin/something', { title: 'Something happens' }, mockAiLayer);
      const resolved = await result;
      expect(resolved).toBe('GET'); // Algorithmic fallback
    });

    it('does NOT call AI when methodInference feature is disabled', () => {
      const mockAiLayer = {
        featureFlags: { methodInference: false },
        inferMethod: vi.fn()
      };

      const result = inferMethod('/api/core/admin/something', { title: 'Something happens' }, mockAiLayer);
      // Feature disabled → sync return of algorithmic result
      expect(result).toBe('GET');
      expect(mockAiLayer.inferMethod).not.toHaveBeenCalled();
    });
  });

  describe('resolvePathParams() with aiLayer', () => {
    it('does NOT call AI when param resolved from testData', async () => {
      const mockAiLayer = {
        featureFlags: { pathResolution: true },
        resolvePathParam: vi.fn()
      };

      const result = resolvePathParams(
        '/api/users/{userId}',
        { testData: 'userId=abc-123' },
        { suites: { fixtures: {} } },
        {},
        mockAiLayer
      );
      // Resolved from testData → sync return, no AI call
      expect(result).toBe('/api/users/abc-123');
      expect(mockAiLayer.resolvePathParam).not.toHaveBeenCalled();
    });

    it('calls AI when param falls back to "1"', async () => {
      const mockAiLayer = {
        featureFlags: { pathResolution: true },
        resolvePathParam: vi.fn().mockResolvedValue('ai-resolved-id-42')
      };

      const result = resolvePathParams(
        '/api/widgets/{widgetId}',
        {},
        { suites: { fixtures: {} } },
        {},
        mockAiLayer
      );

      expect(result).toBeInstanceOf(Promise);
      const resolved = await result;
      expect(resolved).toBe('/api/widgets/ai-resolved-id-42');
      expect(mockAiLayer.resolvePathParam).toHaveBeenCalledWith(
        expect.objectContaining({
          endpoint: '/api/widgets/{widgetId}',
          paramName: 'widgetId'
        })
      );
    });

    it('keeps fallback "1" when AI returns null', async () => {
      const mockAiLayer = {
        featureFlags: { pathResolution: true },
        resolvePathParam: vi.fn().mockResolvedValue(null)
      };

      const result = resolvePathParams(
        '/api/widgets/{widgetId}',
        {},
        { suites: { fixtures: {} } },
        {},
        mockAiLayer
      );

      const resolved = await result;
      expect(resolved).toBe('/api/widgets/1');
    });

    it('keeps fallback "1" when AI throws', async () => {
      const mockAiLayer = {
        featureFlags: { pathResolution: true },
        resolvePathParam: vi.fn().mockRejectedValue(new Error('timeout'))
      };

      const result = resolvePathParams(
        '/api/widgets/{widgetId}',
        {},
        { suites: { fixtures: {} } },
        {},
        mockAiLayer
      );

      const resolved = await result;
      expect(resolved).toBe('/api/widgets/1');
    });

    it('does NOT call AI when pathResolution feature is disabled', () => {
      const mockAiLayer = {
        featureFlags: { pathResolution: false },
        resolvePathParam: vi.fn()
      };

      const result = resolvePathParams(
        '/api/widgets/{widgetId}',
        {},
        { suites: { fixtures: {} } },
        {},
        mockAiLayer
      );

      // Feature disabled → sync return
      expect(result).toBe('/api/widgets/1');
      expect(mockAiLayer.resolvePathParam).not.toHaveBeenCalled();
    });
  });

  describe('parseEndpoints() with aiLayer', () => {
    it('returns a Promise when aiLayer is provided', async () => {
      const mockAiLayer = {
        featureFlags: { methodInference: true, pathResolution: true },
        inferMethod: vi.fn().mockResolvedValue('POST'),
        resolvePathParam: vi.fn()
      };

      const result = parseEndpoints(
        { endpoints: '/api/core/admin/something', title: 'Something happens' },
        { suites: { api: { baseUrl: 'http://localhost:8091/api' }, fixtures: {} } },
        {},
        mockAiLayer
      );

      expect(result).toBeInstanceOf(Promise);
      const resolved = await result;
      expect(resolved).toHaveLength(1);
      expect(resolved[0].method).toBe('POST');
    });

    it('returns sync array when no aiLayer provided', () => {
      const result = parseEndpoints(
        { endpoints: '/api/identity/admin/auth/login', title: 'Admin login' },
        { suites: { api: { baseUrl: 'http://localhost:8091/api' }, fixtures: {} } },
        {}
      );

      // No aiLayer → sync result
      expect(Array.isArray(result)).toBe(true);
      expect(result).toHaveLength(1);
    });
  });
});
