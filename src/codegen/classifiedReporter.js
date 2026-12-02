/**
 * classifiedReporter.js
 * ─────────────────────
 * Produces a self-contained HTML report for the unified classified pipeline.
 * Extends the existing codegenReporter pattern with:
 *   - Classification badge per test case (Backend=green, UI=blue, Mixed=purple)
 *   - Summary breakdown by classification type (counts + percentages)
 *   - Network Capture expandable section for UI tests
 *   - Step-by-step execution log for UI tests
 *   - Embedded screenshots (before/after/failure) for UI tests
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

/**
 * Get the classification for a given test case ID.
 */
function getClassification(classifications, id) {
  if (!classifications || !Array.isArray(classifications)) return null;
  return classifications.find(c => (c.testCase?.id === id) || (c.id === id)) || null;
}

/**
 * Build the badge HTML for a classification label.
 */
function classificationBadgeHtml(label) {
  const labelUpper = (label || 'unknown').toUpperCase();
  let cssClass = 'cls-badge-unknown';
  if (label === 'backend') cssClass = 'cls-badge-backend';
  else if (label === 'ui') cssClass = 'cls-badge-ui';
  else if (label === 'mixed') cssClass = 'cls-badge-mixed';
  return `<span class="cls-badge ${cssClass}">${esc(labelUpper)}</span>`;
}

/**
 * Build network capture HTML for a UI test result.
 * Shows up to 200 network calls in an expandable section.
 */
function buildNetworkCaptureHtml(networkCapture) {
  if (!networkCapture || !Array.isArray(networkCapture) || networkCapture.length === 0) {
    return '<span style="color:var(--muted);font-size:12px">No network requests captured</span>';
  }

  const limited = networkCapture.slice(0, 200);
  const rows = limited.map(req => {
    const method = esc(req.method || '—');
    const url = esc(req.url || '—');
    const status = req.status || req.statusCode || 0;
    const scClass = status >= 200 && status < 300 ? 'sc-2xx'
      : status >= 400 && status < 500 ? 'sc-4xx'
      : status >= 500 ? 'sc-5xx' : 'sc-0';
    return `<tr>
      <td><span class="method-badge m-${esc(req.method || 'GET')}">${method}</span></td>
      <td style="font-family:monospace;font-size:11px;word-break:break-all">${url}</td>
      <td><span class="status-code ${scClass}">${status || '—'}</span></td>
    </tr>`;
  }).join('');

  const truncatedNote = networkCapture.length > 200
    ? `<div style="color:var(--muted);font-size:11px;padding:8px 12px;border-top:1px solid var(--line)">Showing 200 of ${networkCapture.length} captured requests</div>`
    : '';

  return `<table style="width:100%;border-collapse:collapse;font-size:12px">
    <thead><tr><th style="width:80px">Method</th><th>URL</th><th style="width:80px">Status</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>${truncatedNote}`;
}

/**
 * Build step execution log HTML for a UI test result.
 */
function buildStepLogHtml(stepResults) {
  if (!stepResults || !Array.isArray(stepResults) || stepResults.length === 0) {
    return '<span style="color:var(--muted);font-size:12px">No step execution log</span>';
  }

  const items = stepResults.map((step, i) => {
    const num = i + 1;
    const action = esc(step.action || 'unknown');
    const raw = esc(step.raw || step.description || '—');
    const passed = step.passed !== false;
    const icon = passed ? '✓' : '✗';
    const color = passed ? 'var(--pass)' : 'var(--fail)';
    const errorLine = !passed && step.error
      ? `<div style="color:var(--fail);font-size:11px;margin-left:20px">↳ ${esc(step.error)}</div>`
      : '';
    return `<div style="margin-bottom:6px">
      <span style="color:${color};font-weight:700">${icon}</span>
      <span style="font-size:12px;color:var(--muted);margin-right:4px">${num}.</span>
      <span style="font-size:12px;font-weight:600">[${action}]</span>
      <span style="font-size:12px">${raw}</span>
      ${errorLine}
    </div>`;
  }).join('');

  return `<div style="padding:4px 0">${items}</div>`;
}

/**
 * Build screenshot HTML with base64 embedding.
 * Shows before, after, and failure screenshots for UI tests.
 */
