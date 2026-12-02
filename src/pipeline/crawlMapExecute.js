'use strict';

/**
 * crawlMapExecute.js — Pipeline Orchestrator
 * ───────────────────────────────────────────
 * Top-level module coordinating the three-phase Crawl-Map-Execute pipeline:
 *   Phase 1: Deep Crawl → produces SiteMap
 *   Phase 2: AI Mapping → produces MappingResult
 *   Phase 3: Guided Execution → produces test results
 *
 * Validates: Requirements 1.1–1.8, 5.1–5.8, 6.1, 6.3, 7.1–7.5, 8.1–8.3
 */

const { loadSuiteCases } = require('../suite/suiteLoader');
const { classifyAll } = require('../codegen/testCaseClassifier');
const { crawlSite } = require('./deepSiteCrawler');
const { mapTestCases } = require('./aiTestMapper');
const { executeUiTest } = require('../codegen/uiTestExecutor');
const { parseSteps } = require('../codegen/stepParser');
const { createAiLayer } = require('../ai/aiLayer');
const { generateReport } = require('./crawlMapReporter');
const { info } = require('../utils/logger');

// ─── Constants ───────────────────────────────────────────────────────────────

const DEFAULT_PACING_DELAY = 300;
const LOW_CONFIDENCE_THRESHOLD = 0.3;

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Build an empty result structure.
 */
function emptyResult() {
  return {
    summary: { total: 0, passed: 0, failed: 0, skipped: 0 },
    results: [],
    reportPaths: []
  };
}

/**
 * Build an error result where all tests are marked as failed.
 */
function errorResult(testCases, errorMessage) {
  const results = testCases.map(tc => ({
    id: tc.id,
    title: tc.title,
    status: 'failed',
    error: errorMessage
  }));
  return {
    summary: {
      total: testCases.length,
      passed: 0,
      failed: testCases.length,
      skipped: 0
    },
    results,
    reportPaths: []
  };
}

/**
 * Build a result where all tests are skipped.
 */
function allSkippedResult(testCases, skipReason) {
  const results = testCases.map(tc => ({
    id: tc.id,
    title: tc.title,
    status: 'skipped',
    skipReason
  }));
  return {
    summary: {
      total: testCases.length,
      passed: 0,
      failed: 0,
      skipped: testCases.length
    },
    results,
    reportPaths: []
  };
}

// ─── Main Orchestrator ───────────────────────────────────────────────────────

/**
 * Run the Crawl-Map-Execute pipeline.
 *
 * @param {object} opts
 * @param {string} opts.suiteDir - Path to test suite XLSX directory
 * @param {object} opts.config - Suite configuration
 * @param {string} opts.runId - Unique run identifier
 * @param {object} opts.runtime - { storageStatePath, bearerToken }
 * @param {function} opts.onLog - Log callback
 * @param {object} [opts._deps] - Dependency injection for testing
 * @returns {Promise<{ summary, results, reportPaths }>}
 */
