/**
 * apiBootstrapAuth.js
 * ────────────────────
 * Programmatic API-level authentication bootstrap.
 *
 * Enhanced to handle various auth response formats:
 * - OTP flow: login → tempToken → verify-otp → accessToken
 * - Direct token: login → accessToken (no OTP)
 * - Non-standard: login → { authentication: { token: "eyJ..." } } (Juice Shop style)
 *
 * Tries multiple common login endpoint patterns and body formats
 * to maximize compatibility with different backend APIs.
 */

'use strict';

const { info } = require('../utils/logger');
const { askOtp } = require('../utils/otpPrompt');
const { findJwtInObject } = require('../utils/jwtFinder');

/**
 * Perform API-level authentication to obtain bearer tokens.
 *
 * @param {object} opts
 * @param {object} opts.config - full suite config (with auth credentials and API base)
 * @param {function} [opts.onLog] - optional log callback
 * @returns {Promise<{accessToken: string, refreshToken: string, tempToken: string}>}
 */
async function bootstrapApiAuth({ config, onLog }) {
  const log = (line) => { info(line); onLog?.(line); };

  let apiBase = (
    config?.suites?.api?.baseUrl ||
    config?.baseUrl ||
    ''
  ).replace(/\/$/, '');

  // Fix malformed URLs (http:/ → http://)
  apiBase = apiBase.replace(/^(https?):\/([^/])/, '$1://$2');

  const username = config?.auth?.username || config?.suites?.credentials?.admin?.username || '';
  const password = config?.auth?.password || config?.suites?.credentials?.admin?.password || '';

  if (!apiBase) {
    log('[AUTH-BOOTSTRAP] ⚠ No API base URL found in config — skipping API auth bootstrap');
    return { accessToken: '', refreshToken: '', tempToken: '' };
  }

  if (!username || !password) {
    log('[AUTH-BOOTSTRAP] ⚠ No credentials found in config — skipping API auth bootstrap');
    return { accessToken: '', refreshToken: '', tempToken: '' };
  }

  const routeTemplates = config?.suites?.api?.routeTemplates || {};
  const loginRoute = routeTemplates['auth-login-otp'] || '/admin/auth/login';

  // ── Helper: try a login request ─────────────────────────────────────────────
  async function tryLoginUrl(url, bodyPayload) {
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify(bodyPayload)
      });
      const body = await resp.json().catch(() => null);
      return { resp, body, url };
    } catch (err) {
      return { resp: null, body: null, url, error: err };
    }
  }

  // ── Build candidate login URLs ──────────────────────────────────────────────
  const candidateLoginUrls = [
    `${apiBase}${loginRoute}`,
  ];

  // Add common login patterns for auto-discovery
  const commonLoginPaths = [
    '/rest/user/login',        // Juice Shop style
    '/api/login',              // Simple REST
    '/api/auth/login',         // Prefix + auth
    '/auth/login',             // Direct auth
    '/api/auth/signin',        // signin variant
    '/login',                  // Bare
    '/api/v1/auth/login',      // Versioned
    '/api/users/login',        // Users module
  ];
  for (const p of commonLoginPaths) {
    const candidate = `${apiBase}${p}`;
    if (!candidateLoginUrls.includes(candidate)) {
      candidateLoginUrls.push(candidate);
    }
  }

  // Add pathPrefixes from config
  const additionalPrefixes = config?.suites?.api?.pathPrefixes || [];
  for (const prefix of additionalPrefixes) {
    const candidate = `${apiBase}${prefix}${loginRoute}`;
    if (!candidateLoginUrls.includes(candidate)) {
      candidateLoginUrls.push(candidate);
    }
  }

  // Remove duplicates
  const uniqueLoginUrls = [...new Set(candidateLoginUrls)];

  // Try multiple body formats for login
  const loginBodies = [
    { email: username, password },
    { email: username, password, passwordRepeat: password },
    { username, password },
  ];

  // ── Step 1: Login — find working endpoint + extract token ───────────────────
  log('[AUTH-BOOTSTRAP] Step 1: Calling login API...');
  log(`[AUTH-BOOTSTRAP] Trying ${uniqueLoginUrls.length} candidate URLs...`);

  let tempToken = '';
  let accessToken = '';
  let refreshToken = '';
  let verifyUrl = '';
  let directTokenObtained = false;

  for (const candidateUrl of uniqueLoginUrls) {
    log(`[AUTH-BOOTSTRAP] Trying: ${candidateUrl}`);

    for (const bodyPayload of loginBodies) {
      const { resp, body } = await tryLoginUrl(candidateUrl, bodyPayload);

      if (!resp || resp.status >= 500) continue;
      if (resp.status === 404) break; // Endpoint doesn't exist
      if (resp.status === 405) break; // Method not allowed

      // ── Check for OTP-flow response (tempToken) ─────────────────────────
      if (body?.data?.tempToken) {
        tempToken = body.data.tempToken;
        verifyUrl = candidateUrl.replace(/\/login$/, '/verify-otp');
        log(`[AUTH-BOOTSTRAP] ✓ Login successful at ${candidateUrl} (OTP flow)`);
        log(`[AUTH-BOOTSTRAP]   tempToken obtained (expires in ${body.data.otpExpiresIn || '?'}s)`);
        break;
      }

      // ── Check for direct token response (no OTP needed) ─────────────────
      const directToken =
        body?.data?.accessToken || body?.data?.access_token ||
        body?.accessToken || body?.access_token ||
        body?.data?.token || body?.token ||
        body?.data?.tokens?.accessToken || body?.data?.tokens?.access_token;

      if (directToken && typeof directToken === 'string' && directToken.length > 20) {
        accessToken = directToken;
        refreshToken = body?.data?.refreshToken || body?.data?.refresh_token ||
          body?.refreshToken || body?.refresh_token || '';
        directTokenObtained = true;
        log(`[AUTH-BOOTSTRAP] ✓ Login successful at ${candidateUrl} (direct token)`);
        log(`[AUTH-BOOTSTRAP]   accessToken obtained (${accessToken.length} chars)`);
        break;
      }

      // ── Recursive JWT finder for non-standard responses ─────────────────
      if (resp.status >= 200 && resp.status < 300 && body) {
        const jwt = findJwtInObject(body);
        if (jwt) {
          accessToken = jwt;
          directTokenObtained = true;
          log(`[AUTH-BOOTSTRAP] ✓ Login successful at ${candidateUrl} (JWT found recursively)`);
          log(`[AUTH-BOOTSTRAP]   accessToken obtained (${accessToken.length} chars)`);
          break;
        }
      }

      // 401/403: endpoint exists but creds are wrong format — don't try more body formats
      if (resp.status === 401 || resp.status === 403) {
        log(`[AUTH-BOOTSTRAP]   ✗ ${candidateUrl} → HTTP ${resp.status}`);
        break;
      }

      // 400: maybe wrong body format — try next body
      if (resp.status === 400) {
        continue;
      }

      // 200 but no token found — skip
      log(`[AUTH-BOOTSTRAP]   ✗ ${candidateUrl} → HTTP ${resp.status} (no token in response)`);
      break;
    }

    if (tempToken || directTokenObtained) break;
  }

  // ── Direct token obtained — no OTP needed ─────────────────────────────────
  if (directTokenObtained) {
    log('[AUTH-BOOTSTRAP] ✓ Authentication complete (no OTP required)');
    return { accessToken, refreshToken, tempToken: '' };
  }

  if (!tempToken) {
    log('[AUTH-BOOTSTRAP] ✗ All login URL candidates failed — cannot bootstrap auth');
    return { accessToken: '', refreshToken: '', tempToken: '' };
  }

  // ── Step 2: Prompt for OTP ──────────────────────────────────────────────────
  log('[AUTH-BOOTSTRAP] Step 2: OTP required — check your email/authenticator');
  const otp = await askOtp('Enter OTP code');

  if (!otp) {
    log('[AUTH-BOOTSTRAP] ⚠ No OTP provided — proceeding without bearer token');
    return { accessToken: '', refreshToken: '', tempToken };
  }

  // ── Step 3: Verify OTP to get access + refresh tokens ───────────────────────
  log('[AUTH-BOOTSTRAP] Step 3: Verifying OTP...');
  log(`[AUTH-BOOTSTRAP] Verify URL: ${verifyUrl}`);

  try {
    const verifyResp = await fetch(verifyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ otp, tempToken })
    });

    const verifyBody = await verifyResp.json().catch(() => null);

    if (verifyResp.ok && verifyBody?.success !== false) {
      accessToken =
        verifyBody?.data?.accessToken ||
        verifyBody?.data?.access_token ||
        verifyBody?.data?.tokens?.accessToken ||
        verifyBody?.data?.tokens?.access_token ||
        verifyBody?.accessToken ||
        verifyBody?.access_token ||
        '';

      refreshToken =
        verifyBody?.data?.refreshToken ||
        verifyBody?.data?.refresh_token ||
        verifyBody?.data?.tokens?.refreshToken ||
        verifyBody?.data?.tokens?.refresh_token ||
        verifyBody?.refreshToken ||
        verifyBody?.refresh_token ||
        '';

      // Recursive fallback for non-standard OTP verify responses
      if (!accessToken && verifyBody) {
        const jwt = findJwtInObject(verifyBody);
        if (jwt) accessToken = jwt;
      }

      if (accessToken) {
        log(`[AUTH-BOOTSTRAP] ✓ OTP verified — accessToken obtained (${accessToken.length} chars)`);
        if (refreshToken) log(`[AUTH-BOOTSTRAP] ✓ refreshToken also obtained`);
      } else {
        log('[AUTH-BOOTSTRAP] ⚠ OTP verify succeeded but no accessToken in response');
        log('[AUTH-BOOTSTRAP] Response: ' + JSON.stringify(verifyBody));
      }
    } else {
      const msg = verifyBody?.message || `HTTP ${verifyResp.status}`;
      log(`[AUTH-BOOTSTRAP] ✗ OTP verification failed: ${msg}`);
    }
  } catch (err) {
    log(`[AUTH-BOOTSTRAP] ✗ OTP verify request failed: ${err.message}`);
  }

  return { accessToken, refreshToken, tempToken };
}

module.exports = { bootstrapApiAuth };
