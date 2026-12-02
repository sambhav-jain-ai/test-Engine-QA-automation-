/**
 * endpointDiscovery.js
 * ────────────────────
 * Discovers API endpoints by intercepting network traffic from the frontend SPA.
 * Used when XLSX test cases don't have an Endpoints column.
 *
 * Flow:
 *   1. Launch browser with authenticated session
 *   2. Navigate to each frontend route derived from test case modules
 *   3. Intercept all fetch/XHR requests → collect API endpoints
 *   4. Match discovered endpoints to test cases by module/title keywords
 *   5. Return enriched test cases with discovered endpoints
 */

'use strict';

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { info } = require('../utils/logger');

/**
 * Discover API endpoints by crawling the frontend and intercepting network calls.
 *
 * @param {object} opts
 * @param {object} opts.config - Full suite config
 * @param {object} opts.runtime - { bearerToken, storageStatePath }
 * @param {Array} opts.testCases - Array of test cases (without endpoints)
 * @param {function} [opts.onLog] - Log callback
 * @returns {Promise<Map<string, string[]>>} Map of module → discovered endpoint paths
 */
async function discoverEndpoints({ config, runtime, testCases, onLog }) {
  const log = (line) => { info(line); onLog?.(line); };
  const baseUrl = (config?.suites?.ui?.baseUrl || config?.baseUrl || '').replace(/\/$/, '');
  const apiBase = (config?.suites?.api?.baseUrl || '').replace(/\/$/, '');

  if (!baseUrl) {
    log('[DISCOVERY] ⚠ No frontend URL — cannot discover endpoints');
    return new Map();
  }

  log('[DISCOVERY] Starting endpoint discovery via network interception...');

  const discoveredEndpoints = new Map(); // route → Set of API paths
  const allApiCalls = [];
  let discoveredApiBase = '';

  let browser;
  try {
    browser = await chromium.launch({ headless: config?.execution?.headless !== false });

    const contextOptions = { ignoreHTTPSErrors: true };
    if (runtime?.storageStatePath && fs.existsSync(runtime.storageStatePath)) {
      contextOptions.storageState = runtime.storageStatePath;
    }

    const context = await browser.newContext(contextOptions);

    // Inject auth header for API calls
    if (runtime?.bearerToken) {
      await context.route('**/*', async (route) => {
        const request = route.request();
        const headers = await request.allHeaders();
        const url = request.url();
        const isApi = url.includes('/api/') || url.includes('/rest/') ||
          request.resourceType() === 'fetch' || request.resourceType() === 'xhr';
        if (isApi && !headers['authorization']) {
          await route.continue({ headers: { ...headers, 'authorization': `Bearer ${runtime.bearerToken}` } });
        } else {
          await route.continue();
        }
      });
    }

    const page = await context.newPage();
    page.setDefaultTimeout(10000);

    // Intercept all network requests to collect API endpoints
    // Capture ALL fetch/XHR — regardless of origin. The SPA may call a different backend.
    // We discover the backend URL from the actual network traffic.
    page.on('request', (request) => {
      const url = request.url();
      const method = request.method();
      const resourceType = request.resourceType();

      // Only capture fetch/XHR (not images, scripts, stylesheets)
      if (resourceType !== 'fetch' && resourceType !== 'xhr') return;

      // Skip static assets and the frontend itself
      if (/\.(js|css|png|jpg|svg|ico|woff|ttf)(\?|$)/.test(url)) return;

      try {
        const parsedUrl = new URL(url);
        const apiPath = parsedUrl.pathname;

        // Detect API calls — any request to a different port or with /api/ in path
        const isCrossOrigin = parsedUrl.port !== new URL(baseUrl).port || parsedUrl.hostname !== new URL(baseUrl).hostname;
        const hasApiPath = apiPath.includes('/api/') || apiPath.includes('/rest/');

        if (isCrossOrigin || hasApiPath) {
          // Auto-discover the backend base URL from the first API call
          if (!discoveredApiBase && (isCrossOrigin || hasApiPath)) {
            discoveredApiBase = parsedUrl.origin;
            log(`[DISCOVERY] 🔍 Auto-discovered backend: ${discoveredApiBase}`);
          }
          allApiCalls.push({ method, path: apiPath, fullUrl: url, origin: parsedUrl.origin });
        }
      } catch {}
    });

    // Determine which frontend routes to visit based on test case modules
    const modulesToRoutes = buildModuleRouteMap(testCases, baseUrl);
    log(`[DISCOVERY] Will visit ${modulesToRoutes.size} frontend routes`);

    // Navigate to each route and collect API calls
    for (const [module, route] of modulesToRoutes) {
      try {
        const beforeCount = allApiCalls.length;
        await page.goto(route, { waitUntil: 'networkidle', timeout: 15000 }).catch(() =>
          page.goto(route, { waitUntil: 'domcontentloaded', timeout: 10000 })
        );
        await page.waitForTimeout(2000); // Wait for async API calls

        const newCalls = allApiCalls.slice(beforeCount);
        if (newCalls.length > 0) {
          discoveredEndpoints.set(module, newCalls.map(c => c.path));
          log(`[DISCOVERY]   ${module} → ${route} → ${newCalls.length} API calls found`);
        } else {
          log(`[DISCOVERY]   ${module} → ${route} → no API calls detected`);
        }
      } catch (err) {
        log(`[DISCOVERY]   ⚠ ${module}: ${err.message}`);
      }
    }

    // Also try the dashboard/home to catch global API calls
    try {
      const beforeCount = allApiCalls.length;
      await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle', timeout: 12000 }).catch(() => {});
      await page.waitForTimeout(2000);
      const globalCalls = allApiCalls.slice(beforeCount);
      if (globalCalls.length > 0) {
        log(`[DISCOVERY]   Dashboard → ${globalCalls.length} global API calls`);
      }
    } catch {}

    await page.close();
    await context.close();
  } catch (err) {
    log(`[DISCOVERY] ⚠ Browser error: ${err.message}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
  }

  log(`[DISCOVERY] Total unique API paths discovered: ${allApiCalls.length}`);
  log(`[DISCOVERY] Backend API base: ${discoveredApiBase || 'not detected'}`);
  return { discoveredEndpoints, allApiCalls, discoveredApiBase };
}

/**
 * Match discovered endpoints to test cases that lack an Endpoints column.
 * Uses module name, title keywords, and API path patterns to find the best match.
 *
 * @param {Array} testCases - Test cases without endpoints
 * @param {Array} allApiCalls - All discovered API calls [{method, path, fullUrl}]
 * @param {object} config - Suite config
 * @returns {Array} Test cases with `endpoints` field populated
 */
function matchEndpointsToTestCases(testCases, allApiCalls, config) {
  // Deduplicate API paths
  const uniquePaths = [...new Set(allApiCalls.map(c => c.path))];

  // Build keyword → path index
  const pathIndex = uniquePaths.map(p => ({
    path: p,
    segments: p.toLowerCase().split('/').filter(s => s && !/^(api|v\d+|admin|core|identity|catalog|notification|manage|ops)$/.test(s)),
    resource: extractResource(p)
  }));

  return testCases.map(tc => {
    if (tc.endpoints && String(tc.endpoints).trim()) {
      return tc; // Already has endpoints — don't override
    }

    const module = (tc.module || tc.Module || '').toLowerCase();
    const title = (tc.title || tc.Title || '').toLowerCase();
    const steps = (tc.steps || tc.Steps || '').toLowerCase();
    const blob = `${module} ${title} ${steps}`;

    // Score each discovered path against this test case
    const scored = pathIndex.map(({ path, segments, resource }) => {
      let score = 0;

      // Module name match (strongest signal)
      if (resource && module.includes(resource)) score += 10;
      if (resource && title.includes(resource)) score += 5;

      // Keyword matches in path segments
      for (const seg of segments) {
        if (blob.includes(seg)) score += 3;
      }

      // Action keyword matching
      if (/create|add|upload/.test(title) && /POST/.test(getMethodForPath(path, title))) score += 2;
      if (/list|get|fetch|view/.test(title) && path.split('/').length <= 5) score += 2;
      if (/update|edit|patch/.test(title) && !/\{/.test(path)) score += 1;
      if (/delete|remove/.test(title) && path.split('/').length <= 5) score += 1;

      return { path, score };
    });

    // Get the best match(es)
    scored.sort((a, b) => b.score - a.score);
    const bestMatch = scored[0];

    if (bestMatch && bestMatch.score >= 5) {
      tc.endpoints = bestMatch.path;
      tc._discoveredEndpoint = true;
      tc._matchScore = bestMatch.score;
    }

    return tc;
  });
}

/**
 * Build a map of module names to frontend routes to visit.
 */
function buildModuleRouteMap(testCases, baseUrl) {
  const moduleRoutes = new Map();
  const MODULE_TO_PATH = {
    'booking': '/bookings', 'bookings': '/bookings', 'admin bookings': '/bookings',
    'rider': '/riders', 'riders': '/riders', 'admin riders': '/riders',
    'vehicle': '/vehicles', 'vehicles': '/vehicles', 'admin vehicles': '/vehicles',
    'driver': '/drivers', 'drivers': '/drivers',
    'user': '/users', 'users': '/users',
    'role': '/roles', 'roles': '/roles', 'admin roles': '/roles',
    'permission': '/permissions', 'permissions': '/permissions',
    'station': '/stations', 'stations': '/stations',
    'master': '/masters', 'masters': '/masters',
    'profile': '/profile', 'admin profile': '/profile',
    'dashboard': '/dashboard', 'admin auth': '/dashboard',
    'security': '/dashboard', 'rbac': '/dashboard',
    'validation': '/dashboard', 'concurrency': '/dashboard',
    'notification': '/notifications', 'campaign': '/campaigns',
    'intellicar': '/intellicar', 'maintenance': '/maintenance',
  };

  const modules = [...new Set(testCases.map(tc => (tc.module || tc.Module || '').trim()))].filter(Boolean);

  for (const mod of modules) {
    const key = mod.toLowerCase();
    // Try exact, then without "Admin " prefix, then first word, then last word
    const route = MODULE_TO_PATH[key]
      || MODULE_TO_PATH[key.replace(/^admin\s+/, '')]
      || MODULE_TO_PATH[key.split(/\s+/)[0]]
      || MODULE_TO_PATH[key.split(/\s+/).pop()]
      || '/dashboard';

    moduleRoutes.set(mod, `${baseUrl}${route}`);
  }

  return moduleRoutes;
}

/**
 * Extract the primary resource name from an API path.
 * e.g., /api/core/admin/bookings/{id} → "bookings"
 */
function extractResource(apiPath) {
  const segments = apiPath.split('/').filter(s =>
    s && !s.startsWith('{') && !/^(api|v\d+|admin|core|identity|catalog|notification|manage|ops|auth)$/.test(s)
  );
  // Find the last meaningful resource segment (typically a plural noun)
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i].toLowerCase();
    if (seg.length > 2 && !seg.startsWith(':') && !/^\d+$/.test(seg)) {
      return seg;
    }
  }
  return '';
}

/**
 * Infer HTTP method from path + title context.
 */
function getMethodForPath(path, title) {
  if (/create|add|upload|submit|login|register/.test(title)) return 'POST';
  if (/update|edit|patch|change/.test(title)) return 'PATCH';
  if (/delete|remove/.test(title)) return 'DELETE';
  return 'GET';
}

module.exports = { discoverEndpoints, matchEndpointsToTestCases };
