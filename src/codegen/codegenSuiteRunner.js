/**
 * codegenSuiteRunner.js
 * ─────────────────────
 * The autonomous suite runner that:
 *
 *  1. Reads all test cases from the XLSX/CSV
 *  2. For each case, reads the Endpoints column directly (no discovery needed)
 *  3. Generates a Playwright script on the fly via scriptGenerator
 *  4. Executes each script in its own child process via scriptRunner
 *  5. Collects all results and writes an HTML report
 *
 * This is a fully autonomous, endpoint-driven pipeline.
 */

'use strict';

const path = require('path');
const fs = require('fs');
const { loadSuiteCases } = require('../suite/suiteLoader');
const { resolveCaseOrder } = require('../suite/dependencyResolver');
const { parseEndpoints } = require('./endpointParser');
const { generateScript } = require('./scriptGenerator');
const { runScript } = require('./scriptRunner');
const { inferAssertions, buildRequestBody } = require('./scriptGenerator');
const { writeCodegenReport } = require('./codegenReporter');
const { info } = require('../utils/logger');
const { createAiLayer, initAiInfrastructure } = require('../ai/aiLayer');
const { createAiAugmentGraph } = require('../ai/aiAugmentGraph');
const { createPostExecutionGraph } = require('../ai/postExecutionGraph');
const { computeConfidence } = require('../ai/confidenceGate');
const { discoverFixtures } = require('../ai/fixtureResolver');
const { attemptHeal } = require('../ai/selfHealer');
const { seedTestData } = require('../ai/testDataSeeder');
const { createScreenshotCapturer } = require('./screenshotCapturer');
const { analyzeAndCorrect } = require('./adaptiveRetry');
const { bootstrapApiAuth } = require('./apiBootstrapAuth');
const { runInProcess, disposeSharedContext } = require('./inProcessRunner');

const RESULTS_TMP_DIR = path.resolve(process.cwd(), 'configs', 'tmp', 'results');

// ── Token Refresh Helper ──────────────────────────────────────────────────────

/**
 * Attempt to refresh the bearer token when 401s are detected mid-run.
 * Tries refresh-token endpoint first, then falls back to full re-auth via API bootstrap.
 */
async function refreshBearerToken({ config, responseChain, runtime, onLog }) {
  const log = (line) => { info(line); onLog?.(line); };

  // Strategy 1: Use refresh token if available
  if (responseChain.refreshToken) {
    const apiBase = (config?.suites?.api?.baseUrl || config?.baseUrl || '').replace(/\/$/, '').replace(/^(https?):\/([^/])/, '$1://$2');
    const routeTemplates = config?.suites?.api?.routeTemplates || {};
    const refreshRoute = routeTemplates['auth-refresh'] || '/admin/auth/refresh-token';
    const additionalPrefixes = config?.suites?.api?.pathPrefixes || [];

    // Build candidate refresh URLs
    const candidates = [`${apiBase}${refreshRoute}`];
    for (const prefix of additionalPrefixes) {
      candidates.push(`${apiBase}${prefix}${refreshRoute}`);
    }

    for (const url of [...new Set(candidates)]) {
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ refreshToken: responseChain.refreshToken })
        });
        const body = await resp.json().catch(() => null);
        const newToken = body?.data?.accessToken || body?.data?.access_token || body?.accessToken || body?.access_token;
        if (newToken && typeof newToken === 'string' && newToken.length > 20) {
          log(`[CODEGEN] 🔄 Token refreshed successfully via ${url}`);
          return newToken;
        }
      } catch {}
    }
  }

  // Strategy 2: Full re-authentication via API bootstrap (prompts for OTP again)
  // Only attempt this if we have credentials
  const hasCredentials = config?.auth?.username && config?.auth?.password;
  if (hasCredentials) {
    log(`[CODEGEN] 🔄 Attempting full re-authentication...`);
    try {
      const result = await bootstrapApiAuth({ config, onLog });
      if (result.accessToken) {
        log(`[CODEGEN] 🔄 Re-authentication succeeded — new bearer token obtained`);
        // Update responseChain with new tokens
        if (result.refreshToken) responseChain.refreshToken = result.refreshToken;
        if (result.tempToken) responseChain.tempToken = result.tempToken;
        return result.accessToken;
      }
    } catch (err) {
      log(`[CODEGEN] 🔄 Re-authentication failed: ${err.message}`);
    }
  }

  return null;
}

const { findJwtInObject } = require('../utils/jwtFinder');

// ── Dynamic Resource ID helpers ───────────────────────────────────────────────

/**
 * Extract the resource type from an endpoint path.
 * e.g. /api/core/admin/bookings → "bookings"
 *      /products/add → "products"
 *      /api/identity/admin/roles → "roles"
 *      /auth/login → "auth" (for auth-related endpoints)
 */
function extractResourceType(rawPath) {
  if (!rawPath) return null;
  const path = rawPath.toLowerCase();
  // Remove trailing action segments like /add, /create, /upload
  const cleaned = path.replace(/\/(add|create|upload|new|register|invite)$/i, '');
  // Get the last meaningful segment (the resource noun)
  // Filter out common non-resource path segments (version prefixes, namespace prefixes)
  const segments = cleaned.split('/').filter(s => s && !s.startsWith('{') && !/^(api|v\d+|admin|public|internal|auth|core|identity|catalog|ops|notification|manage|service|app)$/.test(s));
  return segments[segments.length - 1] || null;
}

