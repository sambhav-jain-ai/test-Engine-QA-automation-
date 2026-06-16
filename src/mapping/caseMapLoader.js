const fs = require('fs');
const path = require('path');

function loadCaseMap(caseMapPath) {
  const raw = JSON.parse(fs.readFileSync(path.resolve(caseMapPath), 'utf8'));
  const matches = raw.matches || [];
  const map = new Map();

  for (const row of matches) {
    const best = (row.candidates || [])[0] || null;
    map.set(row.id, {
      id: row.id,
      module: row.module,
      title: row.title,
      inferredFamily: row.inferredFamily,
      best,
      candidates: row.candidates || []
    });
  }

  return {
    runId: raw.runId || null,
    matches,
    byId: map
  };
}

module.exports = { loadCaseMap };