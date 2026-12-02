'use strict';

const { createProvider } = require('../ai/provider');
const { info } = require('../utils/logger');

/**
 * AI-powered endpoint inference.
 * Extracts API base URL from frontend JS bundles and uses Gemini to infer
 * endpoint paths from test case metadata.
 *
 * @param {object} opts
 * @param {object} opts.config - Suite config
 * @param {object} opts.runtime - Runtime context (bearerToken, etc.)
 * @param {Array}  opts.testCases - Test cases without endpoints
 * @param {string} opts.frontendUrl - Frontend base URL
 * @param {function} [opts.onLog] - Log callback
 * @returns {Promise<{ inferredEndpoints: Array, discoveredApiBase: string }>}
 */
async function inferEndpointsWithAi({ config, runtime, testCases, frontendUrl, onLog }) {
  const log = (msg) => onLog?.(`[AI-ENDPOINT-INFERENCE] ${msg}`);

  log('Starting AI-powered endpoint inference...');

  // Step 1: Create AI provider
  const aiConfig = config?.ai || { provider: 'gemini', model: 'gemini-2.5-flash' };
  if (!aiConfig.provider) aiConfig.provider = 'gemini';
  if (!aiConfig.model) aiConfig.model = 'gemini-2.5-flash';

  const provider = createProvider(aiConfig);
  if (!provider || provider.model === '') {
    log('⚠ AI provider not available — cannot infer endpoints');
    return { inferredEndpoints: testCases, discoveredApiBase: '' };
  }

  // Step 2: Extract API base URL from frontend JS bundle
  log('Fetching frontend page to extract API base URL from JS bundles...');
  let discoveredApiBase = '';
  let jsApiPaths = [];

  try {
    const { apiBase, paths } = await extractApiInfoFromFrontend(frontendUrl, log);
    discoveredApiBase = apiBase;
    jsApiPaths = paths;
    if (apiBase) {
      log(`✓ Discovered API base from frontend JS: ${apiBase}`);
    }
    if (paths.length > 0) {
      log(`✓ Found ${paths.length} API path patterns in JS bundle`);
    }
  } catch (err) {
    log(`⚠ Could not extract API info from frontend: ${err.message}`);
  }

  // Step 3: Use Gemini to infer endpoints from test case titles
  log('Using AI to infer API endpoints from test case descriptions...');

  const testCasesNeedingEndpoints = testCases.filter(tc =>
    !(tc.endpoints || tc.Endpoints || '').toString().trim()
  );

  if (testCasesNeedingEndpoints.length === 0) {
    log('All test cases already have endpoints — nothing to infer');
    return { inferredEndpoints: testCases, discoveredApiBase };
  }

  log(`Inferring endpoints for ${testCasesNeedingEndpoints.length} test cases...`);

  // Batch test cases — size comes from config (user-configurable via UI dropdown)
  const BATCH_SIZE = config?.ai?.batchSize || 20;
  const MAX_RETRIES = 2;
  const batches = [];
  for (let i = 0; i < testCasesNeedingEndpoints.length; i += BATCH_SIZE) {
    batches.push(testCasesNeedingEndpoints.slice(i, i + BATCH_SIZE));
  }

  const inferredMap = new Map(); // testCaseId -> inferred endpoint

  for (let batchIdx = 0; batchIdx < batches.length; batchIdx++) {
    const batch = batches[batchIdx];
    log(`Processing batch ${batchIdx + 1}/${batches.length} (${batch.length} test cases)...`);

    let batchSuccess = false;
    for (let attempt = 0; attempt <= MAX_RETRIES && !batchSuccess; attempt++) {
      if (attempt > 0) {
        log(`  Retry ${attempt}/${MAX_RETRIES} for batch ${batchIdx + 1}...`);
        await new Promise(r => setTimeout(r, 2000)); // Wait before retry
      }

      try {
        const prompt = buildInferencePrompt(batch, discoveredApiBase, jsApiPaths, frontendUrl);
        const result = await provider.complete(prompt, { temperature: 0.1, maxTokens: 4096, format: 'json' });

        if (result.success && result.text) {
          const parsed = parseInferenceResponse(result.text);
          const parsedCount = Object.keys(parsed).length;
          if (parsedCount > 0) {
            for (const [id, endpoint] of Object.entries(parsed)) {
              if (endpoint && endpoint.trim()) {
                // Ensure the path portion starts with /
                let cleanEndpoint = endpoint.trim();
                const methodMatch = cleanEndpoint.match(/^(GET|POST|PUT|PATCH|DELETE)\s+(.+)$/i);
                if (methodMatch) {
                  let path = methodMatch[2].trim();
                  if (!path.startsWith('/')) path = '/' + path;
                  cleanEndpoint = `${methodMatch[1].toUpperCase()} ${path}`;
                } else if (!cleanEndpoint.startsWith('/')) {
                  cleanEndpoint = '/' + cleanEndpoint;
                }
                inferredMap.set(id, cleanEndpoint);
              }
            }
            log(`  Batch ${batchIdx + 1}: inferred ${parsedCount} endpoints`);
            batchSuccess = true;
          } else {
            log(`  ⚠ Batch ${batchIdx + 1}: AI returned empty JSON`);
          }
        } else {
          log(`  ⚠ Batch ${batchIdx + 1} failed: ${result.error || 'empty response'}`);
        }
      } catch (err) {
        log(`  ⚠ Batch ${batchIdx + 1} error: ${err.message}`);
      }
    } // end retry loop

    // Rate limiting between batches
    if (batchIdx < batches.length - 1) {
      await new Promise(r => setTimeout(r, 1500));
    }
  }

  // Step 4: Apply inferred endpoints to test cases
  const inferredEndpoints = testCases.map(tc => {
    const id = tc.id || tc.ID || '';
    const existing = (tc.endpoints || tc.Endpoints || '').toString().trim();
    if (existing) return tc;

    const inferred = inferredMap.get(id);
    if (inferred) {
      return { ...tc, endpoints: inferred };
    }
    return tc;
  });

  const totalInferred = inferredMap.size;
  log(`✓ AI inference complete: ${totalInferred}/${testCasesNeedingEndpoints.length} endpoints inferred`);

  return { inferredEndpoints, discoveredApiBase };
}

