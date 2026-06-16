const fs = require('fs');
const path = require('path');

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function pretty(value) {
  if (value == null) return 'None';
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

function relFromReport(filePath, reportsDir) {
  if (!filePath) return null;
  return path.relative(reportsDir, path.resolve(filePath)).replace(/\\/g, '/');
}

function badgeClass(result) {
  if (result === 'PASSED') return 'badge-pass';
  if (result === 'FAILED') return 'badge-fail';
  if (result === 'SKIPPED') return 'badge-skip';
  return 'badge-neutral';
}

function normalizeShotEntry(value) {
  if (!value) return null;
  if (typeof value === 'string') return { path: value, pageUrl: null, pageTitle: null, redirectedToLogin: false, browserError: false, pageBroken: false, evidenceValid: true, evidenceWarning: null, requestedTarget: null, navigationAttempted: false };
  return value;
}

function shotMetaBlock(entry) {
  if (!entry) return '';
  const valid = entry.evidenceValid !== false;
  return `<div class="caption"><strong>${valid ? 'valid evidence' : 'invalid evidence'}</strong>${entry.evidenceWarning ? ` - ${esc(entry.evidenceWarning)}` : ''}<br/>requested: ${esc(entry.requestedTarget || 'n/a')}<br/>actual: ${esc(entry.pageUrl || 'n/a')}<br/>title: ${esc(entry.pageTitle || 'n/a')}<br/>loginRedirect: ${esc(entry.redirectedToLogin ? 'yes' : 'no')}<br/>browserError: ${esc(entry.browserError ? 'yes' : 'no')}</div>`;
}

function renderShotEntry(label, entry, reportsDir) {
  const rel = entry.path ? relFromReport(entry.path, reportsDir) : null;
  const media = rel
    ? `<a href="${esc(rel)}" target="_blank" rel="noopener"><img src="${esc(rel)}" alt="${esc(label)} screenshot" /></a><div class="caption">${esc(label)} - ${esc(rel)}</div>`
    : `<pre>${esc(entry.evidenceWarning || 'Screenshot was not captured.')}</pre>`;
  return `<div class="shot ${entry.evidenceValid === false ? 'shot-invalid' : ''}">${media}${shotMetaBlock(entry)}</div>`;
}

function writeHtmlSuiteReport({ runId, suiteDir, config, summary, results }) {
  const reportsDir = path.resolve(process.cwd(), 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const htmlPath = path.join(reportsDir, `imported-suite-report-${runId}.html`);

  const moduleMap = new Map();
  for (const row of results) {
    const key = row.module || 'Unknown';
    if (!moduleMap.has(key)) moduleMap.set(key, { total: 0, passed: 0, failed: 0, skipped: 0 });
    const agg = moduleMap.get(key);
    agg.total += 1;
    if (row.result === 'PASSED') agg.passed += 1;
    if (row.result === 'FAILED') agg.failed += 1;
    if (row.result === 'SKIPPED') agg.skipped += 1;
  }

  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Imported Suite Report - ${esc(runId)}</title>
<style>
:root { --bg:#f7f8fa; --card:#ffffff; --text:#1f2937; --muted:#6b7280; --line:#e5e7eb; --pass:#166534; --pass-bg:#dcfce7; --fail:#991b1b; --fail-bg:#fee2e2; --skip:#92400e; --skip-bg:#fef3c7; --neutral:#374151; --neutral-bg:#e5e7eb; --warn:#9a3412; --warn-bg:#ffedd5; --shadow:0 1px 3px rgba(0,0,0,0.08); }
*{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--text);font-family:Arial,Helvetica,sans-serif;line-height:1.5}
.container{width:min(1280px,calc(100% - 32px));margin:24px auto 40px}.header,.section,.card{background:var(--card);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow)}
.header{padding:20px 24px;margin-bottom:20px}.header h1{margin:0 0 8px;font-size:28px}.meta{color:var(--muted);font-size:14px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px;margin:20px 0 24px}.card{padding:16px}.card .label{color:var(--muted);font-size:13px;margin-bottom:8px}.card .value{font-size:28px;font-weight:700}.section{padding:20px 24px;margin-bottom:20px}.section h2{margin-top:0;margin-bottom:16px;font-size:22px}.section h3{margin-top:24px;margin-bottom:14px;font-size:18px}
.badge{display:inline-block;border-radius:999px;padding:4px 10px;font-size:12px;font-weight:700;letter-spacing:.02em}.badge-pass{color:var(--pass);background:var(--pass-bg)}.badge-fail{color:var(--fail);background:var(--fail-bg)}.badge-skip{color:var(--skip);background:var(--skip-bg)}.badge-neutral{color:var(--neutral);background:var(--neutral-bg)}.badge-warn{color:var(--warn);background:var(--warn-bg)}
.result-card{border:1px solid var(--line);border-radius:12px;background:#fff;margin-bottom:14px;overflow:hidden}.result-card summary{list-style:none;cursor:pointer;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;background:#fafafa}.result-card summary::-webkit-details-marker{display:none}.summary-left{display:flex;align-items:center;gap:10px;min-width:0}.summary-right{text-align:right;font-size:13px;color:var(--muted)}.result-title{font-weight:600;word-break:break-word}.result-body{padding:16px}.meta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-bottom:16px}.section-block{margin-bottom:18px}.section-block h4{margin:0 0 8px;font-size:16px}pre{background:#0f172a;color:#e5e7eb;padding:12px;border-radius:10px;overflow-x:auto;white-space:pre-wrap;word-break:break-word;font-family:Consolas,monospace;font-size:12px;line-height:1.45}table{width:100%;border-collapse:collapse;font-size:14px}th,td{padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top;text-align:left}th{background:#fafafa;font-weight:600}.gallery{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px}.shot{border:1px solid var(--line);border-radius:12px;padding:10px;background:#fafafa}.shot-invalid{border-color:#f97316;background:#fff7ed}.shot img{width:100%;height:auto;border-radius:8px;border:1px solid var(--line)}.shot-invalid img{border-color:#fdba74}.caption{font-size:12px;color:var(--muted);margin-top:6px}.shot-invalid .caption strong{color:var(--warn)}.warn-list{background:#fff7ed;border:1px solid #fdba74;border-radius:10px;padding:12px}.warn-list li{margin-bottom:6px}
</style></head><body><div class="container">
<div class="header"><h1>Imported Suite Report</h1><div class="meta"><div><strong>Run ID:</strong> ${esc(runId)}</div><div><strong>Project:</strong> ${esc(config.projectName || 'Imported Spreadsheet Suite QA')}</div><div><strong>Suite Directory:</strong> ${esc(suiteDir)}</div><div><strong>Generated At:</strong> ${esc(new Date().toISOString())}</div></div></div>
<div class="cards"><div class="card"><div class="label">Total Tests</div><div class="value">${summary.total}</div></div><div class="card"><div class="label">Passed</div><div class="value">${summary.passed}</div></div><div class="card"><div class="label">Failed</div><div class="value">${summary.failed}</div></div><div class="card"><div class="label">Skipped</div><div class="value">${summary.skipped}</div></div><div class="card"><div class="label">Pass Rate</div><div class="value">${summary.total ? ((summary.passed/summary.total)*100).toFixed(2) : '0.00'}%</div></div><div class="card"><div class="label">Suspicious Mappings</div><div class="value">${summary.suspiciousMappings || 0}</div></div></div>
<div class="section"><h2>Module Summary</h2><table><thead><tr><th>Module</th><th>Total</th><th>Passed</th><th>Failed</th><th>Skipped</th></tr></thead><tbody>${[...moduleMap.entries()].map(([m,a]) => `<tr><td>${esc(m)}</td><td>${a.total}</td><td>${a.passed}</td><td>${a.failed}</td><td>${a.skipped}</td></tr>`).join('')}</tbody></table></div>
<div class="section"><h2>Imported Test Results</h2>${results.map((row) => {
  const rawShots = row.screenshots || {};
  const shotEntries = Object.entries(rawShots).map(([label, val]) => [label, normalizeShotEntry(val)]).filter(([,v]) => v);
  const mappingWarnings = row.mappingQuality?.warnings || [];
  const executionWarnings = row.executionWarnings || [];
  return `<details class="result-card"><summary><div class="summary-left"><span class="badge ${badgeClass(row.result)}">${esc(row.result)}</span>${mappingWarnings.length || executionWarnings.length ? '<span class="badge badge-warn">MAPPING WARN</span>' : ''}<span class="result-title">${esc(row.id)} — ${esc(row.title)}</span></div><div class="summary-right"><div>${esc(row.executorType)} / ${esc(row.actionType)}</div><div>${esc(row.method || 'n/a')} · ${esc(row.statusCode || 'n/a')} · row ${esc(row.rowNumber || '')}</div></div></summary><div class="result-body"><div class="meta-grid"><div><strong>Module</strong><br>${esc(row.module)}</div><div><strong>Executor Type</strong><br>${esc(row.executorType)}</div><div><strong>Action Type</strong><br>${esc(row.actionType)}</div><div><strong>Status Code</strong><br>${esc(row.statusCode || 'n/a')}</div><div><strong>Endpoint</strong><br>${esc(row.endpoint || 'n/a')}</div><div><strong>Method</strong><br>${esc(row.method || 'n/a')}</div><div><strong>Mapping Score</strong><br>${esc(row.mappingQuality?.score ?? 'n/a')}</div><div><strong>Mapping Severity</strong><br>${esc(row.mappingQuality?.severity || 'n/a')}</div></div>${mappingWarnings.length ? `<div class="section-block"><h4>Mapping Quality Warnings</h4><div class="warn-list"><ul>${mappingWarnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div></div>` : ''}${executionWarnings.length ? `<div class="section-block"><h4>Execution Quality Warnings</h4><div class="warn-list"><ul>${executionWarnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div></div>` : ''}<div class="section-block"><h4>Expected Result</h4><pre>${esc(pretty(row.expectedResult))}</pre></div><div class="section-block"><h4>Execution Details</h4><pre>${esc(pretty(row.details))}</pre></div><div class="section-block"><h4>Request Payload</h4><pre>${esc(pretty(row.requestData))}</pre></div><div class="section-block"><h4>Response Body</h4><pre>${esc(pretty(row.responseBody))}</pre></div><div class="section-block"><h4>Assertions</h4><pre>${esc(pretty(row.assertions))}</pre></div><div class="section-block"><h4>Failed Assertions</h4><pre>${esc(pretty(row.failedAssertions))}</pre></div><div class="section-block"><h4>Dependencies</h4><pre>${esc(pretty(row.dependencies))}</pre></div><div class="section-block"><h4>Resolved Mapping</h4><pre>${esc(pretty(row.mapping))}</pre></div>${shotEntries.length ? `<div class="section-block"><h4>Screenshot Evidence</h4><div class="gallery">${shotEntries.map(([label, entry]) => renderShotEntry(label, entry, reportsDir)).join('')}</div></div>` : '<div class="section-block"><h4>Screenshot Evidence</h4><pre>None</pre></div>'}</div></details>`;
}).join('')}</div></div></body></html>`;

  fs.writeFileSync(htmlPath, html, 'utf8');
  return htmlPath;
}

module.exports = { writeHtmlSuiteReport };
