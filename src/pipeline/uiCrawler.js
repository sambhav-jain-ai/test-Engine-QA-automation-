/**
 * uiCrawler.js
 * ─────────────
 * Phase 1 crawler: After login, clicks every interactive element on the page,
 * documents all frontend URLs discovered, and produces UI test results.
 *
 * The crawler is completely generic — no hardcoded routes or element names.
 * It discovers what's clickable by inspecting the DOM.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { info } = require('../utils/logger');

const EVIDENCE_DIR = path.resolve(process.cwd(), 'evidence');

/**
 * Crawl the UI after authentication.
 *
 * @param {object} opts
 * @param {object} opts.browser - Playwright browser instance
 * @param {object} opts.config - Full config
 * @param {object} opts.runtime - { bearerToken, storageStatePath }
 * @param {string} opts.runId - Run ID
 * @param {function} [opts.onLog] - Log callback
 * @returns {Promise<{routes: Array, interactions: Array, errors: Array, screenshots: Array}>}
 */
async function crawlUi({ browser, config, runtime, runId, onLog }) {
  const log = (line) => { info(line); onLog?.(line); };
  const baseUrl = (config?.suites?.ui?.baseUrl || config?.baseUrl || '').replace(/\/$/, '');

  const screenshotDir = path.join(EVIDENCE_DIR, 'ui-crawl', runId);
  fs.mkdirSync(screenshotDir, { recursive: true });

  const routes = [];
  const interactions = [];
  const errors = [];
  const screenshots = [];
  const visitedUrls = new Set();

  // Create authenticated browser context
  const contextOptions = { ignoreHTTPSErrors: true };
  if (runtime?.storageStatePath && fs.existsSync(runtime.storageStatePath)) {
    contextOptions.storageState = runtime.storageStatePath;
  }

  const context = await browser.newContext(contextOptions);

  // Inject Authorization header into API requests so the SPA authenticates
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

  const page = await context.newPage();
  page.setDefaultTimeout(15000);

  try {
    // Navigate to the base URL (should land on dashboard after auth)
    log('[UI-CRAWL] Navigating to target application...');
    await page.goto(baseUrl, { waitUntil: 'networkidle', timeout: 20000 }).catch(() =>
      page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 15000 })
    );

    // Wait 5 seconds on dashboard before starting crawl
    log('[UI-CRAWL] Waiting 5 seconds on dashboard...');
    await page.waitForTimeout(5000);

    const startUrl = page.url();
    visitedUrls.add(startUrl);
    routes.push({ url: startUrl, title: await page.title().catch(() => ''), source: 'dashboard' });

    // Take initial screenshot
    const dashScreenshot = path.join(screenshotDir, 'dashboard.png');
    await page.screenshot({ path: dashScreenshot, fullPage: true }).catch(() => {});
    screenshots.push({ path: dashScreenshot, label: 'Dashboard (start)' });

    log('[UI-CRAWL] Starting element discovery...');

    // Phase 1A: Discover and click all navigation elements (sidebar, navbar, menu)
    const navLinks = await discoverNavigationLinks(page, baseUrl);
    log(`[UI-CRAWL] Found ${navLinks.length} navigation links`);

    for (const link of navLinks) {
      if (visitedUrls.has(link.href)) continue;

      try {
        log(`[UI-CRAWL]   → ${link.text || link.href}`);
        await page.goto(link.href, { waitUntil: 'networkidle', timeout: 12000 }).catch(() =>
          page.goto(link.href, { waitUntil: 'domcontentloaded', timeout: 10000 })
        );
        await page.waitForTimeout(2000);

        const currentUrl = page.url();
        if (!visitedUrls.has(currentUrl)) {
          visitedUrls.add(currentUrl);
          routes.push({
            url: currentUrl,
            title: await page.title().catch(() => ''),
            source: 'navigation'
          });
        }

        interactions.push({
          type: 'navigation',
          element: link.text || link.selector,
          url: currentUrl,
          success: true
        });

        // Discover buttons on this page
        const pageButtons = await discoverButtons(page);
        for (const btn of pageButtons.slice(0, 5)) { // Limit to 5 buttons per page
          try {
            await btn.locator.click({ timeout: 3000 });
            await page.waitForTimeout(1500);

            const afterUrl = page.url();
            if (!visitedUrls.has(afterUrl) && afterUrl !== currentUrl) {
              visitedUrls.add(afterUrl);
              routes.push({ url: afterUrl, title: await page.title().catch(() => ''), source: 'button-click' });
            }

            interactions.push({
              type: 'button',
              element: btn.text,
              url: afterUrl,
              success: true
            });

            // Go back to continue exploring
            if (afterUrl !== currentUrl) {
              await page.goBack({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() =>
                page.goto(currentUrl, { waitUntil: 'domcontentloaded', timeout: 8000 })
              );
              await page.waitForTimeout(1000);
            }
          } catch (btnErr) {
            interactions.push({
              type: 'button',
              element: btn.text,
              url: currentUrl,
              success: false,
              error: btnErr.message
            });
          }
        }
      } catch (navErr) {
        errors.push({ url: link.href, error: navErr.message });
        interactions.push({
          type: 'navigation',
          element: link.text || link.href,
          url: link.href,
          success: false,
          error: navErr.message
        });
      }
    }

    // Take final screenshot showing routes discovered
    const finalScreenshot = path.join(screenshotDir, 'crawl-complete.png');
    await page.screenshot({ path: finalScreenshot, fullPage: true }).catch(() => {});
    screenshots.push({ path: finalScreenshot, label: 'Crawl complete' });

    log(`[UI-CRAWL] ══════════════════════════════════════════════`);
    log(`[UI-CRAWL] Crawl complete:`);
    log(`[UI-CRAWL]   Routes discovered : ${routes.length}`);
    log(`[UI-CRAWL]   Interactions      : ${interactions.length}`);
    log(`[UI-CRAWL]   Errors            : ${errors.length}`);
    log(`[UI-CRAWL] ══════════════════════════════════════════════`);

  } catch (err) {
    log(`[UI-CRAWL] ⚠ Crawl error: ${err.message}`);
    errors.push({ url: baseUrl, error: err.message });
  } finally {
    // Save the authenticated storage state before closing — this lets the
    // screenshot capturer in Phase 2 reuse the authenticated browser session
    try {
      const reportsDir = path.resolve(process.cwd(), 'reports');
      const savedStatePath = path.join(reportsDir, `suite-storage-state-${runId}.json`);
      await context.storageState({ path: savedStatePath });
      if (runtime && !runtime.storageStatePath) {
        runtime.storageStatePath = savedStatePath;
        log(`[UI-CRAWL] Saved browser storage state for screenshot reuse`);
      }
    } catch {}

    await page.close().catch(() => {});
    await context.close().catch(() => {});
  }

  return { routes, interactions, errors, screenshots };
}

