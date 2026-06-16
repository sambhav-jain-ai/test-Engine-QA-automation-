const { URL } = require("url");

function defaultIgnore(url) {
  return /\.(png|jpg|jpeg|gif|svg|webp|ico|woff2?|ttf|map)(\?|$)/i.test(url);
}

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function normalizePath(pathname, apiBasePath = "") {
  let path = pathname || "/";
  if (apiBasePath && path.startsWith(apiBasePath)) {
    path = path.slice(apiBasePath.length) || "/";
  }

  return path
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi, "/:uuid")
    .replace(/\/\d+(?=\/|$)/g, "/:id");
}

function createNetworkRecorder({ apiBaseUrl, includeNonApi = false, maxBodyChars = 4000 }) {
  const events = [];
  const byRequest = new Map();
  const apiBase = apiBaseUrl ? new URL(apiBaseUrl) : null;
  const apiBasePath = apiBase ? apiBase.pathname.replace(/\/$/, "") : "";
  let activeInteraction = null;

  function inApiScope(urlText) {
    if (!apiBase) return includeNonApi;
    try {
      const url = new URL(urlText);
      return (
        url.origin === apiBase.origin &&
        (apiBasePath ? url.pathname.startsWith(apiBasePath) : true)
      );
    } catch {
      return false;
    }
  }

  function startInteraction({ trigger, pageUrl }) {
    activeInteraction = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      trigger: trigger || null,
      pageUrl: pageUrl || null,
      startedAt: Date.now()
    };
    return activeInteraction.id;
  }

  function stopInteraction() {
    activeInteraction = null;
  }

  function onRequest(request, context = {}) {
    const url = request.url();
    if (defaultIgnore(url)) return;
    if (!inApiScope(url) && !includeNonApi) return;

    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      interactionId: activeInteraction?.id || null,
      startedAt: new Date().toISOString(),
      pageUrl: activeInteraction?.pageUrl || context.pageUrl || null,
      trigger: activeInteraction?.trigger || context.trigger || null,
      method: request.method(),
      url,
      resourceType: request.resourceType(),
      headers: request.headers(),
      postData: request.postData() || null,
      path: null,
      normalizedPath: null,
      query: null,
      status: null,
      ok: null,
      responseHeaders: null,
      responseBody: null,
      failure: null
    };

    try {
      const u = new URL(url);
      entry.path = u.pathname;
      entry.query = Object.fromEntries(u.searchParams.entries());
      entry.normalizedPath = normalizePath(u.pathname, apiBasePath);
    } catch {}

    byRequest.set(request, entry);
    events.push(entry);
  }

  async function onResponse(response) {
    const request = response.request();
    const entry = byRequest.get(request);
    if (!entry) return;

    entry.status = response.status();
    entry.ok = response.ok();
    entry.responseHeaders = await response.allHeaders().catch(() => null);

    const contentType = response.headers()["content-type"] || "";
    try {
      if (/application\/json/i.test(contentType)) {
        const body = await response.text();
        entry.responseBody = safeJsonParse(body) || body.slice(0, maxBodyChars);
      } else if (/text\/|html/i.test(contentType)) {
        const body = await response.text();
        entry.responseBody = body.slice(0, maxBodyChars);
      }
    } catch {
      entry.responseBody = null;
    }
  }

  function onFailed(request) {
    const entry = byRequest.get(request);
    if (!entry) return;
    entry.failure = request.failure()?.errorText || "request_failed";
  }

  function attachToPage(page) {
    page.on("request", (request) =>
      onRequest(request, {
        pageUrl: page.url(),
        trigger: page.__lastDiscoveryTrigger || null
      })
    );
    page.on("response", onResponse);
    page.on("requestfailed", onFailed);
  }

  function getEvents() {
    return events;
  }

  function getEventsForInteraction(interactionId) {
    return events.filter((e) => e.interactionId === interactionId);
  }

  return {
    attachToPage,
    getEvents,
    startInteraction,
    stopInteraction,
    getEventsForInteraction
  };
}

module.exports = { createNetworkRecorder, normalizePath };