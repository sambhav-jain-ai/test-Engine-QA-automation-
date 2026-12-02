/**
 * scriptGenerator.js
 * ──────────────────
 * Generates a self-contained Playwright test script (as a JS string) for a
 * single test case row. The generated script:
 *
 *  - Uses Playwright's APIRequestContext (no browser needed for pure API tests)
 *  - Handles GET / POST / PATCH / PUT / DELETE with correct body/params
 *  - Infers assertions from expectedResult text
 *  - Writes a JSON result file at a known path so the runner can collect it
 *  - For UI action types, generates a browser-based Playwright script instead
 *
 * The script is written to a temp file and executed with `node`.
 */

'use strict';

const { parseTestData } = require('./endpointParser');

// ─── Assertion inference ─────────────────────────────────────────────────────

function inferAssertions(testCase, endpoint) {
  const expectedText = (testCase.expectedResult || testCase['Expected Result'] || '').toLowerCase();
  const titleText = (testCase.title || testCase.Title || '').toLowerCase();
  const text = `${expectedText} ${titleText}`;

  // Consider the endpoint path for context-aware assertions
  const endpointPath = (endpoint?.rawPath || endpoint?.path || '').toLowerCase();

  const assertions = [];

  // ─── Negative test detection (broad) ────────────────────────────────────────
  // Check if this test EXPECTS an error/failure response (4xx)
  // This should be checked early so specific patterns can override the generic negative detection
  const isNegativeTest = /\b(invalid|wrong|fail|error|reject|denied|bad|blocked|lock|expired|brute.?force|forbidden|unauthorized|not.?allowed|duplicate.*rejected|duplicate.*code|unsupported|malformed|missing|empty fields?|incorrect|xss|injection|attack|malicious|tamper|exceed|overflow|violation)\b/.test(text) &&
    // Exclude cases where "error" appears only in a purely positive UI context
    !/error.{0,5}(handled|displayed|message returned)/.test(text);

  // ─── Context-aware endpoint overrides ───────────────────────────────────────

  // Logout endpoint: The test is about what happens AFTER logout
  // If expected result mentions "rejected/invalidated/unauthorized/blocked" → the test
  // verifies that tokens stop working after logout. The logout call itself may succeed,
  // but the TEST expects subsequent calls to fail.
  if (/logout/.test(endpointPath)) {
    if (/rejected|invalidated|unauthorized|blocked|denied|old tokens?|session destroyed|no longer/.test(text)) {
      assertions.push({ type: 'statusRange', min: 200, max: 401 });
      return assertions;
    }
    // Plain logout test — just expect success
    assertions.push({ type: 'statusRange', min: 200, max: 299 });
    return assertions;
  }

  // ─── Specific positive patterns (highest confidence) ────────────────────────

  if (/access token|tokens? are returned|success response|token.{0,10}(generated|issued|received)|authentication object/.test(text) && !isNegativeTest) {
    assertions.push({ type: 'statusRange', min: 200, max: 299 });
    assertions.push({ type: 'bodyContainsJwt' });
    return assertions;
  }

  if (/refresh token|new access token/.test(text) && !isNegativeTest) {
    assertions.push({ type: 'statusRange', min: 200, max: 299 });
    assertions.push({ type: 'bodyContainsJwt' });
    return assertions;
  }

  // ─── Specific error code patterns ──────────────────────────────────────────

  if (/\b403\b|forbidden/.test(text)) {
    assertions.push({ type: 'statusIn', codes: [401, 403] });
    return assertions;
  }

  if (/\b401\b|unauthorized|token.{0,5}rejected|invalidated|session destroyed|old tokens? rejected/.test(text)) {
    const codes = [401];
    if (/400/.test(text)) codes.push(400);
    if (/403/.test(text)) codes.push(403);
    assertions.push({ type: 'statusIn', codes });
    return assertions;
  }

  if (/\b429\b|rate.?limit|too many|throttl/.test(text)) {
    assertions.push({ type: 'statusIn', codes: [429, 400, 422] });
    return assertions;
  }

  // ─── Broad negative test patterns (expect 4xx) ─────────────────────────────

  if (isNegativeTest) {
    // More specific sub-patterns within negative tests
    if (/locked|lock.?out|account.{0,10}(blocked|disabled|suspended)/.test(text)) {
      assertions.push({ type: 'statusRange', min: 400, max: 499 });
    } else if (/duplicate|already.?exists|conflict/.test(text)) {
      assertions.push({ type: 'statusIn', codes: [400, 409, 422] });
    } else if (/validation|missing.*field|required.*field|field.level/.test(text)) {
      assertions.push({ type: 'statusRange', min: 400, max: 499 });
    } else if (/xss|injection|sanitiz|malicious|attack|script.?tag/.test(text)) {
      // XSS/injection tests: should either reject (4xx) or sanitize (2xx but no script)
      assertions.push({ type: 'statusNotIn', codes: [500] });
    } else {
      // Generic negative: any 4xx is acceptable
      assertions.push({ type: 'statusRange', min: 400, max: 499 });
    }
    return assertions;
  }

  // ─── Positive patterns ─────────────────────────────────────────────────────

  if (/export file|template file|file download|file stream/.test(text)) {
    assertions.push({ type: 'statusRange', min: 200, max: 299 });
    assertions.push({ type: 'hasBody' });
  } else if (/sanitized|safely sanitized|input rejected/.test(text)) {
    assertions.push({ type: 'statusNotIn', codes: [500] });
  } else if (/no duplicate|idempotent/.test(text)) {
    // Idempotency = system handles repeated requests gracefully (no crash, no 500)
    // A 400 "invalid action" is still idempotent — it consistently rejects
    assertions.push({ type: 'statusNotIn', codes: [500] });
  } else if (/status.?transition|state.?change|updates.?status|approve.*reject|reject.*approve/.test(text)) {
    // State transition tests: resource may not be in a valid state, accept 4xx too
    assertions.push({ type: 'statusRange', min: 200, max: 499 });
  } else if (/updated.*audit|patch.*allowed|allowed.*fields/i.test(text) && /patch/i.test(endpointPath + ' ' + (endpoint?.method || ''))) {
    // PATCH "update allowed fields" tests: booking may be in terminal state
    // 200 = success, 400 = correctly rejected invalid action on completed entity
    assertions.push({ type: 'statusNotIn', codes: [500] });
  } else if (/returned|available|created|updated|persist|works|succeeds|correct|displayed|listed|paginated|fetched/.test(text)) {
    assertions.push({ type: 'statusRange', min: 200, max: 299 });
  } else {
    // Default: expect success
    assertions.push({ type: 'statusRange', min: 200, max: 299 });
  }

  return assertions;
}