async function runCrawlMapExecute({ suiteDir, config, runId, runtime, onLog, _deps }) {
  // Resolve dependencies (allow full injection for testing)
  const deps = {
    loadSuiteCases,
    classifyAll,
    crawlSite,
    mapTestCases,
    executeUiTest,
    parseSteps,
    createAiLayer,
    delay: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
    ..._deps
  };

  const log = (line) => { info(line); onLog?.(line); };
  const pacingDelay = config?.crawl?.pacingDelay ?? DEFAULT_PACING_DELAY;

  // ─── Step 1: Load test cases ─────────────────────────────────────────────
  let testCases;
  try {
    testCases = await deps.loadSuiteCases(suiteDir);
  } catch (err) {
    log(`[PIPELINE] ✗ Failed to load test cases: ${err.message}`);
    return emptyResult();
  }

  if (!testCases || testCases.length === 0) {
    log('[PIPELINE] No test cases found in suite directory');
    return emptyResult();
  }

  // ─── Step 2: Classify and filter to UI-only ──────────────────────────────
  let uiTests;
  try {
    const classification = await deps.classifyAll(testCases);
    uiTests = classification.classifications
      .filter(c => c.label === 'ui')
      .map(c => c.testCase);
  } catch (err) {
    log(`[PIPELINE] ✗ Classification failed: ${err.message}`);
    return emptyResult();
  }

  if (uiTests.length === 0) {
    log('[PIPELINE] No UI test cases found after classification');
    return emptyResult();
  }

  log(`[PIPELINE] Found ${uiTests.length} UI test case(s) to execute`);

  // ─── Step 3: Create AI layer ─────────────────────────────────────────────
  let aiLayer;
  try {
    aiLayer = deps.createAiLayer(config);
    log(`[PIPELINE] AI layer created: enabled=${aiLayer?.enabled}, provider=${aiLayer?.provider?.provider || 'none'}, hasComplete=${typeof aiLayer?.provider?.complete}`);
  } catch (err) {
    log(`[PIPELINE] ✗ Failed to create AI layer: ${err.message}`);
    return errorResult(uiTests, `AI layer initialization failed: ${err.message}`);
  }

  // ─── Phase 1: Deep Crawl ─────────────────────────────────────────────────
  log('[PIPELINE] Phase 1: Deep crawl starting...');

  let siteMap;
  try {
    siteMap = await deps.crawlSite({ config, runtime, onLog });
  } catch (err) {
    log(`[PIPELINE] ✗ Phase 1 crashed: ${err.message}`);
    return errorResult(uiTests, `Deep crawl failed: ${err.message}`);
  }

  // Abort if Site_Map is empty
  if (!siteMap || !siteMap.pages || siteMap.pages.length === 0) {
    log('[PIPELINE] ✗ Phase 1 produced empty Site_Map — aborting');
    return errorResult(uiTests, 'No pages discovered during deep crawl');
  }

  log(`[PIPELINE] Phase 1 → 2: Site map produced (${siteMap.pages.length} page(s)), starting AI mapping...`);

  // ─── Phase 2: AI Mapping ─────────────────────────────────────────────────
  let mappingResult;
  try {
    mappingResult = await deps.mapTestCases({ siteMap, testCases: uiTests, aiLayer, config, onLog });
  } catch (err) {
    log(`[PIPELINE] ✗ Phase 2 crashed: ${err.message}`);
    return allSkippedResult(uiTests, 'AI mapping unavailable');
  }

  // Handle AI mapper failure (returns success: false)
  if (!mappingResult || !mappingResult.success) {
    log(`[PIPELINE] ✗ Phase 2 AI mapper failed: ${mappingResult?.error || 'unknown error'}`);
    return allSkippedResult(uiTests, 'AI mapping unavailable');
  }

  // Abort if zero mappings
  if (!mappingResult.mappings || mappingResult.mappings.length === 0) {
    log('[PIPELINE] ✗ Phase 2 returned zero mappings — aborting');
    return errorResult(uiTests, 'AI mapping returned zero mappings');
  }

  log(`[PIPELINE] Phase 2 → 3: Mappings ready (${mappingResult.mappings.length} mapping(s)), starting guided execution...`);

  // ─── Phase 3: Guided Execution ───────────────────────────────────────────
  const results = [];
  const reportPaths = [];
  let passed = 0;
  let failed = 0;
  let skipped = 0;

  // Launch browser for Phase 3 execution
  let browser = null;
  let context = null;
  let page = null;

  // If executeUiTest is injected via _deps, skip real browser (test mode)
  const useRealBrowser = !_deps?.executeUiTest;

  if (useRealBrowser) {
    try {
      const chromium = deps.chromium || require('playwright').chromium;
      browser = await chromium.launch({ headless: config?.execution?.headless !== false });
      const contextOpts = {};
      if (runtime?.storageStatePath) {
        try {
          const fs = require('fs');
          if (fs.existsSync(runtime.storageStatePath)) {
            contextOpts.storageState = runtime.storageStatePath;
          }
        } catch {}
      }
      context = await browser.newContext(contextOpts);
      page = await context.newPage();
      log('[PIPELINE] Browser launched for Phase 3 execution');
    } catch (err) {
      log(`[PIPELINE] ✗ Browser launch failed: ${err.message} — all tests will fail`);
      for (const testCase of uiTests) {
        results.push({
          id: testCase.id,
          title: testCase.title,
          status: 'failed',
          error: `Browser launch failed: ${err.message}`
        });
        failed++;
      }
      return { summary: { total: uiTests.length, passed, failed, skipped }, results, reportPaths: [] };
    }
  }

  for (let i = 0; i < uiTests.length; i++) {
    const testCase = uiTests[i];
    const mapping = mappingResult.mappings.find(m => m.testId === testCase.id);

    // Low-confidence skip
    if (!mapping || mapping.confidence < LOW_CONFIDENCE_THRESHOLD) {
      results.push({
        id: testCase.id,
        title: testCase.title,
        status: 'skipped',
        skipReason: 'No confident page mapping found',
        confidence: mapping?.confidence || 0
      });
      skipped++;
      continue;
    }

    // Collect screenshots for this test (defined before try/catch so accessible in both paths)
    const testScreenshots = [];

    // Execute test with real Playwright page
    try {
      // Navigate to mapped URL before executing steps (real browser only)
      if (useRealBrowser && page) {
        log(`[PIPELINE] [${testCase.id}] Navigating to ${mapping.pageUrl}`);
        await page.goto(mapping.pageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

        // Capture before-test screenshot
        if (config?.execution?.screenshot !== false) {
          try {
            const fs = require('fs');
            const path = require('path');
            await page.waitForTimeout(2000); // Wait for SPA to render
            const evidenceDir = path.resolve(__dirname, '../../evidence', runId);
            fs.mkdirSync(evidenceDir, { recursive: true });
            const filename = `${testCase.id}-before.png`;
            await page.screenshot({ path: path.join(evidenceDir, filename), fullPage: true });
            testScreenshots.push(`/evidence/${runId}/${filename}`);
          } catch (ssErr) {
            log(`[Screenshot] ${testCase.id} before-capture failed: ${ssErr.message}`);
          }
        }
      }

      const steps = deps.parseSteps(testCase.steps || '');
      const testResult = await deps.executeUiTest({
        page: useRealBrowser ? page : { url: mapping.pageUrl, goto: mapping.pageUrl },
        testCase,
        steps,
        aiLayer,
        config,
        onLog
      });

      // Collect screenshots from test result
      if (testResult && testResult.screenshots && testResult.screenshots.length > 0) {
        const fs = require('fs');
        const path = require('path');
        const evidenceDir = path.resolve(__dirname, '../../evidence', runId);
        fs.mkdirSync(evidenceDir, { recursive: true });

        for (const ss of testResult.screenshots) {
          if (ss.buffer) {
            const filename = `${testCase.id}-step${ss.step}-${ss.type || 'capture'}.png`;
            const ssPath = path.join(evidenceDir, filename);
            fs.writeFileSync(ssPath, ss.buffer);
            testScreenshots.push(`/evidence/${runId}/${filename}`);
          }
        }
      }

      // Capture final state screenshot
      if (useRealBrowser && page && config?.execution?.screenshot !== false) {
        try {
          const fs = require('fs');
          const path = require('path');
          await page.waitForTimeout(1000); // Let page settle after test execution
          const evidenceDir = path.resolve(__dirname, '../../evidence', runId);
          fs.mkdirSync(evidenceDir, { recursive: true });
          const filename = `${testCase.id}-final.png`;
          const ssPath = path.join(evidenceDir, filename);
          await page.screenshot({ path: ssPath, fullPage: true });
          testScreenshots.push(`/evidence/${runId}/${filename}`);
          log(`[Screenshot] ${testCase.id} final: evidence/${runId}/${filename}`);
        } catch (ssErr) {
          log(`[Screenshot] ${testCase.id} final capture failed: ${ssErr.message}`);
        }
      }

      if (testResult && testResult.passed) {
        results.push({
          id: testCase.id,
          title: testCase.title,
          status: 'passed',
          steps: testResult.steps,
          screenshots: testScreenshots,
          mappedUrl: mapping.pageUrl,
          confidence: mapping.confidence
        });
        passed++;
      } else {
        results.push({
          id: testCase.id,
          title: testCase.title,
          status: 'failed',
          steps: testResult?.steps,
          failures: testResult?.failures,
          screenshots: testScreenshots,
          mappedUrl: mapping.pageUrl,
          confidence: mapping.confidence
        });
        failed++;
      }
    } catch (err) {
      // Capture final state screenshot even on error
      if (useRealBrowser && page && config?.execution?.screenshot !== false) {
        try {
          const fs = require('fs');
          const path = require('path');
          const evidenceDir = path.resolve(__dirname, '../../evidence', runId);
          fs.mkdirSync(evidenceDir, { recursive: true });
          const filename = `${testCase.id}-error.png`;
          await page.screenshot({ path: path.join(evidenceDir, filename), fullPage: true });
          testScreenshots.push(`/evidence/${runId}/${filename}`);
        } catch {}
      }

      // Single test error → record and continue
      results.push({
        id: testCase.id,
        title: testCase.title,
        status: 'failed',
        error: `Execution error: ${err.message}`,
        screenshots: testScreenshots,
        mappedUrl: mapping.pageUrl,
        confidence: mapping.confidence
      });
      failed++;
    }

    // Pacing delay between tests (skip after last test)
    if (i < uiTests.length - 1 && pacingDelay > 0) {
      await deps.delay(pacingDelay);
    }
  }

  // Close browser
  if (useRealBrowser) {
    try {
      if (page) await page.close().catch(() => {});
      if (context) await context.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
    } catch {}
  }

  log('[PIPELINE] Pipeline complete.');

  try {
    const reportPath = generateReport({ summary: { total: uiTests.length, passed, failed, skipped }, results, runId, config });
    if (reportPath) reportPaths.push(reportPath);
    log(`[PIPELINE] Report generated: ${reportPath}`);
  } catch (err) {
    log(`[PIPELINE] Report generation failed: ${err.message}`);
  }

  return {
    summary: {
      total: uiTests.length,
      passed,
      failed,
      skipped
    },
    results,
    reportPaths
  };
}

module.exports = { runCrawlMapExecute };
