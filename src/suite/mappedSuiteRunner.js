const { loadSuiteCases } = require('./suiteLoader');
const { classifyTestCase } = require('./suiteClassifier');
const { inferAssertions } = require('./assertionMapper');
const { resolveCaseOrder } = require('./dependencyResolver');
const { writeHtmlSuiteReport } = require('./suiteHtmlReporter');
const { executeResolvedTestCase } = require('./executeResolvedTestCase');
const { info } = require('../utils/logger');
const { assessMappingQuality } = require('../mapping/mappingQuality');
const { primeStateFromAuthSession, waitForPacing, validateApiAuth } = require('./sessionGuard');
const { loadMappingOverrides } = require('../mapping/overrideResolver');
const { appendCaseDiagnostic, createMappingDiagnostics, finalizeMappingDiagnostics } = require('./mappingDiagnostics');

async function runMappedImportedSuite({ config, runId, suiteDir, runtime, caseMap }) {
  const loaded = loadSuiteCases(suiteDir);
  const ordered = resolveCaseOrder(loaded);
  const mappingOverrides = loadMappingOverrides(config);
  const mappingDiagnostics = createMappingDiagnostics(runId);

  const state = {
    tokens: {},
    fixtureIds: config.suites?.fixtures || {},
    caseResults: {},
    screenshotLockOnCurrentPage: false,
    backoff: { count401: 0, count429: 0, lastReason: null },
    caseTargetRoutes: {},
    mappingOverrides,
    mappingDiagnostics,
    lastStableUiUrl: null
  };
  primeStateFromAuthSession(state, runtime);

  const results = [];
  let bootstrapLoginMarked = false;

  for (const testCase of ordered) {
    await waitForPacing(state, config);

    const classification = classifyTestCase(testCase);
    const assertions = inferAssertions(testCase, classification);
    const caseId = testCase.id || testCase.ID;
    const caseModule = testCase.module || testCase.Module;
    const caseTitle = testCase.title || testCase.Title;
    const caseExpected = testCase.expectedResult || testCase['Expected Result'] || '';
    const resolvedCase = caseMap.byId.get(caseId);
    const mappingQuality = assessMappingQuality(testCase, classification, resolvedCase);

    info(`[MappedSuite] Running ${caseId} | ${classification.executorType} | ${classification.actionType}`);

    if (runtime.authSession && !bootstrapLoginMarked && classification.actionType === 'auth-login-otp' && classification.executorType === 'ui') {
      const bootstrapRecord = {
        id: caseId, module: caseModule, title: caseTitle, expectedResult: caseExpected,
        executorType: classification.executorType, actionType: classification.actionType,
        result: 'PASSED', details: 'Playwright UI login + OTP bootstrap completed successfully before suite execution',
        sourceFile: testCase.sourceFile, sourceSheet: testCase.sourceSheet, rowNumber: testCase.rowNumber,
        method: 'GET', endpoint: runtime.authSession.finalUrl || config.auth?.loginUrl || '', statusCode: 200,
        requestData: null, responseBody: { title: runtime.authSession.title || '', url: runtime.authSession.finalUrl || '' },
        mapping: resolvedCase || null, mappingQuality, executionWarnings: ['Bootstrap auth satisfied this explicit UI login case.'], screenshots: runtime.authSession.screenshots || {},
        assertions, failedAssertions: [], softFlags: [], dependencies: testCase.dependencies || []
      };
      results.push(bootstrapRecord);
      appendCaseDiagnostic(mappingDiagnostics, {
        caseId: String(caseId),
        module: caseModule,
        title: caseTitle,
        actionType: classification.actionType,
        result: 'PASSED',
        overrideApplied: false,
        selectionAdjusted: false,
        selectedCandidate: { method: 'GET', url: runtime.authSession.finalUrl || config.auth?.loginUrl || '' },
        rankedCandidates: [],
        originalBest: resolvedCase?.best || null,
        authProbeBefore: { ok: true, status: 200 },
        authProbeAfter: { ok: true, status: 200 },
        pagePinningBefore: runtime.authSession?.screenshots?.before?.pagePinning || null,
        pagePinningAfter: runtime.authSession?.screenshots?.after?.pagePinning || null,
        note: 'bootstrap-ui-auth-case'
      });
      state.caseResults[caseId] = 'PASSED';
      bootstrapLoginMarked = true;
      continue;
    }

    const dependencyWarnings = [];
    const unmet = (testCase.dependencies || []).filter((dep) => {
      const depResult = state.caseResults[dep];
      return depResult && depResult !== 'PASSED';
    });
    if (unmet.length) {
      dependencyWarnings.push(`Dependencies not passed but execution continued: ${unmet.join(', ')}`);
    }

    const authHealth = await validateApiAuth({ runtime, state, config });
    if (!authHealth.ok && authHealth.status === 401) state.screenshotLockOnCurrentPage = true;

    const outcome = await executeResolvedTestCase(
      testCase, classification, assertions, runtime, state, config, resolvedCase, mappingQuality, runId
    );

    results.push({
      id: caseId, module: caseModule, title: caseTitle, expectedResult: caseExpected,
      executorType: classification.executorType, actionType: classification.actionType,
      result: outcome.status, details: outcome.details,
      sourceFile: testCase.sourceFile, sourceSheet: testCase.sourceSheet, rowNumber: testCase.rowNumber,
      method: outcome.execution?.endpoint?.method || null,
      endpoint: outcome.execution?.endpoint?.path || null,
      statusCode: outcome.execution?.status || null,
      requestData: outcome.execution?.request?.data || null,
      responseBody: outcome.execution?.body || null,
      mapping: resolvedCase || null, mappingQuality,
      executionWarnings: [...dependencyWarnings, ...(outcome.executionWarnings || [])],
      screenshots: outcome.screenshots || {},
      assertions, failedAssertions: outcome.failedAssertions || [], softFlags: outcome.softFlags || [], dependencies: testCase.dependencies || []
    });

    appendCaseDiagnostic(mappingDiagnostics, {
      caseId: String(caseId),
      module: caseModule,
      title: caseTitle,
      actionType: classification.actionType,
      result: outcome.status,
      overrideApplied: !!outcome.debugTrace?.overrideApplied,
      selectionAdjusted: !!outcome.debugTrace?.selectionAdjusted,
      selectedCandidate: outcome.debugTrace?.selectedCandidate || null,
      rankedCandidates: outcome.debugTrace?.rankedCandidates || [],
      originalBest: outcome.debugTrace?.originalBest || null,
      override: outcome.debugTrace?.override || null,
      authProbeBefore: outcome.debugTrace?.authProbeBefore || null,
      authProbeAfter: outcome.debugTrace?.authProbeAfter || null,
      pagePinningBefore: outcome.debugTrace?.screenshotMetaBefore?.pagePinning || null,
      pagePinningAfter: outcome.debugTrace?.screenshotMetaAfter?.pagePinning || null,
      selectedEndpointStatus: outcome.execution?.status || null,
      selectedEndpointMethod: outcome.execution?.endpoint?.method || null,
      selectedEndpointUrl: outcome.execution?.endpoint?.path || null,
      note: outcome.debugTrace?.error || null
    });

    state.caseResults[caseId] = outcome.status;
  }

  const summary = {
    total: results.length,
    passed: results.filter((r) => r.result === 'PASSED').length,
    failed: results.filter((r) => r.result === 'FAILED').length,
    skipped: results.filter((r) => r.result === 'SKIPPED').length,
    suspiciousMappings: results.filter((r) => (r.mappingQuality?.warnings || []).length > 0).length
  };

  const diagnosticsSummary = finalizeMappingDiagnostics(mappingDiagnostics, {
    overrideFilePath: mappingOverrides.filePath,
    overrideEntryCount: mappingOverrides.entries.size,
    summary
  });

  const htmlPath = writeHtmlSuiteReport({ runId, suiteDir, config, summary, results });
  return { summary, results, diagnosticsSummary, reportPaths: { html: htmlPath, mappingDebugJsonl: mappingDiagnostics.jsonlPath, mappingDebugSummary: diagnosticsSummary?.summaryPath || mappingDiagnostics.summaryPath } };
}

module.exports = { runMappedImportedSuite };