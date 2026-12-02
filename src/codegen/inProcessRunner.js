/**
 * inProcessRunner.js
 * ──────────────────
 * Executes test scripts in-process using a shared Playwright APIRequestContext.
 * Eliminates the overhead of spawning a fresh Node.js process per endpoint.
 *
 * Fallback: if in-process execution fails catastrophically, falls back to
 * the child process runner (scriptRunner.js).
 */

'use strict';

const { request } = require('playwright');
const { info } = require('../utils/logger');

let sharedContext = null;
let contextConfig = null;

/**
 * Get or create a shared Playwright APIRequestContext.
 * Reuses the same context across all endpoints in a run for performance.
 */
async function getOrCreateContext({ apiBase, headers, storageState }) {
  const configKey = `${apiBase}|${JSON.stringify(headers)}|${storageState || ''}`;

  if (sharedContext && contextConfig === configKey) {
    return sharedContext;
  }

  // Dispose old context if config changed
  if (sharedContext) {
    try { await sharedContext.dispose(); } catch {}
  }

  const ctxOptions = {
    baseURL: apiBase,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: headers
  };
  if (storageState) {
    ctxOptions.storageState = storageState;
  }

  sharedContext = await request.newContext(ctxOptions);
  contextConfig = configKey;
  return sharedContext;
}

/**
 * Execute a single API test in-process (no child process spawning).
 *
 * @param {object} opts
 * @param {string} opts.method - HTTP method
 * @param {string} opts.url - Full URL to call
 * @param {object|null} opts.reqBody - Request body (null for GET/DELETE)
 * @param {object} opts.headers - Request headers
 * @param {string} opts.apiBase - Base URL for the API context
 * @param {string} [opts.storageState] - Path to storage state JSON
 * @param {Array} opts.assertions - Assertion rules to check
 * @param {number} [opts.timeoutMs=30000] - Request timeout
 * @param {string} opts.caseId - Test case ID (for logging)
 * @returns {Promise<{result: object, exitCode: number, killed: boolean}>}
 */
async function runInProcess({ method, url, reqBody, headers, apiBase, storageState, assertions, timeoutMs = 45000, caseId }) {
  const startTime = Date.now();
  const failures = [];
  let status = 0;
  let body = null;
  let responseHeaders = {};
  let killed = false;

  try {
    const apiCtx = await getOrCreateContext({ apiBase, headers, storageState });

    // Set up timeout
    const timeoutPromise = new Promise((_, reject) => {
      setTimeout(() => {
        killed = true;
        reject(new Error(`Timeout after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    // Execute request
    const requestPromise = (async () => {
      let response;
      const reqOptions = { headers, timeout: timeoutMs };

      switch (method) {
        case 'GET':
          response = await apiCtx.get(url, reqOptions);
          break;
        case 'DELETE':
          response = await apiCtx.delete(url, reqOptions);
          break;
        case 'POST':
          response = await apiCtx.post(url, { ...reqOptions, headers: { ...headers, 'Content-Type': 'application/json' }, data: reqBody });
          break;
        case 'PATCH':
          response = await apiCtx.patch(url, { ...reqOptions, headers: { ...headers, 'Content-Type': 'application/json' }, data: reqBody });
          break;
        case 'PUT':
          response = await apiCtx.put(url, { ...reqOptions, headers: { ...headers, 'Content-Type': 'application/json' }, data: reqBody });
          break;
        default:
          response = await apiCtx.get(url, reqOptions);
      }

      return response;
    })();

    const response = await Promise.race([requestPromise, timeoutPromise]);

    status = response.status();
    responseHeaders = response.headers() || {};

    try {
      body = await response.json();
    } catch {
      try { body = { _text: await response.text() }; } catch { body = null; }
    }

    // Run assertions
    for (const a of assertions) {
      switch (a.type) {
        case 'statusRange':
          if (status < a.min || status > a.max) {
            failures.push(`Expected HTTP ${a.min}\u2013${a.max}, got ${status}`);
          }
          break;
        case 'statusIn':
          if (!(a.codes || a.values || []).includes(status)) {
            const codes = a.codes || a.values || [];
            failures.push(`Expected HTTP ${codes.join(' or ')}, got ${status}`);
          }
          break;
        case 'statusNotIn':
          if ((a.codes || []).includes(status)) {
            failures.push(`Got unexpected HTTP ${status}`);
          }
          break;
        case 'bodyContainsJwt': {
          const jwt = findJwt(body, 5);
          if (!jwt) failures.push('Expected a JWT token (eyJ...) somewhere in response body');
          break;
        }
        case 'hasBody':
          if (!body || (typeof body === 'object' && Object.keys(body).length === 0)) {
            failures.push('Expected non-empty response body');
          }
          break;
        case 'bodyContains':
          if (!JSON.stringify(body || {}).toLowerCase().includes((a.text || '').toLowerCase())) {
            failures.push(`Expected response body to contain: ${a.text}`);
          }
          break;
      }
    }

  } catch (err) {
    const msg = (err.message || '').split('\n')[0];
    if (/ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up/i.test(msg)) {
      failures.push('Connection error: ' + msg);
    } else if (/timeout/i.test(msg)) {
      failures.push('Request timed out: ' + msg);
      killed = true;
    } else {
      failures.push('Runtime error: ' + msg);
    }
  }

  const durationMs = Date.now() - startTime;

  return {
    exitCode: failures.length === 0 ? 0 : 1,
    killed,
    result: {
      id: caseId,
      status,
      body,
      responseHeaders,
      reqBody,
      failures,
      passed: failures.length === 0,
      durationMs
    }
  };
}

/**
 * Dispose the shared context at the end of a run.
 */
async function disposeSharedContext() {
  if (sharedContext) {
    try { await sharedContext.dispose(); } catch {}
    sharedContext = null;
    contextConfig = null;
  }
}

/**
 * Recursively search for a JWT in an object.
 */
function findJwt(obj, depth) {
  if (!obj || typeof obj !== 'object' || depth <= 0) return null;
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && v.startsWith('eyJ') && v.length > 40 && (v.match(/\./g) || []).length >= 2) return v;
    if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
      const f = findJwt(v, depth - 1);
      if (f) return f;
    }
  }
  return null;
}

module.exports = { runInProcess, disposeSharedContext };
