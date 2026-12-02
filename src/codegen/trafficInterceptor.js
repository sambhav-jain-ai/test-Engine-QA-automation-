const { URL } = require("url");

/**
 * Static asset file extensions to exclude from traffic capture.
 * Matches requirement 3.3.
 */
const STATIC_ASSET_EXTENSIONS = new Set([
  ".js", ".css", ".png", ".jpg", ".jpeg", ".gif",
  ".svg", ".woff", ".woff2", ".ttf", ".eot", ".ico", ".map"
]);

/**
 * Default analytics/tracking hostnames to exclude.
 * Matches requirement 3.4.
 */
const DEFAULT_EXCLUDED_HOSTNAMES = [
  "google-analytics.com",
  "googletagmanager.com",
  "www.facebook.com",
  "connect.facebook.net",
  "hotjar.com",
  "sentry.io",
  "cdn.segment.com"
];

/**
 * Path prefixes to exclude for specific hostnames (e.g. facebook pixel).
 * Only requests matching both the hostname AND the path prefix are excluded.
 */
const EXCLUDED_HOSTNAME_PATHS = {
  "www.facebook.com": "/tr"
};

/**
 * Analytics/tracking path patterns that are proxied through first-party domains.
 * These paths are used by analytics services (e.g., GA4 server-side proxy)
 * served on the same origin as the frontend to bypass ad blockers.
 * Matched against any hostname.
 */
const EXCLUDED_ANALYTICS_PATHS = [
  "/g/collect",       // Google Analytics 4 first-party proxy
  "/j/collect",       // Google Analytics Universal first-party proxy
  "/_vercel/insights", // Vercel Analytics
  "/_next/data"        // Next.js data fetching (not API)
];

/**
 * Checks if a URL targets a static asset based on file extension.
 * @param {string} urlStr - Full URL string
 * @returns {boolean}
 */
function isStaticAsset(urlStr) {
  try {
    const url = new URL(urlStr);
    const pathname = url.pathname;
    const lastDot = pathname.lastIndexOf(".");
    if (lastDot === -1) return false;
    const ext = pathname.slice(lastDot).toLowerCase();
    // Strip query string fragments from extension
    const cleanExt = ext.split("?")[0];
    return STATIC_ASSET_EXTENSIONS.has(cleanExt);
  } catch {
    return false;
  }
}

/**
 * Checks if a URL targets an excluded analytics/tracking hostname.
 * @param {string} urlStr - Full URL string
 * @param {string[]} excludedHostnames - List of hostnames to exclude
 * @returns {boolean}
 */
