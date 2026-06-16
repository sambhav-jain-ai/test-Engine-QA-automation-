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
 * We DON'T hardcode any route mapping — the screenshot browser simply stays on
 * the current page. The user's frontend base URL is the only truth.
 * Returns '/' always — the browser navigates to baseUrl once at start and stays there.
 */
function guessUiRoute(endpointPath, caseModule) {
  return '/';
}

/**
 * Wait for page to be fully loaded — network idle + no visible spinners.
 */
async function waitForPageReady(page, timeout = 8000) {
  try {
    // Wait for network to settle
    await page.waitForLoadState('networkidle', { timeout }).catch(() => {});

    // Wait for common loading indicators to disappear
    const spinnerSelectors = [
      '.spinner', '.loading', '[class*="spinner"]', '[class*="loading"]',
      '[class*="skeleton"]', '.MuiCircularProgress-root', '.ant-spin',
      '[role="progressbar"]', '.loader'
    ];

    for (const sel of spinnerSelectors) {
      try {
        const spinner = page.locator(sel).first();
        if (await spinner.isVisible({ timeout: 500 }).catch(() => false)) {
          await spinner.waitFor({ state: 'hidden', timeout: timeout - 1000 }).catch(() => {});
        }
      } catch {}
    }

    // Extra buffer for SPA rendering
    await page.waitForTimeout(1500);
  } catch {
    // Timeout is OK — proceed with whatever state we have
    await page.waitForTimeout(1000);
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
        if (runtime?.storageStatePath && fs.existsSync(runtime.storageStatePath)) {
          contextOptions.storageState = runtime.storageStatePath;
        }

        const context = await browser.newContext(contextOptions);
        page = await context.newPage();
        page.setDefaultTimeout(15000);

        // Navigate to target and wait for full load
        if (baseUrl) {
          try {
            await page.goto(baseUrl, { waitUntil: 'networkidle', timeout: 20000 });
            await waitForPageReady(page, 10000);
            lastNavigatedRoute = '/';
            log(`[SCREENSHOT] Navigated to ${baseUrl} — page ready`);
          } catch (navErr) {
            log(`[SCREENSHOT] ⚠ Initial navigation: ${navErr.message}`);
            // Try with domcontentloaded as fallback
            try {
              await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
              await page.waitForTimeout(3000);
            } catch {}
          }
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
            // networkidle timeout — try domcontentloaded
            await page.goto(fullUrl, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
          }
          await waitForPageReady(page, 8000);
          lastNavigatedRoute = targetRoute;
        } else {
          // Same page or no meaningful route — just wait briefly
          await page.waitForTimeout(500);
        }

        await page.screenshot({ path: filePath, fullPage: true });
        log(`[SCREENSHOT]   📸 Before: ${caseId} (${targetRoute})`);
        return filePath;
      } catch (err) {
        log(`[SCREENSHOT]   ⚠ Before capture failed for ${caseId}: ${err.message}`);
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

module.exports = { createScreenshotCapturer };
