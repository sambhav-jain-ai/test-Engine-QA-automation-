'use strict';

/**
 * Test Case Classifier Module
 *
 * Classifies each XLSX test case row as "ui", "backend", or "mixed"
 * using heuristic rules applied to column values.
 *
 * Rule Precedence (from requirements):
 *   1. Mixed: both endpoint AND UI signals present
 *   2. Backend: non-empty endpoints with path pattern
 *   3. UI by Test Type: testType = "UI" or "Functional" with empty endpoints
 *   4. UI by keywords: UI keywords in steps/title with empty endpoints
 *   5. UI fallback: no signals → "ui" confidence 0.4
 */

// Built-in UI Keywords Dictionary (matched case-insensitively as whole words)
const UI_KEYWORDS = [
  'click', 'select', 'navigate', 'fill', 'upload', 'drag', 'dropdown',
  'checkbox', 'radio', 'toggle', 'scroll', 'hover', 'submit', 'browse',
  'open', 'close', 'expand', 'collapse', 'type', 'enter', 'tab',
  'switch', 'press', 'tap'
];

// Endpoint pattern detection
const ENDPOINT_PATTERNS = [
  /^\//, // Starts with /
  /\/api\//i, // Contains /api/
  /\/v[1-9]\//i, // Contains /v1/, /v2/, etc.
  /^(GET|POST|PUT|PATCH|DELETE)\s+\//i // Explicit method + path
];

/**
 * Build regex patterns for whole-word matching of UI keywords.
 * Pre-compiled for performance.
 */
const UI_KEYWORD_PATTERNS = UI_KEYWORDS.map(
  keyword => new RegExp(`\\b${keyword}\\b`, 'i')
);

/**
 * Check if endpoints field contains path-like strings.
 * @param {string} endpoints - The endpoints field value
 * @returns {boolean}
 */
function hasEndpointSignal(endpoints) {
  if (!endpoints || String(endpoints).trim() === '') return false;
  const value = String(endpoints).trim();
  return ENDPOINT_PATTERNS.some(pattern => pattern.test(value));
}

/**
 * Check if text contains UI keywords (whole-word, case-insensitive).
 * @param {string} text - The text to search
 * @returns {string[]} Array of matched keywords
 */
function findUiKeywords(text) {
  if (!text || String(text).trim() === '') return [];
  const value = String(text);
  const found = [];
  for (let i = 0; i < UI_KEYWORD_PATTERNS.length; i++) {
    if (UI_KEYWORD_PATTERNS[i].test(value)) {
      found.push(UI_KEYWORDS[i]);
    }
  }
  return found;
}

/**
 * Check if testType indicates a UI test.
 * @param {string} testType
 * @returns {boolean}
 */
function isUiTestType(testType) {
  if (!testType || String(testType).trim() === '') return false;
  const normalized = String(testType).trim().toLowerCase();
  return normalized === 'ui' || normalized === 'functional';
}

/**
 * Check if testType indicates a backend/API test.
 * @param {string} testType
 * @returns {boolean}
 */
function isBackendTestType(testType) {
  if (!testType || String(testType).trim() === '') return false;
  const normalized = String(testType).trim().toLowerCase();
  return normalized === 'api' || normalized === 'integration';
}

/**
 * Classify a single test case row.
 *
 * @param {object} testCase - Normalized row from suiteLoader
 * @returns {{ label: 'ui'|'backend'|'mixed', confidence: number, signals: string[] }}
 */
function classifyTestCase(testCase) {
  const signals = [];

  // --- Signal Collection ---

  // Check endpoints field for backend signal
  const endpoints = testCase.endpoints || '';
  const hasEndpoint = hasEndpointSignal(endpoints);
  if (hasEndpoint) {
    signals.push('endpoint:' + String(endpoints).trim());
  }

  // Check testType for backend signal (only when endpoints present)
  const testType = testCase.testType || '';
  if (hasEndpoint && isBackendTestType(testType)) {
    signals.push('testType:' + String(testType).trim());
  }

  // Check steps + title for UI keywords
  const stepsText = String(testCase.steps || '');
  const titleText = String(testCase.title || '');
  const combinedText = stepsText + ' ' + titleText;
  const uiKeywordsFound = findUiKeywords(combinedText);
  if (uiKeywordsFound.length > 0) {
    signals.push('uiKeywords:' + uiKeywordsFound.join(','));
  }

  // Check testType for UI signal
  if (isUiTestType(testType)) {
    signals.push('testType:UI');
  }

  // --- Decision Matrix (Rule Precedence) ---

  const hasBackendSignal = hasEndpoint;
  const hasUiSignal = uiKeywordsFound.length > 0 || isUiTestType(testType);

  // Rule 1 (Criterion 5): Mixed — both endpoint AND UI signals present
  if (hasBackendSignal && hasUiSignal) {
    return {
      label: 'mixed',
      confidence: 0.8,
      signals
    };
  }

  // Rule 2 (Criterion 2): Backend — non-empty endpoints with path pattern
  if (hasBackendSignal) {
    return {
      label: 'backend',
      confidence: 0.9,
      signals
    };
  }

  // Rule 3 (Criterion 4): UI by Test Type — testType = "UI" or "Functional" with empty endpoints
  if (isUiTestType(testType)) {
    return {
      label: 'ui',
      confidence: 0.85,
      signals
    };
  }

  // Rule 4 (Criterion 3): UI by keywords — UI keywords in steps/title with empty endpoints
  if (uiKeywordsFound.length > 0) {
    return {
      label: 'ui',
      confidence: 0.85,
      signals
    };
  }

  // Rule 5 (Criterion 6): UI fallback — no signals detected
  return {
    label: 'ui',
    confidence: 0.4,
    signals
  };
}

