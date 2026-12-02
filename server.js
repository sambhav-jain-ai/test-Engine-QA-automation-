/**
 * server.js — TestEngine API Server
 * ====================================
 * The HTTP bridge between the HTML frontend and the Node.js/Playwright agents.
 * Runs on http://127.0.0.1:8000
 *
 * ENDPOINTS:
 *   GET  /health                    → health check
 *   GET  /api/v1/status/:runId      → poll live logs for a running job
 *   GET  /api/v1/complete/:runId    → check if job finished + get report URL
 *   GET  /api/v1/reports            → list all generated reports
 *   POST /api/v1/upload-suite       → upload an XLSX/CSV test suite file
 *   POST /api/v1/run-codegen        → CLASSIFIED: classifies + runs test cases via classified pipeline
 *   POST /api/v1/run-xlsx-suite     → run full 4-step pipeline (Discovery → Map → Suite)

 *
 * CODEGEN PIPELINE (autonomous, 3 steps):
 *   Step 1: Auth via API bootstrap or Playwright UI (OTP supported)
 *   Step 2: Classify test cases from XLSX (ui / backend / mixed)
 *   Step 3: Execute classified pipeline → Produce HTML report
 *
 * XLSX PIPELINE (4 steps, run automatically in sequence):
 *   Step 1: agent-discovery.js       → Playwright + Crawl4AI crawl, discovery-catalog-{runId}.json
 *   Step 2: agent-upgrade.js       → OpenAPI synthesis + Bruno export + Schemathesis
 *   Step 3: agent-map-services.js  → reads XLSX + catalog, case-service-map-{runId}.json
 *   Step 4: agent-suite-mapped.js  → executes every XLSX test case, writes HTML report
 */

require('dotenv').config({ path: require('path').resolve(__dirname, '.env') });

const express   = require('express');
const cors      = require('cors');
const multer    = require('multer');
const { spawn } = require('child_process');
const path      = require('path');
const fs        = require('fs');

const app  = express();
const PORT = process.env.SERVER_PORT || 8000;

// ─── Directory setup ──────────────────────────────────────────────────────────
const FRONTEND_DIR = path.resolve(__dirname, 'frontend');
const REPORTS_DIR  = path.resolve(__dirname, 'reports');
const SUITES_DIR   = path.resolve(__dirname, 'test_suites', 'admin');
const TMP_DIR      = path.resolve(__dirname, 'configs', 'tmp');
const EVIDENCE_DIR = path.resolve(__dirname, 'evidence');

[REPORTS_DIR, SUITES_DIR, TMP_DIR, EVIDENCE_DIR].forEach(d => fs.mkdirSync(d, { recursive: true }));

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(FRONTEND_DIR));
app.use('/reports', express.static(REPORTS_DIR));
app.use('/evidence', express.static(EVIDENCE_DIR));

// ─── XLSX File Upload (multer) ────────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, SUITES_DIR),
  filename:    (_req, file, cb) => {
    const ext = path.extname(file.originalname) || '.xlsx';
    cb(null, `suite_upload_${Date.now()}${ext}`);
  }
});
const upload = multer({
  storage,
  fileFilter: (_req, file, cb) => {
    if (/\.(xlsx|xls|csv)$/i.test(file.originalname)) cb(null, true);
    else cb(new Error('Only .xlsx, .xls, or .csv files are accepted.'), false);
  },
  limits: { fileSize: 50 * 1024 * 1024 } // 50 MB max
});

// ─── In-memory log store ──────────────────────────────────────────────────────
// Stores live stdout lines per runId so the frontend can poll them.
const logStore     = {};   // { runId: string[] }
const completions  = {};   // { runId: { done, exitCode, report_url, steps? } }
const otpRequests  = {};   // { runId: { pending: true, resolve: fn, timestamp } }
const MAX_LINES    = 30000;