/**
 * Discover all navigation links (sidebar, navbar, menus) on the current page.
 * Completely generic — finds links by DOM structure, not hardcoded selectors.
 */
async function discoverNavigationLinks(page, baseUrl) {
  return await page.evaluate((base) => {
    const links = [];
    const seen = new Set();

    // Find all anchor elements in navigation-like containers
    const selectors = [
      'nav a', 'aside a', '[role="navigation"] a',
      '.sidebar a', '.nav a', '.menu a', '.drawer a',
      '[class*="nav"] a', '[class*="sidebar"] a', '[class*="menu"] a'
    ];

    for (const sel of selectors) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        const href = el.getAttribute('href') || '';
        if (!href || href === '#' || href.startsWith('javascript:')) continue;

        // Resolve the full URL
        let fullUrl = href;
        if (href.startsWith('/')) {
          try { fullUrl = new URL(href, base).href; } catch { continue; }
        } else if (!href.startsWith('http')) {
          continue;
        }

        // Only same-origin links
        try {
          const url = new URL(fullUrl);
          const baseUrl = new URL(base);
          if (url.origin !== baseUrl.origin) continue;
        } catch { continue; }

        if (seen.has(fullUrl)) continue;
        seen.add(fullUrl);

        links.push({
          href: fullUrl,
          text: (el.textContent || '').trim().slice(0, 50),
          selector: sel
        });
      }
    }

    return links;
  }, baseUrl);
}

/**
 * Discover clickable buttons on the current page.
 */
async function discoverButtons(page) {
  const buttons = [];

  try {
    const buttonLocators = page.locator('button:visible, [role="button"]:visible, input[type="submit"]:visible');
    const count = await buttonLocators.count();

    for (let i = 0; i < Math.min(count, 10); i++) {
      const btn = buttonLocators.nth(i);
      const text = await btn.textContent().catch(() => '');
      const isDisabled = await btn.isDisabled().catch(() => true);

      // Skip disabled, very small, or icon-only buttons
      if (isDisabled) continue;
      if (text && text.trim().length > 0 && text.trim().length < 50) {
        buttons.push({ locator: btn, text: text.trim() });
      }
    }
  } catch {}

  return buttons;
}

module.exports = { crawlUi };
