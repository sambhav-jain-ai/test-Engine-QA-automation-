/**
 * deepCrawler.js — Deep Discovery Crawler
 * ─────────────────────────────────────────
 * Navigates every reachable page of the target application while intercepting
 * all API responses. Builds a comprehensive knowledge base of:
 *
 *   - All entity IDs (bookings, riders, vehicles, flags, etc.) with their states
 *   - All API endpoints the frontend calls (method + path + response structure)
 *   - Valid actions/states for entities (from UI buttons and API responses)
 *   - Field schemas (from form structures and validation error responses)
 *
 * This knowledge base is then used by the AI to fix failing test cases.
 *
 * RULES:
 *   - Only performs GET requests (reads pages, never modifies data)
 *   - All data comes from intercepting what the frontend already fetches
 *   - Timeout per page: 15 seconds max
 */

'use strict';

const { info } = require('../utils/logger');

/**
 * @typedef {Object} CrawlKnowledge
 * @property {Object} entities - { entityType: [{ id, status, data }] }
 * @property {Object} apiEndpoints - { path: { method, sampleResponse, fields } }
 * @property {Object} fixtures - { entityType: bestId } (resolved fixture map)
 * @property {Array} pages - [{ url, title, apiCalls }]
 */

/**
 * Deep crawl the target application to discover all available data.
 *
 * @param {object} opts
 * @param {object} opts.page - Authenticated Playwright page
 * @param {object} opts.config - Full suite config
 * @param {function} [opts.onLog] - Log callback
 * @returns {Promise<CrawlKnowledge>}
 */
async function deepCrawl({ page, config, onLog }) {
  const log = (line) => { info(line); onLog?.(line); };
  const baseUrl = (config?.suites?.ui?.baseUrl || config?.baseUrl || '').replace(/\/$/, '');

  log('[DEEP-CRAWL] ══════════════════════════════════════════════');
  log('[DEEP-CRAWL] Starting deep discovery crawl...');
  log('[DEEP-CRAWL] ══════════════════════════════════════════════');

  const knowledge = {
    entities: {},       // { entityType: [{id, status, ...}], ... }
    apiEndpoints: {},   // { '/path/to/resource': { method: 'GET', fields: [...] } }
    fixtures: {},       // { entityTypeId: 'uuid', ... }
    pages: [],          // visited pages
    rawResponses: []    // all intercepted API responses (for AI context)
  };

  // Intercept all API responses (any JSON response from the target domain)
  const interceptedResponses = [];
  const allowedDomains = config?.allowedDomains || [];
  page.on('response', async (response) => {
    try {
      const url = response.url();
      const status = response.status();
      if (status >= 200 && status < 300) {
        // Only intercept JSON responses from the target domain(s)
        const urlObj = new URL(url);
        const isTargetDomain = allowedDomains.length === 0 ||
          allowedDomains.some(d => urlObj.hostname === d || urlObj.hostname.endsWith('.' + d));
        if (!isTargetDomain && !url.startsWith(baseUrl)) return;

        const contentType = response.headers()['content-type'] || '';
        if (contentType.includes('application/json')) {
          const body = await response.json().catch(() => null);
          if (body) {
            interceptedResponses.push({
              url,
              method: response.request().method(),
              status,
              body,
              timestamp: Date.now()
            });
          }
        }
      }
    } catch {}
  });

  // Discover routes to crawl dynamically from the page navigation/links
  // Use config-provided routes if available, otherwise discover from the current page
  const configuredRoutes = config?.deepCrawl?.routes || [];

  let routesToCrawl = configuredRoutes;
  if (routesToCrawl.length === 0) {
    // Auto-discover navigation links from the authenticated page
    log('[DEEP-CRAWL] No configured routes — auto-discovering navigation links...');
    try {
      const links = await page.evaluate((base) => {
        const anchors = Array.from(document.querySelectorAll('a[href], nav a, [role="navigation"] a, aside a'));
        const routes = new Set();
        for (const a of anchors) {
          const href = a.getAttribute('href') || '';
          // Only include internal links (relative paths or same-origin)
          if (href.startsWith('/') && !href.startsWith('//')) {
            routes.add(href.split('?')[0].split('#')[0]);
          } else if (href.startsWith(base)) {
            try {
              const path = new URL(href).pathname;
              routes.add(path);
            } catch {}
          }
        }
        return Array.from(routes);
      }, baseUrl);
      routesToCrawl = links.filter(r => r !== '/' && r.length > 1);
      log(`[DEEP-CRAWL] Discovered ${routesToCrawl.length} navigation routes`);
    } catch (err) {
      log(`[DEEP-CRAWL] ⚠ Link discovery failed: ${err.message}`);
    }
  }

  // Visit each page and collect data
  for (const route of routesToCrawl) {
    const fullUrl = `${baseUrl}${route}`;
    try {
      log(`[DEEP-CRAWL]   Visiting: ${route}`);
      await page.goto(fullUrl, { waitUntil: 'networkidle', timeout: 15000 }).catch(() =>
        page.goto(fullUrl, { waitUntil: 'domcontentloaded', timeout: 10000 })
      );
      await page.waitForTimeout(2000); // Let SPA render and fire API calls

      const title = await page.title().catch(() => '');
      knowledge.pages.push({ url: fullUrl, route, title, timestamp: Date.now() });
    } catch (err) {
      log(`[DEEP-CRAWL]   ⚠ ${route}: ${err.message}`);
    }
  }

  // Try to navigate to detail pages for entities we found
  // Discover entities from intercepted list responses and visit the first one
  const firstListEntity = findFirstListEntity(interceptedResponses);
  if (firstListEntity) {
    try {
      const detailUrl = `${baseUrl}${firstListEntity.listPath}/${firstListEntity.id}`;
      log(`[DEEP-CRAWL]   Visiting entity detail: ${detailUrl}`);
      await page.goto(detailUrl, { waitUntil: 'networkidle', timeout: 12000 }).catch(() => {});
      await page.waitForTimeout(2000);
    } catch {}
  }

  // Process all intercepted responses into structured knowledge
  log(`[DEEP-CRAWL] Processing ${interceptedResponses.length} intercepted API responses...`);

  for (const resp of interceptedResponses) {
    const urlPath = extractApiPath(resp.url);
    if (!urlPath) continue;

    // Store endpoint info
    if (!knowledge.apiEndpoints[urlPath]) {
      knowledge.apiEndpoints[urlPath] = {
        method: resp.method,
        sampleFields: extractFieldNames(resp.body),
        hasItems: !!(resp.body?.data?.items || Array.isArray(resp.body?.data))
      };
    }

    // Extract entities from list responses
    extractAndStoreEntities(resp, knowledge);
  }

  // Build the best fixture map from discovered entities
  knowledge.fixtures = buildFixtureMap(knowledge.entities);

  // Store raw responses for AI context (trimmed to save memory)
  knowledge.rawResponses = interceptedResponses.map(r => ({
    url: extractApiPath(r.url),
    method: r.method,
    status: r.status,
    bodyPreview: JSON.stringify(r.body).slice(0, 500)
  }));

  log(`[DEEP-CRAWL] ══════════════════════════════════════════════`);
  log(`[DEEP-CRAWL] Discovery complete:`);
  log(`[DEEP-CRAWL]   Pages visited    : ${knowledge.pages.length}`);
  log(`[DEEP-CRAWL]   API endpoints    : ${Object.keys(knowledge.apiEndpoints).length}`);
  log(`[DEEP-CRAWL]   Entities found   : ${Object.entries(knowledge.entities).map(([k,v]) => `${k}(${v.length})`).join(', ')}`);
  log(`[DEEP-CRAWL]   Fixtures resolved: ${Object.entries(knowledge.fixtures).filter(([,v]) => v && v !== '1').map(([k,v]) => `${k}=${v.slice(0,8)}...`).join(', ')}`);
  log(`[DEEP-CRAWL] ══════════════════════════════════════════════`);

  return knowledge;
}

