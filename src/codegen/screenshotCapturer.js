/**
 * screenshotCapturer.js
 * ──────────────────────
 * Manages a Playwright browser instance for capturing screenshots
 * before and after each test case. Also provides live preview frames.
 *
 * The browser uses the authenticated storage state so screenshots
 * show the actual logged-in view of the target application.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { info } = require('../utils/logger');

const EVIDENCE_BASE = path.resolve(process.cwd(), 'evidence', 'codegen-suite');

/**
 * Determine frontend route for screenshots.
 * Derives a meaningful UI route from the API endpoint path by stripping
 * prefixes, parameters, and action suffixes to find the resource segment.
 * Falls back to caseModule name if path parsing yields no result.
 * Returns '/' when no meaningful route can be derived.
 */
function guessUiRoute(endpointPath, caseModule) {
  // Handle null/undefined/non-string gracefully
  if (!endpointPath || typeof endpointPath !== 'string') {
    return _deriveFromModule(caseModule);
  }

  let cleaned = endpointPath.trim();
  if (!cleaned) return _deriveFromModule(caseModule);

  // Strip HTTP method prefix if present (e.g., "GET /admin/bookings")
  cleaned = cleaned.replace(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i, '');

  // Ensure leading slash
  if (!cleaned.startsWith('/')) cleaned = '/' + cleaned;

  // Strip known API prefixes (order matters — longest first)
  const apiPrefixes = ['/api/identity/admin', '/api/identity', '/api/admin', '/api', '/admin'];
  let prefixStripped = false;
  for (const prefix of apiPrefixes) {
    if (cleaned.toLowerCase().startsWith(prefix.toLowerCase())) {
      cleaned = cleaned.slice(prefix.length);
      prefixStripped = true;
      break;
    }
  }

  // Strip version segments (/v1, /v2, /v3, etc.)
  if (/^\/v\d+/i.test(cleaned)) {
    cleaned = cleaned.replace(/^\/v\d+/i, '');
    prefixStripped = true;
  }

  // Ensure leading slash after stripping
  if (!cleaned.startsWith('/')) cleaned = '/' + cleaned;

  // Split into segments and filter
  const segments = cleaned.split('/').filter(Boolean);

  if (segments.length === 0) return _deriveFromModule(caseModule);

  // Known non-routeable utility segments
  const NON_ROUTEABLE = new Set([
    'login', 'logout', 'health', 'healthz', 'ready', 'readyz',
    'ping', 'status', 'favicon.ico', 'robots.txt', 'sitemap.xml',
    'oauth', 'auth', 'verify', 'reset-password', 'forgot-password',
    'register', 'signup', 'confirm-email', 'verify-otp', 'resend-otp',
    'refresh-token', 'callback'
  ]);

  // Action suffixes that should be stripped (not resources themselves)
  const ACTION_SUFFIXES = new Set([
    'export', 'template', 'approve', 'verify-otp', 'resend-otp',
    'reject', 'cancel', 'confirm', 'activate', 'deactivate',
    'archive', 'restore', 'download', 'upload', 'import',
    'refresh-token', 'verify', 'reset', 'count', 'stats',
    'summary', 'bulk', 'batch'
  ]);

  // UUID pattern
  const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // Filter out parameter segments, UUIDs, and action suffixes to find resource
  const resourceSegments = segments.filter(seg => {
    // Skip path parameters like :id, :userId
    if (seg.startsWith(':')) return false;
    // Skip path parameters like {id}, {vehicleId}
    if (seg.startsWith('{') && seg.endsWith('}')) return false;
    // Skip pure numeric IDs
    if (/^\d+$/.test(seg)) return false;
    // Skip UUIDs
    if (UUID_PATTERN.test(seg)) return false;
    // Skip action suffixes
    if (ACTION_SUFFIXES.has(seg.toLowerCase())) return false;
    return true;
  });

  // Find the first segment that qualifies as a resource (not a utility path)
  for (const seg of resourceSegments) {
    const lower = seg.toLowerCase();
    // If it's a non-routeable utility segment, skip
    if (NON_ROUTEABLE.has(lower)) continue;
    // A resource segment is typically a plural noun or a known entity name
    // We accept it as a resource if it's not in the non-routeable list
    // and the path had meaningful content after prefix stripping
    if (_isResourceSegment(lower, prefixStripped)) {
      return '/' + lower;
    }
  }

  // No resource found from path — try module fallback
  return _deriveFromModule(caseModule);
}

