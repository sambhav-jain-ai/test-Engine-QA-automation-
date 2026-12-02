/**
 * fixtureResolver.js — Dynamic Fixture Discovery
 * ─────────────────────────────────────────────────
 * Queries the target API's list endpoints to discover real entity IDs
 * before test execution begins. Falls back to static fixture values.
 *
 * CRITICAL RULE: This module only performs GET requests. It NEVER deletes data.
 */

'use strict';

const { info } = require('../utils/logger');

/**
 * Entity type → probable list endpoint path segment mapping.
 * These are just the resource name suffixes — the full path prefix
 * is determined dynamically from the XLSX endpoints column.
 */
const ENTITY_TYPE_HINTS = {
  bookingId: 'bookings',
  riderId: 'riders',
  vehicleId: 'vehicles',
  roleId: 'roles',
  userId: 'users',
  notificationId: 'notifications',
  campaignId: 'campaigns',
  flagId: 'flags',
  stationId: 'stations',
  hubId: 'hubs',
  maintenanceId: 'maintenance',
  variantColorId: 'variant-colors',
  additionalChargeId: 'additional-charges',
  gstRateId: 'gst-rates',
  inspectionTemplateId: 'inspection-templates',
  modelId: 'models',
  productId: 'products',
  postId: 'posts',
  todoId: 'todos',
  cartId: 'carts',
  commentId: 'comments',
  categoryId: 'categories',
  orderId: 'orders',
  customerId: 'customers'
};

/**
 * Extract unique path prefixes from XLSX endpoint paths.
 * e.g. from ["/api/core/admin/bookings/{id}", "/api/identity/admin/roles/{id}"]
 * returns a Map: { "bookings" => "/api/core/admin/bookings", "roles" => "/api/identity/admin/roles" }
 */
function extractPrefixesFromEndpoints(testCases) {
  const resourcePaths = new Map(); // resourceName → full path to list endpoint

  for (const tc of testCases) {
    const rawCell = (tc.endpoints || tc.Endpoints || tc.endpoint || tc.Endpoint || '').toString().trim();
    if (!rawCell) continue;

    const parts = rawCell.split(/,(?![^{]*})|\n/).map(p => p.trim()).filter(Boolean);

    for (const rawPath of parts) {
      // Strip path params to get the base list path
      // e.g. "/api/core/admin/bookings/{idOrCode}/timeline" → "/api/core/admin/bookings"
      // e.g. "/api/core/admin/bookings/{idOrCode}" → "/api/core/admin/bookings"
      const segments = rawPath.split('/').filter(Boolean);
      let listPath = '';
      let resourceName = '';

      for (let i = 0; i < segments.length; i++) {
        if (segments[i].startsWith('{')) {
          // Everything before the first param is the list path
          listPath = '/' + segments.slice(0, i).join('/');
          resourceName = segments[i - 1] || '';
          break;
        }
      }

      // For paths without params (like /api/core/admin/compliance/flags)
      if (!listPath && segments.length > 0) {
        // Use the last segment as resource name
        resourceName = segments[segments.length - 1];
        listPath = '/' + segments.join('/');
      }

      if (resourceName && listPath && !resourcePaths.has(resourceName)) {
        resourcePaths.set(resourceName, listPath);
      }
    }
  }

  return resourcePaths;
}

/**
 * Discover real entity IDs from the target API.
 *
 * @param {object} opts
 * @param {object} opts.config - Full suite config
 * @param {string} opts.bearerToken - Auth token for API calls
 * @param {Array}  [opts.testCases] - Test cases from XLSX (to extract path prefixes)
 * @param {function} [opts.onLog] - Log callback
 * @param {object} [opts.aiLayer] - Optional AI layer instance for non-standard response structure extraction
 * @returns {Promise<object>} Fixture map { entityType: realId }
 */