/**
 * Fetch the frontend page and extract API-related information from its JS bundles.
 */
async function extractApiInfoFromFrontend(frontendUrl, log) {
  let apiBase = '';
  const paths = [];

  // Fetch the HTML page
  const resp = await fetch(frontendUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0 TestEngine/1.0' },
    redirect: 'follow'
  });

  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} fetching ${frontendUrl}`);
  }

  const html = await resp.text();

  // Extract JS bundle URLs from the HTML
  const scriptUrls = [];
  const scriptRegex = /src=["']([^"']*\.js)["']/g;
  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    let scriptUrl = match[1];
    if (scriptUrl.startsWith('/')) {
      const base = new URL(frontendUrl);
      scriptUrl = `${base.origin}${scriptUrl}`;
    } else if (!scriptUrl.startsWith('http')) {
      const base = new URL(frontendUrl);
      scriptUrl = `${base.origin}/${scriptUrl}`;
    }
    scriptUrls.push(scriptUrl);
  }

  log(`Found ${scriptUrls.length} JS bundle(s) to analyze`);

  // Fetch and analyze each JS bundle (limit to first 3 main bundles)
  const mainBundles = scriptUrls
    .filter(url => /index|main|app|chunk/i.test(url))
    .slice(0, 3);

  // If no "main" bundles found, just take the first 2
  const bundlesToFetch = mainBundles.length > 0 ? mainBundles : scriptUrls.slice(0, 2);

  for (const bundleUrl of bundlesToFetch) {
    try {
      const bundleResp = await fetch(bundleUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 TestEngine/1.0' }
      });
      if (!bundleResp.ok) continue;

      const jsText = await bundleResp.text();

      // Extract API base URLs — look for common SPA patterns
      const apiUrlPatterns = [
        // Vite/React env vars
        /VITE_API_(?:URL|BASE|BACKEND)['"]\s*[,:]?\s*['"]([^'"]+)['"]/gi,
        /REACT_APP_API_(?:URL|BASE)['"]\s*[,:]?\s*['"]([^'"]+)['"]/gi,
        /NEXT_PUBLIC_API_(?:URL|BASE)['"]\s*[,:]?\s*['"]([^'"]+)['"]/gi,
        // Direct URL assignments (common in built bundles)
        /(?:apiUrl|apiBase|baseURL|API_URL|API_BASE|backendUrl)\s*[=:]\s*['"]((https?:\/\/[^'"]+))['"]/gi,
        // Axios/fetch base URL patterns
        /baseURL\s*[=:]\s*['"]((https?:\/\/[^'"]+))['"]/gi,
        // Environment variable interpolation results (after build)
        /["']((https?:\/\/[^'"]*(?:api|backend|server)[^'"]*))["']/gi,
      ];

      for (const pattern of apiUrlPatterns) {
        let urlMatch;
        while ((urlMatch = pattern.exec(jsText)) !== null) {
          const url = urlMatch[1] || urlMatch[2];
          if (url && !url.includes('google') && !url.includes('facebook') &&
              !url.includes('sentry') && !url.includes('analytics') &&
              !url.includes('cloudfront') && !url.includes('cdn') &&
              url.length < 200) {
            if (!apiBase) apiBase = url.replace(/\/$/, '');
            log(`  Found potential API URL: ${url}`);
          }
        }
      }

      // Extract API path patterns from the bundle
      const pathPatterns = [
        /["']\/api\/([a-z][a-z0-9\-/]+)["']/gi,
        /["']\/v[12]\/([a-z][a-z0-9\-/]+)["']/gi,
        /["'](\/[a-z]+\/[a-z]+(?:\/[a-z\-:]+)*)["']/gi,
      ];

      for (const pattern of pathPatterns) {
        let pathMatch;
        while ((pathMatch = pattern.exec(jsText)) !== null) {
          const p = pathMatch[1] || pathMatch[0].replace(/["']/g, '');
          if (p.length > 3 && p.length < 100 &&
              !p.includes('.js') && !p.includes('.css') &&
              !p.includes('node_modules') && !p.includes('assets')) {
            paths.push(p);
          }
        }
      }

      // Also look for fetch/axios call patterns with path strings
      const fetchPaths = jsText.match(/(?:fetch|axios|get|post|put|patch|delete)\s*\(\s*[`"']([^`"']*\/[a-z][^`"']*)[`"']/gi) || [];
      for (const fp of fetchPaths) {
        const pathExtract = fp.match(/[`"']([^`"']+)[`"']/);
        if (pathExtract && pathExtract[1] && pathExtract[1].startsWith('/')) {
          paths.push(pathExtract[1]);
        }
      }

    } catch (err) {
      log(`  ⚠ Error fetching bundle ${bundleUrl}: ${err.message}`);
    }
  }

  // Deduplicate paths
  const uniquePaths = [...new Set(paths)].slice(0, 50);

  return { apiBase, paths: uniquePaths };
}