/**
 * Check if a segment looks like a resource name.
 * Resources are typically plural nouns (end in 's') or known resource patterns.
 * Only accepts alphabetic segments (with hyphens allowed).
 * @param {string} segment - lowercase segment to check
 * @param {boolean} allowHeuristic - whether to use plural noun heuristic (only when path had API prefix)
 */
function _isResourceSegment(segment, allowHeuristic) {
  // Must be purely alphabetic (allow hyphens for kebab-case like 'line-items')
  if (!/^[a-z][a-z-]*[a-z]$/.test(segment) && !/^[a-z]+$/.test(segment)) {
    return false;
  }

  // Known resource names (common in admin panels)
  const KNOWN_RESOURCES = new Set([
    'bookings', 'users', 'vehicles', 'drivers', 'riders', 'trips',
    'payments', 'invoices', 'reports', 'settings', 'notifications',
    'orders', 'products', 'customers', 'dashboard', 'analytics',
    'roles', 'permissions', 'categories', 'tags', 'comments',
    'messages', 'tickets', 'accounts', 'transactions', 'subscriptions',
    'profiles', 'documents', 'files', 'images', 'media',
    'campaigns', 'leads', 'contacts', 'events', 'sessions',
    'logs', 'audits', 'reviews', 'ratings', 'coupons', 'promotions'
  ]);

  if (KNOWN_RESOURCES.has(segment)) return true;

  // Only apply plural noun heuristic when path had a recognized API prefix
  // This prevents random strings from being treated as resources
  if (allowHeuristic && segment.length > 3 && segment.endsWith('s')
      && !segment.endsWith('ss') && !segment.endsWith('us') && !segment.endsWith('is')) {
    return true;
  }

  return false;
}

/**
 * Attempt to derive a route from the caseModule name.
 * e.g., "User Management" → /users, "Booking" → /bookings, "Vehicle" → /vehicles
 * Only returns a route for known resource-related module names.
 */
function _deriveFromModule(caseModule) {
  if (!caseModule || typeof caseModule !== 'string') return '/';

  const cleaned = caseModule.trim().toLowerCase();
  if (!cleaned) return '/';

  // Module name must contain at least one alphabetic character to be considered
  if (!/[a-z]/.test(cleaned)) return '/';

  // Map of known module names to their route equivalents
  const MODULE_TO_ROUTE = {
    'booking': '/bookings',
    'bookings': '/bookings',
    'admin bookings': '/bookings',
    'user': '/users',
    'users': '/users',
    'user management': '/users',
    'vehicle': '/vehicles',
    'vehicles': '/vehicles',
    'admin vehicles': '/vehicles',
    'driver': '/drivers',
    'drivers': '/drivers',
    'rider': '/riders',
    'riders': '/riders',
    'admin riders': '/riders',
    'trip': '/trips',
    'trips': '/trips',
    'payment': '/payments',
    'payments': '/payments',
    'invoice': '/invoices',
    'invoices': '/invoices',
    'order': '/orders',
    'orders': '/orders',
    'product': '/products',
    'products': '/products',
    'customer': '/customers',
    'customers': '/customers',
    'notification': '/notifications',
    'notifications': '/notifications',
    'report': '/reports',
    'reports': '/reports',
    'setting': '/settings',
    'settings': '/settings',
    'analytics': '/analytics',
    'dashboard': '/dashboard',
    'category': '/categories',
    'categories': '/categories',
    'tag': '/tags',
    'tags': '/tags',
    'comment': '/comments',
    'comments': '/comments',
    'message': '/messages',
    'messages': '/messages',
    'ticket': '/tickets',
    'tickets': '/tickets',
    'account': '/accounts',
    'accounts': '/accounts',
    'transaction': '/transactions',
    'transactions': '/transactions',
    'subscription': '/subscriptions',
    'subscriptions': '/subscriptions',
    'profile': '/profiles',
    'profiles': '/profiles',
    'admin profile': '/profile',
    'document': '/documents',
    'documents': '/documents',
    'campaign': '/campaigns',
    'campaigns': '/campaigns',
    'lead': '/leads',
    'leads': '/leads',
    'contact': '/contacts',
    'contacts': '/contacts',
    'event': '/events',
    'events': '/events',
    'session': '/sessions',
    'sessions': '/sessions',
    'role': '/roles',
    'roles': '/roles',
    'admin roles': '/roles',
    'permission': '/permissions',
    'permissions': '/permissions',
    'admin permissions': '/permissions',
    'station': '/stations',
    'stations': '/stations',
    'admin stations': '/stations',
    'master': '/masters',
    'masters': '/masters',
    'admin masters': '/masters',
    'maintenance': '/maintenance',
    'admin maintenance': '/maintenance',
    'intellicar': '/intellicar',
    'admin intellicar': '/intellicar',
    'admin auth': '/dashboard',
    'admin variant images': '/vehicles',
    'security': '/dashboard',
    'validation': '/dashboard',
    'concurrency': '/dashboard',
    'rbac': '/dashboard'
  };

  // Try exact match first
  if (Object.prototype.hasOwnProperty.call(MODULE_TO_ROUTE, cleaned)) {
    return MODULE_TO_ROUTE[cleaned];
  }

  // Try without "admin " prefix (e.g., "Admin Bookings" → lookup "bookings")
  const withoutAdmin = cleaned.replace(/^admin\s+/, '');
  if (withoutAdmin !== cleaned && Object.prototype.hasOwnProperty.call(MODULE_TO_ROUTE, withoutAdmin)) {
    return MODULE_TO_ROUTE[withoutAdmin];
  }

  // Try first word of multi-word module names
  const firstWord = cleaned.split(/\s+/)[0];
  if (Object.prototype.hasOwnProperty.call(MODULE_TO_ROUTE, firstWord)) {
    return MODULE_TO_ROUTE[firstWord];
  }

  // Try last word (e.g., "Admin Bookings" → "bookings")
  const words = cleaned.split(/\s+/);
  const lastWord = words[words.length - 1];
  if (lastWord !== firstWord && Object.prototype.hasOwnProperty.call(MODULE_TO_ROUTE, lastWord)) {
    return MODULE_TO_ROUTE[lastWord];
  }

  return '/';
}

