/**
 * testDataSeeder.js — Test Data Seeding (Create-Only)
 * ─────────────────────────────────────────────────────
 * Creates test resources in the target API before running tests so that
 * fixture entities (bookings, riders, vehicles, etc.) actually exist.
 *
 * ╔══════════════════════════════════════════════════════════════╗
 * ║  CRITICAL SAFETY RULE: This module ONLY creates data.       ║
 * ║  It NEVER performs DELETE, DESTROY, or any removal action.   ║
 * ║  All HTTP methods used are POST only. No PUT/PATCH/DELETE.   ║
 * ╚══════════════════════════════════════════════════════════════╝
 */

'use strict';

const { info } = require('../utils/logger');

/**
 * Seed definitions: what to create for each entity type.
 * 
 * GENERIC APPROACH: These definitions use resource names only (no hardcoded API paths).
 * The actual endpoint will be constructed as: apiBase + '/' + resourcePath
 * This allows the seeder to work with any API structure.
 * 
 * If the target API doesn't have these endpoints, the seeder gracefully skips them.
 */
const SEED_DEFINITIONS = [
  {
    entityType: 'roleId',
    createPath: '/roles',
    payload: { name: `qa-test-role-${Date.now()}`, permissions: [] },
    extractId: (body) => body?.data?.id || body?.data?._id || body?.id || body?._id
  },
  {
    entityType: 'additionalChargeId',
    createPath: '/additional-charges',
    payload: { code: `QA-CHG-${Date.now().toString().slice(-5)}`, label: 'QA Test Charge', amount: 25, type: 'FIXED' },
    extractId: (body) => body?.data?.id || body?.data?._id || body?.id || body?._id
  },
  {
    entityType: 'inspectionTemplateId',
    createPath: '/inspection-templates',
    payload: { label: `QA-Template-${Date.now().toString().slice(-4)}`, type: 'PICKUP', checkpoints: [{ key: 'brake', label: 'Brake Check' }] },
    extractId: (body) => body?.data?.id || body?.data?._id || body?.id || body?._id
  },
  {
    entityType: 'flagId',
    createPath: '/flags',
    payload: {
      type: 'DOCUMENT_EXPIRED',
      severity: 'MEDIUM',
      entityType: 'RIDER',
      entityId: null,
      description: 'QA test compliance flag — safe to resolve'
    },
    extractId: (body) => body?.data?.id || body?.data?._id || body?.id || body?._id,
    needsEntityId: 'riderId'
  },
  {
    entityType: 'maintenanceId',
    createPath: '/maintenance',
    payload: {
      vehicleId: null,
      type: 'GENERAL',
      priority: 'LOW',
      description: 'QA test maintenance request — safe to close',
      reportedBy: 'QA System'
    },
    extractId: (body) => body?.data?.id || body?.data?._id || body?.id || body?._id,
    needsEntityId: 'vehicleId'
  },
  {
    entityType: 'vehicleId',
    createPath: '/vehicles',
    payload: null,
    extractId: (body) => body?.data?.id || body?.data?._id || body?.data?.vehicleId || body?.id || body?._id
  },
  {
    entityType: 'productId',
    createPath: '/products/add',
    payload: { title: `QA-Product-${Date.now().toString().slice(-4)}`, price: 10, category: 'test' },
    extractId: (body) => body?.data?.id || body?.id || body?._id
  },
  {
    entityType: 'todoId',
    createPath: '/todos/add',
    payload: { todo: 'QA test todo', completed: false, userId: 1 },
    extractId: (body) => body?.data?.id || body?.id || body?._id
  }
];

/**
 * Seed test data by creating resources via the target API.
 * Only creates — NEVER deletes.
 *
 * @param {object} opts
 * @param {object} opts.config - Full suite config
 * @param {string} opts.bearerToken - Auth token
 * @param {object} opts.fixtures - Current fixture map (to check what's missing)
 * @param {object} [opts.aiLayer] - AI layer for smart payload generation
 * @param {function} [opts.onLog] - Log callback
 * @returns {Promise<object>} Updated fixtures map with seeded entity IDs
 */
async function seedTestData({ config, bearerToken, fixtures, aiLayer, onLog }) {
  const log = (line) => { info(line); onLog?.(line); };
  const apiBase = (config?.suites?.api?.baseUrl || config?.baseUrl || '').replace(/\/$/, '');

  if (!apiBase || !bearerToken) {
    log('[SEED] ⚠ No API base or bearer token — skipping seed');
    return fixtures;
  }

  log('[SEED] ═══════════════════════════════════════');
  log('[SEED] Seeding test data (CREATE-ONLY, no deletes)');
  log('[SEED] ═══════════════════════════════════════');

  const updated = { ...fixtures };
  let seeded = 0;

  for (const def of SEED_DEFINITIONS) {
    // Skip if we already have a real ID (not the default "1")
    if (updated[def.entityType] && updated[def.entityType] !== '1') {
      log(`[SEED]   ${def.entityType}: already has ID "${updated[def.entityType]}" — skip`);
      continue;
    }

    // Skip if no payload defined and no AI to generate one
    if (!def.payload && !aiLayer?.enabled) {
      log(`[SEED]   ${def.entityType}: no payload and no AI — skip`);
      continue;
    }

    let payload = def.payload ? { ...def.payload } : null;

    // Fill in dynamic entity references from already-discovered fixtures
    if (payload && def.needsEntityId) {
      const refId = updated[def.needsEntityId];
      if (!refId || refId === '1') {
        log(`[SEED]   ${def.entityType}: needs ${def.needsEntityId} but not available — skip`);
        continue;
      }
      // Replace null entityId field with the real ID
      if (payload.entityId === null) payload.entityId = refId;
      if (payload.vehicleId === null) payload.vehicleId = refId;
      if (payload.riderId === null) payload.riderId = refId;
    }

    // Use AI to generate a better payload if available
    if (aiLayer?.enabled && !payload) {
      const aiPayload = await aiLayer.generateBody({
        endpoint: def.createPath,
        title: `Create test ${def.entityType}`,
        method: 'POST',
        responseChain: {},
        classification: 'positive',
        testData: '',
        steps: 'Create resource',
        expectedResult: 'Resource created'
      });
      if (aiPayload) payload = aiPayload;
    }

    if (!payload) continue;

    try {
      const url = `${apiBase}${def.createPath}`;
      log(`[SEED]   POST ${def.createPath}...`);

      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'Authorization': `Bearer ${bearerToken}`
        },
        body: JSON.stringify(payload)
      });

      const body = await resp.json().catch(() => null);

      if (resp.ok && body) {
        const id = def.extractId(body);
        if (id) {
          updated[def.entityType] = String(id);
          log(`[SEED]   ✓ ${def.entityType} created: ${id}`);
          seeded++;
        } else {
          log(`[SEED]   ⚠ ${def.entityType}: created but could not extract ID`);
        }
      } else {
        const msg = body?.message || `HTTP ${resp.status}`;
        log(`[SEED]   ✗ ${def.entityType}: ${msg}`);
      }
    } catch (err) {
      log(`[SEED]   ✗ ${def.entityType}: ${err.message}`);
    }
  }

  log(`[SEED] ═══════════════════════════════════════`);
  log(`[SEED] Seeded ${seeded} resources`);
  log(`[SEED] ═══════════════════════════════════════`);

  return updated;
}

module.exports = { seedTestData };
