/**
 * endpointMapper.js — Test Case to Endpoint Matching
 * ───────────────────────────────────────────────────
 * Maps discovered API calls back to test cases using contextual scoring.
 * Computes match scores based on keyword overlap, route matching,
 * HTTP method alignment, and action keyword bonuses.
 *
 * Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7
 */

'use strict';

/**
 * Scoring weights (sum to 1.0 for normalized output).
 */
const WEIGHTS = {
  keywordOverlap: 0.4,
  routeMatch: 0.25,
  methodAlignment: 0.2,
  actionKeywordBonus: 0.15
};

/**
 * Minimum confidence threshold — endpoints scoring below this are not assigned.
 */
const MIN_CONFIDENCE_THRESHOLD = 0.5;

/**
 * Action keyword → HTTP method mapping for method inference from test case text.
 */
const METHOD_INFERENCE_MAP = [
  { keywords: ['create', 'upload', 'submit', 'add', 'register', 'send', 'post', 'generate'], method: 'POST' },
  { keywords: ['update', 'edit', 'modify', 'approve', 'patch'], method: 'PATCH' },
  { keywords: ['delete', 'remove'], method: 'DELETE' },
  { keywords: ['list', 'get', 'view', 'fetch', 'export', 'download'], method: 'GET' }
];

/**
 * Common stop words to exclude from keyword extraction.
 */
const STOP_WORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
  'should', 'may', 'might', 'shall', 'can', 'need', 'must',
  'to', 'of', 'in', 'for', 'on', 'with', 'at', 'by', 'from', 'as',
  'into', 'through', 'during', 'before', 'after', 'above', 'below',
  'between', 'under', 'again', 'further', 'then', 'once',
  'and', 'but', 'or', 'nor', 'not', 'so', 'yet', 'both', 'either',
  'neither', 'each', 'every', 'all', 'any', 'few', 'more', 'most',
  'other', 'some', 'such', 'no', 'only', 'own', 'same',
  'than', 'too', 'very', 'just', 'also', 'this', 'that', 'these', 'those',
  'it', 'its', 'he', 'she', 'they', 'them', 'we', 'us', 'i', 'me', 'my',
  'test', 'case', 'step', 'when', 'given', 'if', 'verify', 'check', 'ensure',
  'should', 'expected', 'result', 'user', 'system', 'application'
]);

/**
 * Extracts keywords from a test case's title, steps, and module.
 * Tokenizes text, removes stop words, and returns unique lowercase keywords.
 *
 * @param {object} testCase - Test case with title, steps, module fields
 * @returns {string[]} Array of unique keywords
 */
function extractTestCaseKeywords(testCase) {
  const parts = [
    testCase.title || testCase.Title || '',
    testCase.steps || testCase.Steps || '',
    testCase.module || testCase.Module || ''
  ];

  const text = parts.join(' ').toLowerCase();
  const tokens = text
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(token => token.length > 1 && !STOP_WORDS.has(token));

  return [...new Set(tokens)];
}

/**
 * Extracts context words from an API call's interaction context.
 * Uses pageRoute path segments, elementText, and other context fields.
 * Does NOT apply stop-word filtering to preserve API-relevant terms.
 *
 * @param {object} call - API call with interaction context fields
 * @returns {string[]} Array of unique context words
 */
