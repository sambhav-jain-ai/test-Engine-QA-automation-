/**
 * endpointParser.js
 * ─────────────────
 * Reads the raw "Endpoints" cell from a test case row and produces
 * a structured list of { method, path, resolvedUrl } objects.
 *
 * Handles:
 *  - Single endpoint:   /api/admin/auth/login
 *  - Multiple (comma or newline separated):
 *      /api/admin/users/{id}/block, /api/admin/users/{id}/unblock
 *  - Path parameters:   /api/admin/resources/{id}
 *    → resolved against config.suites.fixtures or test data
 *  - Infers HTTP method from test case title/steps when not explicit
 */

'use strict';

// Map action keywords → HTTP method
const METHOD_HINTS = [
  // High-priority: test TYPE keywords that override action words
  { pattern: /\b(idempotent|duplicate.*submit|concurrency)\b/i, method: 'PATCH' },
  { pattern: /\b(sanitiz|injection|xss)\b/i, method: 'POST' },
  // Action keywords
  { pattern: /\b(create|add|upload|submit|post|send|generate|draft)\b/i, method: 'POST' },
  { pattern: /\b(update|patch|edit|change)\b/i, method: 'PATCH' },
  { pattern: /\b(approve|reject|resolve|toggle|block|unblock|suspend|escalate|mark)\b/i, method: 'POST' },
  { pattern: /\b(delete|remove)\b/i, method: 'DELETE' },
  { pattern: /\b(list|get|fetch|returns?|download|export|show|view)\b/i, method: 'GET' },
];

// Well-known path segments → HTTP method overrides
const PATH_METHOD_RULES = [
  // GET rules (must come before broader POST rules to win priority)
  { pattern: /\/bulk-upload\/template$/, method: 'GET' },
  { pattern: /\/(export|template|download)$/, method: 'GET' },
  { pattern: /\/(matrix|status-options|me|wallet|timeline|lookup)$/, method: 'GET' },
  { pattern: /\/documents\/[^/]+\/file$/, method: 'GET' },  // /documents/{id}/file → GET to fetch file
  { pattern: /\/documents$/, method: 'GET' },                // /documents → GET to list (POST only if upload detected in title)
  // POST rules
  { pattern: /\/(login|verify-otp|resend-otp|refresh|logout|resolve|approve|reject|escalate|block|unblock|suspend|publish|toggle|read-all|read|cover)$/, method: 'POST' },
  { pattern: /\/bulk-upload$/, method: 'POST' },
];

/**
 * Infer the HTTP method for a single path given test case context.
 * Priority: path rules > explicit text > title/steps heuristics > fallback GET
 *
 * When aiLayer is provided and confidence is low (default GET fallthrough or
 * conflicting keyword hints), the AI layer is consulted for a better inference.
 *
 * @param {string} endpointPath - The endpoint path
 * @param {object} testCase - Test case row data
 * @param {object} [aiLayer] - Optional AI layer instance (from createAiLayer)
 * @returns {string|Promise<string>} HTTP method (sync when no aiLayer, async when aiLayer used)
 */
