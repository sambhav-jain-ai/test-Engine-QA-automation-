'use strict';

/**
 * classifiedPipeline.js
 * ─────────────────────
 * Orchestrates the full classified test execution flow:
 *   1. Load XLSX test cases
 *   2. Classify each test case (ui / backend / mixed)
 *   3. Log classification summary
 *   4. Execute backend tests via existing codegen pipeline
 *   5. Execute UI tests via Playwright browser automation
 *   6. Execute mixed tests: UI execution + network validation
 *   7. Merge all results into unified result set
 *
 * Validates: Requirements R8.1–R8.8
 */

const path = require('path');
const { loadSuiteCases } = require('../suite/suiteLoader');
const { classifyAll } = require('../codegen/testCaseClassifier');
const { parseSteps } = require('../codegen/stepParser');
const { executeUiTest } = require('../codegen/uiTestExecutor');
const { runCodegenSuite } = require('../codegen/codegenSuiteRunner');
const { info } = require('../utils/logger');
const { createAiLayer } = require('../ai/aiLayer');

// Playwright is loaded lazily to avoid import errors in test environments
let chromium;
try {
  chromium = require('playwright').chromium;
} catch (e) {
  chromium = null;
}

// ─── Constants ───────────────────────────────────────────────────────────────

const MAX_SESSION_RENEWAL_ATTEMPTS = 2;

// Static asset extensions to exclude from network capture
const STATIC_ASSET_EXTENSIONS = [
  '.js', '.css', '.png', '.jpg', '.jpeg', '.gif', '.svg',
  '.woff', '.woff2', '.ttf', '.eot', '.ico', '.map'
];

// ─── Traffic Interceptor (inline, since src/discovery/trafficInterceptor.js doesn't exist) ───

/**
 * Create a simple traffic interceptor that captures network requests during UI execution.
 * Excludes static assets and navigation requests.
 *
 * @param {object} page - Playwright Page instance
 * @returns {object} Traffic interceptor API
 */
function createTrafficInterceptor(page) {
  const captures = [];
  let currentInteraction = null;
  let capturing = true;
  const MAX_CAPTURES = 1000;

  function isStaticAsset(url) {
    const urlLower = url.toLowerCase();
    return STATIC_ASSET_EXTENSIONS.some(ext => urlLower.endsWith(ext));
  }

  function isNavigationRequest(request) {
    return request.resourceType() === 'document';
  }

  const onResponse = async (response) => {
    if (!capturing) return;
    if (captures.length >= MAX_CAPTURES) {
      capturing = false;
      return;
    }

    const request = response.request();
    const url = request.url();

    // Exclude static assets and navigation
    if (isStaticAsset(url) || isNavigationRequest(request)) return;

    // Only capture fetch/XHR
    const resourceType = request.resourceType();
    if (resourceType !== 'fetch' && resourceType !== 'xhr') return;

    let responseBody = null;
    try {
      const contentType = response.headers()['content-type'] || '';
      if (contentType.includes('json') || contentType.includes('text')) {
        const body = await response.text();
        responseBody = body.length > 8000 ? body.slice(0, 8000) : body;
      }
    } catch (e) {
      // Response body not available
    }

    captures.push({
      method: request.method(),
      url,
      status: response.status(),
      responseBody,
      interaction: currentInteraction,
      timestamp: Date.now()
    });
  };

  const onRequestFailed = (request) => {
    if (!capturing) return;
    if (captures.length >= MAX_CAPTURES) return;
    const url = request.url();
    if (isStaticAsset(url) || isNavigationRequest(request)) return;

    captures.push({
      method: request.method(),
      url,
      status: null,
      failureReason: request.failure()?.errorText || 'Unknown failure',
      interaction: currentInteraction,
      timestamp: Date.now()
    });
  };

  // Attach listeners
  page.on('response', onResponse);
  page.on('requestfailed', onRequestFailed);

  let interactionCounter = 0;

  return {
    startInteraction(label) {
      interactionCounter++;
      if (typeof label === 'string') {
        currentInteraction = label;
      } else if (label && typeof label === 'object') {
        currentInteraction = label.trigger || `interaction-${interactionCounter}`;
      } else {
        currentInteraction = `interaction-${interactionCounter}`;
      }
      return currentInteraction;
    },
    stopInteraction() {
      currentInteraction = null;
    },
    getCaptures() {
      return [...captures];
    },
    getAllCalls() {
      return [...captures];
    },
    getCallsForInteraction(interactionId) {
      if (!interactionId) return [];
      return captures.filter(c => c.interaction === interactionId);
    },
    clear() {
      captures.length = 0;
      capturing = true;
    },
    detach() {
      page.removeListener('response', onResponse);
      page.removeListener('requestfailed', onRequestFailed);
    }
  };
}

