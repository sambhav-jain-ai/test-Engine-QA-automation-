const fs = require('fs');
const path = require('path');

function esc(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function writeDiscoveryArtifacts({ runId, summary, pages, serviceCatalog, networkEvents = [] }) {
  const reportsDir = path.resolve(process.cwd(), 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const jsonPath = path.join(reportsDir, `discovery-catalog-${runId}.json`);
  const htmlPath = path.join(reportsDir, `discovery-report-${runId}.html`);

  const catalogPayload = {
    runId,
    summary,
    pages,
    serviceCatalog,
    networkEvents: (networkEvents || []).slice(0, 500)
  };
  fs.writeFileSync(jsonPath, JSON.stringify(catalogPayload, null, 2), 'utf8');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Discovery Report ${runId}</title>
<style>
body{font-family:Arial,sans-serif;background:#f7f8fa;color:#111827;margin:0;padding:24px}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:16px;margin-bottom:16px}
pre{background:#0f172a;color:#e5e7eb;padding:12px;border-radius:8px;overflow:auto;white-space:pre-wrap}
table{width:100%;border-collapse:collapse}th,td{border-bottom:1px solid #e5e7eb;padding:8px;text-align:left;vertical-align:top}
.small{font-size:12px;color:#6b7280}
</style>
</head>
<body>
<div class="card">
  <h1>Discovery Report</h1>
  <p><strong>Run ID:</strong> ${esc(runId)}</p>
  <p><strong>Pages Crawled:</strong> ${summary.pageCount}</p>
  <p><strong>Discovered Services:</strong> ${summary.serviceCount}</p>
  <p><strong>Captured Requests:</strong> ${summary.requestCount}</p>
  <p><strong>Discovery Engine:</strong> ${esc(summary.engine || 'playwright')}</p>
  ${summary.crawl4ai?.enabled ? `<p><strong>Crawl4AI:</strong> ${esc(summary.crawl4ai.source)} — ${summary.crawl4ai.urls?.length || 0} URLs, ${summary.crawl4ai.visited?.length || 0} visited</p>` : ''}
  <p class="small">Upgrade path: Playwright + Crawl4AI + OpenAPI + Bruno + Schemathesis. Network events are stored in the JSON catalog for spec synthesis.</p>
</div>

<div class="card">
  <h2>Discovered Services</h2>
  <table>
    <thead>
      <tr>
        <th>Method</th>
        <th>Normalized Path</th>
        <th>Sample Full URLs</th>
        <th>Statuses</th>
        <th>Pages</th>
        <th>Triggers</th>
      </tr>
    </thead>
    <tbody>
      ${serviceCatalog.map((s) => `
        <tr>
          <td>${esc(s.method)}</td>
          <td>${esc(s.normalizedPath)}</td>
          <td><pre>${esc(JSON.stringify((s.samples || []).map((x) => x.url), null, 2))}</pre></td>
          <td><pre>${esc(JSON.stringify(s.statuses, null, 2))}</pre></td>
          <td><pre>${esc(JSON.stringify(s.pages, null, 2))}</pre></td>
          <td><pre>${esc(JSON.stringify(s.triggers, null, 2))}</pre></td>
        </tr>
      `).join('')}
    </tbody>
  </table>
</div>

${pages.map((p) => `
  <div class="card">
    <h2>${esc(p.title || p.url)}</h2>
    <p><strong>URL:</strong> ${esc(p.url)}</p>
    <p><strong>New URLs discovered from clicks:</strong></p>
    <pre>${esc(JSON.stringify(p.discoveredUrls || [], null, 2))}</pre>
    <h3>Interactions</h3>
    <pre>${esc(JSON.stringify((p.interactions || []).slice(0, 20), null, 2))}</pre>
    <h3>Clicked</h3>
    <pre>${esc(JSON.stringify(p.clicked || [], null, 2))}</pre>
  </div>
`).join('')}
</body>
</html>`;

  fs.writeFileSync(htmlPath, html, 'utf8');
  return { json: jsonPath, html: htmlPath };
}

module.exports = { writeDiscoveryArtifacts };