/**
 * Build the Gemini prompt for endpoint inference.
 */
function buildInferencePrompt(testCases, apiBase, jsApiPaths, frontendUrl) {
  const testCaseList = testCases.map(tc => {
    const id = tc.id || tc.ID || '';
    const title = tc.title || tc.Title || '';
    const module = tc.module || tc.Module || '';
    const steps = tc.steps || tc.Steps || '';
    const expectedResult = tc.expectedResult || tc.ExpectedResult || tc['Expected Result'] || '';
    return `- ID: ${id} | Module: ${module} | Title: ${title}${steps ? ' | Steps: ' + steps.substring(0, 100) : ''}${expectedResult ? ' | Expected: ' + expectedResult.substring(0, 80) : ''}`;
  }).join('\n');

  const pathContext = jsApiPaths.length > 0
    ? `\nAPI paths found in the frontend JavaScript bundle:\n${jsApiPaths.slice(0, 30).join('\n')}\n`
    : '';

  const apiBaseContext = apiBase
    ? `The backend API base URL is: ${apiBase}\nAll API paths should be relative to this base (the base already includes the API prefix).`
    : `The frontend URL is: ${frontendUrl}. The backend API is on the same domain but routed through a path prefix. Look at the discovered paths — if they don't include /api/, the API base likely includes it (e.g., base = "https://domain.com/api" and paths are relative like "/auth/register").`;

  return `You are an API endpoint inference engine for a QA testing tool.

Given a list of test cases for a web application, infer the most likely REST API endpoint path and HTTP method for each test case.

${apiBaseContext}
${pathContext}
CRITICAL: Use ONLY the API paths found above from the frontend JavaScript bundle. These are the REAL routes the application uses. Do NOT invent paths — map test cases to the closest matching path from the discovered list. If a path starts with "auth/" or "public/", prefix it with "/" to make it "/auth/..." or "/public/...".

Test cases to infer endpoints for:
${testCaseList}

Rules:
1. ONLY use paths that were found in the frontend JS bundle above. The real API paths are the ones listed — do not guess alternatives.
2. Infer the HTTP method from the action: registration/creation = POST, validation = POST, upload = POST, verification = POST, listing = GET, status check = GET
3. For validation error tests (empty field, invalid format), use the same endpoint as the successful version
4. If you cannot confidently map a test case to a discovered path, use an empty string — do NOT invent endpoints
5. Return paths starting with "/" (e.g., "/auth/register" not "auth/register")

Respond ONLY with a JSON object mapping test case ID to "METHOD /path":
{
  "EXP-REG-001": "POST /auth/register",
  "EXP-REG-002": "POST /auth/register",
  ...
}`;
}

/**
 * Parse the AI response into a map of testCaseId -> endpoint.
 */
function parseInferenceResponse(text) {
  try {
    // Try direct JSON parse
    const parsed = JSON.parse(text);
    if (typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {}

  // Try extracting JSON from markdown code block
  const jsonMatch = text.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/);
  if (jsonMatch) {
    try {
      return JSON.parse(jsonMatch[1]);
    } catch {}
  }

  // Try finding JSON object in the text
  const braceMatch = text.match(/\{[\s\S]*\}/);
  if (braceMatch) {
    try {
      return JSON.parse(braceMatch[0]);
    } catch {}
  }

  return {};
}

module.exports = {
  inferEndpointsWithAi,
  extractApiInfoFromFrontend,
  buildInferencePrompt,
  parseInferenceResponse
};
