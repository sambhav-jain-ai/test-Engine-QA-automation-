/**
 * adaptiveRetry.js — Error-Guided Payload Correction
 * ────────────────────────────────────────────────────
 * When a test fails with a 400/422 validation error, this module reads the
 * error message from the API response and attempts to correct the request
 * payload automatically, then retries once.
 *
 * This mimics what a human tester would do:
 *   1. Send request → get "Registration number must match format X"
 *   2. Fix the payload to match the required format
 *   3. Retry
 *
 * RULES:
 *   - Only retries on 400/422 (validation errors)
 *   - Only retries ONCE (no infinite loops)
 *   - Only modifies the request body, never the URL or method
 *   - Never deletes data
 */

'use strict';

const { info } = require('../utils/logger');

/**
 * Analyze an API error response and attempt to fix the request body.
 *
 * @param {object} opts
 * @param {number} opts.status - HTTP status code from first attempt
 * @param {object} opts.responseBody - Parsed response body from API
 * @param {object} opts.requestBody - The body that was sent
 * @param {string} opts.endpointPath - The endpoint path
 * @param {string} opts.method - HTTP method
 * @param {object} opts.config - Full config (for fixtures)
 * @param {function} [opts.onLog] - Log callback
 * @returns {{ correctedBody: object|null, reason: string }}
 */
function analyzeAndCorrect({ status, responseBody, requestBody, endpointPath, method, config, onLog }) {
  const log = (line) => { info(line); onLog?.(line); };

  // Only attempt on 400/422 validation errors
  if (status !== 400 && status !== 422) {
    return { correctedBody: null, reason: 'Not a validation error' };
  }

  const message = (responseBody?.message || '').toLowerCase();
  const errors = responseBody?.errors || [];
  const body = { ...(requestBody || {}) };
  let corrected = false;
  const fixes = [];

  // ── Pattern: field format validation ────────────────────────────────────
  // API returned a message indicating a field needs a specific format.
  // Try to extract the field name and generate a value matching the hinted format.
  const formatMatch = message.match(/(\w[\w\s]*?)\s*(?:must\s+)?(?:match|follow|conform|format)[:\s]*([\w\-{}\[\]\/]+)/i);
  if (formatMatch) {
    const fieldName = formatMatch[1].replace(/\s+/g, '').toLowerCase();
    const matchingKey = Object.keys(body).find(k => k.toLowerCase() === fieldName) || formatMatch[1].replace(/\s+/g, '');
    body[matchingKey] = `QA-TEST-${Date.now().toString().slice(-6)}`;
    corrected = true;
    fixes.push(`Fixed format for field: ${matchingKey}`);
  }

  // ── Pattern: field-level errors array ───────────────────────────────────
  if (errors.length > 0) {
    for (const err of errors) {
      const field = err.field || err.path || '';
      const msg = (err.message || '').toLowerCase();

      // Required field that's missing
      if (/required/i.test(msg) && field && !(field in body)) {
        const value = guessFieldValue(field, config);
        if (value !== null) {
          body[field] = value;
          corrected = true;
          fixes.push(`Added required field: ${field}`);
        }
      }

      // Format error on existing field
      if (/format|pattern|match/i.test(msg) && field in body) {
        const newVal = guessFieldValue(field, config);
        if (newVal !== null) {
          body[field] = newVal;
          corrected = true;
          fixes.push(`Fixed format for: ${field}`);
        }
      }
    }
  }

  // ── Pattern: single message about required field ─────────────────────────
  if (!corrected) {
    const requiredMatch = message.match(/(\w+)\s+is\s+required/i);
    if (requiredMatch) {
      const field = requiredMatch[1];
      if (!(field in body)) {
        const value = guessFieldValue(field, config);
        if (value !== null) {
          body[field] = value;
          corrected = true;
          fixes.push(`Added required field from message: ${field}`);
        }
      }
    }
  }

  // ── Pattern: "Invalid action" ─────────────────────────────────────────────
  if (/invalid action/i.test(message)) {
    if (body.action === 'complete') {
      body.action = 'cancel';
      body.remark = 'QA test cancellation';
      corrected = true;
      fixes.push('Changed action from complete to cancel');
    } else if (body.action === 'cancel') {
      body.action = 'extend';
      corrected = true;
      fixes.push('Changed action to extend');
    } else if (!body.action) {
      body.action = 'update';
      body.remark = 'QA test update';
      corrected = true;
      fixes.push('Added action field');
    }
  }

  // ── Pattern: "must be a 6-digit code" ──────────────────────────────────────
  if (/6.?digit/i.test(message) && body.otp) {
    body.otp = '123456';
    corrected = true;
    fixes.push('Fixed OTP to 6 digits');
  }

  if (corrected) {
    log(`[ADAPTIVE]   Corrections: ${fixes.join(', ')}`);
    return { correctedBody: body, reason: fixes.join('; ') };
  }

  return { correctedBody: null, reason: `Could not auto-fix: ${message}` };
}

/**
 * Guess a reasonable value for a required field based on its name.
 */
function guessFieldValue(fieldName, config) {
  const field = fieldName.toLowerCase();
  const fixtures = config?.suites?.fixtures || {};

  // Generic field patterns — works for any application
  if (/email/i.test(field)) return `qa-test-${Date.now()}@test.com`;
  if (/phone|mobile/i.test(field)) return '+10005550100';
  if (/model/i.test(field)) return fixtures.modelId || 'Standard';
  if (/hub|location/i.test(field)) return fixtures.hubId || null;
  if (/color|colour/i.test(field)) return 'Blue';
  if (/type|category/i.test(field)) return 'STANDARD';
  if (/status|state/i.test(field)) return 'ACTIVE';
  if (/label|name|title/i.test(field)) return `QA-Test-${Date.now().toString().slice(-4)}`;
  if (/description|desc/i.test(field)) return 'Created by QA automation';
  if (/code/i.test(field)) return `QA-${Date.now().toString().slice(-5)}`;
  if (/amount|price|rate/i.test(field)) return 10;
  if (/percentage|percent/i.test(field)) return 18;
  if (/priority/i.test(field)) return 'MEDIUM';
  if (/severity/i.test(field)) return 'LOW';
  if (/number|registration|serial/i.test(field)) return `QA-${Date.now().toString().slice(-8)}`;
  if (/url|link|website/i.test(field)) return 'https://example.com';
  if (/date|time/i.test(field)) return new Date().toISOString();
  if (/password|secret/i.test(field)) return 'Test@12345';

  // Try to resolve from fixtures by matching field name to fixture keys
  const fixtureKey = Object.keys(fixtures).find(k =>
    k.toLowerCase().includes(field.replace('id', '').replace(/\s/g, ''))
  );
  if (fixtureKey) return fixtures[fixtureKey];

  // Generic fallback for string fields
  if (/id$/i.test(field)) return null; // Don't guess IDs
  return `qa-test-value`;
}

module.exports = { analyzeAndCorrect, guessFieldValue };
