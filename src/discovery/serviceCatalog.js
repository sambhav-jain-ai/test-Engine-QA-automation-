const { normalizePath } = require('./networkRecorder');

function buildServiceCatalog(events, apiBaseUrl) {
  const apiBase = apiBaseUrl ? new URL(apiBaseUrl) : null;
  const apiBasePath = apiBase ? apiBase.pathname.replace(/\/$/, '') : '';
  const map = new Map();

  for (const event of events) {
    const normalizedPath = event.normalizedPath || normalizePath(event.path || '', apiBasePath);
    const key = `${event.method} ${normalizedPath}`;
    if (!map.has(key)) {
      map.set(key, {
        method: event.method,
        normalizedPath,
        samples: [],
        statuses: {},
        pages: new Set(),
        triggers: new Set()
      });
    }
    const row = map.get(key);
    row.samples.push({
      url: event.url,
      path: event.path,
      query: event.query,
      status: event.status,
      ok: event.ok,
      trigger: event.trigger,
      pageUrl: event.pageUrl,
      postData: event.postData || null,
      headers: event.headers || null,
      responseBody: event.responseBody || null
    });
    const statusKey = String(event.status || 'unknown');
    row.statuses[statusKey] = (row.statuses[statusKey] || 0) + 1;
    if (event.pageUrl) row.pages.add(event.pageUrl);
    if (event.trigger) row.triggers.add(event.trigger);
  }

  return [...map.values()].map((item) => {
    const bestSample = item.samples.find((s) => s.postData || s.responseBody) || item.samples[0] || null;
    return {
      method: item.method,
      normalizedPath: item.normalizedPath,
      statuses: item.statuses,
      pages: [...item.pages],
      triggers: [...item.triggers],
      sampleCount: item.samples.length,
      samples: item.samples.slice(0, 5),
      requestBody: bestSample?.postData || null,
      responseSample: bestSample?.responseBody || null
    };
  });
}

module.exports = { buildServiceCatalog };