async function discoverFixtures({ config, bearerToken, testCases, onLog, aiLayer }) {
  const log = (line) => { info(line); onLog?.(line); };
  let apiBase = (config?.suites?.api?.baseUrl || config?.baseUrl || '').replace(/\/$/, '');
  // Fix malformed URLs
  apiBase = apiBase.replace(/^(https?):\/([^/])/, '$1://$2');
  const staticFixtures = config?.suites?.fixtures || {};

  if (!apiBase || !bearerToken) {
    log('[FIXTURES] ⚠ No API base or bearer token — using static fixtures');
    return { ...staticFixtures };
  }

  log('[FIXTURES] Discovering real entity IDs from API...');

  const discovered = { ...staticFixtures };

  // Extract full API paths from XLSX endpoints to know the real URL structure
  const resourcePaths = testCases ? extractPrefixesFromEndpoints(testCases) : new Map();

  if (resourcePaths.size > 0) {
    log(`[FIXTURES] Found ${resourcePaths.size} resource paths from XLSX: ${[...resourcePaths.entries()].map(([k,v]) => `${k}→${v}`).join(', ')}`);
  }

  // Build discovery queries: prefer XLSX-derived paths, fall back to generic paths
  const queries = [];
  const queryEntityTypes = [];

  for (const [entityType, resourceName] of Object.entries(ENTITY_TYPE_HINTS)) {
    // Check if we have a real path from the XLSX
    const xlsxPath = resourcePaths.get(resourceName);
    // Also check compound names (e.g. "compliance/flags" → key "flags")
    let compoundPath = null;
    for (const [rName, rPath] of resourcePaths) {
      if (rName === resourceName || rPath.endsWith('/' + resourceName)) {
        compoundPath = rPath;
        break;
      }
    }

    const effectivePath = xlsxPath || compoundPath || `/${resourceName}`;

    // Strip the apiBase path prefix to avoid double-prefixing
    let cleanPath = effectivePath;
    try {
      const basePathname = new URL(apiBase).pathname.replace(/\/$/, '');
      if (basePathname && cleanPath.startsWith(basePathname)) {
        cleanPath = cleanPath.slice(basePathname.length);
      }
    } catch {}

    queries.push(discoverEntity(apiBase, cleanPath, entityType, bearerToken, log, aiLayer));
    queryEntityTypes.push(entityType);
  }

  // Run all discovery queries in parallel with 30s overall timeout
  const results = await Promise.allSettled(
    queries.map(q => Promise.race([q, timeout(30000)]))
  );

  results.forEach((result, idx) => {
    const entityType = queryEntityTypes[idx];
    if (result.status === 'fulfilled' && result.value) {
      discovered[entityType] = result.value;
    }
  });

  const discoveredCount = queryEntityTypes.filter(k => discovered[k] !== staticFixtures[k]).length;
  log(`[FIXTURES] Discovered ${discoveredCount} real IDs, ${queryEntityTypes.length - discoveredCount} using static fallback`);

  // Also store as activeBookingId for PATCH operations
  if (discovered.bookingId && discovered.bookingId !== '1') {
    discovered.activeBookingId = discovered.bookingId;
  }

  // Store defaultId as the first non-'1' ID we found
  const firstRealId = Object.values(discovered).find(v => v && v !== '1' && v.length > 4);
  if (firstRealId) discovered.defaultId = firstRealId;

  return discovered;
}

/**
 * Query a single list endpoint to get the first entity ID.
 * After all hardcoded extraction patterns are exhausted, optionally invokes
 * AI extractFixtureId() to handle non-standard response structures.
 */
async function discoverEntity(apiBase, pathSegment, entityType, bearerToken, log, aiLayer) {
  const url = `${apiBase}${pathSegment}?page=1&pageSize=5&limit=5`;

  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'Authorization': `Bearer ${bearerToken}`
      }
    });

    if (!resp.ok) {
      // Don't spam logs for expected 404s on resource types that don't exist
      if (resp.status !== 404) {
        log(`[FIXTURES]   ${entityType}: HTTP ${resp.status} at ${pathSegment}`);
      }
      return null;
    }

    const body = await resp.json();

    // Try common response structures
    let items = null;
    if (Array.isArray(body.data?.items)) items = body.data.items;
    else if (Array.isArray(body.data)) items = body.data;
    else if (Array.isArray(body.items)) items = body.items;
    else if (Array.isArray(body)) items = body;

    if (items && items.length > 0) {
      // For bookings: prefer active/non-completed status
      if (entityType === 'bookingId') {
        const active = items.find(i => /active|in.?progress|confirmed|pending|hold/i.test(i.status || ''));
        if (active) {
          const id = active.bookingId || active.bookingUuid || active.uuid || active.id || active._id;
          if (id) {
            log(`[FIXTURES]   ${entityType}: ✓ ACTIVE "${id}" from ${pathSegment}`);
            return String(id);
          }
        }
      }

      // For flags: prefer OPEN status
      if (entityType === 'flagId') {
        const open = items.find(i => /open|active|pending/i.test(i.status || ''));
        if (open) {
          const id = open.id || open._id || open.uuid;
          if (id) {
            log(`[FIXTURES]   ${entityType}: ✓ OPEN "${id}" from ${pathSegment}`);
            return String(id);
          }
        }
      }

      const firstItem = items[0];
      const id = firstItem.id || firstItem._id || firstItem.uuid || firstItem.bookingUuid ||
                 firstItem.bookingId || firstItem.bookingCode || firstItem.code;
      if (id) {
        log(`[FIXTURES]   ${entityType}: ✓ "${id}" from ${pathSegment}`);
        return String(id);
      }
    }

    // All hardcoded extraction patterns exhausted — try AI fixture extraction
    if (aiLayer && aiLayer.featureFlags && aiLayer.featureFlags.fixtureDiscovery) {
      try {
        const rawResponseJson = JSON.stringify(body).slice(0, 2000);
        const aiId = await aiLayer.extractFixtureId({
          responseBody: rawResponseJson,
          entityType
        });
        if (aiId && typeof aiId === 'string' && aiId.trim().length > 0) {
          log(`[FIXTURES]   ${entityType}: ✓ AI-extracted "${aiId}" from ${pathSegment}`);
          return String(aiId);
        }
      } catch (aiErr) {
        // AI errors are non-fatal — fall through to static fallback
        log(`[FIXTURES]   ${entityType}: AI extraction failed — ${aiErr.message || 'unknown error'}`);
      }
    }

    return null;
  } catch (err) {
    // Connection errors are expected for service paths that don't exist
    return null;
  }
}

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));
}

module.exports = { discoverFixtures, ENTITY_TYPE_HINTS, extractPrefixesFromEndpoints };
