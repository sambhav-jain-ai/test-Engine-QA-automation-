function safeUrl(input, fallback = null) {
  try { return new URL(String(input)).toString(); } catch { return fallback; }
}

function isLikelyErrorUrl(url = '') {
  const text = String(url).toLowerCase();
  return text.startsWith('chrome-error://') || /\/error(\/|$)|\/500(\/|$)|\/404(\/|$)/.test(text);
}

async function pageLooksBroken(page) {
  if (!page) return false;
  const currentUrl = safeUrl(page.url(), '');
  if (isLikelyErrorUrl(currentUrl)) return true;
  const title = String(await page.title().catch(() => '')).toLowerCase();
  if (/error|not found|500|404|site can'?t be reached|refused to connect/.test(title)) return true;
  const bodyText = String(await page.locator('body').innerText().catch(() => '')).toLowerCase();
  return /something went wrong|unexpected error|error loading|internal server error|page not found|404|500|this site can'?t be reached|refused to connect|err_connection_refused|err_name_not_resolved|dns_probe_finished|err_timed_out/.test(bodyText);
}

function bestFallbackUrl(config, state) {
  return state?.lastStableUiUrl || safeUrl(config?.baseUrl) || safeUrl(config?.discovery?.startUrl) || safeUrl(config?.suites?.ui?.baseUrl) || null;
}

async function rememberStableUiContext(page, config, state) {
  if (!page || !state) return;
  const currentUrl = safeUrl(page.url());
  if (!currentUrl) return;
  const broken = await pageLooksBroken(page).catch(() => false);
  if (!broken && !/\/login(\/|$)/.test(currentUrl) && !isLikelyErrorUrl(currentUrl)) {
    state.lastStableUiUrl = currentUrl;
  }
}

async function ensureStableUiContext(page, targetUrl, config, state) {
  if (!page) return { ok: false, actualUrl: null, reason: 'no-page', recovered: false };
  const desired = safeUrl(targetUrl, null);
  const visit = async (url) => {
    if (!url) return null;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: config?.execution?.timeoutMs || 30000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
    const actualUrl = safeUrl(page.url(), null);
    const broken = await pageLooksBroken(page).catch(() => false);
    const login = /\/login(\/|$)/.test(String(actualUrl || '').toLowerCase());
    return { actualUrl, broken, login };
  };

  let attempted = desired ? await visit(desired) : null;
  if (attempted && !attempted.login && !attempted.broken) {
    await rememberStableUiContext(page, config, state);
    return { ok: true, actualUrl: attempted.actualUrl, reason: null, recovered: false };
  }

  const fallback = bestFallbackUrl(config, state);
  if (fallback && fallback !== desired) {
    const recovered = await visit(fallback);
    if (recovered && !recovered.login && !recovered.broken) {
      await rememberStableUiContext(page, config, state);
      return { ok: false, actualUrl: recovered.actualUrl, reason: attempted?.login ? 'redirected-to-login' : 'target-broken', recovered: true };
    }
  }

  return { ok: false, actualUrl: attempted?.actualUrl || safeUrl(page.url(), null), reason: attempted?.login ? 'redirected-to-login' : 'target-broken', recovered: false };
}

module.exports = { bestFallbackUrl, ensureStableUiContext, isLikelyErrorUrl, pageLooksBroken, rememberStableUiContext, safeUrl };