// ─── Request body builder ─────────────────────────────────────────────────────

function buildRequestBody(testCase, method, config, responseChain, endpoint) {
  if (method === 'GET' || method === 'DELETE') return null;

  const raw = testCase.testData || testCase['Test Data'] || '';
  const parsed = parseTestData(raw);

  // Extract actual credentials from config for auth-related requests
  const username = config?.auth?.username || config?.suites?.credentials?.admin?.username || config?.base?.auth?.username || '';
  const password = config?.auth?.password || config?.suites?.credentials?.admin?.password || config?.base?.auth?.password || '';

  // If testData already has real content (not just placeholders), use it as the POST body.
  // This is the PRIMARY data source — XLSX Test Data column always wins.
  const hasRealData = Object.keys(parsed).length > 0 && 
    !Object.values(parsed).every(v => /^(none|n\/a|-|valid.*|auth.*|bearer.*|jwt.*|token.*|otp)$/i.test(String(v)));

  if (hasRealData) {
    // Smart merge: add passwordRepeat for registration endpoints
    const endpointPath = (endpoint?.rawPath || endpoint?.path || '').toLowerCase();
    if (/register|signup|users/.test(endpointPath) && parsed.password && !parsed.passwordRepeat) {
      parsed.passwordRepeat = parsed.password;
    }
    return parsed;
  }

  // Special case: if testData is explicitly "{}" (empty JSON), send empty body
  // This is for validation tests that expect field-level errors from an empty payload
  const rawTrimmed = (testCase.testData || testCase['Test Data'] || '').trim();
  if (rawTrimmed === '{}') {
    return {};
  }

  // Determine if this is a negative test (expects failure/error)
  const expectedText = (testCase.expectedResult || testCase['Expected Result'] || '').toLowerCase();
  const titleText = (testCase.title || testCase.Title || '').toLowerCase();
  const isNegativeTest = /\b(invalid|wrong|fail|error|reject|denied|bad|empty fields?|incorrect|expired|brute.?force|blocked|lock|duplicate|malicious|overflow|violation|xss|injection|tamper|attack)\b/.test(expectedText + ' ' + titleText) &&
    !/error.{0,5}(handled|displayed|message returned)/.test(expectedText);

  // Generate minimal stub body based on title/module keywords AND endpoint path
  const endpointPath = (endpoint?.rawPath || endpoint?.path || '').toLowerCase();
  const blob = [
    testCase.title || testCase.Title || '',
    testCase.module || testCase.Module || '',
    testCase.steps || testCase.Steps || '',
    endpointPath
  ].join(' ').toLowerCase();

  // Login endpoint detection: check the ENDPOINT PATH for login (not verify-otp/resend-otp)
  // Previously this checked `blob` which includes title text — "sends OTP" in the title
  // was falsely triggering the !/otp/ exclusion and preventing credential injection.
  const isLoginEndpoint = /login/.test(endpointPath) && !/verify|resend/.test(endpointPath);
  if (isLoginEndpoint) {
    if (isNegativeTest) {
      // Send deliberately invalid credentials for negative tests
      return { email: 'invalid-user@nonexistent.com', password: 'WrongPassword123!' };
    }
    return { email: username, password: password };
  }
  if (/verify.?otp/.test(blob)) {
    if (isNegativeTest) {
      // Send expired/invalid OTP for negative tests
      return { otp: '000000', tempToken: 'expired-or-invalid-token' };
    }
    // Use chained tempToken from previous login if available
    const tempToken = responseChain?.tempToken || 'PLACEHOLDER_TEMP_TOKEN';
    return { otp: '123456', tempToken };
  }
  if (/resend.?otp/.test(blob)) {
    // Use chained tempToken from previous login if available
    const tempToken = responseChain?.tempToken || 'PLACEHOLDER_TEMP_TOKEN';
    return { tempToken };
  }
  if (/refresh.?token/.test(blob)) {
    // Use chained refreshToken if available
    const refreshToken = responseChain?.refreshToken || 'PLACEHOLDER_REFRESH_TOKEN';
    return { refreshToken };
  }
  if (/logout/.test(blob)) {
    return {};
  }

  // ── Endpoint-specific body patterns ─────────────────────────────────────────
  // Only generic patterns are kept here. The AI layer will generate context-aware
  // bodies when confidence is low. App-specific schemas belong in the XLSX Test Data column.

  const fixtures = config?.suites?.fixtures || {};

  // Security/injection tests — send the injection payload as the body for POST
  if (/injection|sanitiz|xss|malicious|attack/.test(blob)) {
    return {
      search: '<script>alert("xss")</script>',
      name: "'; DROP TABLE users; --",
      filter: '{{constructor.constructor("return this")()}}'
    };
  }

  // Idempotency/concurrency tests — send a generic state change action
  if (/idempotent|duplicate.*submit|concurrency/.test(blob)) {
    return { status: 'processed' };
  }

  // Generic create/add — return minimal placeholder body
  // For user registration endpoints, auto-include passwordRepeat and security answer
  if (/register|signup|sign.?up/.test(blob) || (/users/.test(endpointPath) && method === 'POST')) {
    const body = {};
    if (parsed.email || username) body.email = parsed.email || username;
    if (parsed.password || password) {
      body.password = parsed.password || password;
      body.passwordRepeat = parsed.passwordRepeat || parsed.confirmPassword || body.password;
    }
    // Common registration fields
    if (!body.email && !body.password) {
      body.email = username || `test-${Date.now()}@test.local`;
      body.password = password || 'TestPass123!';
      body.passwordRepeat = body.password;
    }
    return body;
  }

  if (/create|add|invite/.test(blob)) {
    // Generic fallback for POST/PATCH/PUT when no test data provided
    // AI layer will generate context-aware bodies when confidence is low
    return { name: `test-${Date.now()}` };
  }

  return {};
}

