const { getInteractionInventory } = require('./interactionInventory');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startsWithAny(path, prefixes = []) {
  return prefixes.some((p) => path.startsWith(p));
}

function getMenuTargets(config) {
  return config.discovery?.menuTargets || [
    'Pending Actions',
    'Refunds',
    'Bookings',
    'Invoices',
    'Vehicles',
    'Maintenance',
    'Hubs',
    'Administration',
    'Riders',
    'Notifications',
    'Legal & Policies',
    'Audit Log',
    'Reports',
    'Master Data',
    'Settings'
  ];
}

async function getViewSnapshot(page) {
  return await page.evaluate(() => {
    const headings = [...document.querySelectorAll('h1,h2,h3,[role="heading"]')]
      .map((el) => (el.innerText || '').trim())
      .filter(Boolean)
      .slice(0, 12);

    const tableHeaders = [...document.querySelectorAll('table th')]
      .map((el) => (el.innerText || '').trim())
      .filter(Boolean)
      .slice(0, 20);

    const bodyText = (document.body?.innerText || '').slice(0, 5000);

    return {
      title: document.title || '',
      headings,
      tableHeaders,
      bodyTextSample: bodyText.slice(0, 1200)
    };
  });
}

function viewChanged(before, after) {
  if (!before || !after) return false;
  if (before.title !== after.title) return true;
  if (JSON.stringify(before.headings) !== JSON.stringify(after.headings)) return true;
  if (JSON.stringify(before.tableHeaders) !== JSON.stringify(after.tableHeaders)) return true;
  return false;
}

function hasRateLimit(snapshot) {
  const text = `${snapshot?.title || ''}
${snapshot?.bodyTextSample || ''}`.toLowerCase();
  return /too many requests|rate limit|please try again later/.test(text);
}

function filterPrimaryRequests(events, config) {
  const families = config.discovery?.servicePrefixes || [];
  const allowed = new Set();
  const output = [];

  for (const e of events) {
    if (!e.normalizedPath) continue;
    if (families.length && !startsWithAny(e.normalizedPath, families)) continue;
    if (/\/kyc\/reviews\/.*\/document\/selfie|\/riders\/\/:uuid/.test(e.normalizedPath)) continue;
    const key = `${e.method} ${e.normalizedPath}`;
    if (allowed.has(key)) continue;
    allowed.add(key);
    output.push({
      method: e.method,
      url: e.url,
      normalizedPath: e.normalizedPath,
      status: e.status,
      ok: e.ok
    });
  }

  return output;
}

async function findMenuLocator(page, label) {
  const roleButton = page.getByRole('button', { name: label, exact: true }).first();
  if (await roleButton.isVisible().catch(() => false)) return roleButton;

  const roleLink = page.getByRole('link', { name: label, exact: true }).first();
  if (await roleLink.isVisible().catch(() => false)) return roleLink;

  const textExact = page.getByText(label, { exact: true }).first();
  if (await textExact.isVisible().catch(() => false)) return textExact;

  return null;
}

async function refreshDashboard(page, config) {
  const dashboardUrl = config.discovery?.startUrl || config.baseUrl;
  await page.goto(dashboardUrl, {
    waitUntil: 'domcontentloaded',
    timeout: config.execution?.timeoutMs || 30000
  }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
}

async function runMenuTraversal({ page, config, recorder }) {
  const menuTargets = getMenuTargets(config);
  const pages = [];
  const visitedRoutes = new Set();
  const branchCooldownMs = config.discovery?.branchCooldownMs || 2500;

  await refreshDashboard(page, config);

  const dashboardInventory = await getInteractionInventory(page);
  const dashboardLinks = [];

  for (const label of menuTargets) {
    const beforeUrl = page.url();
    const beforeView = await getViewSnapshot(page).catch(() => null);

    let interactionId = null;
    let clickInfo = {
      label,
      beforeUrl,
      afterUrl: beforeUrl,
      routeChanged: false,
      viewChanged: false,
      rateLimited: false,
      triggeredRequests: [],
      error: null
    };

    try {
      const locator = await findMenuLocator(page, label);
      if (!locator) {
        clickInfo.error = 'menu locator not found';
        pages.push({
          url: beforeUrl,
          title: beforeView?.title || '',
          interactions: dashboardInventory,
          clicked: [clickInfo],
          discoveredUrls: []
        });
        await refreshDashboard(page, config);
        continue;
      }

      page.__lastDiscoveryTrigger = label;
      interactionId = recorder.startInteraction({ trigger: label, pageUrl: beforeUrl });

      await locator.scrollIntoViewIfNeeded().catch(() => {});
      await locator.click({ timeout: 5000 });
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      await sleep(config.discovery?.waitAfterClickMs || 1600);

      const afterUrl = page.url();
      const afterView = await getViewSnapshot(page).catch(() => null);

      clickInfo.afterUrl = afterUrl;
      clickInfo.routeChanged = afterUrl !== beforeUrl;
      clickInfo.viewChanged = viewChanged(beforeView, afterView);
      clickInfo.rateLimited = hasRateLimit(afterView);
      clickInfo.triggeredRequests = filterPrimaryRequests(
        recorder.getEventsForInteraction(interactionId),
        config
      );

      if (clickInfo.routeChanged) visitedRoutes.add(afterUrl);

      const branchInventory = await getInteractionInventory(page).catch(() => []);
      pages.push({
        url: afterUrl,
        title: afterView?.title || '',
        interactions: branchInventory,
        clicked: [clickInfo],
        discoveredUrls: clickInfo.routeChanged ? [afterUrl] : []
      });

      if (clickInfo.rateLimited) {
        await sleep(branchCooldownMs);
      }
    } catch (err) {
      clickInfo.error = err.message;
      if (interactionId) {
        clickInfo.triggeredRequests = filterPrimaryRequests(
          recorder.getEventsForInteraction(interactionId),
          config
        );
      }
      pages.push({
        url: page.url(),
        title: await page.title().catch(() => ''),
        interactions: [],
        clicked: [clickInfo],
        discoveredUrls: []
      });
    } finally {
      recorder.stopInteraction();
      await refreshDashboard(page, config);
    }
  }

  return {
    pages,
    networkEvents: recorder.getEvents(),
    visitedRoutes: [...visitedRoutes],
    dashboardInventory,
    dashboardLinks
  };
}

module.exports = { runMenuTraversal };