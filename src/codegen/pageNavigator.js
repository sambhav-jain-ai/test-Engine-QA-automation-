/**
 * pageNavigator.js
 * ────────────────
 * Derives frontend routes by analyzing test case content and live navigation
 * elements on the authenticated landing page. Unlike the hardcoded module-to-route
 * map in endpointDiscovery.js, this module dynamically discovers available routes
 * from the actual application's DOM.
 *
 * Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6
 */

'use strict';

// Common English stopwords to filter out during keyword extraction
const STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
  'should', 'may', 'might', 'shall', 'can', 'need', 'must', 'ought',
  'i', 'me', 'my', 'we', 'our', 'you', 'your', 'he', 'she', 'it',
  'they', 'them', 'their', 'this', 'that', 'these', 'those', 'which',
  'who', 'whom', 'what', 'where', 'when', 'why', 'how',
  'and', 'but', 'or', 'nor', 'not', 'so', 'yet', 'both', 'either',
  'neither', 'each', 'every', 'all', 'any', 'few', 'more', 'most',
  'other', 'some', 'such', 'no', 'only', 'same', 'than', 'too', 'very',
  'just', 'because', 'as', 'until', 'while', 'of', 'at', 'by', 'for',
  'with', 'about', 'against', 'between', 'through', 'during', 'before',
  'after', 'above', 'below', 'to', 'from', 'up', 'down', 'in', 'out',
  'on', 'off', 'over', 'under', 'again', 'further', 'then', 'once',
  'here', 'there', 'if', 'test', 'case', 'step', 'verify', 'check',
  'ensure', 'given', 'when', 'then', 'click', 'enter', 'navigate',
  'page', 'user', 'admin', 'system', 'should', 'expected', 'result'
]);

// Registration-related keywords that trigger /register route inclusion
const REGISTRATION_KEYWORDS = ['registration', 'register', 'sign up', 'signup'];

/**
 * Normalize a URL for deduplication purposes.
 * - Lowercase
 * - Remove trailing slash
 * - Remove query parameters
 * - Return only the pathname portion
 *
 * @param {string} url - URL or path to normalize
 * @param {string} [baseUrl] - Base URL for resolving relative paths
 * @returns {string} Normalized path
 */
function normalizeUrl(url, baseUrl) {
  try {
    // Handle relative paths
    let fullUrl;
    if (url.startsWith('http://') || url.startsWith('https://')) {
      fullUrl = new URL(url);
    } else if (baseUrl) {
      fullUrl = new URL(url, baseUrl);
    } else {
      // Just treat as a path
      const path = url.split('?')[0].split('#')[0].toLowerCase().replace(/\/+$/, '');
      return path || '/';
    }

    let pathname = fullUrl.pathname.toLowerCase();
    // Remove trailing slash (except root)
    if (pathname.length > 1 && pathname.endsWith('/')) {
      pathname = pathname.slice(0, -1);
    }
    return pathname || '/';
  } catch {
    // If URL parsing fails, do basic string normalization
    const path = url.split('?')[0].split('#')[0].toLowerCase().replace(/\/+$/, '');
    return path || '/';
  }
}

/**
 * Extract keywords from a test case by splitting module, title, and steps
 * on whitespace, lowercasing, and filtering out common stopwords.
 *
 * @param {object} testCase - Test case with module, title, steps fields
 * @returns {string[]} Array of unique keywords
 */
