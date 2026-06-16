/**
 * agent-codegen-suite-v2.js
 * ──────────────────────────
 * Production pipeline with 4 phases:
 *
 *   Phase 1: AUTH + DEEP CRAWL
 *   Phase 2: FIRST TEST RUN (from XLSX)
 *   Phase 3: AI ANALYSIS OF FAILURES (using crawl knowledge)
 *   Phase 4: RETRY FAILED TESTS with corrected data → FINAL REPORT
 *
 * Usage:
 *   node src/agent-codegen-suite-v2.js --config ./configs/tmp/config-xxx.json --suite-dir ./test_suites/admin --run-id xxx
 */

require('dotenv').config();

const path = require('path');
const { loadConfig, validateConfig } = require('./utils/configLoader');
const { setLogLevel, info, error } = require('./utils/logger');
const { chromium, firefox, webkit } = require('playwright');
const { authenticateViaUi } = require('./suite/uiAuth');
const { bootstrapApiAuth } = require('./codegen/apiBootstrapAuth');
const { runCodegenSuite } = require('./codegen/codegenSuiteRunner');
const { deepCrawl } = require('./codegen/deepCrawler');
const { analyzeFailures } = require('./codegen/failureAnalyzer');
const { generateScript } = require('./codegen/scriptGenerator');
const { runScript } = require('./codegen/scriptRunner');
const { parseEndpoints } = require('./codegen/endpointParser');
const { writeCodegenReport } = require('./codegen/codegenReporter');
const { createAiLayer } = require('./ai/aiLayer');
const fs = require('fs');

function parseArgs() {
  const args = process.argv.slice(2);
  const get = (flag) => {
    const idx = args.indexOf(flag);
    return idx !== -1 ? args[idx + 1] : null;
  };
  return {
    configPath: get('--config') || './configs/suite-config.json',
    suiteDir: get('--suite-dir') || './test_suites/admin',
    runId: get('--run-id') || null
  };
}

function getBrowserLauncher(name) {
  if (name === 'firefox') return firefox;
  if (name === 'webkit') return webkit;
  return chromium;
}

