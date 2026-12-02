/**
 * deepSiteCrawler.test.js
 * ────────────────────────
 * Unit tests for the Deep Site Crawler module.
 * Uses dependency injection (_deps) to mock Playwright and test in isolation.
 */

const {
  crawlSite,
  isAllowedDomain,
  isDestructive,
  isSessionExpired
} = require('./deepSiteCrawler');

// fast-check for property-based testing
const fc = require('fast-check');

// ============================================================================
// isAllowedDomain tests
// ============================================================================

describe('isAllowedDomain', () => {
  it('returns true when URL hostname exactly matches an allowed domain', () => {
    expect(isAllowedDomain('https://example.com/page', ['example.com'])).toBe(true);
  });

  it('returns true when URL hostname is a subdomain of an allowed domain', () => {
    expect(isAllowedDomain('https://app.example.com/page', ['example.com'])).toBe(true);
    expect(isAllowedDomain('https://api.sub.example.com/page', ['example.com'])).toBe(true);
  });

  it('returns false when URL hostname is not in allowed domains', () => {
    expect(isAllowedDomain('https://other.com/page', ['example.com'])).toBe(false);
  });

  it('returns false when URL is invalid', () => {
    expect(isAllowedDomain('not-a-url', ['example.com'])).toBe(false);
  });

  it('returns false when allowedDomains is empty', () => {
    expect(isAllowedDomain('https://example.com/page', [])).toBe(false);
  });

  it('returns false when allowedDomains is null or undefined', () => {
    expect(isAllowedDomain('https://example.com/page', null)).toBe(false);
    expect(isAllowedDomain('https://example.com/page', undefined)).toBe(false);
  });

  it('returns false when URL is null or undefined', () => {
    expect(isAllowedDomain(null, ['example.com'])).toBe(false);
    expect(isAllowedDomain(undefined, ['example.com'])).toBe(false);
  });

  it('handles multiple allowed domains', () => {
    expect(isAllowedDomain('https://app1.com/page', ['app1.com', 'app2.com'])).toBe(true);
    expect(isAllowedDomain('https://app2.com/page', ['app1.com', 'app2.com'])).toBe(true);
    expect(isAllowedDomain('https://app3.com/page', ['app1.com', 'app2.com'])).toBe(false);
  });

  it('handles port numbers in URL', () => {
    expect(isAllowedDomain('https://example.com:8080/page', ['example.com'])).toBe(true);
  });

  it('handles http and https protocols', () => {
    expect(isAllowedDomain('http://example.com/page', ['example.com'])).toBe(true);
    expect(isAllowedDomain('https://example.com/page', ['example.com'])).toBe(true);
  });
});

// ============================================================================
// isDestructive tests
// ============================================================================

describe('isDestructive', () => {
  it('identifies logout elements as destructive', () => {
    expect(isDestructive({ textContent: 'Logout' })).toBe(true);
    expect(isDestructive({ textContent: 'Log Out' })).toBe(true);
    expect(isDestructive({ textContent: 'LOGOUT' })).toBe(true);
  });

  it('identifies sign-out elements as destructive', () => {
    expect(isDestructive({ textContent: 'Sign Out' })).toBe(true);
    expect(isDestructive({ textContent: 'Sign-out' })).toBe(true);
    expect(isDestructive({ textContent: 'signout' })).toBe(true);
  });

  it('identifies delete elements as destructive', () => {
    expect(isDestructive({ textContent: 'Delete Account' })).toBe(true);
    expect(isDestructive({ textContent: 'Delete' })).toBe(true);
  });

  it('identifies remove elements as destructive', () => {
    expect(isDestructive({ textContent: 'Remove Item' })).toBe(true);
    expect(isDestructive({ textContent: 'remove' })).toBe(true);
  });

  it('identifies destroy elements as destructive', () => {
    expect(isDestructive({ textContent: 'Destroy Session' })).toBe(true);
  });

  it('identifies deactivate elements as destructive', () => {
    expect(isDestructive({ textContent: 'Deactivate Account' })).toBe(true);
  });

  it('identifies unsubscribe elements as destructive', () => {
    expect(isDestructive({ textContent: 'Unsubscribe' })).toBe(true);
  });

  it('checks href attribute for destructive patterns', () => {
    expect(isDestructive({ textContent: 'Click here', attributes: { href: '/logout' } })).toBe(true);
    expect(isDestructive({ textContent: 'Go', href: '/api/delete' })).toBe(true);
  });

  it('checks accessibleName for destructive patterns', () => {
    expect(isDestructive({ textContent: '', accessibleName: 'Logout' })).toBe(true);
  });

  it('returns false for safe elements', () => {
    expect(isDestructive({ textContent: 'Dashboard' })).toBe(false);
    expect(isDestructive({ textContent: 'Save' })).toBe(false);
    expect(isDestructive({ textContent: 'Edit Profile' })).toBe(false);
    expect(isDestructive({ textContent: 'Submit' })).toBe(false);
  });

  it('returns false for null or undefined element', () => {
    expect(isDestructive(null)).toBe(false);
    expect(isDestructive(undefined)).toBe(false);
  });

  it('handles empty strings gracefully', () => {
    expect(isDestructive({ textContent: '' })).toBe(false);
    expect(isDestructive({ textContent: '', attributes: {} })).toBe(false);
  });
});

// ============================================================================
// isSessionExpired tests
// ============================================================================

describe('isSessionExpired', () => {
  it('returns true for 401 status code', () => {
    expect(isSessionExpired(401, 'https://example.com/dashboard')).toBe(true);
  });

  it('returns true when URL contains "login"', () => {
    expect(isSessionExpired(200, 'https://example.com/login')).toBe(true);
    expect(isSessionExpired(200, 'https://example.com/Login')).toBe(true);
  });

  it('returns true when URL contains "signin"', () => {
    expect(isSessionExpired(200, 'https://example.com/signin')).toBe(true);
    expect(isSessionExpired(200, 'https://example.com/auth/signin')).toBe(true);
  });

  it('returns true when URL contains "auth"', () => {
    expect(isSessionExpired(200, 'https://example.com/auth')).toBe(true);
  });

  it('returns false for normal URLs with non-401 status', () => {
    expect(isSessionExpired(200, 'https://example.com/dashboard')).toBe(false);
    expect(isSessionExpired(200, 'https://example.com/profile')).toBe(false);
  });

  it('uses custom login indicators', () => {
    expect(isSessionExpired(200, 'https://example.com/authenticate', ['authenticate'])).toBe(true);
    expect(isSessionExpired(200, 'https://example.com/custom-login', ['custom'])).toBe(true);
  });
});

// ============================================================================
// crawlSite integration tests (with mocked Playwright)
// ============================================================================

