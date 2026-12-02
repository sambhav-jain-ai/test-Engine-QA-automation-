/**
 * apiOriginResolver.test.js — Unit tests for API Origin Resolver
 * ───────────────────────────────────────────────────────────────
 * Validates:
 * - Multi-origin scoring picks the API-heavy origin (req 4.1, 4.2, 4.4)
 * - Analytics origins are excluded (req 4.3)
 * - CDN-heavy origins (>90% static) are excluded (req 4.3)
 * - Single-origin fallback works with qualifying requests (req 4.6)
 * - Single-origin with no JSON/non-GET returns empty (req 4.6)
 * - Tiebreaker picks higher total count (req 4.4)
 * - Empty calls array returns empty apiBase (req 4.7)
 *
 * Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7
 */

'use strict';

const {
  resolveApiOrigin,
  isAnalyticsHostname,
  isStaticContentType,
  isJsonContentType,
  isNonGetMethod
} = require('./apiOriginResolver');

// ─── Test Helpers ────────────────────────────────────────────────────────────

/**
 * Creates a mock network call object matching trafficInterceptor output shape.
 */
function makeCall({ method = 'GET', origin = 'http://api.example.com', path = '/data', contentType = 'application/json', responseStatus = 200 } = {}) {
  return {
    method,
    fullUrl: origin + path,
    path,
    origin,
    responseStatus,
    responseHeaders: { 'content-type': contentType },
    responseBody: null,
    contentType,
    failure: null
  };
}

// ─── Helper function tests ──────────────────────────────────────────────────

describe('isAnalyticsHostname', () => {
  it('identifies google-analytics.com', () => {
    expect(isAnalyticsHostname('google-analytics.com')).toBe(true);
  });

  it('identifies subdomain of analytics hostname', () => {
    expect(isAnalyticsHostname('www.google-analytics.com')).toBe(true);
  });

  it('identifies hotjar.com', () => {
    expect(isAnalyticsHostname('hotjar.com')).toBe(true);
  });

  it('identifies sentry.io', () => {
    expect(isAnalyticsHostname('sentry.io')).toBe(true);
  });

  it('identifies cdn.segment.com', () => {
    expect(isAnalyticsHostname('cdn.segment.com')).toBe(true);
  });

  it('identifies connect.facebook.net', () => {
    expect(isAnalyticsHostname('connect.facebook.net')).toBe(true);
  });

  it('does not flag unrelated hostnames', () => {
    expect(isAnalyticsHostname('api.myapp.com')).toBe(false);
    expect(isAnalyticsHostname('localhost')).toBe(false);
  });
});

describe('isStaticContentType', () => {
  it('matches text/html', () => {
    expect(isStaticContentType('text/html; charset=utf-8')).toBe(true);
  });

  it('matches text/css', () => {
    expect(isStaticContentType('text/css')).toBe(true);
  });

  it('matches application/javascript', () => {
    expect(isStaticContentType('application/javascript')).toBe(true);
  });

  it('matches image types', () => {
    expect(isStaticContentType('image/png')).toBe(true);
    expect(isStaticContentType('image/jpeg')).toBe(true);
    expect(isStaticContentType('image/svg+xml')).toBe(true);
  });

  it('matches font types', () => {
    expect(isStaticContentType('font/woff2')).toBe(true);
    expect(isStaticContentType('font/ttf')).toBe(true);
  });

  it('does not match application/json', () => {
    expect(isStaticContentType('application/json')).toBe(false);
  });

  it('returns false for null', () => {
    expect(isStaticContentType(null)).toBe(false);
  });
});

describe('isJsonContentType', () => {
  it('matches application/json', () => {
    expect(isJsonContentType('application/json')).toBe(true);
  });

  it('matches application/json with charset', () => {
    expect(isJsonContentType('application/json; charset=utf-8')).toBe(true);
  });

  it('does not match text/html', () => {
    expect(isJsonContentType('text/html')).toBe(false);
  });

  it('returns false for null', () => {
    expect(isJsonContentType(null)).toBe(false);
  });
});

describe('isNonGetMethod', () => {
  it('POST is non-GET', () => {
    expect(isNonGetMethod('POST')).toBe(true);
  });

  it('PUT is non-GET', () => {
    expect(isNonGetMethod('PUT')).toBe(true);
  });

  it('PATCH is non-GET', () => {
    expect(isNonGetMethod('PATCH')).toBe(true);
  });

  it('DELETE is non-GET', () => {
    expect(isNonGetMethod('DELETE')).toBe(true);
  });

  it('GET is not non-GET', () => {
    expect(isNonGetMethod('GET')).toBe(false);
  });

  it('HEAD is not non-GET', () => {
    expect(isNonGetMethod('HEAD')).toBe(false);
  });

  it('OPTIONS is not non-GET', () => {
    expect(isNonGetMethod('OPTIONS')).toBe(false);
  });
});

