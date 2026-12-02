/**
 * trafficInterceptor.test.js — Unit tests for TrafficInterceptor
 * ───────────────────────────────────────────────────────────────
 * Validates:
 * - Static asset exclusion by file extension (req 3.3)
 * - Analytics hostname exclusion (req 3.4)
 * - No path-based filtering on /api/ or /rest/ (req 3.5)
 * - Cross-origin capture (req 3.6)
 * - Failed request recording with failure reason (req 3.7)
 * - Full request/response field capture (req 3.2)
 * - Interaction correlation via start/stop (req 3.1)
 *
 * Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7
 */

'use strict';

const {
  createTrafficInterceptor,
  isStaticAsset,
  isExcludedHostname,
  DEFAULT_EXCLUDED_HOSTNAMES
} = require('./trafficInterceptor');

// ─── Mock Playwright Page ────────────────────────────────────────────────────

function createMockPage() {
  const listeners = {};
  return {
    url: () => 'http://localhost:3000/dashboard',
    on(event, handler) {
      if (!listeners[event]) listeners[event] = [];
      listeners[event].push(handler);
    },
    async emit(event, ...args) {
      for (const fn of (listeners[event] || [])) {
        await fn(...args);
      }
    },
    __lastDiscoveryTrigger: null
  };
}

function createMockRequest({ url, method = 'GET', headers = {}, postData = null, failure = null }) {
  const req = {
    url: () => url,
    method: () => method,
    headers: () => headers,
    postData: () => postData,
    failure: () => (failure ? { errorText: failure } : null),
    resourceType: () => 'fetch'
  };
  return req;
}

function createMockResponse(request, { status = 200, headers = {}, body = null } = {}) {
  return {
    request: () => request,
    status: () => status,
    ok: () => status >= 200 && status < 300,
    headers: () => ({ 'content-type': 'application/json', ...headers }),
    allHeaders: async () => ({ 'content-type': 'application/json', ...headers }),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
  };
}

// ─── isStaticAsset helper tests ─────────────────────────────────────────────

describe('isStaticAsset', () => {
  it('excludes .js files', () => {
    expect(isStaticAsset('http://cdn.example.com/bundle.js')).toBe(true);
  });

  it('excludes .css files', () => {
    expect(isStaticAsset('http://example.com/styles/main.css')).toBe(true);
  });

  it('excludes image extensions', () => {
    expect(isStaticAsset('http://example.com/logo.png')).toBe(true);
    expect(isStaticAsset('http://example.com/photo.jpg')).toBe(true);
    expect(isStaticAsset('http://example.com/photo.jpeg')).toBe(true);
    expect(isStaticAsset('http://example.com/icon.gif')).toBe(true);
    expect(isStaticAsset('http://example.com/icon.svg')).toBe(true);
    expect(isStaticAsset('http://example.com/favicon.ico')).toBe(true);
  });

  it('excludes font extensions', () => {
    expect(isStaticAsset('http://example.com/font.woff')).toBe(true);
    expect(isStaticAsset('http://example.com/font.woff2')).toBe(true);
    expect(isStaticAsset('http://example.com/font.ttf')).toBe(true);
    expect(isStaticAsset('http://example.com/font.eot')).toBe(true);
  });

  it('excludes .map files', () => {
    expect(isStaticAsset('http://example.com/bundle.js.map')).toBe(true);
  });

  it('does NOT exclude API paths without static extensions', () => {
    expect(isStaticAsset('http://api.example.com/api/users')).toBe(false);
    expect(isStaticAsset('http://api.example.com/rest/data')).toBe(false);
    expect(isStaticAsset('http://api.example.com/graphql')).toBe(false);
  });

  it('handles URLs with query strings after extension', () => {
    expect(isStaticAsset('http://example.com/img.png?v=123')).toBe(true);
  });

  it('is case-insensitive for extensions', () => {
    expect(isStaticAsset('http://example.com/FILE.PNG')).toBe(true);
    expect(isStaticAsset('http://example.com/style.CSS')).toBe(true);
  });
});

// ─── isExcludedHostname helper tests ────────────────────────────────────────