function log(runId, line) {
  if (!logStore[runId]) logStore[runId] = [];
  logStore[runId].push(line);
  if (logStore[runId].length > MAX_LINES) logStore[runId].shift();
  process.stdout.write(`[${runId}] ${line}\n`);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Build a full valid config JSON from the suite-config.json base,
 * overriding ALL host-specific fields with what the user submitted.
 *
 * URL resolution priority for the API base:
 *   1. backend_url  — user explicitly provided a separate API base
 *   2. target_url   — used as both the UI base AND the API base origin
 */
function buildConfig(payload, runId) {
  const basePath = path.resolve(__dirname, 'configs', 'suite-config.json');
  let base = {};
  try { base = JSON.parse(fs.readFileSync(basePath, 'utf8')); } catch {}

  const { target_url, backend_url, auth = {} } = payload;

  // ── Normalize URLs (fix common typos like missing // in protocol) ───────
  function normalizeUrl(rawUrl) {
    if (!rawUrl) return '';
    let url = rawUrl.trim();
    // Fix: "http:/host" → "http://host" and "https:/host" → "https://host"
    url = url.replace(/^(https?):\/([^/])/, '$1://$2');
    // If no protocol at all, assume http://
    if (!/^https?:\/\//.test(url)) {
      url = 'http://' + url.replace(/^\/+/, '');
    }
    return url.replace(/\/$/, '');
  }

  // ── Parse the user-provided URLs ────────────────────────────────────────
  let targetOrigin = '';
  let targetLoginPath = '/login';  // sensible default

  const normalizedTarget = normalizeUrl(target_url);
  const normalizedBackend = normalizeUrl(backend_url);

  if (normalizedTarget) {
    try {
      const parsed = new URL(normalizedTarget);
      targetOrigin = parsed.origin;
      // If the user pasted the full login URL, extract the path; otherwise default
      if (/login/i.test(parsed.pathname)) {
        targetLoginPath = parsed.pathname;
      }
    } catch {
      // target_url isn't a valid URL — use it as-is for origin
      targetOrigin = normalizedTarget;
    }
  }

  // API base: explicit backend_url wins; else use target origin
  let apiBase = '';
  if (normalizedBackend) {
    apiBase = normalizedBackend;
  } else if (targetOrigin) {
    apiBase = targetOrigin;
  }

  // ── Override baseUrl and allowedDomains ──────────────────────────────────
  if (targetOrigin) {
    // Use the full normalized target URL (with path) as baseUrl for crawling,
    // so the crawler starts at the exact page the user specified (e.g. /register)
    base.baseUrl = normalizedTarget || targetOrigin;
    try {
      base.allowedDomains = [new URL(targetOrigin).hostname];
    } catch {
      base.allowedDomains = [targetOrigin];
    }
  }

  // ── Override ALL auth URLs unconditionally ───────────────────────────────
  if (targetOrigin) {
    if (!base.auth) base.auth = {};
    base.auth.loginUrl = `${targetOrigin}${targetLoginPath}`;
    if (base.suites?.ui) {
      base.suites.ui.baseUrl = targetOrigin;
    }
  }

  // ── Override credentials ─────────────────────────────────────────────────
  if (auth.username) {
    base.auth.username = auth.username;
    if (base.suites?.credentials?.admin) base.suites.credentials.admin.username = auth.username;
  } else {
    // No credentials provided — clear placeholders so auth is skipped
    base.auth.username = '';
    if (base.suites?.credentials?.admin) base.suites.credentials.admin.username = '';
  }
  if (auth.password) {
    base.auth.password = auth.password;
    if (base.suites?.credentials?.admin) base.suites.credentials.admin.password = auth.password;
  } else {
    base.auth.password = '';
    if (base.suites?.credentials?.admin) base.suites.credentials.admin.password = '';
  }

  // ── Override API base URL ─────────────────────────────────────────────────
  if (apiBase) {
    if (!base.suites) base.suites = {};
    if (!base.suites.api) base.suites.api = {};
    base.suites.api.baseUrl = apiBase;
  }

  if (payload.upgrade) base.upgrade = { ...(base.upgrade || {}), ...payload.upgrade };

  // Screenshot toggle from frontend (defaults to true)
  if (!base.execution) base.execution = {};
  base.execution.screenshot = true;

  // AI batch size from frontend dropdown
  if (payload.aiBatchSize) {
    if (!base.ai) base.ai = {};
    base.ai.batchSize = parseInt(payload.aiBatchSize, 10) || 20;
  }

  const cfgPath = path.join(TMP_DIR, `config-${runId}.json`);
  fs.writeFileSync(cfgPath, JSON.stringify(base, null, 2), 'utf8');
  return cfgPath;
}

/**
 * Similarly build a discovery-specific config from discovery-config.json base.
 */
function buildDiscoveryConfig(payload, runId) {
  const basePath = path.resolve(__dirname, 'configs', 'discovery-config.json');
  let base = {};
  try { base = JSON.parse(fs.readFileSync(basePath, 'utf8')); } catch {}

  const { target_url, backend_url, auth = {} } = payload;

  // Reuse normalizeUrl from buildConfig scope — inline here for safety
  function normalizeUrl(rawUrl) {
    if (!rawUrl) return '';
    let url = rawUrl.trim();
    url = url.replace(/^(https?):\/([^/])/, '$1://$2');
    if (!/^https?:\/\//.test(url)) url = 'http://' + url.replace(/^\/+/, '');
    return url.replace(/\/$/, '');
  }

  const normTarget = normalizeUrl(target_url);
  const normBackend = normalizeUrl(backend_url);

  if (normTarget) {
    base.baseUrl = normTarget;
    if (base.discovery) base.discovery.startUrl = normTarget;
    try {
      const host = new URL(normTarget).hostname;
      base.allowedDomains = [host];
    } catch {}
  }
  if (auth.username) base.auth.username = auth.username;
  if (auth.password) base.auth.password = auth.password;
  if (normBackend) {
    if (base.discovery) base.discovery.apiBaseUrl = normBackend;
    if (base.suites?.api) base.suites.api.baseUrl = normBackend;
  }

  if (payload.upgrade) base.upgrade = { ...(base.upgrade || {}), ...payload.upgrade };

  const cfgPath = path.join(TMP_DIR, `discovery-${runId}.json`);
  fs.writeFileSync(cfgPath, JSON.stringify(base, null, 2), 'utf8');
  return cfgPath;
}

/**
 * Spawn a node child process, stream its output to logStore.
 * Resolves with { exitCode, stdout } when the process ends.
 *
 * The child process communicates OTP requests via signal files instead of stdin,
 * so OTP can be entered through the web UI.
 */
function runAgent(scriptPath, args, runId) {
  return new Promise((resolve) => {
    log(runId, `[SERVER] → node ${path.basename(scriptPath)} ${args.join(' ')}`);

    const child = spawn('node', [scriptPath, ...args], {
      cwd:   path.resolve(__dirname),
      env:   {
        ...process.env,
        OTP_MODE: 'file',           // Signal to auth modules: use file-based OTP
        OTP_RUN_ID: runId,          // So they know which signal file to use
        OTP_TMP_DIR: TMP_DIR        // Where to write/read OTP signal files
      },
      stdio: ['pipe', 'pipe', 'pipe']  // No more inherit — all through files/API
    });

    let stdout = '';

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
      text.split('\n').filter(Boolean).forEach(l => {
        // Detect OTP request signal from child process stdout
        if (l.includes('__OTP_NEEDED__')) {
          const msg = l.replace('__OTP_NEEDED__', '').trim() || 'Enter OTP code';
          otpRequests[runId] = { pending: true, message: msg, timestamp: Date.now() };
          log(runId, `[OTP] 🔑 OTP required — enter it in the web UI`);
        } else {
          log(runId, l);
        }
      });
    });

    child.stderr.on('data', (chunk) => {
      chunk.toString().split('\n').filter(Boolean).forEach(l => log(runId, `[STDERR] ${l}`));
    });

    child.on('close', (code) => {
      log(runId, `[SERVER] ← Process exited with code ${code}`);
      // Clean up OTP signal files
      try { fs.unlinkSync(path.join(TMP_DIR, `otp-request-${runId}.txt`)); } catch {}
      try { fs.unlinkSync(path.join(TMP_DIR, `otp-response-${runId}.txt`)); } catch {}
      delete otpRequests[runId];
      resolve({ exitCode: code ?? 1, stdout });
    });

    child.on('error', (err) => {
      log(runId, `[SERVER] Spawn error: ${err.message}`);
      resolve({ exitCode: -1, stdout: '' });
    });
  });
}

