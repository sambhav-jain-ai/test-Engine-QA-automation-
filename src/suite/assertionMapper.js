function inferAssertions(testCase, classification) {
  const expected =
    `${testCase.expectedResult || testCase["Expected Result"] || ""} ${testCase.title || testCase.Title || ""}`.toLowerCase();

  const assertions = [];

  if (/access token|token returned|tokens are returned|success response returned/.test(expected)) {
    assertions.push({ type: "statusRange", min: 200, max: 299 });
    assertions.push({ type: "fieldExistsAny", paths: ["accessToken", "access_token", "token"] });
  }

  if (/refresh token/.test(expected)) {
    assertions.push({ type: "fieldExistsAny", paths: ["refreshToken", "refresh_token"] });
  }

  if (/forbidden|403|access denied/.test(expected)) {
    assertions.push({ type: "statusIn", values: [401, 403] });
  }

  if (/unauthorized|401/.test(expected)) {
    assertions.push({ type: "statusIn", values: [401] });
  }

  if (/validation|rejected|rate-limit|conflict|error|fails|blocked/.test(expected)) {
    assertions.push({ type: "statusRange", min: 400, max: 499 });
  }

  if (/download|file generated|template file downloaded|export file generated/.test(expected)) {
    assertions.push({ type: "statusRange", min: 200, max: 299 });
  }

  if (/returned|available|created|updated|persist|summary|queue|works|succeeds/.test(expected)) {
    assertions.push({ type: "statusRange", min: 200, max: 299 });
  }

  if (/paginated|filters|sorted data order is correct/.test(expected)) {
    assertions.push({ type: "fieldExistsAny", paths: ["items", "data", "rows", "results"] });
  }

  if (/idempotent|no duplicate side effects/.test(expected)) {
    assertions.push({ type: "statusRange", min: 200, max: 299 });
  }

  if (!assertions.length) {
    if (classification.executorType === "ui") {
      assertions.push({ type: "ui-no-crash" });
    } else {
      assertions.push({ type: "statusRange", min: 200, max: 299 });
    }
  }

  return assertions;
}

function getByPath(obj, path) {
  if (!obj || !path) return undefined;

  const parts = path.split(".");
  let current = obj;

  for (const part of parts) {
    if (current && Object.prototype.hasOwnProperty.call(current, part)) {
      current = current[part];
    } else {
      return undefined;
    }
  }

  return current;
}

function evaluateAssertions(assertions, execution) {
  const failures = [];

  for (const assertion of assertions) {
    if (assertion.type === "statusRange") {
      const status = execution.status || 0;
      if (status < assertion.min || status > assertion.max) {
        failures.push(`Expected status ${assertion.min}-${assertion.max}, got ${status}`);
      }
    }

    if (assertion.type === "statusIn") {
      if (!assertion.values.includes(execution.status)) {
        failures.push(`Expected status in [${assertion.values.join(", ")}], got ${execution.status}`);
      }
    }

    if (assertion.type === "fieldExists") {
      const value = getByPath(execution.body, assertion.path);
      if (value === undefined || value === null || value === "") {
        failures.push(`Expected field ${assertion.path} to exist`);
      }
    }

    if (assertion.type === "fieldExistsAny") {
      const ok = assertion.paths.some((p) => {
        const value = getByPath(execution.body, p);
        return value !== undefined && value !== null && value !== "";
      });

      if (!ok) {
        failures.push(`Expected one of fields [${assertion.paths.join(", ")}] to exist`);
      }
    }

    if (assertion.type === "ui-no-crash") {
      if (!execution.ok) {
        failures.push("UI execution did not complete successfully");
      }
    }
  }

  return {
    passed: failures.length === 0,
    failures
  };
}

module.exports = { inferAssertions, evaluateAssertions };