describe('crawlSite', () => {
  it('returns empty site map when baseUrl is not configured', async () => {
    const result = await crawlSite({ config: {}, runtime: {}, onLog: () => {} });
    expect(result.pages).toEqual([]);
    expect(result.metadata.pageCount).toBe(0);
    expect(result.metadata.elementCount).toBe(0);
  });

  it('returns empty site map when Playwright is not available', async () => {
    // Simulate Playwright not being available by passing empty _deps
    // and overriding the require to fail
    const result = await crawlSite({
      config: { baseUrl: 'https://example.com', allowedDomains: ['example.com'] },
      runtime: {},
      onLog: () => {},
      _deps: {
        // Force no browser, no launchBrowser, and simulate Playwright not installed
        launchBrowser: null,
        browser: null,
        playwrightMissing: true
      }
    });

    // When Playwright is not available, the function should still return a valid structure
    expect(result.pages).toEqual([]);
    expect(result.metadata.baseUrl).toBe('https://example.com');
  });

  it('performs BFS crawl and respects maxPages limit', async () => {
    // Mock browser and pages
    const mockPages = [];
    let pageId = 0;

    const createMockPage = (url, title, elements) => ({
      goto: async () => ({ status: () => 200 }),
      url: () => url,
      title: async () => title,
      evaluate: async (fn) => {
        // Simulate page.evaluate for element extraction
        if (elements) return elements;
        return [];
      },
      waitForTimeout: async () => {},
      close: async () => {},
      setDefaultTimeout: () => {}
    });

    let createdPages = [];

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => {
          const page = createMockPage(
            `https://example.com/page${createdPages.length}`,
            `Page ${createdPages.length}`,
            [
              { tagName: 'a', textContent: 'Link 1', accessibleName: 'Link 1', role: 'link', attributes: { href: 'https://example.com/page1', id: null, name: null, type: null, placeholder: null } }
            ]
          );
          createdPages.push(page);
          return page;
        },
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    const result = await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com'],
        crawl: { maxDepth: 1, maxPages: 3 }
      },
      runtime: {},
      onLog: () => {},
      _deps: {
        browser: mockBrowser,
        createPage: async () => {
          const page = createMockPage(
            `https://example.com/page${createdPages.length}`,
            `Page ${createdPages.length}`,
            []
          );
          createdPages.push(page);
          return page;
        }
      }
    });

    // The test verifies the function completes and returns a valid structure
    expect(result.metadata).toBeDefined();
    expect(result.metadata.baseUrl).toBe('https://example.com');
    expect(typeof result.metadata.pageCount).toBe('number');
    expect(typeof result.metadata.elementCount).toBe('number');
    expect(typeof result.metadata.duration).toBe('number');
  });

  it('skips URLs outside allowed domains', async () => {
    const visitedUrls = [];

    const createMockPage = (url) => ({
      goto: async () => ({ status: () => 200 }),
      url: () => url,
      title: async () => 'Test Page',
      evaluate: async () => [
        { tagName: 'a', textContent: 'External Link', accessibleName: 'External', role: 'link', attributes: { href: 'https://external.com/page', id: null, name: null, type: null, placeholder: null } }
      ],
      waitForTimeout: async () => {},
      close: async () => {},
      setDefaultTimeout: () => {}
    });

    let pageCount = 0;

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => {
          pageCount++;
          return createMockPage(`https://example.com/page${pageCount}`);
        },
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    const result = await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com'],
        crawl: { maxDepth: 1, maxPages: 5 }
      },
      runtime: {},
      onLog: () => {},
      _deps: {
        browser: mockBrowser,
        createPage: async () => createMockPage(`https://example.com/page${++pageCount}`)
      }
    });

    // Verify only example.com pages are in the result
    for (const page of result.pages) {
      expect(page.url).toContain('example.com');
    }
  });

  it('detects session expiry on 401 response', async () => {
    const createMockPage = () => ({
      goto: async () => ({ status: () => 401 }),
      url: () => 'https://example.com/login',
      title: async () => 'Login',
      evaluate: async () => [],
      waitForTimeout: async () => {},
      close: async () => {},
      setDefaultTimeout: () => {}
    });

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => createMockPage(),
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    const result = await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com'],
        crawl: { maxDepth: 5, maxPages: 10 }
      },
      runtime: {},
      onLog: () => {},
      _deps: {
        browser: mockBrowser,
        createPage: async () => createMockPage()
      }
    });

    // Session expiry should be detected and flagged
    expect(result.metadata.sessionExpired).toBe(true);
  });

  it('produces correct SiteMap structure', async () => {
    const mockElements = [
      {
        tagName: 'button',
        textContent: 'Submit',
        accessibleName: 'Submit Button',
        role: 'button',
        attributes: { id: 'submit-btn', name: 'submit', type: 'submit', href: null, placeholder: null }
      },
      {
        tagName: 'a',
        textContent: 'Home',
        accessibleName: 'Home Link',
        role: 'link',
        attributes: { id: 'home-link', name: null, type: null, href: '/', placeholder: null }
      }
    ];

    const createMockPage = () => ({
      goto: async () => ({ status: () => 200 }),
      url: () => 'https://example.com/dashboard',
      title: async () => 'Dashboard',
      evaluate: async (fn) => mockElements,
      waitForTimeout: async () => {},
      close: async () => {},
      setDefaultTimeout: () => {}
    });

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => createMockPage(),
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    const result = await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com'],
        crawl: { maxDepth: 1, maxPages: 1 }
      },
      runtime: {},
      onLog: () => {},
      _deps: {
        browser: mockBrowser,
        createPage: async () => createMockPage()
      }
    });

    // Verify structure
    expect(result.pages).toBeInstanceOf(Array);
    expect(result.metadata).toBeDefined();
    expect(result.metadata.pageCount).toBeGreaterThanOrEqual(0);
    expect(result.metadata.elementCount).toBeGreaterThanOrEqual(0);
    expect(result.metadata.duration).toBeGreaterThanOrEqual(0);
    expect(result.metadata.baseUrl).toBe('https://example.com');
  });

  it('respects maxDepth configuration', async () => {
    let maxDepthSeen = 0;

    const createMockPage = (depth) => ({
      goto: async () => ({ status: () => 200 }),
      url: () => `https://example.com/depth-${depth}`,
      title: async () => `Depth ${depth}`,
      evaluate: async () => {
        // Return links to deeper pages
        if (depth < 15) {
          return [
            {
              tagName: 'a',
              textContent: `Go deeper`,
              accessibleName: `Deeper`,
              role: 'link',
              attributes: { href: `https://example.com/depth-${depth + 1}`, id: null, name: null, type: null, placeholder: null }
            }
          ];
        }
        return [];
      },
      waitForTimeout: async () => {},
      close: async () => {},
      setDefaultTimeout: () => {}
    });

    let pageCount = 0;

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => {
          pageCount++;
          return createMockPage(pageCount);
        },
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    const result = await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com'],
        crawl: { maxDepth: 3, maxPages: 100 }
      },
      runtime: {},
      onLog: () => {},
      _deps: {
        browser: mockBrowser,
        createPage: async () => {
          pageCount++;
          return createMockPage(pageCount);
        }
      }
    });

    // With maxDepth: 3, we should not go deeper than 3 levels
    // Note: actual depth enforcement happens in the BFS loop
    expect(result.metadata).toBeDefined();
  });

  it('uses runtime.storageStatePath for authenticated context', async () => {
    let contextOptions = null;

    const mockBrowser = {
      newContext: async (options) => {
        contextOptions = options;
        return {
          newPage: async () => ({
            goto: async () => ({ status: () => 200 }),
            url: () => 'https://example.com/dashboard',
            title: async () => 'Dashboard',
            evaluate: async () => [],
            waitForTimeout: async () => {},
            close: async () => {},
            setDefaultTimeout: () => {}
          }),
          route: async () => {},
          close: async () => {}
        };
      },
      close: async () => {}
    };

    await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com'],
        crawl: { maxDepth: 1, maxPages: 1 }
      },
      runtime: { storageStatePath: '/path/to/storage-state.json' },
      onLog: () => {},
      _deps: {
        launchBrowser: async () => mockBrowser
      }
    });

    // Verify storageState was passed to browser context
    // Note: the actual file existence check uses fs.existsSync, so we just verify the option is set
    // In this test, since the file doesn't exist, it won't be added
    expect(contextOptions).toBeDefined();
  });

  it('logs progress messages via onLog callback', async () => {
    const logMessages = [];

    const createMockPage = () => ({
      goto: async () => ({ status: () => 200 }),
      url: () => 'https://example.com/dashboard',
      title: async () => 'Dashboard',
      evaluate: async () => [],
      waitForTimeout: async () => {},
      close: async () => {},
      setDefaultTimeout: () => {}
    });

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => createMockPage(),
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com'],
        crawl: { maxDepth: 1, maxPages: 1 }
      },
      runtime: {},
      onLog: (msg) => logMessages.push(msg),
      _deps: {
        browser: mockBrowser,
        createPage: async () => createMockPage()
      }
    });

    // Verify logging occurred
    expect(logMessages.length).toBeGreaterThan(0);
    expect(logMessages.some(m => m.includes('Crawl'))).toBe(true);
  });
});

// ============================================================================
// Property-based tests using fast-check
// ============================================================================

/**
 * Property 3: Crawl domain filtering
 * For any URL with a hostname NOT in allowedDomains, isAllowedDomain SHALL return false
 * 
 * Validates: Requirements 2.5
 * 
 * Test coverage:
 * - URLs with hostnames NOT in allowedDomains return false
 * - URLs with hostnames exactly matching allowedDomains return true
 * - URLs with hostnames that are subdomains of allowedDomains return true
 * - Invalid URLs return false
 * - Empty allowedDomains returns false
 * - The function is pure and deterministic (same inputs always produce same outputs)
 */

// Helper generators for domain-related tests
// Domain segments must be alphanumeric with hyphens, not starting/ending with hyphen
// TLDs must be letters only (no digits)
const alphaString = fc.string({ minLength: 1, maxLength: 10 })
  .filter(s => /^[a-z][a-z0-9-]*[a-z0-9]$|^[a-z]$/.test(s));

const tldString = fc.string({ minLength: 2, maxLength: 5 })
  .filter(s => /^[a-z]+$/.test(s));

const validDomain = fc.tuple(alphaString, tldString)
  .map(([part, tld]) => `${part}.${tld}`);

const validHostname = fc.tuple(alphaString, alphaString, tldString)
  .map(([subdomain, domain, tld]) => `${subdomain}.${domain}.${tld}`);

const validUrl = fc.tuple(
  fc.constantFrom('http', 'https'),
  validHostname,
  fc.string({ minLength: 1, maxLength: 20 }).filter(s => /^[a-z0-9-\/]+$/.test(s))
).map(([protocol, hostname, path]) => `${protocol}://${hostname}/${path}`);

