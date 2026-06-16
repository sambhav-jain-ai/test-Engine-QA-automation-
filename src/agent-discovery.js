require('dotenv').config();

const { chromium, firefox, webkit } = require('playwright');
const { loadConfig, validateConfig } = require('./utils/configLoader');
const { setLogLevel, info, error } = require('./utils/logger');
const { authenticateViaUi } = require('./suite/uiAuth');
const { runDiscovery } = require('./discovery/discoveryRunner');

function parseArgs() {
  const args = process.argv.slice(2);
  const configIndex = args.indexOf('--config');
  const configPath = configIndex !== -1 ? args[configIndex + 1] : null;
  if (!configPath) {
    throw new Error('Usage:\n  node src/agent-discovery.js --config ./configs/discovery-config.json');
  }
  return { configPath };
}

function getBrowserLauncher(name) {
  if (name === 'firefox') return firefox;
  if (name === 'webkit') return webkit;
  return chromium;
}

async function main() {
  const { configPath } = parseArgs();
  const config = loadConfig(configPath);
  validateConfig(config);
  setLogLevel(config.execution?.logLevel || 'info');

  const runId = Date.now().toString();
  const browserType = getBrowserLauncher(config.execution?.browser || 'chromium');
  info(`Starting discovery run: ${runId}`);

  const browser = await browserType.launch({ headless: config.execution?.headless !== false });
  try {
    const authSession = await authenticateViaUi({ browser, config, runId });
    info(`Discovery auth landed on: ${authSession.finalUrl}`);
    const result = await runDiscovery({
      config,
      runId,
      runtime: { browser, context: authSession.context, page: authSession.page, authSession }
    });
    info(`Discovery completed. pages=${result.summary.pageCount} services=${result.summary.serviceCount} requests=${result.summary.requestCount}`);
    info(`Discovery HTML report: ${result.reportPaths.html}`);
    info(`Discovery JSON catalog: ${result.reportPaths.json}`);
  } catch (err) {
    error(err.stack || err.message);
    process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
  }
}

main();