/**
 * Extract a resource ID from a response body.
 * Looks for common patterns: body.id, body.data.id, body.data.uuid, body._id, etc.
 */
function extractResourceId(body) {
  if (!body || typeof body !== 'object') return null;

  // Direct top-level ID
  if (body.id && typeof body.id !== 'object') return String(body.id);
  if (body._id) return String(body._id);
  if (body.uuid) return String(body.uuid);

  // Nested in data object (common pattern: { success: true, data: { id: ... } })
  const data = body.data;
  if (data && typeof data === 'object') {
    if (data.id && typeof data.id !== 'object') return String(data.id);
    if (data._id) return String(data._id);
    if (data.uuid) return String(data.uuid);
    // Look for any field ending in 'Id' or '_id'
    for (const [key, val] of Object.entries(data)) {
      if ((key.endsWith('Id') || key.endsWith('_id')) && val && typeof val !== 'object') {
        return String(val);
      }
    }
  }

  return null;
}

/**
 * Extract a resource ID from a GET list response.
 * Handles common paginated response patterns:
 *   - { data: [ { id: ... }, ... ] }
 *   - { data: { items: [ { id: ... }, ... ] } }
 *   - { data: { data: [ { id: ... }, ... ] } }
 *   - [ { id: ... }, ... ]  (raw array)
 *
 * Returns the ID of the first item, or null if not found.
 */
function extractIdFromListResponse(body) {
  if (!body || typeof body !== 'object') return null;

  // Find the array of items from various response structures
  let items = null;

  if (Array.isArray(body)) {
    items = body;
  } else if (Array.isArray(body.data)) {
    items = body.data;
  } else if (body.data && typeof body.data === 'object') {
    if (Array.isArray(body.data.items)) {
      items = body.data.items;
    } else if (Array.isArray(body.data.data)) {
      items = body.data.data;
    } else if (Array.isArray(body.data.rows)) {
      items = body.data.rows;
    } else if (Array.isArray(body.data.results)) {
      items = body.data.results;
    } else if (Array.isArray(body.data.records)) {
      items = body.data.records;
    } else if (Array.isArray(body.data.list)) {
      items = body.data.list;
    }
  }

  if (!items || items.length === 0) return null;

  // Get the first item and extract its ID
  const first = items[0];
  if (!first || typeof first !== 'object') return null;

  // Common ID field names
  const id = first.id || first._id || first.uuid || first.bookingId || first.bookingUuid;
  if (id && typeof id !== 'object') return String(id);

  // Look for any field ending in 'Id' or '_id'
  for (const [key, val] of Object.entries(first)) {
    if ((key === 'id' || key === '_id' || key === 'uuid' || key.endsWith('Id') || key.endsWith('_id')) && val && typeof val !== 'object') {
      return String(val);
    }
  }

  return null;
}

/**
 * Run the full codegen suite.
 *
 * @param {object} opts
 * @param {string} opts.suiteDir     - directory containing XLSX/CSV files
 * @param {object} opts.config       - full suite config
 * @param {string} opts.runId        - unique run identifier
 * @param {object} [opts.runtime]    - { bearerToken, storageStatePath } from auth
 * @param {function} [opts.onLog]    - live log callback (line: string) => void
 * @returns {Promise<{summary, results, reportPaths}>}
 */
