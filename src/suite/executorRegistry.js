const readline = require("readline");
const { evaluateAssertions } = require("./assertionMapper");

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
    rl.question(question, (answer) => {
      rl.close();
      resolve((answer || "").trim());
    });
  });
}

function parseTestData(raw) {
  const text = String(raw || "").trim();
  if (!text) return {};

  if (text.startsWith("{") && text.endsWith("}")) {
    try {
      return JSON.parse(text);
    } catch {}
  }

  const obj = {};
  text
    .split(/[;,\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .forEach((part) => {
      const [k, ...rest] = part.split("=");
      if (rest.length) obj[k.trim()] = rest.join("=").trim();
    });

  if (Object.keys(obj).length) return obj;
  return { raw: text };
}

function apiRouteTemplateFor(actionType, config) {
  return (
    config.suites?.api?.routeTemplates?.[actionType] ||
    config.api?.routeTemplates?.[actionType] ||
    ""
  );
}

function uiRouteTemplateFor(actionType, config) {
  return (
    config.suites?.ui?.routeTemplates?.[actionType] ||
    (actionType === "auth-login-otp" ? "/login" : "") ||
    "/"
  );
}

function interpolateTemplate(template, params) {
  return String(template || "").replace(/:([A-Za-z0-9_]+)/g, (_, key) => {
    return params[key] || params[key.toLowerCase()] || key;
  });
}

function authHeaders(state) {
  const token = state.tokens?.accessToken;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function fixtureValue(body, state, key, fallback = "1") {
  return body[key] || state.fixtureIds?.[key] || fallback;
}

function buildAbsoluteUrl(targetPath, config) {
  const baseUrl = config.suites?.ui?.baseUrl || config.baseUrl || "";
  if (!targetPath) return baseUrl;

  try {
    return new URL(targetPath, baseUrl).toString();
  } catch {
    return targetPath;
  }
}

async function executeApi(testCase, classification, assertions, runtime, state, config) {
  const api = runtime.apiContext;
  const body = parseTestData(testCase.testData || testCase["Test Data"]);
  const routeTemplate = apiRouteTemplateFor(classification.actionType, config);

  if (!routeTemplate) {
    return {
      status: "SKIPPED",
      details: `No route template configured for actionType=${classification.actionType}`,
      execution: {
        ok: false,
        status: 0,
        body: null,
        request: null,
        endpoint: null
      },
      failedAssertions: []
    };
  }

  let method = "GET";
  if (
    ["create-resource", "auth-login-otp", "auth-verify-otp", "auth-resend-otp", "upload-file"].includes(
      classification.actionType
    )
  ) {
    method = "POST";
  }
  if (["stateful-update", "profile-read-or-update"].includes(classification.actionType)) {
    method = "PATCH";
  }
  if (["auth-logout"].includes(classification.actionType)) {
    method = "POST";
  }

  // Build dynamic fixture map for path parameter interpolation
  // Covers any {paramName} in route templates using fixture values
  const fixtureMap = { id: fixtureValue(body, state, "defaultId") };
  const allFixtures = state?.fixtures || {};
  for (const [key, val] of Object.entries(allFixtures)) {
    if (key.endsWith('Id') || key === 'defaultId') {
      fixtureMap[key] = val;
    }
  }
  // Standard parameter names
  for (const paramName of ['userId', 'roleId', 'logId', 'notificationId', 'refundId', 'flagId', 'requestId']) {
    if (!fixtureMap[paramName]) {
      fixtureMap[paramName] = fixtureValue(body, state, paramName);
    }
  }
  const path = interpolateTemplate(routeTemplate, fixtureMap);

  const headers = {
    ...authHeaders(state),
    ...(config.suites?.api?.headers || {}),
    "Content-Type": "application/json"
  };

  let response;
  let responseBody;

  const requestMeta = {
    method,
    path,
    headers,
    data: body
  };

  try {
    if (classification.actionType === "auth-login-otp") {
      response = await api.post(path, {
        data: {
          email: config.auth?.username || config.suites?.credentials?.admin?.username,
          password: config.auth?.password || config.suites?.credentials?.admin?.password
        },
        headers
      });

      requestMeta.data = {
        email: config.auth?.username || config.suites?.credentials?.admin?.username,
        password: "***masked***"
      };
    } else if (classification.actionType === "auth-verify-otp") {
      const otp = await ask(`Enter OTP for ${testCase.id || testCase.ID}: `);
      response = await api.post(path, {
        data: { otp },
        headers
      });
      requestMeta.data = { otp: "***masked***" };
    } else if (method === "GET") {
      response = await api.get(path, {
        params: body,
        headers: authHeaders(state)
      });
    } else {
      response = await api.fetch(path, {
        method,
        headers,
        data: body
      });
    }

    try {
      responseBody = await response.json();
    } catch {
      responseBody = { text: await response.text() };
    }
  } catch (err) {
    return {
      status: "FAILED",
      details: err.message,
      execution: {
        ok: false,
        status: 0,
        body: null,
        request: requestMeta,
        endpoint: {
          method,
          path
        }
      },
      failedAssertions: [err.message]
    };
  }

  if (classification.actionType === "auth-verify-otp") {
    state.tokens = {
      accessToken:
        responseBody.accessToken ||
        responseBody.access_token ||
        state.tokens?.accessToken,
      refreshToken:
        responseBody.refreshToken ||
        responseBody.refresh_token ||
        state.tokens?.refreshToken
    };
  }

  const execution = {
    ok: response.ok(),
    status: response.status(),
    body: responseBody,
    request: requestMeta,
    endpoint: {
      method,
      path
    }
  };

  const assertionsResult = evaluateAssertions(assertions, execution);

  return {
    status: assertionsResult.passed ? "PASSED" : "FAILED",
    details: assertionsResult.passed
      ? `HTTP ${execution.status}`
      : assertionsResult.failures.join(" | "),
    execution,
    failedAssertions: assertionsResult.failures
  };
}

async function executeUi(testCase, classification, assertions, runtime, state, config) {
  const page = await runtime.context.newPage();

  try {
    const routePath = uiRouteTemplateFor(classification.actionType, config);
    const absoluteUrl = buildAbsoluteUrl(routePath, config);

    await page.goto(absoluteUrl, {
      waitUntil: "domcontentloaded",
      timeout: config.execution?.timeoutMs || 30000
    });

    const execution = {
      ok: true,
      status: 200,
      body: {
        title: await page.title(),
        url: page.url()
      },
      request: {
        method: "GET",
        path: absoluteUrl,
        headers: {},
        data: null
      },
      endpoint: {
        method: "GET",
        path: absoluteUrl
      }
    };

    const assertionsResult = evaluateAssertions(assertions, execution);

    return {
      status: assertionsResult.passed ? "PASSED" : "FAILED",
      details: assertionsResult.passed
        ? `UI reached ${execution.body.url}`
        : assertionsResult.failures.join(" | "),
      execution,
      failedAssertions: assertionsResult.failures
    };
  } catch (err) {
    return {
      status: "FAILED",
      details: err.message,
      execution: {
        ok: false,
        status: 0,
        body: null,
        request: null,
        endpoint: null
      },
      failedAssertions: [err.message]
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function executeHybrid(testCase, classification, assertions, runtime, state, config) {
  return executeApi(testCase, classification, assertions, runtime, state, config);
}

async function executeTestCase(testCase, classification, assertions, runtime, state, config) {
  if (classification.executorType === "ui") {
    return executeUi(testCase, classification, assertions, runtime, state, config);
  }
  if (classification.executorType === "hybrid") {
    return executeHybrid(testCase, classification, assertions, runtime, state, config);
  }
  return executeApi(testCase, classification, assertions, runtime, state, config);
}

module.exports = { executeTestCase };
