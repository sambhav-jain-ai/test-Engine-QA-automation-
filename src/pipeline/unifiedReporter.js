/**
 * unifiedReporter.js
 * ──────────────────
 * Generates a single HTML report covering all 3 pipeline phases.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const REPORTS_DIR = path.resolve(process.cwd(), 'reports');

function esc(str) { return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

/**
 * Write the unified HTML report.
 */
function writeUnifiedReport({ runId, config, pipelineResult }) {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });

  const { phase1, phase2, phase3, finalSummary } = pipelineResult;
  const apiBase = config?.suites?.api?.baseUrl || config?.baseUrl || '';

  // Build phase 2 test rows
  const phase2Results = phase2.results || [];
  const phase3Retried = phase3.retried || [];

  // Merge: for tests fixed in phase 3, show them as passed with "Phase 3" label
  const mergedResults = phase2Results.map(r => {
    const retry = phase3Retried.find(rt => rt.caseId === r.id);
    if (retry && retry.passed) {
      return { ...r, passed: true, resolvedInPhase: 3, retryReason: retry.reason };
    }
    if (r.passed) {
      return { ...r, resolvedInPhase: 2 };
    }
    return { ...r, resolvedInPhase: null };
  });

  // Module summary
  const moduleMap = new Map();
  for (const r of mergedResults) {
    const key = r.module || 'Unknown';
    if (!moduleMap.has(key)) moduleMap.set(key, { total: 0, passed: 0, failed: 0 });
    const agg = moduleMap.get(key);
    agg.total++;
    if (r.passed) agg.passed++;
    else agg.failed++;
  }

  const moduleTableRows = Array.from(moduleMap.entries()).map(([mod, a]) =>
    `<tr><td>${esc(mod)}</td><td>${a.total}</td>
     <td><span style="color:var(--pass)">${a.passed}</span></td>
     <td><span style="color:var(--fail)">${a.failed}</span></td></tr>`
  ).join('');

  // Phase 1: UI crawl summary
  const routesList = (phase1.routes || []).map(r =>
    `<tr><td>${esc(r.url)}</td><td>${esc(r.title || '')}</td><td>${esc(r.source || '')}</td></tr>`
  ).join('');

  const interactionsList = (phase1.interactions || []).slice(0, 50).map(i =>
    `<tr><td><span class="badge ${i.success ? 'badge-pass' : 'badge-fail'}">${i.success ? 'OK' : 'ERR'}</span></td>
     <td>${esc(i.type)}</td><td>${esc(i.element)}</td><td>${esc(i.error || '')}</td></tr>`
  ).join('');

  // Phase 2+3: Test result cards
  const testCards = mergedResults.map(r => {
    const badge = r.passed ? 'badge-pass' : 'badge-fail';
    const badgeText = r.passed ? 'PASSED' : 'FAILED';
    const phaseLabel = r.resolvedInPhase === 3 ? '<span class="phase-label phase-3">Fixed in Phase 3</span>'
      : r.resolvedInPhase === 2 ? '<span class="phase-label phase-2">Phase 2</span>' : '';

    const subHtml = (r.subResults || []).map(sub => {
      const epBadge = sub.passed ? 'ep-pass' : 'ep-fail';
      const failHtml = sub.failures?.length
        ? `<div class="fail-list"><ul>${sub.failures.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>` : '';
      return `<div class="endpoint-row ${epBadge}">
        <div class="ep-header">
          <span class="method-badge m-${sub.method}">${sub.method}</span>
          <code>${esc(sub.endpoint)}</code>
          <span class="badge ${sub.passed ? 'badge-pass' : 'badge-fail'}" style="margin-left:auto">${sub.passed ? 'PASSED' : 'FAILED'}</span>
          <span style="color:var(--muted);font-size:11px;margin-left:8px">HTTP ${sub.status} · ${sub.durationMs || 0}ms</span>
        </div>
        <div style="font-size:11px;color:var(--muted)">URL: <code>${esc(sub.url)}</code></div>
        ${failHtml}
      </div>`;
    }).join('');

    return `<details class="result-card">
      <summary>
        <div class="sum-left">
          <span class="badge ${badge}">${badgeText}</span>
          <span class="result-title">${esc(r.id)} — ${esc(r.title)}</span>
          ${phaseLabel}
        </div>
        <div class="sum-right"><div>${esc(r.module)}</div></div>
      </summary>
      <div class="result-body">${subHtml}</div>
    </details>`;
  }).join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<title>Unified Pipeline Report — ${runId}</title>
<style>
:root{--bg:#f7f8fa;--card:#fff;--text:#1f2937;--muted:#6b7280;--line:#e5e7eb;
      --pass:#166534;--pass-bg:#dcfce7;--fail:#991b1b;--fail-bg:#fee2e2;
      --skip:#92400e;--skip-bg:#fef3c7;--code-bg:#0f172a;--code-text:#e5e7eb;
      --shadow:0 1px 4px rgba(0,0,0,.08);}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font-family:Arial,Helvetica,sans-serif;line-height:1.5}