/**
 * Wait for page to be fully loaded — network idle + no visible spinners.
 */
async function waitForPageReady(page, timeout = 5000) {
  try {
    // Wait for network to settle (short timeout — don't block if SPA retries failed calls)
    await page.waitForLoadState('networkidle', { timeout: Math.min(timeout, 5000) }).catch(() => {});

    // Brief wait for SPA rendering
    await page.waitForTimeout(800);
  } catch {
    // Timeout is OK — proceed with whatever state we have
    await page.waitForTimeout(500);
  }
}

/**
 * Create a screenshot capturer instance for a single run.
 */
function createScreenshotCapturer({ runId, config, runtime, onLog }) {
  const log = (line) => { info(line); onLog?.(line); };
  const evidenceDir = path.join(EVIDENCE_BASE, runId);
  let baseUrl = config?.suites?.ui?.baseUrl || config?.baseUrl || '';
  baseUrl = baseUrl.replace(/^(https?):\/([^/])/, '$1://$2');

  let browser = null;
  let page = null;
  let currentCaseId = '';
  let currentCaseTitle = '';
  let latestFramePath = '';
  let frameInterval = null;
  let initialized = false;
  let lastNavigatedRoute = '';

  return {
    async init() {
      try {
        fs.mkdirSync(evidenceDir, { recursive: true });

        browser = await chromium.launch({
          headless: config?.execution?.headless !== false
        });

        const contextOptions = { ignoreHTTPSErrors: true };

        // Use storageStatePath if available (from UI auth — provides real authenticated session)
        if (runtime?.storageStatePath && fs.existsSync(runtime.storageStatePath)) {
          contextOptions.storageState = runtime.storageStatePath;
          log(`[SCREENSHOT] Using authenticated storage state`);
        }

        const context = await browser.newContext(contextOptions);

        // Inject Authorization header into all API requests from the browser.
        // This ensures the SPA's auth-check API calls succeed even without storageState.
        if (runtime?.bearerToken) {
          await context.route('**/*', async (route) => {
            const request = route.request();
            const headers = await request.allHeaders();
            const url = request.url();
            const isApiRequest = url.includes('/api/') || url.includes('/rest/') ||
              request.resourceType() === 'fetch' || request.resourceType() === 'xhr';

            if (isApiRequest && !headers['authorization']) {
              await route.continue({ headers: { ...headers, 'authorization': `Bearer ${runtime.bearerToken}` } });
            } else {
              await route.continue();
            }
          });
        }

        page = await context.newPage();
        page.setDefaultTimeout(15000);

        if (baseUrl) {
          // If no storageState, inject token into localStorage before navigation
          if (runtime?.bearerToken && (!runtime.storageStatePath || !fs.existsSync(runtime.storageStatePath))) {
            await page.addInitScript((token) => {
              try { localStorage.setItem('accessToken', token); } catch {}
              try { localStorage.setItem('token', token); } catch {}
              try { localStorage.setItem('auth', JSON.stringify({ accessToken: token, token, isAuthenticated: true })); } catch {}
            }, runtime.bearerToken);
          }

          // Navigate to base URL
          try {
            await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
          } catch (navErr) {
            log(`[SCREENSHOT] ⚠ Initial navigation: ${navErr.message}`);
          }
          await waitForPageReady(page, 8000);

          // If still on login page, try navigating to /home or /dashboard directly
          if (/\/login/i.test(page.url())) {
            const escapeRoutes = ['/home', '/dashboard', '/bookings', '/admin', '/'];
            for (const route of escapeRoutes) {
              try {
                await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded', timeout: 8000 });
                await waitForPageReady(page, 4000);
                if (!/\/login|\/otp|\/verify/i.test(page.url())) {
                  log(`[SCREENSHOT] ✓ Authenticated at: ${page.url()}`);

                  // Save this authenticated state for future navigations
                  try {
                    const statePath = path.join(evidenceDir, '_browser-state.json');
                    await context.storageState({ path: statePath });
                    runtime.storageStatePath = statePath;
                    log(`[SCREENSHOT] Saved browser state for screenshot reuse`);
                  } catch {}

                  break;
                }
              } catch {}
            }
          }

          if (/\/login/i.test(page.url())) {
            log(`[SCREENSHOT] ⚠ Browser stuck on login — screenshots will show login page`);
          }

          lastNavigatedRoute = '/';
          log(`[SCREENSHOT] Browser ready at: ${page.url()}`);
        }

        initialized = true;
        log('[SCREENSHOT] Browser initialized for screenshot capture');
      } catch (err) {
        log(`[SCREENSHOT] ⚠ Failed to initialize browser: ${err.message}`);
        initialized = false;
      }
    },

    /**
     * Capture a "before" screenshot for a test case.
     * Navigates to the relevant frontend page based on the test's endpoint/module.
     */
    async captureBefore(caseId, caseTitle, testCase) {
      if (!initialized || !page) return null;

      // Check if the page/browser is still alive
      try {
        await page.evaluate(() => true);
      } catch {
        // Page is dead — mark as uninitialized so we stop trying
        initialized = false;
        return null;
      }

      currentCaseId = caseId;
      currentCaseTitle = caseTitle;

      const filePath = path.join(evidenceDir, `${caseId}-before.png`);

      try {
        // Determine the best UI route for this test case
        const endpoints = testCase?.endpoints || [];
        const firstEndpoint = Array.isArray(endpoints) ? (endpoints[0] || '') : String(endpoints);
        const endpointPath = typeof firstEndpoint === 'string' ? firstEndpoint.replace(/^(GET|POST|PATCH|PUT|DELETE)\s+/, '') : (firstEndpoint.rawPath || '');
        const mod = testCase?.module || testCase?.Module || '';
        const targetRoute = guessUiRoute(endpointPath, mod);

        // Only navigate if route changed AND it's not '/' (stay-on-current-page signal)
        if (baseUrl && targetRoute !== '/' && targetRoute !== lastNavigatedRoute) {
          const fullUrl = `${baseUrl}${targetRoute}`;
          try {
            await page.goto(fullUrl, { waitUntil: 'networkidle', timeout: 12000 });
          } catch {
            await page.goto(fullUrl, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
          }
          await waitForPageReady(page, 6000);

          // If redirected to login, wait briefly and retry — the route interceptor
          // authenticates API calls, so the SPA may just need a moment to process
          const afterNavUrl = page.url();
          if (/\/login|\/otp|\/verify/i.test(afterNavUrl) && runtime?.bearerToken) {
            // Retry: go back to the target route (interceptor already authenticated the /auth/me call)
            await page.waitForTimeout(1000);
            try {
              await page.goto(fullUrl, { waitUntil: 'networkidle', timeout: 10000 });
            } catch {
              await page.goto(fullUrl, { waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {});
            }
            await waitForPageReady(page, 4000);

            if (!/\/login|\/otp|\/verify/i.test(page.url())) {
              lastNavigatedRoute = targetRoute;
            } else {
              log(`[SCREENSHOT]   ⚠ Redirected to login for route ${targetRoute}`);
            }
          } else {
            lastNavigatedRoute = targetRoute;
          }
        } else {
          await page.waitForTimeout(300);
        }

        await page.screenshot({ path: filePath, fullPage: true });
        log(`[SCREENSHOT]   📸 Before: ${caseId} (${targetRoute})`);
        return filePath;
      } catch (err) {
        log(`[SCREENSHOT]   ⚠ Before capture failed for ${caseId}: ${err.message}`);
        // If page crashed completely, mark as dead
        if (/target closed|session closed|crashed|disposed/i.test(err.message)) {
          initialized = false;
        }
        return null;
      }
    },

    /**
     * Capture an "after" screenshot for a test case.
     * Reloads the current page to show any changes from the API call.
     */
    async captureAfter(caseId, passed) {
      if (!initialized || !page) return null;

      const suffix = passed ? 'after' : 'failure';
      const filePath = path.join(evidenceDir, `${caseId}-${suffix}.png`);

      try {
        // Reload the page to reflect any changes the API test just made
        try {
          await page.reload({ waitUntil: 'networkidle', timeout: 10000 });
        } catch {
          await page.reload({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {});
        }
        await waitForPageReady(page, 6000);

        await page.screenshot({ path: filePath, fullPage: true });
        log(`[SCREENSHOT]   📸 ${passed ? 'After' : 'Failure'}: ${caseId}`);
        return filePath;
      } catch (err) {
        log(`[SCREENSHOT]   ⚠ After capture failed for ${caseId}: ${err.message}`);
        // If page crashed completely, mark as dead
        if (/target closed|session closed|crashed|disposed/i.test(err.message)) {
          initialized = false;
        }
        return null;
      }
    },

    startLivePreview() {
      if (!initialized || !page) return;
      this.stopLivePreview();

      frameInterval = setInterval(async () => {
        try {
          const framePath = path.join(evidenceDir, '_live-frame.png');
          await page.screenshot({ path: framePath });
          latestFramePath = framePath;
        } catch {}
      }, 1500);
    },

    stopLivePreview() {
      if (frameInterval) {
        clearInterval(frameInterval);
        frameInterval = null;
      }
    },

    getLatestFramePath() { return latestFramePath; },
    getCurrentCase() { return { caseId: currentCaseId, caseTitle: currentCaseTitle }; },
    getEvidenceDir() { return evidenceDir; },

    writeMetadata(results) {
      const metadata = results.map(r => ({
        caseId: r.id,
        title: r.title,
        module: r.module,
        passed: r.passed,
        beforePath: fs.existsSync(path.join(evidenceDir, `${r.id}-before.png`))
          ? `codegen-suite/${runId}/${r.id}-before.png` : null,
        afterPath: fs.existsSync(path.join(evidenceDir, `${r.id}-after.png`))
          ? `codegen-suite/${runId}/${r.id}-after.png`
          : fs.existsSync(path.join(evidenceDir, `${r.id}-failure.png`))
            ? `codegen-suite/${runId}/${r.id}-failure.png` : null,
        timestamp: new Date().toISOString()
      }));

      const metaPath = path.join(evidenceDir, 'screenshots.json');
      fs.writeFileSync(metaPath, JSON.stringify(metadata, null, 2), 'utf8');
      log(`[SCREENSHOT] Metadata written: ${metaPath}`);
      return metadata;
    },

    async close() {
      this.stopLivePreview();
      if (browser) {
        try { await browser.close(); } catch {}
        browser = null;
        page = null;
        initialized = false;
        log('[SCREENSHOT] Browser closed');
      }
    }
  };
}

module.exports = { createScreenshotCapturer, guessUiRoute };
