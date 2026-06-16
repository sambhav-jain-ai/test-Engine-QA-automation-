function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isLoginUrl(urlText = '') {
  return /\/login(?:$|[?#/])/i.test(String(urlText || ''));
}

function authHeaders(state) {
  const token = state?.tokens?.accessToken || null;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function primeStateFromAuthSession(state, runtime) {
  if (!state) return;
  const token = runtime?.authSession?.bearerToken || runtime?.authSession?.accessToken || null;
  if (token) {
    state.tokens = state.tokens || {};
    if (!state.tokens.accessToken) state.tokens.accessToken = token;
  }
}

async function validateApiAuth({ runtime, state, config }) {
  const api = runtime?.apiContext;
  if (!api) return { ok: false, reason: 'no-api-context' };

  const authMeUrl = config?.suites?.authCheckUrl || config?.api?.authCheckUrl || `${config?.suites?.api?.baseUrl || config?.api?.baseUrl || ''}/identity/admin/auth/me`;
  const headers = {
    ...(config?.suites?.api?.headers || config?.api?.headers || {}),
    ...authHeaders(state)
  };

  try {
    const response = await api.fetch(authMeUrl, { method: 'GET', headers });
    if (response.status() === 200) {
      state.authInvalid = false;
      return { ok: true, status: 200 };
    }

    if (response.status() === 401) {
      state.authInvalid = true;
      return { ok: false, status: 401, reason: 'unauthorized' };
    }

    if (response.status() === 429) {
      return { ok: false, status: 429, reason: 'rate-limited' };
    }

    return { ok: false, status: response.status(), reason: 'unexpected-auth-check-status' };
  } catch (err) {
    return { ok: false, reason: err.message || 'auth-check-failed' };
  }
}

async function applyBackoff(state, reason, config) {
  state.backoff = state.backoff || { count401: 0, count429: 0, lastReason: null };
  state.backoff.lastReason = reason;

  const baseMs = config?.execution?.baseDelayMs ?? 600;
  const cooldown401Ms = config?.execution?.cooldown401Ms ?? 2500;
  const cooldown429Ms = config?.execution?.cooldown429Ms ?? 6000;

  if (reason === '401') {
    state.backoff.count401 += 1;
    await sleep(cooldown401Ms * Math.min(state.backoff.count401, 3));
    return;
  }

  if (reason === '429') {
    state.backoff.count429 += 1;
    await sleep(cooldown429Ms * Math.min(state.backoff.count429, 3));
    return;
  }

  await sleep(baseMs);
}

async function waitForPacing(state, config) {
  state.backoff = state.backoff || { count401: 0, count429: 0, lastReason: null };
  const baseMs = config?.execution?.baseDelayMs ?? 600;
  const extra = (state.backoff.count429 || 0) * (config?.execution?.pacing429ExtraMs ?? 1000);
  await sleep(baseMs + extra);
}

module.exports = {
  sleep,
  isLoginUrl,
  authHeaders,
  primeStateFromAuthSession,
  validateApiAuth,
  applyBackoff,
  waitForPacing
};