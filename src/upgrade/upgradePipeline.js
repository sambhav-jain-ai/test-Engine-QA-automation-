/**
 * Post-discovery upgrade pipeline:
 * Playwright capture → OpenAPI synthesis → Bruno export → Schemathesis fuzzing
 */

const path = require('path');
const { writeOpenApiArtifacts } = require('../openapi/specBuilder');
const { exportBrunoCollection } = require('../export/brunoExporter');
const { runSchemathesis } = require('../schemathesis/runner');
const { info } = require('../utils/logger');

async function runUpgradePipeline({
  config,
  runId,
  serviceCatalog,
  networkEvents = [],
  onLine
}) {
  const upgrade = config.upgrade || {};
  const reportsDir = path.resolve(process.cwd(), 'reports');
  const log = (line) => {
    info(line);
    onLine?.(line);
  };

  const result = {
    runId,
    openapi: null,
    bruno: null,
    schemathesis: null
  };

  const openapiEnabled = upgrade.openapi?.enabled !== false;
  const brunoEnabled = upgrade.bruno?.enabled !== false;
  const schemathesisEnabled = upgrade.schemathesis?.enabled !== false;

  if (!openapiEnabled && !brunoEnabled && !schemathesisEnabled) {
    log('[UPGRADE] All upgrade steps disabled — skipping');
    return result;
  }

  log('[UPGRADE] ══════════════════════════════════════════════');
  log('[UPGRADE] API Intelligence: OpenAPI → Bruno → Schemathesis');
  log('[UPGRADE] ══════════════════════════════════════════════');

  if (openapiEnabled) {
    log('[UPGRADE] Synthesizing OpenAPI spec from discovered services...');
    result.openapi = writeOpenApiArtifacts({
      serviceCatalog,
      networkEvents,
      config,
      runId,
      reportsDir
    });
    log(`[UPGRADE] ✅ OpenAPI: ${result.openapi.operationCount} operations → ${path.basename(result.openapi.json)}`);
  }

  if (brunoEnabled) {
    log('[UPGRADE] Exporting Bruno collection...');
    result.bruno = exportBrunoCollection({
      serviceCatalog,
      config,
      runId,
      outputDir: path.join(reportsDir, `bruno-${runId}`),
      collectionName: upgrade.bruno?.collectionName || `${config.projectName || 'TestEngine'} Discovered API`
    });
    log(`[UPGRADE] ✅ Bruno: ${result.bruno.requestCount} requests → ${result.bruno.dir}`);
  }

  if (schemathesisEnabled && result.openapi?.json) {
    log('[UPGRADE] Running Schemathesis property-based API tests...');
    result.schemathesis = await runSchemathesis({
      specPath: result.openapi.json,
      config,
      runId,
      onLine,
      reportsDir
    });

    if (result.schemathesis.skipped) {
      log(`[UPGRADE] ⚠️  Schemathesis skipped: ${result.schemathesis.reason}`);
    } else {
      log(`[UPGRADE] ✅ Schemathesis complete (exit ${result.schemathesis.exitCode})`);
    }
  }

  log('[UPGRADE] ══════════════════════════════════════════════');
  return result;
}

module.exports = { runUpgradePipeline };