function inferMethod(endpointPath, testCase, aiLayer) {
  const normalizedPath = endpointPath.toLowerCase();

  // 1. Hard path-based rules first (most reliable) — high confidence
  for (const rule of PATH_METHOD_RULES) {
    if (rule.pattern.test(normalizedPath)) return rule.method;
  }

  // 2. Special handling: if the path ends with /{id} or similar param segment → likely GET/PATCH/DELETE
  //    disambiguate with title text
  const blob = [
    testCase.title || testCase.Title || '',
    testCase.steps || testCase.Steps || '',
    testCase.expectedResult || testCase['Expected Result'] || ''
  ].join(' ').toLowerCase();

  // Collect all matching hints to detect conflicts
  const matchedMethods = [];
  for (const hint of METHOD_HINTS) {
    if (hint.pattern.test(blob)) {
      matchedMethods.push(hint.method);
    }
  }

  // Determine algorithmic result and confidence
  let algorithmicMethod;
  let isLowConfidence = false;

  if (matchedMethods.length === 0) {
    // No keyword matches at all — fallback GET (low confidence)
    algorithmicMethod = 'GET';
    isLowConfidence = true;
  } else if (matchedMethods.length === 1) {
    // Single clear match — high confidence
    algorithmicMethod = matchedMethods[0];
  } else {
    // Multiple matches — check for conflicts
    const uniqueMethods = [...new Set(matchedMethods)];
    if (uniqueMethods.length > 1) {
      // Conflicting hints — low confidence, use first match as algorithmic result
      algorithmicMethod = matchedMethods[0];
      isLowConfidence = true;
    } else {
      // All hints agree — high confidence
      algorithmicMethod = matchedMethods[0];
    }
  }

  // If no AI layer or feature disabled or confidence is high, return synchronously
  if (!aiLayer || !aiLayer.featureFlags || !aiLayer.featureFlags.methodInference || !isLowConfidence) {
    return algorithmicMethod;
  }

  // Low confidence + AI available: return a Promise that consults the AI layer
  return (async () => {
    try {
      const aiMethod = await aiLayer.inferMethod({
        endpoint: endpointPath,
        title: testCase.title || testCase.Title || '',
        steps: testCase.steps || testCase.Steps || '',
        expectedResult: testCase.expectedResult || testCase['Expected Result'] || '',
        testData: testCase.testData || testCase['Test Data'] || ''
      });

      // If AI returns a valid method, use it; otherwise keep algorithmic result
      if (aiMethod) {
        return aiMethod;
      }
    } catch {
      // AI call failed — graceful degradation, use algorithmic result
    }
    return algorithmicMethod;
  })();
}

/**
 * Resolve path parameters like {vehicleId}, {idOrCode}, {id} etc.
 * Uses: responseChain resourceIds > testData > fixtures > defaults.
 *
 * When aiLayer is provided and a parameter falls back to "1", the AI layer
 * is consulted for a better resolution using available fixture and chain IDs.
 *
 * @param {string} endpointPath - The endpoint path with {param} placeholders
 * @param {object} testCase - Test case row data
 * @param {object} config - Suite config
 * @param {object} responseChain - Response chain with resourceIds
 * @param {object} [aiLayer] - Optional AI layer instance (from createAiLayer)
 * @returns {string|Promise<string>} Resolved path (sync when no AI needed, async when AI consulted)
 */