async function runCodegenSuite({ suiteDir, config, runId, runtime, onLog }) {
  const log = (line) => { info(line); onLog?.(line); };

  fs.mkdirSync(RESULTS_TMP_DIR, { recursive: true });

  // ── AI Layer Initialization ─────────────────────────────────────────────
  const aiLayer = createAiLayer(config);

  // ── AI Infrastructure (promptCache, circuitBreaker, graphs) ─────────────
  let promptCache = null;
  let circuitBreaker = null;
  let aiAugmentGraph = null;
  let postExecutionGraph = null;

  if (aiLayer.enabled) {
    const infra = initAiInfrastructure(config);
    promptCache = infra.promptCache;
    circuitBreaker = infra.circuitBreaker;

    // Load cached prompts from disk if cache is enabled
    if (config.ai && config.ai.cache && config.ai.cachePath) {
      try { promptCache.load(config.ai.cachePath); } catch (e) {
        log(`[AI] Cache load failed: ${e.message}`);
      }
    }

    // Build LangGraph orchestration graphs
    try {
      aiAugmentGraph = createAiAugmentGraph({
        confidenceGate: { computeConfidence },
        aiLayer,
        config
      });
    } catch (e) {
      log(`[AI] Augment graph creation failed: ${e.message} — AI augmentation disabled`);
      aiAugmentGraph = null;
    }

    try {
      postExecutionGraph = createPostExecutionGraph({
        aiLayer,
        algorithmicFix: async (result, requestBody, endpoint, method) => {
          // Delegate to the existing analyzeAndCorrect algorithmic path (no AI)
          const { correctedBody } = await analyzeAndCorrect({
            status: result.status,
            responseBody: result.body,
            requestBody,
            endpointPath: endpoint,
            method,
            config,
            onLog,
            aiLayer: null  // null to trigger only the algorithmic path
          });
          return correctedBody;
        },
        algorithmicExtract: async (responseBody, responseChainState) => {
          // Algorithmic extraction: check if standard tokens were found
          if (!responseBody || typeof responseBody !== 'object') {
            return { complete: true, values: null };
          }
          const body = responseBody;
          const found = [];
          if (body.data?.accessToken || body.accessToken || body.data?.access_token || body.access_token) found.push('accessToken');
          if (body.data?.refreshToken || body.refreshToken || body.data?.refresh_token || body.refresh_token) found.push('refreshToken');
          if (body.data?.tempToken || body.tempToken) found.push('tempToken');
          // If at least the main tokens are found, mark as complete
          const complete = found.length > 0 || !responseChainState;
          return { complete, values: found.length > 0 ? { found } : null };
        }
      });
    } catch (e) {
      log(`[AI] Post-execution graph creation failed: ${e.message}`);
      postExecutionGraph = null;
    }

    log(`[AI] Infrastructure initialized: cache=${!!promptCache}, circuitBreaker=${!!circuitBreaker}, augmentGraph=${!!aiAugmentGraph}, postExecGraph=${!!postExecutionGraph}`);
  }

  // ── Dynamic Fixture Discovery (ALWAYS runs — critical for real entity IDs) ─
  // Without this, all parameterized endpoints get '1' as the ID and return 404s
  let fixtures = config?.suites?.fixtures || {};
  
  // Load test cases first so we can pass them to fixture discovery
  log(`[CODEGEN] Loading test cases from ${suiteDir}`);
  const raw = loadSuiteCases(suiteDir);

  if (runtime?.bearerToken) {
    log('[CODEGEN] Running dynamic fixture discovery...');
    fixtures = await discoverFixtures({ config, bearerToken: runtime.bearerToken, testCases: raw, onLog });
    // Update config fixtures so endpointParser uses discovered IDs
    if (!config.suites) config.suites = {};
    config.suites.fixtures = fixtures;
    const realIds = Object.entries(fixtures).filter(([, v]) => v && v !== '1' && v.length > 2);
    log(`[CODEGEN] Fixture discovery complete: ${realIds.length} real IDs found`);
    if (realIds.length > 0) {
      log(`[CODEGEN]   ${realIds.map(([k, v]) => `${k}=${v.length > 12 ? v.slice(0,12) + '…' : v}`).join(', ')}`);
    }
  } else {
    log('[CODEGEN] ⚠ No bearer token — using static fixture IDs (expect 404s on parameterized endpoints)');
  }

  // ── Test Data Seeding (CREATE-ONLY, never deletes) ──────────────────────
  if (aiLayer.enabled && runtime?.bearerToken) {
    log('[CODEGEN] Seeding test data...');
    fixtures = await seedTestData({ config, bearerToken: runtime.bearerToken, fixtures, aiLayer, onLog });
    config.suites.fixtures = fixtures;
  }

  let ordered = resolveCaseOrder(raw);

  // ── Auto-discover endpoints if XLSX lacks Endpoints column ──────────────
  // Check if most test cases are missing endpoints (Req 8.2: >50% threshold)
  const casesWithEndpoints = ordered.filter(tc => (tc.endpoints || tc.Endpoints || '').toString().trim());
  if (casesWithEndpoints.length < ordered.length * 0.5) {
    // More than half are missing endpoints — run interactive discovery first
    log(`[CODEGEN] ⚠ ${ordered.length - casesWithEndpoints.length}/${ordered.length} test cases missing endpoints — running interactive discovery...`);
    let discoverySucceeded = false;

    try {
      const { discoverEndpoints: interactiveDiscover } = require('./interactiveDiscovery');
      const { allApiCalls, discoveredApiBase } = await interactiveDiscover({ config, runtime, testCases: ordered, onLog });

      if (allApiCalls && allApiCalls.length > 0) {
        const { matchEndpointsToTestCases } = require('./endpointMapper');
        ordered = matchEndpointsToTestCases(ordered, allApiCalls, config);
        const matched = ordered.filter(tc => (tc.endpoints || '').toString().trim()).length;
        log(`[CODEGEN] ✓ Interactive discovery matched ${matched}/${ordered.length} test cases to endpoints`);
        discoverySucceeded = true;

        // Update API base URL with discovered value (Req 8.6)
        if (discoveredApiBase) {
          if (!config.suites) config.suites = {};
          if (!config.suites.api) config.suites.api = {};
          config.suites.api.baseUrl = discoveredApiBase;
          log(`[CODEGEN] ✓ API base updated from interactive discovery: ${discoveredApiBase}`);
        }
      } else {
        log(`[CODEGEN] ⚠ Interactive discovery returned zero API calls — falling back to passive discovery`);
      }
    } catch (interactiveErr) {
      log(`[CODEGEN] ⚠ Interactive discovery failed: ${interactiveErr.message} — falling back to passive discovery`);
    }

    // AI-powered endpoint inference (when interactive discovery fails or finds nothing)
    if (!discoverySucceeded) {
      try {
        log('[CODEGEN] Attempting AI-powered endpoint inference...');
        const { inferEndpointsWithAi } = require('./aiEndpointInference');
        const frontendUrl = config?.suites?.ui?.baseUrl || config?.baseUrl || '';
        const { inferredEndpoints, discoveredApiBase: aiApiBase } = await inferEndpointsWithAi({
          config, runtime, testCases: ordered, frontendUrl, onLog
        });

        const matched = inferredEndpoints.filter(tc => (tc.endpoints || '').toString().trim()).length;
        if (matched > 0) {
          ordered = inferredEndpoints;
          discoverySucceeded = true;
          log(`[CODEGEN] ✓ AI inference assigned endpoints to ${matched}/${ordered.length} test cases`);

          if (aiApiBase) {
            if (!config.suites) config.suites = {};
            if (!config.suites.api) config.suites.api = {};
            config.suites.api.baseUrl = aiApiBase;
            log(`[CODEGEN] ✓ API base discovered from frontend JS: ${aiApiBase}`);
          }
        } else {
          log('[CODEGEN] ⚠ AI inference could not determine endpoints');
        }
      } catch (aiErr) {
        log(`[CODEGEN] ⚠ AI endpoint inference failed: ${aiErr.message}`);
      }
    }

    // Fallback to passive discovery if interactive + AI both failed (Req 8.4)
    if (!discoverySucceeded) {
      try {
        const { discoverEndpoints, matchEndpointsToTestCases } = require('./endpointDiscovery');
        const { allApiCalls, discoveredApiBase } = await discoverEndpoints({ config, runtime, testCases: ordered, onLog });
        if (allApiCalls && allApiCalls.length > 0) {
          ordered = matchEndpointsToTestCases(ordered, allApiCalls, config);
          const matched = ordered.filter(tc => tc._discoveredEndpoint).length;
          log(`[CODEGEN] ✓ Passive discovery matched ${matched}/${ordered.length} test cases to endpoints`);

          if (discoveredApiBase && (!config.suites?.api?.baseUrl || config.suites.api.baseUrl === config.baseUrl)) {
            if (!config.suites) config.suites = {};
            if (!config.suites.api) config.suites.api = {};
            config.suites.api.baseUrl = discoveredApiBase;
            log(`[CODEGEN] ✓ API base updated from passive discovery: ${discoveredApiBase}`);
          }
        } else {
          log(`[CODEGEN] ⚠ No API calls discovered by any method — tests without endpoints will be skipped`);
        }
      } catch (passiveErr) {
        log(`[CODEGEN] ⚠ Passive discovery also failed: ${passiveErr.message} — tests without endpoints will be skipped`);
      }
    }
  }

  // Reorder: move logout/session-destroy tests to the very end
  // because they invalidate the bearer token for all subsequent tests
  const logoutTests = [];
  const nonLogoutTests = [];
  for (const tc of ordered) {
    const ep = (tc.endpoints || tc.Endpoints || '').toLowerCase();
    const title = (tc.title || tc.Title || '').toLowerCase();
    if (/logout|invalidat.*session|destroy.*session/.test(ep) || /logout.*invalidat|invalidat.*session/.test(title)) {
      logoutTests.push(tc);
    } else {
      nonLogoutTests.push(tc);
    }
  }
  ordered = [...nonLogoutTests, ...logoutTests];

  log(`[CODEGEN] ${ordered.length} test cases loaded and ordered (${logoutTests.length} logout tests moved to end)`);

  // ── Screenshot Capturer Initialization ──────────────────────────────────
  const screenshotEnabled = config?.execution?.screenshot !== false;
  const capturer = screenshotEnabled
    ? createScreenshotCapturer({ runId, config, runtime, onLog })
    : null;

  if (capturer) {
    await capturer.init();
    capturer.startLivePreview();
  }

  const results = [];
  let passCount = 0;
  let failCount = 0;
  let skipCount = 0;

  // Response chain: collect tokens/data from successful previous tests
  // so dependent tests (refresh token, resend OTP, etc.) can use real values
  const responseChain = {
    tempToken: runtime?.tempToken || '',
    accessToken: runtime?.bearerToken || '',
    refreshToken: runtime?.refreshToken || '',
    // Dynamic resource IDs: captured from POST/create responses
    // Keyed by resource type (inferred from endpoint path)
    // e.g. { products: '42', users: '15', bookings: 'uuid-123' }
    resourceIds: {}
  };

  for (let i = 0; i < ordered.length; i++) {
    const testCase = ordered[i];
    const caseId = String(testCase.id || testCase.ID || `row-${i + 1}`);
    const caseTitle = String(testCase.title || testCase.Title || '');
    const caseModule = String(testCase.module || testCase.Module || '');

    log(`[CODEGEN] [${i + 1}/${ordered.length}] ${caseId} — ${caseTitle}`);

    // ── Parse endpoints from the Endpoints column ──────────────────────────
    const endpoints = parseEndpoints(testCase, config, responseChain);

    if (endpoints.length === 0) {
      log(`[CODEGEN]   ⚠ No endpoints found for ${caseId} — skipping`);
      results.push({
        id: caseId,
        title: caseTitle,
        module: caseModule,
        endpoints: [],
        passed: false,
        skipped: true,
        failures: ['No Endpoints column value found in test case row'],
        subResults: [],
        testCase
      });
      skipCount++;
      continue;
    }

    log(`[CODEGEN]   Endpoints: ${endpoints.map(e => `${e.method} ${e.rawPath}`).join(' | ')}`);

    // ── Screenshot: BEFORE test case ──────────────────────────────────────
    if (capturer) {
      await capturer.captureBefore(caseId, caseTitle, testCase);
    }

    // ── Run each endpoint as a separate script ────────────────────────────
    const subResults = [];
    let allPassed = true;

    for (const endpoint of endpoints) {
      const resultPath = path.join(RESULTS_TMP_DIR, `result-${caseId}-${Date.now()}.json`);

      // ── Check circuit breaker — disable AI if tripped ──────────────────
      if (circuitBreaker && circuitBreaker.isOpen && aiLayer.enabled) {
        log(`[AI] ⚠ Circuit breaker tripped — disabling AI for remaining tests`);
        aiLayer.recordCircuitBreakerTrip();
        // Don't null out aiLayer (it's shared), but downstream AI calls
        // check circuitBreaker.isOpen internally and return null
      }

      // ── AI-enhanced script generation ───────────────────────────────────
      let aiBody = null;
      let aiAssertions = null;

      if (aiLayer.enabled) {
        // Run independent AI calls in parallel via Promise.all
        const [bodyResult, assertionsResult] = await Promise.all([
          aiLayer.generateBody({
            endpoint: endpoint.rawPath || endpoint.path || '',
            title: testCase.title || testCase.Title || '',
            method: endpoint.method || 'GET',
            responseChain,
            classification: null,
            testData: testCase.testData || testCase['Test Data'] || '',
            steps: testCase.steps || testCase.Steps || '',
            expectedResult: testCase.expectedResult || testCase['Expected Result'] || ''
          }),
          aiLayer.inferAssertions(
            endpoint.rawPath || endpoint.path || '',
            endpoint.method || 'GET',
            testCase.title || testCase.Title || '',
            testCase.expectedResult || testCase['Expected Result'] || ''
          )
        ]);
        aiBody = bodyResult;
        aiAssertions = assertionsResult;
      }

      log(`[CODEGEN]   ▶ ${endpoint.method} ${endpoint.url}`);

      // ── Determine execution mode: in-process (fast) vs child process (file uploads) ──
      const endpointPath = (endpoint.rawPath || '').toLowerCase();
      const titleLower = (caseTitle || '').toLowerCase();
      const isFileUpload = (endpoint.method === 'POST' || endpoint.method === 'PUT') && (
        /upload|photo|image|avatar/.test(endpointPath) ||
        (/upload|photo|image/.test(titleLower) && !/list|fetch|download|get|returns/.test(titleLower))
      );

      let result, exitCode, killed;

      if (isFileUpload) {
        // File uploads need multipart — use child process (scriptRunner)
        const scriptSource = generateScript({
          testCase, endpoint, config, resultPath, runtime, responseChain, aiBody, aiAssertions
        });
        ({ result, exitCode, killed } = await runScript({
          scriptSource,
          caseId,
          resultPath,
          timeoutMs: config.execution?.timeoutMs || 45000,
          onLog
        }));
        try { fs.unlinkSync(resultPath); } catch {}
      } else {
        // Standard API calls — run in-process (no child process overhead)
        const algorithmicBody = buildRequestBody(testCase, endpoint.method, config, responseChain, endpoint);
        const algorithmicHasSpecificBody = algorithmicBody && Object.keys(algorithmicBody).length > 0 &&
          !(Object.keys(algorithmicBody).length === 1 && algorithmicBody.name && /^test-/.test(algorithmicBody.name));
        const reqBody = algorithmicHasSpecificBody ? algorithmicBody : (aiBody || algorithmicBody);

        const algorithmicAssertions = inferAssertions(testCase, endpoint);
        const isAlgorithmicNegative = algorithmicAssertions.some(a =>
          (a.type === 'statusRange' && a.min >= 400) ||
          (a.type === 'statusIn' && (a.codes || []).every(c => c >= 400)) ||
          (a.type === 'statusNotIn')
        );
        const assertions = isAlgorithmicNegative ? algorithmicAssertions : (aiAssertions || algorithmicAssertions);

        const apiBase = (config?.suites?.api?.baseUrl || config?.api?.baseUrl || '').replace(/\/$/, '');
        const apiHeaders = config?.suites?.api?.headers || config?.api?.headers || {};
        let bearerToken = responseChain?.accessToken || runtime?.bearerToken || '';
        const storageState = runtime?.storageStatePath || '';

        // RBAC test detection
        const rbacText = [caseTitle, testCase.expectedResult || '', testCase.steps || '', testCase.module || ''].join(' ').toLowerCase();
        const isRbacTest = (/non.?admin|rider.?token|hub.?token|unauthorized|rbac/.test(rbacText)) &&
          (/403|401|access denied|forbidden|blocked/.test(rbacText));
        if (isRbacTest) bearerToken = 'invalid-non-admin-token-for-rbac-test';

        const headers = { ...apiHeaders };
        if (bearerToken) headers['Authorization'] = `Bearer ${bearerToken}`;

        ({ result, exitCode, killed } = await runInProcess({
          method: endpoint.method,
          url: endpoint.url,
          reqBody,
          headers,
          apiBase,
          storageState,
          assertions,
          timeoutMs: config.execution?.timeoutMs || 45000,
          caseId
        }).catch(err => ({
          result: { passed: false, failures: [`In-process execution error: ${err.message}`], status: 0, body: null, reqBody, durationMs: 0 },
          exitCode: 1,
          killed: false
        })));
      }

      let sub = {
        endpoint: endpoint.rawPath,
        method: endpoint.method,
        url: endpoint.url,
        status: result.status || 0,
        passed: result.passed === true && exitCode === 0 && !killed,
        failures: result.failures || [],
        body: result.body,
        reqBody: result.reqBody || null,
        durationMs: result.durationMs || 0,
        timedOut: killed,
        healed: false
      };

      // ── Token Expired (401) Detection & Retry ──────────────────────────────
      // If we get a 401 and this is NOT an RBAC/auth test expecting 401,
      // it likely means the bearer token expired mid-run. Refresh and retry.
      if (!sub.passed && sub.status === 401 && !killed) {
        const expectedText = (testCase.expectedResult || testCase['Expected Result'] || '').toLowerCase();
        const titleLower = (testCase.title || testCase.Title || '').toLowerCase();
        const moduleLower = (testCase.module || testCase.Module || '').toLowerCase();
        const expects401 = /\b(401|unauthorized|forbidden|denied|rejected|rbac|non.?admin)\b/.test(expectedText + ' ' + titleLower + ' ' + moduleLower);

        if (!expects401) {
          log(`[CODEGEN]   ⚠ Got 401 — token may have expired, attempting refresh...`);
          const newToken = await refreshBearerToken({ config, responseChain, runtime, onLog });
          if (newToken) {
            responseChain.accessToken = newToken;
            runtime.bearerToken = newToken;

            // Retry the request with the new token
            const retryResultPath = path.join(RESULTS_TMP_DIR, `result-${caseId}-reauth-${Date.now()}.json`);
            const retryScript = generateScript({
              testCase,
              endpoint,
              config,
              resultPath: retryResultPath,
              runtime,
              responseChain,
              aiBody: null,
              aiAssertions: null
            });

            const retryRun = await runScript({
              scriptSource: retryScript,
              caseId: `${caseId}-reauth`,
              resultPath: retryResultPath,
              timeoutMs: config.execution?.timeoutMs || 30000,
              onLog
            });

            try { fs.unlinkSync(retryResultPath); } catch {}

            if (retryRun.result.status !== 401) {
              // Update sub with retry results (even if it's a different error, at least it's not 401)
              sub = {
                ...sub,
                status: retryRun.result.status || 0,
                passed: retryRun.result.passed === true && retryRun.exitCode === 0 && !retryRun.killed,
                failures: retryRun.result.failures || [],
                body: retryRun.result.body,
                reqBody: retryRun.result.reqBody || sub.reqBody,
                durationMs: sub.durationMs + (retryRun.result.durationMs || 0),
                healed: retryRun.result.passed === true,
                healReason: 'Token refreshed after 401'
              };
              if (sub.passed) {
                log(`[CODEGEN]   ✓ Retry after token refresh PASSED (HTTP ${sub.status})`);
              } else {
                log(`[CODEGEN]   ↻ Retry after token refresh: HTTP ${sub.status} (${sub.failures.join(' | ')})`);
              }
            } else {
              log(`[CODEGEN]   ✗ Still getting 401 after token refresh`);
            }
          }
        }
      }

      // ── Adaptive Retry: on 400/422, analyze error and retry with corrected body ─
      if (!sub.passed && (sub.status === 400 || sub.status === 422) && !killed) {
        const { correctedBody, reason } = await analyzeAndCorrect({
          status: sub.status,
          responseBody: sub.body,
          requestBody: sub.reqBody,
          endpointPath: endpoint.rawPath,
          method: endpoint.method,
          config,
          onLog,
          aiLayer
        });

        if (correctedBody) {
          log(`[CODEGEN]   🔄 Adaptive retry: ${reason}`);
          const retryResultPath = path.join(RESULTS_TMP_DIR, `result-${caseId}-retry-${Date.now()}.json`);
          const retryScript = generateScript({
            testCase,
            endpoint,
            config,
            resultPath: retryResultPath,
            runtime,
            responseChain,
            aiBody: correctedBody,  // Use corrected body
            aiAssertions: null      // Let algorithmic decide
          });

          const retryRun = await runScript({
            scriptSource: retryScript,
            caseId: `${caseId}-retry`,
            resultPath: retryResultPath,
            timeoutMs: config.execution?.timeoutMs || 30000,
            onLog
          });

          try { fs.unlinkSync(retryResultPath); } catch {}

          if (retryRun.result.passed === true && retryRun.exitCode === 0) {
            sub = {
              ...sub,
              status: retryRun.result.status,
              body: retryRun.result.body,
              reqBody: correctedBody,
              passed: true,
              failures: [],
              durationMs: sub.durationMs + (retryRun.result.durationMs || 0),
              healed: true,
              healReason: `Adaptive retry: ${reason}`
            };
            log(`[CODEGEN]   ✓ Retry PASSED (HTTP ${sub.status})`);
          } else {
            log(`[CODEGEN]   ✗ Retry also failed (HTTP ${retryRun.result.status || 0})`);
          }
        }
      }

      // ── 404 handling: report as failure (no skipping) ─────────────────────
      // Previously this marked 404s as "inconclusive" and skipped them.
      // Now we report them honestly as failures so nothing gets hidden.
      if (!sub.passed && sub.status === 404) {
        const expectedText = (testCase.expectedResult || testCase['Expected Result'] || '').toLowerCase();
        const isPositiveTest = !/\b(error|reject|denied|fail|invalid|blocked|forbidden)\b/.test(expectedText);
        if (isPositiveTest) {
          sub.failures = [`Endpoint returned 404 — may not exist on target API`];
        }
      }

      // ── Connection error handling ───────────────────────────────────────────
      if (!sub.passed && sub.status === 0 && sub.failures.some(f => /connection error|ECONNRESET|ECONNREFUSED|timed out|timeout/i.test(f))) {
        const expectedText = (testCase.expectedResult || testCase['Expected Result'] || '').toLowerCase();
        const isPositiveTest = !/\b(error|reject|denied|fail|invalid|blocked|forbidden)\b/.test(expectedText);
        if (isPositiveTest) {
          sub.failures = [`Server connection failed — endpoint may not be available: ${sub.failures[0]}`];
        }
      }

      // ── Self-Healing: attempt retry on 404/400 failures ─────────────────
      if (!sub.passed && aiLayer.enabled && aiLayer.featureFlags.selfHealing && runtime?.bearerToken) {
        const healResult = await attemptHeal({
          sub,
          testCase,
          config,
          fixtures,
          bearerToken: responseChain?.accessToken || runtime.bearerToken,
          aiLayer,
          onLog
        });

        if (healResult.healed && healResult.retryResult) {
          sub = {
            ...sub,
            status: healResult.retryResult.status,
            body: healResult.retryResult.body,
            passed: true,
            failures: [],
            healed: true,
            originalFailure: { status: sub.status, failures: sub.failures }
          };
        } else if (healResult.retryResult) {
          // Retry was attempted but also failed
          sub.retryResult = healResult.retryResult;
          sub.healReason = healResult.reason;
        }
      }

      subResults.push(sub);

      // Update response chain with tokens from responses (even from "failed" tests,
      // because a test may "fail" on assertion but still return valid tokens)
      // IMPORTANT: Never clear tokens from logout responses
      const isLogoutEndpoint = /logout/i.test(endpoint.rawPath || '');
      if (sub.body && typeof sub.body === 'object' && !isLogoutEndpoint) {
        const body = sub.body;
        // Capture tempToken (from login)
        if (body.data?.tempToken) responseChain.tempToken = body.data.tempToken;
        if (body.tempToken) responseChain.tempToken = body.tempToken;
        // Capture accessToken (from OTP verify or refresh) — only from successful responses
        if (sub.status >= 200 && sub.status < 300) {
          if (body.data?.accessToken) responseChain.accessToken = body.data.accessToken;
          if (body.accessToken) responseChain.accessToken = body.accessToken;
          if (body.data?.access_token) responseChain.accessToken = body.data.access_token;
          if (body.access_token) responseChain.accessToken = body.access_token;

          // ── Recursive JWT Token Finder ──────────────────────────────────────
          // If standard paths didn't capture a token, recursively search the
          // response body for any JWT-shaped value (eyJ...) regardless of key name.
          // Handles non-standard auth responses like { authentication: { token: "eyJ..." } }
          if (!responseChain.accessToken || responseChain.accessToken === runtime?.bearerToken) {
            const foundJwt = findJwtInObject(body);
            if (foundJwt) {
              responseChain.accessToken = foundJwt;
              runtime.bearerToken = foundJwt;
              log(`[CODEGEN]   🔑 Captured JWT token from response (recursive find)`);
            }
          }

          // Capture refreshToken
          if (body.data?.refreshToken) responseChain.refreshToken = body.data.refreshToken;
          if (body.refreshToken) responseChain.refreshToken = body.refreshToken;
          if (body.data?.refresh_token) responseChain.refreshToken = body.data.refresh_token;
          if (body.refresh_token) responseChain.refreshToken = body.refresh_token;

          // ── Dynamic Resource ID Capture ──────────────────────────────────────
          // After a successful POST/PUT (create/update), extract the resource ID
          // from the response and store it keyed by resource type (from the endpoint path)
          if (sub.method === 'POST' || sub.method === 'PUT') {
            const resourceType = extractResourceType(endpoint.rawPath);
            const resourceId = extractResourceId(body);
            if (resourceType && resourceId) {
              responseChain.resourceIds[resourceType] = resourceId;
              log(`[CODEGEN]   📎 Captured ${resourceType} ID: ${resourceId}`);
            }
          }

          // ── Dynamic Resource ID Capture from GET list responses ───────────
          // When a GET request returns a paginated list, capture the first item's ID.
          // This allows subsequent tests needing a real entity ID (e.g. GET /bookings/{id})
          // to use an actual ID instead of the fallback '1'.
          if (sub.method === 'GET') {
            const resourceType = extractResourceType(endpoint.rawPath);
            if (resourceType && !responseChain.resourceIds[resourceType]) {
              const listId = extractIdFromListResponse(body);
              if (listId) {
                responseChain.resourceIds[resourceType] = listId;
                log(`[CODEGEN]   📎 Captured ${resourceType} ID from list: ${listId}`);
              } else {
                // Also try extracting from a detail response (single entity GET)
                const detailId = extractResourceId(body);
                if (detailId && detailId !== '1') {
                  responseChain.resourceIds[resourceType] = detailId;
                  log(`[CODEGEN]   📎 Captured ${resourceType} ID from detail: ${detailId}`);
                }
              }
            }
            
            // Additionally, scan all nested entity IDs from the response
            // e.g. a detail response may include related entity IDs (userId, orderId, etc.)
            const data = body.data || body;
            if (data && typeof data === 'object' && !Array.isArray(data)) {
              for (const [key, val] of Object.entries(data)) {
                if ((key.endsWith('Id') || key.endsWith('Uuid')) && val && typeof val === 'string' && val.length > 4 && val !== '1') {
                  // Capture any entity reference field ending in Id/Uuid
                  // Skip the entity's own primary ID fields (id, _id, uuid)
                  const isPrimaryId = /^(id|_id|uuid)$/i.test(key);
                  if (!isPrimaryId) {
                    // Convert camelCase key to resource type: "riderId" → "riders"
                    const resName = key.replace(/(Id|Uuid)$/, '') + 's';
                    if (!responseChain.resourceIds[resName]) {
                      responseChain.resourceIds[resName] = val;
                    }
                  }
                }
              }
            }
          }
        }
      }

      if (!sub.passed) {
        allPassed = false;
        log(`[CODEGEN]   ✗ FAILED: ${sub.failures.join(' | ')}`);
      } else {
        log(`[CODEGEN]   ✓ PASSED (HTTP ${sub.status})`);
      }

      // ── Post-Execution Graph: AI chain extraction for 2xx responses ─────
      // Invoked after algorithmic chain extraction — if algorithmic missed values,
      // AI will attempt to extract additional chain values
      if (postExecutionGraph && aiLayer.enabled && sub.status >= 200 && sub.status < 300 && sub.body) {
        try {
          const postExecResult = await postExecutionGraph.invoke({
            result: { status: sub.status, body: sub.body },
            endpoint: endpoint.rawPath || '',
            method: endpoint.method || 'GET',
            requestBody: sub.reqBody || null,
            responseChain
          });

          // Merge any AI-extracted values into the response chain
          if (postExecResult && postExecResult.extractedValues && typeof postExecResult.extractedValues === 'object') {
            if (!responseChain.extractedValues) responseChain.extractedValues = {};
            Object.assign(responseChain.extractedValues, postExecResult.extractedValues);
          }
        } catch (e) {
          // Post-execution graph errors are non-fatal — silently continue
        }
      }

      // Pacing delay between endpoints to avoid rate limiting
      await new Promise(r => setTimeout(r, config?.execution?.pacingDelayMs || 2000));
    }

    const caseResult = {
      id: caseId,
      title: caseTitle,
      module: caseModule,
      endpoints: endpoints.map(e => `${e.method} ${e.rawPath}`),
      passed: allPassed,
      skipped: false,
      failures: subResults.flatMap(s => s.failures),
      subResults,
      testCase
    };

    // ── Screenshot: AFTER test case ───────────────────────────────────────
    if (capturer) {
      await capturer.captureAfter(caseId, allPassed);
    }

    results.push(caseResult);

    if (allPassed) {
      passCount++;
      log(`[CODEGEN]   → PASSED`);
    } else {
      failCount++;
      log(`[CODEGEN]   → FAILED`);
    }

    // Delay between test cases to avoid rate limiting
    if (i < ordered.length - 1) {
      await new Promise(r => setTimeout(r, Math.round((config?.execution?.pacingDelayMs || 2000) / 2)));
    }
  }

  const summary = {
    total: results.length,
    passed: passCount,
    failed: failCount,
    skipped: skipCount,
    passRate: results.length > 0 ? ((passCount / (results.length - skipCount)) * 100).toFixed(2) : '0.00'
  };

  log(`[CODEGEN] ══════════════════════════════════════════════`);
  log(`[CODEGEN] SUITE COMPLETE`);
  log(`[CODEGEN]   Total        : ${summary.total}`);
  log(`[CODEGEN]   Passed       : ${summary.passed}`);
  log(`[CODEGEN]   Failed       : ${summary.failed}`);
  log(`[CODEGEN]   Skipped      : ${summary.skipped}`);
  log(`[CODEGEN]   Pass Rate    : ${summary.passRate}%`);
  log(`[CODEGEN] ══════════════════════════════════════════════`);

  // ── AI Run Summary & Cache Persistence ──────────────────────────────────
  if (aiLayer.enabled) {
    aiLayer.logSummary();

    // Persist prompt cache to disk at run end if ai.cache is true
    if (promptCache && config.ai && config.ai.cache && config.ai.cachePath) {
      try {
        promptCache.persist(config.ai.cachePath);
        log(`[AI] Prompt cache persisted to ${config.ai.cachePath} (${promptCache.hits} hits, ${promptCache.misses} misses)`);
      } catch (e) {
        log(`[AI] Cache persist failed: ${e.message}`);
      }
    }
  }

  const reportPaths = writeCodegenReport({ runId, config, summary, results });
  log(`[CODEGEN] 📄 Report: ${reportPaths.html}`);

  // ── Dispose shared API context ──────────────────────────────────────────
  await disposeSharedContext();

  // ── Screenshot: Write metadata and close browser ────────────────────────
  if (capturer) {
    capturer.stopLivePreview();
    capturer.writeMetadata(results);
    await capturer.close();
  }

  return { summary, results, reportPaths };
}

module.exports = { runCodegenSuite };
