/**
 * apiBootstrapAuth.js
 * ────────────────────
 * Programmatic API-level authentication bootstrap.
 *
 * Instead of relying solely on browser-based token extraction (which can fail
 * if localStorage/sessionStorage doesn't populate in time, or if the SPA
 * stores tokens differently), this module directly calls the login + OTP-verify
 * API endpoints to obtain a fresh bearer token.
 *
 * Flow:
 *   1. POST {apiBase}{loginRoute}       → get tempToken
 *   2. Prompt user for OTP code in terminal
 *   3. POST {apiBase}{verifyOtpRoute}   → get accessToken + refreshToken
 *
 * All paths are derived from config (routeTemplates + pathPrefixes).
 * This guarantees we have a valid bearer token before running any test scripts.
 */

'use strict';

const { info } = require('../utils/logger');
const { askOtp } = require('../utils/otpPrompt');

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

  // Determine the login and verify-otp URLs.
  // The config defines route templates for auth endpoints.
  // We assemble full URLs from apiBase + optional pathPrefixes + routeTemplate.
  
  // Strategy: try candidate URLs in order of likelihood
  // 1. apiBase + loginRoute (from routeTemplates config)
  // 2. apiBase + pathPrefix + loginRoute (if pathPrefixes are configured)
  const routeTemplates = config?.suites?.api?.routeTemplates || {};
  const loginRoute = routeTemplates['auth-login-otp'] || '/admin/auth/login';

  // Try to auto-detect the correct URL by attempting the login with both patterns
  async function tryLoginUrl(url) {
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ email: username, password })
      });
      const body = await resp.json().catch(() => null);
      return { resp, body, url };
    } catch (err) {
      return { resp: null, body: null, url, error: err };
    }
  }

  // Build candidate URLs based on the route template from config
  // No hardcoded path prefixes — keep generic for any backend structure
  const candidateLoginUrls = [
    `${apiBase}${loginRoute}`,                 // Direct route template (e.g. /admin/auth/login)
  ];
  
  // If the route doesn't start with the apiBase path already, also try common prefixes
  // parsed from the test suite's own Endpoints column (user configurable via routeTemplates)
  const additionalPrefixes = config?.suites?.api?.pathPrefixes || [];
  for (const prefix of additionalPrefixes) {
    candidateLoginUrls.push(`${apiBase}${prefix}${loginRoute}`);
  }

  // Remove duplicates
  const uniqueLoginUrls = [...new Set(candidateLoginUrls)];

  // ── Step 1: Login to get tempToken ──────────────────────────────────────────
  log('[AUTH-BOOTSTRAP] Step 1: Calling login API...');

  let tempToken = '';
  let verifyUrl = '';

  // Try candidate URLs in order until one works
  for (const candidateUrl of uniqueLoginUrls) {
    log(`[AUTH-BOOTSTRAP] Trying: ${candidateUrl}`);
    const { resp, body } = await tryLoginUrl(candidateUrl);

    if (resp && body?.data?.tempToken) {
      tempToken = body.data.tempToken;
      // Derive verify URL from the same pattern
      verifyUrl = candidateUrl.replace(/\/login$/, '/verify-otp');
      log(`[AUTH-BOOTSTRAP] ✓ Login successful at ${candidateUrl}`);
      log(`[AUTH-BOOTSTRAP]   tempToken obtained (expires in ${body.data.otpExpiresIn || '?'}s)`);
      break;
    } else if (resp) {
      const msg = body?.message || `HTTP ${resp.status}`;
      log(`[AUTH-BOOTSTRAP]   ✗ ${candidateUrl} → ${msg}`);
    } else {
      log(`[AUTH-BOOTSTRAP]   ✗ ${candidateUrl} → connection failed`);
    }
  }

  if (!tempToken) {
    log('[AUTH-BOOTSTRAP] ✗ All login URL candidates failed — cannot bootstrap auth');
    return { accessToken: '', refreshToken: '', tempToken: '' };
  }

  // ── Step 2: Prompt for OTP ──────────────────────────────────────────────────
  log('[AUTH-BOOTSTRAP] Step 2: OTP required — check your email/authenticator');
  const otp = await askOtp('Enter OTP code for API auth bootstrap');

  if (!otp) {
    log('[AUTH-BOOTSTRAP] ⚠ No OTP provided — proceeding without bearer token');
    return { accessToken: '', refreshToken: '', tempToken };
  }

  // ── Step 3: Verify OTP to get access + refresh tokens ───────────────────────
  log('[AUTH-BOOTSTRAP] Step 3: Verifying OTP...');
  log(`[AUTH-BOOTSTRAP] Verify URL: ${verifyUrl}`);

  let accessToken = '';
  let refreshToken = '';

  try {
    const verifyResp = await fetch(verifyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ otp, tempToken })
    });

    const verifyBody = await verifyResp.json().catch(() => null);

    if (verifyResp.ok && verifyBody?.success !== false) {
      // Extract tokens from various possible response structures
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

      if (accessToken) {
        log(`[AUTH-BOOTSTRAP] ✓ OTP verified — accessToken obtained (${accessToken.length} chars)`);
        if (refreshToken) {
          log(`[AUTH-BOOTSTRAP] ✓ refreshToken also obtained`);
        }
      } else {
        log('[AUTH-BOOTSTRAP] ⚠ OTP verify succeeded but no accessToken in response');
        log('[AUTH-BOOTSTRAP] Response: ' + JSON.stringify(verifyBody));
      }
    } else {
      const msg = verifyBody?.message || `HTTP ${verifyResp.status}`;
      log(`[AUTH-BOOTSTRAP] ✗ OTP verification failed: ${msg}`);
      log('[AUTH-BOOTSTRAP] Response: ' + JSON.stringify(verifyBody));
    }
  } catch (err) {
    log(`[AUTH-BOOTSTRAP] ✗ OTP verify request failed: ${err.message}`);
  }

  return { accessToken, refreshToken, tempToken };
}

module.exports = { bootstrapApiAuth };
