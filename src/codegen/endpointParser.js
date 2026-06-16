/**
 * endpointParser.js
 * ─────────────────
 * Reads the raw "Endpoints" cell from a test case row and produces
 * a structured list of { method, path, resolvedUrl } objects.
 *
 * Handles:
 *  - Single endpoint:   /api/identity/admin/auth/login
 *  - Multiple (comma or newline separated):
 *      /api/core/admin/riders/{id}/block, /api/core/admin/riders/{id}/unblock
 *  - Path parameters:   /api/core/admin/bookings/{idOrCode}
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
 */
function inferMethod(endpointPath, testCase) {
  const normalizedPath = endpointPath.toLowerCase();

  // 1. Hard path-based rules first (most reliable)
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

  for (const hint of METHOD_HINTS) {
    if (hint.pattern.test(blob)) return hint.method;
  }

  // 3. Fallback
  return 'GET';
}

/**
 * Resolve path parameters like {vehicleId}, {idOrCode}, {id} etc.
 * Uses: responseChain resourceIds > testData > fixtures > defaults.
 */
function resolvePathParams(endpointPath, testCase, config, responseChain) {
  const fixtures = config?.suites?.fixtures || {};
  const testData = parseTestData(testCase.testData || testCase['Test Data'] || '');
  const resourceIds = responseChain?.resourceIds || {};

  return endpointPath.replace(/\{([^}]+)\}/g, (_match, paramName) => {
    const key = paramName.toLowerCase();

    // Try testData first (most specific — user explicitly provided it)
    const tdMatch = Object.entries(testData).find(
      ([k]) => k.toLowerCase() === key || k.toLowerCase().includes(key)
    );
    if (tdMatch) return encodeURIComponent(tdMatch[1]);

    // ── Try dynamic resource IDs from response chain ──────────────────────
    // Determine resource type from the path context
    const pathBefore = endpointPath.split(`{${paramName}`)[0].toLowerCase();
    const pathSegments = pathBefore.split('/').filter(s => s && !/^(api|v\d|admin|core|identity|catalog|ops|notification)$/.test(s));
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

    // For booking {idOrCode} on PATCH/POST — prefer activeBookingId if available
    if ((key === 'idorcode' || key === 'id') && /booking/i.test(endpointPath)) {
      const method = inferMethod(endpointPath, testCase);
      // Try responseChain booking IDs first (captured from earlier GET/list responses)
      if (resourceIds.bookings) return resourceIds.bookings;
      if (resourceIds.bookingId) return resourceIds.bookingId;
      if ((method === 'PATCH' || method === 'POST') && fixtures.activeBookingId) {
        return fixtures.activeBookingId;
      }
      return fixtures.bookingId || fixtures.defaultId || '1';
    }

    // For {bookingId} specifically - also check responseChain
    if (key === 'bookingid') {
      if (resourceIds.bookings) return resourceIds.bookings;
      if (resourceIds.bookingId) return resourceIds.bookingId;
      return fixtures.bookingId || fixtures.defaultId || '1';
    }

    // Try case-insensitive fixture key match
    const fixtureKeys = Object.keys(fixtures);
    const exactMatch = fixtureKeys.find(k => k.toLowerCase() === key);
    if (exactMatch) return fixtures[exactMatch];

    // Try partial match: {id} → look at the path context to determine which entity
    if (key === 'id') {
      // Determine entity type from the path preceding the {id}
      const pathBefore = endpointPath.split(`{${paramName}`)[0].toLowerCase();
      
      // Check responseChain first for real IDs
      if (/rider/.test(pathBefore) && (resourceIds.riders || resourceIds.riderId)) return resourceIds.riders || resourceIds.riderId || fixtures.riderId || '1';
      if (/vehicle/.test(pathBefore) && (resourceIds.vehicles || resourceIds.vehicleId)) return resourceIds.vehicles || resourceIds.vehicleId || fixtures.vehicleId || '1';
      if (/booking/.test(pathBefore) && (resourceIds.bookings || resourceIds.bookingId)) return resourceIds.bookings || resourceIds.bookingId || fixtures.bookingId || '1';
      if (/role/.test(pathBefore) && (resourceIds.roles || resourceIds.roleId)) return resourceIds.roles || resourceIds.roleId || fixtures.roleId || '1';
      if (/flag/.test(pathBefore) && (resourceIds.flags || resourceIds.flagId)) return resourceIds.flags || resourceIds.flagId || fixtures.flagId || '1';
      if (/maintenance/.test(pathBefore) && (resourceIds.maintenance || resourceIds.maintenanceId)) return resourceIds.maintenance || resourceIds.maintenanceId || fixtures.maintenanceId || '1';
      if (/campaign/.test(pathBefore) && (resourceIds.campaigns || resourceIds.campaignId)) return resourceIds.campaigns || resourceIds.campaignId || fixtures.campaignId || '1';
      if (/station/.test(pathBefore) && (resourceIds.stations || resourceIds.stationId)) return resourceIds.stations || resourceIds.stationId || fixtures.stationId || '1';
      if (/hub/.test(pathBefore) && (resourceIds.hubs || resourceIds.hubId)) return resourceIds.hubs || resourceIds.hubId || fixtures.hubId || '1';
      if (/user/.test(pathBefore) && (resourceIds.users || resourceIds.userId)) return resourceIds.users || resourceIds.userId || fixtures.userId || '1';
      if (/variant.?color/.test(pathBefore) && (resourceIds['variant-colors'] || resourceIds.variantColorId)) return resourceIds['variant-colors'] || resourceIds.variantColorId || fixtures.variantColorId || '1';

      // Fallback to fixtures
      if (/rider/.test(pathBefore)) return fixtures.riderId || '1';
      if (/vehicle/.test(pathBefore)) return fixtures.vehicleId || '1';
      if (/booking/.test(pathBefore)) return fixtures.bookingId || '1';
      if (/role/.test(pathBefore)) return fixtures.roleId || '1';
      if (/flag/.test(pathBefore)) return fixtures.flagId || '1';
      if (/maintenance/.test(pathBefore)) return fixtures.maintenanceId || '1';
      if (/campaign/.test(pathBefore)) return fixtures.campaignId || '1';
      if (/station/.test(pathBefore)) return fixtures.stationId || '1';
      if (/hub/.test(pathBefore)) return fixtures.hubId || '1';
      if (/user/.test(pathBefore)) return fixtures.userId || '1';
      if (/variant.?color/.test(pathBefore)) return fixtures.variantColorId || '1';
      return fixtures.defaultId || '1';
    }

    // Try fuzzy match: bookingId → fixtures.bookingId
    const fk = fixtureKeys.find(k => k.toLowerCase().includes(key.replace('id', '')));
    if (fk) return fixtures[fk];

    // Generic fallbacks
    if (/id$/.test(key)) {
      // Only use defaultId if it's from the same service domain
      // Don't use a booking UUID for variantColorId, etc.
      return fixtures[`${singularKey}Id`] || fixtures[key] || fixtures.defaultId || '1';
    }
    if (key === 'idorcode') return fixtures.bookingId || '1';

    return fixtures[key] || '1';
  });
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
 */
