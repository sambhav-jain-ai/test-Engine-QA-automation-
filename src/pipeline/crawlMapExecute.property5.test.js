'use strict';

/**
 * crawlMapExecute.property5.test.js
 * ────────────────────────────────────
 * Property-based test for the Deep Site Crawler module.
 * Uses vitest + fast-check with dependency injection (_deps).
 *
 * Property 5: Crawl error resilience
 * For any page that throws a navigation error, crawler logs error and
 * continues processing remaining pages in the queue without terminating.
 *
 * **Validates: Requirements 2.7**
 */

// Mock logger to suppress console output during tests
vi.mock('../utils/logger', () => ({
  info: vi.fn(),
  warn: vi.fn()
}));

const fc = require('fast-check');
const { crawlSite } = require('./deepSiteCrawler');

// ─── Shared Helpers ──────────────────────────────────────────────────────────

/**
 * Create a mock browser that simulates BFS crawl behavior.
 *
 * The deepSiteCrawler's navigation error handling:
 *   page.goto(url, opts).catch(() => null)  — swallows goto rejections
 *   If subsequent page operations (evaluate, title, etc.) throw,
 *   the outer try/catch logs "Navigation error" and continues.
 *
 * To simulate a page that fails, we make page.evaluate() throw AFTER
 * goto resolves (since .catch(() => null) swallows goto errors).
 *
 * @param {object} pageConfigs - Map of URL → { shouldFail, links, title }
 */
function createMockBrowser(pageConfigs) {
  const context = {
    newPage: vi.fn().mockImplementation(async () => {
      let currentUrl = 'about:blank';
      let currentShouldFail = false;
      let currentConfig = {};

      const page = {
        setDefaultTimeout: vi.fn(),
        goto: vi.fn().mockImplementation(async (url) => {
          currentUrl = url;
          currentConfig = pageConfigs[url] || {};
          currentShouldFail = currentConfig.shouldFail || false;
          // goto always "succeeds" from the promise perspective
          // (the real .catch(() => null) would catch rejections anyway)
          return { status: () => 200 };
        }),
        waitForTimeout: vi.fn().mockImplementation(async () => {
          // If the page should fail, throw here to simulate navigation/load issues
          if (currentShouldFail) {
            throw new Error(`Navigation timeout loading ${currentUrl}`);
          }
        }),
        url: vi.fn().mockImplementation(() => currentUrl),
        title: vi.fn().mockImplementation(async () => currentConfig?.title || 'Untitled'),
        evaluate: vi.fn().mockImplementation(async (fn, ...args) => {
          if (args.length > 0) {
            // extractLinks call — return link objects
            const links = (currentConfig?.links || []).map(href => ({
              href,
              text: `Link to ${href}`,
              accessibleName: `Link to ${href}`
            }));
            return links;
          }
          // extractInteractiveElements — return element objects
          return [
            {
              tagName: 'a',
              textContent: 'Some link',
              accessibleName: 'Some link',
              role: 'link',
              attributes: { id: null, name: null, type: null, href: null, placeholder: null }
            }
          ];
        }),
        close: vi.fn().mockResolvedValue(undefined)
      };

      return page;
    }),
    close: vi.fn().mockResolvedValue(undefined),
    route: vi.fn().mockResolvedValue(undefined)
  };

  const browser = {
    newContext: vi.fn().mockResolvedValue(context),
    close: vi.fn().mockResolvedValue(undefined)
  };

  return { browser, context };
}

// ─── Generators ──────────────────────────────────────────────────────────────

// Generate unique page paths
const uniquePagePathsArb = fc.uniqueArray(
  fc.integer({ min: 1, max: 200 }).map(i => `/page-${i}`),
  { minLength: 2, maxLength: 8 }
);

// ============================================================================
// Property 5: Crawl error resilience
// **Validates: Requirements 2.7**
// ============================================================================

