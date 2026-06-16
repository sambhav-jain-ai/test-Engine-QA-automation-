const { createNetworkRecorder } = require('./networkRecorder');
const { runMenuTraversal } = require('./menuCrawler');
const { buildServiceCatalog } = require('./serviceCatalog');
const { writeDiscoveryArtifacts } = require('./discoveryReporter');
const { isEnabled: crawl4aiEnabled, discoverUrls, visitDiscoveredUrls } = require('./crawl4aiAdapter');
const { info } = require('../utils/logger');

async function runDiscovery({ config, runId, runtime }) {
  const apiBase = config.suites?.api?.baseUrl || config.api?.baseUrl || config.discovery?.apiBaseUrl;
  const recorder = createNetworkRecorder({ apiBaseUrl: apiBase, includeNonApi: false });
  recorder.attachToPage(runtime.page);

  const engine = config.discovery?.engine || 'hybrid';
  const discovered = await runMenuTraversal({
    page: runtime.page,
    config,
    recorder
  });

  let crawl4aiMeta = { enabled: false, urls: [], visited: [] };
  if (engine !== 'playwright' && crawl4aiEnabled(config)) {
    const startUrl = config.discovery?.startUrl || config.baseUrl;
    const crawlResult = await discoverUrls(startUrl, config);
    crawl4aiMeta = {
      enabled: true,
      source: crawlResult.source,
      error: crawlResult.error,
      urls: crawlResult.urls
    };

    if (crawlResult.urls.length) {
      info(`Crawl4AI: visiting ${crawlResult.urls.length} discovered URLs with Playwright`);
      crawl4aiMeta.visited = await visitDiscoveredUrls({
        page: runtime.page,
        urls: crawlResult.urls,
        config,
        recorder
      });
      discovered.pages.push(...crawl4aiMeta.visited);
    }
  }

  const networkEvents = recorder.getEvents();
  const serviceCatalog = buildServiceCatalog(networkEvents, apiBase);

  const summary = {
    pageCount: discovered.pages.length,
    serviceCount: serviceCatalog.length,
    requestCount: networkEvents.length,
    visitedRoutes: discovered.visitedRoutes || [],
    engine,
    crawl4ai: crawl4aiMeta
  };

  const reportPaths = writeDiscoveryArtifacts({
    runId,
    summary,
    pages: discovered.pages,
    serviceCatalog,
    networkEvents
  });

  return {
    summary,
    pages: discovered.pages,
    serviceCatalog,
    networkEvents,
    reportPaths
  };
}

module.exports = { runDiscovery };