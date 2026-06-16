const fs = require('fs');
const path = require('path');

function esc(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function writeMappingArtifacts({ runId, suiteDir, matches }) {
  const reportsDir = path.resolve(process.cwd(), 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const jsonPath = path.join(reportsDir, `case-service-map-${runId}.json`);
  const htmlPath = path.join(reportsDir, `case-service-map-${runId}.html`);

  fs.writeFileSync(jsonPath, JSON.stringify({ runId, suiteDir, matches }, null, 2), 'utf8');

  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />
  <title>Case-Service Map ${runId}</title>
  <style>body{font-family:Arial,sans-serif;background:#f7f8fa;color:#111827;margin:0;padding:24px}.card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:16px;margin-bottom:16px}pre{background:#0f172a;color:#e5e7eb;padding:12px;border-radius:8px;overflow:auto;white-space:pre-wrap}</style>
  </head><body>
  <div class="card"><h1>Case-Service Mapping</h1><p><strong>Run ID:</strong> ${esc(runId)}</p><p><strong>Suite:</strong> ${esc(suiteDir)}</p></div>
  ${matches.map((m) => `<div class="card"><h2>${esc(m.id)} — ${esc(m.title)}</h2><p><strong>Module:</strong> ${esc(m.module || '')}</p><p><strong>Inferred Family:</strong> ${esc(m.inferredFamily)}</p><h3>Top Candidates</h3><pre>${esc(JSON.stringify(m.candidates, null, 2))}</pre></div>`).join('')}
  </body></html>`;

  fs.writeFileSync(htmlPath, html, 'utf8');
  return { json: jsonPath, html: htmlPath };
}

module.exports = { writeMappingArtifacts };