function buildScreenshotHtml(result, runId) {
  const screenshots = result.screenshots || {};
  const id = result.id || '';

  // Try to load from evidence directory as fallback
  const evidenceBase = path.resolve(process.cwd(), 'evidence', 'codegen-suite', String(runId));

  const screenshotEntries = [];

  // Handle screenshots object with before/after/failure keys
  const labels = ['before', 'after', 'failure'];
  for (const label of labels) {
    let dataUrl = null;

    // Check inline base64 in screenshots object
    if (screenshots[label]) {
      if (screenshots[label].startsWith('data:')) {
        dataUrl = screenshots[label];
      } else {
        // It's a file path — try to read and encode
        try {
          if (fs.existsSync(screenshots[label])) {
            const buf = fs.readFileSync(screenshots[label]);
            dataUrl = 'data:image/png;base64,' + buf.toString('base64');
          }
        } catch { /* placeholder will be shown */ }
      }
    }

    // Fallback: try evidence directory
    if (!dataUrl) {
      const filePath = path.join(evidenceBase, `${id}-${label}.png`);
      try {
        if (fs.existsSync(filePath)) {
          const buf = fs.readFileSync(filePath);
          dataUrl = 'data:image/png;base64,' + buf.toString('base64');
        }
      } catch { /* placeholder will be shown */ }
    }

    if (dataUrl) {
      screenshotEntries.push({ label, dataUrl });
    } else if (screenshots[label]) {
      // Referenced but missing/unreadable → placeholder
      screenshotEntries.push({ label, dataUrl: null });
    }
  }

  // If result is a UI test, always show screenshot section (placeholders for missing)
  if (screenshotEntries.length === 0) {
    return '<span style="color:var(--muted);font-size:12px">No screenshots available</span>';
  }

  const boxes = screenshotEntries.map(entry => {
    const labelCap = entry.label.charAt(0).toUpperCase() + entry.label.slice(1);
    if (entry.dataUrl) {
      return `<div class="screenshot-box">
        <div class="ss-label">📷 ${esc(labelCap)}</div>
        <a href="${entry.dataUrl}" target="_blank"><img src="${entry.dataUrl}" alt="${esc(id)} ${esc(entry.label)}" style="max-width:420px;width:100%;height:auto"/></a>
      </div>`;
    } else {
      return `<div class="screenshot-box">
        <div class="ss-label">📷 ${esc(labelCap)}</div>
        <div class="ss-placeholder">Screenshot not available for this capture point</div>
      </div>`;
    }
  }).join('');

  return `<div class="screenshots">${boxes}</div>`;
}

/**
 * Compute classification summary with counts and percentages.
 */
function computeClassificationBreakdown(summary) {
  const total = summary.total || 0;
  const ui = summary.ui || 0;
  const backend = summary.backend || 0;
  const mixed = summary.mixed || 0;

  const pct = (n) => total > 0 ? ((n / total) * 100).toFixed(1) : '0.0';

  return {
    total,
    ui: { count: ui, pct: pct(ui) },
    backend: { count: backend, pct: pct(backend) },
    mixed: { count: mixed, pct: pct(mixed) },
    passed: summary.passed || 0,
    failed: summary.failed || 0,
    skipped: summary.skipped || 0
  };
}

/**
 * Write the classified HTML report.
 *
 * @param {object} opts
 * @param {string} opts.runId - Unique run identifier
 * @param {object} opts.config - Suite configuration
 * @param {Array} opts.results - Array of test results
 * @param {object} opts.summary - Summary with total, passed, failed, skipped, ui, backend, mixed counts
 * @param {Array} opts.classifications - Array of { id, label, confidence, signals }
 * @returns {{ reportPath: string }}
 */
