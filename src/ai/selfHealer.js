/**
 * selfHealer.js — Self-Healing Test Retry
 * ─────────────────────────────────────────
 * When a test fails with 404 (not found) or 400/422 (validation),
 * this module analyzes the error and attempts one corrected retry.
 *
 * CRITICAL RULES:
 * - Maximum ONE retry per endpoint per test case
 * - Never retries 5xx errors, timeouts, or network failures
 * - Never performs DELETE operations
 */

'use strict';

const { info } = require('../utils/logger');

/**
 * Attempt to heal a failed test result.
 *
 * @param {object} opts
 * @param {object} opts.sub - The failed sub-result { status, body, endpoint, method, url, failures }
 * @param {object} opts.testCase - The test case row
 * @param {object} opts.config - Full suite config
 * @param {object} opts.fixtures - Discovered fixture map
 * @param {string} opts.bearerToken - Auth token
 * @param {object} opts.aiLayer - AI layer instance (may be null/disabled)
 * @param {function} opts.onLog - Log callback
 * @returns {Promise<{healed: boolean, retryResult: object|null, reason: string}>}
 */
async function attemptHeal({ sub, testCase, config, fixtures, bearerToken, aiLayer, onLog }) {
  const log = (line) => { info(line); onLog?.(line); };
  const status = sub.status;
  const body = sub.body;

  // Only heal 404 and 400/422 — never 5xx or network errors
  if (status >= 500 || status === 0) {
    return { healed: false, retryResult: null, reason: 'Not healable (5xx or network error)' };
  }

  if (status === 404 && is404NotFound(body)) {
    log(`[HEAL] ${testCase.id || testCase.ID}: 404 not found — attempting fixture correction`);
    return await heal404({ sub, testCase, config, fixtures, bearerToken, log });
  }

  if ((status === 400 || status === 422) && hasValidationErrors(body)) {
    log(`[HEAL] ${testCase.id || testCase.ID}: ${status} validation error — attempting body correction`);
    return await heal400({ sub, testCase, config, bearerToken, aiLayer, body, log });
  }

  return { healed: false, retryResult: null, reason: 'Not a healable error pattern' };
}

/**
 * Heal a 404 by finding a real entity ID and retrying.
 */
async function heal404({ sub, testCase, config, fixtures, bearerToken, log }) {
  const apiBase = (config?.suites?.api?.baseUrl || '').replace(/\/$/, '');
  const endpoint = sub.endpoint || '';

  // Find which path parameter was wrong
  const paramMatch = endpoint.match(/\{([^}]+)\}/);
  if (!paramMatch) {
    return { healed: false, retryResult: null, reason: 'No path parameter to fix' };
  }

  const paramName = paramMatch[1].toLowerCase();

  // Try to get a real ID from fixtures
  const fixtureKey = Object.keys(fixtures).find(k =>
    k.toLowerCase().includes(paramName.replace('id', '').replace('orcode', ''))
  );
  const realId = fixtureKey ? fixtures[fixtureKey] : null;

  if (!realId || realId === '1') {
    // Try a list endpoint call to discover an ID
    const listPath = guessListPath(endpoint);
    if (listPath) {
      const discovered = await fetchFirstId(apiBase, listPath, bearerToken);
      if (discovered) {
        return await retryWithId(sub, discovered, apiBase, bearerToken, log);
      }
    }
    return { healed: false, retryResult: null, reason: 'Could not discover a valid ID' };
  }

  return await retryWithId(sub, realId, apiBase, bearerToken, log);
}

/**
 * Heal a 400/422 by using AI to fix the request body.
 */
async function heal400({ sub, testCase, config, bearerToken, aiLayer, body, log }) {
  const errors = extractValidationErrors(body);
  if (!errors.length) {
    return { healed: false, retryResult: null, reason: 'Could not parse validation errors' };
  }

  log(`[HEAL]   Missing/invalid fields: ${errors.map(e => e.field).join(', ')}`);

  // Build a corrected body by adding the missing fields
  let correctedBody = { ...(sub.reqBody || {}) };

  for (const err of errors) {
    if (!correctedBody[err.field]) {
      correctedBody[err.field] = guessFieldValue(err.field, err.message);
    }
  }

  // If AI is available, ask it for a better body
  if (aiLayer?.enabled) {
    const aiBody = await aiLayer.generateBody({
      endpoint: sub.endpoint,
      title: testCase.title || testCase.Title || '',
      method: sub.method,
      responseChain: {},
      classification: null,
      testData: `Fix these validation errors: ${JSON.stringify(errors)}`
    });
    if (aiBody) correctedBody = aiBody;
  }

  // Retry with corrected body
  const apiBase = (config?.suites?.api?.baseUrl || '').replace(/\/$/, '');
  return await retryWithBody(sub, correctedBody, apiBase, bearerToken, log);
}

// ─── Retry executors ──────────────────────────────────────────────────────────

