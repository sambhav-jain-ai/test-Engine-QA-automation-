const readline = require('readline');
const { evaluateAssertions } = require('./assertionMapper');
const { captureCaseScreenshots } = require('./screenshotEvidence');
const { evaluateExecutionQuality, softWarningFlags, unsafeNegativeWarnings } = require('../mapping/mappingQuality');
const { selectBestExecutableCandidate } = require('../mapping/candidateSelector');
const { authHeaders, validateApiAuth, applyBackoff } = require('./sessionGuard');

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => { rl.close(); resolve((answer || '').trim()); });
  });
}

function parseTestData(raw) {
  const text = String(raw || '').trim();
  if (!text) return {};
  if (text.startsWith('{') && text.endsWith('}')) { try { return JSON.parse(text); } catch {} }
  const obj = {};
  text.split(/[;,\n]/).map((part) => part.trim()).filter(Boolean).forEach((part) => {
    const [k, ...rest] = part.split('=');
    if (rest.length) obj[k.trim()] = rest.join('=').trim();
  });
  if (Object.keys(obj).length) return obj;
  return { raw: text };
}

function mergeUrlAndData(sampleUrl, body) {
  const url = new URL(sampleUrl);
  const mergedQuery = { ...Object.fromEntries(url.searchParams.entries()) };
  if (body && typeof body === 'object') for (const [k, v] of Object.entries(body)) if (!(k in mergedQuery)) mergedQuery[k] = v;
  url.search = '';
  return { url: url.toString(), query: mergedQuery };
}

function safeResponseHeaders(response) {
  try {
    if (response && typeof response.headers === 'function') return response.headers() || {};
    if (response && response.headers && typeof response.headers === 'object') return response.headers;
  } catch {}
  return {};
}

async function safeResponseBody(response) {
  try { return await response.json(); } catch {
    try { return { text: await response.text() }; } catch { return null; }
  }
}

function maskedOtpPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const clone = { ...payload };
  if ('otp' in clone) clone.otp = '***masked***';
  if ('code' in clone) clone.code = '***masked***';
  return clone;
}

function shouldSuppressOtpPrompt(runtime, config) {
  return !!runtime?.authSession && (config?.suites?.suppressOtpPromptAfterBootstrap !== false);
}

function deriveOtpPayload(body, state, runtime, config) {
  const explicitOtp = body?.otp || body?.code || null;
  const fixtureOtp = state?.fixtureIds?.otp || config?.suites?.otpValue || null;
  const runtimeOtp = runtime?.authSession?.otp || runtime?.authSession?.lastOtp || null;
  const otp = explicitOtp || fixtureOtp || runtimeOtp || null;
  if (!otp) return { ...body };
  const payload = { ...body };
  if (!payload.otp && !payload.code) payload.otp = otp;
  return payload;
}

