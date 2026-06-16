const fs = require('fs');
const path = require('path');

function safeReadJson(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function candidateFromOverride(override, config) {
  if (!override || typeof override !== 'object') return null;
  const method = String(override.method || 'GET').toUpperCase();
  const rawPath = String(override.path || override.url || '').trim();
  if (!rawPath) return null;

  let sampleUrl = rawPath;
  if (!/^https?:\/\//i.test(rawPath)) {
    const apiBase = String(config?.suites?.api?.baseUrl || config?.api?.baseUrl || '').trim();
    if (!apiBase) return null;
    sampleUrl = new URL(rawPath.replace(/^\/+/, ''), apiBase.endsWith('/') ? apiBase : `${apiBase}/`).toString();
  }

  return {
    score: Number(override.score || 999),
    method,
    normalizedPath: (() => {
      try { return '/' + new URL(sampleUrl).pathname.split('/api/').slice(1).join('/api/').replace(/^\/+/, ''); } catch { return rawPath; }
    })(),
    sampleUrl,
    triggers: ['mapping-override'],
    overrideReason: override.reason || 'explicit-case-override'
  };
}

function normalizeOverrideMap(raw, config) {
  if (!raw || typeof raw !== 'object') return new Map();
  const map = new Map();
  for (const [caseId, override] of Object.entries(raw)) {
    const candidate = candidateFromOverride(override, config);
    if (candidate) map.set(String(caseId), { ...override, candidate });
  }
  return map;
}

function loadMappingOverrides(config) {
  const configuredPath = String(config?.mapping?.overridesPath || config?.suites?.mappingOverridesPath || 'reports/mapping-overrides.json');
  const filePath = path.resolve(process.cwd(), configuredPath);
  const raw = safeReadJson(filePath);
  return {
    filePath,
    entries: normalizeOverrideMap(raw, config)
  };
}

module.exports = { candidateFromOverride, loadMappingOverrides };