function resolvePathParams(endpointPath, testCase, config, responseChain, aiLayer) {
  const fixtures = config?.suites?.fixtures || {};
  const testData = parseTestData(testCase.testData || testCase['Test Data'] || '');
  const resourceIds = responseChain?.resourceIds || {};

  // Track which params resolved to "1" (fallback) for potential AI resolution
  const fallbackParams = [];

  const resolved = endpointPath.replace(/\{([^}]+)\}/g, (_match, paramName) => {
    const key = paramName.toLowerCase();

    // Try testData first (most specific — user explicitly provided it)
    const tdMatch = Object.entries(testData).find(
      ([k]) => k.toLowerCase() === key || k.toLowerCase().includes(key)
    );
    if (tdMatch) return encodeURIComponent(tdMatch[1]);

    // ── Try dynamic resource IDs from response chain ──────────────────────
    // Determine resource type from the path context
    const pathBefore = endpointPath.split(`{${paramName}`)[0].toLowerCase();
    const pathSegments = pathBefore.split('/').filter(s => s && !/^(api|v\d+|admin|public|internal|auth|service)$/.test(s));
    const resourceSegment = pathSegments[pathSegments.length - 1] || '';

    // Direct match: if resourceIds has this exact resource type
    if (resourceIds[resourceSegment]) return resourceIds[resourceSegment];

    // Plural match: "user" → check "users"
    if (resourceIds[resourceSegment + 's']) return resourceIds[resourceSegment + 's'];

    // Singular → plural for typed params: {productId} → "product" → check "products"
    const singularKey = key.replace(/id$/i, '');
    if (singularKey && singularKey.length > 1) {
      // Check: productId → products
      if (resourceIds[singularKey + 's']) return resourceIds[singularKey + 's'];
      if (resourceIds[singularKey]) return resourceIds[singularKey];
      // Fuzzy: check any resource type that starts with the singular
      for (const [resType, resId] of Object.entries(resourceIds)) {
        if (resType.startsWith(singularKey) || singularKey.startsWith(resType.replace(/s$/, ''))) {
          return resId;
        }
      }
    }
    // ─────────────────────────────────────────────────────────────────────

    // Try exact fixture key match
    if (fixtures[paramName]) return fixtures[paramName];

    // For {idOrCode} or similar composite params — use generic lookup
    if (key === 'idorcode' || key === 'id') {
      // Check responseChain for any matching resource IDs based on the path
      const pathBefore = endpointPath.split(`{${paramName}`)[0].toLowerCase();
      const pathSegs = pathBefore.split('/').filter(s => s && s.length > 1);
      const entitySeg = pathSegs[pathSegs.length - 1] || '';
      const singularEntity = entitySeg.replace(/s$/, '');
      
      // Try responseChain
      if (resourceIds[entitySeg]) return resourceIds[entitySeg];
      if (resourceIds[singularEntity + 'Id']) return resourceIds[singularEntity + 'Id'];
      if (resourceIds[singularEntity]) return resourceIds[singularEntity];
      
      // Try fixtures
      if (fixtures[singularEntity + 'Id']) return fixtures[singularEntity + 'Id'];
      if (fixtures['active' + singularEntity.charAt(0).toUpperCase() + singularEntity.slice(1) + 'Id']) {
        return fixtures['active' + singularEntity.charAt(0).toUpperCase() + singularEntity.slice(1) + 'Id'];
      }
      
      const fallback = fixtures.defaultId || '1';
      if (fallback === '1') fallbackParams.push(paramName);
      return fallback;
    }

    // Try case-insensitive fixture key match
    const fixtureKeys = Object.keys(fixtures);
    const exactMatch = fixtureKeys.find(k => k.toLowerCase() === key);
    if (exactMatch) return fixtures[exactMatch];

    // Try partial match: {id} → look at the path context to determine which entity
    if (key === 'id') {
      // Determine entity type from the path preceding the {id}
      const pathBefore = endpointPath.split(`{${paramName}`)[0].toLowerCase();
      
      // Generic algorithm: extract the entity type from the last meaningful path segment
      const entitySegments = pathBefore.split('/').filter(s => s && s.length > 1);
      const entitySegment = entitySegments[entitySegments.length - 1] || '';
      
      // Derive singular form (simple: strip trailing 's')
      const singular = entitySegment.replace(/s$/, '');
      const entityIdKey = singular + 'Id';
      
      // 1. Check responseChain resourceIds for this entity
      if (resourceIds[entitySegment]) return resourceIds[entitySegment];
      if (resourceIds[entityIdKey]) return resourceIds[entityIdKey];
      if (resourceIds[singular]) return resourceIds[singular];
      // Plural variant
      if (resourceIds[entitySegment + 's']) return resourceIds[entitySegment + 's'];
      
      // 2. Check fixtures for this entity
      if (fixtures[entityIdKey]) return fixtures[entityIdKey];
      if (fixtures[entitySegment + 'Id']) return fixtures[entitySegment + 'Id'];
      if (fixtures[singular + 'Id']) return fixtures[singular + 'Id'];
      
      // 3. Fuzzy match: check any resourceId key that contains the entity name
      for (const [resType, resId] of Object.entries(resourceIds)) {
        if (resType.toLowerCase().includes(singular) || singular.includes(resType.replace(/s$/, '').toLowerCase())) {
          return resId;
        }
      }
      
      // 4. Fuzzy fixture match
      const fixtureMatch = Object.keys(fixtures).find(k => k.toLowerCase().includes(singular));
      if (fixtureMatch) return fixtures[fixtureMatch];

      // 5. Fall back to defaultId or "1" — AI will handle via resolvePathParam()
      const defaultVal = fixtures.defaultId || '1';
      if (defaultVal === '1') fallbackParams.push(paramName);
      return defaultVal;
    }

    // Try fuzzy match: entityId → fixtures.entityId
    const fk = fixtureKeys.find(k => k.toLowerCase().includes(key.replace('id', '')));
    if (fk) return fixtures[fk];

    // Generic fallbacks
    if (/id$/.test(key)) {
      // Only use defaultId if it's from the same service domain
      // Don't use a booking UUID for variantColorId, etc.
      const val = fixtures[`${singularKey}Id`] || fixtures[key] || fixtures.defaultId || '1';
      if (val === '1') fallbackParams.push(paramName);
      return val;
    }
    if (key === 'idorcode') {
      const val = fixtures.defaultId || '1';
      if (val === '1') fallbackParams.push(paramName);
      return val;
    }

    const finalVal = fixtures[key] || '1';
    if (finalVal === '1') fallbackParams.push(paramName);
    return finalVal;
  });

  // If no AI layer, feature disabled, or no fallback params — return synchronously
  if (!aiLayer || !aiLayer.featureFlags || !aiLayer.featureFlags.pathResolution || fallbackParams.length === 0) {
    return resolved;
  }

  // AI available and we have params that fell back to "1" — resolve them asynchronously
  return (async () => {
    let aiResolved = resolved;
    const fixtureIdsList = Object.values(fixtures).filter(v => typeof v === 'string' && v.length > 1);

    for (const paramName of fallbackParams) {
      try {
        const aiResult = await aiLayer.resolvePathParam({
          endpoint: endpointPath,
          paramName,
          fixtureIds: fixtureIdsList,
          responseChainIds: resourceIds
        });

        // If AI returns a valid ID, replace the "1" in the resolved path
        if (aiResult && typeof aiResult === 'string' && aiResult.trim().length > 0) {
          // Replace the first occurrence of "1" that corresponds to this param's position
          // Since we resolved left-to-right and the fallback was "1", we can do a targeted replace
          aiResolved = aiResolved.replace(/\/1(?=\/|$)/, `/${aiResult.trim()}`);
        }
      } catch {
        // AI call failed — keep the fallback "1" (graceful degradation)
      }
    }

    return aiResolved;
  })();
}