async function main() {
  const { configPath, suiteDir, runId: passedRunId } = parseArgs();
  const config = loadConfig(configPath);
  validateConfig(config);
  setLogLevel(config.execution?.logLevel || 'info');

  const runId = passedRunId || Date.now().toString();
  const log = (line) => { info(line); process.stdout.write(`${line}\n`); };

  log(`[ENGINE] ╔══════════════════════════════════════════════╗`);
  log(`[ENGINE] ║  TestEngine v2 — 4-Phase Pipeline            ║`);
  log(`[ENGINE] ╚══════════════════════════════════════════════╝`);
  log(`[ENGINE] Run ID : ${runId}`);
  log(`[ENGINE] Config : ${configPath}`);
  log(`[ENGINE] Suite  : ${suiteDir}`);

  let runtime = null;
  let browser = null;
  let crawlPage = null;

  // ══════════════════════════════════════════════════════════════════════════
  // PHASE 1: AUTHENTICATION + DEEP CRAWL
  // ══════════════════════════════════════════════════════════════════════════
  log(`\n[ENGINE] ── PHASE 1: AUTH + DEEP CRAWL ──────────────────`);

  const needsAuth = config.auth?.enabled !== false;

  if (needsAuth) {
    // Try API bootstrap first
    log(`[ENGINE] Authenticating via API bootstrap...`);
    try {
      const bootstrapResult = await bootstrapApiAuth({ config, onLog: log });
      if (bootstrapResult.accessToken) {
        runtime = {
          bearerToken: bootstrapResult.accessToken,
          storageStatePath: '',
          refreshToken: bootstrapResult.refreshToken || '',
          tempToken: bootstrapResult.tempToken || ''
        };
        log(`[ENGINE] ✓ API bootstrap succeeded`);
      }
    } catch (err) {
      log(`[ENGINE] API bootstrap failed: ${err.message}`);
    }

    // Fallback to UI auth
    if (!runtime || !runtime.bearerToken) {
      const browserType = getBrowserLauncher(config.execution?.browser || 'chromium');
      browser = await browserType.launch({ headless: config.execution?.headless !== false });

      try {
        log(`[ENGINE] Authenticating via UI...`);
        const authSession = await authenticateViaUi({ browser, config, runId });
        runtime = {
          bearerToken: authSession.bearerToken || '',
          storageStatePath: authSession.storageStatePath || ''
        };
        crawlPage = authSession.page; // Reuse authenticated page for crawl
        log(`[ENGINE] ✓ UI auth succeeded`);
      } catch (err) {
        error(`[ENGINE] Authentication failed: ${err.message}`);
        if (browser) await browser.close().catch(() => {});
        process.exitCode = 1;
        return;
      }
    }
  } else {
    runtime = { bearerToken: '', storageStatePath: '' };
  }

  // Deep crawl (use existing page or create new one)
  let knowledge = null;
  try {
    if (!crawlPage && browser) {
      const ctx = await browser.newContext({
        ignoreHTTPSErrors: true,
        storageState: runtime.storageStatePath || undefined
      });
      crawlPage = await ctx.newPage();
    } else if (!crawlPage) {
      // Need to launch a browser just for crawling
      const browserType = getBrowserLauncher(config.execution?.browser || 'chromium');
      browser = await browserType.launch({ headless: config.execution?.headless !== false });
      const ctx = await browser.newContext({
        ignoreHTTPSErrors: true,
        storageState: runtime.storageStatePath || undefined
      });
      crawlPage = await ctx.newPage();
    }

    knowledge = await deepCrawl({ page: crawlPage, config, onLog: log });

    // Merge discovered fixtures into config
    if (knowledge.fixtures && Object.keys(knowledge.fixtures).length > 0) {
      if (!config.suites) config.suites = {};
      config.suites.fixtures = { ...(config.suites.fixtures || {}), ...knowledge.fixtures };
      log(`[ENGINE] ✓ Fixtures updated from crawl: ${Object.keys(knowledge.fixtures).length} entities`);
    }
  } catch (err) {
    log(`[ENGINE] ⚠ Deep crawl failed: ${err.message} — continuing without it`);
  }

  // Close crawl page (keep browser for screenshots)
  if (crawlPage) await crawlPage.close().catch(() => {});

  // ══════════════════════════════════════════════════════════════════════════
  // PHASE 2: FIRST TEST RUN
  // ══════════════════════════════════════════════════════════════════════════
  log(`\n[ENGINE] ── PHASE 2: FIRST TEST RUN ─────────────────────`);

  let firstRunResults;
  try {
    firstRunResults = await runCodegenSuite({ suiteDir, config, runId, runtime, onLog: log });
    log(`[ENGINE] First run: ${firstRunResults.summary.passed}/${firstRunResults.summary.total} passed (${firstRunResults.summary.passRate}%)`);
  } catch (err) {
    error(`[ENGINE] First run failed: ${err.message}`);
    if (browser) await browser.close().catch(() => {});
    process.exitCode = 1;
    return;
  }

  // If all passed, we're done
  if (firstRunResults.summary.failed === 0) {
    log(`[ENGINE] ✅ All tests passed! No retry needed.`);
    if (browser) await browser.close().catch(() => {});
    process.exitCode = 0;
    return;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PHASE 3: AI ANALYSIS OF FAILURES
  // ══════════════════════════════════════════════════════════════════════════
  log(`\n[ENGINE] ── PHASE 3: ANALYZE FAILURES ───────────────────`);

  const failedResults = firstRunResults.results.filter(r => !r.passed && !r.inconclusive && !r.skipped);
  log(`[ENGINE] ${failedResults.length} tests failed — analyzing with crawl data...`);

  const aiLayer = createAiLayer(config);
  let corrections = [];

  try {
    corrections = await analyzeFailures({
      failedResults,
      knowledge: knowledge || { entities: {}, fixtures: {}, apiEndpoints: {}, rawResponses: [] },
      config,
      aiLayer: aiLayer.enabled ? aiLayer : null,
      onLog: log
    });
  } catch (err) {
    log(`[ENGINE] ⚠ Analysis failed: ${err.message}`);
  }

  if (corrections.length === 0) {
    log(`[ENGINE] No corrections generated — final report uses first run results`);
    if (browser) await browser.close().catch(() => {});
    process.exitCode = firstRunResults.summary.failed > 0 ? 1 : 0;
    return;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PHASE 4: RETRY FAILED TESTS WITH CORRECTIONS
  // ══════════════════════════════════════════════════════════════════════════
  log(`\n[ENGINE] ── PHASE 4: RETRY WITH CORRECTIONS ─────────────`);
  log(`[ENGINE] Retrying ${corrections.length} tests with corrected data...`);

  const RESULTS_TMP_DIR = path.resolve(process.cwd(), 'configs', 'tmp', 'results');
  fs.mkdirSync(RESULTS_TMP_DIR, { recursive: true });

  let retriesPassed = 0;
  const responseChain = {
    accessToken: runtime?.bearerToken || '',
    tempToken: runtime?.tempToken || '',
    refreshToken: runtime?.refreshToken || ''
  };

  for (const correction of corrections) {
    const originalResult = firstRunResults.results.find(r => r.id === correction.caseId);
    if (!originalResult) continue;

    const testCase = originalResult.testCase;

    // Apply fixture corrections to config
    if (correction.fixtures) {
      Object.assign(config.suites.fixtures, correction.fixtures);
    }

    // Re-parse endpoints with corrected fixtures
    const endpoints = parseEndpoints(testCase, config);
    if (endpoints.length === 0) continue;

    log(`[ENGINE]   Retry: ${correction.caseId} — ${correction.reason}`);

    let allPassed = true;
    for (const endpoint of endpoints) {
      const resultPath = path.join(RESULTS_TMP_DIR, `result-${correction.caseId}-retry-${Date.now()}.json`);

      const scriptSource = generateScript({
        testCase,
        endpoint,
        config,
        resultPath,
        runtime,
        responseChain,
        aiBody: correction.body || null,
        aiAssertions: null
      });

      const { result, exitCode, killed } = await runScript({
        scriptSource,
        caseId: `${correction.caseId}-retry`,
        resultPath,
        timeoutMs: config.execution?.timeoutMs || 30000,
        onLog: log
      });

      try { fs.unlinkSync(resultPath); } catch {}

      const passed = result.passed === true && exitCode === 0 && !killed;
      if (!passed) {
        allPassed = false;
        log(`[ENGINE]     ✗ ${endpoint.method} ${endpoint.rawPath}: HTTP ${result.status || 0}`);
      } else {
        log(`[ENGINE]     ✓ ${endpoint.method} ${endpoint.rawPath}: HTTP ${result.status}`);
      }

      // Update original result's subResults with retry data
      const subIdx = originalResult.subResults.findIndex(s => s.endpoint === endpoint.rawPath);
      if (subIdx >= 0 && passed) {
        originalResult.subResults[subIdx] = {
          ...originalResult.subResults[subIdx],
          status: result.status,
          body: result.body,
          passed: true,
          failures: [],
          healed: true,
          healReason: correction.reason
        };
      }

      await new Promise(r => setTimeout(r, 1000)); // Pacing
    }

    if (allPassed) {
      originalResult.passed = true;
      originalResult.failures = [];
      retriesPassed++;
      log(`[ENGINE]   → RETRY PASSED ✓`);
    } else {
      log(`[ENGINE]   → RETRY STILL FAILED`);
    }
  }

  // ── Recalculate summary ─────────────────────────────────────────────────
  const passCount = firstRunResults.results.filter(r => r.passed).length;
  const inconclusiveCount = firstRunResults.results.filter(r => r.inconclusive).length;
  const failCount = firstRunResults.results.length - passCount - inconclusiveCount - firstRunResults.results.filter(r => r.skipped).length;
  const effectiveTotal = firstRunResults.results.length - inconclusiveCount;

  const finalSummary = {
    total: firstRunResults.results.length,
    passed: passCount,
    failed: failCount,
    skipped: firstRunResults.summary.skipped || 0,
    inconclusive: inconclusiveCount,
    effectiveTotal,
    passRate: effectiveTotal > 0 ? ((passCount / effectiveTotal) * 100).toFixed(2) : '0.00',
    retriesPassed,
    phasesCompleted: 4
  };

  // ── Generate final report ───────────────────────────────────────────────
  const reportPaths = writeCodegenReport({
    runId,
    config,
    summary: finalSummary,
    results: firstRunResults.results
  });

  log(`\n[ENGINE] ╔══════════════════════════════════════════════╗`);
  log(`[ENGINE] ║  FINAL RESULTS                                ║`);
  log(`[ENGINE] ╠══════════════════════════════════════════════╣`);
  log(`[ENGINE] ║  Total        : ${finalSummary.total}`);
  log(`[ENGINE] ║  Passed       : ${finalSummary.passed}`);
  log(`[ENGINE] ║  Failed       : ${finalSummary.failed}`);
  log(`[ENGINE] ║  Inconclusive : ${finalSummary.inconclusive}`);
  log(`[ENGINE] ║  Retries Fixed: ${retriesPassed}`);
  log(`[ENGINE] ║  Pass Rate    : ${finalSummary.passRate}% (of ${effectiveTotal} testable)`);
  log(`[ENGINE] ╠══════════════════════════════════════════════╣`);
  log(`[ENGINE] ║  📄 Report: ${reportPaths.html}`);
  log(`[ENGINE] ╚══════════════════════════════════════════════╝`);

  if (browser) await browser.close().catch(() => {});
  process.exitCode = finalSummary.failed > 0 ? 1 : 0;
}

if (require.main === module) {
  main();
}
