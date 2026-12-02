/**
 * interactiveDiscovery.js — Interactive Endpoint Discovery Orchestrator
 * ─────────────────────────────────────────────────────────────────────
 * Coordinates all subcomponents to actively discover backend API endpoints
 * by navigating frontend pages, interacting with UI elements, and capturing
 * the resulting network traffic.
 *
 * Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 8.1, 8.3, 8.5, 9.4
 */

'use strict';

const { chromium } = require('playwright');
const fs = require('fs');
const { createTrafficInterceptor } = require('./trafficInterceptor');
const { deriveRoutes } = require('./pageNavigator');
const { interactWithPage } = require('./uiInteractor');
const { resolveApiOrigin } = require('./apiOriginResolver');
const { matchEndpointsToTestCases } = require('./endpointMapper');
const { SAFETY_CONFIG } = require('./safetyConfig');

const GLOBAL_TIMEOUT = SAFETY_CONFIG.globalTimeout; // 120 seconds
const PAGE_NAV_TIMEOUT = 30000; // 30 seconds per page navigation

/**
 * Discover API endpoints by actively interacting with the frontend application.
 *
 * @param {object} opts
 * @param {object} opts.config - Full suite config
 * @param {object} opts.runtime - { bearerToken, storageStatePath }
 * @param {Array}  opts.testCases - Array of test case rows
 * @param {function} [opts.onLog] - Log callback
 * @returns {Promise<{ discoveredEndpoints: Map, allApiCalls: Array, discoveredApiBase: string }>}
 *
 * Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 8.1, 8.3, 8.5, 9.4
 */
async function discoverEndpoints({ config, runtime, testCases, onLog, _deps }) {
  const log = (msg) => onLog?.(`[INTERACTIVE-DISCOVERY] ${msg}`);
  const baseUrl = (config?.suites?.ui?.baseUrl || config?.baseUrl || '').replace(/\/$/, '');
  const bearerToken = runtime?.bearerToken || null;
  const storageStatePath = runtime?.storageStatePath || null;

  // Dependency injection for testability (internal; not part of public API)
  const deps = _deps || {};
  const _chromium = deps.chromium || chromium;
  const _fs = deps.fs || fs;
  const _createTrafficInterceptor = deps.createTrafficInterceptor || createTrafficInterceptor;
  const _deriveRoutes = deps.deriveRoutes || deriveRoutes;
  const _interactWithPage = deps.interactWithPage || interactWithPage;
  const _resolveApiOrigin = deps.resolveApiOrigin || resolveApiOrigin;
  const _matchEndpointsToTestCases = deps.matchEndpointsToTestCases || matchEndpointsToTestCases;

  if (!baseUrl) {
    log('⚠ No frontend URL configured — cannot discover endpoints');
    return { discoveredEndpoints: new Map(), allApiCalls: [], discoveredApiBase: '' };
  }

  log('Starting interactive endpoint discovery...');
  log(`Frontend base URL: ${baseUrl}`);
  log(`Auth token available: ${!!bearerToken}`);
  log(`Storage state available: ${!!(storageStatePath && _fs.existsSync(storageStatePath))}`);

  let browser = null;
  let context = null;

  // Enforce global timeout via Promise.race
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error('TIMEOUT: Interactive discovery exceeded 120-second limit')), GLOBAL_TIMEOUT);
    // Unref the timer so it doesn't keep the process alive if discovery resolves first
    if (timeoutId && typeof timeoutId.unref === 'function') {
      timeoutId.unref();
    }
  });

  try {
    const result = await Promise.race([
      _runDiscovery({ config, runtime, testCases, baseUrl, bearerToken, storageStatePath, log, onLog, _chromium, _fs, _createTrafficInterceptor, _deriveRoutes, _interactWithPage, _resolveApiOrigin, _matchEndpointsToTestCases, setBrowser: (b) => { browser = b; }, setContext: (c) => { context = c; } }),
      timeoutPromise
    ]);
    clearTimeout(timeoutId);
    return result;
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.message && err.message.includes('TIMEOUT')) {
      log('⚠ Discovery timed out after 120 seconds');
    } else {
      log(`⚠ Discovery error: ${err.message}`);
    }
    return { discoveredEndpoints: new Map(), allApiCalls: [], discoveredApiBase: '' };
  } finally {
    // Discard browser context — no persistent client state (Req 9.4)
    if (context) {
      try { await context.close(); } catch (_) {}
    }
    if (browser) {
      try { await browser.close(); } catch (_) {}
    }
    log('Browser context discarded');
  }
}

/**
 * Internal discovery execution (separated from timeout/cleanup logic).
 */
