/**
 * Synthesize an OpenAPI 3.0 spec from discovered service catalog + network events.
 */

const fs = require('fs');
const path = require('path');

function safeJsonParse(text) {
  if (!text) return null;
  if (typeof text === 'object') return text;
  try { return JSON.parse(text); } catch { return null; }
}

function inferJsonSchema(value, depth = 0) {
  if (value == null || depth > 4) return { type: 'string' };
  if (Array.isArray(value)) {
    return {
      type: 'array',
      items: value.length ? inferJsonSchema(value[0], depth + 1) : { type: 'object' }
    };
  }
  if (typeof value === 'object') {
    const properties = {};
    const required = [];
    for (const [key, val] of Object.entries(value)) {
      properties[key] = inferJsonSchema(val, depth + 1);
      if (val != null) required.push(key);
    }
    return { type: 'object', properties, ...(required.length ? { required } : {}) };
  }
  if (typeof value === 'number') return Number.isInteger(value) ? { type: 'integer' } : { type: 'number' };
  if (typeof value === 'boolean') return { type: 'boolean' };
  return { type: 'string' };
}

function toOpenApiPath(normalizedPath, apiBasePath = '') {
  let p = normalizedPath || '/';
  if (apiBasePath && p.startsWith(apiBasePath)) {
    p = p.slice(apiBasePath.length) || '/';
  }
  if (!p.startsWith('/')) p = `/${p}`;
  return p
    .replace(/:uuid/g, '{uuid}')
    .replace(/:id/g, '{id}');
}

function operationId(method, openApiPath) {
  const slug = openApiPath
    .replace(/[{}]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  return `${method.toLowerCase()}_${slug || 'root'}`;
}

function buildParameters(query = {}) {
  return Object.keys(query).map((name) => ({
    name,
    in: 'query',
    schema: { type: typeof query[name] === 'number' ? 'number' : 'string' },
    example: query[name]
  }));
}

function pickBestEvent(events, method, normalizedPath) {
  return events.find((e) =>
    e.method === method
    && (e.normalizedPath === normalizedPath || e.path?.includes(normalizedPath))
    && (e.postData || e.responseBody)
  ) || events.find((e) => e.method === method && e.normalizedPath === normalizedPath) || null;
}

function buildOpenApiSpec({ serviceCatalog, networkEvents = [], config = {}, runId, title }) {
  const apiBaseUrl = config.suites?.api?.baseUrl || config.discovery?.apiBaseUrl || config.api?.baseUrl || '';
  let serverUrl = apiBaseUrl || config.baseUrl || 'http://localhost';
  try {
    const parsed = new URL(serverUrl);
    serverUrl = `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}`;
  } catch {}

  const apiBasePath = (() => {
    try { return new URL(serverUrl).pathname.replace(/\/$/, ''); } catch { return ''; }
  })();

  const paths = {};
  const tags = new Set();

  for (const service of serviceCatalog || []) {
    const openApiPath = toOpenApiPath(service.normalizedPath, apiBasePath);
    const method = (service.method || 'GET').toLowerCase();
    const sample = service.samples?.[0] || {};
    const event = pickBestEvent(networkEvents, service.method, service.normalizedPath);

    const tag = openApiPath.split('/').filter(Boolean)[0] || 'default';
    tags.add(tag);

    if (!paths[openApiPath]) paths[openApiPath] = {};

    const parameters = buildParameters(sample.query || {});
    const requestBody = (() => {
      const bodyRaw = event?.postData || service.requestBody;
      const parsed = safeJsonParse(bodyRaw);
      if (!parsed) return undefined;
      return {
        required: true,
        content: {
          'application/json': { schema: inferJsonSchema(parsed), example: parsed }
        }
      };
    })();

    const responses = {};
    const statusCodes = Object.keys(service.statuses || { '200': 1 });
    for (const code of statusCodes) {
      const status = Number(code);
      if (!Number.isFinite(status)) continue;
      const responseSchema = (() => {
        const body = event?.responseBody;
        const parsed = safeJsonParse(body);
        if (!parsed) return { type: 'object' };
        return inferJsonSchema(parsed);
      })();

      responses[String(status)] = {
        description: status < 400 ? 'Successful response' : 'Error response',
        content: {
          'application/json': {
            schema: responseSchema,
            ...(event?.responseBody ? { example: safeJsonParse(event.responseBody) || event.responseBody } : {})
          }
        }
      };
    }
    if (!Object.keys(responses).length) {
      responses['200'] = { description: 'Successful response' };
    }

    paths[openApiPath][method] = {
      tags: [tag],
      summary: `${service.method} ${service.normalizedPath}`,
      operationId: operationId(service.method, openApiPath),
      ...(parameters.length ? { parameters } : {}),
      ...(requestBody ? { requestBody } : {}),
      responses
    };
  }

  return {
    openapi: '3.0.3',
    info: {
      title: title || config.projectName || 'Discovered API',
      version: runId || '1.0.0',
      description: 'Auto-synthesized from Playwright network capture and Crawl4AI discovery.'
    },
    servers: [{ url: serverUrl, description: 'Discovered API base URL' }],
    tags: [...tags].sort().map((name) => ({ name })),
    paths
  };
}

function writeOpenApiArtifacts({ serviceCatalog, networkEvents, config, runId, reportsDir }) {
  const outDir = reportsDir || path.resolve(process.cwd(), 'reports');
  fs.mkdirSync(outDir, { recursive: true });

  const spec = buildOpenApiSpec({ serviceCatalog, networkEvents, config, runId });
  const jsonPath = path.join(outDir, `openapi-${runId}.json`);
  const yamlPath = path.join(outDir, `openapi-${runId}.yaml`);

  fs.writeFileSync(jsonPath, JSON.stringify(spec, null, 2), 'utf8');

  const yaml = toSimpleYaml(spec);
  fs.writeFileSync(yamlPath, yaml, 'utf8');

  return {
    spec,
    json: jsonPath,
    yaml: yamlPath,
    operationCount: Object.values(spec.paths).reduce((n, ops) => n + Object.keys(ops).length, 0)
  };
}

function toSimpleYaml(obj, indent = 0) {
  const pad = '  '.repeat(indent);
  if (obj == null) return `${pad}null\n`;
  if (Array.isArray(obj)) {
    if (!obj.length) return `${pad}[]\n`;
    return obj.map((item) => {
      if (item && typeof item === 'object') {
        const lines = toSimpleYaml(item, indent + 1).trimEnd().split('\n');
        return `${pad}-\n${lines.map((l) => `  ${l}`).join('\n')}\n`;
      }
      return `${pad}- ${formatYamlScalar(item)}\n`;
    }).join('');
  }
  if (typeof obj === 'object') {
    return Object.entries(obj).map(([key, value]) => {
      if (value && typeof value === 'object') {
        return `${pad}${key}:\n${toSimpleYaml(value, indent + 1)}`;
      }
      return `${pad}${key}: ${formatYamlScalar(value)}\n`;
    }).join('');
  }
  return `${pad}${formatYamlScalar(obj)}\n`;
}

function formatYamlScalar(value) {
  if (typeof value === 'string') {
    if (/[:#{}[\],&*!|>'"%@`]|^\s|\s$/.test(value)) return JSON.stringify(value);
    return value;
  }
  return String(value);
}

module.exports = {
  buildOpenApiSpec,
  writeOpenApiArtifacts,
  toOpenApiPath,
  inferJsonSchema
};