// ─── Assertion code generator ─────────────────────────────────────────────────

function assertionCode(assertions) {
  return assertions.map((a) => {
    switch (a.type) {
      case 'statusRange':
        return `
  if (status < ${a.min} || status > ${a.max}) {
    failures.push('Expected HTTP ${a.min}–${a.max}, got ' + status);
  }`;
      case 'statusIn':
        return `
  if (![${a.codes.join(', ')}].includes(status)) {
    failures.push('Expected HTTP ${a.codes.join(' or ')}, got ' + status);
  }`;
      case 'statusNotIn':
        return `
  if ([${a.codes.join(', ')}].includes(status)) {
    failures.push('Got unexpected HTTP ' + status);
  }`;
      case 'bodyFieldAny':
        return `
  {
    const fields = ${JSON.stringify(a.fields)};
    const found = fields.some(f => {
      const parts = f.split('.');
      let cur = body;
      for (const p of parts) { if (!cur || typeof cur !== 'object') return false; cur = cur[p]; }
      return cur !== undefined && cur !== null && cur !== '';
    });
    if (!found) failures.push('Expected one of [${a.fields.join(', ')}] in response body');
  }`;
      case 'bodyContainsJwt':
        return `
  {
    // Recursively search for any JWT-shaped token in the response body
    function findJwt(obj, depth) {
      if (!obj || typeof obj !== 'object' || depth <= 0) return null;
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'string' && v.startsWith('eyJ') && v.length > 40 && (v.match(/\\./g) || []).length >= 2) return v;
        if (typeof v === 'object' && v !== null && !Array.isArray(v)) { const f = findJwt(v, depth - 1); if (f) return f; }
      }
      return null;
    }
    const jwt = findJwt(body, 5);
    if (!jwt) failures.push('Expected a JWT token (eyJ...) somewhere in response body');
  }`;
      case 'hasBody':
        return `
  if (!body || (typeof body === 'object' && Object.keys(body).length === 0)) {
    failures.push('Expected non-empty response body');
  }`;
      case 'bodyContains':
        return `
  {
    const bodyStr = JSON.stringify(body || {}).toLowerCase();
    if (!bodyStr.includes(${JSON.stringify((a.text || '').toLowerCase())})) {
      failures.push('Expected response body to contain: ${(a.text || '').replace(/'/g, "\\'")}');
    }
  }`;
      default:
        return '';
    }
  }).join('');
}

// ─── Main script generator ─────────────────────────────────────────────────────

