require("dotenv").config();

const { chromium, firefox, webkit } = require("playwright");
const { loadConfig, validateConfig } = require("./utils/configLoader");
const { buildDefaultConfigFromUrl } = require("./utils/defaultConfig");
const { generateConfigFileFromUrl } = require("./utils/configGenerator");
const { setLogLevel, info, error } = require("./utils/logger");
const { crawlSite } = require("./crawler");
const { planTests } = require("./planner");
const { executeTests } = require("./executor");
const { buildCoverage } = require("./coverage");
const { writeMarkdownReport } = require("./reporter");
const { maybeAuthenticate } = require("./auth");

function parseArgs() {
  const args = process.argv.slice(2);
  const configIndex = args.indexOf("--config");
  const urlIndex = args.indexOf("--url");
  const initIndex = args.indexOf("--init-config");
  const outIndex = args.indexOf("--out");

  const configPath = configIndex !== -1 ? args[configIndex + 1] : null;
  const url = urlIndex !== -1 ? args[urlIndex + 1] : null;
  const initUrl = initIndex !== -1 ? args[initIndex + 1] : null;
  const outPath = outIndex !== -1 ? args[outIndex + 1] : null;

  const selectedModes = [configPath ? 1 : 0, url ? 1 : 0, initUrl ? 1 : 0].reduce((a, b) => a + b, 0);

  if (selectedModes !== 1) {
    throw new Error(
      "Usage:\n" +
      "  node src/agent-enhanced.js --url https://example.com\n" +
      "  node src/agent-enhanced.js --config ./configs/test-site.json\n" +
      "  node src/agent-enhanced.js --init-config https://example.com --out ./configs/example-site.json"
    );
  }

  if (initUrl && !outPath) {
    throw new Error("When using --init-config, you must also provide --out ./configs/site.json");
  }

  return { configPath, url, initUrl, outPath };
}

function getBrowserLauncher(name) {
  if (name === "firefox") return firefox;
  if (name === "webkit") return webkit;
  return chromium;
}

async function main() {
  const { configPath, url, initUrl, outPath } = parseArgs();

  if (initUrl) {
    const filePath = generateConfigFileFromUrl(initUrl, outPath);
    console.log(`Generated starter config: ${filePath}`);
    return;
  }

  const config = configPath
    ? loadConfig(configPath)
    : buildDefaultConfigFromUrl(url);

  validateConfig(config);
  setLogLevel(config.execution?.logLevel || "info");

  const runId = Date.now().toString();

  info(`Starting run: ${runId}`);
  info(`Project: ${config.projectName}`);
  info(`Base URL: ${config.baseUrl}`);
  info(`Mode: ${configPath ? "config" : "quick-url"}`);

  const browserType = getBrowserLauncher(config.execution.browser);
  const browser = await browserType.launch({
    headless: config.execution.headless
  });

  const context = await browser.newContext();

  try {
    if (config.auth?.enabled) {
      info("Authentication phase started...");
      const authResult = await maybeAuthenticate(context, config, runId);
      info(`Authentication result: ${authResult.authenticated ? "SUCCESS" : "SKIPPED"}`);
      if (authResult.finalUrl) {
        info(`Authenticated final URL: ${authResult.finalUrl}`);
      }
    }

    info("Discovery phase started...");
    const discoveredPages = await crawlSite(context, config);
    info(`Discovered ${discoveredPages.length} pages.`);

    info("Planning tests...");
    const { tests, skipped } = planTests(discoveredPages, config);
    info(`Planned ${tests.length} tests. Skipped ${skipped.length} actions.`);

    info("Executing tests...");
    const results = await executeTests(context, tests, config, runId);
    info(`Executed ${results.length} tests.`);

    const coverage = buildCoverage(discoveredPages, tests, results, skipped);
    const reportPath = await writeMarkdownReport({
      config,
      runId,
      discoveredPages,
      tests,
      skipped,
      results,
      coverage
    });

    info("Run completed.");
    info(`Report: ${reportPath}`);
    info(`Pass: ${coverage.passed} | Fail: ${coverage.failed} | Skipped: ${coverage.skipped}`);
  } catch (err) {
    error(err.stack || err.message);
    process.exitCode = 1;
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

main();