function extractKeywords(testCase) {
  const parts = [
    testCase.module || testCase.Module || '',
    testCase.title || testCase.Title || '',
    testCase.steps || testCase.Steps || ''
  ];

  const text = parts.join(' ').toLowerCase();
  const words = text.split(/[\s\-_\/.,;:!?()"']+/).filter(Boolean);

  const keywords = new Set();
  for (const word of words) {
    if (word.length > 1 && !STOPWORDS.has(word) && !/^\d+$/.test(word)) {
      keywords.add(word);
    }
  }

  return [...keywords];
}

/**
 * Score a discovered route against test case keywords.
 * Calculates keyword overlap between route text/href and test case keywords.
 *
 * @param {object} route - Discovered route { href, text, ariaLabel }
 * @param {string[]} keywords - Keywords extracted from test cases
 * @returns {number} Match score (higher = better match)
 */
function scoreRouteAgainstKeywords(route, keywords) {
  if (!keywords || keywords.length === 0) return 0;

  // Build route text blob from href path segments, visible text, and aria-label
  const routeParts = [];

  if (route.href) {
    try {
      const pathname = new URL(route.href, 'http://localhost').pathname;
      const segments = pathname.toLowerCase().split('/').filter(Boolean);
      routeParts.push(...segments);
    } catch {
      const segments = route.href.toLowerCase().split('/').filter(Boolean);
      routeParts.push(...segments);
    }
  }

  if (route.text) {
    const textWords = route.text.toLowerCase().split(/[\s\-_\/.,;:!?()"']+/).filter(Boolean);
    routeParts.push(...textWords);
  }

  if (route.ariaLabel) {
    const ariaWords = route.ariaLabel.toLowerCase().split(/[\s\-_\/.,;:!?()"']+/).filter(Boolean);
    routeParts.push(...ariaWords);
  }

  if (routeParts.length === 0) return 0;

  // Count keyword overlaps
  let matchCount = 0;
  const routeSet = new Set(routeParts);

  for (const keyword of keywords) {
    if (routeSet.has(keyword)) {
      matchCount++;
    } else {
      // Partial match: check if any route part contains or is contained by the keyword
      for (const part of routeParts) {
        if (part.includes(keyword) || keyword.includes(part)) {
          matchCount += 0.5;
          break;
        }
      }
    }
  }

  // Normalize by keyword count for fair scoring
  return matchCount / keywords.length;
}

/**
 * Check if any test case keywords indicate registration-related content.
 *
 * @param {string[]} keywords - Extracted keywords from all test cases
 * @param {object[]} testCases - Original test cases to check for multi-word phrases
 * @returns {boolean}
 */
function hasRegistrationKeywords(keywords, testCases) {
  // Check single-word keywords
  for (const kw of keywords) {
    if (kw === 'registration' || kw === 'register' || kw === 'signup') {
      return true;
    }
  }

  // Check multi-word phrases in original test case text
  for (const tc of testCases) {
    const text = [
      tc.module || tc.Module || '',
      tc.title || tc.Title || '',
      tc.steps || tc.Steps || ''
    ].join(' ').toLowerCase();

    for (const phrase of REGISTRATION_KEYWORDS) {
      if (text.includes(phrase)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Scan a page for navigation links and return route information.
 *
 * @param {object} page - Playwright page object
 * @param {string} baseUrl - Base URL to filter internal links
 * @returns {Promise<Array<{ href: string, text: string, ariaLabel: string }>>}
 */
async function scanPageForLinks(page, baseUrl) {
  const baseOrigin = new URL(baseUrl).origin;

  const links = await page.evaluate((origin) => {
    const results = [];
    const seen = new Set();

    // Scan <a> tags
    const anchors = document.querySelectorAll('a[href]');
    for (const a of anchors) {
      const href = a.href;
      if (!href || seen.has(href)) continue;
      seen.add(href);

      // Only include internal links (same origin or relative)
      try {
        const url = new URL(href, window.location.origin);
        if (url.origin !== origin && url.origin !== window.location.origin) continue;
        // Skip hash-only and javascript: links
        if (href.startsWith('javascript:') || (href.startsWith('#') && href.length === 1)) continue;
      } catch {
        continue;
      }

      results.push({
        href,
        text: (a.textContent || '').trim().substring(0, 100),
        ariaLabel: a.getAttribute('aria-label') || ''
      });
    }

    // Scan elements with role="navigation" for additional link-like elements
    const navElements = document.querySelectorAll('[role="navigation"] a[href], nav a[href]');
    for (const a of navElements) {
      const href = a.href;
      if (!href || seen.has(href)) continue;
      seen.add(href);

      try {
        const url = new URL(href, window.location.origin);
        if (url.origin !== origin && url.origin !== window.location.origin) continue;
      } catch {
        continue;
      }

      results.push({
        href,
        text: (a.textContent || '').trim().substring(0, 100),
        ariaLabel: a.getAttribute('aria-label') || ''
      });
    }

    return results;
  }, baseOrigin);

  return links;
}

/**
 * Crawl navigation links up to depth 2 and max 50 unique internal links.
 *
 * @param {object} page - Playwright page object
 * @param {string} baseUrl - Base URL
 * @param {function} onLog - Log callback
 * @returns {Promise<Array<{ href: string, text: string, ariaLabel: string }>>}
 */
async function crawlNavLinks(page, baseUrl, onLog) {
  const MAX_LINKS = 50;
  const MAX_DEPTH = 2;
  const PAGE_TIMEOUT = 30000;

  const visitedPaths = new Set();
  const allLinks = [];
  const baseOrigin = new URL(baseUrl).origin;

  // Queue: [url, depth]
  const queue = [[baseUrl, 0]];
  visitedPaths.add(normalizeUrl(baseUrl));

  while (queue.length > 0 && allLinks.length < MAX_LINKS) {
    const [url, depth] = queue.shift();

    if (depth > MAX_DEPTH) continue;

    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT });
      await page.waitForTimeout(1000);
    } catch (err) {
      onLog?.(`[PAGE-NAV] ⚠ Failed to navigate to ${url}: ${err.message}`);
      continue;
    }

    const pageLinks = await scanPageForLinks(page, baseUrl);

    for (const link of pageLinks) {
      if (allLinks.length >= MAX_LINKS) break;

      const normalizedPath = normalizeUrl(link.href, baseUrl);
      if (visitedPaths.has(normalizedPath)) continue;
      visitedPaths.add(normalizedPath);

      // Only add internal links
      try {
        const linkUrl = new URL(link.href);
        if (linkUrl.origin !== baseOrigin) continue;
      } catch {
        // Relative link, treat as internal
      }

      allLinks.push(link);

      // Add to crawl queue if within depth limit
      if (depth + 1 <= MAX_DEPTH) {
        queue.push([link.href, depth + 1]);
      }
    }
  }

  return allLinks;
}

/**
 * Derive frontend routes to visit based on test case content and live navigation.
 *
 * @param {object} opts
 * @param {object} opts.page - Playwright page (authenticated)
 * @param {Array}  opts.testCases - Test cases to derive routes from
 * @param {string} opts.baseUrl - Frontend base URL
 * @param {function} [opts.onLog] - Log callback
 * @returns {Promise<Array<{ route: string, normalizedPath: string, testCaseIds: string[], source: string, matchScore: number }>>}
 */
async function deriveRoutes({ page, testCases, baseUrl, onLog }) {
  const log = (msg) => onLog?.(msg);
  const startTime = Date.now();
  const GLOBAL_TIMEOUT = 60000;
  const PAGE_TIMEOUT = 30000;

  log('[PAGE-NAV] Starting route derivation from test cases...');

  // Check timeout helper
  const checkTimeout = () => {
    if (Date.now() - startTime > GLOBAL_TIMEOUT) {
      throw new Error('TIMEOUT');
    }
  };

  try {
    // Step 1: Navigate to authenticated landing page
    checkTimeout();
    log(`[PAGE-NAV] Navigating to landing page: ${baseUrl}`);
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT });
    await page.waitForTimeout(1500);

    // Step 2: Scan navigation elements for available routes
    checkTimeout();
    log('[PAGE-NAV] Scanning navigation elements...');
    const discoveredLinks = await scanPageForLinks(page, baseUrl);
    log(`[PAGE-NAV] Found ${discoveredLinks.length} navigation links`);

    // Step 3: Extract keywords from all test cases
    checkTimeout();
    const allKeywords = [];
    const testCaseKeywords = new Map(); // testCaseId → keywords

    for (const tc of testCases) {
      const id = tc.id || tc.ID || '';
      const keywords = extractKeywords(tc);
      testCaseKeywords.set(id, keywords);
      allKeywords.push(...keywords);
    }

    const uniqueKeywords = [...new Set(allKeywords)];
    log(`[PAGE-NAV] Extracted ${uniqueKeywords.length} unique keywords from ${testCases.length} test cases`);

    // Step 4: Score discovered routes against test case keywords
    checkTimeout();
    const scoredRoutes = [];

    for (const link of discoveredLinks) {
      let bestScore = 0;
      const matchingTestCaseIds = [];

      for (const tc of testCases) {
        const id = tc.id || tc.ID || '';
        const keywords = testCaseKeywords.get(id) || [];
        const score = scoreRouteAgainstKeywords(link, keywords);

        if (score > 0.1) {
          matchingTestCaseIds.push(id);
          if (score > bestScore) bestScore = score;
        }
      }

      if (bestScore > 0.1) {
        scoredRoutes.push({
          route: link.href,
          normalizedPath: normalizeUrl(link.href, baseUrl),
          testCaseIds: matchingTestCaseIds,
          source: 'keyword',
          matchScore: bestScore
        });
      }
    }

    // Step 5: Special handling for registration keywords
    checkTimeout();
    if (hasRegistrationKeywords(uniqueKeywords, testCases)) {
      const registerPath = normalizeUrl('/register', baseUrl);
      const alreadyIncluded = scoredRoutes.some(r => r.normalizedPath === registerPath);

      if (!alreadyIncluded) {
        // Find test cases related to registration
        const regTestCaseIds = [];
        for (const tc of testCases) {
          const id = tc.id || tc.ID || '';
          const text = [
            tc.module || tc.Module || '',
            tc.title || tc.Title || '',
            tc.steps || tc.Steps || ''
          ].join(' ').toLowerCase();

          if (REGISTRATION_KEYWORDS.some(kw => text.includes(kw))) {
            regTestCaseIds.push(id);
          }
        }

        scoredRoutes.push({
          route: `${baseUrl.replace(/\/$/, '')}/register`,
          normalizedPath: registerPath,
          testCaseIds: regTestCaseIds,
          source: 'keyword',
          matchScore: 0.8
        });
        log('[PAGE-NAV] Added /register route (registration keywords detected)');
      }
    }

    // Step 6: Deduplicate by normalized URL path
    checkTimeout();
    const deduped = deduplicateRoutes(scoredRoutes);
    log(`[PAGE-NAV] ${deduped.length} unique routes after deduplication`);

    // Step 7: Fall back to crawling if no keyword matches found
    if (deduped.length === 0) {
      checkTimeout();
      log('[PAGE-NAV] No keyword matches — falling back to nav link crawling (depth 2, max 50)...');
      const crawledLinks = await crawlNavLinks(page, baseUrl, log);
      log(`[PAGE-NAV] Crawled ${crawledLinks.length} links as fallback`);

      const allTestCaseIds = testCases.map(tc => tc.id || tc.ID || '').filter(Boolean);

      for (const link of crawledLinks) {
        const normalizedPath = normalizeUrl(link.href, baseUrl);
        deduped.push({
          route: link.href,
          normalizedPath,
          testCaseIds: allTestCaseIds,
          source: 'nav-crawl',
          matchScore: 0
        });
      }

      // Deduplicate again after crawl
      const finalDeduped = deduplicateRoutes(deduped);
      log(`[PAGE-NAV] Route derivation complete: ${finalDeduped.length} routes resolved (fallback)`);
      return finalDeduped;
    }

    log(`[PAGE-NAV] Route derivation complete: ${deduped.length} routes resolved`);
    return deduped;

  } catch (err) {
    if (err.message === 'TIMEOUT') {
      log('[PAGE-NAV] ⚠ Route derivation timed out after 60 seconds — returning empty route list');
      return [];
    }
    throw err;
  }
}

/**
 * Deduplicate routes by normalized path, merging test case IDs and keeping highest score.
 *
 * @param {Array} routes - Array of route objects
 * @returns {Array} Deduplicated routes
 */
function deduplicateRoutes(routes) {
  const routeMap = new Map();

  for (const route of routes) {
    const key = route.normalizedPath;
    if (routeMap.has(key)) {
      const existing = routeMap.get(key);
      // Merge test case IDs
      const mergedIds = [...new Set([...existing.testCaseIds, ...route.testCaseIds])];
      existing.testCaseIds = mergedIds;
      // Keep highest score
      if (route.matchScore > existing.matchScore) {
        existing.matchScore = route.matchScore;
        existing.route = route.route;
        existing.source = route.source;
      }
    } else {
      routeMap.set(key, { ...route });
    }
  }

  return [...routeMap.values()];
}

module.exports = {
  deriveRoutes,
  // Exported for testing
  normalizeUrl,
  extractKeywords,
  scoreRouteAgainstKeywords,
  hasRegistrationKeywords,
  deduplicateRoutes,
  scanPageForLinks,
  crawlNavLinks
};