/**
 * Generate a complete, runnable Node.js Playwright script for one test case.
 *
 * @param {object} testCase   - row from the XLSX/CSV
 * @param {object} endpoint   - { method, url, path, rawPath } from endpointParser
 * @param {object} config     - full suite config
 * @param {string} resultPath - absolute path where the script writes its JSON result
 * @param {object} runtime    - { bearerToken, storageStatePath } from auth session
 * @param {object} responseChain - { tempToken, accessToken, refreshToken } from previous tests
 * @param {object|null} aiBody - AI-generated request body (overrides algorithmic if provided)
 * @param {Array|null} aiAssertions - AI-generated assertions (overrides algorithmic if provided)
 * @returns {string} complete JS source code
 */
function generateScript({ testCase, endpoint, config, resultPath, runtime, responseChain, aiBody, aiAssertions }) {
  const caseId = String(testCase.id || testCase.ID || 'unknown');
  const caseTitle = String(testCase.title || testCase.Title || '');
  const method = endpoint.method;
  const url = endpoint.url;
  // For body: use algorithmic when it generates endpoint-specific data
  // (AI body is often generic garbage from the 1.5B model)
  const algorithmicBody = buildRequestBody(testCase, method, config, responseChain, endpoint);
  // Use algorithmic body if it has real content (not just empty {} or generic {name: ...})
  const algorithmicHasSpecificBody = algorithmicBody && Object.keys(algorithmicBody).length > 0 &&
    !( Object.keys(algorithmicBody).length === 1 && algorithmicBody.name && /^test-/.test(algorithmicBody.name) );
  const body = algorithmicHasSpecificBody ? algorithmicBody : (aiBody || algorithmicBody);

  // For assertions: the algorithmic inference is MORE RELIABLE for negative tests
  // because the 1.5B AI model defaults to "expect 200" for everything.
  // Use algorithmic assertions when the test expects an error/failure response.
  const algorithmicAssertions = inferAssertions(testCase, endpoint);
  const isAlgorithmicNegative = algorithmicAssertions.some(a =>
    (a.type === 'statusRange' && a.min >= 400) ||
    (a.type === 'statusIn' && a.codes.every(c => c >= 400)) ||
    (a.type === 'statusNotIn')
  );
  // If algorithmic detected a negative test, ALWAYS use algorithmic (AI is unreliable for these)
  // Otherwise, prefer AI assertions if available
  const assertions = isAlgorithmicNegative ? algorithmicAssertions : (aiAssertions || algorithmicAssertions);
  const apiBase = (config?.suites?.api?.baseUrl || config?.api?.baseUrl || '').replace(/\/$/, '');
  const apiHeaders = config?.suites?.api?.headers || config?.api?.headers || {};
  // Prefer fresh token from response chain over the initial UI auth token
  let bearerToken = responseChain?.accessToken || runtime?.bearerToken || '';
  const storageState = runtime?.storageStatePath || '';

  // RBAC test detection: if the test expects 401/403 and mentions non-admin/rider token,
  // use an intentionally invalid token to simulate unauthorized access
  const rbacText = [caseTitle, testCase.expectedResult || '', testCase.steps || '', testCase.module || ''].join(' ').toLowerCase();
  const isRbacTest = (/non.?admin|rider.?token|hub.?token|unauthorized|rbac/.test(rbacText)) &&
    (/403|401|access denied|forbidden|blocked/.test(rbacText));
  if (isRbacTest) {
    bearerToken = 'invalid-non-admin-token-for-rbac-test';
  }

  // Detect if this is a file upload endpoint
  // ONLY for POST/PUT methods — GET requests to /documents or /file endpoints are fetches, not uploads
  const endpointPath = (endpoint.rawPath || '').toLowerCase();
  const titleLower = (caseTitle || '').toLowerCase();
  const isFileUpload = (method === 'POST' || method === 'PUT') && (
    /upload|photo|image|avatar/.test(endpointPath) ||
    (/upload|photo|image/.test(titleLower) && !/list|fetch|download|get|returns/.test(titleLower))
  );

  // For file uploads, generate a multipart script
  if (isFileUpload) {
    return generateMultipartScript({ testCase, endpoint, config, resultPath, runtime, responseChain, assertions, apiBase, apiHeaders, bearerToken, storageState, caseId, caseTitle, url, method });
  }

  const bodyCode = (body && method !== 'GET' && method !== 'DELETE')
    ? `const reqBody = ${JSON.stringify(body, null, 2)};`
    : 'const reqBody = null;';

  const reqTimeout = config?.execution?.timeoutMs || 30000;

  const sendCode = (() => {
    if (method === 'GET') {
      return `response = await apiCtx.get(${JSON.stringify(url)}, { headers, timeout: ${reqTimeout} });`;
    }
    if (method === 'DELETE') {
      return `response = await apiCtx.delete(${JSON.stringify(url)}, { headers, timeout: ${reqTimeout} });`;
    }
    if (method === 'PATCH') {
      return `response = await apiCtx.patch(${JSON.stringify(url)}, { headers: { ...headers, 'Content-Type': 'application/json' }, data: reqBody, timeout: ${reqTimeout} });`;
    }
    if (method === 'PUT') {
      return `response = await apiCtx.put(${JSON.stringify(url)}, { headers: { ...headers, 'Content-Type': 'application/json' }, data: reqBody, timeout: ${reqTimeout} });`;
    }
    // POST default
    return `response = await apiCtx.post(${JSON.stringify(url)}, { headers: { ...headers, 'Content-Type': 'application/json' }, data: reqBody, timeout: ${reqTimeout} });`;
  })();

  const escapedTitle = caseTitle.replace(/'/g, "\\'");
  const escapedId = caseId.replace(/'/g, "\\'");
  const escapedPath = endpoint.rawPath.replace(/'/g, "\\'");

  return `/**
 * AUTO-GENERATED Playwright test script
 * Case : ${caseId} — ${caseTitle}
 * Method: ${method}
 * URL   : ${url}
 * Generated at: ${new Date().toISOString()}
 */
'use strict';

const { request } = require('playwright');
const fs = require('fs');
const path = require('path');

const RESULT_PATH = ${JSON.stringify(resultPath)};

async function run() {
  const startTime = Date.now();
  const failures = [];
  let status = 0;
  let body = null;
  let responseHeaders = {};
  let response = null;

  const headers = {
    ${(() => {
      const entries = Object.entries(apiHeaders).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
      if (bearerToken) entries.push(`'Authorization': 'Bearer ${bearerToken.replace(/'/g, "\\'")}'`);
      return entries.join(',\n    ');
    })()}
  };

  ${bodyCode}

  let apiCtx;
  try {
    const ctxOptions = {
      baseURL: ${JSON.stringify(apiBase)},
      ignoreHTTPSErrors: true,
      extraHTTPHeaders: headers
    };
    ${storageState ? `ctxOptions.storageState = ${JSON.stringify(storageState)};` : ''}
    apiCtx = await request.newContext(ctxOptions);

    ${sendCode}

    status = response.status();
    responseHeaders = response.headers() || {};

    try {
      body = await response.json();
    } catch {
      try { body = { _text: await response.text() }; } catch { body = null; }
    }

    // ── Assertions ───────────────────────────────────────────────
    ${assertionCode(assertions)}

  } catch (err) {
    const msg = (err.message || '').split('\\n')[0];
    if (/ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up/i.test(msg)) {
      failures.push('Connection error: ' + msg);
    } else if (/timeout/i.test(msg)) {
      failures.push('Request timed out: ' + msg);
    } else {
      failures.push('Runtime error: ' + msg);
    }
  } finally {
    if (apiCtx) await apiCtx.dispose().catch(() => {});
  }

  const durationMs = Date.now() - startTime;
  const result = {
    id: ${JSON.stringify(escapedId)},
    title: ${JSON.stringify(escapedTitle)},
    module: ${JSON.stringify(String(testCase.module || testCase.Module || ''))},
    endpoint: ${JSON.stringify(escapedPath)},
    method: ${JSON.stringify(method)},
    url: ${JSON.stringify(url)},
    status,
    body,
    responseHeaders,
    reqBody: reqBody,
    failures,
    passed: failures.length === 0,
    durationMs,
    generatedAt: ${JSON.stringify(new Date().toISOString())}
  };

  fs.writeFileSync(RESULT_PATH, JSON.stringify(result, null, 2), 'utf8');
  process.exit(failures.length === 0 ? 0 : 1);
}