.container{width:min(1300px,calc(100% - 32px));margin:24px auto 48px}
.hdr{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px 24px;margin-bottom:20px;box-shadow:var(--shadow)}
.hdr h1{margin:0 0 8px;font-size:26px}.meta{color:var(--muted);font-size:13px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:14px;margin:0 0 24px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;box-shadow:var(--shadow)}
.card .lbl{color:var(--muted);font-size:12px;margin-bottom:6px}.card .val{font-size:28px;font-weight:700}
.section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px 24px;margin-bottom:20px;box-shadow:var(--shadow)}
.section h2{margin:0 0 14px;font-size:20px}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:9px 12px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{background:#fafafa;font-weight:600}
.badge{display:inline-block;border-radius:999px;padding:3px 10px;font-size:11px;font-weight:700}
.badge-pass{color:var(--pass);background:var(--pass-bg)}.badge-fail{color:var(--fail);background:var(--fail-bg)}
.phase-label{font-size:10px;padding:2px 8px;border-radius:4px;margin-left:8px;font-weight:600}
.phase-2{background:#dbeafe;color:#1d4ed8}.phase-3{background:#ede9fe;color:#5b21b6}
.result-card{border:1px solid var(--line);border-radius:12px;background:#fff;margin-bottom:12px;overflow:hidden}
.result-card summary{list-style:none;cursor:pointer;padding:12px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;background:#fafafa}
.result-card summary::-webkit-details-marker{display:none}
.sum-left{display:flex;align-items:center;gap:10px;flex:1}.sum-right{font-size:12px;color:var(--muted)}
.result-title{font-weight:600;font-size:13px}.result-body{padding:16px}
.endpoint-row{border:1px solid #dde8ff;border-radius:8px;padding:12px;margin-bottom:10px}
.endpoint-row.ep-pass{border-color:#a7f3d0}.endpoint-row.ep-fail{border-color:#fca5a5}
.ep-header{display:flex;align-items:center;gap:8px;margin-bottom:4px;font-size:12px;font-weight:600}
.method-badge{padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;font-family:monospace}
.m-GET{background:#dbeafe;color:#1d4ed8}.m-POST{background:#dcfce7;color:#166534}
.m-PATCH{background:#fef9c3;color:#854d0e}.m-PUT{background:#ede9fe;color:#5b21b6}.m-DELETE{background:#fee2e2;color:#991b1b}
.fail-list{background:#fff7ed;border:1px solid #fdba74;border-radius:8px;padding:8px 12px;margin:4px 0}
.fail-list li{font-size:12px;color:#9a3412;margin-bottom:2px}
</style>
</head>
<body>
<div class="container">
  <div class="hdr">
    <h1>🚀 Unified Pipeline Report</h1>
    <div class="meta">
      <div><strong>Run ID:</strong> ${runId}</div>
      <div><strong>Base API:</strong> ${esc(apiBase)}</div>
      <div><strong>Generated:</strong> ${new Date().toISOString()}</div>
    </div>
  </div>

  <div class="cards">
    <div class="card"><div class="lbl">UI Routes</div><div class="val">${finalSummary.totalRoutes}</div></div>
    <div class="card"><div class="lbl">API Tests</div><div class="val">${finalSummary.totalApiTests}</div></div>
    <div class="card"><div class="lbl">Passed</div><div class="val" style="color:var(--pass)">${finalSummary.totalPassed}</div></div>
    <div class="card"><div class="lbl">Failed</div><div class="val" style="color:var(--fail)">${finalSummary.totalFailed}</div></div>
    <div class="card"><div class="lbl">AI Fixed</div><div class="val" style="color:#5b21b6">${finalSummary.phase3Fixed}</div></div>
    <div class="card"><div class="lbl">Pass Rate</div><div class="val">${finalSummary.passRate}%</div></div>
  </div>

  <div class="section">
    <h2>Phase 1 — UI Crawl Discovery</h2>
    <p style="color:var(--muted);font-size:13px">${phase1.routes?.length || 0} routes discovered, ${phase1.interactions?.length || 0} interactions tested</p>
    ${(phase1.routes?.length || 0) > 0 ? `<table>
      <thead><tr><th>URL</th><th>Title</th><th>Source</th></tr></thead>
      <tbody>${routesList}</tbody>
    </table>` : '<p>No routes discovered.</p>'}
    ${(phase1.interactions?.length || 0) > 0 ? `<details style="margin-top:12px"><summary style="cursor:pointer;font-size:13px;font-weight:600">Interaction Details (${phase1.interactions.length})</summary>
    <table style="margin-top:8px">
      <thead><tr><th>Status</th><th>Type</th><th>Element</th><th>Error</th></tr></thead>
      <tbody>${interactionsList}</tbody>
    </table></details>` : ''}
  </div>

  <div class="section">
    <h2>Module Summary</h2>
    <table>
      <thead><tr><th>Module</th><th>Total</th><th>Passed</th><th>Failed</th></tr></thead>
      <tbody>${moduleTableRows}</tbody>
    </table>
  </div>

  <div class="section">
    <h2>Test Results</h2>
    ${testCards}
  </div>
</div>
</body>
</html>`;

  const htmlPath = path.join(REPORTS_DIR, `unified-report-${runId}.html`);
  fs.writeFileSync(htmlPath, html, 'utf8');

  return { html: htmlPath };
}

module.exports = { writeUnifiedReport };