/**
 * Find the most recently modified HTML report in reports/.
 */
function latestHtmlReport() {
  try {
    return fs.readdirSync(REPORTS_DIR)
      .filter(f => f.endsWith('.html') && f.startsWith('report-'))
      .map(f => ({ f, t: fs.statSync(path.join(REPORTS_DIR, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
      .map(x => `/reports/${x.f}`)[0] || null;
  } catch { return null; }
}

/**
 * Find the HTML report for a specific runId.
 * Uses the unified naming pattern: report-{runId}.html
 */
function reportForRun(runId) {
  const exactName = `report-${runId}.html`;
  const exactPath = path.join(REPORTS_DIR, exactName);
  if (fs.existsSync(exactPath)) return `/reports/${exactName}`;
  // Fall back to latest report
  return latestHtmlReport();
}

/** Find the most recent JSON file starting with a given prefix in reports/ */
function latestJson(prefix) {
  try {
    const found = fs.readdirSync(REPORTS_DIR)
      .filter(f => f.startsWith(prefix) && f.endsWith('.json'))
      .map(f => ({ f, t: fs.statSync(path.join(REPORTS_DIR, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    return found.length ? path.join(REPORTS_DIR, found[0].f) : null;
  } catch { return null; }
}

// ─── Routes ───────────────────────────────────────────────────────────────────

// Health
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString(), server: 'TestEngine' });
});

// Live log polling — called every 2s by frontend
app.get('/api/v1/status/:runId', (req, res) => {
  const { runId } = req.params;
  const since = parseInt(req.query.since || '0', 10);
  const lines = logStore[runId] || [];
  res.json({ runId, lines: lines.slice(since), total: lines.length });
});

// Completion check
app.get('/api/v1/complete/:runId', (req, res) => {
  const result = completions[req.params.runId];
  if (!result) return res.json({ done: false, runId: req.params.runId });
  res.json({ done: true, ...result });
});

// List all reports
app.get('/api/v1/reports', (_req, res) => {
  try {
    const files = fs.readdirSync(REPORTS_DIR)
      .filter(f => f.endsWith('.html') || f.endsWith('.json'))
      .map(f => {
        const stat = fs.statSync(path.join(REPORTS_DIR, f));
        return { filename: f, url: `/reports/${f}`, size: stat.size, modified: stat.mtime };
      })
      .sort((a, b) => new Date(b.modified) - new Date(a.modified));
    res.json({ reports: files });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── UPLOAD XLSX ───────────────────────────────────────────────────────────────
app.post('/api/v1/upload-suite', upload.single('suite_file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded. Use field name "suite_file".' });

  // Remove older suite files — only the latest upload should remain.
  // This prevents loadSuiteCases from loading stale duplicates.
  try {
    const existing = fs.readdirSync(SUITES_DIR)
      .filter(f => /\.(xlsx|xls|csv)$/i.test(f) && f !== req.file.filename);
    for (const old of existing) {
      fs.unlinkSync(path.join(SUITES_DIR, old));
    }
  } catch { /* best effort cleanup */ }

  res.json({
    success:  true,
    filename: req.file.filename,
    path:     req.file.path,
    size:     req.file.size,
    message:  `Uploaded as ${req.file.filename}`
  });
});

// ── DELETE UPLOADED SUITE FILE ─────────────────────────────────────────────────
app.delete('/api/v1/upload-suite', (req, res) => {
  try {
    const files = fs.readdirSync(SUITES_DIR).filter(f => /\.(xlsx|xls|csv)$/i.test(f));
    if (files.length === 0) {
      return res.status(404).json({ error: 'No suite file found to delete.' });
    }
    for (const f of files) {
      fs.unlinkSync(path.join(SUITES_DIR, f));
    }
    res.json({ success: true, message: `Removed ${files.length} file(s).`, removed: files });
  } catch (err) {
    res.status(500).json({ error: `Delete failed: ${err.message}` });
  }
});

// ── UNIFIED PIPELINE (Single "Start Test" button) ─────────────────────────────
// Runs all 3 phases: UI Crawl → API Testing → AI Retry
app.post('/api/v1/run-unified', async (req, res) => {
  const runId = Date.now().toString();
  const payload = req.body || {};
  logStore[runId] = [];

  // ── Validation (instant) ──
  if (!payload.target_url) {
    return res.status(400).json({ error: 'target_url is required', runId });
  }
  try { new URL(payload.target_url); } catch {
    return res.status(400).json({ error: 'target_url is not a valid URL (must start with http:// or https://)', runId });
  }
  if (payload.backend_url) {
    try { new URL(payload.backend_url); } catch {
      return res.status(400).json({ error: 'backend_url is not a valid URL (must start with http:// or https://)', runId });
    }
  }

  const suiteFiles = fs.readdirSync(SUITES_DIR).filter(f => /\.(xlsx|xls|csv)$/i.test(f));
  if (!suiteFiles.length) {
    return res.status(400).json({
      error: 'No XLSX/CSV found. Please upload an Excel or CSV file first.',
      runId
    });
  }

  let cfgPath;
  try { cfgPath = buildConfig(payload, runId); }
  catch (err) { return res.status(500).json({ error: `Config build failed: ${err.message}`, runId }); }

  res.json({
    runId,
    status: 'started',
    poll_url: `/api/v1/status/${runId}`,
    message: 'Unified pipeline started: Phase 1 (UI Crawl) → Phase 2 (API Test) → Phase 3 (AI Retry)'
  });

  // Run the unified pipeline in-process with OTP callback wired to web UI
  try {
    const { runUnifiedPipeline } = require('./src/pipeline/unifiedPipeline');
    const { loadConfig } = require('./src/utils/configLoader');
    const { setOtpCallback } = require('./src/utils/otpPrompt');
    const config = loadConfig(cfgPath);

    // Register in-process OTP callback so askOtp() routes through the web UI
    setOtpCallback((message) => {
      return new Promise((resolve, reject) => {
        const responseFile = path.join(TMP_DIR, `otp-response-${runId}.txt`);
        // Clean up stale response file
        try { fs.unlinkSync(responseFile); } catch {}

        // Signal frontend that OTP is needed
        otpRequests[runId] = { pending: true, message: message || 'Enter OTP code', timestamp: Date.now() };
        log(runId, `[OTP] 🔑 OTP required — enter it in the web UI`);

        // Poll for the response file (written when user submits OTP via POST /api/v1/otp/:runId)
        const POLL_INTERVAL = 500;
        const MAX_WAIT = 300000; // 5 minutes
        const startTime = Date.now();

        const timer = setInterval(() => {
          try {
            if (fs.existsSync(responseFile)) {
              const otp = fs.readFileSync(responseFile, 'utf8').trim();
              clearInterval(timer);
              try { fs.unlinkSync(responseFile); } catch {}
              resolve(otp);
            } else if (Date.now() - startTime > MAX_WAIT) {
              clearInterval(timer);
              reject(new Error('OTP timeout: no response received within 5 minutes'));
            }
          } catch {}
        }, POLL_INTERVAL);
      });
    });

    const { summary, reportPaths } = await runUnifiedPipeline({
      suiteDir: SUITES_DIR,
      config,
      runId,
      onLog: (line) => log(runId, line)
    });

    // Clear OTP callback after pipeline completes
    setOtpCallback(null);

    const reportUrl = `/reports/${path.basename(reportPaths.html)}`;
    log(runId, `[PIPELINE] 📄 Report: ${reportUrl}`);

    completions[runId] = {
      exitCode: summary.totalFailed > 0 ? 1 : 0,
      report_url: reportUrl,
      runId,
      summary
    };
  } catch (err) {
    const { setOtpCallback } = require('./src/utils/otpPrompt');
    setOtpCallback(null);
    log(runId, `[PIPELINE] Fatal error: ${err.message}`);
    completions[runId] = { exitCode: 1, report_url: null, runId };
  }
});

// ── AUTONOMOUS CODEGEN PIPELINE (Classified) ─────────────────────────────────
// Reads the XLSX, classifies test cases, logs classification summary,
// then executes through the classified pipeline (backend → UI → mixed).
app.post('/api/v1/run-codegen', async (req, res) => {
  const runId   = Date.now().toString();
  const payload = req.body || {};
  logStore[runId] = [];

  // ── Validation (instant) ──
  if (!payload.target_url) {
    return res.status(400).json({ error: 'target_url is required', runId });
  }
  try { new URL(payload.target_url); } catch {
    return res.status(400).json({ error: 'target_url is not a valid URL (must start with http:// or https://)', runId });
  }
  if (payload.backend_url) {
    try { new URL(payload.backend_url); } catch {
      return res.status(400).json({ error: 'backend_url is not a valid URL (must start with http:// or https://)', runId });
    }
  }

  const suiteFiles = fs.readdirSync(SUITES_DIR).filter(f => /\.(xlsx|xls|csv)$/i.test(f));
  if (!suiteFiles.length) {
    return res.status(400).json({
      error: 'No XLSX/CSV found. Please upload an Excel or CSV file first.',
      runId
    });
  }

  let cfgPath;
  try { cfgPath = buildConfig(payload, runId); }
  catch (err) { return res.status(500).json({ error: `Config build failed: ${err.message}`, runId }); }

  res.json({
    runId,
    status: 'started',
    poll_url: `/api/v1/status/${runId}`,
    message: 'Classified pipeline started: Auth → Classify → Execute → Report'
  });

  log(runId, '\n[CODEGEN] ══════════════════════════════════════════════');
  log(runId, '[CODEGEN] Classified Endpoint-Driven Suite');
  log(runId, '[CODEGEN] ⚠️  If OTP is required, enter it in the web UI when prompted');
  log(runId, '[CODEGEN] ══════════════════════════════════════════════');

  try {
    const { runCrawlMapExecute } = require('./src/pipeline/crawlMapExecute');
    const { loadConfig } = require('./src/utils/configLoader');
    const { bootstrapApiAuth } = require('./src/codegen/apiBootstrapAuth');
    const { setOtpCallback } = require('./src/utils/otpPrompt');
    const config = loadConfig(cfgPath);

    // ── Authentication (same OTP flow as before) ────────────────────────────
    // Register in-process OTP callback so askOtp() routes through the web UI
    setOtpCallback((message) => {
      return new Promise((resolve, reject) => {
        const responseFile = path.join(TMP_DIR, `otp-response-${runId}.txt`);
        try { fs.unlinkSync(responseFile); } catch {}

        otpRequests[runId] = { pending: true, message: message || 'Enter OTP code', timestamp: Date.now() };
        log(runId, `[OTP] 🔑 OTP required — enter it in the web UI`);

        const POLL_INTERVAL = 500;
        const MAX_WAIT = 300000; // 5 minutes
        const startTime = Date.now();

        const timer = setInterval(() => {
          try {
            if (fs.existsSync(responseFile)) {
              const otp = fs.readFileSync(responseFile, 'utf8').trim();
              clearInterval(timer);
              try { fs.unlinkSync(responseFile); } catch {}
              resolve(otp);
            } else if (Date.now() - startTime > MAX_WAIT) {
              clearInterval(timer);
              reject(new Error('OTP timeout: no response received within 5 minutes'));
            }
          } catch {}
        }, POLL_INTERVAL);
      });
    });

    let runtime = null;
    const hasCredentials = !!(config.auth?.username && config.auth?.password);
    const needsAuth = config.auth?.enabled !== false && hasCredentials;

    if (needsAuth) {
      // Primary: API bootstrap auth (fast, no browser)
      log(runId, '[CODEGEN] Authenticating via API bootstrap...');
      try {
        const bootstrapResult = await bootstrapApiAuth({ config, onLog: (line) => log(runId, line) });
        if (bootstrapResult.accessToken) {
          runtime = {
            bearerToken: bootstrapResult.accessToken,
            storageStatePath: '',
            refreshToken: bootstrapResult.refreshToken || '',
            tempToken: bootstrapResult.tempToken || ''
          };
          log(runId, '[CODEGEN] ✓ API auth succeeded — bearer token obtained');
        }
      } catch (err) {
        log(runId, `[CODEGEN] API auth failed: ${err.message} — trying UI auth...`);
      }

      // Fallback: Browser UI auth (supports OTP via web UI)
      if (!runtime || !runtime.bearerToken) {
        try {
          const { chromium } = require('playwright');
          const { authenticateViaUi } = require('./src/suite/uiAuth');
          const browser = await chromium.launch({ headless: config.execution?.headless !== false });
          const authSession = await authenticateViaUi({ browser, config, runId });
          runtime = {
            bearerToken: authSession.bearerToken || '',
            storageStatePath: authSession.storageStatePath || '',
            refreshToken: '',
            tempToken: ''
          };
          log(runId, '[CODEGEN] ✓ UI auth succeeded');
          await browser.close().catch(() => {});
        } catch (err) {
          log(runId, `[CODEGEN] ⚠ Authentication failed: ${err.message} — continuing without auth`);
          runtime = { bearerToken: '', storageStatePath: '' };
        }
      }
    } else {
      runtime = { bearerToken: '', storageStatePath: '' };
      log(runId, '[CODEGEN] Auth disabled or no credentials — running unauthenticated');
    }

    // ── Run Crawl-Map-Execute Pipeline ────────────────────────────────────
    const { summary, results, reportPaths } = await runCrawlMapExecute({
      suiteDir: SUITES_DIR,
      config,
      runId,
      runtime,
      onLog: (line) => log(runId, line)
    });

    // Clear OTP callback after pipeline completes
    setOtpCallback(null);

    // Find the classified report for this runId
    const reportUrl = (reportPaths && reportPaths.length > 0) 
      ? `/reports/${require('path').basename(reportPaths[0])}` 
      : reportForRun(runId);
    if (reportUrl) log(runId, `[CODEGEN] 📄 Report: ${reportUrl}`);
    log(runId, `[CODEGEN] ══════════════════════════════════════════════`);
    log(runId, `[CODEGEN] COMPLETE — ${summary.passed} passed, ${summary.failed} failed`);
    log(runId, `[CODEGEN] ══════════════════════════════════════════════`);

    completions[runId] = {
      exitCode: summary.failed > 0 ? 1 : 0,
      report_url: reportUrl,
      runId,
      summary
    };
  } catch (err) {
    const { setOtpCallback } = require('./src/utils/otpPrompt');
    setOtpCallback(null);
    log(runId, `[CODEGEN] Fatal error: ${err.message}`);
    completions[runId] = { exitCode: 1, report_url: null, runId };
  }
});

// ── FULL XLSX PIPELINE: Discovery → Map → Suite ───────────────────────────────
app.post('/api/v1/run-xlsx-suite', async (req, res) => {
  const runId   = Date.now().toString();
  const payload = req.body || {};
  logStore[runId] = [];

  if (!payload.target_url) {
    return res.status(400).json({ error: 'target_url is required', runId });
  }

  // Verify at least one XLSX exists
  const suiteFiles = fs.readdirSync(SUITES_DIR).filter(f => /\.(xlsx|xls|csv)$/i.test(f));
  if (!suiteFiles.length) {
    return res.status(400).json({
      error: 'No XLSX/CSV found in test_suites/admin/. Upload your file first.',
      runId
    });
  }

  // Build configs
  let suiteCfgPath, discoveryCfgPath;
  try {
    suiteCfgPath     = buildConfig(payload, runId);
    discoveryCfgPath = buildDiscoveryConfig(payload, runId);
  } catch (err) {
    return res.status(500).json({ error: `Config build failed: ${err.message}`, runId });
  }

  // Reply immediately — frontend polls from here
  res.json({
    runId,
    status:   'started',
    poll_url: `/api/v1/status/${runId}`,
    message:  'XLSX pipeline started: Discovery → Upgrade → Map → Suite'
  });

  const steps = { discovery: -1, upgrade: -1, mapping: -1, suite: -1 };
  let upgradeArtifacts = null;

  try {
    // ── STEP 1: Discovery (Playwright + Crawl4AI) ─────────────────────────
    log(runId, '\n[PIPELINE] ══════════════════════════════════════════════');
    log(runId, '[PIPELINE] STEP 1 / 4  —  Discovery (Playwright + Crawl4AI)');
    log(runId, '[PIPELINE] ══════════════════════════════════════════════');

    const discoveryScript = path.resolve(__dirname, 'src', 'agent-discovery.js');
    const disc = await runAgent(discoveryScript, ['--config', discoveryCfgPath], runId);
    steps.discovery = disc.exitCode;

    let catalogPath = latestJson('discovery-catalog-');

    if (!catalogPath) {
      log(runId, '[PIPELINE] ⚠️  No discovery catalog found. Creating stub so mapping can still run.');
      catalogPath = path.join(REPORTS_DIR, `discovery-catalog-${runId}.json`);
      fs.writeFileSync(catalogPath, JSON.stringify({
        runId, summary: { pageCount: 0, serviceCount: 0, requestCount: 0 },
        pages: [], serviceCatalog: [], networkEvents: []
      }, null, 2));
    } else {
      log(runId, `[PIPELINE] ✅ Catalog: ${path.basename(catalogPath)}`);
    }

    // ── STEP 2: Upgrade (OpenAPI + Bruno + Schemathesis) ──────────────────
    log(runId, '\n[PIPELINE] ══════════════════════════════════════════════');
    log(runId, '[PIPELINE] STEP 2 / 4  —  API Intelligence (OpenAPI + Bruno + Schemathesis)');
    log(runId, '[PIPELINE] ══════════════════════════════════════════════');

    const upgradeScript = path.resolve(__dirname, 'src', 'agent-upgrade.js');
    const upgradeRun = await runAgent(upgradeScript,
      ['--catalog', catalogPath, '--config', suiteCfgPath],
      runId);
    steps.upgrade = upgradeRun.exitCode;

    try {
      const upgradeSummary = JSON.parse(
        (upgradeRun.stdout || '').split('\n').filter((l) => l.trim().startsWith('{')).pop() || '{}'
      );
      upgradeArtifacts = upgradeSummary;
      if (upgradeSummary.openapi?.json) {
        log(runId, `[PIPELINE] ✅ OpenAPI: ${path.basename(upgradeSummary.openapi.json)}`);
      }
      if (upgradeSummary.bruno?.dir) {
        log(runId, `[PIPELINE] ✅ Bruno collection: ${upgradeSummary.bruno.dir}`);
      }
      if (upgradeSummary.schemathesis && !upgradeSummary.schemathesis.skipped) {
        log(runId, `[PIPELINE] ✅ Schemathesis exit: ${upgradeSummary.schemathesis.exitCode}`);
      }
    } catch {
      log(runId, '[PIPELINE] ⚠️  Upgrade step completed without parsed summary');
    }

    // ── STEP 3: Map XLSX cases → discovered services ────────────────────
    log(runId, '\n[PIPELINE] ══════════════════════════════════════════════');
    log(runId, '[PIPELINE] STEP 3 / 4  —  Mapping XLSX cases to API routes');
    log(runId, '[PIPELINE] ══════════════════════════════════════════════');

    const mapScript = path.resolve(__dirname, 'src', 'agent-map-services.js');
    const mapRun    = await runAgent(mapScript,
      ['--catalog', catalogPath, '--suite-dir', SUITES_DIR],
      runId);
    steps.mapping = mapRun.exitCode;

    // mappingReporter.js writes: process.cwd()/reports/case-service-map-{runId}.json
    let caseMapPath = latestJson('case-service-map-');

    if (!caseMapPath) {
      log(runId, '[PIPELINE] ⚠️  No case-service-map found. Creating stub — tests will run with generic execution.');
      const XLSX = require('xlsx');
      const stubCases = [];
      for (const f of suiteFiles) {
        try {
          const wb   = XLSX.readFile(path.join(SUITES_DIR, f));
          const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
          rows.forEach(r => stubCases.push({
            id: String(r.id || r.ID || stubCases.length + 1),
            module: r.module || r.Module || '',
            title:  r.title  || r.Title  || '',
            inferredFamily: 'generic-api',
            candidates: []
          }));
        } catch (e) {
          log(runId, `[PIPELINE] XLSX read error for ${f}: ${e.message}`);
        }
      }
      caseMapPath = path.join(REPORTS_DIR, `case-service-map-${runId}.json`);
      fs.writeFileSync(caseMapPath, JSON.stringify({ runId, suiteDir: SUITES_DIR, matches: stubCases }, null, 2));
      log(runId, `[PIPELINE] Stub map created with ${stubCases.length} cases.`);
    } else {
      log(runId, `[PIPELINE] ✅ Case map: ${path.basename(caseMapPath)}`);
    }

    // ── STEP 4: Execute the mapped suite ──────────────────────────────────
    log(runId, '\n[PIPELINE] ══════════════════════════════════════════════');
    log(runId, '[PIPELINE] STEP 4 / 4  —  Running XLSX test cases');
    log(runId, '[PIPELINE] ⚠️  If OTP is needed, enter it in the web UI when prompted');
    log(runId, '[PIPELINE] ══════════════════════════════════════════════');

    const suiteScript = path.resolve(__dirname, 'src', 'agent-suite-mapped.js');
    const suiteRun    = await runAgent(suiteScript,
      ['--config', suiteCfgPath, '--suite-dir', SUITES_DIR, '--case-map', caseMapPath],
      runId);
    steps.suite = suiteRun.exitCode;

  } catch (err) {
    log(runId, `[PIPELINE] Fatal error: ${err.message}`);
  }

  const reportUrl = reportForRun(runId);
  log(runId, '\n[PIPELINE] ══════════════════════════════════════════════');
  log(runId, `[PIPELINE] ALL STEPS COMPLETE`);
  log(runId, `[PIPELINE]   Discovery   : exit ${steps.discovery}`);
  log(runId, `[PIPELINE]   Upgrade     : exit ${steps.upgrade}`);
  log(runId, `[PIPELINE]   Mapping     : exit ${steps.mapping}`);
  log(runId, `[PIPELINE]   Suite       : exit ${steps.suite}`);
  if (reportUrl) log(runId, `[PIPELINE] 📄 Report: ${reportUrl}`);
  if (upgradeArtifacts?.bruno?.dir) {
    log(runId, `[PIPELINE] 📦 Bruno: /reports/${path.basename(upgradeArtifacts.bruno.dir)}`);
  }
  log(runId, '[PIPELINE] ══════════════════════════════════════════════');

  completions[runId] = {
    exitCode:   steps.suite,
    report_url: reportUrl,
    runId,
    steps,
    upgrade: upgradeArtifacts
  };
});



// ── SCREENSHOT METADATA API ───────────────────────────────────────────────────
app.get('/api/v1/screenshots/:runId', (req, res) => {
  const { runId } = req.params;
  if (!/^\d{1,20}$/.test(runId)) {
    return res.status(400).json({ error: 'Invalid runId format' });
  }
  const metaPath = path.join(EVIDENCE_DIR, 'codegen-suite', runId, 'screenshots.json');
  if (!fs.existsSync(metaPath)) {
    return res.status(404).json({ error: `No screenshot metadata found for run ${runId}` });
  }
  try {
    const data = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    res.json({ runId, screenshots: data });
  } catch (err) {
    res.status(500).json({ error: 'Metadata read failure' });
  }
});

// ── LIVE PREVIEW FRAME ────────────────────────────────────────────────────────
app.get('/api/v1/preview/:runId/frame', (req, res) => {
  const { runId } = req.params;
  const framePath = path.join(EVIDENCE_DIR, 'codegen-suite', runId, '_live-frame.png');

  if (!fs.existsSync(framePath)) {
    return res.status(204).end();
  }

  try {
    const stat = fs.statSync(framePath);
    // Only serve if frame is recent (less than 10 seconds old)
    if (Date.now() - stat.mtimeMs > 10000) {
      return res.status(204).end();
    }
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'no-store');
    res.set('X-Frame-Time', stat.mtime.toISOString());
    fs.createReadStream(framePath).pipe(res);
  } catch {
    res.status(204).end();
  }
});

// ── OTP REQUEST/SUBMIT (Web UI OTP instead of terminal) ───────────────────────
// The child process writes a signal file when OTP is needed. The server watches
// for it and exposes the pending state via API so the frontend can prompt the user.

/**
 * Check if there's a pending OTP request for a given runId.
 * Called by the frontend every ~2s to detect when OTP is needed.
 */
app.get('/api/v1/otp/:runId', (req, res) => {
  const { runId } = req.params;
  const pending = otpRequests[runId];
  if (pending && pending.pending) {
    return res.json({ needed: true, runId, message: pending.message || 'Enter OTP code' });
  }
  res.json({ needed: false, runId });
});

/**
 * Submit OTP from the frontend UI.
 * The child process is waiting for a file to appear with the OTP value.
 */
app.post('/api/v1/otp/:runId', (req, res) => {
  const { runId } = req.params;
  const { otp } = req.body || {};

  if (!otp || typeof otp !== 'string' || otp.trim().length === 0) {
    return res.status(400).json({ error: 'OTP code is required' });
  }

  const pending = otpRequests[runId];
  if (!pending || !pending.pending) {
    return res.status(404).json({ error: 'No pending OTP request for this run' });
  }

  // Write OTP to the signal file so the child process can read it
  const otpFilePath = path.join(TMP_DIR, `otp-response-${runId}.txt`);
  fs.writeFileSync(otpFilePath, otp.trim(), 'utf8');
  pending.pending = false;
  log(runId, `[OTP] Received OTP from web UI (${otp.trim().length} digits)`);

  res.json({ success: true, message: 'OTP submitted' });
});

// ── SPA fallback ──────────────────────────────────────────────────────────────
app.get('*', (_req, res) => {
  const idx = path.join(FRONTEND_DIR, 'index.html');
  fs.existsSync(idx)
    ? res.sendFile(idx)
    : res.status(404).send('Frontend not found at: ' + FRONTEND_DIR);
});

// ─── Start ────────────────────────────────────────────────────────────────────
app.listen(PORT, '127.0.0.1', () => {
  console.log('\n╔══════════════════════════════════════════════════╗');
  console.log(`║  TestEngine API Server  —  http://127.0.0.1:${PORT}  ║`);
  console.log('╚══════════════════════════════════════════════════╝');
  console.log(`  Frontend   →  http://127.0.0.1:${PORT}/`);
  console.log(`  Health     →  http://127.0.0.1:${PORT}/health`);
  console.log(`  Reports    →  http://127.0.0.1:${PORT}/reports`);
  console.log(`  Suite dir  →  ${SUITES_DIR}`);
  console.log(`\n  OTP input is handled through the web UI — no terminal prompts needed.\n`);
});
