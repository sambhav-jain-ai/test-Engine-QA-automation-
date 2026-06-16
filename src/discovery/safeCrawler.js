const {
  getInteractionInventory,
  isSafeInteraction
} = require("./interactionInventory");

function withinScope(urlText, config) {
  try {
    const url = new URL(urlText);
    const allowedDomains = config.allowedDomains || [];

    if (allowedDomains.length && !allowedDomains.includes(url.hostname)) {
      return false;
    }

    const includes = config.scope?.includePaths || [];
    const excludes = config.scope?.excludePaths || [];

    if (excludes.some((p) => url.pathname.startsWith(p))) return false;

    if (
      includes.length &&
      !includes.some((p) => url.pathname.startsWith(p) || url.pathname === p)
    ) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

async function collectLinks(page) {
  const links = await page.evaluate(() => {
    return [...document.querySelectorAll("a[href]")]
      .map((a) => a.href)
      .filter(Boolean);
  });

  return [...new Set(links)];
}

async function getViewSnapshot(page) {
  return await page.evaluate(() => {
    const headingSelectors = ["h1", "h2", "h3", "[role='heading']"];
    const headings = [...document.querySelectorAll(headingSelectors.join(","))]
      .map((el) => (el.innerText || "").trim())
      .filter(Boolean)
      .slice(0, 10);

    const tableHeaders = [...document.querySelectorAll("table th")]
      .map((el) => (el.innerText || "").trim())
      .filter(Boolean)
      .slice(0, 20);

    const breadcrumb = [...document.querySelectorAll("nav, [aria-label='breadcrumb']")]
      .map((el) => (el.innerText || "").trim())
      .filter(Boolean)
      .slice(0, 5);

    return {
      title: document.title || "",
      headings,
      tableHeaders,
      breadcrumb
    };
  });
}

function snapshotChanged(before, after) {
  if (!before || !after) return false;

  const beforeSig = JSON.stringify(before);
  const afterSig = JSON.stringify(after);

  return beforeSig !== afterSig;
}

async function resolveLocator(page, item) {
  // Prefer text-based targeting for repeated sidebar/menu buttons
  const text = (item.text || "").trim();

  if (text) {
    try {
      const buttonByRole = page.getByRole("button", { name: text, exact: true }).first();
      if (await buttonByRole.isVisible().catch(() => false)) return buttonByRole;
    } catch {}

    try {
      const linkByRole = page.getByRole("link", { name: text, exact: true }).first();
      if (await linkByRole.isVisible().catch(() => false)) return linkByRole;
    } catch {}

    try {
      const textLocator = page.getByText(text, { exact: true }).first();
      if (await textLocator.isVisible().catch(() => false)) return textLocator;
    } catch {}
  }

  // Fallback to selector
  return page.locator(item.selector).first();
}

async function clickSafeInteractions(page, interactions, config, recorder) {
  const clicked = [];
  const discoveredUrls = new Set();
  const limit = config.discovery?.maxInteractionsPerPage || 6;
  const waitAfterClickMs = config.discovery?.waitAfterClickMs || 2000;

  for (const item of interactions.filter(isSafeInteraction).slice(0, limit)) {
    const beforeUrl = page.url();
    const beforeView = await getViewSnapshot(page).catch(() => null);

    let interactionId = null;

    try {
      const locator = await resolveLocator(page, item);
      await locator.scrollIntoViewIfNeeded().catch(() => {});
      page.__lastDiscoveryTrigger = item.text || item.selector;

      interactionId = recorder.startInteraction({
        trigger: item.text || item.selector,
        pageUrl: beforeUrl
      });

      await locator.click({ timeout: 4000 });
      await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(waitAfterClickMs).catch(() => {});

      const afterUrl = page.url();
      const afterView = await getViewSnapshot(page).catch(() => null);
      const routeChanged = afterUrl && afterUrl !== beforeUrl;
      const viewChanged = snapshotChanged(beforeView, afterView);

      if (routeChanged) {
        discoveredUrls.add(afterUrl);
      }

      const postLinks = await collectLinks(page).catch(() => []);
      postLinks.forEach((u) => discoveredUrls.add(u));

      const interactionRequests = recorder.getEventsForInteraction(interactionId);

      clicked.push({
        ok: true,
        item,
        beforeUrl,
        afterUrl,
        routeChanged,
        viewChanged,
        beforeView,
        afterView,
        discoveredUrls: postLinks.slice(0, 20),
        triggeredRequests: interactionRequests.map((r) => ({
          method: r.method,
          url: r.url,
          normalizedPath: r.normalizedPath,
          status: r.status,
          ok: r.ok
        }))
      });
    } catch (err) {
      const interactionRequests = interactionId
        ? recorder.getEventsForInteraction(interactionId)
        : [];

      clicked.push({
        ok: false,
        item,
        beforeUrl,
        afterUrl: page.url(),
        routeChanged: page.url() !== beforeUrl,
        beforeView,
        afterView: await getViewSnapshot(page).catch(() => null),
        error: err.message,
        triggeredRequests: interactionRequests.map((r) => ({
          method: r.method,
          url: r.url,
          normalizedPath: r.normalizedPath,
          status: r.status,
          ok: r.ok
        }))
      });
    } finally {
      recorder.stopInteraction();

      // If the click navigated away, come back so we can continue scanning the menu
      try {
        if (page.url() !== beforeUrl) {
          await page
            .goBack({ waitUntil: "domcontentloaded", timeout: 5000 })
            .catch(() => {});
          await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
        }
      } catch {}
    }
  }

  return { clicked, discoveredUrls: [...discoveredUrls] };
}

async function runDiscoveryCrawl({ page, config, recorder }) {
  const queue = [config.discovery?.startUrl || config.auth?.loginUrl || config.baseUrl];
  const visited = new Set();
  const pages = [];
  const maxPages = config.scope?.maxPagesToExplore || 20;

  while (queue.length && visited.size < maxPages) {
    const target = queue.shift();
    if (!target || visited.has(target) || !withinScope(target, config)) continue;

    visited.add(target);

    await page
      .goto(target, {
        waitUntil: "domcontentloaded",
        timeout: config.execution?.timeoutMs || 30000
      })
      .catch(() => {});

    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});

    const inventory = await getInteractionInventory(page);
    const clickResult = await clickSafeInteractions(page, inventory, config, recorder);
    const seedLinks = await collectLinks(page);

    const allDiscovered = [...new Set([...seedLinks, ...clickResult.discoveredUrls])];

    for (const link of allDiscovered) {
      if (!visited.has(link) && withinScope(link, config)) {
        queue.push(link);
      }
    }

    pages.push({
      url: page.url(),
      title: await page.title().catch(() => ""),
      interactions: inventory,
      clicked: clickResult.clicked,
      discoveredUrls: allDiscovered
    });
  }

  return { pages, networkEvents: recorder.getEvents() };
}

module.exports = { runDiscoveryCrawl };