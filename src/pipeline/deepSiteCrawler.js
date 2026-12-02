/**
 * deepSiteCrawler.js
 * ──────────────────
 * Phase 1 of the Crawl-Map-Execute pipeline.
 * Performs BFS crawl of the target application to discover all pages and interactive elements.
 * Produces a SiteMap structure for use by the AI Mapper in Phase 2.
 *
 * Key features:
 * - BFS queue with visited set tracking
 * - Domain filtering via isAllowedDomain()
 * - Destructive action exclusion via isDestructive()
 * - Session expiry detection (401 / redirect to login)
 * - Configurable maxDepth and maxPages limits
 * - Dependency injection via _deps parameter for testing
 */

'use strict';

const { info, warn } = require('../utils/logger');

// Destructive action patterns - elements matching these should NOT be clicked
const DESTRUCTIVE_PATTERNS = [
  /logout/i, /sign.?out/i, /log.?out/i,
  /delete/i, /remove/i, /destroy/i,
  /deactivate/i, /unsubscribe/i
];

// Default configuration values
const DEFAULTS = {
  maxDepth: 10,
  maxPages: 200,
  pageTimeout: 15000,
  stabilityWait: 2000
};

/**
 * Check if a URL belongs to the allowed domains.
 *
 * @param {string} url - The URL to check
 * @param {string[]} allowedDomains - Array of allowed domain names
 * @returns {boolean} True if the URL's hostname matches an allowed domain
 */
function isAllowedDomain(url, allowedDomains) {
  if (!url || !allowedDomains || !Array.isArray(allowedDomains) || allowedDomains.length === 0) {
    return false;
  }

  try {
    const hostname = new URL(url).hostname;
    return allowedDomains.some(d =>
      hostname === d || hostname.endsWith('.' + d)
    );
  } catch {
    return false;
  }
}

/**
 * Check if an element represents a destructive action that should not be clicked.
 *
 * @param {object} element - Element object with textContent and href attributes
 * @returns {boolean} True if the element matches a destructive pattern
 */
function isDestructive(element) {
  if (!element) return false;

  const text = (element.textContent || '').toLowerCase();
  const href = (element.attributes?.href || element.href || '').toLowerCase();
  const accessibleName = (element.accessibleName || '').toLowerCase();

  return DESTRUCTIVE_PATTERNS.some(p =>
    p.test(text) || p.test(href) || p.test(accessibleName)
  );
}

/**
 * Extract interactive elements from a page.
 *
 * @param {import('playwright').Page} page - Playwright page object
 * @returns {Promise<Array>} Array of element entries
 */
async function extractInteractiveElements(page) {
  return page.evaluate(() => {
    const selectors = 'a, button, input, select, textarea, [role="button"], [role="link"], [role="tab"]';
    const elements = document.querySelectorAll(selectors);

    return Array.from(elements).map(el => {
      const textContent = (el.textContent || '').trim().slice(0, 100);
      const ariaLabel = el.getAttribute('aria-label');
      const title = el.getAttribute('title');

      return {
        tagName: el.tagName.toLowerCase(),
        textContent: textContent,
        accessibleName: ariaLabel || title || textContent.slice(0, 60),
        role: el.getAttribute('role') || el.tagName.toLowerCase(),
        attributes: {
          id: el.id || null,
          name: el.getAttribute('name') || null,
          type: el.getAttribute('type') || null,
          href: el.getAttribute('href') || null,
          placeholder: el.getAttribute('placeholder') || null
        }
      };
    });
  });
}

/**
 * Extract links from a page for BFS discovery.
 *
 * @param {import('playwright').Page} page - Playwright page object
 * @param {string} baseUrl - Base URL for resolving relative links
 * @returns {Promise<Array>} Array of link objects with href and text
 */
async function extractLinks(page, baseUrl) {
  return page.evaluate((base) => {
    const links = [];
    const seen = new Set();

    const anchors = document.querySelectorAll('a[href], [role="link"]');
    for (const el of anchors) {
      const href = el.getAttribute('href') || '';
      if (!href || href === '#' || href.startsWith('javascript:')) continue;

      // Resolve full URL
      let fullUrl = href;
      try {
        fullUrl = new URL(href, base).href;
      } catch {
        continue;
      }

      if (seen.has(fullUrl)) continue;
      seen.add(fullUrl);

      links.push({
        href: fullUrl,
        text: (el.textContent || '').trim().slice(0, 50),
        accessibleName: el.getAttribute('aria-label') || el.getAttribute('title') || (el.textContent || '').trim().slice(0, 60)
      });
    }

    return links;
  }, baseUrl);
}

