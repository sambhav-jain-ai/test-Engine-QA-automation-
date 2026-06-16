const fs = require('fs');
const path = require('path');
const { isLoginUrl } = require('./sessionGuard');
const { ensureStableUiContext, isLikelyErrorUrl, pageLooksBroken, safeUrl } = require('./uiStateGuard');
const { materializeCaseUiContext } = require('./uiContextActions');

function safeName(text) {
  return String(text || 'case').replace(/[^a-z0-9-_]+/gi, '_').slice(0, 80);
}

async function currentPageMeta(page, requestedTarget = null, navigationAttempted = false, pagePinning = null, uiMaterialization = null) {
  if (!page) {
    return { pageUrl: null, pageTitle: null, redirectedToLogin: false, browserError: false, pageBroken: false, evidenceValid: false, evidenceWarning: 'No Playwright page was available for screenshot capture.', requestedTarget, navigationAttempted, pagePinning, uiMaterialization };
  }
  const pageUrl = safeUrl(page.url(), null);
  const pageTitle = await page.title().catch(() => null);
  const browserError = isLikelyErrorUrl(pageUrl);
  const pageBroken = await pageLooksBroken(page).catch(() => browserError);
  const redirectedToLogin = isLoginUrl(pageUrl);
  const evidenceValid = !!pageUrl && !redirectedToLogin && !browserError && !pageBroken;
  const evidenceWarning = evidenceValid
    ? null
    : browserError
      ? 'Browser error page captured instead of target UI.'
      : redirectedToLogin
        ? 'Login page captured instead of authenticated target UI.'
        : pageBroken
          ? 'Broken/error UI captured instead of target UI.'
          : 'Screenshot target could not be verified.';
  return { pageUrl, pageTitle, redirectedToLogin, browserError, pageBroken, evidenceValid, evidenceWarning, requestedTarget, navigationAttempted, pagePinning, uiMaterialization };
}

async function ensureCaseRoute(page, testCase, caseId, config, state, phase) {
  const meta = await currentPageMeta(page);
  if (!page) return meta;

  const navigateForScreenshots = config?.reporting?.navigateForScreenshots !== false;
  if (!navigateForScreenshots || isLoginUrl(meta.pageUrl)) return meta;

  state.caseUiContext = state.caseUiContext || {};
  const context = await materializeCaseUiContext(page, testCase, config, state, phase).catch(() => ({ route: null, actualUrl: meta.pageUrl, via: 'materialize-error', menuClicked: null, contextualActions: [] }));
  let finalMeta = await currentPageMeta(
    page,
    context.route || null,
    !!context.route,
    null,
    { via: context.via, menuClicked: context.menuClicked, contextualActions: context.contextualActions || [] }
  );

  if (!finalMeta.evidenceValid && context.route) {
    const recovery = await ensureStableUiContext(page, context.route, config, state).catch(() => null);
    finalMeta = await currentPageMeta(
      page,
      context.route || null,
      !!context.route,
      recovery?.recovered ? 'ui-materialize-recovered' : 'ui-materialize-failed',
      {
        via: context.via,
        menuClicked: context.menuClicked,
        contextualActions: context.contextualActions || [],
        recovery: recovery ? { ok: recovery.ok, reason: recovery.reason, recovered: recovery.recovered, actualUrl: recovery.actualUrl } : null
      }
    );
  }

  const isPinned = !!context.route && finalMeta.evidenceValid;
  state.caseUiContext[caseId] = context;

  return { ...finalMeta, pagePinning: isPinned ? 'ui-materialized' : (finalMeta.pagePinning || 'ui-materialize-failed') };
}

async function captureCaseScreenshots({ runId, caseId, testCase, page, config, phase, state }) {
  if (!page) return null;
  const evidenceDir = path.resolve(process.cwd(), 'evidence', 'mapped-suite', String(runId));
  fs.mkdirSync(evidenceDir, { recursive: true });
  const meta = await ensureCaseRoute(page, testCase, caseId, config, state, phase).catch(() => currentPageMeta(page));
  const stem = `${safeName(caseId)}-${safeName(phase)}`;
  const filePath = path.join(evidenceDir, `${stem}.png`);
  try {
    await page.screenshot({ path: filePath, fullPage: true });
    return { path: filePath, ...meta };
  } catch (err) {
    return {
      path: null,
      ...meta,
      evidenceValid: false,
      evidenceWarning: `Screenshot capture failed: ${err.message}`
    };
  }
}

module.exports = { captureCaseScreenshots };