async function executeResolvedTestCase(testCase, classification, assertions, runtime, state, config, resolvedCase, mappingQuality, runId) {
  const caseId = String(testCase.id || testCase.ID || 'unknown');
  const overrideEntry = state?.mappingOverrides?.entries?.get?.(caseId) || null;
  const selectedByRanking = selectBestExecutableCandidate(testCase, classification, resolvedCase);
  const candidate = overrideEntry?.candidate || selectedByRanking.best;

  const selectionTrace = {
    caseId,
    module: testCase.module || testCase.Module || '',
    title: testCase.title || testCase.Title || '',
    actionType: classification?.actionType || null,
    originalBest: resolvedCase?.best ? {
      method: resolvedCase.best.method || null,
      url: resolvedCase.best.sampleUrl || null,
      normalizedPath: resolvedCase.best.normalizedPath || null,
      score: resolvedCase.best.score || null
    } : null,
    overrideApplied: !!overrideEntry,
    override: overrideEntry ? {
      method: overrideEntry.candidate.method,
      url: overrideEntry.candidate.sampleUrl,
      reason: overrideEntry.candidate.overrideReason || overrideEntry.reason || 'explicit-case-override'
    } : null,
    rankedCandidates: (selectedByRanking.ranked || []).map((r) => ({
      method: r.candidate?.method || null,
      url: r.candidate?.sampleUrl || null,
      normalizedPath: r.candidate?.normalizedPath || null,
      executableScore: r.executableScore,
      excludedReason: r.exclusion || null
    })),
    selectedCandidate: candidate ? {
      method: candidate.method || null,
      url: candidate.sampleUrl || null,
      normalizedPath: candidate.normalizedPath || null
    } : null,
    selectionAdjusted: !!(candidate && resolvedCase?.best && (candidate.sampleUrl !== resolvedCase.best.sampleUrl || String(candidate.method).toUpperCase() !== String(resolvedCase.best.method).toUpperCase()))
  };

  if (!candidate || !candidate.sampleUrl || !candidate.method) {
    const screenshots = {};
    screenshots.before = await captureCaseScreenshots({ runId, caseId, testCase, page: runtime.page, config, phase: 'before', state }).catch(() => null);
    screenshots.failure = await captureCaseScreenshots({ runId, caseId, testCase, page: runtime.page, config, phase: 'failure', state }).catch(() => null);
    return {
      status: 'FAILED',
      details: 'No executable mapped service candidate available for this case',
      execution: { ok: false, status: 0, body: null, request: null, endpoint: null, responseHeaders: {} },
      failedAssertions: ['No executable mapped service candidate available for this case'],
      screenshots,
      executionWarnings: ['No executable mapped service candidate available for this case.'],
      softFlags: [],
      debugTrace: {
        ...selectionTrace,
        authProbeBefore: null,
        authProbeAfter: null,
        screenshotMetaBefore: screenshots.before || null,
        screenshotMetaAfter: screenshots.failure || null
      }
    };
  }

  const authCheckBefore = await validateApiAuth({ runtime, state, config });
  if (!authCheckBefore.ok && authCheckBefore.status === 401) state.screenshotLockOnCurrentPage = true;
  if (!authCheckBefore.ok && authCheckBefore.status === 429) await applyBackoff(state, '429', config);

  const method = String(candidate.method || 'GET').toUpperCase();
  const body = parseTestData(testCase.testData || testCase['Test Data']);
  const api = runtime.apiContext;
  const headers = { ...(config.suites?.api?.headers || config.api?.headers || {}), ...authHeaders(state) };
  const screenshots = {};
  const preflightWarnings = unsafeNegativeWarnings(testCase, classification, mappingQuality);
  const selectionWarning = selectionTrace.selectionAdjusted
    ? [`Execution candidate adjusted from ${selectionTrace.originalBest?.method || 'n/a'} ${selectionTrace.originalBest?.url || 'n/a'} to ${candidate.method} ${candidate.sampleUrl}`]
    : [];
  const overrideWarning = overrideEntry
    ? [`Execution override applied for ${caseId}: ${candidate.method} ${candidate.sampleUrl}`]
    : [];
  const otpSuppressedWarnings = [];

  screenshots.before = await captureCaseScreenshots({ runId, caseId, testCase, page: runtime.page, config, phase: 'before', state }).catch(() => null);

  const requestMeta = { method, path: candidate.sampleUrl, headers, data: body };

  try {
    let response;
    const { url, query } = mergeUrlAndData(candidate.sampleUrl, body);
    if (classification.actionType === 'auth-verify-otp') {
      if (shouldSuppressOtpPrompt(runtime, config)) {
        const payload = deriveOtpPayload(body, state, runtime, config);
        response = await api.fetch(url, {
          method,
          headers: { ...headers, 'Content-Type': 'application/json' },
          data: payload
        });
        requestMeta.data = maskedOtpPayload(payload);
        otpSuppressedWarnings.push('OTP prompt suppressed after bootstrap login; reused authenticated session/context for verify-otp case.');
      } else {
        const otp = await ask(`Enter OTP for ${caseId}: `);
        response = await api.fetch(url, {
          method,
          headers: { ...headers, 'Content-Type': 'application/json' },
          data: { ...body, otp }
        });
        requestMeta.data = { ...body, otp: '***masked***' };
      }
    } else if (method === 'GET' || method === 'DELETE') {
      response = await api.fetch(url, { method, headers, params: query });
      requestMeta.data = query;
    } else {
      response = await api.fetch(url, { method, headers: { ...headers, 'Content-Type': 'application/json' }, data: body });
    }

    const responseBody = await safeResponseBody(response);
    const execution = { ok: response.ok(), status: response.status(), body: responseBody, request: requestMeta, endpoint: { method, path: candidate.sampleUrl }, responseHeaders: safeResponseHeaders(response) };

    if (response.status() === 401) { await applyBackoff(state, '401', config); state.screenshotLockOnCurrentPage = true; }
    if (response.status() === 429) { await applyBackoff(state, '429', config); state.screenshotLockOnCurrentPage = true; }

    const authCheckAfter = await validateApiAuth({ runtime, state, config });
    const assertionsResult = evaluateAssertions(assertions, execution);
    const executionWarnings = [...overrideWarning, ...selectionWarning, ...preflightWarnings, ...otpSuppressedWarnings, ...evaluateExecutionQuality(testCase, classification, execution, mappingQuality)];
    const softFlags = assertionsResult.passed ? softWarningFlags(testCase, classification, execution, mappingQuality, executionWarnings) : [];
    const phase = assertionsResult.passed ? 'after' : 'failure';
    screenshots.after = await captureCaseScreenshots({ runId, caseId, testCase, page: runtime.page, config, phase, state }).catch(() => null);

    const details = assertionsResult.passed ? `HTTP ${execution.status}` : assertionsResult.failures.join(' | ');
    return {
      status: assertionsResult.passed ? 'PASSED' : 'FAILED',
      details,
      execution,
      failedAssertions: assertionsResult.failures,
      screenshots,
      executionWarnings: [...executionWarnings, ...softFlags],
      softFlags,
      debugTrace: {
        ...selectionTrace,
        authProbeBefore: authCheckBefore ? { ok: !!authCheckBefore.ok, status: authCheckBefore.status || null } : null,
        authProbeAfter: authCheckAfter ? { ok: !!authCheckAfter.ok, status: authCheckAfter.status || null } : null,
        screenshotMetaBefore: screenshots.before || null,
        screenshotMetaAfter: screenshots.after || null
      }
    };
  } catch (err) {
    const authCheckAfter = await validateApiAuth({ runtime, state, config }).catch(() => null);
    screenshots.failure = await captureCaseScreenshots({ runId, caseId, testCase, page: runtime.page, config, phase: 'error', state }).catch(() => null);
    return {
      status: 'FAILED',
      details: err.message,
      execution: { ok: false, status: 0, body: null, request: requestMeta, endpoint: { method, path: candidate.sampleUrl }, responseHeaders: {} },
      failedAssertions: [err.message],
      screenshots,
      executionWarnings: [...overrideWarning, ...selectionWarning, ...preflightWarnings, ...otpSuppressedWarnings, err.message],
      softFlags: [],
      debugTrace: {
        ...selectionTrace,
        authProbeBefore: authCheckBefore ? { ok: !!authCheckBefore.ok, status: authCheckBefore.status || null } : null,
        authProbeAfter: authCheckAfter ? { ok: !!authCheckAfter.ok, status: authCheckAfter.status || null } : null,
        screenshotMetaBefore: screenshots.before || null,
        screenshotMetaAfter: screenshots.failure || null,
        error: err.message
      }
    };
  }
}

module.exports = { executeResolvedTestCase };