/**
 * Parse "key=val; key2=val2" or JSON object string into an object.
 * Also handles "key=val and key2=val2" style.
 */
function parseTestData(raw) {
  const text = String(raw || '').trim();
  if (!text || text === '{}' || /^(none|n\/a|-)$/i.test(text)) return {};
  if (text.startsWith('{')) {
    try { return JSON.parse(text); } catch {}
  }
  const obj = {};
  // Split on semicolons, newlines, or " and "
  text.split(/[;\n]|\s+and\s+/i).map(p => p.trim()).filter(Boolean).forEach(part => {
    const eqIdx = part.indexOf('=');
    if (eqIdx > 0) {
      const k = part.slice(0, eqIdx).trim();
      const v = part.slice(eqIdx + 1).trim();
      if (k && !/\s/.test(k)) { // key must not contain spaces
        obj[k] = v;
      }
    }
  });
  return obj;
}

/**
 * Build the full URL from base + path + optional query params from test data.
 *
 * @param {string} endpointPath - The raw endpoint path
 * @param {object} testCase - Test case row data
 * @param {object} config - Suite config
 * @param {object} responseChain - Response chain with resourceIds
 * @param {object} [aiLayer] - Optional AI layer instance
 * @returns {string|Promise<string>} Full URL (sync when no AI needed, async when AI consulted)
 */
function buildUrl(endpointPath, testCase, config, responseChain, aiLayer) {
  let apiBase = (
    config?.suites?.api?.baseUrl ||
    config?.api?.baseUrl ||
    ''
  ).replace(/\/$/, '');

  // Fix malformed URLs (http:/ → http://)
  apiBase = apiBase.replace(/^(https?):\/([^/])/, '$1://$2');

  const resolvedResult = resolvePathParams(endpointPath, testCase, config, responseChain, aiLayer);
  const testData = parseTestData(testCase.testData || testCase['Test Data'] || '');

  // Helper that builds the final URL from a resolved path string
  const buildFinalUrl = (resolved) => {
    // Avoid double-prefixing: if apiBase ends with the start of the path, don't duplicate
    // e.g. apiBase = "http://host/api" and path = "/api/identity/..." → strip leading /api from path
    let effectivePath = resolved;
    try {
      const basePathname = new URL(apiBase).pathname.replace(/\/$/, '');
      if (basePathname && effectivePath.startsWith(basePathname)) {
        effectivePath = effectivePath.slice(basePathname.length);
      }
    } catch {}

    // For GET endpoints, append testData as query params
    // BUT exclude keys that were already consumed as path parameters
    const isGet = inferMethod(endpointPath, testCase) === 'GET';
    let queryString = '';
    if (isGet && Object.keys(testData).length > 0) {
      // Determine which keys were used for path param resolution
      const pathParamNames = new Set();
      (endpointPath.match(/\{([^}]+)\}/g) || []).forEach(match => {
        pathParamNames.add(match.slice(1, -1).toLowerCase());
      });

      const safeData = {};
      for (const [k, v] of Object.entries(testData)) {
        const str = String(v);
        // Skip if key matches a path param name (already resolved in URL path)
        if (pathParamNames.has(k.toLowerCase())) continue;
        // Skip placeholder/generic values
        if (str && !/^(none|n\/a|-|valid.*|auth.*|bearer.*|jwt.*|token.*)$/i.test(str) && str.length < 100) {
          safeData[k] = str;
        }
      }
      if (Object.keys(safeData).length > 0) {
        queryString = `?${new URLSearchParams(safeData).toString()}`;
      }
    }

    // If no query params from testData, check if testData has key=value style data
    // that wasn't parsed (e.g. free-text descriptions). Let the endpoint run without
    // extra query params — if it fails, adaptiveRetry + AI will handle it.
    

    return `${apiBase}${effectivePath}${queryString}`;
  };

  // If resolvePathParams returned a Promise (AI consultation needed), handle async
  if (resolvedResult && typeof resolvedResult.then === 'function') {
    return resolvedResult.then(buildFinalUrl);
  }

  return buildFinalUrl(resolvedResult);
}

