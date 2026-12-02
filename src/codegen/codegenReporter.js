/**
 * codegenReporter.js
 * ──────────────────
 * Writes the HTML report for a codegen suite run.
 * Shows per-case results with detailed dropdown sections for:
 *   - Request Payload
 *   - Response Body
 *   - Assertions
 *   - Failed Assertions
 *   - Dependencies
 *   - Resolved Mapping
 *   - Screenshot Evidence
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
  if (v == null) return 'None';
  if (typeof v === 'string') return v || 'None';
  const s = JSON.stringify(v, null, 2);
  return s === '{}' || s === '[]' || s === 'null' ? 'None' : s;
}

function badgeClass(passed, skipped) {
  if (skipped) return 'badge-skip';
  return passed ? 'badge-pass' : 'badge-fail';
}

function badgeText(passed, skipped) {
  if (skipped) return 'SKIPPED';
  return passed ? 'PASSED' : 'FAILED';
}

/**
 * Infer the assertion rules that were applied for a test case.
 * Replicates the logic from scriptGenerator.inferAssertions() to show what was checked.
 */
function inferDisplayAssertions(testCase, endpoint) {
  const expectedText = (testCase.expectedResult || testCase['Expected Result'] || '').toLowerCase();
  const titleText = (testCase.title || testCase.Title || '').toLowerCase();
  const text = `${expectedText} ${titleText}`;
  const endpointPath = (endpoint || '').toLowerCase();
  const assertions = [];

  const isNegativeTest = /\b(invalid|wrong|fail|error|reject|denied|bad|blocked|lock|expired|brute.?force|forbidden|unauthorized|not.?allowed|duplicate.*rejected|duplicate.*code|unsupported|malformed|missing|empty fields?|incorrect|xss|injection|attack|malicious|tamper|exceed|overflow|violation)\b/.test(text) &&
    !/error.{0,5}(handled|displayed|message returned)/.test(text);

  if (/logout/.test(endpointPath)) {
    if (/rejected|invalidated|unauthorized|blocked|denied/.test(text)) {
      assertions.push({ type: 'statusRange', min: 200, max: 401 });
    } else {
      assertions.push({ type: 'statusRange', min: 200, max: 299 });
    }
    return assertions;
  }

  if (/access token|tokens? are returned|success response|token.{0,10}(generated|issued|received)/.test(text) && !isNegativeTest) {
    assertions.push({ type: 'statusRange', min: 200, max: 299 });
    assertions.push({ type: 'bodyContainsJwt' });
    return assertions;
  }

  if (/\b403\b|forbidden/.test(text)) {
    assertions.push({ type: 'statusIn', values: [401, 403] });
    return assertions;
  }

  if (/\b401\b|unauthorized|token.{0,5}rejected/.test(text)) {
    assertions.push({ type: 'statusIn', values: [401] });
    return assertions;
  }

  if (/\b429\b|rate.?limit|too many/.test(text)) {
    assertions.push({ type: 'statusIn', values: [429, 400, 422] });
    return assertions;
  }

  if (isNegativeTest) {
    assertions.push({ type: 'statusRange', min: 400, max: 499 });
    return assertions;
  }

  assertions.push({ type: 'statusRange', min: 200, max: 299 });
  return assertions;
}

