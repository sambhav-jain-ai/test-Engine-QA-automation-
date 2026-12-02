'use strict';

/**
 * crawlMapReporter.js — HTML Report Generator for Crawl-Map-Execute Pipeline
 * ───────────────────────────────────────────────────────────────────────────
 * Produces a self-contained HTML report with inline CSS.
 * No external dependencies — just Node.js fs/path.
 */

const fs = require('fs');
const path = require('path');

const REPORTS_DIR = path.resolve(__dirname, '..', '..', 'reports');

// ─── Helpers ─────────────────────────────────────────────────────────────────

function esc(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function statusColor(status) {
  switch ((status || '').toLowerCase()) {
    case 'passed': return '#22c55e';
    case 'failed': return '#ef4444';
    case 'skipped': return '#f59e0b';
    default: return '#6b7280';
  }
}

function statusBadge(status) {
  const color = statusColor(status);
  const label = (status || 'unknown').toUpperCase();
  return `<span class="badge" style="background:${color}">${label}</span>`;
}

function passRate(summary) {
  if (!summary || summary.total === 0) return '0';
  return ((summary.passed / summary.total) * 100).toFixed(1);
}

// ─── HTML Builder ────────────────────────────────────────────────────────────

function buildHtml({ summary, results, runId, config, suiteFileName }) {
  const projectName = config?.projectName || config?.base?.projectName || 'Crawl-Map-Execute Pipeline';
  const baseUrl = config?.baseUrl || config?.base?.baseUrl || '';
  const timestamp = new Date().toISOString();
  const rate = passRate(summary);

  let html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Test Report — ${esc(runId)}</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f3f4f6; color: #1f2937; line-height: 1.6; }
  .header { background: #1e293b; color: #fff; padding: 24px 32px; }
  .header h1 { font-size: 1.5rem; font-weight: 600; margin-bottom: 4px; }
  .header .meta { font-size: 0.85rem; color: #94a3b8; }
  .header .meta span { margin-right: 16px; }
  .container { max-width: 1200px; margin: 0 auto; padding: 24px 16px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 16px; margin-bottom: 24px; }
  .card { background: #fff; border-radius: 12px; padding: 20px; text-align: center; box-shadow: 0 1px 3px rgba(0,0,0,0.08); }
  .card .value { font-size: 2rem; font-weight: 700; }
  .card .label { font-size: 0.8rem; text-transform: uppercase; color: #6b7280; margin-top: 4px; }
  .card.passed .value { color: #22c55e; }
  .card.failed .value { color: #ef4444; }
  .card.skipped .value { color: #f59e0b; }
  .card.total .value { color: #3b82f6; }
  .card.rate .value { color: #8b5cf6; }
  .section { background: #fff; border-radius: 12px; padding: 24px; margin-bottom: 24px; box-shadow: 0 1px 3px rgba(0,0,0,0.08); }
  .section h2 { font-size: 1.1rem; font-weight: 600; margin-bottom: 16px; color: #374151; }
  table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
  th { text-align: left; padding: 10px 12px; background: #f9fafb; border-bottom: 2px solid #e5e7eb; font-weight: 600; color: #4b5563; }
  td { padding: 10px 12px; border-bottom: 1px solid #f3f4f6; vertical-align: top; }
  tr:hover td { background: #f9fafb; }
  .badge { display: inline-block; padding: 2px 10px; border-radius: 9999px; font-size: 0.7rem; font-weight: 700; color: #fff; text-transform: uppercase; letter-spacing: 0.05em; }
  .reason { font-size: 0.8rem; color: #6b7280; margin-top: 4px; }
  .error-block { background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 12px; margin-top: 8px; font-size: 0.8rem; color: #991b1b; white-space: pre-wrap; word-break: break-word; }
  .steps-block { background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 12px; margin-top: 8px; font-size: 0.8rem; }
  .steps-block .step { margin-bottom: 6px; }
  .steps-block .step.failed { color: #dc2626; }
  .steps-block .step.passed { color: #16a34a; }
  .network-block { background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 12px; margin-top: 8px; font-size: 0.8rem; color: #1e40af; }
  .screenshots { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 12px; }
  .screenshots img { max-width: 280px; border-radius: 8px; border: 1px solid #e5e7eb; }
  details { margin-top: 8px; }
  details summary { cursor: pointer; font-size: 0.8rem; color: #6b7280; }
  details summary:hover { color: #374151; }
  .footer { text-align: center; padding: 24px; font-size: 0.75rem; color: #9ca3af; }
</style>
</head>
<body>
<div class="header">
  <h1>${esc(projectName)} — Test Report</h1>
  <div class="meta">
    <span>Run ID: <strong>${esc(runId)}</strong></span>
    <span>Base URL: <strong>${esc(baseUrl)}</strong></span>
    <span>Generated: <strong>${timestamp}</strong></span>
  </div>${suiteFileName ? `
  <div style="margin-top:12px">
    <a href="/reports/${esc(suiteFileName)}" download style="display:inline-flex;align-items:center;gap:6px;padding:8px 16px;background:#3b82f6;color:#fff;border-radius:8px;text-decoration:none;font-size:0.85rem;font-weight:600">
      <svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>
      Download Original Test Cases (${esc(suiteFileName)})
    </a>
  </div>` : ''}
</div>
<div class="container">

<!-- Summary Cards -->
<div class="cards">
  <div class="card total"><div class="value">${summary.total}</div><div class="label">Total</div></div>
  <div class="card passed"><div class="value">${summary.passed}</div><div class="label">Passed</div></div>
  <div class="card failed"><div class="value">${summary.failed}</div><div class="label">Failed</div></div>
  <div class="card skipped"><div class="value">${summary.skipped}</div><div class="label">Skipped</div></div>
  <div class="card rate"><div class="value">${rate}%</div><div class="label">Pass Rate</div></div>
</div>

<!-- Results Table -->
<div class="section">
  <h2>Test Results</h2>
  <table>
    <thead>
      <tr><th>ID</th><th>Title</th><th>Status</th><th>Details</th></tr>
    </thead>
    <tbody>
`;

  for (const r of (results || [])) {
    html += `      <tr>
        <td><strong>${esc(r.id)}</strong></td>
        <td>${esc(r.title)}</td>
        <td>${statusBadge(r.status)}</td>
        <td>`;

    // Reason for skipped
    if (r.status === 'skipped' && r.skipReason) {
      html += `<div class="reason">${esc(r.skipReason)}</div>`;
    }

    // Error for failed
    if (r.status === 'failed' && (r.error || (r.failures && r.failures.length > 0))) {
      if (r.error) {
        html += `<div class="error-block">${esc(r.error)}</div>`;
      }
      if (r.failures && r.failures.length > 0) {
        html += `<details><summary>Failure details (${r.failures.length})</summary>`;
        for (const f of r.failures) {
          html += `<div class="error-block"><strong>Step:</strong> ${esc(f.step)}<br><strong>Error:</strong> ${esc(f.error)}</div>`;
        }
        html += `</details>`;
      }
    }

    // Steps execution details
    if (r.steps && r.steps.length > 0) {
      html += `<details><summary>Steps (${r.steps.length})</summary><div class="steps-block">`;
      for (const s of r.steps) {
        const stepClass = s.status === 'failed' ? 'failed' : 'passed';
        html += `<div class="step ${stepClass}">`;
        html += `${esc(s.action || '')} → ${esc(s.target || '')} [${(s.status || '').toUpperCase()}]`;
        if (s.error) html += ` — ${esc(s.error)}`;
        html += `</div>`;
      }
      html += `</div></details>`;
    }

    // Network captures
    if (r.networkCalls && r.networkCalls.length > 0) {
      html += `<details><summary>Network calls (${r.networkCalls.length})</summary><div class="network-block">`;
      for (const nc of r.networkCalls) {
        html += `<div>${esc(nc.method || 'GET')} ${esc(nc.url)} → ${nc.status || '?'}</div>`;
      }
      html += `</div></details>`;
    }

    // Screenshots
    if (r.screenshots && r.screenshots.length > 0) {
      html += `<details><summary>Screenshots (${r.screenshots.length})</summary><div class="screenshots">`;
      for (const src of r.screenshots) {
        // Embed screenshot as base64 data URI for offline viewing
        let imgTag = `<img src="${esc(src)}" alt="Screenshot" loading="lazy">`;
        try {
          const evidenceBasePath = path.resolve(__dirname, '../..');
          const filePath = path.join(evidenceBasePath, src);
          if (fs.existsSync(filePath)) {
            const imgBuffer = fs.readFileSync(filePath);
            const base64 = imgBuffer.toString('base64');
            imgTag = `<img src="data:image/png;base64,${base64}" alt="${path.basename(src)}" loading="lazy" title="${path.basename(src)}">`;
          }
        } catch { /* fallback to URL path */ }
        html += imgTag;
      }
      html += `</div></details>`;
    }

    // Confidence / mapped URL
    if (r.mappedUrl || r.confidence) {
      const parts = [];
      if (r.mappedUrl) parts.push(`URL: ${esc(r.mappedUrl)}`);
      if (r.confidence != null) parts.push(`Confidence: ${(r.confidence * 100).toFixed(0)}%`);
      html += `<div class="reason">${parts.join(' · ')}</div>`;
    }

    html += `</td>
      </tr>\n`;
  }

  html += `    </tbody>
  </table>
</div>

</div>
<div class="footer">Generated by TestEngine Crawl-Map-Execute Pipeline</div>
</body>
</html>`;

  return html;
}

// ─── Main Export ─────────────────────────────────────────────────────────────

/**
 * Generate an HTML report for the crawl-map-execute pipeline.
 *
 * @param {object} opts
 * @param {object} opts.summary - { total, passed, failed, skipped }
 * @param {Array}  opts.results - Array of test result objects
 * @param {string} opts.runId   - Unique run identifier
 * @param {object} opts.config  - Pipeline configuration
 * @returns {string|null} File path of the written report, or null on failure
 */
function generateReport({ summary, results, runId, config }) {
  if (!runId) return null;

  // Ensure reports directory exists
  fs.mkdirSync(REPORTS_DIR, { recursive: true });

  // Find and copy the original suite file to reports for download
  let suiteFileName = null;
  try {
    const suitesDir = path.resolve(__dirname, '../../test_suites/admin');
    const suiteFiles = fs.readdirSync(suitesDir).filter(f => /\.(xlsx|xls|csv)$/i.test(f));
    if (suiteFiles.length > 0) {
      // Pick the most recent
      const latest = suiteFiles
        .map(f => ({ name: f, mtime: fs.statSync(path.join(suitesDir, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime)[0];

      const destName = `suite-${runId}${path.extname(latest.name)}`;
      fs.copyFileSync(path.join(suitesDir, latest.name), path.join(REPORTS_DIR, destName));
      suiteFileName = destName;
    }
  } catch { /* non-critical */ }

  const html = buildHtml({ summary: summary || { total: 0, passed: 0, failed: 0, skipped: 0 }, results: results || [], runId, config: config || {}, suiteFileName });
  const filename = `report-${runId}.html`;
  const filePath = path.join(REPORTS_DIR, filename);

  fs.writeFileSync(filePath, html, 'utf8');
  return filePath;
}

module.exports = { generateReport };
