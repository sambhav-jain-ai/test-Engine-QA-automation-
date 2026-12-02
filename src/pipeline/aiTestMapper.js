'use strict';

/**
 * aiTestMapper.js — Phase 2: AI Test-to-Page Mapping
 * ──────────────────────────────────────────────────
 * Maps all test cases to discovered pages using a single batch AI call.
 * Sends the complete Site_Map and all test cases to the AI layer,
 * then parses the JSON response into structured MappingResult.
 *
 * Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8
 */

const { info } = require('../utils/logger');

// ─── Constants ───────────────────────────────────────────────────────────────

const MAX_ELEMENTS_PER_PAGE = 20;
const SIMPLIFIED_MAX_ELEMENTS = 5;

// ─── Prompt Builders ─────────────────────────────────────────────────────────

/**
 * Build the full mapping prompt containing complete Site_Map and all test cases.
 *
 * @param {SiteMap} siteMap - The site map from Phase 1
 * @param {Array} testCases - UI-classified test cases
 * @returns {string} Complete prompt string
 */
function buildMappingPrompt(siteMap, testCases) {
  // Build page summaries with top-20 elements per page
  const pageSummaries = siteMap.pages.map(p => ({
    url: p.url,
    title: p.title || '',
    elements: (p.elements || [])
      .slice(0, MAX_ELEMENTS_PER_PAGE)
      .map(e => `${e.tagName}: ${e.accessibleName || e.textContent || ''}`)
  }));

  // Build test case summaries with id, title, steps, expectedResult
  const testSummaries = testCases.map(tc => ({
    id: tc.id,
    title: tc.title || '',
    steps: tc.steps || '',
    expectedResult: tc.expectedResult || ''
  }));

  return [
    'You are a QA test-to-page mapping assistant.',
    'Given the discovered pages of a web application and a list of test cases,',
    'map each test case to the most appropriate page where it should be executed.',
    '',
    '## Discovered Pages',
    JSON.stringify(pageSummaries, null, 2),
    '',
    '## Test Cases',
    JSON.stringify(testSummaries, null, 2),
    '',
    'Return a JSON array where each element has:',
    '{ "testId": "...", "pageUrl": "...", "navInstructions": "...", "confidence": 0.0-1.0 }',
    '',
    'Only respond with valid JSON array. No explanation.'
  ].join('\n');
}

/**
 * Build a simplified mapping prompt (fewer elements, only test IDs and titles).
 * Used for retry when full prompt produces unparseable JSON.
 *
 * @param {SiteMap} siteMap - The site map from Phase 1
 * @param {Array} testCases - UI-classified test cases
 * @returns {string} Simplified prompt string
 */
function buildSimplifiedPrompt(siteMap, testCases) {
  // Simplified page summaries: only URL and title, minimal elements
  const pageSummaries = siteMap.pages.map(p => ({
    url: p.url,
    title: p.title || '',
    elementCount: (p.elements || []).length
  }));

  // Simplified test summaries: only ID and title
  const testSummaries = testCases.map(tc => ({
    id: tc.id,
    title: tc.title || ''
  }));

  return [
    'You are a QA test-to-page mapping assistant.',
    'Map each test case to the most appropriate page URL.',
    '',
    '## Pages',
    JSON.stringify(pageSummaries, null, 2),
    '',
    '## Tests',
    JSON.stringify(testSummaries, null, 2),
    '',
    'Return a JSON array: [{ "testId": "...", "pageUrl": "...", "navInstructions": "...", "confidence": 0.0-1.0 }]',
    'Only respond with valid JSON array.'
  ].join('\n');
}

// ─── JSON Extraction ─────────────────────────────────────────────────────────

/**
 * Extract and parse JSON from AI response text.
 * Handles cases where the response might contain markdown code blocks
 * or extra text around the JSON.
 *
 * @param {string} text - Raw AI response text
 * @returns {Array|null} Parsed JSON array or null if parsing fails
 */