// ─── Helper functions ─────────────────────────────────────────────────────────

function extractApiPath(fullUrl) {
  try {
    const u = new URL(fullUrl);
    return u.pathname;
  } catch {
    return null;
  }
}

function extractFieldNames(body) {
  if (!body) return [];
  const data = body.data || body;
  if (Array.isArray(data) && data[0]) return Object.keys(data[0]);
  if (data?.items && data.items[0]) return Object.keys(data.items[0]);
  if (typeof data === 'object' && !Array.isArray(data)) return Object.keys(data);
  return [];
}

/**
 * Extract entity arrays from API responses and categorize them generically.
 * Entity type is inferred from the last meaningful path segment of the URL.
 */
function extractAndStoreEntities(resp, knowledge) {
  const urlPath = extractApiPath(resp.url) || '';
  const body = resp.body;

  // Determine entity type generically from URL path segments
  // Take the last plural noun-like segment before any ID parameter
  const entityType = inferEntityType(urlPath);
  if (!entityType) return;

  // Extract items from response (handles common patterns)
  const items = body?.data?.items ||
    (Array.isArray(body?.data) ? body.data : null) ||
    (Array.isArray(body?.items) ? body.items : null) ||
    (Array.isArray(body?.results) ? body.results : null) ||
    (Array.isArray(body) ? body : null);

  if (!items || !Array.isArray(items)) {
    // Single entity response (detail view)
    const singleEntity = body?.data || body;
    if (singleEntity && typeof singleEntity === 'object' && singleEntity.id) {
      if (!knowledge.entities[entityType]) knowledge.entities[entityType] = [];
      const existing = knowledge.entities[entityType].find(e => e.id === singleEntity.id);
      if (!existing) {
        knowledge.entities[entityType].push({
          id: String(singleEntity.id),
          uuid: singleEntity.uuid || singleEntity.id,
          status: singleEntity.status || singleEntity.state || null,
          data: trimEntityData(singleEntity)
        });
      }
    }
    return;
  }

  // List response
  if (!knowledge.entities[entityType]) knowledge.entities[entityType] = [];
  for (const item of items.slice(0, 20)) { // Cap at 20 per type
    const id = item.id || item._id || item.uuid;
    if (!id) continue;
    const existing = knowledge.entities[entityType].find(e => e.id === String(id));
    if (!existing) {
      knowledge.entities[entityType].push({
        id: String(id),
        uuid: item.uuid || String(id),
        status: item.status || item.state || null,
        data: trimEntityData(item)
      });
    }
  }
}

