require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { loadSuiteCases } = require('./suite/suiteLoader');
const { matchCasesToServices } = require('./mapping/serviceMatcher');
const { writeMappingArtifacts } = require('./mapping/mappingReporter');

function parseArgs() {
  const args = process.argv.slice(2);
  const catalogIndex = args.indexOf('--catalog');
  const suiteDirIndex = args.indexOf('--suite-dir');
  const catalogPath = catalogIndex !== -1 ? args[catalogIndex + 1] : null;
  const suiteDir = suiteDirIndex !== -1 ? args[suiteDirIndex + 1] : null;
  if (!catalogPath || !suiteDir) {
    throw new Error('Usage:\n  node src/agent-map-services.js --catalog ./reports/discovery-catalog-<runId>.json --suite-dir ./test_suites/admin');
  }
  return { catalogPath, suiteDir };
}

async function main() {
  const { catalogPath, suiteDir } = parseArgs();
  const discovery = JSON.parse(fs.readFileSync(path.resolve(catalogPath), 'utf8'));
  const cases = loadSuiteCases(suiteDir);
  const matches = matchCasesToServices(cases, discovery.serviceCatalog || []);
  const runId = Date.now().toString();
  const reportPaths = writeMappingArtifacts({ runId, suiteDir, matches });

  console.log(JSON.stringify({
    runId,
    totalCases: matches.length,
    html: reportPaths.html,
    json: reportPaths.json
  }, null, 2));
}

main();