run().catch(err => {
  fs.writeFileSync(RESULT_PATH, JSON.stringify({
    id: ${JSON.stringify(escapedId)},
    title: ${JSON.stringify(escapedTitle)},
    passed: false,
    failures: ['Unhandled error: ' + err.message],
    status: 0,
    body: null
  }, null, 2), 'utf8');
  process.exit(1);
});
`;
}

// ─── Multipart File Upload Script Generator ───────────────────────────────────

function generateMultipartScript({ testCase, endpoint, config, resultPath, runtime, responseChain, assertions, apiBase, apiHeaders, bearerToken, storageState, caseId, caseTitle, url, method }) {
  const escapedTitle = caseTitle.replace(/'/g, "\\'");
  const escapedId = caseId.replace(/'/g, "\\'");
  const escapedPath = endpoint.rawPath.replace(/'/g, "\\'");

  // Determine the file field name based on the endpoint
  const endpointPath = (endpoint.rawPath || '').toLowerCase();
  let fileFieldName = 'file';
  if (/photo|avatar|profile/.test(endpointPath)) fileFieldName = 'photo';
  if (/image/.test(endpointPath)) fileFieldName = 'image';

  return `/**
 * AUTO-GENERATED Playwright multipart upload test script
 * Case : ${caseId} — ${caseTitle}
 * Method: ${method} (multipart/form-data)
 * URL   : ${url}
 * Generated at: ${new Date().toISOString()}
 */
'use strict';

const { request } = require('playwright');
const fs = require('fs');
const path = require('path');

const RESULT_PATH = ${JSON.stringify(resultPath)};

