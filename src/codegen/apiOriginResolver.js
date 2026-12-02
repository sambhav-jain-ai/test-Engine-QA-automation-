/**
 * apiOriginResolver.js — API Origin Resolution
 * ─────────────────────────────────────────────
 * Analyzes captured network traffic to identify the backend API origin.
 * Groups calls by origin, excludes non-API origins (analytics, CDN-heavy),
 * scores remaining by API-like characteristics, and selects the best candidate.
 *
 * Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7
 */

'use strict';

/**
 * Known analytics/tracking hostnames that should never be considered as API origins.
 */
const ANALYTICS_HOSTNAMES = [
  'google-analytics.com',
  'googletagmanager.com',
  'hotjar.com',
  'sentry.io',
  'cdn.segment.com',
  'connect.facebook.net'
];

/**
 * Static content types that indicate non-API (CDN/frontend) responses.
 * Used to detect CDN-heavy origins (>90% static content).
 */
const STATIC_CONTENT_TYPE_PATTERNS = [
  /^text\/html/i,
  /^text\/css/i,
  /^application\/javascript/i,
  /^image\//i,
  /^font\//i
];

/**
 * Checks if a hostname matches any known analytics service.
 * Supports exact match and subdomain match.
 * @param {string} hostname
 * @returns {boolean}
 */
