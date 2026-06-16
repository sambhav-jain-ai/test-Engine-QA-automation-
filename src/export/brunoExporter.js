/**
 * Export discovered API endpoints as a Bruno collection (.bru files).
 * https://docs.usebruno.com/bru-cli/collection-format
 */

const fs = require('fs');
const path = require('path');

function slugify(text) {
  return String(text || 'request')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'request';
}

function folderForPath(normalizedPath) {
  const parts = String(normalizedPath || '/').split('/').filter(Boolean);
  return parts[0] || 'root';
}

function brunoMethodBlock(method, url, bodyType = 'none') {
  const m = method.toLowerCase();
  return `${m} {
  url: ${url}
  body: ${bodyType}
  auth: inherit
}`;
}

function formatJsonBody(body) {
  if (!body) return '';
  const text = typeof body === 'string' ? body : JSON.stringify(body, null, 2);
  return `\nbody:json {
  ${text.split('\n').join('\n  ')}
}`;
}

function formatQueryBlock(query = {}) {
  const keys = Object.keys(query);
  if (!keys.length) return '';
  const lines = keys.map((k) => `  ${k}: ${query[k]}`);
  return `\nparams:query {
${lines.join('\n')}
}`;
}

function writeBruRequest({ name, method, url, query, body, seq }) {
  const bodyType = body ? 'json' : 'none';
  return `meta {
  name: ${name}
  type: http
  seq: ${seq}
}

${brunoMethodBlock(method, url, bodyType)}${formatQueryBlock(query)}${body ? formatJsonBody(body) : ''}
`;
}

function writeCollectionMeta({ collectionName, baseUrlVar = 'baseUrl' }) {
  return `meta {
  name: ${collectionName}
}

headers {
  accept: application/json
  content-type: application/json
}

auth {
  mode: inherit
}

vars:pre-request {
  ${baseUrlVar}: ${baseUrlVar}
}
`;
}

function writeEnvironment({ name, baseUrl, authToken = '' }) {
  return `vars {
  baseUrl: ${baseUrl}
  authToken: ${authToken}
}
`;
}

function exportBrunoCollection({
  serviceCatalog = [],
  config = {},
  runId,
  outputDir,
  collectionName
}) {
  const apiBaseUrl = config.suites?.api?.baseUrl || config.discovery?.apiBaseUrl || config.baseUrl || '';
  const normalizedBase = String(apiBaseUrl).replace(/\/+$/, '');
  const collectionDir = outputDir || path.resolve(process.cwd(), 'reports', `bruno-${runId}`);
  fs.mkdirSync(collectionDir, { recursive: true });
  fs.mkdirSync(path.join(collectionDir, 'environments'), { recursive: true });

  const name = collectionName || `${config.projectName || 'TestEngine'} API`;
  const brunoJson = {
    version: '1',
    name: slugify(name).replace(/-/g, '_'),
    type: 'collection',
    ignore: ['node_modules', '.git']
  };

  fs.writeFileSync(path.join(collectionDir, 'bruno.json'), JSON.stringify(brunoJson, null, 2), 'utf8');
  fs.writeFileSync(
    path.join(collectionDir, 'collection.bru'),
    writeCollectionMeta({ collectionName: name }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(collectionDir, 'environments', 'local.bru'),
    writeEnvironment({ name: 'local', baseUrl: normalizedBase || '{{baseUrl}}' }),
    'utf8'
  );

  const folderMap = new Map();
  let seq = 1;
  const requests = [];

  for (const service of serviceCatalog) {
    const folder = folderForPath(service.normalizedPath);
    const folderDir = path.join(collectionDir, folder);
    if (!folderMap.has(folder)) {
      fs.mkdirSync(folderDir, { recursive: true });
      folderMap.set(folder, true);
    }

    const sample = service.samples?.[0] || {};
    const relPath = service.normalizedPath.startsWith('/')
      ? service.normalizedPath
      : `/${service.normalizedPath}`;
    const url = `{{baseUrl}}${relPath}`;
    const reqName = `${service.method} ${service.normalizedPath}`;
    const fileName = `${String(seq).padStart(3, '0')}-${slugify(reqName)}.bru`;

    const body = (() => {
      const raw = service.requestBody || sample.postData;
      if (!raw) return null;
      try { return typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return null; }
    })();

    const content = writeBruRequest({
      name: reqName,
      method: service.method,
      url,
      query: sample.query,
      body,
      seq
    });

    const filePath = path.join(folderDir, fileName);
    fs.writeFileSync(filePath, content, 'utf8');
    requests.push({ folder, file: fileName, method: service.method, path: service.normalizedPath });
    seq += 1;
  }

  const manifestPath = path.join(collectionDir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify({
    runId,
    collectionName: name,
    baseUrl: normalizedBase,
    requestCount: requests.length,
    requests
  }, null, 2), 'utf8');

  return {
    dir: collectionDir,
    manifest: manifestPath,
    requestCount: requests.length,
    collectionName: name
  };
}

function exportBrunoFromOpenApi({ openApiSpec, runId, outputDir, collectionName }) {
  const serviceCatalog = [];
  for (const [openApiPath, methods] of Object.entries(openApiSpec.paths || {})) {
    for (const [method, op] of Object.entries(methods)) {
      if (!['get', 'post', 'put', 'patch', 'delete', 'head', 'options'].includes(method)) continue;
      const sample = {
        query: {},
        url: `${openApiSpec.servers?.[0]?.url || ''}${openApiPath}`
      };
      const bodyExample = op.requestBody?.content?.['application/json']?.example;
      serviceCatalog.push({
        method: method.toUpperCase(),
        normalizedPath: openApiPath,
        samples: [sample],
        requestBody: bodyExample ? JSON.stringify(bodyExample) : null
      });
    }
  }

  return exportBrunoCollection({
    serviceCatalog,
    config: { projectName: openApiSpec.info?.title, suites: { api: { baseUrl: openApiSpec.servers?.[0]?.url } } },
    runId,
    outputDir,
    collectionName: collectionName || openApiSpec.info?.title
  });
}

module.exports = {
  exportBrunoCollection,
  exportBrunoFromOpenApi,
  writeBruRequest
};