function extractCallContext(call) {
  const parts = [];

  // Extract path segments from pageRoute
  if (call.pageRoute) {
    const segments = call.pageRoute
      .replace(/^\//, '')
      .split(/[/\-_]/)
      .filter(s => s.length > 1);
    parts.push(...segments);
  }

  // Extract words from elementText (button text, label, etc.)
  if (call.elementText) {
    const words = call.elementText.toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/[\s-_]+/)
      .filter(w => w.length > 1);
    parts.push(...words);
  }

  // Extract words from elementSelector (CSS classes, IDs)
  if (call.elementSelector) {
    const selectorWords = call.elementSelector
      .replace(/[.#\[\]=":>~+*()]/g, ' ')
      .toLowerCase()
      .split(/[\s-_]+/)
      .filter(w => w.length > 1);
    parts.push(...selectorWords);
  }

  // Extract path segments from the API call path itself
  if (call.path) {
    const apiSegments = call.path
      .replace(/^\//, '')
      .split(/[/\-_]/)
      .filter(s => s.length > 1 && !/^\d+$/.test(s) && !/^[a-f0-9-]{20,}$/.test(s));
    parts.push(...apiSegments);
  }

  // Extract interactionType if present
  if (call.interactionType) {
    parts.push(call.interactionType);
  }

  // Normalize — do NOT filter stop words from call context (these are API terms)
  const normalized = parts
    .map(p => p.toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter(p => p.length > 1);

  return [...new Set(normalized)];
}

/**
 * Infers the HTTP method from a test case title/steps based on action keywords.
 * Returns null if no method can be inferred.
 *
 * @param {string} title - Test case title
 * @param {string} [steps] - Test case steps
 * @returns {string|null} Inferred HTTP method or null
 */
function inferMethodFromTitle(title, steps) {
  const text = [title || '', steps || ''].join(' ').toLowerCase();

  for (const entry of METHOD_INFERENCE_MAP) {
    for (const keyword of entry.keywords) {
      if (text.includes(keyword)) {
        return entry.method;
      }
    }
  }

  return null;
}

/**
 * Computes the match score between a test case and an API call.
 * Returns a normalized score between 0 and 1.
 *
 * Scoring factors:
 * 1. Keyword overlap (0–1): Jaccard-like overlap between test case keywords and call context
 * 2. Route match (0 or 1): Whether the call's pageRoute contains the test case module
 * 3. Method alignment (0 or 1): Whether the call's HTTP method matches inferred method
 * 4. Action keyword bonus (0–1): Whether elementText matches action keywords from test case
 *
 * @param {object} testCase - Test case object
 * @param {object} call - API call with interaction context
 * @param {string[]} testKeywords - Pre-extracted test case keywords
 * @param {string[]} callContext - Pre-extracted call context words
 * @returns {number} Normalized score between 0 and 1
 */
function computeMatchScore(testCase, call, testKeywords, callContext) {
  if (testKeywords.length === 0 || callContext.length === 0) {
    return 0;
  }

  // 1. Keyword overlap score — weighted by matching quality
  //    Uses substring containment + shared-prefix for stem-like fuzzy matching
  const matchingKeywords = testKeywords.filter(kw =>
    callContext.some(ctx => {
      if (ctx === kw) return true;
      // Substring containment (e.g., "authentication" contains "auth")
      if (kw.length >= 3 && ctx.length >= 3) {
        if (ctx.includes(kw) || kw.includes(ctx)) return true;
      }
      // Shared prefix of at least 5 characters (stem-like: "register" ~ "registration")
      if (kw.length >= 5 && ctx.length >= 5) {
        const prefixLen = 5;
        if (kw.substring(0, prefixLen) === ctx.substring(0, prefixLen)) return true;
      }
      return false;
    })
  );
  // Use min(testKeywords, callContext) as denominator for Jaccard-like metric
  // This prevents penalizing when test cases have many generic keywords
  const overlapDenominator = Math.min(testKeywords.length, callContext.length);
  const keywordOverlap = matchingKeywords.length / Math.max(overlapDenominator, 1);

  // 2. Route match — does the call's pageRoute relate to the test case module?
  let routeMatch = 0;
  const module = (testCase.module || testCase.Module || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (module && call.pageRoute) {
    const routeNormalized = call.pageRoute.toLowerCase().replace(/[^a-z0-9/]/g, '');
    const routeSegments = routeNormalized.split('/').filter(s => s.length > 1);
    // Check if any route segment matches the module (exact, contains, or shared prefix)
    const moduleMatches = routeSegments.some(seg => {
      if (seg === module) return true;
      if (seg.includes(module) || module.includes(seg)) return true;
      // Shared prefix of at least 5 characters
      if (seg.length >= 5 && module.length >= 5 && seg.substring(0, 5) === module.substring(0, 5)) return true;
      return false;
    });
    if (moduleMatches) {
      routeMatch = 1;
    }
  }

  // 3. HTTP method alignment
  let methodAlignment = 0;
  const inferredMethod = inferMethodFromTitle(
    testCase.title || testCase.Title || '',
    testCase.steps || testCase.Steps || ''
  );
  if (inferredMethod && call.method) {
    const callMethod = call.method.toUpperCase();
    if (callMethod === inferredMethod) {
      methodAlignment = 1;
    } else if (
      // PATCH and PUT are close enough
      (inferredMethod === 'PATCH' && callMethod === 'PUT') ||
      (inferredMethod === 'PUT' && callMethod === 'PATCH')
    ) {
      methodAlignment = 0.8;
    }
  } else if (!inferredMethod) {
    // Can't infer — give partial credit (no penalty)
    methodAlignment = 0.5;
  }

  // 4. Action keyword bonus — does the element text contain action keywords from the test case?
  let actionBonus = 0;
  const elementText = (call.elementText || '').toLowerCase();
  if (elementText) {
    const titleWords = (testCase.title || testCase.Title || '').toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 2 && !STOP_WORDS.has(w));

    const matchCount = titleWords.filter(w => elementText.includes(w)).length;
    actionBonus = titleWords.length > 0 ? Math.min(1, matchCount / Math.min(titleWords.length, 3)) : 0;
  }

  // Weighted combination
  const score =
    WEIGHTS.keywordOverlap * keywordOverlap +
    WEIGHTS.routeMatch * routeMatch +
    WEIGHTS.methodAlignment * methodAlignment +
    WEIGHTS.actionKeywordBonus * actionBonus;

  return Math.min(1, Math.max(0, score));
}

/**
 * Matches discovered API endpoints to test cases using contextual scoring.
 *
 * Algorithm:
 * 1. For each test case, extract keywords from title and steps
 * 2. For each API call, extract context words
 * 3. Compute match score for each (testCase, call) pair
 * 4. Apply threshold: if score < 0.5, leave endpoint empty
 * 5. If multiple calls score ≥ 0.5, assign only highest-scoring
 * 6. Same endpoint can be assigned to multiple test cases independently
 * 7. Assign both endpoint path and HTTP method
 *
 * @param {Array} testCases - Test cases to match (each has: id, module, title, steps, endpoints)
 * @param {Array} allApiCalls - All discovered calls with interaction context
 * @param {object} config - Suite config (for apiBase extraction if needed)
 * @returns {Array} Test cases with populated `endpoints` field
 *
 * Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7
 */
function matchEndpointsToTestCases(testCases, allApiCalls, config) {
  // Handle edge cases
  if (!testCases || testCases.length === 0) {
    return testCases || [];
  }
  if (!allApiCalls || allApiCalls.length === 0) {
    return testCases;
  }

  // Pre-compute call contexts for all API calls
  const callContexts = allApiCalls.map(call => extractCallContext(call));

  // Process each test case independently
  return testCases.map(testCase => {
    // Skip test cases that already have endpoints assigned
    if (testCase.endpoints && testCase.endpoints.trim()) {
      return testCase;
    }

    const testKeywords = extractTestCaseKeywords(testCase);

    // Score each API call against this test case
    let bestScore = 0;
    let bestCall = null;

    for (let i = 0; i < allApiCalls.length; i++) {
      const call = allApiCalls[i];
      const callContext = callContexts[i];

      const score = computeMatchScore(testCase, call, testKeywords, callContext);

      if (score > bestScore) {
        bestScore = score;
        bestCall = call;
      }
    }

    // Apply threshold
    if (bestScore < MIN_CONFIDENCE_THRESHOLD || !bestCall) {
      return testCase;
    }

    // Determine the HTTP method to assign
    const inferredMethod = inferMethodFromTitle(
      testCase.title || testCase.Title || '',
      testCase.steps || testCase.Steps || ''
    );
    const method = inferredMethod || (bestCall.method ? bestCall.method.toUpperCase() : 'GET');

    // Assign endpoint path + method
    const endpointPath = bestCall.path || '';
    return {
      ...testCase,
      endpoints: `${method} ${endpointPath}`
    };
  });
}

module.exports = {
  matchEndpointsToTestCases,
  // Export helpers for testing
  extractTestCaseKeywords,
  extractCallContext,
  computeMatchScore,
  inferMethodFromTitle,
  // Export constants for testing
  WEIGHTS,
  MIN_CONFIDENCE_THRESHOLD,
  METHOD_INFERENCE_MAP,
  STOP_WORDS
};