function isAnalyticsHostname(hostname) {
  const lower = hostname.toLowerCase();
  for (const analytics of ANALYTICS_HOSTNAMES) {
    if (lower === analytics || lower.endsWith('.' + analytics)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks if a content-type string matches a static content pattern.
 * @param {string|null} contentType
 * @returns {boolean}
 */
function isStaticContentType(contentType) {
  if (!contentType) return false;
  return STATIC_CONTENT_TYPE_PATTERNS.some(pattern => pattern.test(contentType));
}

/**
 * Checks if a content-type indicates JSON response.
 * @param {string|null} contentType
 * @returns {boolean}
 */
function isJsonContentType(contentType) {
  if (!contentType) return false;
  return /application\/json/i.test(contentType);
}

/**
 * Checks if an HTTP method is non-GET (POST, PUT, PATCH, DELETE).
 * @param {string} method
 * @returns {boolean}
 */
function isNonGetMethod(method) {
  const upper = (method || '').toUpperCase();
  return upper !== 'GET' && upper !== 'HEAD' && upper !== 'OPTIONS';
}

/**
 * Resolves the backend API origin from captured network traffic.
 *
 * Algorithm:
 * 1. Group all calls by origin (scheme + hostname + port)
 * 2. Exclude known non-API origins (analytics, CDN-heavy with >90% static)
 * 3. Score remaining: nonGetCount + jsonCount
 * 4. An origin qualifies only if it has at least 2 requests that are JSON or non-GET
 * 5. Select highest-scoring; tiebreaker: highest total request count
 * 6. Single-origin fallback: use if ≥1 JSON response or non-GET request
 * 7. Return empty apiBase if no candidate qualifies
 *
 * @param {Array} allCalls - All captured network calls from trafficInterceptor
 * @param {string} frontendOrigin - The known frontend origin (to help exclude)
 * @returns {{ apiBase: string, confidence: number, reasoning: string }}
 *
 * Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7
 */
function resolveApiOrigin(allCalls, frontendOrigin) {
  // Handle empty input
  if (!allCalls || allCalls.length === 0) {
    console.warn('[API-ORIGIN-RESOLVER] No network calls to analyze — cannot resolve API origin.');
    return { apiBase: '', confidence: 0, reasoning: 'No network calls captured.' };
  }

  // Step 1: Group calls by origin
  const originGroups = new Map();
  for (const call of allCalls) {
    const origin = call.origin;
    if (!origin) continue;
    if (!originGroups.has(origin)) {
      originGroups.set(origin, []);
    }
    originGroups.get(origin).push(call);
  }

  if (originGroups.size === 0) {
    console.warn('[API-ORIGIN-RESOLVER] No valid origins found in captured traffic.');
    return { apiBase: '', confidence: 0, reasoning: 'No valid origins found in captured traffic.' };
  }

  // Step 2: Exclude known non-API origins
  const candidateOrigins = new Map();

  for (const [origin, calls] of originGroups) {
    let hostname;
    try {
      const url = new URL(origin);
      hostname = url.hostname;
    } catch {
      continue;
    }

    // Exclude analytics hostnames
    if (isAnalyticsHostname(hostname)) {
      continue;
    }

    // Exclude CDN-heavy origins (>90% static content)
    const totalCalls = calls.length;
    const staticCount = calls.filter(c => isStaticContentType(c.contentType)).length;
    if (totalCalls > 0 && (staticCount / totalCalls) > 0.9) {
      continue;
    }

    candidateOrigins.set(origin, calls);
  }

  // Step 6: Single-origin fallback
  if (candidateOrigins.size === 1) {
    const [origin, calls] = [...candidateOrigins.entries()][0];
    const hasJson = calls.some(c => isJsonContentType(c.contentType));
    const hasNonGet = calls.some(c => isNonGetMethod(c.method));

    if (hasJson || hasNonGet) {
      const jsonCount = calls.filter(c => isJsonContentType(c.contentType)).length;
      const nonGetCount = calls.filter(c => isNonGetMethod(c.method)).length;
      const confidence = Math.min(1, (jsonCount + nonGetCount) / Math.max(calls.length, 1));
      return {
        apiBase: origin,
        confidence: Math.round(confidence * 100) / 100,
        reasoning: `Single origin detected with ${jsonCount} JSON response(s) and ${nonGetCount} non-GET request(s). Using as API base.`
      };
    }

    // Single origin but no qualifying requests
    console.warn('[API-ORIGIN-RESOLVER] Single origin has no JSON responses or non-GET requests — cannot confirm as API.');
    return {
      apiBase: '',
      confidence: 0,
      reasoning: 'Single origin detected but has no JSON responses or non-GET requests. Cannot confirm as API origin.'
    };
  }

  // No candidates left after exclusion
  if (candidateOrigins.size === 0) {
    console.warn('[API-ORIGIN-RESOLVER] All origins excluded — no API origin candidate found.');
    return { apiBase: '', confidence: 0, reasoning: 'All origins were excluded (analytics or CDN-heavy). No API candidate found.' };
  }

  // Step 3 & 4: Score remaining origins
  const scored = [];
  for (const [origin, calls] of candidateOrigins) {
    const nonGetCount = calls.filter(c => isNonGetMethod(c.method)).length;
    const jsonCount = calls.filter(c => isJsonContentType(c.contentType)).length;
    const totalCount = calls.length;
    const score = nonGetCount + jsonCount;

    // An origin qualifies only if it has at least 2 qualifying requests
    if (score < 2) {
      continue;
    }

    scored.push({ origin, nonGetCount, jsonCount, totalCount, score });
  }

  if (scored.length === 0) {
    console.warn('[API-ORIGIN-RESOLVER] No origin met the minimum qualification threshold (≥2 JSON or non-GET requests).');
    return {
      apiBase: '',
      confidence: 0,
      reasoning: 'No origin has at least 2 JSON-returning or non-GET requests. Cannot identify API origin.'
    };
  }

  // Step 5: Sort by score (desc), then by totalCount (desc) as tiebreaker
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.totalCount - a.totalCount;
  });

  const winner = scored[0];
  const totalApiSignals = winner.score;
  const confidence = Math.min(1, totalApiSignals / Math.max(winner.totalCount, 1));

  return {
    apiBase: winner.origin,
    confidence: Math.round(confidence * 100) / 100,
    reasoning: `Selected origin with highest API score: ${winner.nonGetCount} non-GET request(s) + ${winner.jsonCount} JSON response(s) = ${winner.score} (total requests: ${winner.totalCount}).`
  };
}

module.exports = {
  resolveApiOrigin,
  // Export helpers for testing
  isAnalyticsHostname,
  isStaticContentType,
  isJsonContentType,
  isNonGetMethod,
  ANALYTICS_HOSTNAMES,
  STATIC_CONTENT_TYPE_PATTERNS
};
