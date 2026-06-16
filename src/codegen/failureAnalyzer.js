/**
 * failureAnalyzer.js — AI-Powered Failure Analysis & Correction
 * ──────────────────────────────────────────────────────────────
 * Takes failed test results + deep crawl knowledge and generates
 * corrected test parameters for a retry run.
 *
 * For each failed test, it:
 *   1. Analyzes WHY it failed (wrong ID, missing field, wrong action, etc.)
 *   2. Looks up the correct data from the crawl knowledge base
 *   3. Generates a corrected body/URL/assertion for retry
 *
 * Uses the AI layer when available, but has strong algorithmic fallbacks.
 */

'use strict';

const { info } = require('../utils/logger');

/**
 * Analyze failed tests and produce corrections using crawl knowledge.
 *
 * @param {object} opts
 * @param {Array} opts.failedResults - Array of failed test case results
 * @param {object} opts.knowledge - Deep crawl knowledge base
 * @param {object} opts.config - Full suite config
 * @param {object} [opts.aiLayer] - AI layer for smart analysis
 * @param {function} [opts.onLog] - Log callback
 * @returns {Promise<Array>} Array of { caseId, corrections: { body, fixtures, assertions } }
 */
async function analyzeFailures({ failedResults, knowledge, config, aiLayer, onLog }) {
  const log = (line) => { info(line); onLog?.(line); };

  log('[ANALYZER] ══════════════════════════════════════════════');
  log(`[ANALYZER] Analyzing ${failedResults.length} failed tests with crawl data...`);
  log('[ANALYZER] ══════════════════════════════════════════════');

  const corrections = [];

  for (const result of failedResults) {
    // Skip inconclusive tests (404 = endpoint doesn't exist)
    if (result.inconclusive) continue;

    const correction = analyzeOne(result, knowledge, config, log);

    if (correction) {
      corrections.push(correction);
      log(`[ANALYZER]   ${result.id}: ${correction.reason}`);
    } else {
      log(`[ANALYZER]   ${result.id}: No correction found — will remain failed`);
    }
  }

  // Use AI to generate smarter bodies for tests that couldn't be fixed algorithmically
  if (aiLayer?.enabled) {
    for (const corr of corrections) {
      if (!corr.body && corr.needsAiBody) {
        const aiBody = await generateAiCorrectedBody(corr, knowledge, aiLayer, log);
        if (aiBody) corr.body = aiBody;
      }
    }
  }

  log(`[ANALYZER] ══════════════════════════════════════════════`);
  log(`[ANALYZER] Corrections generated: ${corrections.length}/${failedResults.length}`);
  log('[ANALYZER] ══════════════════════════════════════════════');

  return corrections;
}

/**
 * Analyze a single failed test and attempt to produce a correction.
 */
