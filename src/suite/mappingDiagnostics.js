const fs = require('fs');
const path = require('path');

function createMappingDiagnostics(runId) {
  const reportsDir = path.resolve(process.cwd(), 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const jsonlPath = path.join(reportsDir, `mapping-debug-${runId}.jsonl`);
  const summaryPath = path.join(reportsDir, `mapping-debug-${runId}.summary.json`);
  return {
    runId,
    jsonlPath,
    summaryPath,
    counts: { total: 0, overridesUsed: 0, adjustedSelection: 0, noCandidate: 0 }
  };
}

function appendCaseDiagnostic(diag, record) {
  if (!diag || !diag.jsonlPath) return;
  fs.appendFileSync(diag.jsonlPath, `${JSON.stringify(record)}
`, 'utf8');
  diag.counts.total += 1;
  if (record?.overrideApplied) diag.counts.overridesUsed += 1;
  if (record?.selectionAdjusted) diag.counts.adjustedSelection += 1;
  if (record?.selectedCandidate == null) diag.counts.noCandidate += 1;
}

function finalizeMappingDiagnostics(diag, extras = {}) {
  if (!diag || !diag.summaryPath) return null;
  const payload = {
    runId: diag.runId,
    generatedAt: new Date().toISOString(),
    ...diag.counts,
    ...extras,
    jsonlPath: diag.jsonlPath,
    summaryPath: diag.summaryPath
  };
  fs.writeFileSync(diag.summaryPath, JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}

module.exports = { appendCaseDiagnostic, createMappingDiagnostics, finalizeMappingDiagnostics };