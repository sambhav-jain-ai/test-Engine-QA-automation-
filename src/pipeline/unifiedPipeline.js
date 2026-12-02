/**
 * unifiedPipeline.js
 * ──────────────────
 * The unified 3-phase pipeline orchestrator.
 *
 * Phase 1: UI Crawl — Login → OTP → Click all elements → Document routes
 * Phase 2: API Testing — Read XLSX endpoints → Run tests → Deep Crawler captures URLs
 * Phase 3: AI Retry — Analyze failures → Correct scripts → Rerun failed tests
 *
 * Produces a single unified HTML report covering all phases.
 */

'use strict';

const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const { info, error } = require('../utils/logger');
const { authenticateViaUi } = require('../suite/uiAuth');
const { bootstrapApiAuth } = require('../codegen/apiBootstrapAuth');
const { runClassifiedPipeline } = require('./classifiedPipeline');
const { deepCrawl } = require('../codegen/deepCrawler');
const { analyzeFailures } = require('../codegen/failureAnalyzer');
const { generateScript } = require('../codegen/scriptGenerator');
const { runScript } = require('../codegen/scriptRunner');
const { parseEndpoints } = require('../codegen/endpointParser');
const { createAiLayer } = require('../ai/aiLayer');
const { crawlUi } = require('./uiCrawler');
const { writeUnifiedReport } = require('./unifiedReporter');

const RESULTS_TMP_DIR = path.resolve(process.cwd(), 'configs', 'tmp', 'results');

/**
 * Run the unified 3-phase pipeline.
 *
 * @param {object} opts
 * @param {string} opts.suiteDir - Directory containing XLSX/CSV files
 * @param {object} opts.config - Full suite config
 * @param {string} opts.runId - Unique run identifier
 * @param {function} [opts.onLog] - Live log callback
 * @returns {Promise<{summary, reportPaths}>}
 */