function writeClassifiedReport({ runId, config, results, summary, classifications }) {
  const reportsDir = path.resolve(process.cwd(), 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const reportPath = path.join(reportsDir, `report-${runId}.html`);

  const safeResults = results || [];
  const safeSummary = summary || { total: 0, passed: 0, failed: 0, skipped: 0, ui: 0, backend: 0, mixed: 0 };
  const breakdown = computeClassificationBreakdown(safeSummary);

  // Build per-result status summaries by classification
  const statsByType = { ui: { passed: 0, failed: 0, skipped: 0 }, backend: { passed: 0, failed: 0, skipped: 0 }, mixed: { passed: 0, failed: 0, skipped: 0 } };
  for (const r of safeResults) {
    const cls = getClassification(classifications, r.id);
    const label = cls ? cls.label : 'backend';
    const bucket = statsByType[label] || statsByType.backend;
    if (r.status === 'skipped' || r.skipped) bucket.skipped++;
    else if (r.status === 'passed' || r.passed) bucket.passed++;
    else bucket.failed++;
  }

  const css = buildCSS();
  const resultsHtml = safeResults.map(r => buildResultCard(r, classifications, runId)).join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<title>Classified Test Report — ${esc(runId)}</title>
<style>${css}</style>
</head>
<body>
<div class="container">

  <div class="hdr">
    <h1>🔬 Classified Test Suite Report</h1>
    <div class="meta">
      <div><strong>Run ID:</strong> ${esc(runId)}</div>
      <div><strong>Project:</strong> ${esc((config && config.projectName) || 'TestEngine')}</div>
      <div><strong>Base URL:</strong> ${esc((config && config.suites && config.suites.api && config.suites.api.baseUrl) || (config && config.baseUrl) || '—')}</div>
      <div><strong>Generated At:</strong> ${esc(new Date().toISOString())}</div>
    </div>
  </div>

  <!-- Overall Summary Cards -->
  <div class="cards">
    <div class="card"><div class="lbl">Total</div><div class="val">${breakdown.total}</div></div>
    <div class="card"><div class="lbl">Passed</div><div class="val" style="color:var(--pass)">${breakdown.passed}</div></div>
    <div class="card"><div class="lbl">Failed</div><div class="val" style="color:var(--fail)">${breakdown.failed}</div></div>
    <div class="card"><div class="lbl">Skipped</div><div class="val" style="color:var(--skip)">${breakdown.skipped}</div></div>
  </div>

  <!-- Classification Breakdown Summary -->
  <div class="section">
    <h2>Classification Breakdown</h2>
    <table>
      <thead>
        <tr><th>Classification</th><th>Count</th><th>Percentage</th><th>Passed</th><th>Failed</th><th>Skipped</th></tr>
      </thead>
      <tbody>
        <tr>
          <td>${classificationBadgeHtml('backend')}</td>
          <td>${breakdown.backend.count}</td>
          <td>${breakdown.backend.pct}%</td>
          <td style="color:var(--pass)">${statsByType.backend.passed}</td>
          <td style="color:var(--fail)">${statsByType.backend.failed}</td>
          <td style="color:var(--skip)">${statsByType.backend.skipped}</td>
        </tr>
        <tr>
          <td>${classificationBadgeHtml('ui')}</td>
          <td>${breakdown.ui.count}</td>
          <td>${breakdown.ui.pct}%</td>
          <td style="color:var(--pass)">${statsByType.ui.passed}</td>
          <td style="color:var(--fail)">${statsByType.ui.failed}</td>
          <td style="color:var(--skip)">${statsByType.ui.skipped}</td>
        </tr>
        <tr>
          <td>${classificationBadgeHtml('mixed')}</td>
          <td>${breakdown.mixed.count}</td>
          <td>${breakdown.mixed.pct}%</td>
          <td style="color:var(--pass)">${statsByType.mixed.passed}</td>
          <td style="color:var(--fail)">${statsByType.mixed.failed}</td>
          <td style="color:var(--skip)">${statsByType.mixed.skipped}</td>
        </tr>
      </tbody>
    </table>
  </div>

  <!-- Test Results -->
  <div class="section">
    <h2>Test Results</h2>
    ${safeResults.length > 0 ? resultsHtml : '<p style="color:var(--muted)">No test results to display.</p>'}
  </div>

</div>
</body>
</html>`;

  fs.writeFileSync(reportPath, html, 'utf8');
  return { reportPath };
}

/**
 * Build a single result card HTML.
 */
function buildResultCard(r, classifications, runId) {
  const cls = getClassification(classifications, r.id);
  const label = cls ? cls.label : 'backend';
  const isUi = label === 'ui' || label === 'mixed';

  // Pass/fail badge
  const statusBadge = (r.status === 'skipped' || r.skipped)
    ? '<span class="badge badge-skip">SKIPPED</span>'
    : (r.status === 'passed' || r.passed)
      ? '<span class="badge badge-pass">PASSED</span>'
      : '<span class="badge badge-fail">FAILED</span>';

  // Classification badge
  const clsBadge = classificationBadgeHtml(label);

  // Title line
  const title = esc(`${r.id || '—'} — ${r.title || '—'}`);

  // Build expandable body sections
  let bodySections = '';

  // Network Capture section (UI/Mixed tests)
  if (isUi) {
    const networkCapture = r.networkCapture || r.network || [];
    bodySections += `
    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Network Capture (${Array.isArray(networkCapture) ? networkCapture.length : 0} calls)</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content">${buildNetworkCaptureHtml(networkCapture)}</div>
    </div>`;

    // Step execution log (UI/Mixed tests)
    const stepResults = r.stepResults || r.steps || [];
    bodySections += `
    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Step Execution Log (${Array.isArray(stepResults) ? stepResults.length : 0} steps)</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content">${buildStepLogHtml(stepResults)}</div>
    </div>`;

    // Screenshots (UI/Mixed tests)
    bodySections += `
    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Screenshots</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content">${buildScreenshotHtml(r, runId)}</div>
    </div>`;
  }

  // Failures section (all types)
  const failures = r.failures || [];
  const errorMsg = r.error || '';
  const allFailures = [...failures.map(f => typeof f === 'string' ? f : (f.error || JSON.stringify(f)))];
  if (errorMsg && allFailures.length === 0) {
    allFailures.push(errorMsg);
  }
  if (allFailures.length > 0) {
    bodySections += `
    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Failures (${allFailures.length})</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content">
        <div class="fail-list"><ul>${allFailures.map(f => `<li>${esc(String(f))}</li>`).join('')}</ul></div>
      </div>
    </div>`;
  }

  // Response/endpoint info for backend tests
  if (!isUi && r.subResults && r.subResults.length > 0) {
    const endpointInfo = r.subResults.map(s => {
      const method = s.method || '—';
      const endpoint = s.endpoint || s.url || '—';
      const status = s.status || 0;
      return `<span class="method-badge m-${esc(method)}">${esc(method)}</span> ${esc(endpoint)} → ${status}`;
    }).join('<br/>');
    bodySections += `
    <div class="dropdown-section">
      <button class="dropdown-btn" onclick="this.parentElement.classList.toggle('open')">
        <span>Endpoint Details</span><span class="arrow">▼</span>
      </button>
      <div class="dropdown-content"><div style="font-size:12px;font-family:monospace">${endpointInfo}</div></div>
    </div>`;
  }

  return `
<div class="result-card">
  <div class="rc-header" onclick="this.parentElement.classList.toggle('open')">
    <div class="rc-left">
      ${statusBadge}
      ${clsBadge}
      <span class="rc-title">${title}</span>
    </div>
    <div class="rc-right"><span class="rc-arrow">▼</span></div>
  </div>
  <div class="rc-body">
    ${bodySections || '<span style="color:var(--muted);font-size:12px">No additional details</span>'}
  </div>
</div>`;
}

/**
 * Build the inline CSS for the classified report.
 */
function buildCSS() {
  return `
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

/* Classification badges — min 20x14px, contrast 3:1 */
.cls-badge{display:inline-block;border-radius:4px;padding:2px 8px;font-size:11px;font-weight:700;letter-spacing:0.3px;min-width:20px;min-height:14px;line-height:14px;text-align:center}
.cls-badge-backend{background:#22c55e;color:#fff}
.cls-badge-ui{background:#3b82f6;color:#fff}
.cls-badge-mixed{background:#a855f7;color:#fff}
.cls-badge-unknown{background:#6b7280;color:#fff}

/* Result Card */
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

/* Dropdown Sections */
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
.fail-list ul{margin:0;padding-left:16px}

/* Screenshots */
.screenshots{display:flex;gap:12px;flex-wrap:wrap}
.screenshot-box{border:1px solid var(--line);border-radius:8px;overflow:hidden;background:#fff}
.screenshot-box .ss-label{padding:4px 8px;font-size:10px;font-weight:600;color:var(--muted);text-transform:uppercase;border-bottom:1px solid var(--line)}
.screenshot-box img{display:block;max-width:420px;width:100%;height:auto;cursor:pointer}
.screenshot-box .ss-placeholder{padding:24px;text-align:center;font-size:11px;color:var(--muted)}

/* Status codes */
.status-code{font-family:monospace;font-weight:700;font-size:12px;padding:2px 8px;border-radius:4px}
.sc-2xx{background:#dcfce7;color:#166534}
.sc-4xx{background:#fee2e2;color:#991b1b}
.sc-5xx{background:#fce7f3;color:#9d174d}
.sc-0{background:#f3f4f6;color:#6b7280}

/* Method badges */
.method-badge{padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;font-family:monospace}
.m-GET{background:#dbeafe;color:#1d4ed8}.m-POST{background:#dcfce7;color:#166534}
.m-PATCH{background:#fef9c3;color:#854d0e}.m-PUT{background:#ede9fe;color:#5b21b6}
.m-DELETE{background:#fee2e2;color:#991b1b}
`;
}

module.exports = { writeClassifiedReport };