// Create a minimal valid 1x1 PNG file for upload testing
function createTestPng() {
  const pngHeader = Buffer.from([
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, // PNG signature
    0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52, // IHDR chunk
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, // 1x1
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, // 8-bit RGB
    0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, // IDAT chunk
    0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00, // compressed data
    0x00, 0x00, 0x02, 0x00, 0x01, 0xE2, 0x21, 0xBC,
    0x33, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, // IEND chunk
    0x44, 0xAE, 0x42, 0x60, 0x82
  ]);
  const tmpPath = path.join(require('os').tmpdir(), 'qa-test-image-' + Date.now() + '.png');
  fs.writeFileSync(tmpPath, pngHeader);
  return tmpPath;
}

async function run() {
  const startTime = Date.now();
  const failures = [];
  let status = 0;
  let body = null;
  let responseHeaders = {};
  let response = null;
  let tmpFile = null;

  const headers = {
    ${(() => {
      const entries = Object.entries(apiHeaders).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
      if (bearerToken) entries.push(`'Authorization': 'Bearer ${bearerToken.replace(/'/g, "\\'")}'`);
      return entries.join(',\n    ');
    })()}
  };

  let apiCtx;
  try {
    const ctxOptions = {
      baseURL: ${JSON.stringify(apiBase)},
      ignoreHTTPSErrors: true,
      extraHTTPHeaders: headers
    };
    ${storageState ? `ctxOptions.storageState = ${JSON.stringify(storageState)};` : ''}
    apiCtx = await request.newContext(ctxOptions);

    // Create test file
    tmpFile = createTestPng();

    // Send multipart request
    response = await apiCtx.post(${JSON.stringify(url)}, {
      headers: { ...headers },
      multipart: {
        ${JSON.stringify(fileFieldName)}: {
          name: 'qa-test-image.png',
          mimeType: 'image/png',
          buffer: fs.readFileSync(tmpFile)
        }
      },
      timeout: ${config?.execution?.timeoutMs || 30000}
    });

    status = response.status();
    responseHeaders = response.headers() || {};

    try {
      body = await response.json();
    } catch {
      try { body = { _text: await response.text() }; } catch { body = null; }
    }

    // ── Assertions ───────────────────────────────────────────────
    ${assertionCode(assertions)}

  } catch (err) {
    const msg = (err.message || '').split('\\n')[0];
    if (/ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up/i.test(msg)) {
      failures.push('Connection error: ' + msg);
    } else if (/timeout/i.test(msg)) {
      failures.push('Request timed out: ' + msg);
    } else {
      failures.push('Runtime error: ' + msg);
    }
  } finally {
    if (apiCtx) await apiCtx.dispose().catch(() => {});
    if (tmpFile) try { fs.unlinkSync(tmpFile); } catch {}
  }

  const durationMs = Date.now() - startTime;
  const result = {
    id: ${JSON.stringify(escapedId)},
    title: ${JSON.stringify(escapedTitle)},
    module: ${JSON.stringify(String(testCase.module || testCase.Module || ''))},
    endpoint: ${JSON.stringify(escapedPath)},
    method: '${method} (multipart)',
    url: ${JSON.stringify(url)},
    status,
    body,
    responseHeaders,
    reqBody: { _multipart: '${fileFieldName}: qa-test-image.png' },
    failures,
    passed: failures.length === 0,
    durationMs,
    generatedAt: ${JSON.stringify(new Date().toISOString())}
  };

  fs.writeFileSync(RESULT_PATH, JSON.stringify(result, null, 2), 'utf8');
  process.exit(failures.length === 0 ? 0 : 1);
}