function isExcludedHostname(urlStr, excludedHostnames) {
  try {
    const url = new URL(urlStr);
    const hostname = url.hostname.toLowerCase();

    for (const excluded of excludedHostnames) {
      const excludedLower = excluded.toLowerCase();
      // Check if hostname matches exactly or is a subdomain
      if (hostname === excludedLower || hostname.endsWith("." + excludedLower)) {
        // If there's a path constraint for this hostname, check it
        const pathConstraint = EXCLUDED_HOSTNAME_PATHS[excludedLower];
        if (pathConstraint) {
          if (url.pathname.startsWith(pathConstraint)) {
            return true;
          }
          // Hostname matches but path doesn't — don't exclude
          continue;
        }
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Checks if a URL targets a known first-party analytics proxy path.
 * These are analytics endpoints served from the same origin as the frontend
 * (e.g., GA4 server-side proxy at /g/collect).
 * @param {string} urlStr - Full URL string
 * @returns {boolean}
 */
function isExcludedAnalyticsPath(urlStr) {
  try {
    const url = new URL(urlStr);
    const pathname = url.pathname.toLowerCase();
    return EXCLUDED_ANALYTICS_PATHS.some(path => pathname.startsWith(path.toLowerCase()));
  } catch {
    return false;
  }
}

/**
 * Creates a TrafficInterceptor that captures ALL fetch/XHR traffic
 * regardless of origin, applying only static-asset and analytics-hostname exclusions.
 *
 * Does NOT filter by /api/ or /rest/ path substrings.
 * Records failed requests with failure reason (never discards them).
 *
 * Wraps the capture pattern from networkRecorder.js but with broader rules.
 *
 * @param {object} opts
 * @param {string} opts.frontendBaseUrl - Frontend origin URL (for reference, not for filtering)
 * @param {string[]} [opts.excludedHostnames] - Additional hostnames to exclude beyond defaults
 * @returns {{ attachToPage, startInteraction, stopInteraction, getAllCalls, getCallsForInteraction }}
 *
 * Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7
 */
function createTrafficInterceptor({ frontendBaseUrl, excludedHostnames = [] }) {
  // Merge default excluded hostnames with user-provided ones
  const allExcludedHostnames = [
    ...DEFAULT_EXCLUDED_HOSTNAMES,
    ...excludedHostnames
  ];

  const MAX_BODY_CHARS = 8000;

  // Internal state
  const calls = [];
  const byRequest = new Map();
  let activeInteraction = null;

  /**
   * Determines if a request URL should be captured (not excluded).
   * @param {string} url
   * @returns {boolean} true if the request should be captured
   */
  function shouldCapture(url) {
    if (isStaticAsset(url)) return false;
    if (isExcludedHostname(url, allExcludedHostnames)) return false;
    if (isExcludedAnalyticsPath(url)) return false;
    // Explicitly: do NOT filter by /api/ or /rest/ path substrings (req 3.5)
    // Explicitly: do NOT filter by origin matching frontendBaseUrl (req 3.6)
    return true;
  }

  /**
   * Handles an incoming request event from Playwright.
   * @param {object} request - Playwright Request object
   * @param {object} context - { pageUrl, trigger }
   */
  function onRequest(request, context = {}) {
    const url = request.url();
    if (!shouldCapture(url)) return;

    let origin = null;
    let path = null;
    try {
      const parsed = new URL(url);
      origin = parsed.origin;
      path = parsed.pathname + parsed.search;
    } catch {
      origin = null;
      path = null;
    }

    const method = request.method();

    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      method,
      fullUrl: url,
      path,
      origin,
      requestHeaders: request.headers() || {},
      requestBody: null,
      responseStatus: null,
      responseHeaders: {},
      responseBody: null,
      contentType: null,
      interactionId: activeInteraction ? activeInteraction.id : null,
      failure: null
    };

    // Capture request body for methods that typically have one
    if (["POST", "PUT", "PATCH"].includes(method.toUpperCase())) {
      entry.requestBody = request.postData() || null;
    }

    byRequest.set(request, entry);
    calls.push(entry);
  }

  /**
   * Handles a response event from Playwright.
   * @param {object} response - Playwright Response object
   */
  async function onResponse(response) {
    const request = response.request();
    const entry = byRequest.get(request);
    if (!entry) return;

    entry.responseStatus = response.status();

    // Capture response headers
    try {
      entry.responseHeaders = await response.allHeaders();
    } catch {
      entry.responseHeaders = {};
    }

    // Extract content-type
    const contentType = response.headers()["content-type"] || null;
    entry.contentType = contentType;

    // Capture response body based on content type
    try {
      if (contentType && /application\/json/i.test(contentType)) {
        const body = await response.text();
        try {
          entry.responseBody = JSON.parse(body);
        } catch {
          entry.responseBody = body.slice(0, MAX_BODY_CHARS);
        }
      } else if (contentType && /text\/|html/i.test(contentType)) {
        const body = await response.text();
        entry.responseBody = body.slice(0, MAX_BODY_CHARS);
      }
    } catch {
      entry.responseBody = null;
    }
  }

  /**
   * Handles a failed request event from Playwright.
   * Records the failure reason instead of discarding (req 3.7).
   * @param {object} request - Playwright Request object
   */
  function onFailed(request) {
    const url = request.url();

    // Check if we already have an entry for this request
    let entry = byRequest.get(request);

    if (!entry) {
      // The request might have been skipped initially if it wasn't captured yet.
      // For failed requests, we still want to record them if they pass our filters.
      if (!shouldCapture(url)) return;

      let origin = null;
      let path = null;
      try {
        const parsed = new URL(url);
        origin = parsed.origin;
        path = parsed.pathname + parsed.search;
      } catch {
        origin = null;
        path = null;
      }

      entry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        method: request.method(),
        fullUrl: url,
        path,
        origin,
        requestHeaders: request.headers() || {},
        requestBody: request.postData() || null,
        responseStatus: null,
        responseHeaders: {},
        responseBody: null,
        contentType: null,
        interactionId: activeInteraction ? activeInteraction.id : null,
        failure: null
      };

      byRequest.set(request, entry);
      calls.push(entry);
    }

    // Record failure reason
    entry.failure = request.failure()?.errorText || "request_failed";
  }

  /**
   * Attaches traffic interception listeners to a Playwright page.
   * Captures all fetch/XHR, filtering only static assets and analytics hostnames.
   * @param {object} page - Playwright page instance
   */
  function attachToPage(page) {
    page.on("request", (request) => {
      onRequest(request, {
        pageUrl: page.url(),
        trigger: page.__lastDiscoveryTrigger || null
      });
    });

    page.on("response", (response) => {
      onResponse(response);
    });

    page.on("requestfailed", (request) => {
      onFailed(request);
    });
  }

  /**
   * Marks the start of a user interaction for correlation.
   * All captured requests after this call (until stopInteraction) are tagged
   * with the returned interactionId.
   * @param {object} [context] - { trigger, pageUrl }
   * @returns {string} interactionId
   */
  function startInteraction(context = {}) {
    activeInteraction = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      trigger: context.trigger || null,
      pageUrl: context.pageUrl || null,
      startedAt: Date.now()
    };
    return activeInteraction.id;
  }

  /**
   * Marks the end of the current interaction.
   * Subsequent requests won't be tagged with an interactionId until
   * startInteraction is called again.
   */
  function stopInteraction() {
    activeInteraction = null;
  }

  /**
   * Returns all captured calls.
   * @returns {Array} Array of captured call objects
   */
  function getAllCalls() {
    return calls.slice();
  }

  /**
   * Returns calls for a specific interaction.
   * @param {string} interactionId
   * @returns {Array} Filtered array of captured call objects
   */
  function getCallsForInteraction(interactionId) {
    return calls.filter((call) => call.interactionId === interactionId);
  }

  return {
    attachToPage,
    startInteraction,
    stopInteraction,
    getAllCalls,
    getCallsForInteraction
  };
}

module.exports = {
  createTrafficInterceptor,
  // Export helpers for testing
  isStaticAsset,
  isExcludedHostname,
  isExcludedAnalyticsPath,
  DEFAULT_EXCLUDED_HOSTNAMES,
  EXCLUDED_ANALYTICS_PATHS,
  STATIC_ASSET_EXTENSIONS
};