function writeCodegenReport({ runId, config, summary, results }) {
  const reportsDir = path.resolve(process.cwd(), 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const htmlPath = path.join(reportsDir, `report-${runId}.html`);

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
      --shadow:0 1px 4px rgba(0,0,0,.08);--accent:#4f46e5;--accent-bg:#eef2ff}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font-family:'Inter',Arial,Helvetica,sans-serif;line-height:1.5}
.container{width:min(1400px,calc(100% - 32px));margin:24px auto 48px}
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
.badge{display:inline-block;border-radius:999px;padding:3px 10px;font-size:11px;font-weight:700;letter-spacing:0.3px}
.badge-pass{color:var(--pass);background:var(--pass-bg)}
.badge-fail{color:var(--fail);background:var(--fail-bg)}
.badge-skip{color:var(--skip);background:var(--skip-bg)}

/* ── Result Card ── */
.result-card{border:1px solid var(--line);border-radius:12px;background:#fff;margin-bottom:14px;overflow:hidden;box-shadow:var(--shadow)}
.rc-header{padding:14px 18px;display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:1px solid var(--line);background:#fafafa;cursor:pointer;user-select:none}
.rc-header:hover{background:#f3f4f6}
.rc-left{display:flex;align-items:center;gap:10px;min-width:0;flex:1}
.rc-title{font-weight:600;word-break:break-word;font-size:14px}
.rc-right{text-align:right;font-size:11px;color:var(--muted);white-space:nowrap;font-family:monospace;display:flex;align-items:center;gap:8px}
.rc-arrow{font-size:10px;color:var(--muted);transition:transform 0.2s}
.result-card.open .rc-arrow{transform:rotate(180deg)}
.rc-body{display:none;padding:18px}
.result-card.open .rc-body{display:block}

/* ── Metadata Grid ── */
.meta-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:0;border:1px solid var(--line);border-radius:8px;margin-bottom:16px;overflow:hidden}
.meta-cell{padding:10px 14px;border-bottom:1px solid var(--line);border-right:1px solid var(--line)}
.meta-cell:nth-child(4n){border-right:none}
.meta-cell:nth-last-child(-n+4){border-bottom:none}
.meta-cell .mc-label{font-size:11px;font-weight:700;color:var(--text);margin-bottom:2px;text-transform:capitalize}
.meta-cell .mc-value{font-size:12px;color:var(--muted)}

/* ── Dropdown Sections ── */
.dropdown-section{border:1px solid var(--line);border-radius:8px;margin-bottom:10px;overflow:hidden}
.dropdown-btn{width:100%;display:flex;align-items:center;justify-content:space-between;padding:12px 16px;background:#fff;border:none;cursor:pointer;font-size:13px;font-weight:600;color:var(--text);text-align:left;transition:background 0.15s}
.dropdown-btn:hover{background:#f9fafb}
.dropdown-btn .arrow{transition:transform 0.2s;font-size:10px;color:var(--muted)}
.dropdown-section.open .dropdown-btn .arrow{transform:rotate(180deg)}
.dropdown-content{display:none;padding:12px 16px;border-top:1px solid var(--line);background:#fafafa}
.dropdown-section.open .dropdown-content{display:block}
pre{background:var(--code-bg);color:var(--code-text);padding:12px 14px;border-radius:8px;overflow-x:auto;white-space:pre-wrap;word-break:break-word;font-family:'JetBrains Mono',Consolas,monospace;font-size:11px;line-height:1.5;margin:4px 0}
.fail-list{background:#fff7ed;border:1px solid #fdba74;border-radius:8px;padding:10px 12px;margin:4px 0}
.fail-list li{margin-bottom:4px;font-size:12px;color:#9a3412}

/* ── Screenshots ── */
.screenshots{display:flex;gap:12px;flex-wrap:wrap}
.screenshot-box{border:1px solid var(--line);border-radius:8px;overflow:hidden;background:#fff}
.screenshot-box .ss-label{padding:4px 8px;font-size:10px;font-weight:600;color:var(--muted);text-transform:uppercase;border-bottom:1px solid var(--line)}
.screenshot-box img{display:block;max-width:420px;width:100%;height:auto;cursor:pointer}
.screenshot-box .ss-placeholder{padding:24px;text-align:center;font-size:11px;color:var(--muted)}

/* ── Status badge in header ── */
.status-code{font-family:monospace;font-weight:700;font-size:12px;padding:2px 8px;border-radius:4px}
.sc-2xx{background:#dcfce7;color:#166534}
.sc-4xx{background:#fee2e2;color:#991b1b}
.sc-5xx{background:#fce7f3;color:#9d174d}
.sc-0{background:#f3f4f6;color:#6b7280}

/* ── Method badges ── */
.method-badge{padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;font-family:monospace}
.m-GET{background:#dbeafe;color:#1d4ed8}.m-POST{background:#dcfce7;color:#166534}
.m-PATCH{background:#fef9c3;color:#854d0e}.m-PUT{background:#ede9fe;color:#5b21b6}
.m-DELETE{background:#fee2e2;color:#991b1b}
`;

  const resultsHtml = results.map(r => {
    // Get primary endpoint info for the metadata grid
    const firstSub = (r.subResults || [])[0] || {};
    const primaryEndpoint = firstSub.endpoint || '—';
    const primaryMethod = firstSub.method || '—';
    const primaryStatus = firstSub.status || 0;
    const primaryUrl = firstSub.url || '—';

    // Status code styling
    const scClass = primaryStatus >= 200 && primaryStatus < 300 ? 'sc-2xx'
      : primaryStatus >= 400 && primaryStatus < 500 ? 'sc-4xx'
      : primaryStatus >= 500 ? 'sc-5xx' : 'sc-0';

    // Build the metadata grid
    const metaHtml = `
    <div class="meta-grid">
      <div class="meta-cell"><div class="mc-label">Module</div><div class="mc-value">${esc(r.module || '—')}</div></div>
      <div class="meta-cell"><div class="mc-label">Executor Type</div><div class="mc-value">api</div></div>
      <div class="meta-cell"><div class="mc-label">Action Type</div><div class="mc-value">${esc(inferActionType(primaryEndpoint))}</div></div>
      <div class="meta-cell"><div class="mc-label">Status Code</div><div class="mc-value"><span class="status-code ${scClass}">${primaryStatus || '—'}</span></div></div>
      <div class="meta-cell"><div class="mc-label">Endpoint</div><div class="mc-value" style="font-family:monospace;font-size:11px">${esc(primaryEndpoint)}</div></div>
      <div class="meta-cell"><div class="mc-label">Method</div><div class="mc-value"><span class="method-badge m-${esc(primaryMethod)}">${esc(primaryMethod)}</span></div></div>
      <div class="meta-cell"><div class="mc-label">Duration</div><div class="mc-value">${firstSub.durationMs || 0}ms</div></div>
      <div class="meta-cell"><div class="mc-label">Healed</div><div class="mc-value">${firstSub.healed ? '✓ Yes' : '—'}</div></div>
    </div>`;

    // Expected Result section
    const expectedResult = r.testCase?.expectedResult || r.testCase?.['Expected Result'] || 'None';

    // Execution Details
    const executionDetails = r.skipped
      ? (r.failures[0] || 'Skipped')
      : (r.passed ? 'Test executed successfully' : r.failures.join('; ') || 'Test failed');

    // Request Payload — collect from all sub-results
    const allReqBodies = (r.subResults || []).map(s => s.reqBody).filter(Boolean);
    const reqPayloadDisplay = allReqBodies.length > 0
      ? (allReqBodies.length === 1 ? pretty(allReqBodies[0]) : pretty(allReqBodies))
      : 'None';

    // Response Body — collect from all sub-results
    const allRespBodies = (r.subResults || []).map(s => s.body).filter(b => b != null);
    const respBodyDisplay = allRespBodies.length > 0
      ? (allRespBodies.length === 1 ? pretty(allRespBodies[0]) : pretty(allRespBodies))
      : 'None';

    // Assertions — infer what assertions were applied
    const assertions = inferDisplayAssertions(r.testCase || {}, primaryEndpoint);
    const assertionsDisplay = assertions.length > 0 ? JSON.stringify(assertions, null, 2) : 'None';

    // Failed Assertions
    const allFailures = (r.subResults || []).flatMap(s => s.failures || []);
    const failedAssertionsDisplay = allFailures.length > 0 ? JSON.stringify(allFailures, null, 2) : '[]';

    // Dependencies
    const deps = r.testCase?.dependencies || [];
    const depsDisplay = deps.length > 0 ? JSON.stringify(deps, null, 2) : '[]';

    // Resolved Mapping — show how endpoint was resolved
    const mappingInfo = (r.subResults || []).map(s => ({
      rawEndpoint: s.endpoint,
      method: s.method,
      resolvedUrl: s.url,
      parameterized: /\{[^}]+\}/.test(s.endpoint || ''),
      healReason: s.healReason || null
    }));
    const mappingDisplay = mappingInfo.length > 0 ? JSON.stringify(mappingInfo, null, 2) : 'None';

    // Screenshot Evidence — embed as base64
    const evidenceBase = path.resolve(process.cwd(), 'evidence', 'codegen-suite', runId);
    const beforeFile = path.join(evidenceBase, `${r.id}-before.png`);
    const afterFile = r.passed
      ? path.join(evidenceBase, `${r.id}-after.png`)
      : path.join(evidenceBase, `${r.id}-failure.png`);
    const afterLabel = r.passed ? 'After' : 'Failure';

    let beforeDataUrl = '';
    let afterDataUrl = '';
    try {
      if (fs.existsSync(beforeFile)) {
        beforeDataUrl = 'data:image/png;base64,' + fs.readFileSync(beforeFile).toString('base64');
      }
    } catch {}
    try {
      if (fs.existsSync(afterFile)) {
        afterDataUrl = 'data:image/png;base64,' + fs.readFileSync(afterFile).toString('base64');
      }
    } catch {}

    const hasScreenshots = !!(beforeDataUrl || afterDataUrl);
    const screenshotHtml = hasScreenshots ? `
      <div class="screenshots">
        <div class="screenshot-box">
          <div class="ss-label">📷 Before</div>
          ${beforeDataUrl
            ? `<a href="${beforeDataUrl}" target="_blank"><img src="${beforeDataUrl}" alt="${esc(r.id)} before"/></a>`
            : '<div class="ss-placeholder">No screenshot</div>'}
        </div>
        <div class="screenshot-box">
          <div class="ss-label">📷 ${afterLabel}</div>
          ${afterDataUrl
            ? `<a href="${afterDataUrl}" target="_blank"><img src="${afterDataUrl}" alt="${esc(r.id)} ${afterLabel.toLowerCase()}"/></a>`
            : '<div class="ss-placeholder">No screenshot</div>'}
        </div>
      </div>` : '<span style="color:var(--muted);font-size:12px">None</span>';

    // Build the endpoint detail line for the header
    const endpointsStr = r.endpoints.join(', ') || '—';

    return `
<div class="result-card">
  <div class="rc-header" onclick="this.parentElement.classList.toggle('open')">
    <div class="rc-left">
      <span class="badge ${badgeClass(r.passed, r.skipped)}">${badgeText(r.passed, r.skipped)}</span>
      <span class="rc-title">${esc(r.id)} — ${esc(r.title)}</span>
    </div>
    <div class="rc-right">${esc(endpointsStr)}<span class="rc-arrow">▼</span></div>
  </div>
  <div class="rc-body">
    ${metaHtml}

    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Expected Result</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content"><pre>${esc(expectedResult)}</pre></div>
    </div>

    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Execution Details</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content"><pre>${esc(executionDetails)}</pre></div>
    </div>

    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Request Payload</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content"><pre>${esc(reqPayloadDisplay)}</pre></div>
    </div>

    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Response Body</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content"><pre>${esc(respBodyDisplay)}</pre></div>
    </div>

    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Assertions</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content"><pre>${esc(assertionsDisplay)}</pre></div>
    </div>

    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Failed Assertions</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content">
        ${allFailures.length > 0
          ? `<div class="fail-list"><ul>${allFailures.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>`
          : '<pre>[]</pre>'}
      </div>
    </div>

    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Dependencies</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content"><pre>${esc(depsDisplay)}</pre></div>
    </div>

    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Resolved Mapping</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content"><pre>${esc(mappingDisplay)}</pre></div>
    </div>

    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Screenshot Evidence</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content">${screenshotHtml}</div>
    </div>
  </div>
</div>`;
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

/**
 * Infer the action type from an endpoint path.
 * e.g., "/admin/auth/login" → "auth-login"
 *       "/admin/bookings/:id" → "bookings-detail"
 *       "/admin/vehicles/export" → "vehicles-export"
 */
function inferActionType(endpointPath) {
  if (!endpointPath || endpointPath === '—') return '—';
  const cleaned = endpointPath
    .replace(/^\/?(api\/)?(identity\/)?(admin\/)?/, '')
    .replace(/\/\{[^}]+\}/g, '')
    .replace(/\/:[\w]+/g, '')
    .replace(/^\//, '')
    .replace(/\//g, '-');
  return cleaned || '—';
}

module.exports = { writeCodegenReport };