function buildUrl(endpointPath, testCase, config, responseChain) {
  let apiBase = (
    config?.suites?.api?.baseUrl ||
    config?.api?.baseUrl ||
    ''
  ).replace(/\/$/, '');

  // Fix malformed URLs (http:/ → http://)
  apiBase = apiBase.replace(/^(https?):\/([^/])/, '$1://$2');

  const resolved = resolvePathParams(endpointPath, testCase, config, responseChain);
  const testData = parseTestData(testCase.testData || testCase['Test Data'] || '');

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

  // Inject required query params for known endpoints that need them
  if (isGet && !queryString) {
    const fixtures = config?.suites?.fixtures || {};
    const resourceIds = responseChain?.resourceIds || {};
    const lowerPath = endpointPath.toLowerCase();
    if (/permissions\/matrix/.test(lowerPath)) {
      const roleId = resourceIds.roles || resourceIds.roleId || fixtures.roleId || '1';
      queryString = `?roleId=${roleId}`;
    } else if (/intellicar\/lookup/.test(lowerPath)) {
      const vehicleId = resourceIds.vehicles || resourceIds.vehicleId || fixtures.vehicleId || '1';
      queryString = `?vehicleId=${vehicleId}`;
    }
  }

  return `${apiBase}${effectivePath}${queryString}`;
}

/**
 * Parse the Endpoints cell into an array of endpoint descriptors.
 * Each descriptor: { path, method, url, parameterized, rawPath }
 */
function parseEndpoints(testCase, config, responseChain) {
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

  return parts.map(rawPath => {
    const method = inferMethod(rawPath, testCase);
    const parameterized = /\{[^}]+\}/.test(rawPath);
    const url = buildUrl(rawPath, testCase, config, responseChain);

    return { rawPath, path: rawPath, method, url, parameterized };
  });
}

module.exports = { parseEndpoints, inferMethod, resolvePathParams, parseTestData, buildUrl };