/**
 * Check if session has expired based on response or URL.
 *
 * @param {number} status - HTTP status code
 * @param {string} url - Current URL
 * @param {string[]} loginIndicators - Patterns indicating login page
 * @returns {boolean} True if session appears expired
 */
function isSessionExpired(status, url, loginIndicators = ['login', 'signin', 'auth']) {
  if (status === 401) return true;

  const urlLower = url.toLowerCase();
  return loginIndicators.some(indicator => urlLower.includes(indicator));
}

/**
 * Crawl the target application and produce a SiteMap.
 *
 * @param {object} opts
 * @param {object} opts.config - Suite configuration (baseUrl, allowedDomains, crawl settings)
 * @param {object} opts.runtime - { storageStatePath, bearerToken }
 * @param {function} opts.onLog - Log callback
 * @param {object} [opts._deps] - Dependency injection (launchBrowser, chromium, createPage)
 * @returns {Promise<SiteMap>} SiteMap with pages array and metadata
 */
async function crawlSite({ config, runtime, onLog, _deps }) {
  const log = (line) => { info(line); onLog?.(line); };

  const startTime = Date.now();
  const baseUrl = (config?.baseUrl || config?.suites?.ui?.baseUrl || '').replace(/\/$/, '');

  // Get crawl settings with defaults
  const crawlConfig = config?.crawl || {};
  const maxDepth = crawlConfig.maxDepth ?? DEFAULTS.maxDepth;
  const maxPages = crawlConfig.maxPages ?? DEFAULTS.maxPages;
  const pageTimeout = crawlConfig.pageTimeout ?? DEFAULTS.pageTimeout;
  const stabilityWait = crawlConfig.stabilityWait ?? DEFAULTS.stabilityWait;

  // Get allowed domains
  const allowedDomains = config?.allowedDomains || [];

  if (!baseUrl) {
    log('[CRAWL] ⚠ No baseUrl configured, returning empty site map');
    return {
      pages: [],
      metadata: {
        pageCount: 0,
        elementCount: 0,
        duration: 0,
        baseUrl: ''
      }
    };
  }

  log(`[CRAWL] Starting BFS crawl of ${baseUrl}`);
  log(`[CRAWL]   maxDepth: ${maxDepth}, maxPages: ${maxPages}`);
  log(`[CRAWL]   allowedDomains: ${allowedDomains.join(', ') || '(none)'}`);

  // BFS queue: { url, depth, navPath }
  const queue = [{ url: baseUrl, depth: 0, navPath: [] }];
  const visited = new Set();
  const pages = [];
  let elementCount = 0;
  let sessionExpired = false;

  // Dependency injection support
  const deps = _deps || {};
  let browser = null;
  let context = null;
  let shouldCloseBrowser = false;

  try {
    // Launch browser (use injected or real Playwright)
    if (deps.browser) {
      browser = deps.browser;
    } else if (deps.launchBrowser) {
      browser = await deps.launchBrowser();
      shouldCloseBrowser = true;
    } else if (deps.playwrightMissing) {
      // Explicit flag that Playwright is not available
      log('[CRAWL] ⚠ Playwright not available, returning empty site map');
      return {
        pages: [],
        metadata: {
          pageCount: 0,
          elementCount: 0,
          duration: Date.now() - startTime,
          baseUrl
        }
      };
    } else {
      // Dynamic import of Playwright
      let chromium;
      try {
        chromium = require('playwright').chromium;
      } catch (e) {
        log('[CRAWL] ⚠ Playwright not available, returning empty site map');
        return {
          pages: [],
          metadata: {
            pageCount: 0,
            elementCount: 0,
            duration: Date.now() - startTime,
            baseUrl
          }
        };
      }

      browser = await chromium.launch({ headless: true });
      shouldCloseBrowser = true;
    }

    // Create browser context with authenticated session
    const contextOptions = { ignoreHTTPSErrors: true };
    if (runtime?.storageStatePath) {
      try {
        const fs = require('fs');
        if (fs.existsSync(runtime.storageStatePath)) {
          contextOptions.storageState = runtime.storageStatePath;
          log('[CRAWL] Using storage state from authentication');
        }
      } catch {}
    }

    context = await browser.newContext(contextOptions);

    // Inject Authorization header for API requests
    if (runtime?.bearerToken) {
      await context.route('**/*', async (route) => {
        const request = route.request();
        const headers = await request.allHeaders();
        const url = request.url();
        const isApiRequest = url.includes('/api/') || url.includes('/rest/') ||
          request.resourceType() === 'fetch' || request.resourceType() === 'xhr';

        if (isApiRequest && !headers['authorization']) {
          await route.continue({
            headers: { ...headers, 'authorization': `Bearer ${runtime.bearerToken}` }
          });
        } else {
          await route.continue();
        }
      });
    }

    // BFS crawl loop
    while (queue.length > 0 && pages.length < maxPages && !sessionExpired) {
      const { url, depth, navPath } = queue.shift();

      // Skip if already visited or depth exceeded
      if (visited.has(url)) continue;
      if (depth > maxDepth) continue;

      visited.add(url);

      // Check domain filter
      if (!isAllowedDomain(url, allowedDomains)) {
        log(`[CRAWL]   ⊘ Skipping external domain: ${url}`);
        continue;
      }

      log(`[CRAWL]   → [depth ${depth}] ${url}`);

      // Use injected page factory or create page
      const page = deps.createPage ? await deps.createPage(context) : await context.newPage();
      page.setDefaultTimeout(pageTimeout);

      try {
        // Navigate to the page
        const response = await page.goto(url, {
          waitUntil: 'networkidle',
          timeout: pageTimeout
        }).catch(() => null);

        // Wait for stability
        await page.waitForTimeout(stabilityWait);

        const currentUrl = page.url();

        // Check for session expiry
        const status = response?.status() || 200;
        if (isSessionExpired(status, currentUrl)) {
          log('[CRAWL] ⚠ Session expired detected (401 or redirect to login)');
          warn(`[CRAWL] Session expired at ${url}`);
          sessionExpired = true;

          // Still record the page but stop further crawling
          const title = await page.title().catch(() => '');
          const elements = await extractInteractiveElements(page);
          elementCount += elements.length;

          pages.push({
            url: currentUrl,
            title,
            elements,
            navPath,
            sessionExpired: true
          });

          await page.close().catch(() => {});
          break;
        }

        // Extract page data
        const title = await page.title().catch(() => '');
        const elements = await extractInteractiveElements(page);
        elementCount += elements.length;

        pages.push({
          url: currentUrl,
          title,
          elements,
          navPath
        });

        // Discover new links to add to queue
        const discoveredLinks = await extractLinks(page, baseUrl);

        for (const link of discoveredLinks) {
          // Skip if not allowed domain
          if (!isAllowedDomain(link.href, allowedDomains)) continue;

          // Skip if already visited
          if (visited.has(link.href)) continue;

          // Check for destructive patterns
          if (isDestructive(link)) {
            log(`[CRAWL]     ⊘ Skipping destructive link: ${link.text || link.href}`);
            continue;
          }

          // Add to queue with incremented depth
          queue.push({
            url: link.href,
            depth: depth + 1,
            navPath: [...navPath, { type: 'link', url: link.href, text: link.text }]
          });
        }

      } catch (navErr) {
        log(`[CRAWL]   ⚠ Navigation error at ${url}: ${navErr.message}`);
        // Log error and continue to next page in queue
      } finally {
        await page.close().catch(() => {});
      }
    }

    // Calculate duration
    const duration = Date.now() - startTime;

    // Log summary
    log(`[CRAWL] ══════════════════════════════════════════════`);
    log(`[CRAWL] Crawl complete:`);
    log(`[CRAWL]   Pages discovered : ${pages.length}`);
    log(`[CRAWL]   Elements found   : ${elementCount}`);
    log(`[CRAWL]   Duration         : ${duration}ms`);
    if (sessionExpired) {
      log(`[CRAWL]   ⚠ Stopped early due to session expiry`);
    }
    log(`[CRAWL] ══════════════════════════════════════════════`);

    // Build SiteMap result
    const siteMap = {
      pages,
      metadata: {
        pageCount: pages.length,
        elementCount,
        duration,
        baseUrl,
        sessionExpired
      }
    };

    return siteMap;

  } finally {
    // Cleanup
    if (context) await context.close().catch(() => {});
    if (browser && shouldCloseBrowser) await browser.close().catch(() => {});
  }
}

module.exports = {
  crawlSite,
  isAllowedDomain,
  isDestructive,
  extractInteractiveElements,
  extractLinks,
  isSessionExpired
};