async function _runDiscovery({ config, runtime, testCases, baseUrl, bearerToken, storageStatePath, log, onLog, _chromium, _fs, _createTrafficInterceptor, _deriveRoutes, _interactWithPage, _resolveApiOrigin, _matchEndpointsToTestCases, setBrowser, setContext }) {
  const frontendOrigin = new URL(baseUrl).origin;

  // Step 1: Launch browser (Req 8.3 — headless for performance)
  log('Launching browser...');
  const browser = await _chromium.launch({
    headless: config?.execution?.headless !== false
  });
  setBrowser(browser);

  // Step 2: Create context with storage state (Req 7.2) and base auth
  log('Creating browser context...');
  const contextOptions = { ignoreHTTPSErrors: true };

  // Load storage state if available (Req 7.2)
  if (storageStatePath && _fs.existsSync(storageStatePath)) {
    contextOptions.storageState = storageStatePath;
    log('Loaded storage state from prior authentication');
  }

  // Note on auth header scoping (Req 7.5):
  // We set bearer token in extraHTTPHeaders initially so all first-pass requests
  // include auth. After API origin resolution, auth was already sent. For strict
  // req 7.5 compliance, we also set up route-based interception for subsequent
  // navigation passes (re-visiting 401 pages).
  if (bearerToken) {
    contextOptions.extraHTTPHeaders = {
      'Authorization': `Bearer ${bearerToken}`
    };
    log('Bearer token set on browser context');
  }

  const context = await browser.newContext(contextOptions);
  setContext(context);

  // Step 3: Create page
  const page = await context.newPage();
  page.setDefaultTimeout(PAGE_NAV_TIMEOUT);

  // Step 4: Register dialog handler — dismiss all native dialogs (Req 9.3)
  page.on('dialog', async (dialog) => {
    try { await dialog.dismiss(); } catch (_) {}
  });

  // Step 5: Create TrafficInterceptor and attach to page (Req 3.x)
  log('Attaching traffic interceptor...');
  const trafficInterceptor = _createTrafficInterceptor({ frontendBaseUrl: baseUrl });
  trafficInterceptor.attachToPage(page);

  // Step 6: Derive routes from test cases using PageNavigator (Req 1.x)
  log('Deriving routes from test cases...');
  const routes = await _deriveRoutes({
    page,
    testCases,
    baseUrl,
    onLog
  });
  log(`Resolved ${routes.length} routes to visit`);

  // Step 7: For each route — navigate and interact
  const pagesWith401 = [];

  for (let i = 0; i < routes.length; i++) {
    const routeInfo = routes[i];
    const routeUrl = routeInfo.route || routeInfo;
    log(`Visiting route ${i + 1}/${routes.length}: ${routeUrl}`);

    try {
      // Navigate to route (Req 7.3 — proceed without token on public pages)
      const response = await page.goto(routeUrl, {
        waitUntil: 'domcontentloaded',
        timeout: PAGE_NAV_TIMEOUT
      });

      // Wait briefly for initial network activity
      await page.waitForTimeout(1500);

      // Check for login redirect (Req 7.4)
      const currentUrl = page.url();
      if (_isLoginRedirect(currentUrl, routeUrl)) {
        if (!bearerToken && !storageStatePath) {
          log(`⚠ Redirected to login from ${routeUrl} — skipping (no auth available)`);
          continue;
        }
        // If we have auth but still got redirected, the session may be invalid
        log(`⚠ Redirected to login from ${routeUrl} — possible expired session`);
      }

      // Check for 401 response (Req 7.6)
      if (response && response.status() === 401) {
        pagesWith401.push(routeUrl);
        log(`⚠ Got 401 on ${routeUrl} — marking as auth-required, continuing`);
        continue;
      }

      // Use UIInteractor to interact with the page (Req 2.x)
      log(`Interacting with page elements on: ${routeUrl}`);
      await _interactWithPage({
        page,
        trafficInterceptor,
        safetyConfig: SAFETY_CONFIG,
        onLog: (msg) => onLog?.(msg)
      });

    } catch (err) {
      log(`⚠ Error on route ${routeUrl}: ${err.message}`);
      continue;
    }
  }

  // Step 8: Collect all captured API calls
  const rawCalls = trafficInterceptor.getAllCalls();
  log(`Captured ${rawCalls.length} network calls total`);

  // Step 9: Resolve API origin (Req 4.x)
  // First check if config already has a backend API URL (user-provided or from prior discovery)
  const configuredApiBase = (config?.suites?.api?.baseUrl || '').replace(/\/$/, '');
  let discoveredApiBase = '';

  if (configuredApiBase && configuredApiBase !== frontendOrigin && configuredApiBase !== baseUrl) {
    // User explicitly provided a different backend URL — trust it
    discoveredApiBase = configuredApiBase;
    log(`Using configured API base URL: ${discoveredApiBase} (provided by user)`);
  } else {
    // Try to resolve from captured traffic
    log('Resolving backend API origin from captured traffic...');
    const originResult = _resolveApiOrigin(rawCalls, frontendOrigin);
    discoveredApiBase = originResult.apiBase || '';
    log(`API origin resolved: ${discoveredApiBase || '(not detected)'} (confidence: ${originResult.confidence})`);
  }

  // Step 10: Set up route-based auth header scoping (Req 7.5)
  // Now that we know the API origin, set up precise auth scoping for any
  // subsequent requests (e.g., if we re-visit 401 pages).
  if (discoveredApiBase && bearerToken) {
    // Remove the blanket auth header and add scoped route interception
    await context.setExtraHTTPHeaders({});
    await page.route('**/*', async (route) => {
      try {
        const requestUrl = new URL(route.request().url());
        if (requestUrl.origin === discoveredApiBase && bearerToken) {
          await route.continue({
            headers: { ...route.request().headers(), 'Authorization': `Bearer ${bearerToken}` }
          });
        } else {
          await route.continue();
        }
      } catch (_) {
        await route.continue();
      }
    });
    log('Auth header scoped to resolved API origin');

    // Re-visit pages that returned 401 with properly scoped auth
    if (pagesWith401.length > 0) {
      log(`Re-visiting ${pagesWith401.length} page(s) that returned 401...`);
      for (const routeUrl of pagesWith401) {
        try {
          await page.goto(routeUrl, { waitUntil: 'domcontentloaded', timeout: PAGE_NAV_TIMEOUT });
          await page.waitForTimeout(1500);

          // Check if still getting 401 or login redirect
          const currentUrl = page.url();
          if (_isLoginRedirect(currentUrl, routeUrl)) {
            log(`⚠ Still redirected to login on retry: ${routeUrl}`);
            continue;
          }

          await _interactWithPage({
            page,
            trafficInterceptor,
            safetyConfig: SAFETY_CONFIG,
            onLog: (msg) => onLog?.(msg)
          });
        } catch (err) {
          log(`⚠ Retry error on ${routeUrl}: ${err.message}`);
        }
      }
    }
  }

  // Collect final traffic (may include calls from 401 retry pass)
  const allApiCalls = trafficInterceptor.getAllCalls().map(call => ({
    method: call.method,
    path: call.path,
    fullUrl: call.fullUrl,
    origin: call.origin,
    // Preserve interaction context for EndpointMapper
    pageRoute: call.pageRoute || '',
    elementText: call.elementText || '',
    elementSelector: call.elementSelector || '',
    interactionId: call.interactionId || null,
    interactionType: call.interactionType || '',
    responseStatus: call.responseStatus
  }));

  log(`Total API calls for mapping: ${allApiCalls.length}`);

  // If no API calls were captured, emit diagnostic guidance
  if (allApiCalls.length === 0) {
    log('⚠ No API calls were captured during interactive discovery.');
    log('  Possible reasons:');
    log('  - The frontend may be behind a CDN (CloudFront) that blocks non-cacheable requests');
    log('  - The backend API is on a different origin that was never called during UI interaction');
    log('  - Form submissions require specific valid data (e.g., IEC codes, OTP) that synthetic data cannot satisfy');
    log('  Recommendation: Provide the backend API URL via the "backend_url" field, or populate the Endpoints column in your XLSX.');
  }

  // Step 11: Use EndpointMapper to match calls to test cases (Req 5.x)
  log('Mapping discovered endpoints to test cases...');
  const mappedTestCases = _matchEndpointsToTestCases(testCases, allApiCalls, config);

  // Step 12: Build discoveredEndpoints Map from mapped results
  const discoveredEndpoints = new Map();
  for (const tc of mappedTestCases) {
    const id = tc.id || tc.ID || '';
    const module = tc.module || tc.Module || '';
    const endpoint = tc.endpoints || '';

    if (endpoint && endpoint.trim()) {
      const key = module || id;
      if (!discoveredEndpoints.has(key)) {
        discoveredEndpoints.set(key, []);
      }
      discoveredEndpoints.get(key).push(endpoint.trim());
    }
  }

  log(`Discovery complete: ${discoveredEndpoints.size} modules with endpoints, ${allApiCalls.length} total API calls`);
  log('Emitting progress: discovery phase finished');

  // Step 13: Return results (Req 8.1)
  return { discoveredEndpoints, allApiCalls, discoveredApiBase };
}

/**
 * Check if the current URL indicates a login redirect.
 * @param {string} currentUrl - The URL after navigation
 * @param {string} intendedUrl - The URL we attempted to navigate to
 * @returns {boolean}
 */
function _isLoginRedirect(currentUrl, intendedUrl) {
  try {
    const current = new URL(currentUrl);
    const intended = new URL(intendedUrl);
    // If the current path contains /login and we didn't intend to go there
    if (current.pathname.toLowerCase().includes('/login') &&
        !intended.pathname.toLowerCase().includes('/login')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

module.exports = { discoverEndpoints };
