/**
 * codegenReporter.js
 * ──────────────────
 * Writes the HTML report for a codegen suite run.
 * Shows per-case results with endpoint details, HTTP status, failures,
 * and the auto-generated script summary.
 */

'use strict';

const fs = require('fs');
const path = require('path');

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function pretty(v) {
  if (v == null) return 'null';
  if (typeof v === 'string') return v;
  return JSON.stringify(v, null, 2);
}

function badgeClass(passed, skipped) {
  if (skipped) return 'badge-skip';
  return passed ? 'badge-pass' : 'badge-fail';
}

function badgeText(passed, skipped) {
  if (skipped) return 'SKIPPED';
  return passed ? 'PASSED' : 'FAILED';
}

function writeCodegenReport({ runId, config, summary, results }) {
  const reportsDir = path.resolve(process.cwd(), 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const htmlPath = path.join(reportsDir, `codegen-suite-report-${runId}.html`);

  // Module aggregation
  const moduleMap = new Map();
  for (const r of results) {
    const key = r.module || 'Unknown';
    if (!moduleMap.has(key)) moduleMap.set(key, { total: 0, passed: 0, failed: 0, skipped: 0 });
    const agg = moduleMap.get(key);
    agg.total++;
    if (r.skipped) agg.skipped++;
    else if (r.passed) agg.passed++;
    else agg.failed++;
  }

  const css = `
:root{--bg:#f7f8fa;--card:#fff;--text:#1f2937;--muted:#6b7280;--line:#e5e7eb;
      --pass:#166534;--pass-bg:#dcfce7;--fail:#991b1b;--fail-bg:#fee2e2;
      --skip:#92400e;--skip-bg:#fef3c7;--code-bg:#0f172a;--code-text:#e5e7eb;
      --shadow:0 1px 4px rgba(0,0,0,.08);}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font-family:Arial,Helvetica,sans-serif;line-height:1.5}
.container{width:min(1300px,calc(100% - 32px));margin:24px auto 48px}
.hdr{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px 24px;margin-bottom:20px;box-shadow:var(--shadow)}
.hdr h1{margin:0 0 8px;font-size:26px}.meta{color:var(--muted);font-size:13px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px;margin:0 0 24px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;box-shadow:var(--shadow)}
.card .lbl{color:var(--muted);font-size:12px;margin-bottom:6px}
.card .val{font-size:28px;font-weight:700}
.section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px 24px;margin-bottom:20px;box-shadow:var(--shadow)}
.section h2{margin:0 0 14px;font-size:20px}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:9px 12px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{background:#fafafa;font-weight:600}
.badge{display:inline-block;border-radius:999px;padding:3px 10px;font-size:11px;font-weight:700}
.badge-pass{color:var(--pass);background:var(--pass-bg)}
.badge-fail{color:var(--fail);background:var(--fail-bg)}
.badge-skip{color:var(--skip);background:var(--skip-bg)}
.result-card{border:1px solid var(--line);border-radius:12px;background:#fff;margin-bottom:12px;overflow:hidden}
.result-card summary{list-style:none;cursor:pointer;padding:12px 16px;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;background:#fafafa}
.result-card summary::-webkit-details-marker{display:none}
.sum-left{display:flex;align-items:center;gap:10px;min-width:0;flex:1}
.sum-right{text-align:right;font-size:12px;color:var(--muted);white-space:nowrap}
.result-title{font-weight:600;word-break:break-word;font-size:13px}
.result-body{padding:16px}
.endpoint-row{background:#f8faff;border:1px solid #dde8ff;border-radius:8px;padding:12px;margin-bottom:10px}
.endpoint-row.ep-pass{border-color:#a7f3d0}
.endpoint-row.ep-fail{border-color:#fca5a5}
.ep-header{display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:12px;font-weight:600}
.method-badge{padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;font-family:monospace}
.m-GET{background:#dbeafe;color:#1d4ed8}.m-POST{background:#dcfce7;color:#166534}
.m-PATCH{background:#fef9c3;color:#854d0e}.m-PUT{background:#ede9fe;color:#5b21b6}
.m-DELETE{background:#fee2e2;color:#991b1b}
pre{background:var(--code-bg);color:var(--code-text);padding:10px 12px;border-radius:8px;overflow-x:auto;white-space:pre-wrap;word-break:break-word;font-family:Consolas,monospace;font-size:11px;line-height:1.45;margin:6px 0}
.fail-list{background:#fff7ed;border:1px solid #fdba74;border-radius:8px;padding:10px 12px;margin:4px 0}
.fail-list li{margin-bottom:4px;font-size:12px;color:#9a3412}
.section-block{margin-bottom:14px}
.section-block h4{margin:0 0 6px;font-size:14px}
.screenshots{display:flex;gap:12px;margin:12px 0;flex-wrap:wrap}
.screenshot-box{border:1px solid var(--line);border-radius:8px;overflow:hidden;background:#fafafa}
.screenshot-box .ss-label{padding:4px 8px;font-size:10px;font-weight:600;color:var(--muted);text-transform:uppercase;border-bottom:1px solid var(--line)}
.screenshot-box img{display:block;max-width:400px;width:100%;height:auto;cursor:pointer}
.screenshot-box .ss-placeholder{padding:20px;text-align:center;font-size:11px;color:var(--muted)}
`;

  const resultsHtml = results.map(r => {
    const endpointsStr = r.endpoints.join(', ') || '—';
    const subResultsHtml = (r.subResults || []).map(sub => {
      const epClass = sub.passed ? 'ep-pass' : 'ep-fail';
      const mClass = `m-${sub.method}`;
      return `
      <div class="endpoint-row ${epClass}">
        <div class="ep-header">
          <span class="method-badge ${mClass}">${esc(sub.method)}</span>
          <code style="font-size:12px">${esc(sub.endpoint)}</code>
          <span class="badge ${sub.passed ? 'badge-pass' : 'badge-fail'}" style="margin-left:auto">${sub.passed ? 'PASSED' : 'FAILED'}</span>
          <span style="color:var(--muted);font-size:11px;margin-left:8px">HTTP ${esc(sub.status || '—')} · ${esc(sub.durationMs)}ms${sub.timedOut ? ' · TIMED OUT' : ''}</span>
        </div>
        <div style="font-size:11px;color:var(--muted);margin-bottom:4px">URL: <code>${esc(sub.url)}</code></div>
        ${sub.failures.length ? `<div class="fail-list"><ul>${sub.failures.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>` : ''}
        ${sub.body != null ? `<details><summary style="cursor:pointer;font-size:11px;color:var(--muted)">Response Body</summary><pre>${esc(pretty(sub.body))}</pre></details>` : ''}
      </div>`;
    }).join('');

    const skipNote = r.skipped
      ? `<div class="fail-list"><ul><li>${esc(r.failures[0] || 'Skipped')}</li></ul></div>`
      : '';

    // Screenshot thumbnails
    const beforeSsPath = `../evidence/codegen-suite/${runId}/${r.id}-before.png`;
    const afterSsPath = r.passed
      ? `../evidence/codegen-suite/${runId}/${r.id}-after.png`
      : `../evidence/codegen-suite/${runId}/${r.id}-failure.png`;
    const afterLabel = r.passed ? 'After' : 'Failure';

    const screenshotsHtml = `
    <div class="screenshots">
      <div class="screenshot-box">
        <div class="ss-label">📷 Before</div>
        <a href="${beforeSsPath}" target="_blank"><img src="${beforeSsPath}" alt="${esc(r.id)} - before screenshot" onerror="this.parentElement.innerHTML='<div class=ss-placeholder>No screenshot captured</div>'"/></a>
      </div>
      <div class="screenshot-box">
        <div class="ss-label">📷 ${afterLabel}</div>
        <a href="${afterSsPath}" target="_blank"><img src="${afterSsPath}" alt="${esc(r.id)} - ${afterLabel.toLowerCase()} screenshot" onerror="this.parentElement.innerHTML='<div class=ss-placeholder>No screenshot captured</div>'"/></a>
      </div>
    </div>`;

    return `
<details class="result-card">
  <summary>
    <div class="sum-left">
      <span class="badge ${badgeClass(r.passed, r.skipped)}">${badgeText(r.passed, r.skipped)}</span>
      <span class="result-title">${esc(r.id)} — ${esc(r.title)}</span>
    </div>
    <div class="sum-right">
      <div>${esc(r.module)}</div>
      <div style="font-size:11px">${esc(endpointsStr)}</div>
    </div>
  </summary>
  <div class="result-body">
    ${skipNote}
    ${subResultsHtml}
    ${r.skipped ? '' : screenshotsHtml}
    <div class="section-block" style="margin-top:12px">
      <h4>Test Case Details</h4>
      <table>
        <tr><th style="width:160px">Field</th><th>Value</th></tr>
        <tr><td>ID</td><td>${esc(r.id)}</td></tr>
        <tr><td>Module</td><td>${esc(r.module)}</td></tr>
        <tr><td>Preconditions</td><td>${esc(r.testCase?.preconditions || r.testCase?.Preconditions || '—')}</td></tr>
        <tr><td>Steps</td><td>${esc(r.testCase?.steps || r.testCase?.Steps || '—')}</td></tr>
        <tr><td>Test Data</td><td>${esc(r.testCase?.testData || r.testCase?.['Test Data'] || '—')}</td></tr>
        <tr><td>Expected Result</td><td>${esc(r.testCase?.expectedResult || r.testCase?.['Expected Result'] || '—')}</td></tr>
      </table>
    </div>
  </div>
</details>`;
  }).join('');

  const moduleTableRows = [...moduleMap.entries()].map(([m, a]) =>
    `<tr><td>${esc(m)}</td><td>${a.total}</td>
     <td><span style="color:var(--pass)">${a.passed}</span></td>
     <td><span style="color:var(--fail)">${a.failed}</span></td>
     <td><span style="color:var(--skip)">${a.skipped}</span></td></tr>`
  ).join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<title>Codegen Suite Report — ${esc(runId)}</title>
<style>${css}</style>
</head>
<body>
<div class="container">

  <div class="hdr">
    <h1>🤖 Autonomous Codegen Suite Report</h1>
    <div class="meta">
      <div><strong>Run ID:</strong> ${esc(runId)}</div>
      <div><strong>Project:</strong> ${esc(config?.projectName || 'TestEngine')}</div>
      <div><strong>Base API:</strong> ${esc(config?.suites?.api?.baseUrl || config?.api?.baseUrl || '—')}</div>
      <div><strong>Generated At:</strong> ${esc(new Date().toISOString())}</div>
    </div>
  </div>

  <div class="cards">
    <div class="card"><div class="lbl">Total</div><div class="val">${summary.total}</div></div>
    <div class="card"><div class="lbl">Passed</div><div class="val" style="color:var(--pass)">${summary.passed}</div></div>
    <div class="card"><div class="lbl">Failed</div><div class="val" style="color:var(--fail)">${summary.failed}</div></div>
    <div class="card"><div class="lbl">Skipped</div><div class="val" style="color:var(--skip)">${summary.skipped}</div></div>
    <div class="card"><div class="lbl">Pass Rate</div><div class="val">${summary.passRate}%</div></div>
  </div>

  <div class="section">
    <h2>Module Summary</h2>
    <table>
      <thead><tr><th>Module</th><th>Total</th><th>Passed</th><th>Failed</th><th>Skipped</th></tr></thead>
      <tbody>${moduleTableRows}</tbody>
    </table>
  </div>

  <div class="section">
    <h2>Test Results</h2>
    ${resultsHtml}
  </div>

</div>
</body>
</html>`;

  fs.writeFileSync(htmlPath, html, 'utf8');
  return { html: htmlPath };
}

module.exports = { writeCodegenReport };
