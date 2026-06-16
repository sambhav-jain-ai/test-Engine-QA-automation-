require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { loadConfig } = require('./utils/configLoader');
const { setLogLevel, info, error } = require('./utils/logger');
const { runUpgradePipeline } = require('./upgrade/upgradePipeline');

function parseArgs() {
  const args = process.argv.slice(2);
  const catalogIndex = args.indexOf('--catalog');
  const configIndex = args.indexOf('--config');

  const catalogPath = catalogIndex !== -1 ? args[catalogIndex + 1] : null;
  const configPath = configIndex !== -1 ? args[configIndex + 1] : './configs/suite-config.json';

  if (!catalogPath) {
    throw new Error(
      'Usage:\n' +
      '  node src/agent-upgrade.js --catalog ./reports/discovery-catalog-<runId>.json [--config ./configs/suite-config.json]'
    );
  }

  return { catalogPath, configPath };
}

async function main() {
  const { catalogPath, configPath } = parseArgs();
  const catalog = JSON.parse(fs.readFileSync(path.resolve(catalogPath), 'utf8'));
  const config = loadConfig(configPath);
  setLogLevel(config.execution?.logLevel || 'info');

  const runId = catalog.runId || Date.now().toString();
  info(`Starting upgrade pipeline for run ${runId}`);

  const result = await runUpgradePipeline({
    config,
    runId,
    serviceCatalog: catalog.serviceCatalog || [],
    networkEvents: catalog.networkEvents || [],
    onLine: (line) => process.stdout.write(`${line}\n`)
  });

  console.log(JSON.stringify({
    runId,
    openapi: result.openapi ? { json: result.openapi.json, yaml: result.openapi.yaml, operations: result.openapi.operationCount } : null,
    bruno: result.bruno ? { dir: result.bruno.dir, requests: result.bruno.requestCount } : null,
    schemathesis: result.schemathesis
  }, null, 2));
}

main().catch((err) => {
  error(err.stack || err.message);
  process.exitCode = 1;
});