// ─── Session Renewal ─────────────────────────────────────────────────────────

/**
 * Detect session expiry from page responses (401 or redirect to login).
 *
 * @param {object} response - Playwright Response object
 * @param {object} config - Suite config
 * @returns {boolean}
 */
function isSessionExpired(response, config) {
  const url = response.url();
  const status = response.status();
  const request = response.request();

  // Only consider navigation (document) requests and same-origin page loads
  // Background API calls returning 401 are normal on public pages
  const isNavigation = request.resourceType() === 'document';

  // A 401 on a navigation request means the page itself is auth-protected
  if (status === 401 && isNavigation) return true;

  // Redirect to login page on navigation
  const loginUrl = config?.auth?.loginUrl || '/login';
  if (isNavigation && (url.includes('/login') || url.includes(loginUrl))) {
    if (status >= 300 && status < 400) return true;
  }

  return false;
}

/**
 * Attempt to renew session using stored auth mechanism.
 * Tries refreshing the storage state by re-authenticating.
 *
 * @param {object} opts
 * @param {object} opts.config
 * @param {object} opts.runtime
 * @param {function} opts.onLog
 * @returns {Promise<{success: boolean, newStorageState?: string}>}
 */
async function attemptSessionRenewal({ config, runtime, onLog }) {
  const log = (msg) => onLog?.(msg);

  // Try API-based token refresh if available
  try {
    const apiBase = (config?.suites?.api?.baseUrl || config?.baseUrl || '').replace(/\/$/, '');
    const routeTemplates = config?.suites?.api?.routeTemplates || {};
    const refreshRoute = routeTemplates['auth-refresh'] || '/admin/auth/refresh-token';

    if (runtime.bearerToken) {
      const url = `${apiBase}${refreshRoute}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${runtime.bearerToken}`
        },
        body: JSON.stringify({})
      });

      if (resp.ok) {
        const body = await resp.json().catch(() => null);
        const newToken = body?.data?.accessToken || body?.accessToken || body?.access_token;
        if (newToken && typeof newToken === 'string' && newToken.length > 20) {
          runtime.bearerToken = newToken;
          log('[CLASSIFIED] 🔄 Session renewed via token refresh');
          return { success: true };
        }
      }
    }
  } catch (e) {
    log(`[CLASSIFIED] ⚠️ Token refresh attempt failed: ${e.message}`);
  }

  return { success: false };
}

// ─── Mixed Test Network Validation ───────────────────────────────────────────

/**
 * Validate captured network requests against expected endpoints for mixed tests.
 *
 * @param {Array} captures - Network captures from traffic interceptor
 * @param {string} endpointsStr - Endpoints column value (comma/newline separated)
 * @returns {{ validations: Array<{endpoint: string, method: string, called: boolean}>, allPassed: boolean }}
 */
function validateEndpoints(captures, endpointsStr) {
  if (!endpointsStr || !endpointsStr.trim()) {
    return { validations: [], allPassed: true };
  }

  // Parse expected endpoints
  const expectedEndpoints = endpointsStr
    .split(/[,\n]/)
    .map(e => e.trim())
    .filter(e => e.length > 0);

  const validations = expectedEndpoints.map(ep => {
    // Parse method + path (e.g., "POST /api/users" or just "/api/users")
    const methodMatch = ep.match(/^(GET|POST|PUT|PATCH|DELETE)\s+(.+)$/i);
    let method = null;
    let pathPattern = ep;

    if (methodMatch) {
      method = methodMatch[1].toUpperCase();
      pathPattern = methodMatch[2].trim();
    }

    // Check if any captured request matches
    const called = captures.some(cap => {
      const capUrl = new URL(cap.url, 'http://localhost').pathname;
      const pathMatches = capUrl.includes(pathPattern) || capUrl === pathPattern;
      if (!pathMatches) return false;
      if (method && cap.method.toUpperCase() !== method) return false;
      return true;
    });

    return {
      endpoint: ep,
      method: method || 'ANY',
      called
    };
  });

  const allPassed = validations.every(v => v.called);
  return { validations, allPassed };
}