/**
 * Maximum number of AI classification calls per batch.
 * Prevents excessive API usage when many test cases have low confidence.
 */
const AI_CALL_CAP_PER_BATCH = 10;

/**
 * Confidence threshold below which AI escalation is triggered.
 */
const AI_ESCALATION_THRESHOLD = 0.5;

/**
 * Build a classification prompt for the AI provider.
 *
 * @param {object} testCase - Normalized test case row
 * @returns {string} Prompt string for AI classification
 */
function buildClassificationPrompt(testCase) {
  const title = String(testCase.title || '').trim();
  const steps = String(testCase.steps || '').trim();
  const expectedResult = String(testCase.expectedResult || '').trim();
  const testType = String(testCase.testType || '').trim();

  let prompt = 'Classify this test case as UI-based or backend-based.\n';
  prompt += 'Return ONLY one word: "ui", "backend", or "mixed".\n\n';

  if (title) prompt += `Title: ${title}\n`;
  if (steps) prompt += `Steps: ${steps}\n`;
  if (expectedResult) prompt += `Expected Result: ${expectedResult}\n`;
  if (testType) prompt += `Test Type: ${testType}\n`;

  return prompt;
}

/**
 * Parse the AI response text to extract a classification label.
 *
 * @param {string} text - AI response text
 * @returns {string|null} One of 'ui', 'backend', 'mixed', or null if unrecognized
 */
function parseAiClassificationResponse(text) {
  if (!text || typeof text !== 'string') return null;

  const normalized = text.toLowerCase().trim();

  // Check for exact match first
  if (normalized === 'ui' || normalized === 'backend' || normalized === 'mixed') {
    return normalized;
  }

  // Check for keyword presence (in case AI returns a sentence)
  if (/\bbackend\b/.test(normalized)) return 'backend';
  if (/\bmixed\b/.test(normalized)) return 'mixed';
  if (/\bui\b/.test(normalized) || /\bui-based\b/.test(normalized)) return 'ui';

  return null;
}

/**
 * Classify all test cases and produce a summary.
 * Skips rows with empty/absent ID.
 * When an aiLayer is provided, low-confidence results (confidence < 0.5)
 * are escalated to the AI provider for classification refinement,
 * capped at 10 AI calls per batch.
 *
 * @param {Array} testCases - All normalized rows from suiteLoader
 * @param {object} [options] - Optional configuration
 * @param {object} [options.aiLayer] - AI layer instance with provider.complete() method
 * @returns {Promise<{ classifications: Array<{ testCase: object, label: string, confidence: number, signals: string[] }>, summary: { total: number, ui: number, backend: number, mixed: number, uiPercent: number, backendPercent: number, mixedPercent: number } }>}
 */
async function classifyAll(testCases, options = {}) {
  const { aiLayer } = options;

  if (!Array.isArray(testCases) || testCases.length === 0) {
    return {
      classifications: [],
      summary: {
        total: 0,
        ui: 0,
        backend: 0,
        mixed: 0,
        uiPercent: 0.0,
        backendPercent: 0.0,
        mixedPercent: 0.0
      }
    };
  }

  // Filter out rows with empty/absent ID
  const validCases = testCases.filter(tc => {
    const id = tc && tc.id;
    return id !== undefined && id !== null && String(id).trim() !== '';
  });

  const classifications = validCases.map(testCase => {
    const result = classifyTestCase(testCase);
    return {
      testCase,
      label: result.label,
      confidence: result.confidence,
      signals: result.signals
    };
  });

  // AI escalation for low-confidence classifications
  const aiEnabled = aiLayer && aiLayer.enabled && aiLayer.provider;
  if (aiEnabled) {
    let aiCallCount = 0;

    for (let i = 0; i < classifications.length; i++) {
      if (aiCallCount >= AI_CALL_CAP_PER_BATCH) break;

      const classification = classifications[i];
      if (classification.confidence >= AI_ESCALATION_THRESHOLD) continue;

      // Attempt AI classification
      aiCallCount++;
      try {
        const prompt = buildClassificationPrompt(classification.testCase);
        const result = await aiLayer.provider.complete(prompt, { temperature: 0.1 });

        if (result && result.success && result.text) {
          const aiLabel = parseAiClassificationResponse(result.text);
          if (aiLabel) {
            // Override the heuristic label with AI result
            classification.label = aiLabel;
            classification.confidence = 0.7; // AI-assisted confidence
            classification.signals.push('ai:classified');
          }
        }
      } catch (err) {
        // AI unavailable (circuit breaker tripped, provider error, network issue)
        // Retain heuristic result as-is — do not escalate further
        classification.signals.push('ai:fallback-error');
        break; // Stop trying AI calls if provider is failing
      }
    }
  }

  const total = classifications.length;
  const ui = classifications.filter(c => c.label === 'ui').length;
  const backend = classifications.filter(c => c.label === 'backend').length;
  const mixed = classifications.filter(c => c.label === 'mixed').length;

  const summary = {
    total,
    ui,
    backend,
    mixed,
    uiPercent: total > 0 ? Math.round((ui / total) * 1000) / 10 : 0.0,
    backendPercent: total > 0 ? Math.round((backend / total) * 1000) / 10 : 0.0,
    mixedPercent: total > 0 ? Math.round((mixed / total) * 1000) / 10 : 0.0
  };

  return { classifications, summary };
}

module.exports = {
  classifyTestCase,
  classifyAll,
  UI_KEYWORDS,
  ENDPOINT_PATTERNS,
  AI_CALL_CAP_PER_BATCH,
  AI_ESCALATION_THRESHOLD,
  buildClassificationPrompt,
  parseAiClassificationResponse
};