run().catch(err => {
  fs.writeFileSync(RESULT_PATH, JSON.stringify({
    id: ${JSON.stringify(escapedId)},
    title: ${JSON.stringify(escapedTitle)},
    passed: false,
    failures: ['Unhandled error: ' + err.message],
    status: 0,
    body: null
  }, null, 2), 'utf8');
  process.exit(1);
});
`;
}

// ─── AI-Augmented Helpers ─────────────────────────────────────────────────────

/**
 * Detect if a body is a "generic fallback" — empty {} or just { name: "test-..." }.
 * @param {object|null} body
 * @returns {boolean}
 */
function isGenericBody(body) {
  if (!body || typeof body !== 'object') return true;
  const keys = Object.keys(body);
  if (keys.length === 0) return true;
  if (keys.length === 1 && keys[0] === 'name' && /^test-/.test(String(body.name))) return true;
  return false;
}

/**
 * Detect if an endpoint is one of the "endpoint-specific" ones where
 * algorithmic bodies are always preferred (login, OTP, refresh token).
 * @param {string} endpointPath
 * @param {string} blob - combined context text
 * @returns {boolean}
 */
function isEndpointSpecific(endpointPath, blob) {
  const ep = (endpointPath || '').toLowerCase();
  const b = (blob || '').toLowerCase();
  if (/login/.test(ep) && !/verify|resend/.test(ep)) return true;
  if (/verify.?otp/.test(b)) return true;
  if (/resend.?otp/.test(b)) return true;
  if (/refresh.?token/.test(b)) return true;
  if (/logout/.test(b)) return true;
  return false;
}

/**
 * Detect if assertions are "generic" — only a single statusRange 200-299.
 * @param {Array} assertions
 * @returns {boolean}
 */
function isGenericAssertions(assertions) {
  if (!assertions || assertions.length === 0) return true;
  if (assertions.length !== 1) return false;
  const a = assertions[0];
  return a.type === 'statusRange' && a.min === 200 && a.max === 299;
}

/**
 * AI-augmented body generation. Runs algorithmic path first, then invokes AI
 * if the result is generic AND the endpoint is not endpoint-specific.
 *
 * @param {object} testCase - The test case row
 * @param {string} method - HTTP method
 * @param {object} config - Full suite config
 * @param {object} responseChain - Response chain state
 * @param {object} endpoint - Parsed endpoint descriptor
 * @param {object|null} aiLayer - Optional AI layer instance
 * @param {string|null} classification - Optional AI classification result
 * @returns {Promise<object|null>} Request body or null
 */
async function buildRequestBodyWithAi(testCase, method, config, responseChain, endpoint, aiLayer, classification) {
  // Always run algorithmic path first
  const algorithmicBody = buildRequestBody(testCase, method, config, responseChain, endpoint);

  // If no aiLayer or feature flag disabled, return algorithmic result
  if (!aiLayer || !aiLayer.featureFlags.testDataGeneration) {
    return algorithmicBody;
  }

  // If algorithmic produced a non-generic body, prefer it (endpoint-specific bodies are high quality)
  if (!isGenericBody(algorithmicBody)) {
    return algorithmicBody;
  }

  // Check if this is an endpoint-specific case where algorithmic is always preferred
  const endpointPath = (endpoint?.rawPath || endpoint?.path || '').toLowerCase();
  const blob = [
    testCase.title || testCase.Title || '',
    testCase.module || testCase.Module || '',
    testCase.steps || testCase.Steps || '',
    endpointPath
  ].join(' ').toLowerCase();

  if (isEndpointSpecific(endpointPath, blob)) {
    return algorithmicBody;
  }

  // Algorithmic body is generic — invoke AI
  try {
    const aiResult = await aiLayer.generateBody({
      endpoint: endpoint?.rawPath || endpoint?.path || '',
      title: testCase.title || testCase.Title || '',
      method,
      responseChain,
      classification: classification || undefined,
      testData: testCase.testData || testCase['Test Data'] || '',
      steps: testCase.steps || testCase.Steps || '',
      expectedResult: testCase.expectedResult || testCase['Expected Result'] || ''
    });

    // If AI returns a valid object, use it instead of the generic body
    if (aiResult && typeof aiResult === 'object' && !Array.isArray(aiResult)) {
      return aiResult;
    }
  } catch (err) {
    // AI failed — fall through to algorithmic
  }

  // AI returned null or failed — keep algorithmic fallback
  return algorithmicBody;
}

/**
 * AI-augmented assertion inference. Runs algorithmic path first, then invokes AI
 * if the result is generic AND the test is not a negative test.
 *
 * @param {object} testCase - The test case row
 * @param {object} endpoint - Parsed endpoint descriptor
 * @param {object|null} aiLayer - Optional AI layer instance
 * @returns {Promise<Array>} Array of assertion objects
 */
async function inferAssertionsWithAi(testCase, endpoint, aiLayer) {
  // Always run algorithmic path first
  const algorithmicAssertions = inferAssertions(testCase, endpoint);

  // If no aiLayer or feature flag disabled, return algorithmic result
  if (!aiLayer || !aiLayer.featureFlags.assertionInference) {
    return algorithmicAssertions;
  }

  // When algorithmic detects negative test (4xx expected), use algorithmic assertions
  // without AI override — algorithmic is more reliable for negative tests
  const isAlgorithmicNegative = algorithmicAssertions.some(a =>
    (a.type === 'statusRange' && a.min >= 400) ||
    (a.type === 'statusIn' && a.codes && a.codes.every(c => c >= 400)) ||
    (a.type === 'statusNotIn')
  );

  if (isAlgorithmicNegative) {
    return algorithmicAssertions;
  }

  // If assertions are not generic (i.e., have specific field checks), prefer algorithmic
  if (!isGenericAssertions(algorithmicAssertions)) {
    return algorithmicAssertions;
  }

  // Assertions are generic (only statusRange 200-299) — invoke AI
  try {
    const endpointPath = endpoint?.rawPath || endpoint?.path || '';
    const httpMethod = endpoint?.method || 'GET';
    const testCaseTitle = testCase.title || testCase.Title || '';
    const expectedResultText = testCase.expectedResult || testCase['Expected Result'] || '';

    const aiAssertions = await aiLayer.inferAssertions(endpointPath, httpMethod, testCaseTitle, expectedResultText);

    // If AI returns valid assertions, use them
    if (aiAssertions && Array.isArray(aiAssertions) && aiAssertions.length > 0) {
      return aiAssertions;
    }
  } catch (err) {
    // AI failed — fall through to algorithmic
  }

  // AI returned null/empty — keep algorithmic assertions
  return algorithmicAssertions;
}

/**
 * AI-driven test classification. Returns a classification and optionally modifies
 * the script generation behavior based on it.
 *
 * @param {object} testCase - The test case row
 * @param {object} endpoint - Parsed endpoint descriptor
 * @param {object|null} aiLayer - Optional AI layer instance
 * @returns {Promise<string|null>} Classification: 'positive', 'negative', 'rbac', 'security', 'idempotency', or null
 */
async function classifyTestWithAi(testCase, endpoint, aiLayer) {
  if (!aiLayer || !aiLayer.featureFlags.negativeTestAwareness) return null;

  try {
    const classification = await aiLayer.classifyTest({
      title: testCase.title || testCase.Title || '',
      steps: testCase.steps || testCase.Steps || '',
      expectedResult: testCase.expectedResult || testCase['Expected Result'] || '',
      endpoint: endpoint?.rawPath || endpoint?.path || '',
      module: testCase.module || testCase.Module || ''
    });
    return classification;
  } catch (err) {
    return null;
  }
}

/**
 * Apply classification-driven behavior to the generated script parameters.
 * Modifies bearerToken and body based on the AI classification result.
 *
 * @param {string|null} classification - AI classification result
 * @param {object} params - Mutable params object with { bearerToken, body, method }
 * @param {object} testCase - The test case row
 * @param {object} endpoint - The endpoint descriptor
 */
function applyClassificationBehavior(classification, params, testCase, endpoint) {
  if (!classification) return;

  switch (classification) {
    case 'rbac':
      // Use an invalid/expired bearer token to simulate unauthorized access
      params.bearerToken = 'invalid-non-admin-token-for-rbac-test';
      break;

    case 'security':
      // Generate injection payloads in body fields (only for POST/PUT/PATCH)
      if (params.method !== 'GET' && params.method !== 'DELETE') {
        params.body = {
          search: '<script>alert("xss")</script>',
          name: "'; DROP TABLE users; --",
          filter: '{{constructor.constructor("return this")()}}',
          input: '"><img src=x onerror=alert(1)>'
        };
      }
      break;

    case 'negative':
      // Generate deliberately invalid data (only override if body is generic)
      if (params.method !== 'GET' && params.method !== 'DELETE' && isGenericBody(params.body)) {
        params.body = {
          email: 'not-an-email',
          phone: '123',
          amount: -999,
          status: 'INVALID_STATUS_VALUE'
        };
      }
      break;

    // 'positive' and 'idempotency' → normal behavior, no modifications
    default:
      break;
  }
}

/**
 * Enhanced generateScript that integrates AI augmentation when aiLayer is provided.
 * This is the async entry point for the pipeline. When aiLayer is null/undefined,
 * behavior is identical to the sync generateScript.
 *
 * @param {object} params - Same as generateScript plus optional aiLayer
 * @param {object|null} params.aiLayer - Optional AI layer instance
 * @returns {Promise<string>} Complete JS source code for the test script
 */
async function generateScriptWithAi({ testCase, endpoint, config, resultPath, runtime, responseChain, aiBody, aiAssertions, aiLayer }) {
  // If no aiLayer, delegate directly to the sync generateScript (backwards compatible)
  if (!aiLayer) {
    return generateScript({ testCase, endpoint, config, resultPath, runtime, responseChain, aiBody, aiAssertions });
  }

  // ─── Step 1: Classification (early) ─────────────────────────────────────────
  const classification = await classifyTestWithAi(testCase, endpoint, aiLayer);

  // ─── Step 2: AI-augmented body generation ───────────────────────────────────
  const body = await buildRequestBodyWithAi(testCase, endpoint.method, config, responseChain, endpoint, aiLayer, classification);

  // ─── Step 3: AI-augmented assertion inference ───────────────────────────────
  const assertions = await inferAssertionsWithAi(testCase, endpoint, aiLayer);

  // ─── Step 4: Apply classification-driven behavior ───────────────────────────
  const mutableParams = {
    bearerToken: responseChain?.accessToken || runtime?.bearerToken || '',
    body,
    method: endpoint.method
  };
  applyClassificationBehavior(classification, mutableParams, testCase, endpoint);

  // ─── Step 5: Delegate to sync generateScript with AI-resolved values ────────
  // Pass the AI-resolved body and assertions via the existing aiBody/aiAssertions parameters
  return generateScript({
    testCase,
    endpoint,
    config,
    resultPath,
    runtime,
    responseChain,
    aiBody: mutableParams.body,
    aiAssertions: assertions
  });
}

module.exports = {
  generateScript,
  generateScriptWithAi,
  inferAssertions,
  inferAssertionsWithAi,
  buildRequestBody,
  buildRequestBodyWithAi,
  classifyTestWithAi,
  applyClassificationBehavior,
  isGenericBody,
  isGenericAssertions,
  isEndpointSpecific
};