// ─── Main Pipeline ───────────────────────────────────────────────────────────

/**
 * Run the full classified pipeline.
 *
 * @param {object} opts
 * @param {string} opts.suiteDir - Path to test suite directory
 * @param {object} opts.config - Suite config
 * @param {string} opts.runId - Unique run identifier
 * @param {object} opts.runtime - { bearerToken, storageStatePath }
 * @param {function} opts.onLog - Log callback
 * @param {object} [opts._deps] - Internal: dependency injection for testing
 * @returns {Promise<{summary, results, reportPaths}>}
 */
async function runClassifiedPipeline({ suiteDir, config, runId, runtime, onLog, _deps }) {
  // Dependency injection for testability
  const deps = {
    loadSuiteCases,
    classifyAll,
    parseSteps,
    executeUiTest,
    runCodegenSuite,
    launchBrowser: chromium ? () => chromium.launch({ headless: true }) : null,
    ..._deps
  };

  // Create AI layer once per pipeline run — reused across all UI test executions
  const aiLayer = (config.ai && config.ai.enabled === true) ? createAiLayer(config) : null;

  const log = (msg) => { info(msg); onLog?.(msg); };
  const results = [];
  let reportPaths = [];

  // ─── Step 1: Load test cases ────────────────────────────────────────────
  log('[CLASSIFIED] Loading test cases...');
  const testCases = deps.loadSuiteCases(suiteDir);
  log(`[CLASSIFIED] Loaded ${testCases.length} test case(s)`);

  // ─── Step 2: Classify all test cases ────────────────────────────────────
  log('[CLASSIFIED] Classifying test cases...');
  let classifications, summary;
  try {
    const result = await deps.classifyAll(testCases);
    classifications = result.classifications;
    summary = result.summary;
  } catch (err) {
    // R8.8: If classification fails for a test case, default it to "backend"
    log(`[CLASSIFIED] ⚠️ Classification error: ${err.message} — defaulting all to backend`);
    classifications = testCases
      .filter(tc => tc.id && String(tc.id).trim() !== '')
      .map(tc => ({
        testCase: tc,
        label: 'backend',
        confidence: 0.5,
        signals: ['fallback:classification-error']
      }));
    summary = {
      total: classifications.length,
      ui: 0,
      backend: classifications.length,
      mixed: 0,
      uiPercent: 0,
      backendPercent: 100,
      mixedPercent: 0
    };
  }

  // ─── Step 3: Log classification summary ─────────────────────────────────
  log(`[CLASSIFIED] ─── Classification Summary ───`);
  log(`[CLASSIFIED]   Total: ${summary.total}`);
  log(`[CLASSIFIED]   Backend: ${summary.backend} (${summary.backendPercent}%)`);
  log(`[CLASSIFIED]   UI: ${summary.ui} (${summary.uiPercent}%)`);
  log(`[CLASSIFIED]   Mixed: ${summary.mixed} (${summary.mixedPercent}%)`);
  log(`[CLASSIFIED] ──────────────────────────────`);

  // ─── Step 4: Partition into groups ──────────────────────────────────────
  const backendTests = classifications.filter(c => c.label === 'backend');
  const uiTests = classifications.filter(c => c.label === 'ui');
  const mixedTests = classifications.filter(c => c.label === 'mixed');

  // ─── Step 5: Execute backend tests ──────────────────────────────────────
  if (backendTests.length > 0) {
    log(`[CLASSIFIED] ▶ Starting backend batch (${backendTests.length} test(s))...`);

    try {
      // Run the codegen suite with only the backend-classified test cases
      // We pass the full suiteDir and config — the codegen runner loads from it
      // To filter to only backend cases, we inject a testCaseFilter in config
      const backendConfig = {
        ...config,
        _classifiedFilter: backendTests.map(c => c.testCase.id)
      };

      const backendResult = await deps.runCodegenSuite({
        suiteDir,
        config: backendConfig,
        runId: `${runId}-backend`,
        runtime,
        onLog
      });

      // Map results with classification label
      if (backendResult && backendResult.results) {
        for (const r of backendResult.results) {
          results.push({
            ...r,
            classificationLabel: 'backend',
            classificationGroup: 'backend'
          });
        }
      }
    } catch (err) {
      log(`[CLASSIFIED] ⚠️ Backend batch error: ${err.message}`);
      // Mark all backend tests as failed
      for (const bt of backendTests) {
        results.push({
          id: bt.testCase.id,
          title: bt.testCase.title || '',
          status: 'failed',
          error: `Backend execution error: ${err.message}`,
          classificationLabel: 'backend',
          classificationGroup: 'backend'
        });
      }
    }

    log(`[CLASSIFIED] ✓ Backend batch complete (${backendTests.length} test(s))`);
  } else {
    log('[CLASSIFIED] ⏭ Skipping backend batch (0 test cases)');
  }

  // ─── Step 6 & 7: Execute UI tests with shared browser context ───────────
  let browser = null;
  let browserContext = null;
  let sessionExpired = false;
  let renewalAttempts = 0;

  if (uiTests.length > 0 || mixedTests.length > 0) {
    log(`[CLASSIFIED] ▶ Starting UI batch (${uiTests.length} test(s))...`);

    try {
      // Create shared authenticated Playwright browser context (R8.4)
      if (deps.launchBrowser) {
        browser = await deps.launchBrowser();
        const contextOpts = {};
        if (runtime.storageStatePath && runtime.storageStatePath.length > 0) {
          contextOpts.storageState = runtime.storageStatePath;
        }
        browserContext = await browser.newContext(contextOpts);
      } else {
        log('[CLASSIFIED] ⚠️ Playwright not available — UI tests will be skipped');
        sessionExpired = true; // Prevents UI execution
      }
    } catch (err) {
      log(`[CLASSIFIED] ⚠️ Browser launch failed: ${err.message}`);
      sessionExpired = true;
    }

    // Execute UI tests
    if (!sessionExpired && browserContext) {
      for (const uiClassification of uiTests) {
        if (sessionExpired) {
          // R8.6: Mark remaining as skipped
          results.push({
            id: uiClassification.testCase.id,
            title: uiClassification.testCase.title || '',
            status: 'skipped',
            skipReason: 'Session expired and renewal failed',
            classificationLabel: 'ui',
            classificationGroup: 'ui'
          });
          continue;
        }

        const testCase = uiClassification.testCase;
        let page = null;

        try {
          page = await browserContext.newPage();
          const steps = deps.parseSteps(testCase.steps || '');
          const trafficInterceptor = createTrafficInterceptor(page);

          // Attach a session-expiry detection listener
          let expiredDetected = false;
          const sessionCheckHandler = (response) => {
            if (isSessionExpired(response, config)) {
              expiredDetected = true;
            }
          };
          page.on('response', sessionCheckHandler);

          const uiResult = await deps.executeUiTest({
            page,
            testCase,
            steps,
            trafficInterceptor,
            aiLayer,
            config,
            onLog
          });

          page.removeListener('response', sessionCheckHandler);
          trafficInterceptor.detach();

          results.push({
            id: testCase.id,
            title: testCase.title || '',
            status: uiResult.passed ? 'passed' : 'failed',
            steps: uiResult.steps,
            failures: uiResult.failures,
            networkCapture: trafficInterceptor.getCaptures(),
            screenshots: uiResult.screenshots,
            classificationLabel: 'ui',
            classificationGroup: 'ui'
          });

          // R8.5: Handle session expiry
          if (expiredDetected) {
            log('[CLASSIFIED] ⚠️ Session expiry detected during UI test');
            while (renewalAttempts < MAX_SESSION_RENEWAL_ATTEMPTS && !sessionExpired) {
              renewalAttempts++;
              log(`[CLASSIFIED] 🔄 Session renewal attempt ${renewalAttempts}/${MAX_SESSION_RENEWAL_ATTEMPTS}...`);
              const renewal = await attemptSessionRenewal({ config, runtime, onLog });
              if (renewal.success) {
                log('[CLASSIFIED] ✓ Session renewed successfully');
                // Recreate browser context with renewed session
                try {
                  await browserContext.close();
                  const contextOpts = {};
                  if (runtime.storageStatePath && runtime.storageStatePath.length > 0) {
                    contextOpts.storageState = runtime.storageStatePath;
                  }
                  browserContext = await browser.newContext(contextOpts);
                } catch (e) {
                  log(`[CLASSIFIED] ⚠️ Context recreation failed: ${e.message}`);
                }
                break;
              }
              if (renewalAttempts >= MAX_SESSION_RENEWAL_ATTEMPTS) {
                log('[CLASSIFIED] ✗ Session renewal failed — marking remaining UI/mixed as skipped');
                sessionExpired = true;
              }
            }
          }
        } catch (err) {
          results.push({
            id: testCase.id,
            title: testCase.title || '',
            status: 'failed',
            error: `UI execution error: ${err.message}`,
            steps: [],
            failures: [`UI execution error: ${err.message}`],
            networkCapture: [],
            screenshots: [],
            classificationLabel: 'ui',
            classificationGroup: 'ui'
          });
        } finally {
          if (page) {
            try { await page.close(); } catch (e) { /* ignore */ }
          }
        }
      }
    } else if (uiTests.length > 0) {
      // All UI tests skipped due to browser/session issues
      for (const uiClassification of uiTests) {
        results.push({
          id: uiClassification.testCase.id,
          title: uiClassification.testCase.title || '',
          status: 'skipped',
          skipReason: 'Browser context unavailable or session expired',
          classificationLabel: 'ui',
          classificationGroup: 'ui'
        });
      }
    }

    log(`[CLASSIFIED] ✓ UI batch complete (${uiTests.length} test(s))`);

    // ─── Step 8: Execute mixed tests ────────────────────────────────────────
    if (mixedTests.length > 0) {
      log(`[CLASSIFIED] ▶ Starting mixed batch (${mixedTests.length} test(s))...`);

      if (!sessionExpired && browserContext) {
        for (const mixedClassification of mixedTests) {
          if (sessionExpired) {
            results.push({
              id: mixedClassification.testCase.id,
              title: mixedClassification.testCase.title || '',
              status: 'skipped',
              skipReason: 'Session expired and renewal failed',
              classificationLabel: 'mixed',
              classificationGroup: 'mixed'
            });
            continue;
          }

          const testCase = mixedClassification.testCase;
          let page = null;

          try {
            page = await browserContext.newPage();
            const steps = deps.parseSteps(testCase.steps || '');
            const trafficInterceptor = createTrafficInterceptor(page);

            // Session expiry detection for mixed
            let expiredDetected = false;
            const sessionCheckHandler = (response) => {
              if (isSessionExpired(response, config)) {
                expiredDetected = true;
              }
            };
            page.on('response', sessionCheckHandler);

            // Execute UI portion
            const uiResult = await deps.executeUiTest({
              page,
              testCase,
              steps,
              trafficInterceptor,
              aiLayer,
              config,
              onLog
            });

            page.removeListener('response', sessionCheckHandler);
            trafficInterceptor.detach();

            // Validate network captures against expected endpoints
            const captures = trafficInterceptor.getCaptures();
            const endpointValidation = validateEndpoints(captures, testCase.endpoints);

            const uiPassed = uiResult.passed;
            const networkPassed = endpointValidation.allPassed;
            const overallPassed = uiPassed && networkPassed;

            const failures = [...(uiResult.failures || [])];
            if (!networkPassed) {
              const missingEndpoints = endpointValidation.validations
                .filter(v => !v.called)
                .map(v => `${v.method} ${v.endpoint}`);
              failures.push(`Missing endpoint calls: ${missingEndpoints.join(', ')}`);
            }

            results.push({
              id: testCase.id,
              title: testCase.title || '',
              status: overallPassed ? 'passed' : 'failed',
              steps: uiResult.steps,
              failures,
              networkCapture: captures,
              endpointValidation: endpointValidation.validations,
              screenshots: uiResult.screenshots,
              classificationLabel: 'mixed',
              classificationGroup: 'mixed'
            });

            // Handle session expiry in mixed tests
            if (expiredDetected) {
              log('[CLASSIFIED] ⚠️ Session expiry detected during mixed test');
              while (renewalAttempts < MAX_SESSION_RENEWAL_ATTEMPTS && !sessionExpired) {
                renewalAttempts++;
                log(`[CLASSIFIED] 🔄 Session renewal attempt ${renewalAttempts}/${MAX_SESSION_RENEWAL_ATTEMPTS}...`);
                const renewal = await attemptSessionRenewal({ config, runtime, onLog });
                if (renewal.success) {
                  log('[CLASSIFIED] ✓ Session renewed successfully');
                  try {
                    await browserContext.close();
                    const contextOpts = {};
                    if (runtime.storageStatePath && runtime.storageStatePath.length > 0) {
                      contextOpts.storageState = runtime.storageStatePath;
                    }
                    browserContext = await browser.newContext(contextOpts);
                  } catch (e) {
                    log(`[CLASSIFIED] ⚠️ Context recreation failed: ${e.message}`);
                  }
                  break;
                }
                if (renewalAttempts >= MAX_SESSION_RENEWAL_ATTEMPTS) {
                  log('[CLASSIFIED] ✗ Session renewal failed — marking remaining mixed as skipped');
                  sessionExpired = true;
                }
              }
            }
          } catch (err) {
            results.push({
              id: testCase.id,
              title: testCase.title || '',
              status: 'failed',
              error: `Mixed execution error: ${err.message}`,
              steps: [],
              failures: [`Mixed execution error: ${err.message}`],
              networkCapture: [],
              screenshots: [],
              classificationLabel: 'mixed',
              classificationGroup: 'mixed'
            });
          } finally {
            if (page) {
              try { await page.close(); } catch (e) { /* ignore */ }
            }
          }
        }
      } else {
        // All mixed tests skipped
        for (const mixedClassification of mixedTests) {
          results.push({
            id: mixedClassification.testCase.id,
            title: mixedClassification.testCase.title || '',
            status: 'skipped',
            skipReason: 'Browser context unavailable or session expired',
            classificationLabel: 'mixed',
            classificationGroup: 'mixed'
          });
        }
      }

      log(`[CLASSIFIED] ✓ Mixed batch complete (${mixedTests.length} test(s))`);
    } else {
      log('[CLASSIFIED] ⏭ Skipping mixed batch (0 test cases)');
    }

    // Clean up browser
    if (browserContext) {
      try { await browserContext.close(); } catch (e) { /* ignore */ }
    }
    if (browser) {
      try { await browser.close(); } catch (e) { /* ignore */ }
    }
  } else {
    log('[CLASSIFIED] ⏭ Skipping UI batch (0 test cases)');
    log('[CLASSIFIED] ⏭ Skipping mixed batch (0 test cases)');
  }

  // ─── Step 9: Generate classified report (Task 8 — call if available) ────
  try {
    const { writeClassifiedReport } = require('../codegen/classifiedReporter');
    const reportResult = await writeClassifiedReport({
      runId,
      config,
      results,
      summary,
      classifications
    });
    if (reportResult && reportResult.reportPath) {
      reportPaths.push(reportResult.reportPath);
    }
  } catch (e) {
    // classifiedReporter not yet created (Task 8) — skip report generation
    log(`[CLASSIFIED] ℹ Classified reporter not available — skipping report generation`);
  }

  // ─── Step 10: Return unified results ────────────────────────────────────
  const finalSummary = {
    total: results.length,
    passed: results.filter(r => r.status === 'passed').length,
    failed: results.filter(r => r.status === 'failed').length,
    skipped: results.filter(r => r.status === 'skipped').length,
    classification: summary
  };

  log(`[CLASSIFIED] ═══ Pipeline Complete ═══`);
  log(`[CLASSIFIED]   Total: ${finalSummary.total} | Passed: ${finalSummary.passed} | Failed: ${finalSummary.failed} | Skipped: ${finalSummary.skipped}`);

  return {
    summary: finalSummary,
    results,
    reportPaths
  };
}

module.exports = { runClassifiedPipeline };
