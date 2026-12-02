/**
 * confidenceGate.js — Confidence-Gated AI Dispatch
 * ──────────────────────────────────────────────────
 * Evaluates whether algorithmic output is trustworthy or requires AI augmentation.
 * Returns a confidence score (0.0–1.0) and a recommendation on whether to invoke AI.
 *
 * Scoring philosophy: generic/fallback outputs score low (AI should help),
 * specific/resolved outputs score high (algorithmic path is sufficient).
 */

'use strict';

/**
 * @typedef {object} ConfidenceResult
 * @property {number} score - 0.0 to 1.0 confidence score
 * @property {string} reason - Human-readable explanation of the score
 * @property {boolean} shouldInvokeAi - Whether AI should be called
 */

/**
 * Compute a confidence score for an algorithmic output.
 *
 * @param {object} algorithmicOutput - The output from the algorithmic path.
 *   Must have a `type` field: 'method' | 'body' | 'assertions' | 'pathParams'
 *   Plus type-specific fields describing the output quality.
 * @param {object} context - Test case context (title, steps, endpoint, etc.)
 * @param {number} [threshold=0.6] - Configurable threshold below which AI is invoked
 * @returns {ConfidenceResult}
 */
function computeConfidence(algorithmicOutput, context, threshold = 0.6) {
  if (!algorithmicOutput || typeof algorithmicOutput !== 'object') {
    return { score: 0.0, reason: 'No algorithmic output provided', shouldInvokeAi: true };
  }

  const type = algorithmicOutput.type;
  let score;
  let reason;

  switch (type) {
    case 'method':
      ({ score, reason } = scoreMethod(algorithmicOutput, context));
      break;
    case 'body':
      ({ score, reason } = scoreBody(algorithmicOutput, context));
      break;
    case 'assertions':
      ({ score, reason } = scoreAssertions(algorithmicOutput, context));
      break;
    case 'pathParams':
      ({ score, reason } = scorePathParams(algorithmicOutput, context));
      break;
    default:
      score = 0.5;
      reason = `Unknown output type: ${type || 'undefined'}`;
      break;
  }

  // Clamp score to [0.0, 1.0]
  score = Math.max(0.0, Math.min(1.0, score));

  return {
    score,
    reason,
    shouldInvokeAi: score < threshold
  };
}

/**
 * Score HTTP method inference output.
 *
 * - Default GET without matches → 0.2 (low confidence — likely wrong)
 * - Conflicting hints (multiple methods matched) → 0.4
 * - Single clear match (path rule or single keyword) → 0.9
 */
function scoreMethod(output, _context) {
  const { value, matchType, conflicting } = output;

  // Conflicting hints — multiple method indicators disagree
  if (conflicting) {
    return { score: 0.4, reason: `Conflicting method hints detected; resolved to ${value || 'GET'}` };
  }

  // Default GET fallthrough — no rules matched
  if (matchType === 'default' || matchType === 'fallback') {
    return { score: 0.2, reason: 'Defaulted to GET without matching any method rule' };
  }

  // Single clear match from path rules or keywords
  if (matchType === 'pathRule' || matchType === 'single') {
    return { score: 0.9, reason: `Single clear match: ${value} via ${matchType}` };
  }

  // Keyword match (less certain than path rule but still decent)
  if (matchType === 'keyword') {
    return { score: 0.75, reason: `Keyword match resolved to ${value}` };
  }

  // Unknown match type — moderate confidence
  return { score: 0.5, reason: `Method ${value || 'unknown'} with unrecognized match type` };
}

/**
 * Score request body generation output.
 *
 * - Empty object {} → 0.1 (very low — almost certainly needs AI)
 * - Generic { name: "test-..." } → 0.3 (generic fallback)
 * - Endpoint-specific body (login creds, OTP, refresh token) → 0.95
 * - Other non-empty bodies with some specificity → moderate score
 */