async function runUnifiedPipeline({ suiteDir, config, runId, onLog }) {
  const log = (line) => { info(line); onLog?.(line); };

  fs.mkdirSync(RESULTS_TMP_DIR, { recursive: true });

  const pipelineResult = {
    runId,
    phase1: { routes: [], interactions: [], errors: [], screenshots: [] },
    phase2: { results: [], summary: null, deepCrawlKnowledge: null },
    phase3: { retried: [], corrections: [] },
    finalSummary: null
  };

  let runtime = null;
  let browser = null;
  let authenticatedPage = null;

  // ══════════════════════════════════════════════════════════════════════════
  // AUTHENTICATION
  // ══════════════════════════════════════════════════════════════════════════
  log('[PIPELINE] ══════════════════════════════════════════════');
  log('[PIPELINE] UNIFIED PIPELINE — Starting');
  log('[PIPELINE] ══════════════════════════════════════════════');

  const hasCredentials = !!(config.auth?.username && config.auth?.password);
  const needsAuth = config.auth?.enabled !== false && hasCredentials;

  if (needsAuth) {
    // Primary: API bootstrap auth (fast, no browser needed)
    log('[PIPELINE] Phase 0: Authentication...');
    try {
      const bootstrapResult = await bootstrapApiAuth({ config, onLog });
      if (bootstrapResult.accessToken) {
        runtime = {
          bearerToken: bootstrapResult.accessToken,
          storageStatePath: '',
          refreshToken: bootstrapResult.refreshToken || '',
          tempToken: bootstrapResult.tempToken || ''
        };
        log('[PIPELINE] ✓ API auth succeeded — bearer token obtained');
      }
    } catch (err) {
      log(`[PIPELINE] API auth failed: ${err.message} — trying UI auth...`);
    }

    // Fallback: Browser UI auth only if API bootstrap failed
    if (!runtime || !runtime.bearerToken) {
      browser = await chromium.launch({ headless: config.execution?.headless !== false });
      try {
        const authSession = await authenticateViaUi({ browser, config, runId });
        runtime = {
          bearerToken: authSession.bearerToken || '',
          storageStatePath: authSession.storageStatePath || '',
          refreshToken: '',
          tempToken: ''
        };
        authenticatedPage = authSession.page;
        log('[PIPELINE] ✓ UI auth succeeded');
      } catch (err) {
        log(`[PIPELINE] ⚠ Authentication failed: ${err.message} — continuing without auth`);
        if (browser) await browser.close().catch(() => {});
        browser = null;
        runtime = { bearerToken: '', storageStatePath: '' };
      }
    }
  } else {
    runtime = { bearerToken: '', storageStatePath: '' };
    log('[PIPELINE] Auth disabled — running unauthenticated');
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PHASE 1: UI CRAWL & DISCOVERY
  // ══════════════════════════════════════════════════════════════════════════
  log('[PIPELINE] ══════════════════════════════════════════════');
  log('[PIPELINE] PHASE 1 / 3 — UI Crawl & Discovery');
  log('[PIPELINE] ══════════════════════════════════════════════');

  try {
    // Create a browser for UI crawling if we don't have one
    if (!browser) {
      browser = await chromium.launch({ headless: config.execution?.headless !== false });
    }

    const uiCrawlResult = await crawlUi({
      browser,
      config,
      runtime,
      runId,
      onLog
    });

    pipelineResult.phase1 = uiCrawlResult;
    log(`[PIPELINE] Phase 1 complete: ${uiCrawlResult.routes.length} routes, ${uiCrawlResult.interactions.length} interactions`);
  } catch (err) {
    log(`[PIPELINE] ⚠ Phase 1 error: ${err.message} — continuing to Phase 2`);
    pipelineResult.phase1.errors.push(err.message);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PHASE 2: API TESTING (from XLSX) + DEEP CRAWLER
  // ══════════════════════════════════════════════════════════════════════════
  log('[PIPELINE] ══════════════════════════════════════════════');
  log('[PIPELINE] PHASE 2 / 3 — API Testing + Deep Crawl');
  log('[PIPELINE] ══════════════════════════════════════════════');

  let deepCrawlKnowledge = null;

  try {
    // Run Deep Crawler in parallel with classified tests
    // First, launch a page for the deep crawler
    if (browser) {
      const crawlContext = await browser.newContext({
        ignoreHTTPSErrors: true,
        ...(runtime?.storageStatePath && fs.existsSync(runtime.storageStatePath)
          ? { storageState: runtime.storageStatePath } : {})
      });
      const crawlPage = await crawlContext.newPage();

      // Start deep crawl (async — runs in background)
      const deepCrawlPromise = deepCrawl({ page: crawlPage, config, onLog })
        .catch(err => { log(`[PIPELINE] Deep crawl warning: ${err.message}`); return null; });

      // Run classified pipeline (classification + execution)
      const classifiedResult = await runClassifiedPipeline({
        suiteDir,
        config,
        runId,
        runtime,
        onLog
      });

      // Map classified results to the expected format
      const mappedResults = (classifiedResult.results || []).map(r => ({
        ...r,
        passed: r.status === 'passed',
        skipped: r.status === 'skipped'
      }));

      pipelineResult.phase2.results = mappedResults;
      pipelineResult.phase2.summary = classifiedResult.summary;

      // Wait for deep crawl to finish
      deepCrawlKnowledge = await deepCrawlPromise;
      pipelineResult.phase2.deepCrawlKnowledge = deepCrawlKnowledge;

      await crawlPage.close().catch(() => {});
      await crawlContext.close().catch(() => {});
    } else {
      // No browser — just run classified pipeline
      const classifiedResult = await runClassifiedPipeline({
        suiteDir,
        config,
        runId,
        runtime,
        onLog
      });

      const mappedResults = (classifiedResult.results || []).map(r => ({
        ...r,
        passed: r.status === 'passed',
        skipped: r.status === 'skipped'
      }));

      pipelineResult.phase2.results = mappedResults;
      pipelineResult.phase2.summary = classifiedResult.summary;
    }

    log(`[PIPELINE] Phase 2 complete: ${pipelineResult.phase2.summary?.passed || 0} passed, ${pipelineResult.phase2.summary?.failed || 0} failed`);
  } catch (err) {
    log(`[PIPELINE] ⚠ Phase 2 error: ${err.message}`);
    log(`[PIPELINE] ⚠ Stack: ${err.stack?.split('\n').slice(0,3).join(' | ')}`);
    // Write error details to a file for debugging
    try { fs.writeFileSync(path.resolve(process.cwd(), 'reports', `phase2-error-${runId}.txt`), `${err.message}\n\n${err.stack}`, 'utf8'); } catch {}
    pipelineResult.phase2.results = [];
    pipelineResult.phase2.summary = { total: 0, passed: 0, failed: 0, skipped: 0, passRate: '0' };
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PHASE 3: AI-ASSISTED RETRY (only failed tests)
  // ══════════════════════════════════════════════════════════════════════════
  const failedTests = (pipelineResult.phase2.results || []).filter(r => !r.passed && !r.skipped);

  if (failedTests.length > 0) {
    log('[PIPELINE] ══════════════════════════════════════════════');
    log(`[PIPELINE] PHASE 3 / 3 — AI Retry (${failedTests.length} failed tests)`);
    log('[PIPELINE] ══════════════════════════════════════════════');

    try {
      const aiLayer = createAiLayer(config);
      const knowledge = deepCrawlKnowledge || { entities: {}, apiEndpoints: {}, fixtures: {}, pages: [] };

      // Analyze failures
      const corrections = await analyzeFailures({
        failedResults: failedTests,
        knowledge,
        config,
        aiLayer,
        onLog
      });

      pipelineResult.phase3.corrections = corrections;

      // Retry corrected tests
      for (const correction of corrections) {
        const originalResult = failedTests.find(r => r.id === correction.caseId);
        if (!originalResult) continue;

        // Apply fixture corrections to config
        if (correction.fixtures) {
          if (!config.suites) config.suites = {};
          if (!config.suites.fixtures) config.suites.fixtures = {};
          Object.assign(config.suites.fixtures, correction.fixtures);
        }

        // Re-parse endpoints with corrected fixtures
        const testCase = originalResult.testCase;
        const endpoints = parseEndpoints(testCase, config, { resourceIds: knowledge.fixtures || {} });

        if (endpoints.length === 0) continue;

        log(`[PIPELINE]   ↻ Retrying: ${correction.caseId} — ${correction.reason}`);

        let retryPassed = false;
        const retrySubResults = [];

        for (const endpoint of endpoints) {
          const resultPath = path.join(RESULTS_TMP_DIR, `result-${correction.caseId}-ph3-${Date.now()}.json`);
          const scriptSource = generateScript({
            testCase,
            endpoint,
            config,
            resultPath,
            runtime,
            responseChain: { accessToken: runtime?.bearerToken || '', resourceIds: knowledge.fixtures || {} },
            aiBody: correction.body || null,
            aiAssertions: null
          });

          const { result } = await runScript({
            scriptSource,
            caseId: `${correction.caseId}-retry`,
            resultPath,
            timeoutMs: config.execution?.timeoutMs || 30000,
            onLog
          });

          try { fs.unlinkSync(resultPath); } catch {}

          const passed = result.passed === true;
          retrySubResults.push({
            endpoint: endpoint.rawPath,
            method: endpoint.method,
            status: result.status || 0,
            passed,
            failures: result.failures || [],
            body: result.body
          });

          if (passed) {
            log(`[PIPELINE]     ✓ PASSED (HTTP ${result.status})`);
            retryPassed = true;
          } else {
            log(`[PIPELINE]     ✗ Still failed (HTTP ${result.status})`);
          }

          // Pacing
          await new Promise(r => setTimeout(r, config?.execution?.pacingDelayMs || 1000));
        }

        pipelineResult.phase3.retried.push({
          caseId: correction.caseId,
          reason: correction.reason,
          passed: retryPassed,
          subResults: retrySubResults
        });
      }

      const retriedCount = pipelineResult.phase3.retried.length;
      const fixedCount = pipelineResult.phase3.retried.filter(r => r.passed).length;
      log(`[PIPELINE] Phase 3 complete: ${fixedCount}/${retriedCount} tests fixed by AI retry`);
    } catch (err) {
      log(`[PIPELINE] ⚠ Phase 3 error: ${err.message}`);
    }
  } else {
    log('[PIPELINE] ══════════════════════════════════════════════');
    log('[PIPELINE] PHASE 3 / 3 — Skipped (no failed tests)');
    log('[PIPELINE] ══════════════════════════════════════════════');
  }

  // ══════════════════════════════════════════════════════════════════════════
  // FINAL REPORT
  // ══════════════════════════════════════════════════════════════════════════
  log('[PIPELINE] ══════════════════════════════════════════════');
  log('[PIPELINE] Generating unified report...');

  // Compute final summary
  const totalApiTests = pipelineResult.phase2.results.length;
  const phase2Passed = pipelineResult.phase2.results.filter(r => r.passed).length;
  const phase3Fixed = pipelineResult.phase3.retried.filter(r => r.passed).length;
  const totalPassed = phase2Passed + phase3Fixed;
  const totalFailed = totalApiTests - totalPassed;

  pipelineResult.finalSummary = {
    totalRoutes: pipelineResult.phase1.routes.length,
    totalInteractions: pipelineResult.phase1.interactions.length,
    totalApiTests,
    phase2Passed,
    phase3Fixed,
    totalPassed,
    totalFailed,
    passRate: totalApiTests > 0 ? ((totalPassed / totalApiTests) * 100).toFixed(2) : '0.00'
  };

  // Generate single unified report — report-{runId}.html
  // The classifiedPipeline in Phase 2 writes this report.
  // If it wasn't generated (e.g. pipeline error), write it here as fallback.
  const reportPath = path.resolve(process.cwd(), 'reports', `report-${runId}.html`);
  let reportPaths;
  if (fs.existsSync(reportPath)) {
    reportPaths = { html: reportPath };
  } else {
    reportPaths = writeUnifiedReport({ runId, config, pipelineResult });
  }

  log(`[PIPELINE] ══════════════════════════════════════════════`);
  log(`[PIPELINE] PIPELINE COMPLETE`);
  log(`[PIPELINE]   UI Routes     : ${pipelineResult.finalSummary.totalRoutes}`);
  log(`[PIPELINE]   API Tests     : ${pipelineResult.finalSummary.totalApiTests}`);
  log(`[PIPELINE]   Phase 2 Pass  : ${pipelineResult.finalSummary.phase2Passed}`);
  log(`[PIPELINE]   Phase 3 Fixed : ${pipelineResult.finalSummary.phase3Fixed}`);
  log(`[PIPELINE]   Total Pass    : ${pipelineResult.finalSummary.totalPassed}`);
  log(`[PIPELINE]   Total Fail    : ${pipelineResult.finalSummary.totalFailed}`);
  log(`[PIPELINE]   Pass Rate     : ${pipelineResult.finalSummary.passRate}%`);
  log(`[PIPELINE] 📄 Report: ${reportPaths.html}`);
  log(`[PIPELINE] ══════════════════════════════════════════════`);

  // Cleanup
  if (browser) await browser.close().catch(() => {});

  return { summary: pipelineResult.finalSummary, reportPaths, pipelineResult };
}

module.exports = { runUnifiedPipeline };
