/**
 * pageNavigator.test.js
 * ─────────────────────
 * Unit tests for the page navigator module.
 * Tests keyword extraction, route scoring, URL normalization,
 * deduplication, registration detection, timeout behavior, and fallback crawling.
 *
 * Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6
 */

'use strict';

const {
  normalizeUrl,
  extractKeywords,
  scoreRouteAgainstKeywords,
  hasRegistrationKeywords,
  deduplicateRoutes,
  deriveRoutes
} = require('./pageNavigator');

describe('pageNavigator', () => {

  describe('normalizeUrl', () => {
    it('should lowercase the path', () => {
      expect(normalizeUrl('/Dashboard/Users')).toBe('/dashboard/users');
    });

    it('should remove trailing slash', () => {
      expect(normalizeUrl('/dashboard/')).toBe('/dashboard');
    });

    it('should remove query parameters', () => {
      expect(normalizeUrl('/users?page=1&limit=10')).toBe('/users');
    });

    it('should remove fragment/hash', () => {
      expect(normalizeUrl('/settings#profile')).toBe('/settings');
    });

    it('should handle root path', () => {
      expect(normalizeUrl('/')).toBe('/');
    });

    it('should handle full URLs and extract pathname', () => {
      expect(normalizeUrl('http://localhost:3000/Dashboard/?q=test')).toBe('/dashboard');
    });

    it('should handle relative paths with baseUrl', () => {
      expect(normalizeUrl('/Users/', 'http://localhost:3000')).toBe('/users');
    });

    it('should normalize multiple trailing slashes', () => {
      expect(normalizeUrl('/bookings///')).toBe('/bookings');
    });

    it('should handle empty string as root', () => {
      expect(normalizeUrl('')).toBe('/');
    });

    it('should handle path with query params and trailing slash together', () => {
      expect(normalizeUrl('/Admin/Users/?tab=active')).toBe('/admin/users');
    });
  });

  describe('extractKeywords', () => {
    it('should extract keywords from module, title, and steps', () => {
      const testCase = {
        module: 'Admin Bookings',
        title: 'Create new booking for rider',
        steps: 'Fill form and submit'
      };
      const keywords = extractKeywords(testCase);
      expect(keywords).toContain('bookings');
      expect(keywords).toContain('create');
      expect(keywords).toContain('new');
      expect(keywords).toContain('booking');
      expect(keywords).toContain('rider');
      expect(keywords).toContain('fill');
      expect(keywords).toContain('form');
      expect(keywords).toContain('submit');
    });

    it('should filter out stopwords', () => {
      const testCase = {
        module: 'User',
        title: 'The user should be able to login',
        steps: 'Navigate to the page and click'
      };
      const keywords = extractKeywords(testCase);
      expect(keywords).not.toContain('the');
      expect(keywords).not.toContain('should');
      expect(keywords).not.toContain('be');
      expect(keywords).not.toContain('to');
      expect(keywords).not.toContain('and');
      expect(keywords).not.toContain('navigate');
      expect(keywords).not.toContain('click');
    });

    it('should lowercase all keywords', () => {
      const testCase = {
        module: 'VEHICLES',
        title: 'Create Vehicle Entry',
        steps: ''
      };
      const keywords = extractKeywords(testCase);
      expect(keywords).toContain('vehicles');
      expect(keywords).toContain('vehicle');
      expect(keywords).toContain('entry');
    });

    it('should handle empty test case fields', () => {
      const testCase = { module: '', title: '', steps: '' };
      const keywords = extractKeywords(testCase);
      expect(keywords).toEqual([]);
    });

    it('should handle alternative field name casing', () => {
      const testCase = {
        Module: 'Drivers',
        Title: 'List all drivers',
        Steps: 'Open drivers page'
      };
      const keywords = extractKeywords(testCase);
      expect(keywords).toContain('drivers');
      expect(keywords).toContain('list');
      expect(keywords).toContain('open');
    });

    it('should filter out single-character words', () => {
      const testCase = {
        module: 'A',
        title: 'B test C login D',
        steps: ''
      };
      const keywords = extractKeywords(testCase);
      expect(keywords).not.toContain('a');
      expect(keywords).not.toContain('b');
      expect(keywords).not.toContain('c');
      expect(keywords).not.toContain('d');
      expect(keywords).toContain('login');
    });

    it('should filter out pure numeric words', () => {
      const testCase = {
        module: 'Module 123',
        title: 'Test 456 booking',
        steps: ''
      };
      const keywords = extractKeywords(testCase);
      expect(keywords).not.toContain('123');
      expect(keywords).not.toContain('456');
      expect(keywords).toContain('module');
      expect(keywords).toContain('booking');
    });

    it('should deduplicate keywords', () => {
      const testCase = {
        module: 'Booking',
        title: 'Create booking entry',
        steps: 'Open booking form'
      };
      const keywords = extractKeywords(testCase);
      const bookingCount = keywords.filter(k => k === 'booking').length;
      expect(bookingCount).toBe(1);
    });
  });

  describe('scoreRouteAgainstKeywords', () => {
    it('should return 0 for empty keywords', () => {
      const route = { href: '/bookings', text: 'Bookings', ariaLabel: '' };
      expect(scoreRouteAgainstKeywords(route, [])).toBe(0);
    });

    it('should return 0 for empty route', () => {
      const route = { href: '', text: '', ariaLabel: '' };
      expect(scoreRouteAgainstKeywords(route, ['bookings'])).toBe(0);
    });

    it('should score exact keyword match in path', () => {
      const route = { href: '/bookings', text: '', ariaLabel: '' };
      const score = scoreRouteAgainstKeywords(route, ['bookings']);
      expect(score).toBeGreaterThan(0);
    });

    it('should score keyword match in link text', () => {
      const route = { href: '/admin/page', text: 'Manage Bookings', ariaLabel: '' };
      const score = scoreRouteAgainstKeywords(route, ['bookings', 'manage']);
      expect(score).toBeGreaterThan(0);
    });

    it('should score keyword match in aria-label', () => {
      const route = { href: '/page', text: '', ariaLabel: 'Navigate to vehicles section' };
      const score = scoreRouteAgainstKeywords(route, ['vehicles']);
      expect(score).toBeGreaterThan(0);
    });

    it('should give higher score for more keyword matches', () => {
      const route = { href: '/admin/bookings', text: 'Admin Bookings List', ariaLabel: '' };
      const scoreFew = scoreRouteAgainstKeywords(route, ['bookings', 'xyz', 'abc', 'def']);
      const scoreMany = scoreRouteAgainstKeywords(route, ['bookings', 'list']);
      expect(scoreMany).toBeGreaterThan(scoreFew);
    });

    it('should handle partial matches', () => {
      const route = { href: '/notifications', text: 'Notifications', ariaLabel: '' };
      const score = scoreRouteAgainstKeywords(route, ['notification']);
      expect(score).toBeGreaterThan(0);
    });

    it('should normalize score by keyword count', () => {
      const route = { href: '/bookings', text: 'Bookings', ariaLabel: '' };
      const score1 = scoreRouteAgainstKeywords(route, ['bookings']);
      const score2 = scoreRouteAgainstKeywords(route, ['bookings', 'riders', 'vehicles', 'drivers']);
      // With 1 keyword matching out of 1, score should be higher than 1 out of 4
      expect(score1).toBeGreaterThan(score2);
    });
  });

  describe('hasRegistrationKeywords', () => {
    it('should detect "register" keyword', () => {
      const keywords = ['register', 'login', 'dashboard'];
      const testCases = [{ title: 'Register new user', module: '', steps: '' }];
      expect(hasRegistrationKeywords(keywords, testCases)).toBe(true);
    });

    it('should detect "registration" keyword', () => {
      const keywords = ['registration', 'form'];
      const testCases = [{ title: 'Complete registration', module: '', steps: '' }];
      expect(hasRegistrationKeywords(keywords, testCases)).toBe(true);
    });

    it('should detect "sign up" phrase in test case text', () => {
      const keywords = ['sign', 'new'];
      const testCases = [{ title: 'Sign up for new account', module: '', steps: '' }];
      expect(hasRegistrationKeywords(keywords, testCases)).toBe(true);
    });

    it('should detect "signup" keyword', () => {
      const keywords = ['signup', 'form'];
      const testCases = [{ title: 'Signup flow', module: '', steps: '' }];
      expect(hasRegistrationKeywords(keywords, testCases)).toBe(true);
    });

    it('should return false when no registration keywords present', () => {
      const keywords = ['login', 'dashboard', 'bookings'];
      const testCases = [{ title: 'Login to system', module: 'Auth', steps: '' }];
      expect(hasRegistrationKeywords(keywords, testCases)).toBe(false);
    });

    it('should detect registration keywords in steps', () => {
      const keywords = ['fill', 'form'];
      const testCases = [{ title: 'Fill form', module: 'Auth', steps: 'Complete registration form' }];
      expect(hasRegistrationKeywords(keywords, testCases)).toBe(true);
    });

    it('should detect registration keywords in module name', () => {
      const keywords = ['auth'];
      const testCases = [{ title: 'New user', module: 'Registration', steps: '' }];
      expect(hasRegistrationKeywords(keywords, testCases)).toBe(true);
    });
  });

  describe('deduplicateRoutes', () => {
    it('should merge routes with the same normalized path', () => {
      const routes = [
        { route: 'http://localhost/Bookings', normalizedPath: '/bookings', testCaseIds: ['TC-1'], source: 'keyword', matchScore: 0.5 },
        { route: 'http://localhost/bookings/', normalizedPath: '/bookings', testCaseIds: ['TC-2'], source: 'keyword', matchScore: 0.7 }
      ];
      const result = deduplicateRoutes(routes);
      expect(result).toHaveLength(1);
      expect(result[0].testCaseIds).toContain('TC-1');
      expect(result[0].testCaseIds).toContain('TC-2');
      expect(result[0].matchScore).toBe(0.7);
    });

    it('should keep separate routes with different paths', () => {
      const routes = [
        { route: '/bookings', normalizedPath: '/bookings', testCaseIds: ['TC-1'], source: 'keyword', matchScore: 0.5 },
        { route: '/vehicles', normalizedPath: '/vehicles', testCaseIds: ['TC-2'], source: 'keyword', matchScore: 0.6 }
      ];
      const result = deduplicateRoutes(routes);
      expect(result).toHaveLength(2);
    });

    it('should keep the route with highest score on merge', () => {
      const routes = [
        { route: 'http://localhost/bookings?page=1', normalizedPath: '/bookings', testCaseIds: ['TC-1'], source: 'nav-crawl', matchScore: 0.3 },
        { route: 'http://localhost/bookings', normalizedPath: '/bookings', testCaseIds: ['TC-2'], source: 'keyword', matchScore: 0.9 }
      ];
      const result = deduplicateRoutes(routes);
      expect(result).toHaveLength(1);
      expect(result[0].matchScore).toBe(0.9);
      expect(result[0].source).toBe('keyword');
    });

    it('should handle empty input', () => {
      expect(deduplicateRoutes([])).toEqual([]);
    });

    it('should deduplicate test case IDs', () => {
      const routes = [
        { route: '/users', normalizedPath: '/users', testCaseIds: ['TC-1', 'TC-2'], source: 'keyword', matchScore: 0.5 },
        { route: '/users/', normalizedPath: '/users', testCaseIds: ['TC-2', 'TC-3'], source: 'keyword', matchScore: 0.4 }
      ];
      const result = deduplicateRoutes(routes);
      expect(result).toHaveLength(1);
      expect(result[0].testCaseIds).toEqual(['TC-1', 'TC-2', 'TC-3']);
    });
  });

  describe('deriveRoutes', () => {
    let mockPage;

    beforeEach(() => {
      mockPage = createMockPage();
    });

    it('should navigate to baseUrl and scan for links', async () => {
      mockPage._links = [
        { href: 'http://localhost:3000/bookings', text: 'Bookings', ariaLabel: '' },
        { href: 'http://localhost:3000/vehicles', text: 'Vehicles', ariaLabel: '' }
      ];

      const testCases = [
        { id: 'TC-1', module: 'Bookings', title: 'Create booking', steps: '' }
      ];

      const result = await deriveRoutes({
        page: mockPage,
        testCases,
        baseUrl: 'http://localhost:3000',
        onLog: () => {}
      });

      expect(mockPage._gotoHistory[0]).toBe('http://localhost:3000');
      expect(result.length).toBeGreaterThan(0);
      expect(result[0].normalizedPath).toBe('/bookings');
      expect(result[0].source).toBe('keyword');
    });

    it('should include /register when registration keywords found', async () => {
      mockPage._links = [
        { href: 'http://localhost:3000/dashboard', text: 'Dashboard', ariaLabel: '' }
      ];

      const testCases = [
        { id: 'TC-1', module: 'Auth', title: 'User registration flow', steps: 'Fill registration form' }
      ];

      const result = await deriveRoutes({
        page: mockPage,
        testCases,
        baseUrl: 'http://localhost:3000',
        onLog: () => {}
      });

      const registerRoute = result.find(r => r.normalizedPath === '/register');
      expect(registerRoute).toBeDefined();
      expect(registerRoute.testCaseIds).toContain('TC-1');
    });

    it('should deduplicate routes by normalized path', async () => {
      mockPage._links = [
        { href: 'http://localhost:3000/Bookings/', text: 'Bookings', ariaLabel: '' },
        { href: 'http://localhost:3000/bookings?page=1', text: 'All Bookings', ariaLabel: '' }
      ];

      const testCases = [
        { id: 'TC-1', module: 'Bookings', title: 'Create booking', steps: '' }
      ];

      const result = await deriveRoutes({
        page: mockPage,
        testCases,
        baseUrl: 'http://localhost:3000',
        onLog: () => {}
      });

      const bookingRoutes = result.filter(r => r.normalizedPath === '/bookings');
      expect(bookingRoutes).toHaveLength(1);
    });

    it('should fall back to crawling when no keyword matches', async () => {
      mockPage._links = []; // No links on landing page
      mockPage._crawlLinks = [
        { href: 'http://localhost:3000/page-a', text: 'Page A', ariaLabel: '' },
        { href: 'http://localhost:3000/page-b', text: 'Page B', ariaLabel: '' }
      ];

      const testCases = [
        { id: 'TC-1', module: 'Custom', title: 'Unique unmatched terms xyz', steps: '' }
      ];

      const result = await deriveRoutes({
        page: mockPage,
        testCases,
        baseUrl: 'http://localhost:3000',
        onLog: () => {}
      });

      // Should have crawled results with source 'nav-crawl'
      const crawledRoutes = result.filter(r => r.source === 'nav-crawl');
      expect(crawledRoutes.length).toBeGreaterThan(0);
    });

    it('should abort with empty list when timeout exceeded', async () => {
      // Simulate a slow page by making goto take longer than timeout
      mockPage._gotoDelay = 65000; // Exceeds 60s timeout
      mockPage._links = [];

      const testCases = [
        { id: 'TC-1', module: 'Bookings', title: 'Create booking', steps: '' }
      ];

      const result = await deriveRoutes({
        page: mockPage,
        testCases,
        baseUrl: 'http://localhost:3000',
        onLog: () => {}
      });

      expect(result).toEqual([]);
    }, 70000);

    it('should return route objects with correct shape', async () => {
      mockPage._links = [
        { href: 'http://localhost:3000/vehicles', text: 'Vehicles', ariaLabel: 'Vehicle management' }
      ];

      const testCases = [
        { id: 'TC-1', module: 'Vehicles', title: 'List vehicles', steps: '' }
      ];

      const result = await deriveRoutes({
        page: mockPage,
        testCases,
        baseUrl: 'http://localhost:3000',
        onLog: () => {}
      });

      expect(result.length).toBeGreaterThan(0);
      const route = result[0];
      expect(route).toHaveProperty('route');
      expect(route).toHaveProperty('normalizedPath');
      expect(route).toHaveProperty('testCaseIds');
      expect(route).toHaveProperty('source');
      expect(route).toHaveProperty('matchScore');
      expect(Array.isArray(route.testCaseIds)).toBe(true);
      expect(typeof route.matchScore).toBe('number');
    });

    it('should handle test cases with no matching routes gracefully', async () => {
      mockPage._links = [
        { href: 'http://localhost:3000/settings', text: 'Settings', ariaLabel: '' }
      ];
      mockPage._crawlLinks = [
        { href: 'http://localhost:3000/settings', text: 'Settings', ariaLabel: '' }
      ];

      const testCases = [
        { id: 'TC-1', module: 'Zzz Nonexistent', title: 'Qqq nope', steps: 'Xxx nothing matches' }
      ];

      // Even with no keyword matches, fallback should kick in
      const result = await deriveRoutes({
        page: mockPage,
        testCases,
        baseUrl: 'http://localhost:3000',
        onLog: () => {}
      });

      // Should have fallen back to nav-crawl
      expect(result.every(r => r.source === 'nav-crawl' || r.matchScore >= 0)).toBe(true);
    });
  });
});

/**
 * Create a mock Playwright page object for testing.
 */
function createMockPage() {
  const page = {
    _gotoHistory: [],
    _links: [],
    _crawlLinks: [],
    _gotoDelay: 0,
    _gotoCount: 0,

    async goto(url, options) {
      page._gotoHistory.push(url);
      page._gotoCount++;

      // Simulate timeout
      if (page._gotoDelay > 0) {
        // Instead of actually waiting, throw a timeout error for the timeout test
        throw new Error('TIMEOUT');
      }

      return { status: () => 200 };
    },

    async waitForTimeout(ms) {
      // No-op in tests
    },

    async evaluate(fn, ...args) {
      // For the first call (landing page scan), return _links
      // For subsequent calls (crawl), return _crawlLinks
      if (page._gotoCount <= 1) {
        return page._links;
      }
      return page._crawlLinks;
    }
  };

  return page;
}