function scoreBody(output, _context) {
  const { value, isEmpty, isGeneric, isEndpointSpecific } = output;

  // Endpoint-specific body (login, OTP verify, refresh token, etc.)
  if (isEndpointSpecific) {
    return { score: 0.95, reason: 'Endpoint-specific body generated (login/OTP/refresh/etc.)' };
  }

  // Empty body {}
  if (isEmpty || (value && typeof value === 'object' && Object.keys(value).length === 0)) {
    return { score: 0.1, reason: 'Empty body {} — no useful fields generated' };
  }

  // Generic fallback body: { name: "test-..." }
  if (isGeneric || isGenericBody(value)) {
    return { score: 0.3, reason: 'Generic fallback body (e.g. { name: "test-..." })' };
  }

  // Non-empty, non-generic body — has resource-specific fields
  if (value && typeof value === 'object' && Object.keys(value).length > 0) {
    return { score: 0.8, reason: 'Body contains resource-specific fields' };
  }

  return { score: 0.3, reason: 'Body quality could not be determined' };
}

/**
 * Score assertion inference output.
 *
 * - Only statusRange 200-299 → 0.3 (too generic, validates nothing specific)
 * - Has specific field checks → 0.85
 * - Mixed (some generic + some specific) → weighted score
 */
function scoreAssertions(output, _context) {
  const { value, hasOnlyStatusRange, hasSpecificFields } = output;

  // Has specific field checks (response body fields, exact values, etc.)
  if (hasSpecificFields) {
    return { score: 0.85, reason: 'Assertions include specific response field checks' };
  }

  // Only generic statusRange check
  if (hasOnlyStatusRange) {
    return { score: 0.3, reason: 'Only generic statusRange 200-299 assertion — validates nothing specific' };
  }

  // Evaluate from the value array if flags not provided
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return { score: 0.2, reason: 'No assertions generated' };
    }

    const hasSpecific = value.some(a =>
      a.type === 'fieldCheck' || a.type === 'bodyContains' ||
      a.field || a.expected !== undefined
    );
    const hasGenericOnly = value.every(a =>
      a.type === 'statusRange' || a.type === 'statusCode'
    );

    if (hasSpecific) {
      return { score: 0.85, reason: 'Assertions include specific response field checks' };
    }
    if (hasGenericOnly) {
      return { score: 0.3, reason: 'Only status-based assertions — no field-level checks' };
    }
  }

  return { score: 0.5, reason: 'Assertion quality could not be fully determined' };
}

/**
 * Score path parameter resolution output.
 *
 * - Resolved to "1" fallback → 0.1 (almost certainly wrong)
 * - Resolved from fixtures or response chain → 0.9
 * - Resolved from test data → 0.9
 */
function scorePathParams(output, _context) {
  const { value, resolvedFrom, isFallback } = output;

  // Explicit fallback flag or resolved to "1"
  if (isFallback || value === '1' || value === 1) {
    return { score: 0.1, reason: 'Path param resolved to fallback value "1" — likely not a real entity ID' };
  }

  // Resolved from a reliable source
  if (resolvedFrom === 'fixtures' || resolvedFrom === 'chain' || resolvedFrom === 'responseChain') {
    return { score: 0.9, reason: `Path param resolved from ${resolvedFrom}` };
  }

  if (resolvedFrom === 'testData') {
    return { score: 0.9, reason: 'Path param resolved from test data (user-provided)' };
  }

  // Has a value that's not "1" but source unknown
  if (value && value !== '1' && String(value).length > 1) {
    return { score: 0.7, reason: 'Path param has a non-default value but source is uncertain' };
  }

  return { score: 0.2, reason: 'Path param resolution quality unclear' };
}

/**
 * Detect generic fallback body patterns.
 * A body is "generic" if it only contains a `name` field with a "test-..." value pattern
 * or is otherwise trivially placeholder content.
 */
function isGenericBody(body) {
  if (!body || typeof body !== 'object') return false;

  const keys = Object.keys(body);

  // Single key `name` with test-prefixed value
  if (keys.length === 1 && keys[0] === 'name') {
    const val = String(body.name || '');
    if (/^test-/i.test(val)) return true;
  }

  // All values are test-prefixed or placeholder patterns
  if (keys.length <= 2) {
    const allGeneric = Object.values(body).every(v => {
      const s = String(v || '');
      return /^test-/i.test(s) || /^placeholder/i.test(s) || s === '';
    });
    if (allGeneric) return true;
  }

  return false;
}

module.exports = { computeConfidence };