function extractJsonArray(text) {
  if (!text || typeof text !== 'string') return null;

  // Try direct parse first
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
    // Handle case where AI wraps in object with "mappings" key
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.mappings)) {
      return parsed.mappings;
    }
    // Handle single object response — wrap in array
    if (parsed && typeof parsed === 'object' && parsed.testId) {
      return [parsed];
    }
    return null;
  } catch (e) {
    // Continue to extraction attempts
  }

  // Try to extract JSON array from markdown code block
  const codeBlockMatch = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (codeBlockMatch) {
    try {
      const parsed = JSON.parse(codeBlockMatch[1].trim());
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.mappings)) {
        return parsed.mappings;
      }
    } catch (e) {
      // Continue to other attempts
    }
  }

  // Try to find the outermost JSON array by bracket matching
  const firstBracket = text.indexOf('[');
  if (firstBracket !== -1) {
    // Find the matching closing bracket (handle nested brackets)
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = firstBracket; i < text.length; i++) {
      const ch = text[i];
      if (escape) { escape = false; continue; }
      if (ch === '\\' && inString) { escape = true; continue; }
      if (ch === '"' && !escape) { inString = !inString; continue; }
      if (inString) continue;
      if (ch === '[') depth++;
      else if (ch === ']') {
        depth--;
        if (depth === 0) {
          const candidate = text.substring(firstBracket, i + 1);
          try {
            const parsed = JSON.parse(candidate);
            if (Array.isArray(parsed)) return parsed;
          } catch (e) {
            // Continue searching
          }
          break;
        }
      }
    }
  }

  return null;
}

/**
 * Validate a single mapping entry has required fields.
 *
 * @param {object} entry - Mapping entry from AI response
 * @returns {boolean} True if valid
 */
function isValidMappingEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (typeof entry.testId !== 'string' || !entry.testId.trim()) return false;
  if (typeof entry.pageUrl !== 'string' || !entry.pageUrl.trim()) return false;
  if (typeof entry.navInstructions !== 'string') return false;
  if (typeof entry.confidence !== 'number' || entry.confidence < 0 || entry.confidence > 1) return false;
  return true;
}

/**
 * Normalize and validate mapping entries.
 * Filters out invalid entries and ensures all required fields exist.
 *
 * @param {Array} entries - Raw mapping entries from AI
 * @returns {Array} Validated and normalized mappings
 */
function normalizeMappings(entries) {
  if (!Array.isArray(entries)) return [];

  return entries
    .filter(isValidMappingEntry)
    .map(entry => ({
      testId: entry.testId.trim(),
      pageUrl: entry.pageUrl.trim(),
      navInstructions: entry.navInstructions || '',
      confidence: Math.max(0, Math.min(1, entry.confidence))
    }));
}

// ─── Main Mapper Function ────────────────────────────────────────────────────

/**
 * Map test cases to discovered pages using a single batch AI call.
 *
 * @param {object} opts
 * @param {SiteMap} opts.siteMap - Output from Phase 1
 * @param {Array} opts.testCases - UI-classified test cases
 * @param {object} opts.aiLayer - AI layer instance with provider.complete()
 * @param {object} opts.config - Suite configuration
 * @param {function} opts.onLog - Log callback
 * @param {object} [opts._deps] - Dependency injection for testing
 * @returns {Promise<MappingResult>}
 */