describe('Property 5: Crawl error resilience', () => {
  test('crawler continues processing remaining pages when some pages throw navigation errors', async () => {
    await fc.assert(
      fc.asyncProperty(
        uniquePagePathsArb,
        async (pagePaths) => {
          const domain = 'test-app.local';
          const baseUrl = `http://${domain}`;

          // Split paths: first half fails, second half succeeds (at least 1 of each)
          const failCount = Math.max(1, Math.floor(pagePaths.length / 2));
          const failingPaths = pagePaths.slice(0, failCount);
          const successPaths = pagePaths.slice(failCount);

          // Build page configs
          const linkedUrls = pagePaths.map(p => `${baseUrl}${p}`);
          const pageConfigs = {};

          // Base URL succeeds and links to all pages
          pageConfigs[baseUrl] = {
            shouldFail: false,
            title: 'Home',
            links: linkedUrls
          };

          // Failing pages throw during waitForTimeout (simulating load failure)
          for (const path of failingPaths) {
            pageConfigs[`${baseUrl}${path}`] = {
              shouldFail: true,
              title: 'Error',
              links: []
            };
          }

          // Succeeding pages navigate fine
          for (const path of successPaths) {
            pageConfigs[`${baseUrl}${path}`] = {
              shouldFail: false,
              title: `Page ${path}`,
              links: []
            };
          }

          const { browser } = createMockBrowser(pageConfigs);
          const logMessages = [];

          const siteMap = await crawlSite({
            config: {
              baseUrl,
              allowedDomains: [domain],
              crawl: { maxDepth: 5, maxPages: 50, pageTimeout: 5000, stabilityWait: 100 }
            },
            runtime: {},
            onLog: (msg) => logMessages.push(msg),
            _deps: { browser }
          });

          // 1. Errors are logged for each failing page
          const errorLogs = logMessages.filter(m => m.includes('Navigation error'));
          expect(errorLogs.length).toBeGreaterThanOrEqual(failingPaths.length);

          // 2. Pages that failed are NOT in SiteMap
          for (const path of failingPaths) {
            const failedUrl = `${baseUrl}${path}`;
            expect(siteMap.pages.some(p => p.url === failedUrl)).toBe(false);
          }

          // 3. Crawler did not terminate early — base page + success pages are present
          expect(siteMap.pages.length).toBeGreaterThanOrEqual(1);

          // 4. All success pages ARE in SiteMap
          for (const path of successPaths) {
            const successUrl = `${baseUrl}${path}`;
            expect(siteMap.pages.some(p => p.url === successUrl)).toBe(true);
          }

          // 5. Metadata matches pages length
          expect(siteMap.metadata.pageCount).toBe(siteMap.pages.length);
        }
      ),
      { numRuns: 50 }
    );
  });

  test('all successfully navigated pages are included in SiteMap despite errors on other pages', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 6 }),
        fc.integer({ min: 1, max: 3 }),
        async (totalLinkedPages, failCount) => {
          const actualFailCount = Math.min(failCount, totalLinkedPages - 1);
          const domain = 'example.com';
          const baseUrl = `http://${domain}`;

          const pageConfigs = {};
          const linkedUrls = [];

          for (let i = 0; i < totalLinkedPages; i++) {
            linkedUrls.push(`${baseUrl}/page-${i}`);
          }

          // Base page succeeds and links to all
          pageConfigs[baseUrl] = {
            shouldFail: false,
            title: 'Home',
            links: linkedUrls
          };

          // First actualFailCount pages fail, rest succeed
          for (let i = 0; i < totalLinkedPages; i++) {
            pageConfigs[linkedUrls[i]] = {
              shouldFail: i < actualFailCount,
              title: `Page ${i}`,
              links: []
            };
          }

          const { browser } = createMockBrowser(pageConfigs);
          const logMessages = [];

          const siteMap = await crawlSite({
            config: {
              baseUrl,
              allowedDomains: [domain],
              crawl: { maxDepth: 5, maxPages: 50, pageTimeout: 5000, stabilityWait: 100 }
            },
            runtime: {},
            onLog: (msg) => logMessages.push(msg),
            _deps: { browser }
          });

          // Expected: base page + (totalLinkedPages - actualFailCount) successful pages
          const expectedSuccessCount = totalLinkedPages - actualFailCount;
          const expectedTotal = 1 + expectedSuccessCount;

          expect(siteMap.pages.length).toBe(expectedTotal);

          // Base page is always present
          expect(siteMap.pages.some(p => p.url === baseUrl)).toBe(true);

          // Successful linked pages are present
          for (let i = actualFailCount; i < totalLinkedPages; i++) {
            expect(siteMap.pages.some(p => p.url === linkedUrls[i])).toBe(true);
          }

          // Failed pages are NOT present
          for (let i = 0; i < actualFailCount; i++) {
            expect(siteMap.pages.some(p => p.url === linkedUrls[i])).toBe(false);
          }
        }
      ),
      { numRuns: 50 }
    );
  });

  test('error log messages contain the URL that failed', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 5 }),
        async (failingPageCount) => {
          const domain = 'myapp.test';
          const baseUrl = `http://${domain}`;

          const pageConfigs = {};
          const failingUrls = [];

          for (let i = 0; i < failingPageCount; i++) {
            failingUrls.push(`${baseUrl}/fail-${i}`);
          }

          // Base page succeeds, links to all failing pages
          pageConfigs[baseUrl] = {
            shouldFail: false,
            title: 'Home',
            links: failingUrls
          };

          // All linked pages fail
          for (const url of failingUrls) {
            pageConfigs[url] = {
              shouldFail: true,
              title: 'Error Page',
              links: []
            };
          }

          const { browser } = createMockBrowser(pageConfigs);
          const logMessages = [];

          await crawlSite({
            config: {
              baseUrl,
              allowedDomains: [domain],
              crawl: { maxDepth: 5, maxPages: 50, pageTimeout: 5000, stabilityWait: 100 }
            },
            runtime: {},
            onLog: (msg) => logMessages.push(msg),
            _deps: { browser }
          });

          // Each failing URL should appear in an error log message
          for (const url of failingUrls) {
            const hasErrorForUrl = logMessages.some(
              m => m.includes('Navigation error') && m.includes(url)
            );
            expect(hasErrorForUrl).toBe(true);
          }
        }
      ),
      { numRuns: 50 }
    );
  });
});