describe('isExcludedHostname', () => {
  it('excludes google-analytics.com', () => {
    expect(isExcludedHostname('https://google-analytics.com/collect', DEFAULT_EXCLUDED_HOSTNAMES)).toBe(true);
  });

  it('excludes googletagmanager.com', () => {
    expect(isExcludedHostname('https://googletagmanager.com/gtag/js', DEFAULT_EXCLUDED_HOSTNAMES)).toBe(true);
  });

  it('excludes www.facebook.com/tr (pixel)', () => {
    expect(isExcludedHostname('https://www.facebook.com/tr?id=123', DEFAULT_EXCLUDED_HOSTNAMES)).toBe(true);
  });

  it('does NOT exclude www.facebook.com for non-/tr paths', () => {
    expect(isExcludedHostname('https://www.facebook.com/api/data', DEFAULT_EXCLUDED_HOSTNAMES)).toBe(false);
  });

  it('excludes connect.facebook.net', () => {
    expect(isExcludedHostname('https://connect.facebook.net/en_US/fbevents.js', DEFAULT_EXCLUDED_HOSTNAMES)).toBe(true);
  });

  it('excludes hotjar.com', () => {
    expect(isExcludedHostname('https://hotjar.com/tracking', DEFAULT_EXCLUDED_HOSTNAMES)).toBe(true);
  });

  it('excludes sentry.io', () => {
    expect(isExcludedHostname('https://sentry.io/api/12345/envelope/', DEFAULT_EXCLUDED_HOSTNAMES)).toBe(true);
  });

  it('excludes cdn.segment.com', () => {
    expect(isExcludedHostname('https://cdn.segment.com/analytics.js', DEFAULT_EXCLUDED_HOSTNAMES)).toBe(true);
  });

  it('excludes subdomains of excluded hostnames', () => {
    expect(isExcludedHostname('https://sub.google-analytics.com/collect', DEFAULT_EXCLUDED_HOSTNAMES)).toBe(true);
    expect(isExcludedHostname('https://app.sentry.io/events', DEFAULT_EXCLUDED_HOSTNAMES)).toBe(true);
  });

  it('does NOT exclude unrelated hostnames', () => {
    expect(isExcludedHostname('https://api.myapp.com/users', DEFAULT_EXCLUDED_HOSTNAMES)).toBe(false);
    expect(isExcludedHostname('http://localhost:8080/data', DEFAULT_EXCLUDED_HOSTNAMES)).toBe(false);
  });
});

// ─── createTrafficInterceptor tests ─────────────────────────────────────────