async function mapTestCases({ siteMap, testCases, aiLayer, config, onLog, _deps }) {
  const deps = {
    provider: aiLayer?.provider,
    ..._deps
  };

  const log = (msg) => { info(msg); onLog?.(msg); };

  // Validate inputs
  if (!siteMap || !siteMap.pages || !Array.isArray(siteMap.pages)) {
    return {
      success: false,
      error: 'Invalid site map: missing pages array'
    };
  }

  if (!testCases || !Array.isArray(testCases) || testCases.length === 0) {
    return {
      success: false,
      error: 'No test cases provided for mapping'
    };
  }

  if (!deps.provider || typeof deps.provider.complete !== 'function') {
    return {
      success: false,
      error: 'AI provider not available or not properly configured'
    };
  }

  log(`[AI_MAPPER] Starting batch mapping for ${testCases.length} test case(s) against ${siteMap.pages.length} page(s)`);

  // Build the full prompt
  const prompt = buildMappingPrompt(siteMap, testCases);
  log(`[AI_MAPPER] Prompt constructed (${prompt.length} characters)`);

  // First attempt with full prompt
  let attemptNumber = 1;
  const startTime = Date.now();

  try {
    log(`[AI_MAPPER] Sending prompt to AI provider (attempt 1)...`);
    const result = await deps.provider.complete(prompt, { format: 'json', temperature: 0.1, maxTokens: 8192 });

    // Debug: log first 500 chars of AI response
    if (result.text) {
      log(`[AI_MAPPER] Response preview (${result.text.length} chars): ${result.text.substring(0, 500)}`);
    }

    if (!result.success) {
      log(`[AI_MAPPER] ⚠ AI request failed: ${result.error}`);

      // Retry with simplified prompt
      log(`[AI_MAPPER] Retrying with simplified prompt (attempt 2)...`);
      const simplifiedPrompt = buildSimplifiedPrompt(siteMap, testCases);

      const retryResult = await deps.provider.complete(simplifiedPrompt, { format: 'json', temperature: 0.1, maxTokens: 8192 });

      if (!retryResult.success) {
        const elapsed = Date.now() - startTime;
        log(`[AI_MAPPER] ✗ AI mapping failed after retry (${elapsed}ms): ${retryResult.error}`);
        return {
          success: false,
          error: `AI mapping error: ${retryResult.error}`
        };
      }

      // Parse retry response
      const retryMappings = extractJsonArray(retryResult.text);
      if (!retryMappings) {
        const elapsed = Date.now() - startTime;
        log(`[AI_MAPPER] ✗ Failed to parse AI response after retry (${elapsed}ms)`);
        return {
          success: false,
          error: 'AI mapping error: unparseable JSON response after retry'
        };
      }

      const normalized = normalizeMappings(retryMappings);
      const elapsed = Date.now() - startTime;
      log(`[AI_MAPPER] ✓ Mapping complete with simplified prompt (${elapsed}ms): ${normalized.length} mapping(s)`);

      return {
        success: true,
        mappings: normalized
      };
    }

    // Parse first attempt response
    const mappings = extractJsonArray(result.text);
    if (!mappings) {
      log(`[AI_MAPPER] ⚠ Failed to parse JSON from first attempt, retrying with simplified prompt...`);

      // Retry with simplified prompt
      const simplifiedPrompt = buildSimplifiedPrompt(siteMap, testCases);
      const retryResult = await deps.provider.complete(simplifiedPrompt, { format: 'json', temperature: 0.1, maxTokens: 8192 });

      if (!retryResult.success) {
        const elapsed = Date.now() - startTime;
        log(`[AI_MAPPER] ✗ AI mapping failed after retry (${elapsed}ms): ${retryResult.error}`);
        return {
          success: false,
          error: `AI mapping error: ${retryResult.error}`
        };
      }

      const retryMappings = extractJsonArray(retryResult.text);
      if (!retryMappings) {
        const elapsed = Date.now() - startTime;
        log(`[AI_MAPPER] ✗ Failed to parse AI response after retry (${elapsed}ms)`);
        return {
          success: false,
          error: 'AI mapping error: unparseable JSON response after retry'
        };
      }

      const normalized = normalizeMappings(retryMappings);
      const elapsed = Date.now() - startTime;
      log(`[AI_MAPPER] ✓ Mapping complete with simplified prompt (${elapsed}ms): ${normalized.length} mapping(s)`);

      return {
        success: true,
        mappings: normalized
      };
    }

    // Success on first attempt
    const normalized = normalizeMappings(mappings);
    const elapsed = Date.now() - startTime;
    log(`[AI_MAPPER] ✓ Mapping complete (${elapsed}ms): ${normalized.length} mapping(s)`);

    return {
      success: true,
      mappings: normalized
    };

  } catch (err) {
    const elapsed = Date.now() - startTime;
    log(`[AI_MAPPER] ✗ Unexpected error during AI mapping (${elapsed}ms): ${err.message}`);
    return {
      success: false,
      error: `AI mapping error: ${err.message}`
    };
  }
}

module.exports = { mapTestCases };