async function retryWithId(sub, newId, apiBase, bearerToken, log) {
  // Replace the last path segment that looks like an ID with the new one
  const originalUrl = sub.url;
  const correctedUrl = originalUrl.replace(/\/([^/]+)$/, `/${newId}`);

  if (correctedUrl === originalUrl) {
    // Try replacing the ID in the middle of the path
    const parts = originalUrl.split('/');
    for (let i = parts.length - 1; i >= 0; i--) {
      if (/^[0-9]+$/.test(parts[i]) || parts[i] === '1') {
        parts[i] = newId;
        break;
      }
    }
    return await executeRetry(sub, parts.join('/'), sub.reqBody, bearerToken, log);
  }

  return await executeRetry(sub, correctedUrl, sub.reqBody, bearerToken, log);
}

async function retryWithBody(sub, newBody, apiBase, bearerToken, log) {
  return await executeRetry(sub, sub.url, newBody, bearerToken, log);
}

async function executeRetry(sub, url, body, bearerToken, log) {
  const method = sub.method;
  log(`[HEAL]   Retrying: ${method} ${url}`);

  try {
    const headers = {
      'Accept': 'application/json',
      'Authorization': `Bearer ${bearerToken}`
    };
    if (body && method !== 'GET' && method !== 'DELETE') {
      headers['Content-Type'] = 'application/json';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);

    const resp = await fetch(url, {
      method,
      headers,
      body: (body && method !== 'GET' && method !== 'DELETE') ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });

    clearTimeout(timer);

    const respBody = await resp.json().catch(() => null);
    const status = resp.status;
    const passed = status >= 200 && status < 300;

    if (passed) {
      log(`[HEAL]   ✓ Retry succeeded (HTTP ${status})`);
      return {
        healed: true,
        retryResult: { status, body: respBody, url, method, passed: true, failures: [] },
        reason: 'Healed successfully'
      };
    } else {
      log(`[HEAL]   ✗ Retry also failed (HTTP ${status})`);
      return {
        healed: false,
        retryResult: { status, body: respBody, url, method, passed: false, failures: [`Retry failed: HTTP ${status}`] },
        reason: `Retry returned HTTP ${status}`
      };
    }
  } catch (err) {
    log(`[HEAL]   ✗ Retry error: ${err.message}`);
    return { healed: false, retryResult: null, reason: err.message };
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function is404NotFound(body) {
  if (!body || typeof body !== 'object') return false;
  const msg = (body.message || '').toLowerCase();
  return msg.includes('not found') || msg.includes('does not exist');
}

function hasValidationErrors(body) {
  if (!body || typeof body !== 'object') return false;
  return !!(body.errors?.length || body.error?.details || (body.message && /required|invalid|missing/i.test(body.message)));
}

function extractValidationErrors(body) {
  const errors = [];
  if (body.errors && Array.isArray(body.errors)) {
    body.errors.forEach(e => errors.push({ field: e.field || e.param || 'unknown', message: e.message || '' }));
  } else if (body.message && /required/i.test(body.message)) {
    // "registrationNumber is required" pattern
    const fieldMatch = body.message.match(/^(\w+)\s+is\s+required/i);
    if (fieldMatch) errors.push({ field: fieldMatch[1], message: body.message });
  }
  return errors;
}

function guessListPath(endpointPath) {
  // /api/core/admin/bookings/{id}/timeline → /api/core/admin/bookings
  const parts = endpointPath.split('/');
  const paramIdx = parts.findIndex(p => p.startsWith('{'));
  if (paramIdx > 0) {
    return parts.slice(0, paramIdx).join('/');
  }
  return null;
}

async function fetchFirstId(apiBase, listPath, bearerToken) {
  try {
    const url = `${apiBase}${listPath}?page=1&pageSize=1&limit=1`;
    const resp = await fetch(url, {
      method: 'GET',
      headers: { 'Accept': 'application/json', 'Authorization': `Bearer ${bearerToken}` }
    });
    if (!resp.ok) return null;
    const body = await resp.json();
    const items = body.data?.items || body.data || body.items || body;
    if (Array.isArray(items) && items.length > 0) {
      return String(items[0].id || items[0]._id || items[0].uuid || items[0].code || '');
    }
  } catch {}
  return null;
}

function guessFieldValue(field, message) {
  const f = field.toLowerCase();
  if (f.includes('email')) return `test-${Date.now()}@example.com`;
  if (f.includes('phone') || f.includes('mobile')) return '+919999999999';
  if (f.includes('name') || f.includes('label')) return `Test ${field} ${Date.now()}`;
  if (f.includes('number') || f.includes('registration')) return `TEST-${Date.now()}`;
  if (f.includes('color') || f.includes('colour')) return 'Black';
  if (f.includes('model')) return 'Test Model';
  if (f.includes('hub') || f.includes('station')) return '1';
  if (f.includes('password')) return 'Test@12345';
  if (f.includes('url') || f.includes('link')) return 'https://example.com';
  if (f.includes('date') || f.includes('time')) return new Date().toISOString();
  if (f.includes('amount') || f.includes('price') || f.includes('rate')) return 100;
  if (f.includes('id')) return '1';
  return `test-${field}`;
}

module.exports = { attemptHeal };