describe('createTrafficInterceptor', () => {
  let interceptor;
  let page;

  beforeEach(() => {
    interceptor = createTrafficInterceptor({
      frontendBaseUrl: 'http://localhost:3000'
    });
    page = createMockPage();
    interceptor.attachToPage(page);
  });

  describe('basic capture', () => {
    it('captures a standard API request', async () => {
      const req = createMockRequest({ url: 'http://api.example.com/users', method: 'GET' });
      const res = createMockResponse(req, { status: 200, body: [{ id: 1 }] });

      await page.emit('request', req);
      await page.emit('response', res);

      const calls = interceptor.getAllCalls();
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe('GET');
      expect(calls[0].fullUrl).toBe('http://api.example.com/users');
      expect(calls[0].origin).toBe('http://api.example.com');
      expect(calls[0].path).toBe('/users');
    });

    it('captures POST request with body', async () => {
      const req = createMockRequest({
        url: 'http://api.example.com/users',
        method: 'POST',
        postData: '{"name":"test"}'
      });
      const res = createMockResponse(req, { status: 201, body: { id: 1, name: 'test' } });

      await page.emit('request', req);
      await page.emit('response', res);

      const calls = interceptor.getAllCalls();
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe('POST');
      expect(calls[0].requestBody).toBe('{"name":"test"}');
      expect(calls[0].responseStatus).toBe(201);
      expect(calls[0].responseBody).toEqual({ id: 1, name: 'test' });
    });
  });

  describe('requirement 3.3 — static asset exclusion', () => {
    it('excludes .js files', async () => {
      const req = createMockRequest({ url: 'http://cdn.example.com/app.js' });
      await page.emit('request', req);
      expect(interceptor.getAllCalls()).toHaveLength(0);
    });

    it('excludes .css files', async () => {
      const req = createMockRequest({ url: 'http://cdn.example.com/style.css' });
      await page.emit('request', req);
      expect(interceptor.getAllCalls()).toHaveLength(0);
    });

    it('excludes image files', async () => {
      const req = createMockRequest({ url: 'http://cdn.example.com/logo.png' });
      await page.emit('request', req);
      expect(interceptor.getAllCalls()).toHaveLength(0);
    });
  });

  describe('requirement 3.4 — analytics exclusion', () => {
    it('excludes google-analytics requests', async () => {
      const req = createMockRequest({ url: 'https://google-analytics.com/collect?v=1' });
      await page.emit('request', req);
      expect(interceptor.getAllCalls()).toHaveLength(0);
    });

    it('excludes sentry.io requests', async () => {
      const req = createMockRequest({ url: 'https://sentry.io/api/123/envelope/' });
      await page.emit('request', req);
      expect(interceptor.getAllCalls()).toHaveLength(0);
    });

    it('supports custom excluded hostnames', async () => {
      const custom = createTrafficInterceptor({
        frontendBaseUrl: 'http://localhost:3000',
        excludedHostnames: ['my-tracking.com']
      });
      const customPage = createMockPage();
      custom.attachToPage(customPage);

      const req = createMockRequest({ url: 'https://my-tracking.com/pixel' });
      await customPage.emit('request', req);
      expect(custom.getAllCalls()).toHaveLength(0);
    });
  });

  describe('requirement 3.5 — no path-based filtering', () => {
    it('captures requests WITHOUT /api/ in path', async () => {
      const req = createMockRequest({ url: 'http://backend.example.com/users/123' });
      await page.emit('request', req);
      expect(interceptor.getAllCalls()).toHaveLength(1);
    });

    it('captures requests WITH /api/ in path', async () => {
      const req = createMockRequest({ url: 'http://backend.example.com/api/users/123' });
      await page.emit('request', req);
      expect(interceptor.getAllCalls()).toHaveLength(1);
    });

    it('captures requests with /rest/ in path', async () => {
      const req = createMockRequest({ url: 'http://backend.example.com/rest/v2/items' });
      await page.emit('request', req);
      expect(interceptor.getAllCalls()).toHaveLength(1);
    });

    it('captures requests with arbitrary paths', async () => {
      const req = createMockRequest({ url: 'http://backend.example.com/graphql' });
      await page.emit('request', req);
      expect(interceptor.getAllCalls()).toHaveLength(1);
    });
  });

  describe('requirement 3.6 — cross-origin capture', () => {
    it('captures requests to a different origin', async () => {
      const req = createMockRequest({ url: 'http://other-service.example.com:9090/data' });
      await page.emit('request', req);
      expect(interceptor.getAllCalls()).toHaveLength(1);
      expect(interceptor.getAllCalls()[0].origin).toBe('http://other-service.example.com:9090');
    });

    it('captures requests to multiple different origins', async () => {
      const req1 = createMockRequest({ url: 'http://service-a.com/api/items' });
      const req2 = createMockRequest({ url: 'http://service-b.com/api/orders' });
      await page.emit('request', req1);
      await page.emit('request', req2);
      expect(interceptor.getAllCalls()).toHaveLength(2);
    });
  });

  describe('requirement 3.7 — failed request recording', () => {
    it('records failed requests with failure reason', async () => {
      const req = createMockRequest({
        url: 'http://api.example.com/timeout-endpoint',
        method: 'POST',
        failure: 'net::ERR_CONNECTION_TIMED_OUT'
      });

      await page.emit('request', req);
      await page.emit('requestfailed', req);

      const calls = interceptor.getAllCalls();
      expect(calls).toHaveLength(1);
      expect(calls[0].failure).toBe('net::ERR_CONNECTION_TIMED_OUT');
      expect(calls[0].method).toBe('POST');
      expect(calls[0].fullUrl).toBe('http://api.example.com/timeout-endpoint');
    });

    it('records failure with default reason when no errorText', async () => {
      const req = createMockRequest({
        url: 'http://api.example.com/broken',
        failure: null
      });
      // Override failure() to return null
      req.failure = () => null;

      await page.emit('request', req);
      await page.emit('requestfailed', req);

      const calls = interceptor.getAllCalls();
      expect(calls).toHaveLength(1);
      expect(calls[0].failure).toBe('request_failed');
    });
  });

  describe('requirement 3.2 — captured data completeness', () => {
    it('captures all required fields for a complete request/response cycle', async () => {
      const req = createMockRequest({
        url: 'http://api.example.com/api/identity/admin/auth/login',
        method: 'POST',
        headers: { 'content-type': 'application/json', 'authorization': 'Bearer token123' },
        postData: '{"username":"admin","password":"secret"}'
      });
      const res = createMockResponse(req, {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: { accessToken: 'jwt-token-here' }
      });

      await page.emit('request', req);
      await page.emit('response', res);

      const calls = interceptor.getAllCalls();
      expect(calls).toHaveLength(1);

      const call = calls[0];
      expect(call.id).toBeDefined();
      expect(call.method).toBe('POST');
      expect(call.fullUrl).toBe('http://api.example.com/api/identity/admin/auth/login');
      expect(call.path).toBe('/api/identity/admin/auth/login');
      expect(call.origin).toBe('http://api.example.com');
      expect(call.requestHeaders).toHaveProperty('content-type', 'application/json');
      expect(call.requestBody).toBe('{"username":"admin","password":"secret"}');
      expect(call.responseStatus).toBe(200);
      expect(call.responseHeaders).toHaveProperty('content-type', 'application/json');
      expect(call.responseBody).toEqual({ accessToken: 'jwt-token-here' });
      expect(call.contentType).toBe('application/json');
    });
  });

  describe('interaction correlation', () => {
    it('startInteraction returns an interactionId', () => {
      const id = interceptor.startInteraction({ trigger: 'click submit', pageUrl: '/register' });
      expect(id).toBeDefined();
      expect(typeof id).toBe('string');
      expect(id.length).toBeGreaterThan(0);
    });

    it('tags requests with the active interactionId', async () => {
      const id = interceptor.startInteraction({ trigger: 'submit form' });

      const req = createMockRequest({ url: 'http://api.example.com/register', method: 'POST' });
      await page.emit('request', req);

      const calls = interceptor.getAllCalls();
      expect(calls[0].interactionId).toBe(id);
    });

    it('stopInteraction clears the active interaction', async () => {
      const id = interceptor.startInteraction({ trigger: 'submit form' });
      interceptor.stopInteraction();

      const req = createMockRequest({ url: 'http://api.example.com/data' });
      await page.emit('request', req);

      const calls = interceptor.getAllCalls();
      expect(calls[0].interactionId).toBeNull();
    });

    it('getCallsForInteraction returns only calls for that interaction', async () => {
      // Request before interaction
      const req1 = createMockRequest({ url: 'http://api.example.com/before' });
      await page.emit('request', req1);

      // Start interaction
      const id = interceptor.startInteraction({ trigger: 'click button' });
      const req2 = createMockRequest({ url: 'http://api.example.com/during' });
      await page.emit('request', req2);

      // Stop interaction
      interceptor.stopInteraction();
      const req3 = createMockRequest({ url: 'http://api.example.com/after' });
      await page.emit('request', req3);

      expect(interceptor.getAllCalls()).toHaveLength(3);
      expect(interceptor.getCallsForInteraction(id)).toHaveLength(1);
      expect(interceptor.getCallsForInteraction(id)[0].fullUrl).toBe('http://api.example.com/during');
    });

    it('supports multiple sequential interactions', async () => {
      const id1 = interceptor.startInteraction({ trigger: 'action1' });
      await page.emit('request', createMockRequest({ url: 'http://api.example.com/a' }));
      interceptor.stopInteraction();

      const id2 = interceptor.startInteraction({ trigger: 'action2' });
      await page.emit('request', createMockRequest({ url: 'http://api.example.com/b' }));
      await page.emit('request', createMockRequest({ url: 'http://api.example.com/c' }));
      interceptor.stopInteraction();

      expect(interceptor.getCallsForInteraction(id1)).toHaveLength(1);
      expect(interceptor.getCallsForInteraction(id2)).toHaveLength(2);
    });
  });

  describe('getAllCalls returns copies', () => {
    it('returns a copy of the calls array', async () => {
      const req = createMockRequest({ url: 'http://api.example.com/test' });
      await page.emit('request', req);

      const calls1 = interceptor.getAllCalls();
      const calls2 = interceptor.getAllCalls();
      expect(calls1).not.toBe(calls2);
      expect(calls1).toEqual(calls2);
    });
  });
});