function analyzeOne(result, knowledge, config, log) {
  const caseId = result.id;
  const subResults = result.subResults || [];
  const testCase = result.testCase || {};
  const failures = result.failures || [];
  const firstSub = subResults[0] || {};
  const httpStatus = firstSub.status || 0;
  const responseBody = firstSub.body || {};
  const endpointPath = firstSub.endpoint || '';
  const errorMessage = (responseBody.message || '').toLowerCase();

  // ── Pattern 1: Wrong entity ID (404 on parameterized endpoint) ──────────
  if (httpStatus === 404 && /\{.*id/i.test(endpointPath)) {
    const fixedFixtures = resolveFromKnowledge(endpointPath, knowledge);
    if (fixedFixtures) {
      return {
        caseId,
        fixtures: fixedFixtures,
        reason: `Fixed entity ID from crawl: ${JSON.stringify(fixedFixtures)}`,
        body: firstSub.reqBody
      };
    }
  }

  // ── Pattern 2: Validation error (400 with specific field errors) ────────
  if (httpStatus === 400 || httpStatus === 422) {
    const errors = responseBody.errors || [];

    // Field-level errors
    if (errors.length > 0) {
      const correctedBody = { ...(firstSub.reqBody || {}) };
      let fixed = false;

      for (const err of errors) {
        const field = err.field || '';
        const msg = (err.message || '').toLowerCase();
        const value = resolveFieldFromKnowledge(field, msg, knowledge, config);
        if (value !== null) {
          correctedBody[field] = value;
          fixed = true;
        }
      }

      if (fixed) {
        return { caseId, body: correctedBody, reason: `Fixed validation errors: ${errors.map(e => e.field).join(', ')}` };
      }
    }

    // Single message errors
    if (/invalid action/i.test(errorMessage)) {
      // Look up valid actions from crawl knowledge for this entity
      const validActions = findValidActions(endpointPath, knowledge);
      if (validActions.length > 0) {
        const body = { ...(firstSub.reqBody || {}), action: validActions[0], remark: 'QA test' };
        return { caseId, body, reason: `Changed action to "${validActions[0]}" (from crawl)` };
      }
    }

    if (/required/i.test(errorMessage)) {
      const field = errorMessage.match(/(\w+)\s+is\s+required/i)?.[1];
      if (field) {
        const body = { ...(firstSub.reqBody || {}) };
        const value = resolveFieldFromKnowledge(field, errorMessage, knowledge, config);
        if (value !== null) {
          body[field] = value;
          return { caseId, body, reason: `Added required field "${field}" from knowledge` };
        }
      }
    }
  }

  // ── Pattern 3: Server error (500) on parameterized endpoint ─────────────
  if (httpStatus === 500 && /\{.*id|\/\d+\//i.test(endpointPath)) {
    // The entity might not exist or be in wrong state
    const fixedFixtures = resolveFromKnowledge(endpointPath, knowledge);
    if (fixedFixtures) {
      return {
        caseId,
        fixtures: fixedFixtures,
        reason: `Fixed entity ID for 500 error: ${JSON.stringify(fixedFixtures)}`,
        body: firstSub.reqBody
      };
    }
  }

  // ── Pattern 4: Test accidentally created something (201 instead of expected 4xx) ─
  if (httpStatus === 201) {
    const expectedText = (testCase.expectedResult || '').toLowerCase();
    if (/error|reject|fail|validation/i.test(expectedText)) {
      // Should have sent empty body to trigger validation
      return { caseId, body: {}, reason: 'Sending empty body to trigger validation error' };
    }
  }

  // ── Pattern 5: Need AI to figure out the correct body ───────────────────
  if (httpStatus === 400 || httpStatus === 422) {
    return {
      caseId,
      needsAiBody: true,
      reason: `Needs AI analysis: ${errorMessage}`,
      errorMessage,
      endpointPath,
      existingBody: firstSub.reqBody
    };
  }

  return null;
}

/**
 * Look up the correct entity ID from crawl knowledge based on the endpoint path.
 */
function resolveFromKnowledge(endpointPath, knowledge) {
  const ep = endpointPath.toLowerCase();
  const fixtures = knowledge.fixtures || {};

  if (/flag/i.test(ep) && fixtures.flagId) return { flagId: fixtures.flagId };
  if (/maintenance/i.test(ep) && fixtures.maintenanceId) return { maintenanceId: fixtures.maintenanceId };
  if (/campaign/i.test(ep) && fixtures.campaignId) return { campaignId: fixtures.campaignId };
  if (/variant.?color/i.test(ep) && fixtures.variantColorId) return { variantColorId: fixtures.variantColorId };
  if (/vehicle/i.test(ep) && fixtures.vehicleId) return { vehicleId: fixtures.vehicleId };
  if (/rider/i.test(ep) && fixtures.riderId) return { riderId: fixtures.riderId };
  if (/booking/i.test(ep) && fixtures.bookingId) return { bookingId: fixtures.bookingId };
  if (/role/i.test(ep) && fixtures.roleId) return { roleId: fixtures.roleId };
  if (/station/i.test(ep) && fixtures.stationId) return { stationId: fixtures.stationId };

  return null;
}

/**
 * Resolve a field value using knowledge from the crawl.
 */
function resolveFieldFromKnowledge(fieldName, errorMsg, knowledge, config) {
  const field = fieldName.toLowerCase();
  const fixtures = knowledge.fixtures || {};

  // ID fields — use discovered fixtures
  if (/hubid/i.test(field)) return fixtures.hubId || null;
  if (/vehicleid/i.test(field)) return fixtures.vehicleId || null;
  if (/riderid/i.test(field)) return fixtures.riderId || null;
  if (/roleid/i.test(field)) return fixtures.roleId || null;
  if (/bookingid/i.test(field)) return fixtures.bookingId || null;

  // Format-specific fields
  if (/registrationnumber|reg.?number/i.test(field)) {
    // Look for existing vehicle registration patterns in knowledge
    const vehicles = knowledge.entities?.vehicles || [];
    if (vehicles.length > 0 && vehicles[0].data?.registrationNumber) {
      // Use the same format as existing vehicles but with different digits
      const existing = vehicles[0].data.registrationNumber;
      const digits = Math.floor(1000 + Math.random() * 9000);
      return existing.replace(/\d{4}$/, String(digits));
    }
    return `QA-T${Math.floor(Math.random()*9)}-ZZ-${Math.floor(1000 + Math.random() * 9000)}`;
  }

  // Standard field types
  if (/model/i.test(field)) {
    const vehicles = knowledge.entities?.vehicles || [];
    if (vehicles[0]?.data?.model) return vehicles[0].data.model;
    return 'Standard Electric';
  }
  if (/color/i.test(field)) return 'Blue';
  if (/label|name|title/i.test(field)) return `QA-Test-${Date.now().toString().slice(-4)}`;
  if (/type/i.test(field)) return 'STANDARD';
  if (/status/i.test(field)) return 'ACTIVE';
  if (/description/i.test(field)) return 'Created by QA automation';
  if (/code/i.test(field)) return `QA-${Date.now().toString().slice(-5)}`;
  if (/amount|price/i.test(field)) return 10;
  if (/percentage/i.test(field)) return 18;

  return null;
}

/**
 * Find valid actions for an entity from crawl knowledge.
 */
function findValidActions(endpointPath, knowledge) {
  // Look at booking entities to find what actions are valid based on status
  if (/booking/i.test(endpointPath)) {
    const bookings = knowledge.entities?.bookings || [];
    const active = bookings.find(b => /active/i.test(b.status || ''));
    if (active) {
      // Active bookings typically support: extend, cancel, complete
      return ['cancel', 'extend'];
    }
    // Completed bookings might only support: refund
    return ['refund'];
  }
  return [];
}

/**
 * Use AI to generate a corrected body based on the error and knowledge context.
 */
async function generateAiCorrectedBody(correction, knowledge, aiLayer, log) {
  if (!aiLayer?.provider) return null;

  const prompt = `You are an API test data fixer. A test failed with this error:
"${correction.errorMessage}"

Endpoint: ${correction.endpointPath}
Current request body: ${JSON.stringify(correction.existingBody || {})}

Available data from the application:
- Entities discovered: ${Object.entries(knowledge.entities || {}).map(([k,v]) => `${k}: ${v.length} items`).join(', ')}
- Sample fixtures: ${JSON.stringify(knowledge.fixtures || {})}

Generate the CORRECTED JSON request body that would satisfy the API's validation.
Return ONLY the JSON object, no explanation.

JSON:`;

  try {
    const result = await aiLayer.provider.complete(prompt, { format: 'json', temperature: 0.2 });
    if (result.success && result.text) {
      try {
        const parsed = JSON.parse(result.text.replace(/```json?\n?/g, '').replace(/```/g, '').trim());
        if (parsed && typeof parsed === 'object') {
          log(`[ANALYZER]   AI generated corrected body for ${correction.caseId}`);
          return parsed;
        }
      } catch {}
    }
  } catch {}

  return null;
}

module.exports = { analyzeFailures };
