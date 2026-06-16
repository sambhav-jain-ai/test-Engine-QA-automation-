require('dotenv').config();

const { chromium, firefox, webkit, request } = require('playwright');
const { loadConfig, validateConfig } = require('./utils/configLoader');
const { setLogLevel, info, error } = require('./utils/logger');
const { authenticateViaUi } = require('./suite/uiAuth');
const { runMappedImportedSuite } = require('./suite/mappedSuiteRunner');
const { loadCaseMap } = require('./mapping/caseMapLoader');

function parseArgs() {
  const args = process.argv.slice(2);
  const configIndex = args.indexOf('--config');
  const suiteDirIndex = args.indexOf('--suite-dir');
  const caseMapIndex = args.indexOf('--case-map');

  const configPath = configIndex !== -1 ? args[configIndex + 1] : null;
  const suiteDir = suiteDirIndex !== -1 ? args[suiteDirIndex + 1] : null;
  const caseMapPath = caseMapIndex !== -1 ? args[caseMapIndex + 1] : null;

  if (!configPath || !suiteDir || !caseMapPath) {
    throw new Error(
      'Usage:\n' +
      '  node src/agent-suite-mapped.js --config ./configs/suite-config.json --suite-dir ./test_suites/admin --case-map ./reports/case-service-map-<runId>.json'
    );
  }

  return { configPath, suiteDir, caseMapPath };
}

function getBrowserLauncher(name) {
  if (name === 'firefox') return firefox;
  if (name === 'webkit') return webkit;
  return chromium;
}

async function buildApiContext(config, authSession) {
  const apiBase = config.suites?.api?.baseUrl || config.api?.baseUrl || undefined;
  const headers = {
    ...(config.suites?.api?.headers || config.api?.headers || {})
  };
  if (authSession?.bearerToken) headers.Authorization = `Bearer ${authSession.bearerToken}`;

  const options = {
    baseURL: apiBase,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: headers
  };

  if (authSession?.storageStatePath) {
    options.storageState = authSession.storageStatePath;
  }

  return request.newContext(options);
}

async function main() {
  const { configPath, suiteDir, caseMapPath } = parseArgs();

  const config = loadConfig(configPath);
  validateConfig(config);
  setLogLevel(config.execution?.logLevel || 'info');

  const runId = Date.now().toString();
  const browserType = getBrowserLauncher(config.execution?.browser || 'chromium');
  const caseMap = loadCaseMap(caseMapPath);

  info(`Starting mapped imported-suite run: ${runId}`);
  info(`Config: ${configPath}`);
  info(`Suite directory: ${suiteDir}`);
  info(`Case map: ${caseMapPath}`);

  const browser = await browserType.launch({ headless: config.execution?.headless !== false });

  let authSession = null;
  let context = null;
  let page = null;
  let apiContext = null;

  try {
    const usePlayUiAuth = config.suites?.authMode === 'play-ui-otp' || config.suites?.useUiAuthForApi === true;

    if (usePlayUiAuth) {
      info('Using Playwright UI authentication for mapped suite');
      authSession = await authenticateViaUi({ browser, config, runId });
      context = authSession.context;
      page = authSession.page;
      info(`Authenticated UI page: ${authSession.finalUrl}`);
      apiContext = await buildApiContext(config, authSession);
    } else {
      context = await browser.newContext();
      apiContext = await buildApiContext(config, null);
    }

    const result = await runMappedImportedSuite({
      config,
      runId,
      suiteDir,
      runtime: { browser, context, page, apiContext, authSession },
      caseMap
    });

    info(`Mapped suite completed. total=${result.summary.total} passed=${result.summary.passed} failed=${result.summary.failed} skipped=${result.summary.skipped}`);
    info(`HTML report: ${result.reportPaths.html}`);
  } catch (err) {
    error(err.stack || err.message);
    process.exitCode = 1;
  } finally {
    await apiContext?.dispose().catch(() => {});
    await context?.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

main();