/**
 * Parse the Endpoints cell into an array of endpoint descriptors.
 * Each descriptor: { path, method, url, parameterized, rawPath }
 *
 * @param {object} testCase - Test case row data
 * @param {object} config - Suite config
 * @param {object} responseChain - Response chain with resourceIds
 * @param {object} [aiLayer] - Optional AI layer instance for augmentation
 * @returns {Array|Promise<Array>} Array of endpoint descriptors (async when AI is consulted)
 */
function parseEndpoints(testCase, config, responseChain, aiLayer) {
  const rawCell = (
    testCase.endpoints ||
    testCase.Endpoints ||
    testCase.endpoint ||
    testCase.Endpoint ||
    ''
  ).toString().trim();

  if (!rawCell) return [];

  // Split on commas or newlines (but not commas inside braces)
  const parts = rawCell
    .split(/,(?![^{]*})|\n/)
    .map(p => p.trim())
    .filter(Boolean);

  // Check if any result might be a Promise (AI layer provided)
  if (!aiLayer) {
    // Synchronous path — no AI layer, behavior identical to before
    return parts.map(rawPath => {
      // Strip embedded HTTP method prefix (e.g., "POST /auth/register" → "/auth/register")
      const { method: embeddedMethod, path: cleanPath } = extractEmbeddedMethod(rawPath);
      const method = embeddedMethod || inferMethod(cleanPath, testCase);
      const parameterized = /\{[^}]+\}/.test(cleanPath);
      const url = buildUrl(cleanPath, testCase, config, responseChain);

      return { rawPath: cleanPath, path: cleanPath, method, url, parameterized };
    });
  }

  // Async path — AI layer provided, methods/URLs may be Promises
  return (async () => {
    const results = [];
    for (const rawPath of parts) {
      // Strip embedded HTTP method prefix
      const { method: embeddedMethod, path: cleanPath } = extractEmbeddedMethod(rawPath);
      const methodResult = embeddedMethod || inferMethod(cleanPath, testCase, aiLayer);
      const parameterized = /\{[^}]+\}/.test(cleanPath);
      const urlResult = buildUrl(cleanPath, testCase, config, responseChain, aiLayer);

      // Await if Promises were returned
      const method = typeof methodResult === 'object' && methodResult && typeof methodResult.then === 'function'
        ? await methodResult
        : methodResult;
      const url = typeof urlResult === 'object' && urlResult && typeof urlResult.then === 'function'
        ? await urlResult
        : urlResult;

      results.push({ rawPath: cleanPath, path: cleanPath, method, url, parameterized });
    }
    return results;
  })();
}

/**
 * Extract an embedded HTTP method prefix from an endpoint string.
 * Handles formats like "POST /auth/register" or "GET /api/users"
 * returned by AI inference.
 *
 * @param {string} rawPath - Raw endpoint string potentially containing "METHOD /path"
 * @returns {{ method: string|null, path: string }} Extracted method and clean path
 */
function extractEmbeddedMethod(rawPath) {
  const match = rawPath.match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(.+)$/i);
  if (match) {
    let path = match[2].trim();
    // Ensure path starts with /
    if (!path.startsWith('/')) path = '/' + path;
    return { method: match[1].toUpperCase(), path };
  }
  return { method: null, path: rawPath };
}

module.exports = { parseEndpoints, inferMethod, resolvePathParams, parseTestData, buildUrl, extractEmbeddedMethod };