function extractEntities(responses, entityType) {
  const entities = [];
  for (const resp of responses) {
    const urlPath = extractApiPath(resp.url) || '';
    if (!new RegExp(entityType, 'i').test(urlPath)) continue;
    const items = resp.body?.data?.items ||
      (Array.isArray(resp.body?.data) ? resp.body.data : null) ||
      (Array.isArray(resp.body?.items) ? resp.body.items : null) ||
      (Array.isArray(resp.body) ? resp.body : null);
    if (items) {
      for (const item of items) {
        const id = item.id || item._id || item.uuid;
        if (id) entities.push({ id: String(id), status: item.status || item.state || null });
      }
    }
  }
  return entities;
}

/**
 * Build a fixture map generically from all discovered entity types.
 * For each entity type, picks the best candidate (preferring active/available states).
 */
function buildFixtureMap(entities) {
  const fixtures = {};

  // Generic state preferences: entities in these states are preferred for testing
  const preferActive = /active|available|in.?progress|confirmed|pending|open|enabled/i;
  const avoidStates = /completed|cancelled|expired|deleted|archived|disabled|closed/i;

  for (const [entityType, items] of Object.entries(entities)) {
    if (!items || items.length === 0) continue;

    // Prefer entities in active/testable states
    const active = items.find(e => preferActive.test(e.status || ''));
    const notFinished = items.find(e => !avoidStates.test(e.status || ''));
    const best = active || notFinished || items[0];

    // Create a fixture key: entityType → entityTypeId (e.g. "users" → "usersId")
    // Also create singular form: "users" → "userId"
    const singularType = entityType.replace(/s$/, '');
    fixtures[`${singularType}Id`] = best.uuid || best.id;

    // If we found an active entity, also store it with "active" prefix
    if (active) {
      fixtures[`active${singularType.charAt(0).toUpperCase() + singularType.slice(1)}Id`] = active.uuid || active.id;
    }
  }

  // Default fallback — pick the first available fixture ID
  const firstId = Object.values(fixtures)[0];
  fixtures.defaultId = firstId || '1';

  return fixtures;
}

/**
 * Trim entity data to essential fields to save memory.
 * Keeps common fields found across most REST APIs.
 */
function trimEntityData(data) {
  if (!data || typeof data !== 'object') return {};
  const trimmed = {};
  // Keep generic fields that are commonly useful across any API
  const keepFields = ['id', 'uuid', 'status', 'state', 'name', 'title', 'label',
    'email', 'phone', 'type', 'code', 'priority', 'severity',
    'createdAt', 'updatedAt', 'actions', 'permissions', 'role'];
  for (const field of keepFields) {
    if (data[field] !== undefined) trimmed[field] = data[field];
  }
  return trimmed;
}

/**
 * Infer entity type from a URL path generically.
 * Returns the last meaningful plural/resource segment before any IDs.
 */
function inferEntityType(urlPath) {
  if (!urlPath) return null;
  const segments = urlPath.split('/').filter(Boolean);

  // Walk backwards, skip segments that look like IDs (UUIDs, numbers)
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    // Skip UUID-like or numeric segments
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) continue;
    if (/^\d+$/.test(seg)) continue;
    // Skip common non-entity path segments
    if (/^(api|v\d+|admin|core|identity|public|internal|auth)$/i.test(seg)) continue;
    // Skip action-like segments (verbs)
    if (/^(login|logout|verify|refresh|export|import|search|count)$/i.test(seg)) continue;
    // This looks like an entity type
    if (seg.length >= 2) return seg.toLowerCase();
  }
  return null;
}

/**
 * Find the first entity from list API responses for detail page navigation.
 */
function findFirstListEntity(responses) {
  for (const resp of responses) {
    const urlPath = extractApiPath(resp.url) || '';
    const items = resp.body?.data?.items ||
      (Array.isArray(resp.body?.data) ? resp.body.data : null) ||
      (Array.isArray(resp.body?.items) ? resp.body.items : null);
    if (items && items.length > 0) {
      const first = items.find(i => i.id || i._id || i.uuid);
      if (first) {
        const id = first.id || first._id || first.uuid;
        // Derive the list path from the URL
        const listPath = urlPath.replace(/\?.*$/, '');
        return { id: String(id), listPath, status: first.status || null };
      }
    }
  }
  return null;
}

module.exports = { deepCrawl };