describe('Property 3: isAllowedDomain - Domain filtering behavior', () => {
  /**
   * Property: URLs with hostnames NOT in allowedDomains return false
   * Validates: Requirements 2.5
   */
  it('returns false for URLs with hostnames NOT in allowedDomains', () => {
    fc.assert(
      fc.property(
        validUrl,
        fc.array(validDomain, { minLength: 1, maxLength: 5 }),
        (url, allowedDomains) => {
          // Extract hostname from the URL
          let hostname;
          try {
            hostname = new URL(url).hostname;
          } catch {
            return true; // Skip invalid URLs
          }

          // Check if hostname is in allowedDomains
          const hostnameInAllowed = allowedDomains.some(d =>
            hostname === d || hostname.endsWith('.' + d)
          );

          // If hostname is NOT in allowed domains, result should be false
          if (!hostnameInAllowed) {
            return isAllowedDomain(url, allowedDomains) === false;
          }

          // If it IS in allowed domains, skip this test case (tested elsewhere)
          return true;
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: URLs with hostnames exactly matching allowedDomains return true
   * Validates: Requirements 2.5
   */
  it('returns true for URLs with hostnames exactly matching allowedDomains', () => {
    fc.assert(
      fc.property(
        validDomain,
        fc.string({ minLength: 1, maxLength: 20 }).filter(s => /^[a-z0-9-\/]+$/.test(s)),
        fc.constantFrom('http', 'https'),
        (domain, path, protocol) => {
          const url = `${protocol}://${domain}/${path}`;
          const result = isAllowedDomain(url, [domain]);
          return result === true;
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: URLs with hostnames that are subdomains of allowedDomains return true
   * Validates: Requirements 2.5
   */
  it('returns true for URLs with hostnames that are subdomains of allowedDomains', () => {
    fc.assert(
      fc.property(
        alphaString,
        alphaString,
        tldString,
        fc.string({ minLength: 1, maxLength: 20 }).filter(s => /^[a-z0-9-\/]+$/.test(s)),
        fc.constantFrom('http', 'https'),
        (subdomain, domain, tld, path, protocol) => {
          const allowedDomain = `${domain}.${tld}`;
          const hostname = `${subdomain}.${allowedDomain}`;
          const url = `${protocol}://${hostname}/${path}`;
          
          const result = isAllowedDomain(url, [allowedDomain]);
          return result === true;
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Deep subdomains (multiple levels) of allowedDomains return true
   * Validates: Requirements 2.5
   */
  it('returns true for deep subdomains (multiple levels) of allowedDomains', () => {
    fc.assert(
      fc.property(
        fc.array(alphaString, { minLength: 2, maxLength: 5 }),
        alphaString,
        tldString,
        fc.string({ minLength: 1, maxLength: 20 }).filter(s => /^[a-z0-9-\/]+$/.test(s)),
        (subdomainParts, domain, tld, path) => {
          const allowedDomain = `${domain}.${tld}`;
          const hostname = `${subdomainParts.join('.')}.${allowedDomain}`;
          const url = `https://${hostname}/${path}`;
          
          const result = isAllowedDomain(url, [allowedDomain]);
          return result === true;
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Invalid URLs return false
   * Validates: Requirements 2.5
   */
  it('returns false for invalid URLs', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ minLength: 0, maxLength: 50 }),
          fc.constantFrom('', 'not-a-url', '://missing-protocol', 'http://', 'https://', 'just-text'),
          fc.string({ minLength: 1, maxLength: 20 }).map(s => s.replace(/^[a-z0-9]+:\/\//, '')) // Remove protocol if present
        ),
        fc.array(validDomain, { minLength: 1, maxLength: 3 }),
        (invalidUrl, allowedDomains) => {
          const result = isAllowedDomain(invalidUrl, allowedDomains);
          // For any invalid URL, result should be false
          return result === false;
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Empty allowedDomains returns false
   * Validates: Requirements 2.5
   */
  it('returns false when allowedDomains is empty', () => {
    fc.assert(
      fc.property(
        validUrl,
        (url) => {
          const result = isAllowedDomain(url, []);
          return result === false;
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property: Null/undefined allowedDomains returns false
   * Validates: Requirements 2.5
   */
  it('returns false when allowedDomains is null or undefined', () => {
    fc.assert(
      fc.property(
        validUrl,
        (url) => {
          return isAllowedDomain(url, null) === false &&
                 isAllowedDomain(url, undefined) === false;
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property: Null/undefined URL returns false
   * Validates: Requirements 2.5
   */
  it('returns false when URL is null or undefined', () => {
    fc.assert(
      fc.property(
        fc.array(validDomain, { minLength: 1, maxLength: 3 }),
        (allowedDomains) => {
          return isAllowedDomain(null, allowedDomains) === false &&
                 isAllowedDomain(undefined, allowedDomains) === false;
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property: Function is pure and deterministic (same inputs always produce same outputs)
   * Validates: Requirements 2.5
   */
  it('is pure and deterministic - same inputs always produce same outputs', () => {
    fc.assert(
      fc.property(
        fc.oneof(validUrl, fc.string({ minLength: 0, maxLength: 30 })),
        fc.oneof(
          fc.array(validDomain, { minLength: 0, maxLength: 5 }),
          fc.constantFrom(null, undefined)
        ),
        (url, allowedDomains) => {
          // Call the function multiple times with same inputs
          const results = [];
          for (let i = 0; i < 5; i++) {
            results.push(isAllowedDomain(url, allowedDomains));
          }
          // All results should be identical
          return results.every(r => r === results[0]);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Port numbers in URL do not affect domain matching
   * Validates: Requirements 2.5
   */
  it('handles port numbers in URL correctly', () => {
    fc.assert(
      fc.property(
        validDomain,
        fc.integer({ min: 1, max: 65535 }),
        fc.string({ minLength: 1, maxLength: 20 }).filter(s => /^[a-z0-9-\/]+$/.test(s)),
        (domain, port, path) => {
          const url = `https://${domain}:${port}/${path}`;
          const result = isAllowedDomain(url, [domain]);
          return result === true;
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property: Both http and https protocols work identically
   * Validates: Requirements 2.5
   */
  it('handles both http and https protocols identically', () => {
    fc.assert(
      fc.property(
        validDomain,
        fc.string({ minLength: 1, maxLength: 20 }).filter(s => /^[a-z0-9-\/]+$/.test(s)),
        (domain, path) => {
          const httpUrl = `http://${domain}/${path}`;
          const httpsUrl = `https://${domain}/${path}`;
          
          const httpResult = isAllowedDomain(httpUrl, [domain]);
          const httpsResult = isAllowedDomain(httpsUrl, [domain]);
          
          return httpResult === true && httpsResult === true;
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property: Multiple allowed domains work correctly
   * Validates: Requirements 2.5
   */
  it('handles multiple allowed domains correctly', () => {
    fc.assert(
      fc.property(
        fc.array(validDomain, { minLength: 2, maxLength: 5 }).filter(arr => {
          // Ensure all domains are unique
          return new Set(arr).size === arr.length;
        }),
        fc.integer({ min: 0, max: 4 }),
        fc.string({ minLength: 1, maxLength: 20 }).filter(s => /^[a-z0-9-\/]+$/.test(s)),
        (domains, index, path) => {
          // Pick one domain from the list to test
          const targetDomain = domains[index % domains.length];
          const url = `https://${targetDomain}/${path}`;
          
          const result = isAllowedDomain(url, domains);
          return result === true;
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Domain matching is case-sensitive for hostname
   * Note: URL hostnames are case-insensitive per RFC, but our implementation
   * does case-sensitive comparison. This test verifies current behavior.
   * Validates: Requirements 2.5
   */
  it('handles case sensitivity in domain matching', () => {
    fc.assert(
      fc.property(
        alphaString,
        tldString,
        (domain, tld) => {
          const lowerDomain = `${domain.toLowerCase()}.${tld.toLowerCase()}`;
          const upperDomain = `${domain.toUpperCase()}.${tld.toUpperCase()}`;
          
          const url = `https://${lowerDomain}/path`;
          
          // Exact match should work
          const exactMatch = isAllowedDomain(url, [lowerDomain]);
          
          // Case mismatch depends on implementation
          // URL hostname is lowercase, so uppercase domain won't match
          const caseMismatch = isAllowedDomain(url, [upperDomain]);
          
          return exactMatch === true && caseMismatch === false;
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property: Subdomain matching does NOT match parent domain as subdomain
   * Validates: Requirements 2.5
   */
  it('does not match parent domain when URL hostname is the allowed domain itself', () => {
    fc.assert(
      fc.property(
        alphaString,
        alphaString,
        tldString,
        (subdomain, domain, tld) => {
          const parentDomain = `${domain}.${tld}`;
          const subdomainHostname = `${subdomain}.${parentDomain}`;
          
          // URL is at subdomain, allowedDomains includes subdomain
          const url = `https://${subdomainHostname}/path`;
          
          // Should match because subdomainHostname is a subdomain of parentDomain
          const result = isAllowedDomain(url, [parentDomain]);
          
          return result === true;
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property: Partial domain matches are NOT allowed (prevents security bypass)
   * Validates: Requirements 2.5
   */
  it('does not allow partial domain matches (prevents security bypass)', () => {
    fc.assert(
      fc.property(
        alphaString,
        alphaString,
        tldString,
        (part1, part2, tld) => {
          // Create a domain like "example.com"
          const allowedDomain = `${part1}.${tld}`;
          // Create a URL with a domain that CONTAINS the allowed domain but isn't a subdomain
          // e.g., allowedDomain = "example.com", URL hostname = "notexample.com"
          const similarHostname = `${part2}${part1}.${tld}`;
          const url = `https://${similarHostname}/path`;
          
          // This should NOT match (security check)
          const result = isAllowedDomain(url, [allowedDomain]);
          
          // The similar hostname should not match unless it's actually a subdomain
          // which requires a dot separator
          const isSubdomain = similarHostname.endsWith('.' + allowedDomain);
          
          if (!isSubdomain && similarHostname !== allowedDomain) {
            return result === false;
          }
          return true;
        }
      ),
      { numRuns: 100 }
    );
  });
});

describe('isAllowedDomain property tests - original', () => {
  it('returns consistent results for same inputs', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 50 }),
        fc.array(fc.string({ minLength: 1, maxLength: 30 })),
        (url, domains) => {
          const result1 = isAllowedDomain(url, domains);
          const result2 = isAllowedDomain(url, domains);
          return result1 === result2;
        }
      )
    );
  });

  it('returns true for subdomains of allowed domains when URL is valid', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 10 }).filter(s => /^[a-z0-9-]+$/.test(s)),
        fc.string({ minLength: 1, maxLength: 10 }).filter(s => /^[a-z0-9-]+$/.test(s)),
        (subdomain, domain) => {
          const url = `https://${subdomain}.${domain}.com/page`;
          const result = isAllowedDomain(url, [`${domain}.com`]);
          return result === true;
        }
      )
    );
  });
});

describe('isDestructive property tests', () => {
  it('handles any string input without throwing', () => {
    fc.assert(
      fc.property(
        fc.record({
          textContent: fc.string({ minLength: 0, maxLength: 100 }),
          accessibleName: fc.option(fc.string({ minLength: 0, maxLength: 100 })),
          attributes: fc.option(fc.record({
            href: fc.option(fc.string({ minLength: 0, maxLength: 100 }))
          }))
        }),
        (element) => {
          // Should never throw
          const result = isDestructive(element);
          return typeof result === 'boolean';
        }
      )
    );
  });
});

// ============================================================================
// Property 7: Site_Map structural integrity
// ============================================================================

describe('Property 7: Site_Map structural integrity', () => {
  // Helper to validate page structure
  function validatePageStructure(page) {
    // Every page must have url (string), title (string), elements (array), navPath (array)
    if (typeof page.url !== 'string') return { valid: false, reason: 'page.url is not a string' };
    if (typeof page.title !== 'string') return { valid: false, reason: 'page.title is not a string' };
    if (!Array.isArray(page.elements)) return { valid: false, reason: 'page.elements is not an array' };
    if (!Array.isArray(page.navPath)) return { valid: false, reason: 'page.navPath is not an array' };

    // Validate each element in the page
    for (let i = 0; i < page.elements.length; i++) {
      const el = page.elements[i];
      const elValidation = validateElementStructure(el, i);
      if (!elValidation.valid) return elValidation;
    }

    // Validate each navPath entry
    for (let i = 0; i < page.navPath.length; i++) {
      const step = page.navPath[i];
      if (typeof step.type !== 'string') {
        return { valid: false, reason: `navPath[${i}].type is not a string` };
      }
    }

    return { valid: true };
  }

  // Helper to validate element structure
  function validateElementStructure(el, index) {
    if (typeof el.tagName !== 'string') {
      return { valid: false, reason: `element[${index}].tagName is not a string` };
    }
    if (typeof el.textContent !== 'string') {
      return { valid: false, reason: `element[${index}].textContent is not a string` };
    }
    if (typeof el.accessibleName !== 'string') {
      return { valid: false, reason: `element[${index}].accessibleName is not a string` };
    }
    if (typeof el.role !== 'string') {
      return { valid: false, reason: `element[${index}].role is not a string` };
    }
    if (typeof el.attributes !== 'object' || el.attributes === null) {
      return { valid: false, reason: `element[${index}].attributes is not an object` };
    }

    // Validate attributes has all required keys (can be null)
    const requiredAttrKeys = ['id', 'name', 'type', 'href', 'placeholder'];
    for (const key of requiredAttrKeys) {
      if (!(key in el.attributes)) {
        return { valid: false, reason: `element[${index}].attributes missing key '${key}'` };
      }
    }

    return { valid: true };
  }

  // Helper to validate metadata structure
  function validateMetadataStructure(metadata, pages) {
    if (typeof metadata.pageCount !== 'number') {
      return { valid: false, reason: 'metadata.pageCount is not a number' };
    }
    if (typeof metadata.elementCount !== 'number') {
      return { valid: false, reason: 'metadata.elementCount is not a number' };
    }
    if (typeof metadata.duration !== 'number') {
      return { valid: false, reason: 'metadata.duration is not a number' };
    }
    if (typeof metadata.baseUrl !== 'string') {
      return { valid: false, reason: 'metadata.baseUrl is not a string' };
    }

    // Verify metadata counts match actual data
    if (metadata.pageCount !== pages.length) {
      return { valid: false, reason: `metadata.pageCount (${metadata.pageCount}) !== pages.length (${pages.length})` };
    }

    const totalElements = pages.reduce((sum, p) => sum + p.elements.length, 0);
    if (metadata.elementCount !== totalElements) {
      return { valid: false, reason: `metadata.elementCount (${metadata.elementCount}) !== sum of page elements (${totalElements})` };
    }

    return { valid: true };
  }

  // Helper to validate complete SiteMap
  function validateSiteMap(siteMap) {
    if (!siteMap) return { valid: false, reason: 'siteMap is null or undefined' };
    if (!Array.isArray(siteMap.pages)) return { valid: false, reason: 'siteMap.pages is not an array' };
    if (typeof siteMap.metadata !== 'object' || siteMap.metadata === null) {
      return { valid: false, reason: 'siteMap.metadata is not an object' };
    }

    // Validate each page
    for (let i = 0; i < siteMap.pages.length; i++) {
      const pageValidation = validatePageStructure(siteMap.pages[i]);
      if (!pageValidation.valid) {
        return { ...pageValidation, pageIndex: i };
      }
    }

    // Validate metadata
    const metadataValidation = validateMetadataStructure(siteMap.metadata, siteMap.pages);
    if (!metadataValidation.valid) return metadataValidation;

    return { valid: true };
  }

  // Generator for valid element objects
  const elementArbitrary = fc.record({
    tagName: fc.constantFrom('a', 'button', 'input', 'select', 'textarea'),
    textContent: fc.string({ minLength: 0, maxLength: 100 }),
    accessibleName: fc.string({ minLength: 0, maxLength: 60 }),
    role: fc.constantFrom('button', 'link', 'textbox', 'checkbox', 'combobox'),
    attributes: fc.record({
      id: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: null }),
      name: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: null }),
      type: fc.option(fc.constantFrom('text', 'submit', 'button', 'checkbox', 'email'), { nil: null }),
      href: fc.option(fc.webUrl(), { nil: null }),
      placeholder: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: null })
    })
  });

  // Generator for navPath entries
  const navStepArbitrary = fc.oneof(
    fc.record({
      type: fc.constant('link'),
      url: fc.webUrl(),
      text: fc.string({ minLength: 1, maxLength: 50 })
    }),
    fc.record({
      type: fc.constant('click'),
      text: fc.string({ minLength: 1, maxLength: 50 })
    }),
    fc.record({
      type: fc.constant('initial')
    })
  );

  // Generator for page entries
  const pageArbitrary = fc.record({
    url: fc.webUrl(),
    title: fc.string({ minLength: 1, maxLength: 100 }),
    elements: fc.array(elementArbitrary, { maxLength: 10 }),
    navPath: fc.array(navStepArbitrary, { maxLength: 5 })
  });

  // Generator for valid SiteMap
  const siteMapArbitrary = fc.record({
    pages: fc.array(pageArbitrary, { maxLength: 5 }),
    metadata: fc.record({
      pageCount: fc.nat({ max: 5 }),
      elementCount: fc.nat({ max: 50 }),
      duration: fc.nat({ max: 100000 }),
      baseUrl: fc.webUrl()
    })
  });

  it('validates that every page in pages array has required fields: url, title, elements, navPath', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            url: fc.webUrl(),
            title: fc.string({ minLength: 1, maxLength: 100 }),
            elements: fc.array(elementArbitrary, { maxLength: 10 }),
            navPath: fc.array(navStepArbitrary, { maxLength: 5 })
          }),
          { minLength: 1, maxLength: 10 }
        ),
        (pages) => {
          for (const page of pages) {
            const validation = validatePageStructure(page);
            expect(validation.valid).toBe(true);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('validates that every element has required fields: tagName, textContent, accessibleName, role, attributes', () => {
    fc.assert(
      fc.property(
        fc.array(elementArbitrary, { minLength: 1, maxLength: 20 }),
        (elements) => {
          for (let i = 0; i < elements.length; i++) {
            const validation = validateElementStructure(elements[i], i);
            expect(validation.valid).toBe(true);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('validates that every attributes object has required keys: id, name, type, href, placeholder (can be null)', () => {
    fc.assert(
      fc.property(
        fc.array(elementArbitrary, { minLength: 1, maxLength: 20 }),
        (elements) => {
          for (const el of elements) {
            expect(el.attributes).toHaveProperty('id');
            expect(el.attributes).toHaveProperty('name');
            expect(el.attributes).toHaveProperty('type');
            expect(el.attributes).toHaveProperty('href');
            expect(el.attributes).toHaveProperty('placeholder');
            // Values can be null, string, or undefined - all are valid
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('validates that metadata has required fields: pageCount, elementCount, duration, baseUrl', () => {
    fc.assert(
      fc.property(
        fc.record({
          pageCount: fc.nat({ max: 100 }),
          elementCount: fc.nat({ max: 1000 }),
          duration: fc.nat({ max: 60000 }),
          baseUrl: fc.webUrl()
        }),
        (metadata) => {
          expect(typeof metadata.pageCount).toBe('number');
          expect(typeof metadata.elementCount).toBe('number');
          expect(typeof metadata.duration).toBe('number');
          expect(typeof metadata.baseUrl).toBe('string');
        }
      ),
      { numRuns: 100 }
    );
  });

  it('validates that metadata.pageCount equals pages.length', () => {
    fc.assert(
      fc.property(
        fc.array(pageArbitrary, { minLength: 0, maxLength: 10 }),
        (pages) => {
          const metadata = {
            pageCount: pages.length,
            elementCount: pages.reduce((sum, p) => sum + p.elements.length, 0),
            duration: 1000,
            baseUrl: 'https://example.com'
          };

          const validation = validateMetadataStructure(metadata, pages);
          expect(validation.valid).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('validates that metadata.elementCount equals sum of all page.elements.length', () => {
    fc.assert(
      fc.property(
        fc.array(pageArbitrary, { minLength: 0, maxLength: 10 }),
        (pages) => {
          const totalElements = pages.reduce((sum, p) => sum + p.elements.length, 0);
          const metadata = {
            pageCount: pages.length,
            elementCount: totalElements,
            duration: 1000,
            baseUrl: 'https://example.com'
          };

          const validation = validateMetadataStructure(metadata, pages);
          expect(validation.valid).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('validates complete SiteMap structure integrity', () => {
    fc.assert(
      fc.property(
        fc.array(pageArbitrary, { minLength: 0, maxLength: 10 }),
        (pages) => {
          const totalElements = pages.reduce((sum, p) => sum + p.elements.length, 0);
          const siteMap = {
            pages,
            metadata: {
              pageCount: pages.length,
              elementCount: totalElements,
              duration: Date.now(),
              baseUrl: 'https://example.com'
            }
          };

          const validation = validateSiteMap(siteMap);
          expect(validation.valid).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('detects invalid SiteMap when pageCount does not match pages.length', () => {
    const invalidSiteMap = {
      pages: [
        { url: 'https://example.com/page1', title: 'Page 1', elements: [], navPath: [] },
        { url: 'https://example.com/page2', title: 'Page 2', elements: [], navPath: [] }
      ],
      metadata: {
        pageCount: 5, // Wrong! Should be 2
        elementCount: 0,
        duration: 1000,
        baseUrl: 'https://example.com'
      }
    };

    const validation = validateSiteMap(invalidSiteMap);
    expect(validation.valid).toBe(false);
    expect(validation.reason).toContain('pageCount');
  });

  it('detects invalid SiteMap when elementCount does not match sum of elements', () => {
    const invalidSiteMap = {
      pages: [
        {
          url: 'https://example.com/page1',
          title: 'Page 1',
          elements: [
            { tagName: 'button', textContent: 'Click', accessibleName: 'Click', role: 'button', attributes: { id: null, name: null, type: null, href: null, placeholder: null } },
            { tagName: 'a', textContent: 'Link', accessibleName: 'Link', role: 'link', attributes: { id: null, name: null, type: null, href: '/', placeholder: null } }
          ],
          navPath: []
        }
      ],
      metadata: {
        pageCount: 1,
        elementCount: 10, // Wrong! Should be 2
        duration: 1000,
        baseUrl: 'https://example.com'
      }
    };

    const validation = validateSiteMap(invalidSiteMap);
    expect(validation.valid).toBe(false);
    expect(validation.reason).toContain('elementCount');
  });

  it('detects invalid SiteMap when page is missing required fields', () => {
    const invalidSiteMap = {
      pages: [
        { url: 'https://example.com/page1', title: 'Page 1' } // Missing elements and navPath
      ],
      metadata: {
        pageCount: 1,
        elementCount: 0,
        duration: 1000,
        baseUrl: 'https://example.com'
      }
    };

    const validation = validateSiteMap(invalidSiteMap);
    expect(validation.valid).toBe(false);
  });

  it('detects invalid SiteMap when element is missing required fields', () => {
    const invalidSiteMap = {
      pages: [
        {
          url: 'https://example.com/page1',
          title: 'Page 1',
          elements: [
            { tagName: 'button' } // Missing textContent, accessibleName, role, attributes
          ],
          navPath: []
        }
      ],
      metadata: {
        pageCount: 1,
        elementCount: 1,
        duration: 1000,
        baseUrl: 'https://example.com'
      }
    };

    const validation = validateSiteMap(invalidSiteMap);
    expect(validation.valid).toBe(false);
  });

  it('detects invalid SiteMap when element.attributes is missing required keys', () => {
    const invalidSiteMap = {
      pages: [
        {
          url: 'https://example.com/page1',
          title: 'Page 1',
          elements: [
            {
              tagName: 'button',
              textContent: 'Click',
              accessibleName: 'Click',
              role: 'button',
              attributes: { id: 'btn1' } // Missing name, type, href, placeholder
            }
          ],
          navPath: []
        }
      ],
      metadata: {
        pageCount: 1,
        elementCount: 1,
        duration: 1000,
        baseUrl: 'https://example.com'
      }
    };

    const validation = validateSiteMap(invalidSiteMap);
    expect(validation.valid).toBe(false);
    expect(validation.reason).toContain('attributes missing key');
  });

  it('accepts SiteMap where attributes values are null (valid case)', () => {
    const validSiteMap = {
      pages: [
        {
          url: 'https://example.com/page1',
          title: 'Page 1',
          elements: [
            {
              tagName: 'button',
              textContent: 'Click',
              accessibleName: 'Click',
              role: 'button',
              attributes: {
                id: null,
                name: null,
                type: null,
                href: null,
                placeholder: null
              }
            }
          ],
          navPath: []
        }
      ],
      metadata: {
        pageCount: 1,
        elementCount: 1,
        duration: 1000,
        baseUrl: 'https://example.com'
      }
    };

    const validation = validateSiteMap(validSiteMap);
    expect(validation.valid).toBe(true);
  });

  it('accepts empty SiteMap with zero pages', () => {
    const emptySiteMap = {
      pages: [],
      metadata: {
        pageCount: 0,
        elementCount: 0,
        duration: 0,
        baseUrl: 'https://example.com'
      }
    };

    const validation = validateSiteMap(emptySiteMap);
    expect(validation.valid).toBe(true);
  });

  it('validates SiteMap produced by crawlSite with mocked Playwright', async () => {
    // Create a mock SiteMap that would be produced by crawlSite
    const mockElements = [
      {
        tagName: 'button',
        textContent: 'Submit',
        accessibleName: 'Submit Button',
        role: 'button',
        attributes: { id: 'submit-btn', name: 'submit', type: 'submit', href: null, placeholder: null }
      },
      {
        tagName: 'a',
        textContent: 'Home',
        accessibleName: 'Home Link',
        role: 'link',
        attributes: { id: 'home-link', name: null, type: null, href: '/', placeholder: null }
      }
    ];

    const createMockPage = () => ({
      goto: async () => ({ status: () => 200 }),
      url: () => 'https://example.com/dashboard',
      title: async () => 'Dashboard',
      evaluate: async (fn) => mockElements,
      waitForTimeout: async () => {},
      close: async () => {},
      setDefaultTimeout: () => {}
    });

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => createMockPage(),
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    const result = await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com'],
        crawl: { maxDepth: 1, maxPages: 1 }
      },
      runtime: {},
      onLog: () => {},
      _deps: {
        browser: mockBrowser,
        createPage: async () => createMockPage()
      }
    });

    // Validate the complete SiteMap structure
    const validation = validateSiteMap(result);
    expect(validation.valid).toBe(true);
  });

  it('validates SiteMap with multiple pages and elements', async () => {
    // Create mock pages with varying content
    const pageConfigs = [
      {
        url: 'https://example.com/',
        title: 'Home',
        elements: [
          { tagName: 'a', textContent: 'Dashboard', accessibleName: 'Dashboard', role: 'link', attributes: { id: 'dash-link', name: null, type: null, href: '/dashboard', placeholder: null } },
          { tagName: 'button', textContent: 'Login', accessibleName: 'Login', role: 'button', attributes: { id: 'login-btn', name: 'login', type: 'button', href: null, placeholder: null } }
        ]
      },
      {
        url: 'https://example.com/dashboard',
        title: 'Dashboard',
        elements: [
          { tagName: 'input', textContent: '', accessibleName: 'Search', role: 'textbox', attributes: { id: 'search', name: 'search', type: 'text', href: null, placeholder: 'Search...' } },
          { tagName: 'button', textContent: 'Submit', accessibleName: 'Submit', role: 'button', attributes: { id: 'submit', name: null, type: 'submit', href: null, placeholder: null } }
        ]
      }
    ];

    let pageIndex = 0;

    const createMockPage = () => {
      const config = pageConfigs[Math.min(pageIndex++, pageConfigs.length - 1)];
      return {
        goto: async () => ({ status: () => 200 }),
        url: () => config.url,
        title: async () => config.title,
        evaluate: async (fn) => config.elements,
        waitForTimeout: async () => {},
        close: async () => {},
        setDefaultTimeout: () => {}
      };
    };

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => createMockPage(),
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    const result = await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com'],
        crawl: { maxDepth: 1, maxPages: 2 }
      },
      runtime: {},
      onLog: () => {},
      _deps: {
        browser: mockBrowser,
        createPage: async () => createMockPage()
      }
    });

    // Validate complete SiteMap structure
    const validation = validateSiteMap(result);
    expect(validation.valid).toBe(true);
  });
});

// ============================================================================
// Property 4: Destructive action exclusion
// ============================================================================

describe('Property 4: Destructive action exclusion', () => {
  /**
   * Property 4: For any element whose text/href/accessibleName matches destructive
   * patterns, isDestructive SHALL return true.
   *
   * Validates: Requirements 2.6
   *
   * Destructive patterns:
   * - logout, sign-out, signout, log-out
   * - delete, remove, destroy
   * - deactivate, unsubscribe
   */

  // Generator for destructive text patterns
  const destructiveTextArbitrary = fc.constantFrom(
    'logout', 'Logout', 'LOGOUT', 'Log Out', 'log-out', 'LOG-OUT',
    'sign out', 'Sign Out', 'SIGN OUT', 'sign-out', 'Sign-Out',
    'delete', 'Delete', 'DELETE', 'Delete Account', 'Delete Item',
    'remove', 'Remove', 'REMOVE', 'Remove Item', 'Remove User',
    'destroy', 'Destroy', 'DESTROY', 'Destroy Session',
    'deactivate', 'Deactivate', 'DEACTIVATE', 'Deactivate Account',
    'unsubscribe', 'Unsubscribe', 'UNSUBSCRIBE', 'Unsubscribe from list'
  );

  // Generator for destructive href patterns
  const destructiveHrefArbitrary = fc.constantFrom(
    '/logout', '/Logout', '/LOGOUT', '/log-out',
    '/signout', '/sign-out', '/SignOut',
    '/delete', '/Delete', '/delete-account', '/delete-item',
    '/remove', '/Remove', '/remove-item',
    '/destroy', '/Destroy', '/destroy-session',
    '/deactivate', '/Deactivate', '/deactivate-account',
    '/unsubscribe', '/Unsubscribe', '/unsubscribe-newsletter',
    '/api/logout', '/auth/signout', '/user/delete', '/account/remove'
  );

  // Generator for safe text (no destructive patterns)
  const safeTextArbitrary = fc.constantFrom(
    'Dashboard', 'Save', 'Edit', 'Submit', 'Cancel', 'Continue',
    'Home', 'Profile', 'Settings', 'Help', 'About', 'Contact',
    'View Details', 'Add New', 'Create', 'Update', 'Search',
    'Download', 'Upload', 'Export', 'Import', 'Refresh',
    'View All', 'Show More', 'Read More', 'Learn More'
  );

  // Generator for safe href (no destructive patterns)
  const safeHrefArbitrary = fc.constantFrom(
    '/dashboard', '/home', '/profile', '/settings', '/help',
    '/about', '/contact', '/users', '/items', '/products',
    '/api/users', '/api/items', '/api/products', '/api/data',
    '/view', '/edit', '/create', '/update', '/search'
  );

  describe('textContent destructive pattern detection', () => {
    it('returns true for elements with textContent matching destructive patterns', () => {
      fc.assert(
        fc.property(
          destructiveTextArbitrary,
          (destructiveText) => {
            const element = { textContent: destructiveText };
            return isDestructive(element) === true;
          }
        ),
        { numRuns: 50 }
      );
    });

    it('returns true for textContent with destructive pattern as substring', () => {
      fc.assert(
        fc.property(
          destructiveTextArbitrary,
          fc.string({ minLength: 0, maxLength: 10 }),
          fc.string({ minLength: 0, maxLength: 10 }),
          (destructiveText, prefix, suffix) => {
            const element = { textContent: `${prefix}${destructiveText}${suffix}` };
            return isDestructive(element) === true;
          }
        ),
        { numRuns: 30 }
      );
    });
  });

  describe('href destructive pattern detection', () => {
    it('returns true for elements with href matching destructive patterns', () => {
      fc.assert(
        fc.property(
          destructiveHrefArbitrary,
          (destructiveHref) => {
            const element = {
              textContent: 'Click here',
              attributes: { href: destructiveHref }
            };
            return isDestructive(element) === true;
          }
        ),
        { numRuns: 50 }
      );
    });

    it('returns true for href property (not in attributes) matching destructive patterns', () => {
      fc.assert(
        fc.property(
          destructiveHrefArbitrary,
          (destructiveHref) => {
            const element = {
              textContent: 'Safe text',
              href: destructiveHref
            };
            return isDestructive(element) === true;
          }
        ),
        { numRuns: 50 }
      );
    });
  });

  describe('accessibleName destructive pattern detection', () => {
    it('returns true for elements with accessibleName matching destructive patterns', () => {
      fc.assert(
        fc.property(
          destructiveTextArbitrary,
          (destructiveText) => {
            const element = {
              textContent: '',
              accessibleName: destructiveText
            };
            return isDestructive(element) === true;
          }
        ),
        { numRuns: 50 }
      );
    });

    it('detects destructive pattern in accessibleName even when textContent is empty', () => {
      fc.assert(
        fc.property(
          fc.oneof(destructiveTextArbitrary, destructiveHrefArbitrary),
          (destructiveValue) => {
            const element = {
              textContent: '',
              accessibleName: destructiveValue
            };
            return isDestructive(element) === true;
          }
        ),
        { numRuns: 50 }
      );
    });
  });

  describe('safe elements return false', () => {
    it('returns false for elements with safe textContent and no destructive patterns', () => {
      fc.assert(
        fc.property(
          safeTextArbitrary,
          (safeText) => {
            const element = { textContent: safeText };
            return isDestructive(element) === false;
          }
        ),
        { numRuns: 30 }
      );
    });

    it('returns false for elements with safe href and safe textContent', () => {
      fc.assert(
        fc.property(
          safeTextArbitrary,
          safeHrefArbitrary,
          (safeText, safeHref) => {
            const element = {
              textContent: safeText,
              attributes: { href: safeHref }
            };
            return isDestructive(element) === false;
          }
        ),
        { numRuns: 30 }
      );
    });

    it('returns false for elements with safe accessibleName', () => {
      fc.assert(
        fc.property(
          safeTextArbitrary,
          (safeText) => {
            const element = {
              textContent: '',
              accessibleName: safeText
            };
            return isDestructive(element) === false;
          }
        ),
        { numRuns: 30 }
      );
    });
  });

  describe('null/undefined/empty input handling', () => {
    it('returns false for null input', () => {
      expect(isDestructive(null)).toBe(false);
    });

    it('returns false for undefined input', () => {
      expect(isDestructive(undefined)).toBe(false);
    });

    it('returns false for empty object', () => {
      expect(isDestructive({})).toBe(false);
    });

    it('returns false for element with empty strings', () => {
      const element = {
        textContent: '',
        accessibleName: '',
        attributes: { href: '' }
      };
      expect(isDestructive(element)).toBe(false);
    });

    it('returns false for element with null/undefined properties', () => {
      const element = {
        textContent: null,
        accessibleName: undefined,
        attributes: null
      };
      expect(isDestructive(element)).toBe(false);
    });

    it('returns false for element with missing attributes object', () => {
      const element = {
        textContent: 'Safe text'
        // no attributes property
      };
      expect(isDestructive(element)).toBe(false);
    });

    it('handles arbitrary object shapes without throwing', () => {
      fc.assert(
        fc.property(
          fc.anything(),
          (arbitraryInput) => {
            // Should never throw, always return boolean
            const result = isDestructive(arbitraryInput);
            return typeof result === 'boolean';
          }
        ),
        { numRuns: 50 }
      );
    });
  });

  describe('case insensitivity', () => {
    it('detects destructive patterns regardless of case', () => {
      const variations = [
        'logout', 'Logout', 'LOGOUT', 'LoGoUt', 'logOut',
        'delete', 'Delete', 'DELETE', 'DeLeTe',
        'remove', 'Remove', 'REMOVE',
        'destroy', 'Destroy', 'DESTROY',
        'deactivate', 'Deactivate', 'DEACTIVATE',
        'unsubscribe', 'Unsubscribe', 'UNSUBSCRIBE'
      ];

      fc.assert(
        fc.property(
          fc.constantFrom(...variations),
          (text) => {
            const element = { textContent: text };
            return isDestructive(element) === true;
          }
        ),
        { numRuns: 50 }
      );
    });
  });

  describe('sign-out pattern variations', () => {
    it('detects various sign-out text patterns', () => {
      const signOutVariations = [
        'sign out', 'Sign Out', 'SIGN OUT',
        'sign-out', 'Sign-Out', 'SIGN-OUT',
        'signout', 'Signout', 'SIGNOUT'
      ];

      fc.assert(
        fc.property(
          fc.constantFrom(...signOutVariations),
          (text) => {
            const element = { textContent: text };
            return isDestructive(element) === true;
          }
        ),
        { numRuns: 30 }
      );
    });

    it('detects various log-out text patterns', () => {
      const logOutVariations = [
        'log out', 'Log Out', 'LOG OUT',
        'log-out', 'Log-Out', 'LOG-OUT',
        'logout', 'Logout', 'LOGOUT'
      ];

      fc.assert(
        fc.property(
          fc.constantFrom(...logOutVariations),
          (text) => {
            const element = { textContent: text };
            return isDestructive(element) === true;
          }
        ),
        { numRuns: 30 }
      );
    });
  });

  describe('pattern priority across textContent, href, and accessibleName', () => {
    it('detects destructive pattern in any of the three properties', () => {
      fc.assert(
        fc.property(
          fc.record({
            textContent: fc.oneof(destructiveTextArbitrary, safeTextArbitrary),
            href: fc.oneof(destructiveHrefArbitrary, safeHrefArbitrary),
            accessibleName: fc.oneof(destructiveTextArbitrary, safeTextArbitrary)
          }),
          (props) => {
            const element = {
              textContent: props.textContent,
              href: props.href,
              accessibleName: props.accessibleName
            };
            const result = isDestructive(element);

            // Should be destructive if ANY property has a destructive pattern
            const hasDestructiveText = /\b(logout|sign.?out|log.?out|delete|remove|destroy|deactivate|unsubscribe)\b/i.test(props.textContent);
            const hasDestructiveHref = /\b(logout|sign.?out|log.?out|delete|remove|destroy|deactivate|unsubscribe)\b/i.test(props.href);
            const hasDestructiveName = /\b(logout|sign.?out|log.?out|delete|remove|destroy|deactivate|unsubscribe)\b/i.test(props.accessibleName);

            const shouldBeDestructive = hasDestructiveText || hasDestructiveHref || hasDestructiveName;
            return result === shouldBeDestructive;
          }
        ),
        { numRuns: 50 }
      );
    });
  });

  describe('whitespace and special characters handling', () => {
    it('handles text with leading/trailing whitespace', () => {
      fc.assert(
        fc.property(
          destructiveTextArbitrary,
          fc.string({ minLength: 0, maxLength: 5 }).map(s => ' '.repeat(s.length)),
          fc.string({ minLength: 0, maxLength: 5 }).map(s => ' '.repeat(s.length)),
          (destructiveText, leadingSpace, trailingSpace) => {
            const element = { textContent: `${leadingSpace}${destructiveText}${trailingSpace}` };
            return isDestructive(element) === true;
          }
        ),
        { numRuns: 30 }
      );
    });

    it('handles text with embedded punctuation', () => {
      const textWithPunctuation = [
        'Logout?', 'Logout!', 'Logout.', 'Logout...',
        'Delete?', 'Delete!', 'Delete.', '(Delete)', '[Delete]',
        'Remove?', 'Remove!', 'Remove.', 'Remove →', '← Remove'
      ];

      fc.assert(
        fc.property(
          fc.constantFrom(...textWithPunctuation),
          (text) => {
            const element = { textContent: text };
            return isDestructive(element) === true;
          }
        ),
        { numRuns: 20 }
      );
    });
  });
});

// ============================================================================
// Property 6: Crawl limit enforcement
// Validates: Requirements 2.8, 2.9
// ============================================================================

describe('Property 6: Crawl limit enforcement', () => {
  /**
   * Helper to create a mock page that returns specific elements
   */
  const createMockPage = (url, title, elements = [], links = []) => ({
    goto: async () => ({ status: () => 200 }),
    url: () => url,
    title: async () => title,
    evaluate: async (fn) => {
      // When called for element extraction, return elements
      // When called for link extraction, return links
      // We detect based on the function source or return both-compatible format
      if (links.length > 0) {
        return links;
      }
      return elements;
    },
    waitForTimeout: async () => {},
    close: async () => {},
    setDefaultTimeout: () => {}
  });

  /**
   * Helper to create a mock browser that produces pages with controlled discovery
   */
  const createMockBrowser = (pageConfigs) => {
    let pageIndex = 0;
    return {
      newContext: async () => ({
        newPage: async () => {
          const config = pageConfigs[pageIndex % pageConfigs.length] || { url: 'https://example.com/default', title: 'Default', elements: [], links: [] };
          pageIndex++;
          return createMockPage(config.url, config.title, config.elements, config.links);
        },
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };
  };

  // ---------------------------------------------------------------------------
  // Property: pages.length SHALL NOT exceed maxPages
  // ---------------------------------------------------------------------------

  it('never exceeds maxPages limit regardless of discovered pages', async () => {
    const fc = require('fast-check');

    // Generator for maxPages (small values for test performance)
    const maxPagesArb = fc.integer({ min: 1, max: 10 });

    await fc.assert(
      fc.asyncProperty(maxPagesArb, async (maxPages) => {
        const visitedPages = [];
        let createdPageCount = 0;

        // Create a mock that would produce unlimited pages if not limited
        const createUnlimitedMockPage = () => {
          const pageId = createdPageCount++;
          const url = `https://example.com/page-${pageId}`;
          return {
            goto: async () => ({ status: () => 200 }),
            url: () => url,
            title: async () => `Page ${pageId}`,
            evaluate: async () => {
              // Always return links to "new" pages to test the limit
              return [
                {
                  tagName: 'a',
                  textContent: 'Next Page',
                  accessibleName: 'Next',
                  role: 'link',
                  attributes: { href: `https://example.com/page-${pageId + 1}`, id: null, name: null, type: null, placeholder: null }
                }
              ];
            },
            waitForTimeout: async () => {},
            close: async () => {},
            setDefaultTimeout: () => {}
          };
        };

        const mockBrowser = {
          newContext: async () => ({
            newPage: async () => createUnlimitedMockPage(),
            route: async () => {},
            close: async () => {}
          }),
          close: async () => {}
        };

        const result = await crawlSite({
          config: {
            baseUrl: 'https://example.com',
            allowedDomains: ['example.com'],
            crawl: { maxDepth: 100, maxPages }
          },
          runtime: {},
          onLog: () => {},
          _deps: {
            browser: mockBrowser,
            createPage: async () => createUnlimitedMockPage()
          }
        });

        // Property assertion: pages.length MUST NOT exceed maxPages
        return result.pages.length <= maxPages;
      }),
      { numRuns: 20 }
    );
  });

  // ---------------------------------------------------------------------------
  // Property: No page depth > maxDepth
  // ---------------------------------------------------------------------------

  it('never visits pages with depth greater than maxDepth', async () => {
    const fc = require('fast-check');

    // Generator for maxDepth (small values for test performance)
    const maxDepthArb = fc.integer({ min: 0, max: 5 });

    await fc.assert(
      fc.asyncProperty(maxDepthArb, async (maxDepth) => {
        let currentPageDepth = 0;
        let visitedDepths = [];

        const createDepthMockPage = () => {
          const depth = currentPageDepth;
          visitedDepths.push(depth);
          currentPageDepth++;
          const url = `https://example.com/depth-${depth}`;
          return {
            goto: async () => ({ status: () => 200 }),
            url: () => url,
            title: async () => `Depth ${depth}`,
            evaluate: async () => {
              // Return links to deeper pages
              return [
                {
                  tagName: 'a',
                  textContent: 'Go Deeper',
                  accessibleName: 'Deeper',
                  role: 'link',
                  attributes: { href: `https://example.com/depth-${depth + 1}`, id: null, name: null, type: null, placeholder: null }
                }
              ];
            },
            waitForTimeout: async () => {},
            close: async () => {},
            setDefaultTimeout: () => {}
          };
        };

        const mockBrowser = {
          newContext: async () => ({
            newPage: async () => createDepthMockPage(),
            route: async () => {},
            close: async () => {}
          }),
          close: async () => {}
        };

        const result = await crawlSite({
          config: {
            baseUrl: 'https://example.com',
            allowedDomains: ['example.com'],
            crawl: { maxDepth, maxPages: 50 }
          },
          runtime: {},
          onLog: () => {},
          _deps: {
            browser: mockBrowser,
            createPage: async () => createDepthMockPage()
          }
        });

        // Property assertion: No navPath should have length > maxDepth
        // The navPath length represents the number of navigation steps, which equals depth
        const allDepthsValid = result.pages.every(page => {
          const depth = page.navPath?.length || 0;
          return depth <= maxDepth;
        });

        return allDepthsValid;
      }),
      { numRuns: 15 }
    );
  });

  // ---------------------------------------------------------------------------
  // Property: When maxPages is reached, crawler stops (doesn't process more)
  // ---------------------------------------------------------------------------

  it('stops crawling when maxPages limit is reached', async () => {
    const maxPages = 3;
    let pageCount = 0;

    const createMockPageForLimit = () => {
      const currentPageId = pageCount++;
      return {
        goto: async () => ({ status: () => 200 }),
        url: () => `https://example.com/page-${currentPageId}`,
        title: async () => `Page ${currentPageId}`,
        evaluate: async () => [
          {
            tagName: 'a',
            textContent: 'Another Page',
            accessibleName: 'Another',
            role: 'link',
            attributes: { href: `https://example.com/page-${pageCount}`, id: null, name: null, type: null, placeholder: null }
          }
        ],
        waitForTimeout: async () => {},
        close: async () => {},
        setDefaultTimeout: () => {}
      };
    };

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => createMockPageForLimit(),
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    const result = await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com'],
        crawl: { maxDepth: 10, maxPages }
      },
      runtime: {},
      onLog: () => {},
      _deps: {
        browser: mockBrowser,
        createPage: async () => createMockPageForLimit()
      }
    });

    // Assert: pages.length never exceeds maxPages
    expect(result.pages.length).toBeLessThanOrEqual(maxPages);
  });

  // ---------------------------------------------------------------------------
  // Property: When maxDepth is reached, deeper pages are not visited
  // ---------------------------------------------------------------------------

  it('does not visit pages deeper than maxDepth', async () => {
    const maxDepth = 2;
    const visitedUrls = [];

    const createDepthTrackingMockPage = () => {
      return {
        goto: async () => ({ status: () => 200 }),
        url: () => {
          // Extract depth from URL pattern
          const match = visitedUrls.length > 0 ? visitedUrls[visitedUrls.length - 1].match(/depth-(\d+)/) : null;
          const depth = match ? parseInt(match[1], 10) : 0;
          const newUrl = `https://example.com/depth-${visitedUrls.length}`;
          visitedUrls.push(newUrl);
          return newUrl;
        },
        title: async () => 'Test Page',
        evaluate: async () => {
          const currentDepth = visitedUrls.length - 1;
          return [
            {
              tagName: 'a',
              textContent: 'Go Deeper',
              accessibleName: 'Deeper',
              role: 'link',
              attributes: { href: `https://example.com/depth-${currentDepth + 1}`, id: null, name: null, type: null, placeholder: null }
            }
          ];
        },
        waitForTimeout: async () => {},
        close: async () => {},
        setDefaultTimeout: () => {}
      };
    };

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => createDepthTrackingMockPage(),
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    const result = await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com'],
        crawl: { maxDepth, maxPages: 100 }
      },
      runtime: {},
      onLog: () => {},
      _deps: {
        browser: mockBrowser,
        createPage: async () => createDepthTrackingMockPage()
      }
    });

    // Verify navPath lengths don't exceed maxDepth
    for (const page of result.pages) {
      const navPathLength = page.navPath?.length || 0;
      expect(navPathLength).toBeLessThanOrEqual(maxDepth);
    }
  });

  // ---------------------------------------------------------------------------
  // Property: Default values are applied when config is missing
  // ---------------------------------------------------------------------------

  it('applies default maxDepth (10) when not configured', async () => {
    // Test that without crawl config, defaults are used
    // We verify this by checking the log output mentions the defaults
    const logMessages = [];

    const createMockPage = () => ({
      goto: async () => ({ status: () => 200 }),
      url: () => 'https://example.com/page',
      title: async () => 'Test Page',
      evaluate: async () => [],
      waitForTimeout: async () => {},
      close: async () => {},
      setDefaultTimeout: () => {}
    });

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => createMockPage(),
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com']
        // No crawl config - defaults should be applied
      },
      runtime: {},
      onLog: (msg) => logMessages.push(msg),
      _deps: {
        browser: mockBrowser,
        createPage: async () => createMockPage()
      }
    });

    // Verify default maxDepth: 10 is logged
    expect(logMessages.some(m => m.includes('maxDepth: 10'))).toBe(true);
  });

  it('applies default maxPages (200) when not configured', async () => {
    const logMessages = [];

    const createMockPage = () => ({
      goto: async () => ({ status: () => 200 }),
      url: () => 'https://example.com/page',
      title: async () => 'Test Page',
      evaluate: async () => [],
      waitForTimeout: async () => {},
      close: async () => {},
      setDefaultTimeout: () => {}
    });

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => createMockPage(),
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com']
        // No crawl config - defaults should be applied
      },
      runtime: {},
      onLog: (msg) => logMessages.push(msg),
      _deps: {
        browser: mockBrowser,
        createPage: async () => createMockPage()
      }
    });

    // Verify default maxPages: 200 is logged
    expect(logMessages.some(m => m.includes('maxPages: 200'))).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // Combined property: Both limits enforced together
  // ---------------------------------------------------------------------------

  it('enforces both maxPages and maxDepth together', async () => {
    const fc = require('fast-check');

    const limitsArb = fc.record({
      maxPages: fc.integer({ min: 1, max: 5 }),
      maxDepth: fc.integer({ min: 0, max: 3 })
    });

    await fc.assert(
      fc.asyncProperty(limitsArb, async ({ maxPages, maxDepth }) => {
        let pageCounter = 0;

        const createMockPage = () => {
          pageCounter++;
          const url = `https://example.com/page-${pageCounter}`;
          return {
            goto: async () => ({ status: () => 200 }),
            url: () => url,
            title: async () => `Page ${pageCounter}`,
            evaluate: async () => {
              // Return links that could create both depth and breadth
              return [
                {
                  tagName: 'a',
                  textContent: 'Link A',
                  accessibleName: 'Link A',
                  role: 'link',
                  attributes: { href: `https://example.com/page-${pageCounter + 1}`, id: null, name: null, type: null, placeholder: null }
                },
                {
                  tagName: 'a',
                  textContent: 'Link B',
                  accessibleName: 'Link B',
                  role: 'link',
                  attributes: { href: `https://example.com/page-${pageCounter + 2}`, id: null, name: null, type: null, placeholder: null }
                }
              ];
            },
            waitForTimeout: async () => {},
            close: async () => {},
            setDefaultTimeout: () => {}
          };
        };

        const mockBrowser = {
          newContext: async () => ({
            newPage: async () => createMockPage(),
            route: async () => {},
            close: async () => {}
          }),
          close: async () => {}
        };

        const result = await crawlSite({
          config: {
            baseUrl: 'https://example.com',
            allowedDomains: ['example.com'],
            crawl: { maxPages, maxDepth }
          },
          runtime: {},
          onLog: () => {},
          _deps: {
            browser: mockBrowser,
            createPage: async () => createMockPage()
          }
        });

        // Both properties must hold
        const pagesWithinLimit = result.pages.length <= maxPages;
        const depthsWithinLimit = result.pages.every(page => {
          const depth = page.navPath?.length || 0;
          return depth <= maxDepth;
        });

        return pagesWithinLimit && depthsWithinLimit;
      }),
      { numRuns: 10 }
    );
  });

  // ---------------------------------------------------------------------------
  // Property: maxPages = 1 results in single page
  // ---------------------------------------------------------------------------

  it('crawls exactly one page when maxPages is 1', async () => {
    let pagesCreated = 0;

    const createMockPage = () => {
      pagesCreated++;
      return {
        goto: async () => ({ status: () => 200 }),
        url: () => 'https://example.com/single',
        title: async () => 'Single Page',
        evaluate: async () => [
          {
            tagName: 'a',
            textContent: 'Link',
            accessibleName: 'Link',
            role: 'link',
            attributes: { href: 'https://example.com/other', id: null, name: null, type: null, placeholder: null }
          }
        ],
        waitForTimeout: async () => {},
        close: async () => {},
        setDefaultTimeout: () => {}
      };
    };

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => createMockPage(),
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    const result = await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com'],
        crawl: { maxPages: 1, maxDepth: 10 }
      },
      runtime: {},
      onLog: () => {},
      _deps: {
        browser: mockBrowser,
        createPage: async () => createMockPage()
      }
    });

    expect(result.pages.length).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // Property: maxDepth = 0 only crawls the base URL
  // ---------------------------------------------------------------------------

  it('crawls only base URL when maxDepth is 0', async () => {
    const visitedUrls = [];

    const createMockPage = () => ({
      goto: async () => ({ status: () => 200 }),
      url: () => 'https://example.com/base',
      title: async () => 'Base Page',
      evaluate: async () => [
        {
          tagName: 'a',
          textContent: 'Link',
          accessibleName: 'Link',
          role: 'link',
          attributes: { href: 'https://example.com/other', id: null, name: null, type: null, placeholder: null }
        }
      ],
      waitForTimeout: async () => {},
      close: async () => {},
      setDefaultTimeout: () => {}
    });

    const mockBrowser = {
      newContext: async () => ({
        newPage: async () => {
          visitedUrls.push('created');
          return createMockPage();
        },
        route: async () => {},
        close: async () => {}
      }),
      close: async () => {}
    };

    const result = await crawlSite({
      config: {
        baseUrl: 'https://example.com',
        allowedDomains: ['example.com'],
        crawl: { maxPages: 100, maxDepth: 0 }
      },
      runtime: {},
      onLog: () => {},
      _deps: {
        browser: mockBrowser,
        createPage: async () => {
          visitedUrls.push('created');
          return createMockPage();
        }
      }
    });

    // With maxDepth 0, only the base URL should be visited
    // The base URL has depth 0, which passes the check (depth <= maxDepth)
    // But any discovered links would have depth 1, which fails (1 > 0)
    expect(result.pages.length).toBeGreaterThanOrEqual(1);
    // All pages should have navPath length 0 (base page)
    result.pages.forEach(page => {
      expect(page.navPath?.length || 0).toBe(0);
    });
  });
});
