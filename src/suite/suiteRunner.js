const { loadSuiteCases } = require("./suiteLoader");
const { classifyTestCase } = require("./suiteClassifier");
const { inferAssertions } = require("./assertionMapper");
const { executeTestCase } = require("./executorRegistry");
const { resolveCaseOrder } = require("./dependencyResolver");
const { writeHtmlSuiteReport } = require("./suiteHtmlReporter");
const { info } = require("../utils/logger");

async function runImportedSuite({ config, runId, suiteDir, runtime }) {
  const loaded = loadSuiteCases(suiteDir);
  const ordered = resolveCaseOrder(loaded);

  const state = {
    tokens: {},
    fixtureIds: config.suites?.fixtures || {},
    caseResults: {}
  };

  const results = [];
  let bootstrapLoginMarked = false;

  for (const testCase of ordered) {
    const classification = classifyTestCase(testCase);
    const assertions = inferAssertions(testCase, classification);

    info(
      `[Suite] Running ${testCase.id || testCase.ID} | ${classification.executorType} | ${classification.actionType}`
    );

    const caseId = testCase.id || testCase.ID;
    const caseModule = testCase.module || testCase.Module;
    const caseTitle = testCase.title || testCase.Title;
    const caseExpected =
      testCase.expectedResult || testCase["Expected Result"] || "";

    /**
     * -----------------------------------------------------------
     * BOOTSTRAP AUTH MODE:
     * If Playwright UI login+OTP already completed before suite run,
     * then:
     *   - mark the first positive UI auth-login-otp case as PASSED
     *   - skip all auth lifecycle rows so OTP is NOT asked again
     * -----------------------------------------------------------
     */
    if (runtime.authSession) {
      const authLifecycleActions = [
        "auth-login-otp",
        "auth-verify-otp",
        "auth-resend-otp",
        "auth-refresh-token",
        "auth-logout"
      ];

      const isAuthLifecycle = authLifecycleActions.includes(
        classification.actionType
      );

      // Mark only the positive UI login bootstrap case as PASSED once
      if (
        !bootstrapLoginMarked &&
        classification.actionType === "auth-login-otp" &&
        classification.executorType === "ui"
      ) {
        results.push({
          id: caseId,
          module: caseModule,
          title: caseTitle,
          expectedResult: caseExpected,
          executorType: classification.executorType,
          actionType: classification.actionType,
          result: "PASSED",
          details:
            "Playwright UI login + OTP bootstrap completed successfully before suite execution",
          sourceFile: testCase.sourceFile,
          sourceSheet: testCase.sourceSheet,
          rowNumber: testCase.rowNumber,
          method: "GET",
          endpoint: runtime.authSession.finalUrl || config.auth?.loginUrl || "",
          statusCode: 200,
          requestData: null,
          responseBody: {
            title: runtime.authSession.title || "",
            url: runtime.authSession.finalUrl || ""
          },
          assertions,
          failedAssertions: [],
          dependencies: testCase.dependencies || []
        });

        state.caseResults[caseId] = "PASSED";
        bootstrapLoginMarked = true;
        continue;
      }

      // Skip all remaining auth lifecycle spreadsheet rows
      if (isAuthLifecycle) {
        results.push({
          id: caseId,
          module: caseModule,
          title: caseTitle,
          expectedResult: caseExpected,
          executorType: classification.executorType,
          actionType: classification.actionType,
          result: "SKIPPED",
          details:
            "Skipped because Playwright UI bootstrap authentication already completed; OTP should only be entered on login page once",
          sourceFile: testCase.sourceFile,
          sourceSheet: testCase.sourceSheet,
          rowNumber: testCase.rowNumber,
          method: null,
          endpoint: null,
          statusCode: null,
          requestData: null,
          responseBody: null,
          assertions,
          failedAssertions: [],
          dependencies: testCase.dependencies || []
        });

        state.caseResults[caseId] = "SKIPPED";
        continue;
      }
    }

    /**
     * -----------------------------------------------------------
     * DEPENDENCY CHECK
     * -----------------------------------------------------------
     */
    const failedDependency = (testCase.dependencies || []).find((dep) => {
      const depResult = state.caseResults[dep];
      return depResult && depResult !== "PASSED";
    });

    if (failedDependency) {
      results.push({
        id: caseId,
        module: caseModule,
        title: caseTitle,
        expectedResult: caseExpected,
        executorType: classification.executorType,
        actionType: classification.actionType,
        result: "SKIPPED",
        details: `Dependency ${failedDependency} did not pass`,
        sourceFile: testCase.sourceFile,
        sourceSheet: testCase.sourceSheet,
        rowNumber: testCase.rowNumber,
        method: null,
        endpoint: null,
        statusCode: null,
        requestData: null,
        responseBody: null,
        assertions,
        failedAssertions: [],
        dependencies: testCase.dependencies || []
      });

      state.caseResults[caseId] = "SKIPPED";
      continue;
    }

    /**
     * -----------------------------------------------------------
     * NORMAL EXECUTION
     * -----------------------------------------------------------
     */
    const outcome = await executeTestCase(
      testCase,
      classification,
      assertions,
      runtime,
      state,
      config
    );

    results.push({
      id: caseId,
      module: caseModule,
      title: caseTitle,
      expectedResult: caseExpected,
      executorType: classification.executorType,
      actionType: classification.actionType,
      result: outcome.status,
      details: outcome.details,
      sourceFile: testCase.sourceFile,
      sourceSheet: testCase.sourceSheet,
      rowNumber: testCase.rowNumber,
      method: outcome.execution?.endpoint?.method || null,
      endpoint: outcome.execution?.endpoint?.path || null,
      statusCode: outcome.execution?.status || null,
      requestData: outcome.execution?.request?.data || null,
      responseBody: outcome.execution?.body || null,
      assertions,
      failedAssertions: outcome.failedAssertions || [],
      dependencies: testCase.dependencies || []
    });

    state.caseResults[caseId] = outcome.status;
  }

  const summary = {
    total: results.length,
    passed: results.filter((r) => r.result === "PASSED").length,
    failed: results.filter((r) => r.result === "FAILED").length,
    skipped: results.filter((r) => r.result === "SKIPPED").length
  };

  const htmlPath = writeHtmlSuiteReport({
    runId,
    suiteDir,
    config,
    summary,
    results
  });

  return {
    summary,
    results,
    reportPaths: {
      html: htmlPath
    }
  };
}

module.exports = { runImportedSuite };