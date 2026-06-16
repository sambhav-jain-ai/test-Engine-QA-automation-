/**
 * Crawl4AI REST API adapter.
 * Connects to a self-hosted Crawl4AI instance (default http://127.0.0.1:11235)
 * or Crawl4AI Cloud (https://api.crawl4ai.com) when apiKey is set.
 */

const { info, warn } = require('../utils/logger');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseUrl(url) {
  return String(url || '').replace(/\/+$/, '');
}

function extractLinksFromResult(result) {
  const links = new Set();

  const push = (value) => {
    if (!value || typeof value !== 'string') return;
    if (/^https?:\/\//i.test(value)) links.add(value);
  };

  const crawlResult = result?.results?.[0] || result?.result || result;
  const linkItems = crawlResult?.links?.internal || crawlResult?.links || [];

  if (Array.isArray(linkItems)) {
    for (const item of linkItems) {
      if (typeof item === 'string') push(item);
      else if (item?.href) push(item.href);
      else if (item?.url) push(item.url);
    }
  } else if (linkItems && typeof linkItems === 'object') {
    for (const value of Object.values(linkItems)) {
      if (typeof value === 'string') push(value);
      else if (value?.href) push(value.href);
    }
  }

  const markdown = crawlResult?.markdown?.raw_markdown
    || crawlResult?.markdown?.rawMarkdown
    || crawlResult?.markdown
    || '';
  if (typeof markdown === 'string') {
    const mdLinks = markdown.match(/https?:\/\/[^\s)>\]"']+/gi) || [];
    mdLinks.forEach(push);
  }

  return [...links];
}

async function postJson(url, body, headers = {}, timeoutMs = 120000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }

    if (!res.ok) {
      const message = data?.error || data?.detail || data?.message || text.slice(0, 300);
      throw new Error(`HTTP ${res.status}: ${message}`);
    }

    return data;
  } finally {
    clearTimeout(timer);
  }
}

function isEnabled(config) {
  const c4 = config.discovery?.crawl4ai || config.upgrade?.crawl4ai || {};
  return c4.enabled === true;
}

function getSettings(config) {
  const c4 = config.discovery?.crawl4ai || config.upgrade?.crawl4ai || {};
  const apiKey = c4.apiKey || process.env.CRAWL4AI_API_KEY || '';
  const isCloud = Boolean(apiKey);

  return {
    enabled: c4.enabled === true,
    baseUrl: normalizeBaseUrl(
      c4.baseUrl || (isCloud ? 'https://api.crawl4ai.com' : 'http://127.0.0.1:11235')
    ),
    apiKey,
    isCloud,
    maxUrls: Number(c4.maxUrls) > 0 ? Number(c4.maxUrls) : 25,
    timeoutMs: Number(c4.timeoutMs) > 0 ? Number(c4.timeoutMs) : 120000,
    mode: c4.mode || 'map'
  };
}

async function healthCheck(settings) {
  try {
    const url = settings.isCloud
      ? `${settings.baseUrl}/v1/health`
      : `${settings.baseUrl}/health`;
    const headers = settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {};
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function discoverUrls(startUrl, config) {
  const settings = getSettings(config);
  if (!settings.enabled) {
    return { urls: [], source: 'disabled', error: null };
  }

  const healthy = await healthCheck(settings);
  if (!healthy) {
    warn(`Crawl4AI unavailable at ${settings.baseUrl} — continuing with Playwright-only discovery`);
    return { urls: [], source: 'unavailable', error: 'health_check_failed' };
  }

  info(`Crawl4AI: discovering URLs from ${startUrl} (${settings.mode})`);

  try {
    const headers = settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {};
    let urls = [];

    if (settings.isCloud && settings.mode === 'map') {
      const data = await postJson(
        `${settings.baseUrl}/v1/map`,
        { url: startUrl, sources: 'primary' },
        headers,
        settings.timeoutMs
      );
      urls = (data?.urls || data?.links || []).slice(0, settings.maxUrls);
    } else if (settings.isCloud && settings.mode === 'scan') {
      const data = await postJson(
        `${settings.baseUrl}/v1/scan`,
        { url: startUrl, sources: 'primary' },
        headers,
        settings.timeoutMs
      );
      urls = (data?.urls || data?.links || []).slice(0, settings.maxUrls);
    } else {
      const data = await postJson(
        `${settings.baseUrl}/crawl`,
        {
          urls: [startUrl],
          browser_config: { headless: true },
          crawler_config: {
            cache_mode: 'bypass',
            word_count_threshold: 5,
            scan_full_page: true
          }
        },
        headers,
        settings.timeoutMs
      );
      urls = extractLinksFromResult(data).slice(0, settings.maxUrls);
    }

    urls = [...new Set(urls.filter((u) => /^https?:\/\//i.test(u)))];
    info(`Crawl4AI: discovered ${urls.length} URLs`);
    return { urls, source: settings.isCloud ? 'cloud' : 'self-hosted', error: null };
  } catch (err) {
    warn(`Crawl4AI discovery failed: ${err.message}`);
    return { urls: [], source: 'error', error: err.message };
  }
}

async function visitDiscoveredUrls({ page, urls, config, recorder }) {
  const settings = getSettings(config);
  const allowedDomains = config.allowedDomains || [];
  const excludes = config.scope?.excludePaths || [];
  const maxVisits = Math.min(urls.length, settings.maxUrls);
  const visited = [];

  for (let i = 0; i < maxVisits; i++) {
    const target = urls[i];
    try {
      const parsed = new URL(target);
      if (allowedDomains.length && !allowedDomains.includes(parsed.hostname)) continue;
      if (excludes.some((p) => parsed.pathname.startsWith(p))) continue;

      const interactionId = recorder.startInteraction({
        trigger: `crawl4ai:${parsed.pathname}`,
        pageUrl: target
      });

      await page.goto(target, { waitUntil: 'domcontentloaded', timeout: config.execution?.timeoutMs || 30000 });
      await sleep(1500);
      recorder.stopInteraction();

      visited.push({
        url: target,
        title: await page.title().catch(() => ''),
        source: 'crawl4ai',
        interactionId,
        requestCount: recorder.getEventsForInteraction(interactionId).length
      });
    } catch (err) {
      warn(`Crawl4AI visit failed for ${target}: ${err.message}`);
    }
  }

  return visited;
}

module.exports = {
  isEnabled,
  getSettings,
  discoverUrls,
  visitDiscoveredUrls,
  healthCheck
};