// ─── resolveApiOrigin tests ─────────────────────────────────────────────────

describe('resolveApiOrigin', () => {
  const frontendOrigin = 'http://localhost:3000';

  describe('empty input', () => {
    it('returns empty apiBase for empty calls array', () => {
      const result = resolveApiOrigin([], frontendOrigin);
      expect(result.apiBase).toBe('');
      expect(result.confidence).toBe(0);
      expect(result.reasoning).toBeDefined();
    });

    it('returns empty apiBase for null calls', () => {
      const result = resolveApiOrigin(null, frontendOrigin);
      expect(result.apiBase).toBe('');
      expect(result.confidence).toBe(0);
    });

    it('returns empty apiBase for undefined calls', () => {
      const result = resolveApiOrigin(undefined, frontendOrigin);
      expect(result.apiBase).toBe('');
      expect(result.confidence).toBe(0);
    });
  });

  describe('multi-origin scoring', () => {
    it('picks the origin with more JSON responses and non-GET requests', () => {
      const calls = [
        // API origin: 3 JSON + 2 POST = score 5
        makeCall({ origin: 'http://api.example.com', method: 'POST', path: '/login', contentType: 'application/json' }),
        makeCall({ origin: 'http://api.example.com', method: 'POST', path: '/users', contentType: 'application/json' }),
        makeCall({ origin: 'http://api.example.com', method: 'GET', path: '/profile', contentType: 'application/json' }),
        // Frontend origin: only static content
        makeCall({ origin: 'http://cdn.example.com', method: 'GET', path: '/index.html', contentType: 'text/html' }),
        makeCall({ origin: 'http://cdn.example.com', method: 'GET', path: '/app.js', contentType: 'application/javascript' }),
        makeCall({ origin: 'http://cdn.example.com', method: 'GET', path: '/style.css', contentType: 'text/css' }),
        // Other origin with some JSON but fewer: 1 JSON + 1 POST = score 2
        makeCall({ origin: 'http://other.example.com', method: 'POST', path: '/webhook', contentType: 'application/json' }),
        makeCall({ origin: 'http://other.example.com', method: 'GET', path: '/health', contentType: 'text/plain' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://api.example.com');
      expect(result.confidence).toBeGreaterThan(0);
    });

    it('scores non-GET and JSON independently (a POST returning JSON counts as 2)', () => {
      const calls = [
        // Origin A: 2 POST + 2 JSON (all POSTs are JSON) = score 4
        makeCall({ origin: 'http://a.example.com', method: 'POST', path: '/create', contentType: 'application/json' }),
        makeCall({ origin: 'http://a.example.com', method: 'POST', path: '/update', contentType: 'application/json' }),
        // Origin B: 3 GET JSON = score 3
        makeCall({ origin: 'http://b.example.com', method: 'GET', path: '/data1', contentType: 'application/json' }),
        makeCall({ origin: 'http://b.example.com', method: 'GET', path: '/data2', contentType: 'application/json' }),
        makeCall({ origin: 'http://b.example.com', method: 'GET', path: '/data3', contentType: 'application/json' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://a.example.com');
    });
  });

  describe('analytics origin exclusion', () => {
    it('excludes google-analytics.com even if it has JSON responses', () => {
      const calls = [
        // Analytics with JSON (should still be excluded)
        makeCall({ origin: 'https://google-analytics.com', method: 'POST', path: '/collect', contentType: 'application/json' }),
        makeCall({ origin: 'https://google-analytics.com', method: 'POST', path: '/event', contentType: 'application/json' }),
        makeCall({ origin: 'https://google-analytics.com', method: 'POST', path: '/batch', contentType: 'application/json' }),
        // Real API
        makeCall({ origin: 'http://api.example.com', method: 'POST', path: '/login', contentType: 'application/json' }),
        makeCall({ origin: 'http://api.example.com', method: 'GET', path: '/users', contentType: 'application/json' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://api.example.com');
    });

    it('excludes googletagmanager.com', () => {
      const calls = [
        makeCall({ origin: 'https://googletagmanager.com', method: 'POST', path: '/gtag', contentType: 'application/json' }),
        makeCall({ origin: 'https://googletagmanager.com', method: 'POST', path: '/event', contentType: 'application/json' }),
        makeCall({ origin: 'http://api.example.com', method: 'POST', path: '/data', contentType: 'application/json' }),
        makeCall({ origin: 'http://api.example.com', method: 'GET', path: '/list', contentType: 'application/json' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://api.example.com');
    });

    it('excludes sentry.io', () => {
      const calls = [
        makeCall({ origin: 'https://sentry.io', method: 'POST', path: '/api/123/envelope', contentType: 'application/json' }),
        makeCall({ origin: 'https://sentry.io', method: 'POST', path: '/api/123/store', contentType: 'application/json' }),
        makeCall({ origin: 'http://backend.local:8080', method: 'POST', path: '/api/auth', contentType: 'application/json' }),
        makeCall({ origin: 'http://backend.local:8080', method: 'GET', path: '/api/config', contentType: 'application/json' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://backend.local:8080');
    });

    it('excludes hotjar.com subdomains', () => {
      const calls = [
        makeCall({ origin: 'https://script.hotjar.com', method: 'POST', path: '/track', contentType: 'application/json' }),
        makeCall({ origin: 'https://script.hotjar.com', method: 'POST', path: '/session', contentType: 'application/json' }),
        makeCall({ origin: 'http://api.myapp.com', method: 'PUT', path: '/profile', contentType: 'application/json' }),
        makeCall({ origin: 'http://api.myapp.com', method: 'GET', path: '/user', contentType: 'application/json' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://api.myapp.com');
    });
  });

  describe('CDN-heavy origin exclusion', () => {
    it('excludes an origin where >90% of responses are static content', () => {
      const calls = [
        // CDN origin: 10 static out of 10 = 100% static
        ...Array.from({ length: 10 }, (_, i) =>
          makeCall({ origin: 'http://cdn.example.com', method: 'GET', path: `/asset${i}.html`, contentType: 'text/html' })
        ),
        // API origin: JSON
        makeCall({ origin: 'http://api.example.com', method: 'POST', path: '/login', contentType: 'application/json' }),
        makeCall({ origin: 'http://api.example.com', method: 'GET', path: '/data', contentType: 'application/json' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://api.example.com');
    });

    it('does NOT exclude an origin where ≤90% of responses are static', () => {
      const calls = [
        // Mixed origin: 9 static + 2 JSON = 9/11 ≈ 81.8% static (under 90%)
        ...Array.from({ length: 9 }, (_, i) =>
          makeCall({ origin: 'http://mixed.example.com', method: 'GET', path: `/page${i}`, contentType: 'text/html' })
        ),
        makeCall({ origin: 'http://mixed.example.com', method: 'POST', path: '/api/submit', contentType: 'application/json' }),
        makeCall({ origin: 'http://mixed.example.com', method: 'GET', path: '/api/data', contentType: 'application/json' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://mixed.example.com');
    });

    it('excludes origin at exactly 91% static content', () => {
      const calls = [
        // 91 static + 9 JSON = 91% static (above threshold)
        ...Array.from({ length: 91 }, (_, i) =>
          makeCall({ origin: 'http://mostly-static.com', method: 'GET', path: `/page${i}`, contentType: 'text/html' })
        ),
        ...Array.from({ length: 9 }, (_, i) =>
          makeCall({ origin: 'http://mostly-static.com', method: 'GET', path: `/api${i}`, contentType: 'application/json' })
        ),
        // A clear API origin
        makeCall({ origin: 'http://api.example.com', method: 'POST', path: '/users', contentType: 'application/json' }),
        makeCall({ origin: 'http://api.example.com', method: 'POST', path: '/auth', contentType: 'application/json' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://api.example.com');
    });
  });

  describe('single-origin fallback', () => {
    it('uses single origin if it has at least one JSON response', () => {
      const calls = [
        makeCall({ origin: 'http://myapp.com:8080', method: 'GET', path: '/api/health', contentType: 'application/json' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://myapp.com:8080');
      expect(result.confidence).toBeGreaterThan(0);
    });

    it('uses single origin if it has at least one non-GET request', () => {
      const calls = [
        makeCall({ origin: 'http://myapp.com:8080', method: 'POST', path: '/submit', contentType: 'text/plain' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://myapp.com:8080');
      expect(result.confidence).toBeGreaterThan(0);
    });

    it('returns empty apiBase for single origin with only GET non-JSON requests', () => {
      const calls = [
        makeCall({ origin: 'http://static.site.com', method: 'GET', path: '/page', contentType: 'text/plain' }),
        makeCall({ origin: 'http://static.site.com', method: 'GET', path: '/about', contentType: 'text/plain' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('');
      expect(result.confidence).toBe(0);
    });

    it('single origin with mix of JSON and non-JSON works', () => {
      const calls = [
        makeCall({ origin: 'http://app.local:5000', method: 'GET', path: '/page', contentType: 'text/html' }),
        makeCall({ origin: 'http://app.local:5000', method: 'GET', path: '/api/data', contentType: 'application/json' }),
        makeCall({ origin: 'http://app.local:5000', method: 'POST', path: '/api/submit', contentType: 'application/json' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://app.local:5000');
    });
  });

  describe('tiebreaker — highest total request count', () => {
    it('picks the origin with more total requests when scores are tied', () => {
      const calls = [
        // Origin A: 1 POST + 1 JSON = score 2, total = 2
        makeCall({ origin: 'http://a.example.com', method: 'POST', path: '/login', contentType: 'application/json' }),
        makeCall({ origin: 'http://a.example.com', method: 'GET', path: '/health', contentType: 'text/plain' }),
        // Origin B: 1 POST + 1 JSON = score 2, total = 5
        makeCall({ origin: 'http://b.example.com', method: 'POST', path: '/auth', contentType: 'application/json' }),
        makeCall({ origin: 'http://b.example.com', method: 'GET', path: '/data1', contentType: 'text/plain' }),
        makeCall({ origin: 'http://b.example.com', method: 'GET', path: '/data2', contentType: 'text/plain' }),
        makeCall({ origin: 'http://b.example.com', method: 'GET', path: '/data3', contentType: 'text/plain' }),
        makeCall({ origin: 'http://b.example.com', method: 'GET', path: '/data4', contentType: 'text/plain' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://b.example.com');
    });
  });

  describe('minimum qualification threshold', () => {
    it('does not select an origin with only 1 qualifying request (needs ≥2)', () => {
      const calls = [
        // Origin A: 1 JSON GET = score 1 (below threshold)
        makeCall({ origin: 'http://a.example.com', method: 'GET', path: '/info', contentType: 'application/json' }),
        makeCall({ origin: 'http://a.example.com', method: 'GET', path: '/about', contentType: 'text/plain' }),
        // Origin B: 1 POST non-JSON = score 1 (below threshold)
        makeCall({ origin: 'http://b.example.com', method: 'POST', path: '/hook', contentType: 'text/plain' }),
        makeCall({ origin: 'http://b.example.com', method: 'GET', path: '/page', contentType: 'text/html' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('');
      expect(result.confidence).toBe(0);
    });

    it('selects an origin that meets the threshold of 2', () => {
      const calls = [
        // Origin A: 1 POST JSON = score 2 (exactly at threshold)
        makeCall({ origin: 'http://a.example.com', method: 'POST', path: '/login', contentType: 'application/json' }),
        makeCall({ origin: 'http://a.example.com', method: 'GET', path: '/health', contentType: 'text/plain' }),
        // Origin B: 1 JSON GET = score 1 (below threshold)
        makeCall({ origin: 'http://b.example.com', method: 'GET', path: '/info', contentType: 'application/json' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://a.example.com');
    });
  });

  describe('edge cases', () => {
    it('handles calls with null origin gracefully', () => {
      const calls = [
        { method: 'GET', fullUrl: 'blob:http://localhost/abc', path: null, origin: null, contentType: null, failure: null },
        makeCall({ origin: 'http://api.example.com', method: 'POST', path: '/data', contentType: 'application/json' }),
        makeCall({ origin: 'http://api.example.com', method: 'GET', path: '/list', contentType: 'application/json' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.apiBase).toBe('http://api.example.com');
    });

    it('returns structured result shape', () => {
      const result = resolveApiOrigin([], frontendOrigin);
      expect(result).toHaveProperty('apiBase');
      expect(result).toHaveProperty('confidence');
      expect(result).toHaveProperty('reasoning');
      expect(typeof result.apiBase).toBe('string');
      expect(typeof result.confidence).toBe('number');
      expect(typeof result.reasoning).toBe('string');
    });

    it('confidence is between 0 and 1', () => {
      const calls = [
        makeCall({ origin: 'http://api.example.com', method: 'POST', path: '/a', contentType: 'application/json' }),
        makeCall({ origin: 'http://api.example.com', method: 'POST', path: '/b', contentType: 'application/json' }),
        makeCall({ origin: 'http://api.example.com', method: 'POST', path: '/c', contentType: 'application/json' }),
      ];

      const result = resolveApiOrigin(calls, frontendOrigin);
      expect(result.confidence).toBeGreaterThanOrEqual(0);
      expect(result.confidence).toBeLessThanOrEqual(1);
    });
  });
});
